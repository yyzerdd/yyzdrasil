import type { QualityId } from './settings.ts';
import { QUALITIES } from './settings.ts';
import type { SlskFile, SlskResponse } from './slskd.ts';
import type { AlbumTrack } from './musicbrainz.ts';
import { containsWords, core, norm, sha, similarity } from './util.ts';

export interface Target {
  kind: 'album' | 'track';
  artist: string;
  album: string;
  year?: string;
  /** What to download: every track of the album, or the one song. */
  tracks: AlbumTrack[];
}
export interface CandidateFile { filename: string; name: string; size: number; length?: number; trackIdx: number | null }
export interface Candidate {
  id: string;
  username: string;
  folder: string;
  files: CandidateFile[];
  matched: number;
  wanted: number;
  extras: number;
  quality: QualityId;
  detail: string;
  size: number;
  freeSlot: boolean;
  queue: number;
  speed: number;
  score: number;
  /** Reasons automatic picking skips this one. Empty means it is a good match. */
  rejections: string[];
}

const LOSSLESS = new Set(['wav', 'ape', 'wv', 'aif', 'aiff', 'alac', 'tta']);
const AUDIO = new Set(['flac', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wma', ...LOSSLESS]);

export const extOf = (name: string) => /\.([a-z0-9]{2,5})$/i.exec(name)?.[1].toLowerCase() ?? '';
export const isAudio = (name: string) => AUDIO.has(extOf(name));

const kbps = (f: SlskFile) => f.bitRate || (f.length ? Math.round((f.size * 8) / f.length / 1000) : 0);

export function fileQuality(f: SlskFile): QualityId {
  const ext = extOf(f.filename);
  const rate = kbps(f);
  if (ext === 'flac') return (f.bitDepth ?? (rate > 1600 ? 24 : 16)) > 16 ? 'flac24' : 'flac16';
  if (LOSSLESS.has(ext) || (ext === 'm4a' && rate > 450)) return 'lossless';
  if (ext === 'mp3') {
    if (rate >= 315) return 'mp3_320';
    if (rate >= 225 || (f.isVariableBitRate && rate >= 200)) return 'mp3_v0';
    return rate >= 160 ? 'mp3_192' : 'low';
  }
  if (ext === 'wma') return 'low';
  return rate === 0 || rate >= 120 ? 'aac_ogg' : 'low';
}

function describe(f: SlskFile, q: QualityId) {
  const ext = extOf(f.filename).toUpperCase();
  if (q === 'flac24' || q === 'flac16' || q === 'lossless') {
    const depth = f.bitDepth ? `${f.bitDepth}-bit` : '';
    const rate = f.sampleRate ? `${+(f.sampleRate / 1000).toFixed(1)} kHz` : '';
    return [ext, depth, rate].filter(Boolean).join(' ');
  }
  const r = kbps(f);
  return [ext, f.isVariableBitRate ? 'VBR' : '', r ? `${r} kbps` : ''].filter(Boolean).join(' ');
}

const DISC = /^(?:cd|dis[ck]|disque|vinyl|lp)[\s._-]*0*(\d{1,2})\b/i;

interface Parsed { f: SlskFile; name: string; disc?: number; num?: number; title: string }

function parse(f: SlskFile, disc?: number): Parsed {
  const name = f.filename.split(/[\\/]/).pop()!;
  let stem = name.replace(/\.[^.]+$/, '');
  let num: number | undefined;
  const dn = /^(\d)[-.](\d{1,2})(?=[\s._-]+\D)/.exec(stem);
  const packed = /^([1-9])(\d{2})(?=[\s._-]+)/.exec(stem);
  const plain = /^\(?(\d{1,3})\)?(?=[\s._)-]+)/.exec(stem);
  // "Artist - Album - 03 - Title" and "Artist - 03 Title"
  const inner = /[\s_]-[\s_]*(\d{1,2})[\s._-]+(?=\D)/.exec(stem);
  if (dn) { disc ??= +dn[1]; num = +dn[2]; stem = stem.slice(dn[0].length); }
  else if (packed) { disc ??= +packed[1]; num = +packed[2]; stem = stem.slice(packed[0].length); }
  else if (plain) { num = +plain[1]; stem = stem.slice(plain[0].length); }
  else if (inner) { num = +inner[1]; stem = stem.slice(inner.index + inner[0].length); }
  return { f, name, disc, num, title: stem.replace(/_/g, ' ').replace(/^[\s.)-]+/, '') };
}

