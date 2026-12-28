export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("Can't reach yyzdrasil. Check that the server is running.", 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('auth/') && !path.startsWith('setup/')) window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(data?.error ?? `The server answered with error ${res.status}.`, res.status);
  }
  return data as T;
}

export interface User { id: number; username: string; role: 'admin' | 'user'; autoApprove: boolean; canDelete: boolean; enabled: boolean; hasPassword: boolean; hasJellyfin: boolean; createdAt: number; lastLogin: number | null; requests?: number }
export interface AppStatus { version: string; needsAccount: boolean; setupDone: boolean; login: { local: boolean; jellyfin: boolean }; user: User | null }
export type Status = 'available' | 'partial' | 'pending' | 'working' | undefined;
export interface AlbumCard { id: string; title: string; artist: string; artistId?: string; year?: string; type?: string; secondary?: string[]; status?: Status }
export interface ArtistCard { id: string; name: string; type?: string; about?: string; country?: string }
export interface SongCard { id: string; title: string; artist: string; artistId?: string; length?: number; albumId: string; album: string; year?: string }
export interface Artist extends ArtistCard { years?: string; genres: string[]; albums: AlbumCard[] }
export interface Track { idx: number; disc: number; pos: number; title: string; artist: string; length?: number; recordingId: string; busy: boolean; file: { id: number; format: string; bitrate: number | null; size: number } | null }
export interface Edition { id: string; title: string; date?: string; country?: string; status?: string; format: string; tracks: number; note?: string }
export interface Album extends AlbumCard { genres: string[]; releaseId: string; editions: Edition[]; tracks: Track[]; discs: number; libraryId: number | null; job: Job | null }
export type JobStatus = 'pending' | 'searching' | 'downloading' | 'importing' | 'done' | 'failed' | 'declined' | 'cancelled';
export interface Job {
  id: string; kind: 'album' | 'track'; albumId: string; status: JobStatus; message: string; auto: boolean; title: string; album: string; artist: string; artistId?: string; releaseId: string; recordingId: string | null;
  user: string | null; userId: number | null; createdAt: number; updatedAt: number; libraryId: number | null;
  source: { username: string; detail: string; size: number; files: number } | null; filesDone: number; bytes: number; speed: number;
}
export interface Candidate {
  id: string; username: string; folder: string; files: { filename: string; name: string; size: number; length?: number; trackIdx: number | null }[];
  matched: number; wanted: number; extras: number; quality: string; detail: string; size: number; freeSlot: boolean; queue: number; speed: number; score: number; rejections: string[];
}
export interface SourceRun { running: boolean; files: number; users: number; query: string; error: string | null; candidates: Candidate[]; target: { kind: 'album' | 'track'; artist: string; album: string; tracks: { idx: number; title: string; pos: number }[] } }
export interface LibraryAlbum { id: number; title: string; artist: string; year: string | null; rg: string | null; tracks: number; size: number; formats: string; status: Status }
export interface LibraryDetail { id: number; title: string; artist: string; year: string | null; rg: string | null; expected: number | null; folder: string; tracks: { id: number; title: string; artist: string; disc: number; track: number; duration: number | null; format: string; bitrate: number | null; sampleRate: number | null; bitDepth: number | null; size: number; file: string }[] }
export interface LibraryStats { songs: number; albums: number; size: number; configured: boolean; scan: { running: boolean; done: number; total: number; message: string } }
export interface Settings {
  setupDone: boolean;
  auth: { local: boolean; jellyfin: boolean; jellyfinNewUsers: boolean; newUserAutoApprove: boolean };
  jellyfin: { url: string; apiKey: string; hasApiKey: boolean; refreshLibrary: boolean };
  slskd: { url: string; apiKey: string; hasApiKey: boolean; downloadsPath: string; quietSeconds: number; stallMinutes: number };
  library: { musicPath: string; albumFolder: string; fileName: string; recyclePath: string; scanHours: number; writeTags: boolean };
  quality: { id: string; enabled: boolean }[];
  qualityNames: Record<string, string>;
  /** Settings that come from the environment, such as { 'slskd.apiKey': 'SLSKD_API_KEY' }. */
  fixed: Record<string, string>;
}

export const size = (n: number) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
export const time = (s?: number | null) => (s ? `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}` : '');
export function ago(t: number) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  if (m < 43200) { const d = Math.round(m / 1440); return `${d} day${d === 1 ? '' : 's'} ago`; }
  return new Date(t).toLocaleDateString();
}
export const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;
