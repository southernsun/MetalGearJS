#!/usr/bin/env node
// Compares our sound driver (web/sound.js) with the original's: both play the same requests, and after every interrupt all
// registers of the sound chip have to be the same. Every effect and every piece of music on its own, then random mixes with
// fades, the radio and the pause in between.
//   node Tools/z80/sounds.mjs            compare
//   node Tools/z80/sounds.mjs --record   compare, and write the checksums for web/sound.headless.mjs (sounds.json)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('./sounds.json', import.meta.url));
export const recorded = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
export async function loadSound() {
  await import('../../web/sound.js');
  return { MGSound: globalThis.MGSound, data: globalThis.MGSound.parse(JSON.parse(fs.readFileSync(new URL('../../web/assets/sound-data.json', import.meta.url), 'utf8'))) };
}
// [name, [[tick, what, number]...], ticks]
export function scenes() {
  const out = [];
  for (let id = 1; id <= 0x5C; id++) if (id < 0x29 || (id - 0x29) % 3 === 0) out.push(['sound ' + id.toString(16), [[0, 'radio', 0x37], [0, 'sound', id]], id < 0x29 ? 300 : 60 * 180]);
  let seed = 1; const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF) % n;
  for (let k = 0; k < 150; k++) {
    const ev = [];
    for (let t = 0; t < 900; t += 1 + rnd(40)) {
      const q = rnd(10); ev.push(q < 6 ? [t, 'sound', 1 + rnd(0x28)] : q < 8 ? [t, 'sound', 0x29 + 3 * rnd(18)] : q === 8 ? [t, 'fade', 0x29 + 3 * rnd(10)] : [t, 'restore']);
      if (!rnd(4)) ev.push([t, 'radio', rnd(256)]);
    }
    out.push(['mix ' + k, ev, 900]);
  }
  return out;
}
// What can be heard: the period of a silent tone does not count, and a write to register 13 starts the envelope again.
export class Registers {
  constructor() { this.r = new Uint8Array(16); this.env = []; }
  write(reg, x) { this.r[reg] = x; if (reg === 13) this.env.push(x); }
  text() { const r = [...this.r]; for (let c = 0; c < 3; c++) { r[c * 2 + 1] &= 15; if (r[7] >> c & 1) r[c * 2] = r[c * 2 + 1] = 0; } const t = r.join(' ') + '|' + this.env.join(); this.env = []; return t; }
}
const ask = { sound: (d, x) => d.setSound(x), fade: (d, x) => d.fadeTo(x), restore: (d) => d.restore(), radio: (d, x) => { d.radioFreq = x; } };
// Our driver alone: onTick(text) after every tick; returns the checksum of them all.
export function play(MGSound, data, [, events, ticks], start, onTick) {
  const chip = new Registers(), d = new MGSound.Driver(data, (r, x) => chip.write(r, x)); if (start) d.v.set(start); let h = 0x811C9DC5;
  for (let t = 0; t < ticks; t++) {
    for (const [at, k, x] of events) if (at === t) ask[k](d, x);
    d.tick(); const text = chip.text(); for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    if (onTick && onTick(t, text) === false) return null;
  }
  return h;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { Msx } = await import('./msx.mjs'), { MGSound, data } = await loadSound();
  class SoundMsx extends Msx { bios(a) { if (a === 0x93) (this.chip ||= new Registers()).write(this.cpu.a & 15, this.cpu.e); else super.bios(a); } }      // WRTPSG
  const m = new SoundMsx(), start = m.save(), sums = {}; let bad = 0, total = 0;
  for (const s of scenes()) {
    m.load(start); m.bank[1] = 4; m.bank[2] = 5; m.chip = new Registers();      // the banks with the sound data
    const sum = play(MGSound, data, s, m.ram.slice(0, 256), (t, ours) => {
      for (const [at, k, x] of s[1]) if (at === t) {
        if (k === 'sound') m.call('SetSound', { a: x }); else m.set({ fade: 'MusicToSet', restore: 'RestoreSoundData', radio: 'RadioFreq' }[k], k === 'restore' ? 1 : x);
      }
      m.call('UpdateSound'); total++; const orig = m.chip.text(); if (orig === ours) return true;
      bad++; console.log(`${s[0]} tick ${t}\n  original ${orig}\n  ours     ${ours}`); return false;
    });
    sums[s[0]] = sum; if (sum !== null && sum !== play(MGSound, data, s)) { bad++; console.log(s[0] + ": the memory at the start makes a difference"); }
  }
  console.log(`${scenes().length - bad} of ${scenes().length} scenes the same, ${total} ticks`);
  if (bad) process.exitCode = 1; else if (process.argv.includes('--record')) fs.writeFileSync(FILE, JSON.stringify(sums) + '\n');
}
