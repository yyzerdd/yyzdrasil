import fs from 'node:fs/promises';
import path from 'node:path';
import { all, get, run } from './db.ts';
import { BadFileError, findDownloads, importFiles, verify, type ImportInfo } from './importer.ts';
import { queries, rank, type Candidate, type Target } from './matcher.ts';
import { getAlbum } from './musicbrainz.ts';
import { settings } from './settings.ts';
import { cancelTransfers, enqueue, queuePosition, search, SlskdError, transfers, type Enqueued, type SlskResponse } from './slskd.ts';
import { errText, isInside, log, now, sleep, UserError } from './util.ts';

export type JobStatus = 'pending' | 'searching' | 'downloading' | 'importing' | 'done' | 'failed' | 'declined' | 'cancelled';

interface JobData {
  info: ImportInfo;
  /** True while the app is choosing sources itself. */
  auto: boolean;
  message: string;
  current?: Candidate;
  /** Good results kept in reserve if the current source falls through. */
  backups: Candidate[];
  tried: string[];
  sets: Enqueued[];
  dirs: string[];
  retries: Record<string, number>;
  bytes: number;
  speed: number;
  filesDone: number;
  movedAt: number;
  albumId?: number;
  lateSince?: number;
}
export interface Job { id: string; user_id: number | null; kind: 'album' | 'track'; rg_mbid: string; recording_mbid: string | null; status: JobStatus; data: JobData; created_at: number; updated_at: number }

const ACTIVE = "('pending','searching','downloading','importing')";
const load = (r?: Record<string, unknown>) => (r ? ({ ...r, data: JSON.parse(r.data as string) } as Job) : undefined);
export const getJob = (id: string) => load(get('SELECT * FROM jobs WHERE id=?', id));

function save(j: Job) {
  // The row may have been cancelled or removed while something slow was running.
  j.updated_at = now();
  run('UPDATE jobs SET status=?,data=?,updated_at=? WHERE id=?', j.status, JSON.stringify(j.data), j.updated_at, j.id);
}
function set(j: Job, status: JobStatus, message: string) {
  if (j.status !== status) log(`${j.data.info.target.artist} / ${title(j)}: ${status}${message ? ` (${message})` : ''}`);
  j.status = status;
  j.data.message = message;
  save(j);
}
const title = (j: Job) => (j.kind === 'track' ? j.data.info.target.tracks[0].title : j.data.info.target.album);
const stillIs = (j: Job, ...s: JobStatus[]) => { const cur = get<{ status: JobStatus }>('SELECT status FROM jobs WHERE id=?', j.id)?.status; return !!cur && s.includes(cur); };

export async function buildInfo(kind: 'album' | 'track', rg: string, releaseId?: string, recordingId?: string): Promise<ImportInfo> {
  const a = await getAlbum(rg, releaseId);
  let tracks = a.tracks;
  if (kind === 'track') {
    const t = a.tracks.find((x) => x.recordingId === recordingId);
    if (!t) throw new UserError('That song is not on this edition of the album. Open the album and pick it from the track list.', 404);
    tracks = [t];
  }
  if (!tracks.length) throw new UserError('MusicBrainz has no track list for this album yet.');
  return {
    target: { kind, artist: a.artist, album: a.title, year: a.year, tracks },
    rg: a.id, releaseId: a.releaseId, artistId: a.artistId, expected: a.tracks.length, discs: a.discs, genres: a.genres,
  };
}

export function createJob(userId: number, info: ImportInfo, approved: boolean, pick?: Candidate): Job {
  const { kind, tracks } = info.target;
  const recording = kind === 'track' ? tracks[0].recordingId : null;
  const running = load(get(`SELECT * FROM jobs WHERE rg_mbid=? AND kind=? AND recording_mbid IS ? AND status IN ${ACTIVE}`, info.rg, kind, recording));
  if (running) throw new UserError('This is already in progress. See Activity.', 409);
  const j: Job = {
    id: crypto.randomUUID(), user_id: userId, kind, rg_mbid: info.rg, recording_mbid: recording, status: approved ? 'searching' : 'pending', created_at: now(), updated_at: now(),
    data: { info, auto: !pick, message: '', current: pick, backups: [], tried: [], sets: [], dirs: [], retries: {}, bytes: 0, speed: 0, filesDone: 0, movedAt: now() },
  };
  run('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?)', j.id, userId, kind, info.rg, recording, j.status, JSON.stringify(j.data), j.created_at, j.updated_at);
  if (approved) begin(j);
  return j;
}

