import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import { all, get, run, tx } from './db.ts';
import { refreshJellyfin } from './jellyfin.ts';
import { extOf, isAudio } from './matcher.ts';
import type { AlbumCard } from './musicbrainz.ts';
import { settings } from './settings.ts';
import { core, errText, exists, isInside, log, MBID, moveFile, norm, now, UserError } from './util.ts';

export interface AlbumRow { id: number; key: string; dir: string; artist: string; title: string; match: string; year: string | null; rg_mbid: string | null; expected: number | null; added_at: number }
export interface TrackRow {
  id: number; album_id: number; path: string; title: string; artist: string; disc: number; track: number; duration: number | null;
  format: string | null; bitrate: number | null; sample_rate: number | null; bit_depth: number | null; size: number; mtime: number; recording_mbid: string | null;
}

const matchKey = (artist: string, title: string) => `${norm(artist)}|${norm(core(title))}`;
const DISC_DIR = /^(?:cd|dis[ck])[\s._-]*\d{1,2}\b/i;

/** Known facts that win over whatever the file's tags say. */
export interface Known { artist: string; album: string; year?: string; rg?: string; expected?: number; title?: string; trackArtist?: string; disc?: number; track?: number; recording?: string }

export async function addFile(file: string, known?: Known) {
  const st = await fs.stat(file);
  const meta = await parseFile(file, { duration: false, skipCovers: true });
  const c = meta.common;
  const f = meta.format;
  const dirName = path.dirname(file);
  const dir = DISC_DIR.test(path.basename(dirName)) ? path.dirname(dirName) : dirName;
  const stem = path.basename(file).replace(/\.[^.]+$/, '');
  const album = known?.album ?? c.album ?? path.basename(dir);
  const artist = known?.artist ?? c.albumArtist ?? c.artist ?? 'Unknown artist';
  const rgTag = known?.rg ?? c.mbReleaseGroupId;
  const rg = rgTag && MBID.test(rgTag) ? rgTag.toLowerCase() : null;
  const rawYear = known?.year ?? c.originalDate?.slice(0, 4) ?? c.year?.toString();
  const year = rawYear && /^\d{4}$/.test(rawYear) ? rawYear : null;
  const expected = known?.expected ?? ((c.discTotal ?? 1) > 1 ? null : c.trackTotal || null);
  const key = `${dir}|${norm(album)}`;
  return tx(() => {
    run(
      `INSERT INTO albums(key,dir,artist,title,match,year,rg_mbid,expected,added_at) VALUES(?,?,?,?,?,?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET artist=excluded.artist,title=excluded.title,match=excluded.match,
         year=COALESCE(excluded.year,year), rg_mbid=COALESCE(excluded.rg_mbid,rg_mbid), expected=COALESCE(excluded.expected,expected)`,
      key, dir, artist, album, matchKey(artist, album), year, rg, expected, known ? now() : Math.round(st.mtimeMs),
    );
    const albumId = get<{ id: number }>('SELECT id FROM albums WHERE key=?', key)!.id;
    run(
      `INSERT INTO tracks(album_id,path,title,artist,disc,track,duration,format,bitrate,sample_rate,bit_depth,size,mtime,recording_mbid)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(path) DO UPDATE SET album_id=excluded.album_id,title=excluded.title,artist=excluded.artist,disc=excluded.disc,track=excluded.track,
         duration=excluded.duration,format=excluded.format,bitrate=excluded.bitrate,sample_rate=excluded.sample_rate,bit_depth=excluded.bit_depth,
         size=excluded.size,mtime=excluded.mtime,recording_mbid=excluded.recording_mbid`,
      albumId, file, known?.title ?? c.title ?? stem, known?.trackArtist ?? c.artist ?? artist, known?.disc ?? c.discNumber ?? 1, known?.track ?? c.trackNumber ?? 0,
      f.duration ?? null, extOf(file).toUpperCase(), f.bitrate ? Math.round(f.bitrate / 1000) : null, f.sampleRate ?? null, f.bitsPerSample ?? null,
      st.size, Math.round(st.mtimeMs), known?.recording ?? c.mbRecordingId ?? null,
    );
    return albumId;
  });
}

