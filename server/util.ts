import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const VERSION: string = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8')).version;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const now = () => Date.now();
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function log(...parts: unknown[]) {
  console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...parts);
}

/** An error whose message is meant for the person using the app. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Lowercase, no accents, no punctuation: the form used for all name comparisons. */
export function norm(s: string | null | undefined): string {
  const base = (s ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`´]/g, '');
  const cleaned = base.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // Names made only of symbols ("÷", "+") would otherwise all compare as equal.
  return cleaned || base.trim();
}

/** Drops "(Deluxe Edition)", "[Remastered 2011]", "feat. X" and similar suffixes. */
export function core(s: string): string {
  const out = s
    .replace(/[([][^)\]]*[)\]]/g, ' ')
    .replace(/\b(feat|ft|featuring)\b\.?.*$/i, ' ')
    .trim();
  return norm(out) ? out : s;
}

/** Dice similarity on letter pairs, 0 to 1. */
export function similarity(a: string, b: string): number {
  const x = norm(a).replace(/ /g, '');
  const y = norm(b).replace(/ /g, '');
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const pairs = new Map<string, number>();
  for (let i = 0; i < x.length - 1; i++) {
    const p = x.slice(i, i + 2);
    pairs.set(p, (pairs.get(p) ?? 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < y.length - 1; i++) {
    const p = y.slice(i, i + 2);
    const n = pairs.get(p) ?? 0;
    if (n > 0) {
      hits++;
      pairs.set(p, n - 1);
    }
  }
  return (2 * hits) / (x.length + y.length - 2);
}

/** True when `needle` appears in `haystack` on word boundaries. */
export function containsWords(haystack: string, needle: string): boolean {
  const n = norm(needle);
  return !!n && ` ${norm(haystack)} `.includes(` ${n} `);
}

/** Makes one path segment that is legal on Windows, macOS and Linux. */
export function safeName(s: string): string {
  let out = s
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(out)) out = `_${out}`;
  return [...out].slice(0, 110).join('').trim() || '_';
}

/** Limits how many callers run at once. */
export class Semaphore {
  private free: number;
  private waiting: (() => void)[] = [];
  constructor(n: number) {
    this.free = n;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((r) => this.waiting.push(r));
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

export const exists = (p: string) => fs.access(p).then(() => true, () => false);

/** True when `child` is strictly inside `root`. */
export function isInside(root: string, child: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Moves a file, also between drives, without ever leaving a half-written target. */
export async function moveFile(from: string, to: string) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    const part = `${to}.part`;
    await fs.copyFile(from, part);
    await fs.rename(part, to);
    await fs.unlink(from);
  }
}