function titleScore(p: Parsed, t: AlbumTrack, artist: string): number {
  const file = p.title;
  // "Artist - Title" leftovers
  const withoutArtist = norm(file).startsWith(`${norm(artist)} `) ? norm(file).slice(norm(artist).length + 1) : norm(file);
  let best = Math.max(similarity(file, t.title), similarity(withoutArtist, t.title), similarity(core(file), core(t.title)) * 0.97);
  if (norm(core(t.title)).length >= 4 && containsWords(file, core(t.title))) best = Math.max(best, 0.85);
  return best;
}

const lengthGap = (f: SlskFile, t: AlbumTrack) => (f.length && t.length ? Math.abs(f.length - t.length / 1000) : null);

function pairScore(p: Parsed, t: AlbumTrack, artist: string, discs: number): number {
  const title = titleScore(p, t, artist);
  const gap = lengthGap(p.f, t);
  const sameNum = p.num === t.pos && (p.disc === undefined || discs === 1 || p.disc === t.disc);
  let s = title;
  if (sameNum) s += 0.25;
  else if (p.num !== undefined) s -= 0.08;
  if (p.disc !== undefined && discs > 1 && p.disc !== t.disc) s -= 0.3;
  if (gap !== null) s += gap <= 3 ? 0.2 : gap <= 8 ? 0.05 : gap > 25 ? -0.35 : -0.1;
  // A track in the right place with the right length counts even when the name is in another script.
  const placed = sameNum && gap !== null && gap <= 3;
  return title >= 0.55 || placed ? s : 0;
}

const OTHER_VERSIONS = ['live', 'karaoke', 'instrumental', 'instrumentals', 'tribute', 'cover', 'covers', 'remix', 'remixes', 'demo', 'demos', 'acoustic', 'bootleg', '8d', 'nightcore', 'slowed'];

export function rank(target: Target, responses: SlskResponse[], quality: { id: QualityId; enabled: boolean }[]): Candidate[] {
  const discs = Math.max(1, ...target.tracks.map((t) => t.disc));
  const order = new Map(quality.map((q, i) => [q.id, q.enabled ? i : -1]));
  const known = norm(`${target.artist} ${target.album} ${target.tracks.map((t) => t.title).join(' ')}`).split(' ');
  const oddWords = OTHER_VERSIONS.filter((w) => !known.includes(w));
  const various = /^various artists$/i.test(target.artist);
  const out: Candidate[] = [];

  for (const r of responses) {
    const groups = new Map<string, Parsed[]>();
    for (const f of r.files ?? []) {
      if (!isAudio(f.filename) || !f.size) continue;
      const parts = f.filename.split(/[\\/]/);
      parts.pop();
      const m = DISC.exec(parts.at(-1) ?? '');
      if (m) parts.pop();
      const key = target.kind === 'track' ? f.filename : parts.join('\\');
      const list = groups.get(key) ?? [];
      list.push(parse(f, m ? +m[1] : undefined));
      groups.set(key, list);
    }

    for (const [key, all] of groups) {
      // A folder can hold the same album twice (FLAC and MP3), so each type is its own result.
      const byExt = new Map<string, Parsed[]>();
      for (const p of all) byExt.set(extOf(p.name), [...(byExt.get(extOf(p.name)) ?? []), p]);
      for (const [ext, files] of byExt) {
        const pairs: { p: Parsed; t: AlbumTrack; s: number }[] = [];
        for (const p of files) for (const t of target.tracks) {
          const s = pairScore(p, t, target.artist, discs);
          if (s > 0) pairs.push({ p, t, s });
        }
        pairs.sort((a, b) => b.s - a.s);
        const usedFile = new Map<Parsed, number>();
        const usedTrack = new Set<number>();
        for (const { p, t } of pairs) {
          if (usedFile.has(p) || usedTrack.has(t.idx)) continue;
          usedFile.set(p, t.idx);
          usedTrack.add(t.idx);
        }
        const matched = usedFile.size;
        if (!matched || (target.kind === 'album' && matched < Math.min(2, target.tracks.length))) continue;

        const used = [...usedFile.keys()];
        const byIdx = new Map(target.tracks.map((t) => [t.idx, t]));
        const qualities = used.map((p) => fileQuality(p.f));
        // Judge a folder by its worst file.
        const place = (q: QualityId) => { const i = order.get(q) ?? -1; return i < 0 ? 100 + Object.keys(QUALITIES).indexOf(q) : i; };
        const worst = qualities.reduce((a, b) => (place(b) > place(a) ? b : a));
        const sample = used[qualities.indexOf(worst)].f;

        const folder = target.kind === 'track' ? key.split(/[\\/]/).slice(0, -1).join('\\') : key;
        const tail = key.split('\\').slice(-3).join(' ');
        const hasArtist = various || containsWords(tail, target.artist) || containsWords(key, target.artist) || used.some((p) => containsWords(p.name, target.artist));
        const hasAlbum = containsWords(tail, core(target.album)) || similarity(core(key.split('\\').at(-1) ?? ''), target.album) > 0.6;
        const badLength = used.filter((p) => { const g = lengthGap(p.f, byIdx.get(usedFile.get(p)!)!); return g !== null && g > 10; }).length;
        const wanted = target.tracks.length;
        const extras = files.length - matched;
        const rejections: string[] = [];

        if (matched < wanted) rejections.push(`Only ${matched} of ${wanted} tracks`);
        if ((order.get(worst) ?? -1) < 0) rejections.push(`${QUALITIES[worst]} is turned off in quality settings`);
        if (!hasArtist && !(target.kind === 'album' && hasAlbum && matched >= 5)) rejections.push('Artist name not found in the path');
        if (target.kind === 'album' && !hasAlbum && matched < wanted) rejections.push('Folder name does not look like this album');
        if (badLength > matched * 0.25) rejections.push(target.kind === 'track' ? 'Length is off, probably another version' : `${badLength} tracks have the wrong length`);
        if (target.kind === 'album' && extras > Math.max(3, wanted * 0.5)) rejections.push(`${extras} extra files, probably another edition`);
        const lastTwo = norm(target.kind === 'track' ? `${key.split('\\').slice(-2).join(' ')}` : key.split('\\').at(-1)).split(' ');
        const odd = oddWords.find((w) => lastTwo.includes(w));
        if (odd) rejections.push(`Looks like a ${odd} version`);

        const q = order.get(worst) ?? -1;
        const speed = Math.min(1, r.uploadSpeed / 5_000_000);
        const score = Math.round(
          (matched / wanted) * 500 +
          (q < 0 ? -150 : 300 - q * 70) +
          (r.hasFreeUploadSlot ? 80 : 40 - Math.min(110, r.queueLength * 2)) +
          speed * 60 +
          (hasArtist ? 30 : 0) + (hasAlbum ? 40 : 0) -
          Math.min(40, extras * 8) - badLength * 15 - (odd ? 150 : 0),
        );
        const order2 = (p: Parsed) => usedFile.get(p) ?? 9999;
        // For an album only matched files are fetched, so bonus junk never lands in the library.
        out.push({
          id: sha(`${r.username}|${key}|${ext}`).slice(0, 16),
          username: r.username,
          folder,
          files: [...files].sort((a, b) => order2(a) - order2(b)).map((p) => ({ filename: p.f.filename, name: p.name, size: p.f.size, length: p.f.length ?? undefined, trackIdx: usedFile.get(p) ?? null })),
          matched, wanted, extras,
          quality: worst, detail: describe(sample, worst),
          size: used.reduce((n, p) => n + p.f.size, 0),
          freeSlot: r.hasFreeUploadSlot, queue: r.queueLength, speed: r.uploadSpeed,
          score, rejections,
        });
      }
    }
  }
  return out.sort((a, b) => Number(a.rejections.length > 0) - Number(b.rejections.length > 0) || b.score - a.score);
}

