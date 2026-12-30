// Draws the original and our game and compares the pictures, pixel by pixel. See docs/tools/z80-compare.md.
//   node Tools/z80/pictures.mjs                      every room, 30 steps
//   node Tools/z80/pictures.mjs --rooms 1,5-9 --seeds 2-4 --steps 60 --out folder      saves what differs: original, ours, the difference
//   node Tools/z80/pictures.mjs --missions | --story | --exits | --hunt                 the scenes of run.mjs; --every 5 looks at every fifth step
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { original, scene, MISSIONS, enterOriginal, enterPort, stateOriginal, statePort, differences, stepPort, newRoomPort, rng } from './compare.mjs';
import { screens } from './screens.mjs';
import { Canvas, readPng, pngSize } from './canvas.mjs';

const sizes = new Map(), W = 256, H = 212;
export function screen() {
  const canvas = new Canvas(W, H, 2); Object.defineProperty(canvas, 'width', { get: () => W, set() {} }); Object.defineProperty(canvas, 'height', { get: () => H, set() {} });
  const image = (f) => { if (!sizes.has(f)) sizes.set(f, fs.existsSync(f) ? pngSize(f) : null); const q = sizes.get(f); return q && { width: q[0], height: q[1], pixels: () => readPng(f) }; };
  return { canvas, make: () => new Canvas(), image };
}
const LEVEL = Array.from({ length: 256 }, (_, v) => Math.round(v * 7 / 255));
export function picturePort(sb, scr, sprites = true) {        // the same colours of three times 3 bits
  const G = sb.__G, S = sb.__S, real = G('drawFigures'); scr.canvas.data.fill(0); if (!sprites) S('drawFigures', () => {}); G('draw')(); S('drawFigures', real);
  const d = scr.canvas.data, out = new Int16Array(W * H); for (let i = 0; i < out.length; i++) out[i] = LEVEL[d[i * 4]] << 6 | LEVEL[d[i * 4 + 1]] << 3 | LEVEL[d[i * 4 + 2]]; return out;
}
// Every iteration starts by copying the figures to the screen (GameModeLogic's callers) and moves them after that. We do that copy
// first, so both pictures show the same moment. While a text is open (TextBoxPatch) it does not copy them: they stand still. UpdateSprites: in their real order; the game shuffles them to spread the flicker.
export const COPY = ['SetSnakeSprPatt', 'SetSnakeSprAtt', 'SetSnakeSprCol', 'SetGrenaTargetSpr', 'SetPlayerShotSpr', 'UpdateEnemySprStr', 'UpdateEnemySprRAM', 'UpdateSprites', 'SwapSprBuffer'];
export function pictureOriginal(m, sprites = true) { const keep = m.save(); if (sprites) for (const l of m.get('GameMode') === 10 && ![1, 2].includes(m.get('MetalGear_KO')) ? COPY.slice(7) : COPY) m.call(l); const p = m.picture(sprites); m.load(keep); return p; }
// The parts that differ, as boxes of whole tiles that touch each other.
export function boxes(a, b) {
  const t = new Uint8Array(32 * 27); let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { t[((i >> 8) >> 3) * 32 + ((i & 255) >> 3)] = 1; n++; }
  const out = [];
  for (let s = 0; s < t.length; s++) if (t[s] === 1) {
    const todo = [s]; t[s] = 2; let x0 = 99, x1 = 0, y0 = 99, y1 = 0;
    while (todo.length) { const q = todo.pop(), x = q & 31, y = q >> 5; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const X = x + i, Y = y + j; if (X >= 0 && X < 32 && Y >= 0 && Y < 27 && t[Y * 32 + X] === 1) { t[Y * 32 + X] = 2; todo.push(Y * 32 + X); } } }
    let c = 0, px0 = 999, py0 = 999, px1 = 0, py1 = 0; for (let y = y0 * 8; y < Math.min(H, y1 * 8 + 8); y++) for (let x = x0 * 8; x < x1 * 8 + 8; x++) if (a[y * W + x] !== b[y * W + x]) { c++; px0 = Math.min(px0, x); px1 = Math.max(px1, x); py0 = Math.min(py0, y); py1 = Math.max(py1, y); }
    out.push({ x: px0, y: py0, w: px1 - px0 + 1, h: py1 - py0 + 1, n: c });
  }
  return { n, out };
}
const crc = (b) => zlib.crc32(b);
export const pictureSum = (p) => crc(Buffer.from(p.buffer, p.byteOffset, p.byteLength)) & 0xFFFF;
// The phases of screens.mjs in which figures are on the screen; elsewhere our copy would bring back leftovers.
export const figuresIn = (phase, sb) => /^(demo|play|intro [0-4]|intro ([89]|1\d))$/.test(phase) && !['radio', 'text'].includes(sb.__G('gameState'));
export function savePng(f, pics) {               // pictures next to each other; 2x
  const w = (W + 4) * pics.length * 2, h = H * 2, raw = Buffer.alloc(h * (w * 3 + 1));
  pics.forEach((p, n) => { for (let y = 0; y < h; y++) for (let x = 0; x < W * 2; x++) { const v = p[(y >> 1) * W + (x >> 1)], at = y * (w * 3 + 1) + 1 + (n * (W + 4) * 2 + x) * 3; for (let k = 0; k < 3; k++) raw[at + k] = v < 0 ? 90 : ((v >> (6 - 3 * k)) & 7) * 255 / 7; } });
  const part = (t, d) => { const q = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(crc(q)); return Buffer.concat([l, q, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  fs.writeFileSync(f, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', head), part('IDAT', zlib.deflateSync(raw)), part('IEND', Buffer.alloc(0))]));
}
export const difference = (a, b) => a.map((v, i) => (v === b[i] ? (v >> 1) & 0o333 : 0o700));

const LIGHT = [2, 3, 4, 8, 9, 10];         // 9: he is dead, one step per frame
const EXPLOSION = 0xF800 + 0x38 * 8; let explosion = null;       // SprExplosionS as room 42 loads it (SprSetJetGuard)
export async function* play(m, s, steps) {       // yields both games after every step in which their state is the same
  const r = rng(s.room * 31 + (s.seed || 0)), scr = screen(); let R = 1, before = 0; m.random = () => R;
  if (!explosion) { enterOriginal(m, scene(m, 42, 0, {})); explosion = m.vdp.vram.slice(EXPLOSION, EXPLOSION + 192); }
  enterOriginal(m, s); const sb = await enterPort(m.get('TickCounter'), s, () => (R + 0.5) / 128, scr);
  // On the screen Snake's pose is one iteration ahead of his place (his patterns are not double buffered); our game does that
  // with WALK_LEAD. Here pose and place belong to the same iteration in both.
  sb.__S('WALK_LEAD', 0); const n = sb.__G('snake'); n.animTimer = 0;
  // He comes from another room, so he already has a figure (a speech may begin before the first one is chosen).
  { const keep = m.save(), anim = n.anim; if (![0, 7].includes(m.get('PlayerAnimation'))) m.set('PlayerAnimation', 0); m.set('StopPlayerFlag', 1); m.call('AnimatePlayer'); const id = m.get('SnakeSprId'); m.load(keep); m.set('SnakeSprId', id); if (anim !== 7) { n.anim = 0; n.cameWith = sb.__G('playerSpriteKey')(); n.anim = anim; } }
  // What earlier rooms would have left behind: the place of the lift, and the pictures of an explosion.
  if (s.room >= 240) { m.set('ElevatorX', sb.__G('elevatorX')); m.set('ElevatorY', sb.__G('elevatorY')); m.call('SetElevatorSpr'); } else if (!m.vdp.vram.slice(EXPLOSION, EXPLOSION + 192).some((b) => b)) m.vdp.vram.set(explosion, EXPLOSION);
  yield { m, sb, scr, step: -1 };
  for (let i = 0; i < steps; i++) {
    R = r(128); const k = s.bot ? s.bot() : s.keys ? s.keys[i] || 0 : 0;
    if (s.immortal && m.get('GameMode') === 0) { m.set('Life', m.get('MaxLife')); sb.__G('snake').life = sb.__G('snake').maxLife; }
    m.press(['up', 'down', 'left', 'right', 'fire', 'punch', 'f1', 'f2', 'f3', 'f4'].filter((_, b) => k & (1 << b)));
    const light = LIGHT.includes(m.get('GameMode')); try { m.frame(); } catch (e) { if (m.get('Room') === 255) return; throw e; }
    stepPort(sb, k, before, light, m.get('TickCounter')); before = k;
    if (m.get('GameMode') === 1) { try { m.frame(); } catch (e) { if (m.get('Room') === 255) return; throw e; } newRoomPort(sb); sb.__S('destructShown', sb.__G('destructTimer')); sb.__S('tickCounter', (m.get('TickCounter') * 2 + 1) & 255); }
    if (m.get('GameStatus') !== 5 || m.get('Room') === 255) return;
    const d = differences(stateOriginal(m), statePort(sb)); if (d.length) { yield { step: i, broken: d.map((x) => x.join(' ')).join('; ') }; return; }
    yield { m, sb, scr, step: i };
  }
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2), has = (n) => args.includes('--' + n), arg = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args[i + 1]; };
  const list = (t) => t.split(',').flatMap((p) => { const [a, b = a] = p.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); });
  if (has('start') || has('title')) {            // the logo, the title and the demos, or a new game with its opening
    const every = +arg('every', 1), out = arg('out'), scr = screen(), sum = {}; let last = ''; if (out) fs.mkdirSync(out, { recursive: true });
    const name = has('start') ? 'start' : 'title';
    const q = await screens(name, { screen: scr, look(m, sb, i, phase, ours) {
      if (phase !== ours || i % every) { sb.__G('drawFigures')(); return; }
      const a = pictureOriginal(m, figuresIn(phase, sb)), b = picturePort(sb, scr), d = boxes(a, b), n = sum[phase] ||= [0, 0]; n[1]++; if (!d.n) { n[0]++; return; }
      const line = `${phase} ${d.out.map((o) => `${o.x},${o.y} ${o.w}x${o.h} (${o.n})`).join('; ')}`; if (line === last) return; last = line;
      console.log(`${name} step ${i} ${line}`.slice(0, 260)); if (out) savePng(path.join(out, `${name}-${i}.png`), [a, b, difference(a, b)]);
    } });
    if (q.diff) console.log('the games differ: ' + q.diff);
    for (const [p, [a, b]] of Object.entries(sum)) console.log(`  ${p}: ${a} of ${b}`);
    const t = Object.values(sum).reduce((x, y) => [x[0] + y[0], x[1] + y[1]], [0, 0]); console.log(`${t[0]} of ${t[1]} pictures the same`); process.exit(t[0] < t[1] || q.diff ? 1 : 0);
  }
  const known = new Set(JSON.parse(fs.readFileSync(new URL('../../web/assets/manifest.json', import.meta.url), 'utf8')).rooms), mission = has('missions');
  const rooms = arg('rooms') ? list(arg('rooms')) : mission ? MISSIONS.map((_, i) => i) : [...known];
  const steps = +arg('steps', mission ? 9999 : 30), every = +arg('every', mission ? 5 : 1), seeds = list(arg('seeds', arg('seed', '1'))), out = arg('out'), layers = arg('layer') ? [arg('layer')] : ['all'];
  const jobs = +arg('jobs', Math.max(1, Math.floor(os.cpus().length / 2)));
  if (out) fs.mkdirSync(out, { recursive: true });
  if (jobs > 1 && rooms.length * seeds.length > 1) {                    // the rooms over a few processes
    const size = mission || rooms.length < 40 ? 1 : 6, todo = [], sum = [0, 0];
    for (const seed of seeds) for (let i = 0; i < rooms.length; i += size) todo.push([rooms.slice(i, i + size), seed]);
    await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, async () => {
      while (todo.length) {
        const [some, seed] = todo.shift(), kid = fork(fileURLToPath(import.meta.url), [...args.filter((a, i) => !['--rooms', '--seed', '--seeds', '--jobs'].includes(a) && !['--rooms', '--seed', '--seeds', '--jobs'].includes(args[i - 1])), '--rooms', some.join(), '--seed', String(seed), '--jobs', '1'], { silent: true });
        let text = ''; kid.stdout.on('data', (d) => { text += d; }); kid.stderr.on('data', (d) => { text += d; });
        const code = await new Promise((r) => { kid.on('close', (c, sig) => r(sig || c)); });
        const m = /(\d+) of (\d+) pictures the same\s*$/.exec(text); if (m) { sum[0] += +m[1]; sum[1] += +m[2]; text = text.slice(0, m.index); } else text += `rooms ${some.join()}: broken off (${code})\n`;
        if (text) process.stdout.write(text);
      }
    }));
    console.log(`${sum[0]} of ${sum[1]} pictures the same`); process.exit(sum[0] < sum[1] ? 1 : 0);
  }
  const m = original(); let same = 0, total = 0;
  for (const seed of seeds) for (const room of rooms) {
    const s = scene(m, room, seed, { mission, story: has('story'), exits: has('exits'), hunt: has('hunt'), menus: has('menus') }); if (!s || !known.has(s.room)) continue; let last = '';
    for await (const q of play(m, s, Math.min(steps, s.keys ? s.keys.length : steps))) {
      if (q.broken) { console.log(`room ${room} seed ${seed} step ${q.step}: the games differ: ${q.broken}`); break; }
      if (q.step < 0) { q.sb.__G('drawFigures')(); continue; }
      if (q.step % every) { q.sb.__G('drawFigures')(); continue; }       // the figures stand still during a text: what they looked like before it counts
      for (const layer of layers) {
        const menu = [2, 3, 4].includes(m.get('GameMode')) || (m.get('GameMode') === 10 && m.get('PrevGameMode') === 4);      // no figures on these screens
        const a = pictureOriginal(m, layer === 'all' && !menu), b = picturePort(q.sb, q.scr, layer === 'all'), d = boxes(a, b); total++;
        if (!d.n) { same++; continue; }
        const line = `${layer} ${d.out.map((o) => `${o.x},${o.y} ${o.w}x${o.h} (${o.n})`).join('; ')}`; if (line === last) continue; last = line;
        console.log(`room ${room} seed ${seed} step ${q.step} ${line}`.slice(0, 260)); if (out) savePng(path.join(out, `${room}-${seed}-${q.step}.png`), [a, b, difference(a, b)]);
      }
    }
  }
  console.log(`${same} of ${total} pictures the same`); process.exitCode = same < total ? 1 : 0;
}
