#!/usr/bin/env node
// Records what the original does (Tools/z80/golden.gz), so web/original.headless.mjs can check our game against it without the
// original at hand: for every step two flags, the frame counter and a checksum of the state. No data of the game itself.
//   node Tools/z80/golden.mjs        write it again (only after `node Tools/z80/run.mjs` finds no differences)
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('./golden.gz', import.meta.url));

export function readGolden() {
  const b = zlib.gunzipSync(fs.readFileSync(FILE)), n = b.readUInt32LE(0), list = JSON.parse(b.toString('utf8', 4, 4 + n));
  let at = 4 + n; const total = list.reduce((a, s) => a + s.steps, 0);
  for (const s of list) { s.rec = Array.from({ length: s.steps }, (_, i) => [b[at + i], b[at + total + i], b[at + 2 * total + i] | b[at + 3 * total + i] << 8]); at += s.steps; }
  return list;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const C = await import('./compare.mjs'), m = C.original(), list = [], all = [];
  // Every room once with a random walk; every third room also through a way out, with the menus and radio, and with an alarm.
  const todo = [];
  for (let room = 0; room < 222; room++) {
    todo.push([room, 1 + room % 4, {}]);
    todo.push([room, 1 + (room >> 2) % 4, [{ exits: true }, { menus: true }, { story: true }][room % 3]]);
  }
  for (const [room, seed, mode] of todo) {
    const s = C.scene(m, room, seed, mode); if (!s) continue;
    const record = [], r = await C.play(s, { record });
    if (r.diff.length) { console.error(`room ${room} seed ${seed} ${Object.keys(mode)} differs at step ${r.step}: ${r.diff.join(' ')}`); process.exit(1); }
    const { keys, ...rest } = s; list.push({ ...rest, tick: record.tick, run: seed, mode: Object.keys(mode)[0] || '', steps: record.length }); all.push(...record);
  }
  const head = Buffer.from(JSON.stringify(list)), len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  const plane = (f) => Buffer.from(all.map(f));
  const z = zlib.gzipSync(Buffer.concat([len, head, plane((r) => r[0]), plane((r) => r[1]), plane((r) => r[2] & 255), plane((r) => r[2] >> 8)]), { level: 9 });
  fs.writeFileSync(FILE, z); console.log(`${list.length} scenes, ${all.length} steps, ${z.length} bytes`);
}