/**
 * Words for a Soulseek search. Clients split file names at punctuation, so "Marguerite's" is stored as
 * "marguerite" and "s", and has to be asked for that way or left out.
 */
function searchWords(s: string, accents = false): string {
  let text = core(s).toLowerCase().normalize(accents ? 'NFC' : 'NFKD');
  if (!accents) text = text.replace(/\p{M}/gu, '');
  const raw = text.split(/\s+/);
  const plain = raw.filter((w) => !/\p{L}['’`´]\p{L}/u.test(w) && /[\p{L}\p{N}]/u.test(w));
  return (plain.length >= 2 ? plain : raw).join(' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Search texts to try in order, stopping once there are enough good results. */
export function queries(target: Target): string[] {
  const various = /^various artists$/i.test(target.artist);
  const name = target.kind === 'track' ? target.tracks[0].title : target.album;
  const artist = various ? '' : searchWords(target.artist);
  const what = searchWords(name);
  const list = [`${artist} ${what}`];
  const accented = `${various ? '' : searchWords(target.artist, true)} ${searchWords(name, true)}`;
  if (/[^\x00-\x7f]/.test(accented)) list.push(accented);
  // Some artist names are silently blocked by the Soulseek server. A wildcard gets around it.
  if (artist) list.push(`${artist.split(' ').map((w) => (w.length > 3 ? `*${w.slice(1)}` : w)).join(' ')} ${what}`);
  if (target.kind === 'album' && what.length < 6) {
    const longest = target.tracks.map((t) => searchWords(t.title)).sort((a, b) => b.length - a.length)[0];
    if (longest) list.push(`${artist} ${longest}`);
  }
  if (what.split(' ').length > 1) list.push(what);
  return [...new Set(list.map((s) => s.trim()).filter((s) => s.length > 2))];
}
