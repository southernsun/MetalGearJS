// The sound driver and the sound chip (web/sound.js). The driver is checked against a recording of the ORIGINAL (checksums of
// all chip registers in every tick: Tools/z80/sounds.json, made by `node Tools/z80/sounds.mjs --record`); the chip against the
// formulas of its data sheet: a tone of period P sounds at 1789772.5 / (16 P) Hz. Run: node web/sound.headless.mjs
import fs from 'node:fs';
import { loadSound, scenes, play, recorded } from '../Tools/z80/sounds.mjs';

const results = [], check = (name, ok, extra = '') => results.push([name, !!ok, extra]);
const { MGSound, data } = await loadSound(), want = recorded(), RATE = 48000;

const list = scenes(), wrong = list.filter((s) => play(MGSound, data, s) !== want[s[0]]).map((s) => s[0]);
check(`the driver writes what the original writes: ${list.length} scenes`, list.length === 208 && !wrong.length, wrong.slice(0, 8).join(', '));

// ---- the chip
const chip = (regs, seconds = 1) => { const c = new MGSound.Chip(RATE), buf = new Float32Array(RATE * seconds); for (const [r, x] of regs) c.write(r, x); c.fill(buf, 0, buf.length); return buf; };
const crossings = (b) => { let n = 0; for (let i = 1; i < b.length; i++) if (b[i - 1] < 0 && b[i] >= 0) n++; return n; };
const level = (b) => Math.sqrt(b.reduce((a, x) => a + x * x, 0) / b.length);
for (const p of [254, 508, 1000]) { const hz = crossings(chip([[7, 0x3E], [0, p & 255], [1, p >> 8], [8, 15]])), right = 1789772.5 / 16 / p; check(`a tone of period ${p} sounds at ${right.toFixed(1)} Hz, not an octave lower`, Math.abs(hz - right) < 2, hz); }
{ const a = level(chip([[7, 0x3E], [0, 254], [8, 15]])), b = level(chip([[7, 0x3E], [0, 254], [8, 13]])); check('two steps of volume are 6 dB', Math.abs(20 * Math.log10(a / b) - 6) < 0.2, (20 * Math.log10(a / b)).toFixed(2)); }
{ const b = chip([[7, 0x37], [6, 4], [8, 15]]); check('noise is noise: many crossings, none of them regular', crossings(b) > 5000 && level(b) > 0.02, crossings(b)); }
{ // shape 0: from full volume to nothing in 256 * period / clock seconds, and it stays there
  const p = 7000, b = chip([[7, 0x3E], [0, 100], [8, 16], [11, p & 255], [12, p >> 8], [13, 0]], 2), t = 256 * p / 1789772.5; let end = b.length; while (end && Math.abs(b[end - 1]) < 1e-3) end--;
  check(`the envelope of period ${p} is over after ${t.toFixed(2)} s`, Math.abs(end / RATE - t) < 0.12, (end / RATE).toFixed(3)); }

// ---- both together, as the page plays them
{ const p = new MGSound.Player(data, RATE), buf = new Float32Array(RATE * 4); p.message({ sound: 0x29 }); p.render(buf); check('Theme of Tara makes sound, and never clips', level(buf) > 0.02 && buf.every((x) => Math.abs(x) <= 1), level(buf).toFixed(3)); }
{ // in pieces of 128 samples (the audio thread) it is the same as in one go
  const a = new MGSound.Player(data, 44100), b = new MGSound.Player(data, 44100), one = new Float32Array(44160), two = new Float32Array(44160); a.message({ sound: 0x32 }); b.message({ sound: 0x32 });
  a.render(one); for (let i = 0; i < two.length; i += 128) b.render(two.subarray(i, i + 128)); check('the size of the pieces makes no difference', one.every((x, i) => x === two[i])); }
{ // the state of one driver moves to another: the page does that when the browser allows sound, in the middle of the music
  const a = new MGSound.Driver(data, () => {}), log = [[], []], b = new MGSound.Driver(data, (...w) => log[1].push(w.join())); a.setSound(0x2C); for (let i = 0; i < 500; i++) a.tick();
  b.message({ state: a.v.slice() }); a.write = (...w) => log[0].push(w.join()); for (let i = 0; i < 500; i++) { a.tick(); b.tick(); } check('a second driver goes on where the first one is', log[0].length > 100 && log[0].join() === log[1].join()); }
{ const d = new MGSound.Driver(data, () => {}); d.setSound(0x44); let n = 0; while (d.playing(0) && n < 5000) { d.tick(); n++; } check('"Just another dead soldier" comes to an end', n > 200 && n < 1200, n); }
{ const d = new MGSound.Driver(data, () => {}); d.setSound(0x2C); d.tick(); d.setSound(0x10); d.setSound(0x05); const kept = d.playing(3); d.setSound(0x16); check('an effect with a lower number does not cut off a higher one', kept === 0x10 && d.playing(3) === 0x16, kept); }
{ const d = new MGSound.Driver(data, () => {}); d.setSound(0x53); let n = 0; while (!d.areaMusic && n < 5000) { d.tick(); n++; } check('after the bang of Metal Gear the driver starts the music of the escape', d.areaMusic === 0x3B && d.playing(0) === 0x3B, n); }

for (const [n, ok, extra] of results) console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok || extra === '' ? '' : '  [' + extra + ']'));
const pass = results.filter((r) => r[1]).length; console.log(`sound.headless: ${pass}/${results.length} checks pass`); process.exit(pass === results.length ? 0 : 1);
