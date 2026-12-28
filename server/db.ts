import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
mkdirSync(path.join(DATA_DIR, 'covers'), { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'yyzdrasil.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');

const migrations = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT,
    jellyfin_id TEXT UNIQUE,
    role TEXT NOT NULL DEFAULT 'user',
    auto_approve INTEGER NOT NULL DEFAULT 1,
    can_delete INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_login INTEGER
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE albums (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    dir TEXT NOT NULL,
    artist TEXT NOT NULL,
    title TEXT NOT NULL,
    match TEXT NOT NULL,
    year TEXT,
    rg_mbid TEXT,
    expected INTEGER,
    added_at INTEGER NOT NULL
  );
  CREATE INDEX albums_rg ON albums(rg_mbid);
  CREATE INDEX albums_match ON albums(match);
  CREATE TABLE tracks (
    id INTEGER PRIMARY KEY,
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    disc INTEGER NOT NULL DEFAULT 1,
    track INTEGER NOT NULL DEFAULT 0,
    duration REAL,
    format TEXT,
    bitrate INTEGER,
    sample_rate INTEGER,
    bit_depth INTEGER,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    recording_mbid TEXT
  );
  CREATE INDEX tracks_album ON tracks(album_id);
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    rg_mbid TEXT NOT NULL,
    recording_mbid TEXT,
    status TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX jobs_status ON jobs(status);
  CREATE INDEX jobs_rg ON jobs(rg_mbid);
  `,
];

const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
for (let v = version; v < migrations.length; v++) {
  db.exec(`BEGIN; ${migrations[v]}; PRAGMA user_version=${v + 1}; COMMIT;`);
}

type Param = string | number | null;
export const all = <T>(sql: string, ...p: Param[]) => db.prepare(sql).all(...p) as T[];
export const get = <T>(sql: string, ...p: Param[]) => db.prepare(sql).get(...p) as T | undefined;
export const run = (sql: string, ...p: Param[]) => db.prepare(sql).run(...p);

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