function begin(j: Job) {
  const work = !j.data.auto && j.data.current ? grab(j, j.data.current) : automatic(j);
  work.catch((e) => { if (stillIs(j, 'searching', 'downloading')) set(j, 'failed', errText(e)); });
}

// ---- searching ----
export interface SearchRun { id: string; userId: number; info: ImportInfo; running: boolean; files: number; users: number; query: string; error?: string; candidates: Candidate[]; at: number }
const runs = new Map<string, SearchRun>();
export const getRun = (id: string) => runs.get(id);

export async function findCandidates(target: Target, onProgress: (files: number, users: number, query: string) => void, custom?: string): Promise<Candidate[]> {
  const byUser: SlskResponse[] = [];
  let best: Candidate[] = [];
  let files = 0;
  let users = 0;
  for (const q of custom ? [custom] : queries(target)) {
    const got = await search(q, (f, u) => onProgress(files + f, users + u, q));
    files += got.reduce((n, r) => n + r.files.length, 0);
    users += got.length;
    byUser.push(...got);
    const seen = new Set<string>();
    best = rank(target, byUser, settings().quality).filter((c) => !seen.has(c.id) && seen.add(c.id));
    if (best.filter((c) => !c.rejections.length).length >= 2) break;
  }
  return best;
}

export function startRun(userId: number, info: ImportInfo, custom?: string): SearchRun {
  for (const [k, r] of runs) if (now() - r.at > 45 * 60e3) runs.delete(k);
  const r: SearchRun = { id: crypto.randomUUID(), userId, info, running: true, files: 0, users: 0, query: '', candidates: [], at: now() };
  runs.set(r.id, r);
  findCandidates(info.target, (f, u, q) => { r.files = f; r.users = u; r.query = q; }, custom)
    .then((c) => { r.candidates = c.slice(0, 150); }, (e) => { r.error = errText(e); })
    .finally(() => { r.running = false; });
  return r;
}

async function automatic(j: Job) {
  j.data.auto = true;
  set(j, 'searching', 'Searching Soulseek');
  const list = await findCandidates(j.data.info.target, () => {});
  if (!stillIs(j, 'searching')) return;
  const good = list.filter((c) => !c.rejections.length && !j.data.tried.includes(c.id));
  if (!good.length) {
    set(j, 'failed', list.length ? `Found ${list.length} results, but none good enough to pick automatically. Choose one yourself.` : 'Nobody on Soulseek is sharing this right now.');
    return;
  }
  j.data.backups = good.slice(1, 9);
  await grab(j, good[0]);
}

// ---- downloading ----
async function grab(j: Job, c: Candidate) {
  const d = j.data;
  const dir = `yyzdrasil/${j.id.slice(0, 8)}-${d.tried.length + 1}`;
  Object.assign(d, { current: c, sets: [], dirs: [dir], retries: {}, bytes: 0, speed: 0, filesDone: 0, movedAt: now(), lateSince: undefined });
  d.tried.push(c.id);
  set(j, 'downloading', `Asking ${c.username}`);
  try {
    const sent = await enqueue(c.username, c.files.filter((f) => f.trackIdx !== null), dir);
    if (!stillIs(j, 'downloading')) { await cancelTransfers(c.username, [sent]); return; }
    d.sets.push(sent);
    save(j);
  } catch (e) {
    if (!stillIs(j, 'downloading')) return;
    const offline = e instanceof SlskdError && (e.code === 404 || /offline|failed to connect to user/i.test(e.message));
    if (e instanceof SlskdError && e.code === 0) set(j, 'failed', e.message);
    else await nextSource(j, offline ? `${c.username} can't be reached` : errText(e));
  }
}

