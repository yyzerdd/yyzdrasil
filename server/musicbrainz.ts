import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, get, run } from './db.ts';
import { errText, exists, log, MBID, norm, now, Semaphore, sleep, UserError, VERSION } from './util.ts';

const MB = process.env.MUSICBRAINZ_URL || 'https://musicbrainz.org';
const LB = process.env.LISTENBRAINZ_URL || 'https://api.listenbrainz.org';
const CAA = process.env.COVERART_URL || 'https://coverartarchive.org';
// MusicBrainz asks every client to identify itself and stay under one request a second.
const UA = `yyzdrasil/${VERSION} ( ${process.env.CONTACT || 'https://github.com/yyzerdd/yyzdrasil'} )`;
const GAP = Number(process.env.MUSICBRAINZ_GAP_MS ?? 1100);
const HOUR = 3600e3;
const DAY = 24 * HOUR;

// ---- shapes returned to the rest of the app ----
export interface AlbumCard {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  year?: string;
  type?: string;
  secondary?: string[];
}
export interface ArtistCard { id: string; name: string; type?: string; about?: string; country?: string }
export interface SongCard { id: string; title: string; artist: string; artistId?: string; length?: number; albumId: string; album: string; year?: string }
export interface AlbumTrack { idx: number; disc: number; pos: number; title: string; artist: string; length?: number; recordingId: string }
export interface Edition { id: string; title: string; date?: string; country?: string; status?: string; format: string; tracks: number; note?: string }
export interface AlbumDetail extends AlbumCard {
  genres: string[];
  releaseId: string;
  editions: Edition[];
  tracks: AlbumTrack[];
  discs: number;
}

// ---- raw shapes (only the fields used) ----
interface Credit { name: string; joinphrase?: string; artist: { id: string; name: string } }
interface RawGroup {
  id: string; title: string; 'primary-type'?: string | null; 'secondary-types'?: string[];
  'first-release-date'?: string; 'artist-credit'?: Credit[]; genres?: { name: string; count: number }[]; releases?: RawRelease[];
}
interface RawTrack { position?: number; number: string; title: string; length: number | null; 'artist-credit'?: Credit[]; recording?: { id: string; length?: number | null; video?: boolean | null } }
interface RawRelease {
  id: string; title: string; date?: string; country?: string | null; status?: string | null; disambiguation?: string;
  'artist-credit'?: Credit[]; 'release-group'?: RawGroup;
  media?: { position?: number; format?: string | null; 'track-count': number; tracks?: RawTrack[] }[];
}
interface RawRecording { id: string; title: string; length?: number | null; 'artist-credit'?: Credit[]; releases?: RawRelease[]; 'first-release-date'?: string }
interface RawArtist { id: string; name: string; type?: string | null; disambiguation?: string; country?: string | null; genres?: { name: string; count: number }[]; 'life-span'?: { begin?: string | null; end?: string | null } }

// ---- cached, rate-limited fetching ----
let slot = Promise.resolve();
const inflight = new Map<string, Promise<unknown>>();

async function fetchJson(url: string, limited: boolean): Promise<unknown> {
  let last = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(1200 * attempt);
    if (limited) {
      const mine = slot;
      slot = mine.then(() => sleep(GAP));
      await mine;
    }
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      if (res.status === 204) return {};
      if (res.ok) return await res.json();
      if (res.status === 404 || res.status === 400) throw new UserError('MusicBrainz has no entry for that.', 404);
      last = `error ${res.status}`;
    } catch (e) {
      if (e instanceof UserError) throw e;
      last = errText((e as Error).cause ?? e);
    }
  }
  throw new UserError(`${new URL(url).host} isn't answering right now (${last}). Try again in a minute.`, 503);
}

async function cached<T>(url: string, ttl: number, limited = true): Promise<T> {
  const row = get<{ value: string; expires_at: number }>('SELECT value,expires_at FROM cache WHERE key=?', url);
  if (row && row.expires_at > now()) return JSON.parse(row.value) as T;
  const running = inflight.get(url);
  if (running) return running as Promise<T>;
  const p = (async () => {
    try {
      const value = await fetchJson(url, limited);
      run('INSERT INTO cache VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at', url, JSON.stringify(value), now() + ttl);
      return value as T;
    } catch (e) {
      if (row && (e as UserError).status !== 404) return JSON.parse(row.value) as T; // an old answer beats none
      throw e;
    } finally {
      inflight.delete(url);
    }
  })();
  inflight.set(url, p);
  return p;
}

