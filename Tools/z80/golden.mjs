#!/usr/bin/env node
// Records what the original does (Tools/z80/golden.gz), so web/original.headless.mjs can check our game against it without the
// original at hand: for every step two flags, the frame counter and a checksum of the state. No data of the game itself.
//   node Tools/z80/golden.mjs           write it again (only after `node Tools/z80/run.mjs` finds no differences)
//   node Tools/z80/golden.mjs screens   only the title and the start, with their pictures
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PARTS = Math.max(1, Math.floor(os.cpus().length * 0.75));
const FILE = fileURLToPath(new URL('./golden.gz', import.meta.url));

export function readGolden() {
  const b = zlib.gunzipSync(fs.readFileSync(FILE)), n = b.readUInt32LE(0), list = JSON.parse(b.toString('utf8', 4, 4 + n));
  let at = 4 + n; const total = list.reduce((a, s) => a + s.steps, 0);
  let k = at + 4 * total;
  for (const s of list) {
    if (s.bot) { s.keys = [...b.subarray(k, k + s.steps)]; k += s.steps; }      // what the bot pressed
    s.rec = Array.from({ length: s.steps }, (_, i) => [b[at + i], b[at + total + i], b[at + 2 * total + i] | b[at + 3 * total + i] << 8]); at += s.steps; }
  return list;
}

// The title with its demos, and the start of the game: { title: [[flags, tick, checksum]...], start: [...] }.
const SCREENS = fileURLToPath(new URL('./screens.gz', import.meta.url));
export function readScreens() {
  const b = zlib.gunzipSync(fs.readFileSync(SCREENS)), n = b.readUInt32LE(0), rec = Array.from({ length: b.length / 4 - 1 }, (_, i) => [b[4 + i * 4], b[5 + i * 4], b.readUInt16LE(6 + i * 4)]);
  return { title: rec.slice(0, n), start: rec.slice(n) };
}
// Of some of those steps also a checksum of the picture: { title: [[step, checksum]...], start: [...] } (screen-pics.gz).
const PICS = fileURLToPath(new URL('./screen-pics.gz', import.meta.url));
export const readPics = () => JSON.parse(zlib.gunzipSync(fs.readFileSync(PICS)));
async function writePics() {
  const { screens } = await import('./screens.mjs'), P = await import('./pictures.mjs'), out = {}; let left = 0;
  for (const [name, every] of [['title', 23], ['start', 9]]) {
    const scr = P.screen(), rec = out[name] = [];
    await screens(name, { screen: scr, look(m, sb, i, phase, ours) {
      if (phase !== ours || i % every) { sb.__G('drawFigures')(); return; }
      const a = P.pictureSum(P.pictureOriginal(m, P.figuresIn(phase, sb)));
      if (a === P.pictureSum(P.picturePort(sb, scr))) rec.push([i, a]); else left++;       // what still differs: pictures.mjs --title, --start
    } });
  }
  fs.writeFileSync(PICS, zlib.gzipSync(JSON.stringify(out), { level: 9 })); console.log(`${out.title.length + out.start.length} pictures of the title and the start, ${left} left out`);
}
export async function writeScreens() {
  await writePics();
  const { screens } = await import('./screens.mjs'), out = {};
  for (const name of ['title', 'start']) { const record = out[name] = [], q = await screens(name, { record }); if (q.diff) throw new Error(name + ' differs at step ' + q.step + ': ' + q.diff); }
  const all = [...out.title, ...out.start], b = Buffer.alloc(4 + all.length * 4); b.writeUInt32LE(out.title.length);
  all.forEach(([f, t, c], i) => { b[4 + i * 4] = f; b[5 + i * 4] = t; b.writeUInt16LE(c, 6 + i * 4); });
  fs.writeFileSync(SCREENS, zlib.gzipSync(b, { level: 9 })); console.log(all.length + ' steps of the title and the start');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  if (!process.argv[2] || process.argv[2] === 'screens') await writeScreens(); if (process.argv[2] === 'screens') process.exit(0);
  const C = await import('./compare.mjs'), m = C.original(), part = +process.argv[2] || 0;
  // Every room once with a random walk; every third room also through a way out, with the menus and radio, and with an alarm.
  // Then the missions, and the bot in every sixth room (and two where a guard is stunned at the edge).
  const todo = [];
  for (let room = 0; room < 222; room++) {
    todo.push([room, 1 + room % 4, {}]);
    todo.push([room, 1 + (room >> 2) % 4, [{ exits: true }, { menus: true }, { story: true }][room % 3]]);
  }
  C.MISSIONS.forEach((_, i) => todo.push([i, 1, { mission: true }]));
  for (let room = 0; room < 222; room += 6) todo.push([room, 5, { hunt: true }]);
  todo.push([25, 3, { hunt: true }], [80, 2, { hunt: true }]);
  if (part) {                                     // one of the processes: every PARTS-th scene
    const out = [];
    for (let i = part - 1; i < todo.length; i += PARTS) {
      const [room, seed, mode] = todo[i], s = C.scene(m, room, seed, mode); if (!s) continue;
      const record = [], r = await C.play(s, { record });
      if (r.diff.length) { process.send(`room ${room} seed ${seed} ${Object.keys(mode)} differs at step ${r.step}: ${r.diff.join(' ')}`); process.exit(1); }
      const { keys, bot, ...rest } = s; if (bot) rest.bot = true;
      out.push([i, { ...rest, ...(mode.mission ? { mission: room } : {}), tick: record.tick, snd: record.snd, area: record.area, run: seed, mode: Object.keys(mode)[0] || '', steps: record.length }, record, bot ? keys.slice(0, record.length) : []]);
    }
    process.send(out, () => process.exit(0));
    await new Promise(() => {});
  }
  const parts = await Promise.all(Array.from({ length: PARTS }, (_, i) => new Promise((done) => {
    let got = null; const p = fork(fileURLToPath(import.meta.url), [String(i + 1)]); p.on('message', (l) => { got = l; }); p.on('exit', () => done(got));
  })));
  const wrong = parts.filter((p) => !Array.isArray(p)); if (wrong.length) { console.error(wrong.join('\n')); process.exit(1); }
  const scenes = parts.flat().sort((a, b) => a[0] - b[0]), list = scenes.map((s) => s[1]), all = scenes.flatMap((s) => s[2]), pressed = scenes.flatMap((s) => s[3]);
  const head = Buffer.from(JSON.stringify(list)), len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  const plane = (f) => Buffer.from(all.map(f));
  const z = zlib.gzipSync(Buffer.concat([len, head, plane((r) => r[0]), plane((r) => r[1]), plane((r) => r[2] & 255), plane((r) => r[2] >> 8), Buffer.from(pressed)]), { level: 9 });
  fs.writeFileSync(FILE, z); console.log(`${list.length} scenes, ${all.length} steps, ${z.length} bytes`);
}