const dropEmptyAlbums = () => run('DELETE FROM albums WHERE id NOT IN (SELECT album_id FROM tracks)');

// ---- scanning ----
export const scanState = { running: false, done: 0, total: 0, message: '', finishedAt: 0 };

async function walk(dir: string, out: string[]) {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    throw new Error(`Can't read ${dir}: ${errText(e)}`);
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === '@eaDir') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.isFile() && isAudio(e.name)) out.push(p);
  }
}

export async function scan() {
  const root = settings().library.musicPath;
  if (scanState.running || !root) return;
  Object.assign(scanState, { running: true, done: 0, total: 0, message: 'Looking for music files' });
  try {
    const files: string[] = [];
    await walk(path.resolve(root), files);
    const known = new Map(all<{ path: string; size: number; mtime: number }>('SELECT path,size,mtime FROM tracks').map((t) => [t.path, t]));
    if (!files.length && known.size) {
      // Far more likely an unplugged drive than an emptied library.
      scanState.message = 'The music folder looks empty, so nothing was changed. Is the drive connected?';
      return;
    }
    scanState.total = files.length;
    let bad = 0;
    for (const file of files) {
      const k = known.get(file);
      known.delete(file);
      try {
        const st = await fs.stat(file);
        if (!k || k.size !== st.size || k.mtime !== Math.round(st.mtimeMs)) await addFile(file);
      } catch (e) {
        bad++;
        log('Skipped unreadable file:', file, errText(e));
      }
      scanState.done++;
    }
    for (const gone of known.keys()) if (!(await exists(gone))) run('DELETE FROM tracks WHERE path=?', gone);
    dropEmptyAlbums();
    scanState.message = `${files.length} songs${bad ? `, ${bad} unreadable files skipped` : ''}`;
  } catch (e) {
    scanState.message = errText(e);
    log('Library scan stopped:', errText(e));
  } finally {
    scanState.running = false;
    scanState.finishedAt = now();
  }
}

// ---- what is already here ----
export type Status = 'available' | 'partial' | 'pending' | 'working' | undefined;

export function findAlbum(card: { id: string; artist: string; title: string }): AlbumRow | undefined {
  return get<AlbumRow>('SELECT * FROM albums WHERE rg_mbid=? ORDER BY id LIMIT 1', card.id.toLowerCase())
    ?? get<AlbumRow>('SELECT * FROM albums WHERE rg_mbid IS NULL AND match=? LIMIT 1', matchKey(card.artist, card.title));
}

/** Folder an album already lives in, unless it shares that folder with other albums. */
export function homeOf(row: AlbumRow | undefined): string | undefined {
  const root = settings().library.musicPath;
  if (!row || !isInside(root, row.dir)) return undefined;
  return get<{ n: number }>('SELECT COUNT(*) n FROM albums WHERE dir=?', row.dir)!.n === 1 ? row.dir : undefined;
}

/** Joins two library entries that turned out to be the same album. */
export function mergeAlbums(from: number, into: number) {
  run('UPDATE tracks SET album_id=? WHERE album_id=?', into, from);
  dropEmptyAlbums();
}

export const albumTracks = (id: number) => all<TrackRow>('SELECT * FROM tracks WHERE album_id=? ORDER BY disc,track,title', id);

export function withStatus<T extends AlbumCard>(cards: T[]): (T & { status: Status })[] {
  return cards.map((c) => {
    const job = get<{ status: string }>(`SELECT status FROM jobs WHERE rg_mbid=? AND kind='album' AND status IN ('pending','searching','downloading','importing') LIMIT 1`, c.id);
    let status: Status = job ? (job.status === 'pending' ? 'pending' : 'working') : undefined;
    if (!status) {
      const a = findAlbum(c);
      if (a) {
        const n = get<{ n: number }>('SELECT COUNT(*) n FROM tracks WHERE album_id=?', a.id)!.n;
        status = a.expected && n < a.expected ? 'partial' : 'available';
      }
    }
    return { ...c, status };
  });
}

