import { settings, trimUrl } from './settings.ts';
import { errText, Semaphore, sleep, UserError } from './util.ts';

export interface SlskFile {
  filename: string;
  size: number;
  extension?: string;
  bitRate?: number | null;
  bitDepth?: number | null;
  sampleRate?: number | null;
  length?: number | null;
  isVariableBitRate?: boolean | null;
}
export interface SlskResponse {
  username: string;
  files: SlskFile[];
  lockedFiles?: SlskFile[];
  hasFreeUploadSlot: boolean;
  queueLength: number;
  uploadSpeed: number;
}
export interface Transfer {
  id: string;
  username: string;
  filename: string;
  size: number;
  state: string;
  bytesTransferred: number;
  averageSpeed: number;
  placeInQueue?: number | null;
  exception?: string | null;
  requestedAt?: string;
  nextAttemptAt?: string | null;
}

export class SlskdError extends UserError {
  code: number;
  constructor(message: string, code: number) {
    super(message, 502);
    this.code = code;
  }
}

async function call<T>(method: string, p: string, body?: unknown, cfg = settings().slskd): Promise<T> {
  if (!cfg.url || !cfg.apiKey) throw new SlskdError('Soulseek is not set up yet. An admin can add slskd in Settings.', 0);
  let res: Response;
  try {
    res = await fetch(`${trimUrl(cfg.url)}/api/v0/${p}`, {
      method,
      headers: { 'X-API-Key': cfg.apiKey, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    throw new SlskdError(`Can't reach slskd (${errText((e as Error).cause ?? e)}). Check that it is running and the address is right.`, 0);
  }
  const text = await res.text();
  if (res.status === 401 || res.status === 403)
    throw new SlskdError('slskd rejected the API key. The key needs the readwrite role, and its cidr must cover this machine.', res.status);
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) {
    const msg = typeof data === 'string' ? data : ((data as { title?: string })?.title ?? '');
    if (/must be connected and logged in/i.test(msg)) throw new SlskdError('slskd is running but not signed in to Soulseek. Open slskd and check its Soulseek username and password.', res.status);
    throw new SlskdError(`slskd: ${msg.slice(0, 200) || `error ${res.status}`}`, res.status);
  }
  return data as T;
}

/** slskd answers 429 when two callers overlap, so those are simply repeated. */
async function patient<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof SlskdError) || e.code !== 429 || i >= 20) throw e;
      await sleep(500 + 250 * i);
    }
  }
}

interface AppState { version: { current: string }; server: { isConnected: boolean; isLoggedIn: boolean; state: string } }
let batches: { url: string; ok: boolean } | undefined;

export async function slskdStatus(cfg = settings().slskd) {
  const s = await call<AppState>('GET', 'application', undefined, cfg);
  if (!s?.version?.current) throw new SlskdError('That address answered, but it is not slskd.', 0);
  const [major, minor] = s.version.current.split('.').map(Number);
  const ok = major > 0 || minor >= 26; // download batches arrived in 0.26
  if (cfg.url === settings().slskd.url) batches = { url: cfg.url, ok };
  return { version: s.version.current, loggedIn: s.server.isLoggedIn, state: s.server.state };
}

async function hasBatches() {
  if (batches?.url !== settings().slskd.url) await slskdStatus();
  return batches!.ok;
}

// The Soulseek server bans clients that search too quickly, so searches are spaced out.
const searchGate = new Semaphore(2);
let nextSearch = 0;

export async function search(text: string, onProgress: (files: number, users: number) => void): Promise<SlskResponse[]> {
  return searchGate.run(async () => {
    const wait = nextSearch - Date.now();
    nextSearch = Math.max(Date.now(), nextSearch) + 2500;
    if (wait > 0) await sleep(wait);
    const id = crypto.randomUUID();
    await patient(() => call('POST', 'searches', {
      id, searchText: text, searchTimeout: settings().slskd.quietSeconds * 1000,
      responseLimit: 400, fileLimit: 20000, filterResponses: true, minimumResponseFileCount: 1,
    }));
    const started = Date.now();
    let stopped = false;
    try {
      for (;;) {
        await sleep(700);
        const s = await call<{ isComplete: boolean; fileCount: number; responseCount: number; endedAt?: string; state: string }>('GET', `searches/${id}`);
        onProgress(s.fileCount, s.responseCount);
        // Results are only written once endedAt is set, a moment after isComplete.
        if (s.isComplete && s.endedAt) break;
        if (Date.now() - started > 30000 && !stopped) {
          stopped = true;
          await call('PUT', `searches/${id}`).catch(() => {});
        }
        if (Date.now() - started > 45000) break;
      }
      return await call<SlskResponse[]>('GET', `searches/${id}/responses`);
    } finally {
      call('DELETE', `searches/${id}`).catch(() => {});
    }
  });
}

export interface Enqueued { batchId: string | null; since: number }

export async function enqueue(username: string, files: { filename: string; size: number }[], destination: string): Promise<Enqueued> {
  const since = Date.now() - 5000;
  if (await hasBatches()) {
    const id = crypto.randomUUID();
    const r = await patient(() => call<{ failures?: { message: string }[] }>('POST', 'transfers/downloads/batches', {
      id, username, files: files.map(({ filename, size }) => ({ filename, size })), options: { destination },
    }));
    if ((r.failures?.length ?? 0) >= files.length) throw new SlskdError(`slskd couldn't queue the files: ${r.failures![0].message}`, 200);
    return { batchId: id, since };
  }
  await patient(() => call('POST', `transfers/downloads/${encodeURIComponent(username)}`, files.map(({ filename, size }) => ({ filename, size }))));
  return { batchId: null, since };
}

export async function transfers(username: string, sets: Enqueued[]): Promise<Transfer[]> {
  const out: Transfer[] = [];
  for (const s of sets) {
    if (s.batchId) {
      const b = await call<{ transfers?: Transfer[] | null }>('GET', `transfers/downloads/batches/${s.batchId}`);
      out.push(...(b.transfers ?? []));
    }
  }
  const legacy = sets.filter((s) => !s.batchId);
  if (legacy.length) {
    const since = Math.min(...legacy.map((s) => s.since));
    const u = await call<{ directories: { files: Transfer[] }[] }>('GET', `transfers/downloads/${encodeURIComponent(username)}`)
      .catch((e) => { if (e instanceof SlskdError && e.code === 404) return { directories: [] }; throw e; });
    for (const d of u.directories) for (const t of d.files) if (!t.requestedAt || Date.parse(utc(t.requestedAt)) >= since) out.push(t);
  }
  return out;
}
const utc = (s: string) => (/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}Z`);

export async function queuePosition(username: string, id: string): Promise<number | null> {
  const n = await call<number>('GET', `transfers/downloads/${encodeURIComponent(username)}/${id}/position`).catch(() => null);
  return typeof n === 'number' ? n : null;
}

export async function cancelTransfers(username: string, sets: Enqueued[], keepDone = false) {
  const list = await transfers(username, sets).catch(() => []);
  for (const t of list) {
    if (keepDone && t.state.includes('Completed')) continue;
    await call('DELETE', `transfers/downloads/${encodeURIComponent(username)}/${t.id}?remove=true`).catch(() => {});
  }
}