async function nextSource(j: Job, why: string): Promise<void> {
  const d = j.data;
  const cur = d.current!;
  if (d.sets.length) await cancelTransfers(cur.username, d.sets);
  await cleanDirs(d.dirs);
  if (!stillIs(j, 'downloading', 'importing')) return;
  const next = d.auto ? d.backups.shift() : undefined;
  if (next) {
    log(`${title(j)}: ${why}, trying ${next.username}`);
    return grab(j, next);
  }
  d.sets = [];
  set(j, 'failed', d.auto ? `${why}, and there were no other good sources left.` : `${why}. Pick another source or let yyzdrasil choose one.`);
}

async function cleanDirs(dirs: string[]) {
  const root = settings().slskd.downloadsPath;
  for (const dir of dirs) {
    const p = path.join(root, dir);
    if (root && dir.startsWith('yyzdrasil/') && isInside(path.join(root, 'yyzdrasil'), p)) await fs.rm(p, { recursive: true, force: true }).catch(() => {});
  }
}

async function poll(j: Job) {
  const d = j.data;
  const c = d.current!;
  if (!d.sets.length) return; // still being handed to slskd
  const list = await transfers(c.username, d.sets);
  if (!stillIs(j, 'downloading')) return;
  // A retried file has several transfers. Any success counts, otherwise the newest one speaks for it.
  const latest = new Map<string, (typeof list)[number]>();
  for (const t of list) {
    const prev = latest.get(t.filename);
    const ok = (x: typeof t) => x.state.includes('Succeeded');
    if (!prev || (!ok(prev) && (ok(t) || (t.requestedAt ?? '') >= (prev.requestedAt ?? '')))) latest.set(t.filename, t);
  }
  const wanted = c.files.filter((f) => f.trackIdx !== null);
  const states = wanted.map((f) => ({ f, t: latest.get(f.filename) }));
  const done = states.filter((s) => s.t?.state.includes('Succeeded'));
  const waitingRetry = (t?: { nextAttemptAt?: string | null }) => !!t?.nextAttemptAt && Date.parse(t.nextAttemptAt) > now();
  const lost = now() - d.movedAt > 60e3;
  const broken = states.filter((s) => (s.t ? s.t.state.includes('Completed') && !s.t.state.includes('Succeeded') && !waitingRetry(s.t) : lost));
  const active = states.filter((s) => s.t?.state.includes('InProgress'));
  const bytes = states.reduce((n, s) => n + (s.t?.bytesTransferred ?? 0), 0);
  if (bytes > d.bytes || done.length > d.filesDone) d.movedAt = now();
  d.bytes = bytes;
  d.filesDone = done.length;
  d.speed = active.reduce((n, s) => n + (s.t!.averageSpeed || 0), 0);

  if (done.length === wanted.length) {
    set(j, 'importing', 'Tagging and moving files');
    return finish(j);
  }
  if (broken.length) {
    const again = broken.filter((s) => (d.retries[s.f.filename] ?? 0) < 2);
    if (again.length < broken.length) return nextSource(j, `${c.username} could not send ${broken[0].f.name}`);
    for (const s of again) d.retries[s.f.filename] = (d.retries[s.f.filename] ?? 0) + 1;
    try {
      d.sets.push(await enqueue(c.username, again.map((s) => s.f), d.dirs[0]));
      d.movedAt = now();
    } catch (e) {
      return nextSource(j, errText(e));
    }
  }
  const quiet = now() - d.movedAt;
  if (d.auto && d.backups.length && quiet > settings().slskd.stallMinutes * 60e3) return nextSource(j, `${c.username} was too slow`);
  let message = `Downloading from ${c.username}`;
  if (!active.length) {
    message = `Waiting in line at ${c.username}`;
    const first = states.find((s) => s.t && /Queued/.test(s.t.state));
    if (first?.t && quiet > 4000) {
      const n = await queuePosition(c.username, first.t.id);
      if (n) message += `, number ${n}`;
    }
  }
  if (stillIs(j, 'downloading')) set(j, 'downloading', message);
}

