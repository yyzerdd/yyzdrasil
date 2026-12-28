import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  addJellyfinUser, assertAdminCanSignIn, checkUsername, currentUser, endAllSessions, endSession, hashPassword, isAdmin, publicUser, signIn, startSession, type User,
} from './auth.ts';
import { all, get, run } from './db.ts';
import { checkTemplates } from './importer.ts';
import { checkKey, jellyfinInfo, jellyfinLogin, jellyfinUsers } from './jellyfin.ts';
import { approveJob, buildInfo, cancelJob, createJob, declineJob, getJob, getRun, listJobs, publicJob, retryJob, startRun } from './jobs.ts';
import { albumTracks, deleteTracks, findAlbum, localCover, matchTrack, scan, scanState, withStatus, type AlbumRow, type TrackRow } from './library.ts';
import { cover, fresh, getAlbum, getArtist, searchAlbums, searchArtists, searchSongs, trending } from './musicbrainz.ts';
import { fixedByEnv, QUALITIES, saveSettings, settings, trimUrl, type Settings } from './settings.ts';
import { slskdStatus } from './slskd.ts';
import { exists, isInside, now, UserError, VERSION } from './util.ts';

type Body = Record<string, unknown>;
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? (req.body as Body) : {});
const q = (req: FastifyRequest) => req.query as Record<string, string | undefined>;
const pid = (req: FastifyRequest) => (req.params as { id: string }).id;
const urlIn = (v: unknown) => {
  const u = trimUrl(str(v));
  if (u && !/^https?:\/\/[^/]/i.test(u)) throw new UserError('Addresses start with http:// or https://');
  return u;
};
const userCount = () => get<{ n: number }>('SELECT COUNT(*) n FROM users')!.n;

