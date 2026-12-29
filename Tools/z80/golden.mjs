#!/usr/bin/env node
// Records what the original does (Tools/z80/golden.gz), so web/original.headless.mjs can check our game against it without the
// original at hand: for every step two flags, the frame counter and a checksum of the state. No data of the game itself.
//   node Tools/z80/golden.mjs        write it again (only after `node Tools/z80/run.mjs` finds no differences)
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

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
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
      out.push([i, { ...rest, ...(mode.mission ? { mission: room } : {}), tick: record.tick, run: seed, mode: Object.keys(mode)[0] || '', steps: record.length }, record, bot ? keys.slice(0, record.length) : []]);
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
