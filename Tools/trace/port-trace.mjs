// Replays an emulator trace's inputs into the REAL web/game.js and records the port's state in the
// same JSON-lines format, frame for frame. See docs/tools/differential-trace.md.
//
//   node Tools/trace/port-trace.mjs <rom-trace.jsonl> [--out port-trace.jsonl] [--sync auto|N|rooms]
//                                   [--frames N] [--input-lag 0|1]
//
// Sync: the port cannot reproduce everything that happened before the trace (guards already
// moved, timers mid-count), so it starts from ONE emulator frame and copies the player state in.
// `--sync auto` (default) picks the first ROOM ENTRY in normal play (Room changed, GameMode 0,
// walk mode): the room's actors are freshly built on both sides there.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRACE_VARS, NUM_DIR } from './vars.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..', '..', 'web');

export function readTrace(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

// First room entry in normal play: Room differs from the previous frame, GameMode 0 (playing),
// PlayerControlMod 0 (walk). Falls back to the first normal-play frame.
export function autoSyncFrame(rom) {
  for (let i = 1; i < rom.length; i++)
    if (rom[i].Room !== rom[i - 1].Room && rom[i].GameMode === 0 && rom[i].PlayerControlMod === 0) return i;
  const i = rom.findIndex((r) => r.GameMode === 0 && r.PlayerControlMod === 0);
  if (i < 0) throw new Error('no frame in normal play (GameMode 0, walk mode) to sync on');
  return i;
}

// Load the real game.js in a vm sandbox whose fetch() reads web/ from disk, so the REAL
// loadAssets() runs: real collision, doors, actors, texts — nothing hand-wired.
const fileCache = new Map();
export async function loadPort({ random, screen } = {}) {        // screen: { canvas, make(w, h), image(file) -> { width, height, pixels() } }: then our game draws for real
  // A do-nothing 2D context: the trace never draws, but some setup paths touch pixel data.
  const ctx2d = new Proxy({ getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(0), width: w, height: h }),
                            measureText: () => ({ width: 0 }) },
    { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => (t[k] = v, true) });
  const el = () => ({ getContext: () => ctx2d, addEventListener() {}, classList: { add() {}, remove() {} },
                      style: {}, blur() {}, width: 0, height: 0, textContent: '' });
  const sandbox = {
    console: { log() {}, warn() {}, error: console.error },
    Math: random ? Object.create(Math, { random: { value: random, writable: true } }) : Math, Date, JSON, Set, Map, Array, Object, URLSearchParams, Promise, isNaN, parseInt, parseFloat,
    Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Float32Array, setTimeout, clearTimeout,
    requestAnimationFrame: () => 0,
    document: { getElementById: (id) => (screen && id === 'screen' ? screen.canvas : el()), createElement: (t) => (screen && t === 'canvas' ? screen.make() : el()), addEventListener() {}, hidden: false, body: el() },
    window: { addEventListener() {}, AudioContext: undefined, webkitAudioContext: undefined },
    location: { search: '', hash: '', href: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    performance: { now: () => 0 },
    fetch: (src) => Promise.resolve().then(() => {
      const f = path.join(webDir, String(src).split('?')[0]);
      if (!fileCache.has(f)) fileCache.set(f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
      const text = fileCache.get(f);
      if (text == null) return { ok: false, status: 404, json: async () => null };
      return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
    }),
    Image: class { constructor() { this.width = 0; this.height = 0; }
                   set src(s) { this._src = s;
                     const q = screen && screen.image(path.join(webDir, String(s).split('?')[0])); if (q) { this.width = q.width; this.height = q.height; this.pixels = q.pixels; }
                     Promise.resolve().then(() => (screen && !q ? this.onerror : this.onload)?.()); } get src() { return this._src; } },
  };
  sandbox.globalThis = sandbox; sandbox.atob = atob;
  const src = fs.readFileSync(path.join(webDir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '\n');
  // Accessors in game.js's own lexical scope (its `let`s are not sandbox properties).
  const glue = '\n;globalThis.__G = (n) => eval(n);' +
               '\nglobalThis.__S = (n, v) => { globalThis.__v = v; eval(n + " = globalThis.__v"); };\n';
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(webDir, 'sound.js'), 'utf8'), sandbox, { filename: 'sound.js' });
  vm.runInContext(src + glue, sandbox, { filename: 'game.js' });
  await vm.runInContext('loadAssets()', sandbox);
  // What our game asks of the sound driver, in the words of msx.mjs. The driver runs when the caller says so: sb.tickSound().
  const G = sandbox.__G, send = G('sendSound'), hex = (n) => n.toString(16); sandbox.sounds = []; sandbox.tickSound = G('soundTick'); sandbox.__S('soundTick', () => {});
  sandbox.__S('sendSound', (m) => { if (m.sound !== undefined) sandbox.sounds.push('s' + hex(m.sound)); if (m.fadeTo !== undefined) sandbox.sounds.push('f' + hex(m.fadeTo)); if (m.restore) sandbox.sounds.push('r'); send(m); });
  return sandbox;
}

// A live view of the port state for the vars.mjs getters (g.snake, g.currentRoom, ...).
function view(sb) {
  const names = ['snake', 'currentRoom', 'gameState', 'menuMode', 'alertMode', 'selectedWeapon', 'selectedItem'];
  const o = {};
  for (const n of names) Object.defineProperty(o, n, { get: () => sb.__G(n) });
  return o;
}

