#!/usr/bin/env node
// Plays the original game (rebuilt from the disassembly's listing, in our own Z80 emulator) and web/game.js side by side in
// every room and reports the first step where they differ. See docs/tools/z80-compare.md.
//
//   node Tools/z80/run.mjs                     every room, seeds 0-2
//   node Tools/z80/run.mjs --seeds 1-8         other random runs
//   node Tools/z80/run.mjs --rooms 60-63       a few rooms
//   node Tools/z80/run.mjs --deep              1200 steps instead of 300, Snake cannot die, any side, any rank
//   node Tools/z80/run.mjs --story             other points in the story, coming from any room, often with the alarm on
//   node Tools/z80/run.mjs --exits --seeds 1-7 the ways out of every room (a seed is a door, a wall or a side): lifts, ladders, lorries, the parachute
//   node Tools/z80/run.mjs --menus             visits to the weapon menu, the equipment menu and the radio
//   node Tools/z80/run.mjs --hunt              Snake goes after items, prisoners, enemies and doors on purpose
//   node Tools/z80/run.mjs --missions          the bosses, bombs on Metal Gear and on walls, the parachute, the ladders at the end...; "room" is the number of the mission
//   node Tools/z80/run.mjs --jobs 4            how many processes at a time (default: three quarters of the processors)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { romDir } from '../rom-source.mjs';

export const haveListing = () => fs.existsSync(path.join(romDir, 'MetalGear.lst'));
const range = (t) => { const [a, b] = t.split('-').map(Number); return [a, b ?? a]; };

async function worker(rooms, seed, mode) {
  const C = await import('./compare.mjs'), m = C.original(), out = [];
  for (const room of rooms) {
    try {
      const s = C.scene(m, room, seed, mode); if (!s) continue;
      const r = await C.play(s);
      out.push({ room: s.name ? room + ' (' + s.name + ', room ' + s.room + ')' : room, seed, step: r.step, diff: r.diff.length ? r.diff.map((d) => d[0] + ': ' + d[1] + ' | ' + d[2]).join('; ') : '' });
    } catch (e) { out.push({ room, seed, step: -1, diff: 'ERROR ' + e.stack.split('\n').slice(0, 3).join(' ') }); }
  }
  return out;
}

// Runs everything over several processes; resolves to [{ room, seed, step, diff }], diff '' = the same all the way.
export function compareRooms({ seeds = [0, 2], rooms = [0, 221], jobs = Math.max(1, Math.floor(os.cpus().length * 0.75)), ...mode } = {}) {
  const work = [];
  for (let s = seeds[0]; s <= seeds[1]; s++) for (let r = rooms[0]; r <= rooms[1]; r += mode.mission ? 6 : 22)
    work.push({ rooms: Array.from({ length: Math.min(mode.mission ? 6 : 22, rooms[1] - r + 1) }, (_, i) => r + i), seed: s, mode });
  const out = [];
  return new Promise((done) => {
    let live = Math.min(jobs, work.length);
    for (let i = live; i > 0; i--) {
      const p = fork(fileURLToPath(import.meta.url), ['--worker'], { silent: true });
      const next = () => { const w = work.shift(); if (w) { p.job = w; p.send(w); } else { p.job = null; p.disconnect(); } };
      p.on('message', (l) => { out.push(...l); next(); });
      p.on('exit', (code) => { if (p.job) out.push({ room: p.job.rooms[0], seed: p.job.seed, step: -1, diff: 'ERROR the process stopped (' + code + ')' }); if (--live === 0) done(out); });
      next();
    }
  });
}

const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf('--' + n); return i < 0 ? null : args[i + 1]; };
if (args[0] === '--worker') process.on('message', async (w) => process.send(await worker(w.rooms, w.seed, w.mode)));
else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!haveListing()) { console.log('SKIPPED: ' + path.join(romDir, 'MetalGear.lst') + ' is not there (assemble the disassembly first).'); process.exit(0); }
  const t = Date.now(), o = { deep: args.includes('--deep'), story: args.includes('--story'), exits: args.includes('--exits'), menus: args.includes('--menus'), hunt: args.includes('--hunt'), mission: args.includes('--missions') };
  if (o.mission) o.rooms = [0, (await import('./compare.mjs')).MISSIONS.length - 1];
  if (opt('seeds')) o.seeds = range(opt('seeds')); if (opt('rooms')) o.rooms = range(opt('rooms')); if (opt('jobs')) o.jobs = +opt('jobs');
  const res = (await compareRooms(o)).sort((a, b) => parseInt(a.room) - parseInt(b.room) || a.seed - b.seed), bad = res.filter((r) => r.diff);
  for (const r of bad) console.log('room ' + r.room + ' seed ' + r.seed + ' step ' + r.step + '  (original | ours)  ' + r.diff.slice(0, 220));
  console.log(res.length - bad.length + ' of ' + res.length + ' scenes the same, ' + res.reduce((n, r) => n + Math.max(0, r.step), 0) + ' steps  (' + ((Date.now() - t) / 1000).toFixed(1) + 's)');
  process.exitCode = bad.length ? 1 : 0;
}
