import { get, run } from './db.ts';

export const QUALITIES = {
  flac24: 'FLAC 24-bit',
  flac16: 'FLAC 16-bit',
  lossless: 'Other lossless (ALAC, APE, WAV)',
  mp3_320: 'MP3 320',
  mp3_v0: 'MP3 V0 / 256',
  aac_ogg: 'AAC, OGG, Opus',
  mp3_192: 'MP3 160 to 224',
  low: 'Anything lower',
} as const;
export type QualityId = keyof typeof QUALITIES;

export interface Settings {
  setupDone: boolean;
  auth: { local: boolean; jellyfin: boolean; jellyfinNewUsers: boolean; newUserAutoApprove: boolean };
  jellyfin: { url: string; apiKey: string; refreshLibrary: boolean };
  slskd: { url: string; apiKey: string; downloadsPath: string; quietSeconds: number; stallMinutes: number };
  library: {
    musicPath: string;
    albumFolder: string;
    fileName: string;
    recyclePath: string;
    scanHours: number;
    writeTags: boolean;
  };
  quality: { id: QualityId; enabled: boolean }[];
}

/**
 * Values given in the environment (usually docker-compose) always win, so editing the compose file
 * is enough to change them. The web page shows these as fixed.
 */
const FROM_ENV = [
  ['slskd', 'url', 'SLSKD_URL'],
  ['slskd', 'apiKey', 'SLSKD_API_KEY'],
  ['slskd', 'downloadsPath', 'SLSKD_DOWNLOADS_PATH'],
  ['library', 'musicPath', 'MUSIC_PATH'],
  ['jellyfin', 'url', 'JELLYFIN_URL'],
  ['jellyfin', 'apiKey', 'JELLYFIN_API_KEY'],
] as const;

/** For example { 'slskd.apiKey': 'SLSKD_API_KEY' }. */
export const fixedByEnv: Record<string, string> = Object.fromEntries(
  FROM_ENV.filter(([, , name]) => process.env[name]?.trim()).map(([group, key, name]) => [`${group}.${key}`, name]));

function withEnv(s: Settings): Settings {
  for (const [group, key, name] of FROM_ENV) {
    const v = process.env[name]?.trim();
    if (v) (s[group] as Record<string, unknown>)[key] = key === 'url' ? trimUrl(v) : v;
  }
  return s;
}

const defaults: Settings = {
  setupDone: false,
  auth: { local: true, jellyfin: false, jellyfinNewUsers: true, newUserAutoApprove: true },
  jellyfin: { url: '', apiKey: '', refreshLibrary: true },
  slskd: {
    url: 'http://localhost:5030',
    apiKey: '',
    downloadsPath: '',
    quietSeconds: 6,
    stallMinutes: 10,
  },
  library: {
    musicPath: '',
    albumFolder: '{artist}/{album} ({year})',
    fileName: '{disc}{track} - {title}',
    recyclePath: '',
    scanHours: 12,
    writeTags: true,
  },
  quality: [
    { id: 'flac16', enabled: true },
    { id: 'flac24', enabled: true },
    { id: 'mp3_320', enabled: true },
    { id: 'mp3_v0', enabled: true },
    { id: 'lossless', enabled: false },
    { id: 'aac_ogg', enabled: false },
    { id: 'mp3_192', enabled: false },
    { id: 'low', enabled: false },
  ],
};

let current: Settings;

export function settings(): Settings {
  if (!current) {
    const row = get<{ value: string }>("SELECT value FROM settings WHERE key='main'");
    const saved = row ? (JSON.parse(row.value) as Partial<Settings>) : {};
    current = withEnv({
      setupDone: saved.setupDone ?? false,
      auth: { ...defaults.auth, ...saved.auth },
      jellyfin: { ...defaults.jellyfin, ...saved.jellyfin },
      slskd: { ...defaults.slskd, ...saved.slskd },
      library: { ...defaults.library, ...saved.library },
      quality: saved.quality ?? defaults.quality,
    });
  }
  return current;
}

export function saveSettings(next: Settings) {
  current = withEnv(next);
  run("INSERT INTO settings(key,value) VALUES('main',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(current));
}

export const trimUrl = (u: string) => u.trim().replace(/\/+$/, '');

/** A stable random id for this install, used as the Jellyfin device id. */
export function installId(): string {
  const row = get<{ value: string }>("SELECT value FROM settings WHERE key='install'");
  if (row) return row.value;
  const id = crypto.randomUUID();
  run("INSERT INTO settings(key,value) VALUES('install',?)", id);
  return id;
}