/** Library file for one MusicBrainz track, if there is one. */
export function matchTrack(rows: TrackRow[], t: { recordingId: string; title: string; disc: number; pos: number }) {
  return rows.find((r) => r.recording_mbid === t.recordingId) ?? rows.find((r) => norm(core(r.title)) === norm(core(t.title)) && (r.track === t.pos || !r.track))
    ?? rows.find((r) => norm(r.title) === norm(t.title));
}

// ---- deleting ----
async function removeFile(file: string) {
  const { musicPath, recyclePath } = settings().library;
  const root = await fs.realpath(musicPath).catch(() => path.resolve(musicPath));
  const folder = await fs.realpath(path.dirname(file)).catch(() => null);
  if (!folder) return; // folder already gone
  const real = path.join(folder, path.basename(file));
  // Never touch anything outside the music folder, whatever the database says.
  if (!musicPath || !isInside(root, real)) throw new UserError(`${path.basename(file)} is outside the music folder, so it was left alone.`);
  if (!(await exists(real))) return;
  if (recyclePath) {
    let to = path.join(recyclePath, path.relative(root, real));
    if (await exists(to)) to = to.replace(/(\.[^.]+)?$/, ` (${Date.now()})$1`);
    await moveFile(real, to);
  } else {
    await fs.unlink(real);
  }
}

const LEFTOVER = /\.(jpe?g|png|gif|webp|bmp|cue|log|m3u8?|nfo|txt|lrc|sfv|md5|pls|accurip|url|ini|db)$/i;

/** Clears artwork, logs and now-empty folders once a folder has no music left. */
async function tidy(dir: string) {
  const root = path.resolve(settings().library.musicPath);
  let at = path.resolve(dir);
  while (isInside(root, at)) {
    const entries = await fs.readdir(at, { withFileTypes: true }).catch(() => null);
    if (!entries) { at = path.dirname(at); continue; }
    if (entries.some((e) => e.isDirectory() || !LEFTOVER.test(e.name))) return;
    for (const e of entries) await removeFile(path.join(at, e.name));
    await fs.rmdir(at).catch(() => {});
    at = path.dirname(at);
  }
}

export async function deleteTracks(rows: TrackRow[]) {
  const dirs = new Set<string>();
  for (const t of rows) {
    try {
      await removeFile(t.path);
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError(`Couldn't delete ${path.basename(t.path)}: ${errText(e)}`, 500);
    }
    run('DELETE FROM tracks WHERE id=?', t.id);
    dirs.add(path.dirname(t.path));
  }
  for (const d of dirs) await tidy(d).catch((e) => log('Cleanup failed:', d, errText(e)));
  dropEmptyAlbums();
  refreshJellyfin();
}

/** Cover stored next to or inside the files. */
export async function localCover(albumId: number): Promise<{ data: Buffer; type: string } | null> {
  const a = get<AlbumRow>('SELECT * FROM albums WHERE id=?', albumId);
  if (!a) return null;
  for (const name of ['cover.jpg', 'folder.jpg', 'front.jpg', 'cover.png', 'folder.png', 'Cover.jpg', 'Folder.jpg']) {
    const p = path.join(a.dir, name);
    const st = await fs.stat(p).catch(() => null);
    if (st?.isFile() && st.size < 15e6) return { data: await fs.readFile(p), type: name.endsWith('png') ? 'image/png' : 'image/jpeg' };
  }
  const t = albumTracks(albumId)[0];
  const pic = t && (await parseFile(t.path, { duration: false }).catch(() => null))?.common.picture?.[0];
  return pic && /^image\/(jpeg|jpg|png|webp)$/.test(pic.format) ? { data: Buffer.from(pic.data), type: pic.format } : null;
}
