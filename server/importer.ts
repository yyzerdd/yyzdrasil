import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import { File as TagFile, Picture } from 'node-taglib-sharp';
import { refreshJellyfin } from './jellyfin.ts';
import { addFile, albumTracks, deleteTracks, findAlbum, homeOf, mergeAlbums } from './library.ts';
import type { Candidate, CandidateFile, Target } from './matcher.ts';
import { extOf } from './matcher.ts';
import { cover, type AlbumTrack } from './musicbrainz.ts';
import { settings, type Settings } from './settings.ts';
import { errText, exists, isInside, log, moveFile, safeName, similarity, UserError } from './util.ts';

export interface ImportInfo { target: Target; rg: string; releaseId: string; artistId?: string; expected: number; discs: number; genres: string[] }

/** The download is fine as a transfer but the file itself is no good. */
export class BadFileError extends Error {}

const FOLDER_TOKENS = ['artist', 'album', 'year'];
const FILE_TOKENS = [...FOLDER_TOKENS, 'disc', 'track', 'title', 'trackartist'];

export function checkTemplates(lib: Settings['library']) {
  const check = (tpl: string, allowed: string[], must: string, label: string) => {
    for (const m of tpl.matchAll(/\{([^}]*)\}/g)) if (!allowed.includes(m[1])) throw new UserError(`${label}: {${m[1]}} is not a known placeholder.`);
    if (!tpl.includes(must)) throw new UserError(`${label} must contain ${must}.`);
    if (tpl.split(/[\\/]/).some((s) => s.trim() === '..' || s.trim() === '.')) throw new UserError(`${label} can't contain . or .. folders.`);
  };
  check(lib.albumFolder, FOLDER_TOKENS, '{album}', 'Album folder');
  check(lib.fileName, FILE_TOKENS, '{title}', 'File name');
  if (/[\\/]/.test(lib.fileName)) throw new UserError("File name can't contain slashes.");
}

export function destination(info: ImportInfo, t: AlbumTrack, ext: string, lib = settings().library): string {
  const values: Record<string, string> = {
    artist: info.target.artist, album: info.target.album, year: info.target.year ?? '',
    disc: info.discs > 1 ? `${t.disc}-` : '', track: String(t.pos).padStart(2, '0'), title: t.title, trackartist: t.artist,
  };
  const fill = (seg: string) =>
    safeName(seg.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '').replace(/\(\s*\)|\[\s*\]/g, '').trim());
  const folders = lib.albumFolder.split(/[\\/]/).filter((s) => s.trim()).map(fill);
  const out = path.join(path.resolve(lib.musicPath), ...folders, `${fill(lib.fileName)}.${ext}`);
  if (!isInside(lib.musicPath, out)) throw new Error('Refusing to write outside the music folder');
  return out;
}

const flat = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').normalize('NFC').toLowerCase();

/** Finds what slskd saved. Newer versions use our own folder, older ones the uploader's folder name. */
async function locate(file: CandidateFile, folders: string[]): Promise<string | null> {
  const want = flat(file.name);
  for (const dir of folders) {
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const same = names.filter((n) => extOf(n) === extOf(file.name));
    const exact = same.find((n) => flat(n) === want);
    if (exact) return path.join(dir, exact);
    // slskd adds a suffix when the name was already taken.
    const stem = want.replace(/\.[^.]+$/, '');
    for (const n of same) {
      if (!flat(n).startsWith(stem)) continue;
      const p = path.join(dir, n);
      if ((await fs.stat(p)).size === file.size) return p;
    }
  }
  return null;
}

