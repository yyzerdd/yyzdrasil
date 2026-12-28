import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = path.join(os.tmpdir(), `yyzdrasil-test-${process.pid}`);
const { fileQuality, queries, rank } = await import('../server/matcher.ts');
const { checkTemplates, destination } = await import('../server/importer.ts');
const { safeName, isInside, norm } = await import('../server/util.ts');
const { settings } = await import('../server/settings.ts');

type Target = Parameters<typeof queries>[0];
const names = ['Slow Ferry', 'Copper Weather', "Aunt Marguerite's Radio", 'Low Tide'];
const track = (title: string, i: number, disc = 1) => ({ idx: i, disc, pos: i + 1, title, artist: 'The Lanterns', length: 180000 + i * 20000, recordingId: `r${i}` });
const album: Target = { kind: 'album', artist: 'The Lanterns', album: 'Harbor Lights', year: '2019', tracks: names.map((n, i) => track(n, i)) };
const file = (filename: string, i: number, extra = {}) => ({ filename, size: 25_000_000, length: 180 + i * 20, bitDepth: 16, sampleRate: 44100, ...extra });
const peer = (username: string, files: ReturnType<typeof file>[], extra = {}) => ({ username, files, hasFreeUploadSlot: true, queueLength: 0, uploadSpeed: 1e6, ...extra });
const q = settings().quality;

test('matches the usual ways people name files', () => {
  const styles = [
    (n: string, i: number) => `Music\\The Lanterns\\Harbor Lights (2019)\\0${i + 1} - ${n}.flac`,
    (n: string, i: number) => `Music\\The Lanterns - Harbor Lights\\0${i + 1}. The Lanterns - ${n}.flac`,
    (n: string, i: number) => `share\\The Lanterns - Harbor Lights\\The Lanterns - Harbor Lights - 0${i + 1} - ${n}.flac`,
    (n: string, i: number) => `share\\the_lanterns-harbor_lights\\0${i + 1}_${n.toLowerCase().replaceAll(' ', '_')}.flac`,
    (n: string, i: number) => `share\\The Lanterns\\Harbor Lights\\1-0${i + 1} ${n}.flac`,
  ];
  for (const s of styles) {
    const [c] = rank(album, [peer('a', names.map((n, i) => file(s(n, i), i)))], q);
    assert.equal(c?.matched, 4, s('X', 0));
    assert.deepEqual(c.files.map((f) => f.trackIdx), [0, 1, 2, 3]);
    assert.deepEqual(c.rejections, [], s('X', 0));
  }
});

test('joins disc folders and keeps discs apart', () => {
  const two: Target = { ...album, tracks: [track('Intro', 0, 1), track('Intro', 1, 2)].map((t) => ({ ...t, pos: 1 })) };
  const [c] = rank(two, [peer('a', [file('m\\The Lanterns\\Harbor Lights\\CD2\\01 Intro.flac', 1), file('m\\The Lanterns\\Harbor Lights\\CD1\\01 Intro.flac', 0)])], q);
  assert.equal(c.matched, 2);
  assert.match(c.files[0].filename, /CD1/);
});

test('explains why a source is skipped', () => {
  const f = (dir: string, ext = 'flac', extra = {}) => names.map((n, i) => file(`m\\The Lanterns\\${dir}\\0${i + 1} ${n}.${ext}`, i, extra));
  const why = (files: ReturnType<typeof file>[]) => rank(album, [peer('a', files)], q)[0].rejections.join();
  assert.match(why(f('Harbor Lights').slice(0, 3)), /Only 3 of 4/);
  assert.match(why(f('Harbor Lights (Live)')), /live version/);
  assert.match(why(f('Harbor Lights', 'mp3', { bitRate: 128 })), /turned off/);
  assert.match(why(f('Harbor Lights').map((x) => ({ ...x, length: x.length + 40 }))), /wrong length/);
});

test('prefers better quality, then a source that is ready', () => {
  const f = (ext: string, extra = {}) => names.map((n, i) => file(`m\\The Lanterns\\Harbor Lights\\0${i + 1} ${n}.${ext}`, i, extra));
  const order = rank(album, [
    peer('mp3', f('mp3', { bitRate: 320 })), peer('busy', f('flac'), { hasFreeUploadSlot: false, queueLength: 40 }), peer('ready', f('flac')),
  ], q).map((c) => c.username);
  assert.deepEqual(order, ['ready', 'busy', 'mp3']);
});

test('single songs need the right artist, title and length', () => {
  const song: Target = { ...album, kind: 'track', tracks: [track('Slow Ferry', 0)] };
  const r = rank(song, [peer('a', [
    file('m\\The Lanterns\\Harbor Lights\\01 Slow Ferry.flac', 0), file('m\\Somebody Else\\Hits\\01 Slow Ferry.flac', 0), file('m\\The Lanterns\\Live\\01 Slow Ferry.flac', 0, { length: 260 }),
  ])], q);
  assert.equal(r.filter((c) => !c.rejections.length).length, 1);
  assert.match(r[0].folder, /Harbor Lights/);
});

test('reads quality from what the peer reports', () => {
  assert.equal(fileQuality(file('a.flac', 0, { bitDepth: 24 })), 'flac24');
  assert.equal(fileQuality(file('a.mp3', 0, { bitRate: 320 })), 'mp3_320');
  assert.equal(fileQuality(file('a.mp3', 0, { bitRate: 245, isVariableBitRate: true })), 'mp3_v0');
  assert.equal(fileQuality(file('a.mp3', 0, { bitRate: 128 })), 'low');
});

test('search words survive punctuation and accents', () => {
  const song = (artist: string, title: string) => queries({ kind: 'track', artist, album: 'X', tracks: [{ ...track(title, 0), title }] });
  assert.equal(song('Simon & Garfunkel', "Aunt Marguerite's Old Radio (Remastered)")[0], 'simon garfunkel aunt old radio');
  assert.equal(song('AC/DC', "Don't Stop")[0], 'ac dc don t stop');
  assert.ok(song('Björk', 'Jóga').includes('björk jóga'));
  assert.ok(song('Sigur', '亡き王女').some((s) => s.includes('亡き王女')));
});

test('file names are safe on every system and stay in the music folder', () => {
  assert.equal(safeName('AC/DC: Live?'), 'AC_DC_ Live_');
  assert.equal(safeName('..'), '_');
  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName('Endless...'), 'Endless');
  assert.notEqual(norm('÷'), norm('+'));
  const lib = { ...settings().library, musicPath: path.resolve('/music') };
  const info = { target: { ...album, artist: '..', album: '../../etc' }, rg: 'x', releaseId: 'x', expected: 4, discs: 1, genres: [] };
  assert.ok(isInside('/music', destination(info, album.tracks[0], 'flac', lib)));
  assert.throws(() => checkTemplates({ ...lib, albumFolder: '../{album}' }));
  assert.throws(() => checkTemplates({ ...lib, fileName: '{nope}{title}' }));
});