const mb = <T>(p: string, params: Record<string, string | number>, ttl: number) =>
  cached<T>(`${MB}/ws/2/${p}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), fmt: 'json' })}`, ttl);

// ---- mapping ----
const credit = (c?: Credit[]) => (c ?? []).map((x) => x.name + (x.joinphrase ?? '')).join('') || 'Unknown artist';
const year = (d?: string) => (d && /^\d{4}/.test(d) ? d.slice(0, 4) : undefined);

const toCard = (g: RawGroup): AlbumCard => ({
  id: g.id,
  title: g.title,
  artist: credit(g['artist-credit']),
  artistId: g['artist-credit']?.[0]?.artist.id,
  year: year(g['first-release-date']),
  type: g['primary-type'] ?? undefined,
  secondary: g['secondary-types'] ?? [],
});

// ---- search ----
const lucene = (s: string) => s.replace(/[+\-!(){}[\]^"~*?:\\/&|]/g, '\\$&');

/** Every word must appear in one of the fields, so "radiohead in rainbows" works in any order. */
function everyWord(q: string, fields: string[], fuzzy = false) {
  const words = q.split(/\s+/).filter((w) => norm(w)).slice(0, 12);
  return words
    .map((w) => {
      const t = lucene(w.toLowerCase()) + (fuzzy && w.length > 3 ? '~1' : '');
      return `(${fields.map((f) => `${f}:${t}`).join(' OR ')})`;
    })
    .join(' AND ');
}

async function searchBoth<T>(q: string, one: (query: string) => Promise<T[]>, fields: string[], extra = '') {
  const strict = everyWord(q, fields);
  if (!strict) return [];
  const hits = await one(strict + extra);
  return hits.length ? hits : one(everyWord(q, fields, true) + extra);
}

export const searchAlbums = (q: string) =>
  searchBoth(q, async (query) => {
    const r = await mb<{ 'release-groups': RawGroup[] }>('release-group', { query, limit: 60 }, DAY);
    const nq = norm(q);
    const rank = (c: AlbumCard) =>
      (norm(c.title) === nq || norm(`${c.artist} ${c.title}`) === nq || norm(`${c.title} ${c.artist}`) === nq ? 0 : 2) +
      (c.type === 'Album' ? 0 : c.type === 'EP' ? 0.5 : 1) + (c.secondary?.length ? 1.5 : 0) + (c.type ? 0 : 1);
    return (r['release-groups'] ?? []).map(toCard).map((c, i) => ({ c, k: rank(c) + i / 30 })).sort((a, b) => a.k - b.k).map((x) => x.c);
  }, ['releasegroup', 'artist']);

export const searchArtists = (q: string): Promise<ArtistCard[]> =>
  searchBoth(q, async (query) => {
    const r = await mb<{ artists: RawArtist[] }>('artist', { query, limit: 30 }, DAY);
    return (r.artists ?? []).map((a) => ({ id: a.id, name: a.name, type: a.type ?? undefined, about: a.disambiguation || undefined, country: a.country ?? undefined }));
  }, ['artist', 'alias']);

function bestGroup(rec: RawRecording) {
  const list = (rec.releases ?? []).filter((r) => r['release-group']);
  const rank = (r: RawRelease) => {
    const g = r['release-group']!;
    return (r.status === 'Official' ? 0 : 4) + (g['secondary-types']?.length ? 3 : 0) + (g['primary-type'] === 'Album' ? 0 : g['primary-type'] === 'EP' ? 1 : 2);
  };
  return list.sort((a, b) => rank(a) - rank(b) || (a.date || '9999').localeCompare(b.date || '9999'))[0];
}

export const searchSongs = (q: string): Promise<SongCard[]> =>
  searchBoth(q, async (query) => {
    const r = await mb<{ recordings: RawRecording[] }>('recording', { query, limit: 100 }, DAY);
    const seen = new Set<string>();
    const out: SongCard[] = [];
    for (const rec of r.recordings ?? []) {
      const rel = bestGroup(rec);
      if (!rel) continue;
      const artist = credit(rec['artist-credit']);
      const key = `${norm(rec.title)}|${norm(artist)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: rec.id, title: rec.title, artist, artistId: rec['artist-credit']?.[0]?.artist.id,
        length: rec.length ?? undefined, albumId: rel['release-group']!.id, album: rel['release-group']!.title, year: year(rel.date),
      });
    }
    return out.slice(0, 40);
  }, ['recording', 'artist', 'release'], ' AND status:official');

// ---- lookups ----
export async function getArtist(id: string) {
  if (!MBID.test(id)) throw new UserError('Unknown artist.', 404);
  const a = await mb<RawArtist>(`artist/${id}`, { inc: 'genres' }, 7 * DAY);
  const albums: AlbumCard[] = [];
  for (let offset = 0; offset < 300; offset += 100) {
    const page = await mb<{ 'release-groups': RawGroup[]; 'release-group-count': number }>(
      'release-group', { artist: id, inc: 'artist-credits', limit: 100, offset, 'release-group-status': 'website-default' }, DAY);
    albums.push(...(page['release-groups'] ?? []).map(toCard));
    if (offset + 100 >= (page['release-group-count'] ?? 0)) break;
  }
  albums.sort((x, y) => (y.year ?? '').localeCompare(x.year ?? ''));
  const span = a['life-span'];
  return {
    id: a.id, name: a.name, type: a.type ?? undefined, about: a.disambiguation || undefined, country: a.country ?? undefined,
    years: span?.begin ? `${span.begin.slice(0, 4)} to ${span.end ? span.end.slice(0, 4) : 'now'}` : undefined,
    genres: topGenres(a.genres), albums,
  };
}

const topGenres = (g?: { name: string; count: number }[]) => (g ?? []).sort((a, b) => b.count - a.count).slice(0, 5).map((x) => x.name);

const AUDIO_ONLY = (f?: string | null) => !/dvd-video|blu-ray$|vhs/i.test(f ?? '');

/** Picks the edition most people mean: official, common track count, digital or CD, early. */
function pickEdition(list: RawRelease[]): RawRelease | undefined {
  const count = (r: RawRelease) => (r.media ?? []).reduce((n, m) => n + m['track-count'], 0);
  const official = list.filter((r) => r.status === 'Official' && count(r) > 0);
  const pool = official.length ? official : list.filter((r) => count(r) > 0);
  if (!pool.length) return list[0];
  const freq = new Map<number, number>();
  for (const r of pool) freq.set(count(r), (freq.get(count(r)) ?? 0) + 1);
  const rank = (r: RawRelease) => {
    const f = r.media?.[0]?.format ?? '';
    return -(freq.get(count(r)) ?? 0) * 10 + (/digital/i.test(f) ? 0 : /cd/i.test(f) ? 1 : 3) + (['XW', 'US', 'GB'].includes(r.country ?? '') ? 0 : 1);
  };
  return [...pool].sort((a, b) => rank(a) - rank(b) || (a.date || '9999').localeCompare(b.date || '9999'))[0];
}

export async function getAlbum(id: string, releaseId?: string): Promise<AlbumDetail> {
  if (!MBID.test(id) || (releaseId && !MBID.test(releaseId))) throw new UserError('Unknown album.', 404);
  const g = await mb<RawGroup>(`release-group/${id}`, { inc: 'artist-credits+releases+media+genres' }, 7 * DAY);
  const raw = g.releases ?? [];
  const chosen = releaseId ? raw.find((r) => r.id === releaseId) : pickEdition(raw);
  if (!chosen) throw new UserError('MusicBrainz lists no releases for this album yet.', 404);
  const rel = await mb<RawRelease>(`release/${chosen.id}`, { inc: 'recordings+artist-credits' }, 7 * DAY);
  const tracks: AlbumTrack[] = [];
  const media = (rel.media ?? []).filter((m) => AUDIO_ONLY(m.format));
  media.forEach((m, d) => {
    (m.tracks ?? []).forEach((t, i) => {
      if (t.recording?.video) return;
      tracks.push({
        idx: tracks.length, disc: d + 1, pos: t.position ?? i + 1, title: t.title,
        artist: credit(t['artist-credit'] ?? rel['artist-credit']),
        length: t.length ?? t.recording?.length ?? undefined, recordingId: t.recording?.id ?? t.number,
      });
    });
  });
  const formats = (r: RawRelease) => {
    const c = new Map<string, number>();
    for (const m of r.media ?? []) c.set(m.format ?? 'Unknown', (c.get(m.format ?? 'Unknown') ?? 0) + 1);
    return [...c].map(([f, n]) => (n > 1 ? `${n}x ${f}` : f)).join(' + ') || 'Unknown';
  };
  return {
    ...toCard(g),
    genres: topGenres(g.genres),
    releaseId: chosen.id,
    editions: raw.map((r) => ({
      id: r.id, title: r.title, date: r.date || undefined, country: r.country ?? undefined, status: r.status ?? undefined,
      format: formats(r), tracks: (r.media ?? []).reduce((n, m) => n + m['track-count'], 0), note: r.disambiguation || undefined,
    })).sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999')),
    tracks,
    discs: media.length,
  };
}

// ---- discover, from ListenBrainz (same people as MusicBrainz, no key needed) ----
export async function trending(range: string): Promise<AlbumCard[]> {
  const r = await cached<{ payload?: { release_groups?: { release_group_mbid?: string | null; release_group_name: string; artist_name: string; artist_mbids?: string[] }[] } }>(
    `${LB}/1/stats/sitewide/release-groups?range=${range}&count=50`, 12 * HOUR, false);
  return (r.payload?.release_groups ?? [])
    .filter((x) => x.release_group_mbid)
    .map((x) => ({ id: x.release_group_mbid!, title: x.release_group_name, artist: x.artist_name, artistId: x.artist_mbids?.[0] }));
}

export async function fresh(): Promise<AlbumCard[]> {
  const r = await cached<{ payload?: { releases?: { release_group_mbid?: string | null; release_name: string; artist_credit_name: string; artist_mbids?: string[]; release_date?: string; release_group_primary_type?: string | null; release_group_secondary_type?: string | null; listen_count?: number }[] } }>(
    `${LB}/1/explore/fresh-releases/?days=21&sort=release_date&past=true&future=false`, 6 * HOUR, false);
  const seen = new Set<string>();
  return (r.payload?.releases ?? [])
    .filter((x) => x.release_group_mbid && ['Album', 'EP'].includes(x.release_group_primary_type ?? '') && !x.release_group_secondary_type)
    .sort((a, b) => (b.listen_count ?? 0) - (a.listen_count ?? 0))
    .filter((x) => !seen.has(x.release_group_mbid!) && seen.add(x.release_group_mbid!))
    .slice(0, 50)
    .map((x) => ({ id: x.release_group_mbid!, title: x.release_name, artist: x.artist_credit_name, artistId: x.artist_mbids?.[0], year: year(x.release_date), type: x.release_group_primary_type ?? undefined }));
}

// ---- cover art, kept on disk ----
const coverGate = new Semaphore(6);
const coverRunning = new Map<string, Promise<string | null>>();

/** Path to a cached cover, or null when the archive has none. */
export function cover(id: string, size: 250 | 500): Promise<string | null> {
  if (!MBID.test(id)) return Promise.resolve(null);
  const file = path.join(DATA_DIR, 'covers', `${id.toLowerCase()}-${size}.jpg`);
  const running = coverRunning.get(file);
  if (running) return running;
  const p = (async () => {
    if (await exists(file)) return file;
    const missing = `nocover:${id}`;
    if ((get<{ expires_at: number }>('SELECT expires_at FROM cache WHERE key=?', missing)?.expires_at ?? 0) > now()) return null;
    return coverGate.run(async () => {
      try {
        const res = await fetch(`${CAA}/release-group/${id}/front-${size}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
        if (res.status === 404 || res.status === 400) {
          run('INSERT INTO cache VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET expires_at=excluded.expires_at', missing, '1', now() + 2 * DAY);
          return null;
        }
        if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(tmp, Buffer.from(await res.arrayBuffer()));
        await fs.rename(tmp, file);
        return file;
      } catch (e) {
        log('Cover download failed:', id, errText(e));
        return null;
      }
    });
  })().finally(() => coverRunning.delete(file));
  coverRunning.set(file, p);
  return p;
}
