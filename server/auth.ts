import type { FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { all, get, run } from './db.ts';
import { jellyfinLogin } from './jellyfin.ts';
import { settings } from './settings.ts';
import { now, sha, token, UserError } from './util.ts';

export interface User {
  id: number;
  username: string;
  password_hash: string | null;
  jellyfin_id: string | null;
  role: 'admin' | 'user';
  auto_approve: number;
  can_delete: number;
  enabled: number;
  created_at: number;
  last_login: number | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: User;
  }
}

const COOKIE = 'yyzdrasil';
const SESSION_MS = 30 * 24 * 3600e3;
const kdf = promisify(scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;
const KDF = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string) {
  if (password.length < 8) throw new UserError('Use a password with at least 8 characters.');
  if (password.length > 200) throw new UserError('That password is too long.');
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await kdf(password, salt, 32, KDF)).toString('hex')}`;
}

async function checkPassword(password: string, stored: string | null | undefined) {
  // Always do the work, so timing does not reveal which usernames exist.
  const [salt, hash] = (stored ?? `${'00'.repeat(16)}:${'00'.repeat(32)}`).split(':');
  const got = await kdf(password.slice(0, 200), Buffer.from(salt, 'hex'), 32, KDF);
  return timingSafeEqual(got, Buffer.from(hash, 'hex')) && !!stored;
}

export function checkUsername(name: string) {
  const n = name.trim();
  if (!n || n.length > 64) throw new UserError('Enter a username of up to 64 characters.');
  return n;
}

export const publicUser = (u: User) => ({
  id: u.id,
  username: u.username,
  role: u.role,
  autoApprove: u.role === 'admin' || !!u.auto_approve,
  canDelete: u.role === 'admin' || !!u.can_delete,
  enabled: !!u.enabled,
  hasPassword: !!u.password_hash,
  hasJellyfin: !!u.jellyfin_id,
  createdAt: u.created_at,
  lastLogin: u.last_login,
});

// ---- failed login throttle ----
const fails = new Map<string, { n: number; until: number }>();
const WINDOW = 15 * 60e3;
function throttle(keys: [string, number][]) {
  for (const [k, max] of keys) {
    const f = fails.get(k);
    if (f && f.until > now() && f.n >= max)
      throw new UserError('Too many failed sign-ins. Wait 15 minutes and try again.', 429);
  }
}
function failed(keys: [string, number][]) {
  for (const [k] of keys) {
    const f = fails.get(k);
    if (f && f.until > now()) f.n++;
    else fails.set(k, { n: 1, until: now() + WINDOW });
  }
}
setInterval(() => {
  for (const [k, f] of fails) if (f.until < now()) fails.delete(k);
  run('DELETE FROM sessions WHERE expires_at < ?', now());
  run('DELETE FROM cache WHERE expires_at < ?', now() - 30 * 24 * 3600e3);
}, 10 * 60e3).unref();

export async function signIn(method: 'local' | 'jellyfin', username: string, password: string, ip: string): Promise<User> {
  const keys: [string, number][] = [[`ip:${ip}`, 30], [`u:${ip}:${username.toLowerCase()}`, 8]];
  throttle(keys);
  const cfg = settings();
  const wrong = () => {
    failed(keys);
    return new UserError('Wrong username or password.', 401);
  };
  let user: User | undefined;
  if (method === 'local') {
    if (!cfg.auth.local) throw new UserError('Password sign-in is turned off.', 403);
    user = get<User>('SELECT * FROM users WHERE username=?', username);
    if (!(await checkPassword(password, user?.password_hash))) throw wrong();
  } else {
    if (!cfg.auth.jellyfin) throw new UserError('Jellyfin sign-in is turned off.', 403);
    const jf = await jellyfinLogin(username, password);
    if (!jf) throw wrong();
    user = get<User>('SELECT * FROM users WHERE jellyfin_id=?', jf.id);
    if (!user) {
      if (!cfg.auth.jellyfinNewUsers) throw new UserError('Your Jellyfin account has not been given access yet. Ask an admin to add you.', 403);
      user = addJellyfinUser(jf);
      if (!user)
        throw new UserError(`An account named ${jf.name} already exists here. Sign in with its password, then link Jellyfin from your account page.`, 409);
    }
  }
  if (!user!.enabled) throw new UserError('This account is turned off.', 403);
  fails.delete(keys[1][0]);
  run('UPDATE users SET last_login=? WHERE id=?', now(), user!.id);
  return user!;
}

/** Returns undefined if a different account already has that name. */
export function addJellyfinUser(jf: { id: string; name: string }): User | undefined {
  if (get('SELECT 1 FROM users WHERE username=?', jf.name)) return undefined;
  run(
    'INSERT INTO users(username,jellyfin_id,auto_approve,created_at) VALUES(?,?,?,?)',
    jf.name, jf.id, settings().auth.newUserAutoApprove ? 1 : 0, now(),
  );
  return get<User>('SELECT * FROM users WHERE jellyfin_id=?', jf.id);
}

export function startSession(req: FastifyRequest, reply: FastifyReply, user: User) {
  const t = token();
  run('INSERT INTO sessions VALUES(?,?,?,?)', sha(t), user.id, now(), now() + SESSION_MS);
  reply.setCookie(COOKIE, t, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https', maxAge: SESSION_MS / 1000,
  });
}

export function endSession(req: FastifyRequest, reply: FastifyReply) {
  const t = req.cookies[COOKIE];
  if (t) run('DELETE FROM sessions WHERE token_hash=?', sha(t));
  reply.clearCookie(COOKIE, { path: '/' });
}

/** Signs a user out everywhere, except for the request's own session if given. */
export function endAllSessions(userId: number, keep?: FastifyRequest) {
  const t = keep?.cookies[COOKIE];
  run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', userId, t ? sha(t) : '');
}

export function currentUser(req: FastifyRequest): User | undefined {
  const t = req.cookies[COOKIE];
  if (!t) return undefined;
  return get<User>(
    'SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.enabled=1',
    sha(t), now(),
  );
}

export const isAdmin = (u: User) => u.role === 'admin';

/** Stops a change that would leave no admin able to sign in. */
export function assertAdminCanSignIn(auth = settings().auth, except?: { id: number; gone?: boolean; next?: Partial<User> }) {
  const admins = all<User>('SELECT * FROM users')
    .filter((u) => !(except?.gone && u.id === except.id))
    .map((u) => (except?.next && u.id === except.id ? { ...u, ...except.next } : u))
    .filter((u) => u.role === 'admin' && u.enabled);
  const ok = admins.some((u) => (auth.local && u.password_hash) || (auth.jellyfin && u.jellyfin_id));
  if (!ok)
    throw new UserError('That would lock every admin out. Give an admin another way to sign in first (a password or a linked Jellyfin account).');
}