export async function findDownloads(candidate: Candidate, attemptDirs: string[]): Promise<Map<number, string>> {
  const root = settings().slskd.downloadsPath;
  if (!root || !(await exists(root)))
    throw new UserError(`The Soulseek downloads folder ${root ? `(${root}) can't be found` : 'is not set'}. Fix it in Settings, then press Retry.`);
  const folders = attemptDirs.map((d) => path.join(root, d));
  const found = new Map<number, string>();
  const missing: string[] = [];
  for (const f of candidate.files) {
    if (f.trackIdx === null) continue;
    const parent = f.filename.split(/[\\/]/).at(-2) ?? '';
    const p = await locate(f, [...folders, path.join(root, safeSegment(parent)), root]);
    if (p) found.set(f.trackIdx, p);
    else missing.push(f.name);
  }
  if (missing.length)
    throw new UserError(`slskd finished, but ${missing.length === 1 ? `${missing[0]} is` : `${missing.length} files are`} not in ${root}. The downloads folder in Settings has to be the same folder slskd saves to.`);
  return found;
}
const safeSegment = (s: string) => { const x = s.replace(/[<>:"|?*\u0000-\u001f]/g, '_'); return x === '..' || x === '.' ? '_' : x; };

/** Opens each file to be sure it is playable and about as long as it should be. */
export async function verify(found: Map<number, string>, tracks: AlbumTrack[], strict: boolean) {
  for (const [idx, file] of found) {
    const t = tracks.find((x) => x.idx === idx)!;
    let seconds: number | undefined;
    try {
      seconds = (await parseFile(file, { duration: true, skipCovers: true })).format.duration;
    } catch (e) {
      throw new BadFileError(`${path.basename(file)} is damaged (${errText(e)})`);
    }
    if (!seconds) throw new BadFileError(`${path.basename(file)} is damaged`);
    if (strict && t.length && Math.abs(seconds - t.length / 1000) > Math.max(20, t.length / 5000))
      throw new BadFileError(`${path.basename(file)} runs ${Math.round(seconds)} s instead of ${Math.round(t.length / 1000)} s`);
  }
}

function writeTags(file: string, info: ImportInfo, t: AlbumTrack, picture: string | null) {
  const f = TagFile.createFromPath(file);
  try {
    const g = f.tag;
    g.title = t.title;
    g.performers = [t.artist];
    g.albumArtists = [info.target.artist];
    g.album = info.target.album;
    g.track = t.pos;
    g.trackCount = info.target.kind === 'album' ? info.target.tracks.filter((x) => x.disc === t.disc).length : 0;
    g.disc = t.disc;
    g.discCount = info.discs;
    if (info.target.year) g.year = Number(info.target.year);
    if (info.genres.length) g.genres = info.genres;
    g.musicBrainzReleaseGroupId = info.rg;
    g.musicBrainzReleaseId = info.releaseId;
    g.musicBrainzTrackId = t.recordingId;
    if (info.artistId) g.musicBrainzReleaseArtistId = info.artistId;
    if (picture) g.pictures = [Picture.fromPath(picture)];
    f.save();
  } finally {
    f.dispose();
  }
}

/** Tags, renames and files everything away. Returns the library album id. */
export async function importFiles(info: ImportInfo, found: Map<number, string>): Promise<number> {
  const lib = settings().library;
  if (!lib.musicPath || !(await exists(lib.musicPath)))
    throw new UserError(`The music folder ${lib.musicPath ? `(${lib.musicPath}) can't be found` : 'is not set'}. Fix it in Settings, then press Retry.`);
  const art = await cover(info.rg, 500);
  // Music that was here before keeps its folder, so an album never ends up split in two.
  const before = findAlbum({ id: info.rg, artist: info.target.artist, title: info.target.album });
  const home = homeOf(before);
  let albumId = 0;
  const kept: string[] = [];
  for (const [idx, from] of found) {
    const t = info.target.tracks.find((x) => x.idx === idx)!;
    if (lib.writeTags) {
      try {
        writeTags(from, info, t, art);
      } catch (e) {
        log('Could not write tags:', path.basename(from), errText(e));
      }
    }
    const planned = destination(info, t, extOf(from));
    const to = home ? path.join(home, path.basename(planned)) : planned;
    await moveFile(from, to);
    kept.push(to);
    albumId = await addFile(to, {
      artist: info.target.artist, album: info.target.album, year: info.target.year, rg: info.rg, expected: info.expected,
      title: t.title, trackArtist: t.artist, disc: t.disc, track: t.pos, recording: t.recordingId,
    });
  }
  if (before && before.id !== albumId) mergeAlbums(before.id, albumId);
  if (art && kept[0]) {
    const jpg = path.join(path.dirname(kept[0]), 'cover.jpg');
    if (!(await exists(jpg))) await fs.copyFile(art, jpg).catch((e) => log('Could not save cover.jpg:', errText(e)));
  }
  // An upgrade (say MP3 to FLAC) leaves the old copy of the same song behind, so remove it.
  const wanted = info.target.tracks.filter((t) => found.has(t.idx));
  const old = albumTracks(albumId).filter((r) => !kept.includes(r.path)
    && wanted.some((t) => r.disc === t.disc && r.track === t.pos && (r.recording_mbid === t.recordingId || similarity(r.title, t.title) > 0.8)));
  if (old.length) await deleteTracks(old);
  refreshJellyfin();
  return albumId;
}