async function finish(j: Job) {
  const d = j.data;
  try {
    let found: Map<number, string>;
    for (let i = 0; ; i++) {
      try {
        found = await findDownloads(d.current!, d.dirs);
        break;
      } catch (e) {
        if (i >= 5) throw e; // slskd moves files just after reporting them done
        await sleep(2000);
      }
    }
    await verify(found, d.info.target.tracks, d.auto);
    if (!stillIs(j, 'importing')) return;
    d.albumId = await importFiles(d.info, found);
    await cancelTransfers(d.current!.username, d.sets); // clears them from slskd's list
    await cleanDirs(d.dirs);
    d.backups = [];
    set(j, 'done', '');
  } catch (e) {
    if (e instanceof BadFileError) return nextSource(j, e.message);
    set(j, 'failed', errText(e));
  }
}

// ---- things people press ----
export async function cancelJob(j: Job) {
  if (!['pending', 'searching', 'downloading'].includes(j.status)) throw new UserError('This can no longer be cancelled.');
  const { current, sets, dirs } = j.data;
  set(j, 'cancelled', '');
  if (current && sets.length) await cancelTransfers(current.username, sets);
  await cleanDirs(dirs);
}
export function approveJob(j: Job) {
  if (j.status !== 'pending') throw new UserError('This request was already handled.');
  set(j, 'searching', '');
  begin(j);
}
export function declineJob(j: Job) {
  if (j.status !== 'pending') throw new UserError('This request was already handled.');
  set(j, 'declined', '');
}
export async function retryJob(j: Job) {
  if (!['failed', 'cancelled'].includes(j.status)) throw new UserError('Only stopped downloads can be retried.');
  if (get(`SELECT 1 FROM jobs WHERE rg_mbid=? AND kind=? AND recording_mbid IS ? AND status IN ${ACTIVE}`, j.rg_mbid, j.kind, j.recording_mbid)) throw new UserError('This is already in progress.', 409);
  // Files already downloaded only need the import step again, for example after fixing a folder setting.
  if (j.status === 'failed' && j.data.sets.length && j.data.filesDone === j.data.current?.files.filter((f) => f.trackIdx !== null).length) {
    set(j, 'importing', 'Tagging and moving files');
    void finish(j);
    return;
  }
  Object.assign(j.data, { tried: [], backups: [], auto: true, current: undefined, sets: [] });
  set(j, 'searching', '');
  begin(j);
}

export const listJobs = (limit = 200) => all<Record<string, unknown>>(`SELECT * FROM jobs ORDER BY status IN ${ACTIVE} DESC, updated_at DESC LIMIT ?`, limit).map((r) => load(r)!);

export function publicJob(j: Job, names: Map<number, string>) {
  const { info, current, ...d } = j.data;
  return {
    id: j.id, kind: j.kind, albumId: j.rg_mbid, status: j.status, message: d.message, auto: d.auto,
    title: title(j), album: info.target.album, artist: info.target.artist, artistId: info.artistId, releaseId: info.releaseId, recordingId: j.recording_mbid,
    user: j.user_id ? names.get(j.user_id) ?? null : null, userId: j.user_id, createdAt: j.created_at, updatedAt: j.updated_at, libraryId: d.albumId ?? null,
    source: current ? { username: current.username, detail: current.detail, size: current.size, files: current.matched } : null,
    filesDone: d.filesDone, bytes: d.bytes, speed: d.speed,
  };
}

/** Runs for the life of the process, watching everything that is downloading. */
export async function watch() {
  for (const j of all<Record<string, unknown>>("SELECT * FROM jobs WHERE status IN ('searching','importing','downloading')").map((r) => load(r)!)) {
    // Pick up where a restart left off.
    if (j.status === 'searching') begin(j);
    else if (j.status === 'importing') void finish(j);
    else if (!j.data.sets.length && j.data.current) grab(j, j.data.current).catch((e) => set(j, 'failed', errText(e)));
  }
  let quietUntil = 0;
  for (;;) {
    await sleep(1500);
    if (now() < quietUntil) continue;
    for (const j of all<Record<string, unknown>>("SELECT * FROM jobs WHERE status='downloading'").map((r) => load(r)!)) {
      try {
        await poll(j);
      } catch (e) {
        // slskd restarting is not a reason to give up on a download.
        if (stillIs(j, 'downloading')) set(j, 'downloading', errText(e));
        if (e instanceof SlskdError && e.code === 0) { quietUntil = now() + 10000; break; }
      }
    }
  }
}