export async function routes(app: FastifyInstance) {
  // ---------- open to everyone ----------
  app.get('/api/status', async (req) => {
    const u = currentUser(req);
    const s = settings();
    return {
      version: VERSION, needsAccount: userCount() === 0, setupDone: s.setupDone,
      login: { local: s.auth.local, jellyfin: s.auth.jellyfin && !!s.jellyfin.url },
      user: u ? publicUser(u) : null,
    };
  });

  app.post('/api/setup/account', async (req, reply) => {
    if (userCount()) throw new UserError('Setup is already done.', 403);
    const b = body(req);
    const s = structuredClone(settings());
    if (b.method === 'jellyfin') {
      const url = urlIn(b.url);
      await jellyfinInfo(url);
      const jf = await jellyfinLogin(str(b.username), str(b.password), url, b.createKey === true);
      if (!jf) throw new UserError('Wrong Jellyfin username or password.', 401);
      if (!jf.admin) throw new UserError('Use a Jellyfin administrator account for the first sign-in.', 403);
      if (userCount()) throw new UserError('Setup is already done.', 403);
      run("INSERT INTO users(username,jellyfin_id,role,can_delete,created_at,last_login) VALUES(?,?,'admin',1,?,?)", jf.name, jf.id, now(), now());
      s.jellyfin.url = url;
      if (jf.apiKey) s.jellyfin.apiKey = jf.apiKey;
      s.auth.jellyfin = true;
    } else {
      const name = checkUsername(str(b.username));
      const hash = await hashPassword(str(b.password));
      if (userCount()) throw new UserError('Setup is already done.', 403);
      run("INSERT INTO users(username,password_hash,role,can_delete,created_at,last_login) VALUES(?,?,'admin',1,?,?)", name, hash, now(), now());
    }
    saveSettings(s);
    const user = get<User>('SELECT * FROM users LIMIT 1')!;
    startSession(req, reply, user);
    return publicUser(user);
  });

  app.post('/api/auth/login', async (req, reply) => {
    const b = body(req);
    const user = await signIn(b.method === 'jellyfin' ? 'jellyfin' : 'local', str(b.username).trim(), str(b.password), req.ip);
    startSession(req, reply, user);
    return publicUser(user);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    endSession(req, reply);
    return { ok: true };
  });

  // ---------- signed in ----------
  app.register(async (a) => {
    a.addHook('onRequest', async (req) => {
      const u = currentUser(req);
      if (!u) throw new UserError('Sign in first.', 401);
      req.user = u;
    });

    a.get('/api/me', async (req) => publicUser(req.user));
    a.patch('/api/me/password', async (req) => {
      const b = body(req);
      if (req.user.password_hash) await signIn('local', req.user.username, str(b.current), `me:${req.ip}`).catch((e) => {
        throw e instanceof UserError && e.status === 401 ? new UserError('Your current password is wrong.') : e;
      });
      run('UPDATE users SET password_hash=? WHERE id=?', await hashPassword(str(b.next)), req.user.id);
      endAllSessions(req.user.id, req);
      return { ok: true };
    });
    a.post('/api/me/jellyfin', async (req) => {
      const jf = await jellyfinLogin(str(body(req).username), str(body(req).password));
      if (!jf) throw new UserError('Wrong Jellyfin username or password.');
      const other = get<User>('SELECT * FROM users WHERE jellyfin_id=?', jf.id);
      if (other && other.id !== req.user.id) throw new UserError(`That Jellyfin account already belongs to ${other.username}.`, 409);
      run('UPDATE users SET jellyfin_id=? WHERE id=?', jf.id, req.user.id);
      return { ok: true };
    });

    // ----- finding music -----
    a.get('/api/discover/trending', async (req) => withStatus(await trending(['week', 'month', 'year', 'all_time'].includes(q(req).range ?? '') ? q(req).range! : 'month')));
    a.get('/api/discover/fresh', async () => withStatus(await fresh()));
    a.get('/api/search', async (req) => {
      const text = (q(req).q ?? '').trim().slice(0, 200);
      if (!text) return [];
      if (q(req).type === 'artists') return searchArtists(text);
      if (q(req).type === 'songs') return searchSongs(text);
      return withStatus(await searchAlbums(text));
    });
    a.get('/api/artists/:id', async (req) => {
      const artist = await getArtist(pid(req));
      return { ...artist, albums: withStatus(artist.albums) };
    });
    a.get('/api/albums/:id', async (req) => {
      const album = await getAlbum(pid(req), q(req).release || undefined);
      const [{ status }] = withStatus([album]);
      const row = findAlbum(album);
      const files = row ? albumTracks(row.id) : [];
      const jobs = listJobs().filter((j) => j.rg_mbid === album.id && ['pending', 'searching', 'downloading', 'importing'].includes(j.status));
      return {
        ...album, status, libraryId: row?.id ?? null,
        tracks: album.tracks.map((t) => {
          const f = matchTrack(files, t);
          return { ...t, file: f ? { id: f.id, format: f.format, bitrate: f.bitrate, size: f.size } : null, busy: jobs.some((j) => j.kind === 'track' && j.recording_mbid === t.recordingId) };
        }),
        job: jobs.find((j) => j.kind === 'album') ? publicJob(jobs.find((j) => j.kind === 'album')!, new Map()) : null,
      };
    });
    a.get('/api/covers/:id', async (req, reply) => {
      const file = await cover(pid(req), q(req).size === '500' ? 500 : 250);
      if (!file) return reply.code(404).header('cache-control', 'private, max-age=3600').send();
      return reply.type('image/jpeg').header('cache-control', 'private, max-age=604800').send(createReadStream(file));
    });

    // ----- choosing a source by hand -----
    a.post('/api/sources', async (req) => {
      const b = body(req);
      const info = await buildInfo(b.kind === 'track' ? 'track' : 'album', str(b.albumId), str(b.releaseId) || undefined, str(b.recordingId) || undefined);
      return { id: startRun(req.user.id, info, str(b.query, 200).trim() || undefined).id };
    });
    a.get('/api/sources/:id', async (req) => {
      const r = getRun(pid(req));
      if (!r || r.userId !== req.user.id) throw new UserError('That search has expired. Run it again.', 404);
      const { target } = r.info;
      return {
        running: r.running, files: r.files, users: r.users, query: r.query, error: r.error ?? null, candidates: r.candidates,
        target: { kind: target.kind, artist: target.artist, album: target.album, tracks: target.tracks },
      };
    });

    // ----- requests and downloads -----
    const names = () => new Map(all<{ id: number; username: string }>('SELECT id,username FROM users').map((u) => [u.id, u.username]));
    a.get('/api/requests', async (req) => listJobs().filter((j) => isAdmin(req.user) || j.user_id === req.user.id).map((j) => publicJob(j, names())));
    a.post('/api/requests', async (req) => {
      const b = body(req);
      const approved = isAdmin(req.user) || !!req.user.auto_approve;
      if (b.sourceId) {
        const r = getRun(str(b.sourceId));
        const c = r?.userId === req.user.id ? r.candidates.find((x) => x.id === b.candidateId) : undefined;
        if (!r || !c) throw new UserError('That search has expired. Run it again.', 404);
        return publicJob(createJob(req.user.id, r.info, approved, c), names());
      }
      const info = await buildInfo(b.kind === 'track' ? 'track' : 'album', str(b.albumId), str(b.releaseId) || undefined, str(b.recordingId) || undefined);
      return publicJob(createJob(req.user.id, info, approved), names());
    });
    a.post('/api/requests/:id/:action', async (req) => {
      const { id, action } = req.params as { id: string; action: string };
      const j = getJob(id);
      if (!j || (!isAdmin(req.user) && j.user_id !== req.user.id)) throw new UserError('That request no longer exists.', 404);
      if (action === 'cancel') await cancelJob(j);
      else if (action === 'approve' || action === 'decline') {
        if (!isAdmin(req.user)) throw new UserError('Only admins can do that.', 403);
        if (action === 'approve') approveJob(j); else declineJob(j);
      } else if (action === 'retry') {
        if (!isAdmin(req.user) && !req.user.auto_approve) throw new UserError('Ask for it again instead, so an admin can approve it.', 403);
        await retryJob(j);
      } else throw new UserError('Unknown action.', 404);
      return { ok: true };
    });
    a.delete('/api/requests/:id', async (req) => {
      const j = getJob(pid(req));
      if (!j || (!isAdmin(req.user) && j.user_id !== req.user.id)) throw new UserError('That request no longer exists.', 404);
      if (['pending', 'searching', 'downloading', 'importing'].includes(j.status)) throw new UserError('Cancel it first.');
      run('DELETE FROM jobs WHERE id=?', j.id);
      return { ok: true };
    });

    // ----- library -----
    a.get('/api/library', async (req) => {
      const text = `%${(q(req).q ?? '').trim().replace(/[\\%_]/g, '\\$&')}%`;
      const sort = { artist: 'a.artist COLLATE NOCASE, a.year, a.title COLLATE NOCASE', title: 'a.title COLLATE NOCASE', added: 'a.added_at DESC', year: 'a.year DESC, a.artist COLLATE NOCASE' }[q(req).sort ?? 'added'] ?? 'a.added_at DESC';
      const limit = num(Number(q(req).limit), 1, 200, 60);
      const offset = num(Number(q(req).offset), 0, 1e7, 0);
      const where = `a.artist LIKE ? ESCAPE '\\' OR a.title LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM tracks x WHERE x.album_id=a.id AND x.title LIKE ? ESCAPE '\\')`;
      const rows = all<AlbumRow & { tracks: number; size: number; formats: string }>(
        `SELECT a.*, COUNT(t.id) tracks, SUM(t.size) size, GROUP_CONCAT(DISTINCT t.format) formats FROM albums a JOIN tracks t ON t.album_id=a.id WHERE ${where} GROUP BY a.id ORDER BY ${sort} LIMIT ? OFFSET ?`,
        text, text, text, limit, offset);
      const total = get<{ n: number }>(`SELECT COUNT(*) n FROM albums a WHERE ${where}`, text, text, text)!.n;
      return {
        total,
        albums: rows.map((r) => ({ id: r.id, title: r.title, artist: r.artist, year: r.year, rg: r.rg_mbid, tracks: r.tracks, size: r.size, formats: r.formats, status: r.expected && r.tracks < r.expected ? 'partial' : 'available' })),
      };
    });
    a.get('/api/library/stats', async () => ({
      ...get<object>('SELECT COUNT(*) songs, COALESCE(SUM(size),0) size, COUNT(DISTINCT album_id) albums FROM tracks'), scan: scanState, configured: !!settings().library.musicPath,
    }));
    const albumRow = (id: string) => {
      const row = get<AlbumRow>('SELECT * FROM albums WHERE id=?', Number(id) || 0);
      if (!row) throw new UserError('That album is not in the library any more.', 404);
      return row;
    };
    a.get('/api/library/:id', async (req) => {
      const r = albumRow(pid(req));
      return {
        id: r.id, title: r.title, artist: r.artist, year: r.year, rg: r.rg_mbid, expected: r.expected,
        folder: isAdmin(req.user) ? r.dir : path.basename(r.dir),
        tracks: albumTracks(r.id).map((t) => ({ id: t.id, title: t.title, artist: t.artist, disc: t.disc, track: t.track, duration: t.duration, format: t.format, bitrate: t.bitrate, sampleRate: t.sample_rate, bitDepth: t.bit_depth, size: t.size, file: path.basename(t.path) })),
      };
    });
    a.get('/api/library/:id/cover', async (req, reply) => {
      const row = get<AlbumRow>('SELECT * FROM albums WHERE id=?', Number(pid(req)) || 0);
      const art = row && (await localCover(row.id));
      if (art) return reply.type(art.type).header('cache-control', 'private, max-age=86400').send(art.data);
      const file = row?.rg_mbid ? await cover(row.rg_mbid, 500) : null;
      if (!file) return reply.code(404).send();
      return reply.type('image/jpeg').header('cache-control', 'private, max-age=86400').send(createReadStream(file));
    });
    const mayDelete = (u: User) => { if (!isAdmin(u) && !u.can_delete) throw new UserError("Your account isn't allowed to delete music.", 403); };
    a.delete('/api/library/:id', async (req) => {
      mayDelete(req.user);
      const rows = albumTracks(albumRow(pid(req)).id);
      await deleteTracks(rows);
      return { deleted: rows.length };
    });
    a.delete('/api/tracks/:id', async (req) => {
      mayDelete(req.user);
      const t = get<TrackRow>('SELECT * FROM tracks WHERE id=?', Number(pid(req)) || 0);
      if (!t) throw new UserError('That song is not in the library any more.', 404);
      await deleteTracks([t]);
      return { deleted: 1, albumLeft: !!get('SELECT 1 FROM albums WHERE id=?', t.album_id) };
    });

    // ---------- admins ----------
    a.register(async (adm) => {
      adm.addHook('onRequest', async (req) => { if (!isAdmin(req.user)) throw new UserError('Only admins can do that.', 403); });

      adm.post('/api/library/scan', async () => {
        if (!settings().library.musicPath) throw new UserError('Set the music folder in Settings first.');
        void scan();
        return { ok: true };
      });

      const visible = (s: Settings) => ({
        ...s,
        jellyfin: { ...s.jellyfin, apiKey: '', hasApiKey: !!s.jellyfin.apiKey },
        slskd: { ...s.slskd, apiKey: '', hasApiKey: !!s.slskd.apiKey },
        qualityNames: QUALITIES,
        fixed: fixedByEnv,
      });
      adm.get('/api/settings', async () => visible(settings()));
      adm.put('/api/settings', async (req) => {
        const b = body(req) as { [K in 'auth' | 'jellyfin' | 'slskd' | 'library']?: Body } & { quality?: unknown; setupDone?: unknown };
        const s = structuredClone(settings());
        // Values that come from the environment can't be changed from the page.
        for (const name of Object.keys(fixedByEnv)) {
          const [group, key] = name.split('.') as ['slskd', string];
          if (b[group]) b[group][key] = (s[group] as unknown as Body)[key];
        }
        if (b.jellyfin) {
          s.jellyfin.url = urlIn(b.jellyfin.url ?? s.jellyfin.url);
          const key = str(b.jellyfin.apiKey).trim();
          if (key && key !== s.jellyfin.apiKey) {
            if (!s.jellyfin.url) throw new UserError('Add your Jellyfin address first.');
            await checkKey(s.jellyfin.url, key);
            s.jellyfin.apiKey = key;
          }
          s.jellyfin.refreshLibrary = bool(b.jellyfin.refreshLibrary, s.jellyfin.refreshLibrary);
        }
        if (b.auth) {
          for (const k of ['local', 'jellyfin', 'jellyfinNewUsers', 'newUserAutoApprove'] as const) s.auth[k] = bool(b.auth[k], s.auth[k]);
        }
        if (s.auth.jellyfin && !s.jellyfin.url) throw new UserError('Add your Jellyfin address before turning on Jellyfin sign-in.');
        if (b.auth || b.jellyfin) assertAdminCanSignIn(s.auth);
        if (b.slskd) {
          s.slskd.url = urlIn(b.slskd.url ?? s.slskd.url);
          if (str(b.slskd.apiKey)) s.slskd.apiKey = str(b.slskd.apiKey).trim();
          if (b.slskd.downloadsPath !== undefined) s.slskd.downloadsPath = await folder(b.slskd.downloadsPath, 'Soulseek downloads folder', false);
          s.slskd.quietSeconds = num(b.slskd.quietSeconds, 5, 30, s.slskd.quietSeconds);
          s.slskd.stallMinutes = num(b.slskd.stallMinutes, 1, 1440, s.slskd.stallMinutes);
        }
        const oldMusic = s.library.musicPath;
        if (b.library) {
          if (b.library.musicPath !== undefined) s.library.musicPath = await folder(b.library.musicPath, 'Music folder', true);
          if (b.library.recyclePath !== undefined) s.library.recyclePath = await folder(b.library.recyclePath, 'Recycle folder', true);
          if (b.library.albumFolder !== undefined) s.library.albumFolder = str(b.library.albumFolder).trim();
          if (b.library.fileName !== undefined) s.library.fileName = str(b.library.fileName).trim();
          s.library.scanHours = num(b.library.scanHours, 0, 720, s.library.scanHours);
          s.library.writeTags = bool(b.library.writeTags, s.library.writeTags);
          checkTemplates(s.library);
          const { musicPath, recyclePath } = s.library;
          if (musicPath && recyclePath && (path.resolve(musicPath) === path.resolve(recyclePath) || isInside(musicPath, recyclePath)))
            throw new UserError('The recycle folder has to be outside the music folder.');
          if (musicPath && s.slskd.downloadsPath && path.resolve(musicPath) === path.resolve(s.slskd.downloadsPath))
            throw new UserError('The music folder and the Soulseek downloads folder have to be different.');
        }
        if (Array.isArray(b.quality)) {
          const list = (b.quality as { id: keyof typeof QUALITIES; enabled: boolean }[]).filter((x) => x && Object.hasOwn(QUALITIES, x.id)).map((x) => ({ id: x.id, enabled: !!x.enabled }));
          if (new Set(list.map((x) => x.id)).size !== Object.keys(QUALITIES).length) throw new UserError('The quality list is incomplete.');
          if (!list.some((x) => x.enabled)) throw new UserError('Leave at least one quality turned on.');
          s.quality = list;
        }
        if (b.setupDone === true) s.setupDone = true;
        saveSettings(s);
        if (s.library.musicPath !== oldMusic) {
          run('DELETE FROM albums'); // the old folder's contents no longer count
          void scan();
        }
        return visible(s);
      });

      adm.post('/api/settings/test/slskd', async (req) => {
        const b = body(req);
        const cur = settings().slskd;
        const url = urlIn(b.url) || cur.url;
        const key = str(b.apiKey).trim() || cur.apiKey;
        if (!key) throw new UserError('Enter the slskd API key first.');
        return slskdStatus({ ...cur, url, apiKey: key });
      });
      adm.post('/api/settings/test/jellyfin', async (req) => {
        const b = body(req);
        const url = urlIn(b.url) || settings().jellyfin.url;
        const info = await jellyfinInfo(url);
        const key = str(b.apiKey).trim() || settings().jellyfin.apiKey;
        if (key) await checkKey(url, key);
        return { ...info, key: !!key };
      });
      // Signs in once as a Jellyfin administrator to create the API key. The password is not kept.
      adm.post('/api/settings/jellyfin-key', async (req) => {
        const b = body(req);
        const url = fixedByEnv['jellyfin.url'] ? settings().jellyfin.url : urlIn(b.url) || settings().jellyfin.url;
        if (!url) throw new UserError('Add your Jellyfin address first.');
        await jellyfinInfo(url);
        const jf = await jellyfinLogin(str(b.username).trim(), str(b.password), url, true);
        if (!jf) throw new UserError('Wrong Jellyfin username or password.');
        if (!jf.admin) throw new UserError('That is not a Jellyfin administrator account.');
        if (!jf.apiKey) throw new UserError(jf.keyError ?? 'Jellyfin would not create an API key.', 502);
        const s = structuredClone(settings());
        s.jellyfin.url = url;
        s.jellyfin.apiKey = jf.apiKey;
        saveSettings(s);
        return { ok: true };
      });

      // ----- people -----
      adm.get('/api/users', async () => all<User & { n: number }>('SELECT u.*, (SELECT COUNT(*) FROM jobs j WHERE j.user_id=u.id) n FROM users u ORDER BY u.id').map((u) => ({ ...publicUser(u), requests: u.n })));
      adm.post('/api/users', async (req) => {
        const b = body(req);
        const name = checkUsername(str(b.username));
        if (get('SELECT 1 FROM users WHERE username=?', name)) throw new UserError('That username is taken.', 409);
        run('INSERT INTO users(username,password_hash,role,auto_approve,can_delete,created_at) VALUES(?,?,?,?,?,?)',
          name, await hashPassword(str(b.password)), b.role === 'admin' ? 'admin' : 'user', bool(b.autoApprove, true) ? 1 : 0, bool(b.canDelete, false) ? 1 : 0, now());
        return { ok: true };
      });
      adm.patch('/api/users/:id', async (req) => {
        const u = get<User>('SELECT * FROM users WHERE id=?', Number(pid(req)) || 0);
        if (!u) throw new UserError('That user no longer exists.', 404);
        const b = body(req);
        const next: Partial<User> = {
          role: b.role === 'admin' || b.role === 'user' ? b.role : u.role,
          auto_approve: bool(b.autoApprove, !!u.auto_approve) ? 1 : 0,
          can_delete: bool(b.canDelete, !!u.can_delete) ? 1 : 0,
          enabled: bool(b.enabled, !!u.enabled) ? 1 : 0,
          password_hash: str(b.password) ? await hashPassword(str(b.password)) : u.password_hash,
        };
        assertAdminCanSignIn(undefined, { id: u.id, next });
        run('UPDATE users SET role=?,auto_approve=?,can_delete=?,enabled=?,password_hash=? WHERE id=?', next.role!, next.auto_approve!, next.can_delete!, next.enabled!, next.password_hash!, u.id);
        if (!next.enabled || str(b.password)) endAllSessions(u.id, u.id === req.user.id ? req : undefined);
        return { ok: true };
      });
      adm.delete('/api/users/:id', async (req) => {
        const id = Number(pid(req)) || 0;
        if (id === req.user.id) throw new UserError("You can't remove your own account.");
        assertAdminCanSignIn(undefined, { id, gone: true });
        run('DELETE FROM users WHERE id=?', id);
        return { ok: true };
      });
      adm.get('/api/users/jellyfin', async () => {
        const have = new Set(all<{ jellyfin_id: string }>('SELECT jellyfin_id FROM users WHERE jellyfin_id IS NOT NULL').map((x) => x.jellyfin_id));
        return (await jellyfinUsers()).map((u) => ({ ...u, added: have.has(u.id) }));
      });
      adm.post('/api/users/jellyfin', async (req) => {
        const ids = new Set(Array.isArray(body(req).ids) ? (body(req).ids as unknown[]).map(String) : []);
        const skipped: string[] = [];
        let added = 0;
        for (const u of await jellyfinUsers()) {
          if (!ids.has(u.id) || get('SELECT 1 FROM users WHERE jellyfin_id=?', u.id)) continue;
          if (addJellyfinUser(u)) added++; else skipped.push(u.name);
        }
        return { added, skipped };
      });
    });
  });
}

async function folder(v: unknown, label: string, writable: boolean): Promise<string> {
  const p = str(v, 1000).trim();
  if (!p) return '';
  if (!path.isAbsolute(p)) throw new UserError(`${label}: enter the full path.`);
  if (!(await exists(p)) || !(await fs.stat(p)).isDirectory()) throw new UserError(`${label}: ${p} doesn't exist on the machine yyzdrasil runs on.`);
  if (writable) await fs.access(p, fs.constants.W_OK).catch(() => { throw new UserError(`${label}: yyzdrasil isn't allowed to write to ${p}.`); });
  return path.resolve(p);
}