export async function portTrace(rom, { sync = 'auto', frames = Infinity, inputLag = 0 } = {}) {
  const s0 = sync === 'auto' ? autoSyncFrame(rom) : Number(sync);
  const r0 = rom[s0];
  const sb = await loadPort();
  const G = sb.__G, S = sb.__S;
  // Copy the player state in at the sync frame (Room, position, facing, life, rank, selections).
  S('gameState', 'play');
  S('currentRoom', s0 > 0 ? rom[s0 - 1].Room : r0.Room);     // so setRoom records PreviousRoom
  G('setRoom')(r0.Room);
  const snake = G('snake');
  snake.class = r0.Class; snake.maxLife = G('RANK_MAX_LIFE')[r0.Class]; snake.life = r0.Life;
  snake.x = r0.PlayerX; snake.y = r0.PlayerY; snake.dir = NUM_DIR[r0.PlayerDirection] || 'down';
  snake.controlMod = r0.PlayerControlMod; snake.invulnTimer = r0.DamageDelayTimer;
  // Selections need an owned entry; the amounts are not traced, so give them room to work.
  if (r0.SelectedWeapon) { G('weapons').set(r0.SelectedWeapon, 99); S('selectedWeapon', r0.SelectedWeapon); }
  if (r0.SelectedItem) { G('items').set(r0.SelectedItem, 1); S('selectedItem', r0.SelectedItem); }
  S('alertMode', !!r0.AlertMode);

  const v = view(sb);
  const sample = (f) => {
    const out = { f };
    for (const t of TRACE_VARS) if (t.port) out[t.name] = t.port(v);
    return out;
  };
  const trace = [sample(r0.f)];
  const end = Math.min(rom.length - 1, s0 + frames);
  for (let i = s0 + 1; i <= end; i++) {
    const inp = rom[Math.max(s0, i - inputLag)].ControlsHold || 0;
    G('applyDemoControl')(inp);
    G('update')();
    trace.push(sample(rom[i].f));
  }
  return { syncFrame: s0, trace };
}

// Every room entry in normal play (Room changed, GameMode 0, walk mode): the sync points.
export function roomEntryFrames(rom) {
  const out = [];
  for (let i = 1; i < rom.length; i++)
    if (rom[i].Room !== rom[i - 1].Room && rom[i].GameMode === 0 && rom[i].PlayerControlMod === 0) out.push(i);
  return out;
}

// Re-sync at EVERY room entry: each room is replayed from a fresh port, from its entry frame to the
// frame before the next entry. A long run (a whole TAS) then reports one result per room instead of
// stopping at the first divergence, and guard/RNG drift cannot leak from one room into the next.
// Frames carry `seg` (the segment index) and `room` so trace-diff can report per room.
export async function portTraceRooms(rom, { inputLag = 0, onSegment } = {}) {
  const entries = roomEntryFrames(rom);
  if (!entries.length) throw new Error('no room entry in normal play to sync on');
  const trace = [], segments = [];
  for (let k = 0; k < entries.length; k++) {
    const e = entries[k], next = k + 1 < entries.length ? entries[k + 1] : rom.length;
    // After a room change the ROM freezes Snake while the room loads (~27 frames or more). The port has this too
    // (changeRoom), but this replay enters each room with setRoom, which does not. Sync on the last frame of that freeze (the frame
    // before Snake first moves) so it does not mask what comes after it. The freeze itself is
    // reported per room as `freeze` in the segment list.
    let s = e;
    while (s + 1 < next && rom[s + 1].PlayerX === rom[e].PlayerX && rom[s + 1].PlayerY === rom[e].PlayerY) s++;
    if (s + 1 >= next) s = e;                               // Snake never moved in this room
    const seg = await portTrace(rom, { sync: s, frames: next - s - 1, inputLag });
    for (const r of seg.trace) trace.push({ seg: k, room: rom[s].Room, freeze: s - e, ...r });
    segments.push({ seg: k, room: rom[s].Room, from: rom[s].f, to: rom[next - 1].f, freeze: s - e });
    if (onSegment) onSegment(k, entries.length);
  }
  return { segments, trace };
}

// CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const inFile = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1]?.startsWith('--') !== true);
  if (!inFile) { console.error('usage: port-trace.mjs <rom-trace.jsonl> [--out f] [--sync auto|N|rooms] [--frames N] [--input-lag 0|1]'); process.exit(2); }
  const out = opt('--out', path.join(path.dirname(inFile), 'port-trace.jsonl'));
  if (opt('--sync', 'auto') === 'rooms') {
    const { segments, trace } = await portTraceRooms(readTrace(inFile), { inputLag: Number(opt('--input-lag', 0)),
      onSegment: (k, n) => process.stderr.write(`\rroom segment ${k + 1}/${n}`) });
    fs.writeFileSync(out, trace.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\nre-synced at ${segments.length} room entries; wrote ${trace.length} frames to ${out}`);
    process.exit(0);
  }
  const { syncFrame, trace } = await portTrace(readTrace(inFile), {
    sync: opt('--sync', 'auto'), frames: Number(opt('--frames', Infinity)), inputLag: Number(opt('--input-lag', 0)) });
  fs.writeFileSync(out, trace.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`synced at emulator frame ${syncFrame}; wrote ${trace.length} frames to ${out}`);
}
