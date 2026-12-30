#!/usr/bin/env node
// Compares what comes before and after the game itself: the Konami logo, the title, the four demos, PLAY START, the intro, game
// over and the ending. Both games run from the same moment; every step they have to be in the same phase and the same state.
//   node Tools/z80/screens.mjs [title] [start] [over] [passwords] [ending] [--all]     --all: go on after the first difference
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { Msx } from './msx.mjs';
import { loadPort } from '../trace/port-trace.mjs';
import { original, scene, enterOriginal, enterPort, stateOriginal, statePort, differences, stepPort, newRoomPort, checksum, rng } from './compare.mjs';

const LIGHT = [2, 3, 4, 8, 10], ENDING = [0, 1, 2, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 11, 11];      // EndingStatus -> endingStatus
// The phase the original is in, by the names our game uses.
function phaseOriginal(m) {
  const sub = m.get('GameSubstatus');
  switch (m.get('GameStatus')) {
    case 0: return sub < 2 ? 'konami-reveal' : sub === 2 ? 'konami-hold' : ['swoop', 'swoop', 'wipe', 'text-wait'][m.get('MenuStatus')];
    case 1: return 'ready';
    case 2: return 'demo';
    case 3: return 'playstart';
    case 4: return 'start';
    case 5: return m.get('PlayerControlMod') === 8 ? 'intro ' + m.get('IntroSceneStatus') : 'play';
    case 6: return 'gameover';
    case 8: return 'ending';
  }
  return '?';
}
function phasePort(G) {
  const st = G('gameState');
  if (st === 'title') return G('titlePhase');
  if (G('demoActive')) return 'demo';
  if (st === 'gameover' || st === 'ending') return st;
  if (st === 'text' && G('textReturnState') !== 'play' && G('textReturnState') !== 'radio') return G('textReturnState') === 'intro' ? 'intro ' + G('introStatus') : G('textReturnState');
  return st === 'intro' ? 'intro ' + G('introStatus') : 'play';
}
// name: 'title' (the logo and all four demos) or 'start' (a key in the demo, a key on the title, the intro, the first steps).
// record: an array that gets [flags, TickCounter, checksum] for every step. replay: such a list; then our game plays alone.
// The sounds both asked for in this step, as a piece of text for the comparison.
const heard = (o) => { const t = o.sounds.join(); o.sounds = []; return t && ' ' + t; };
export async function screens(name, { all = false, log = console.log, record, replay, screen, look } = {}) {      // look: called after every step, for pictures.mjs
  const r = rng(77); let R = 1; const m = replay ? null : new Msx(); if (m) m.random = () => R;
  const sb = await loadPort({ random: () => (R + 0.5) / 128, screen }), G = sb.__G, S = sb.__S; if (screen) S('WALK_LEAD', 0); G('resetGameStat')();
  const end = replay ? replay.length : name === 'title' ? 9000 : 2600;
  const key = name === 'title' ? () => 0 : (i) => (i === 700 || i === 800 ? 16 : i > 1300 && i % 90 === 0 ? 32 : i > 1800 ? [0, 1, 8, 4, 2][(i >> 5) % 5] : 0);
  let last = '';
  for (let i = 0; i < end; i++) {
    R = r(128); const k = key(i), before = i ? key(i - 1) : 0; let flags, tick, sum;
    if (m) {
      const was = phaseOriginal(m), radio = was === 'demo' && !(m.get('DemoPlayId') & 1), first = was === 'demo' && !m.get('GameSubstatus');
      const light = first || radio || !(['play', 'demo', 'swoop'].includes(was) || was.startsWith('intro')) || (was !== 'swoop' && [...LIGHT, 9].includes(m.get('GameMode')));          // 9: he is dead
      m.press(['up', 'down', 'left', 'right', 'fire', 'punch'].filter((_, b) => k & (1 << b))); m.frame(); tick = m.get('TickCounter');
      flags = (light ? 1 : 0) | (phaseOriginal(m) === 'intro 0' ? 4 : 0) | (m.get('GameMode') === 1 ? 2 : 0) | (phaseOriginal(m) === 'demo' && m.get('GameSubstatus') && !(m.get('DemoPlayId') & 1) ? 8 : 0);
      if (flags & 2) m.frame();
    } else [flags, tick, sum] = replay[i];
    const hit = k & ~before, was = phasePort(G); sb.tickSound(); if (flags & 2) sb.tickSound();
    if (hit && G('demoActive')) G('endDemo')(true);
    else if (hit && G('gameState') === 'title') { if (G('titlePhase') === 'ready') G('titleStartGame')(); else if (G('titlePhase') !== 'playstart') G('titleSkip')(); }
    if (G('gameState') === 'text' && hit & 32) G('dismissText')();
    if (G('gameState') === 'play' && !G('demoActive')) G('applyDemoControl')(k);
    S('tickCounter', (flags & 1 ? tick - 1 : tick * 2 - 1) & 255);
    for (let n = flags & 1 ? 1 : 2; n > 0; n--) {
      G('update')(); S('roomLoadTicks', 0); S('lagTicks', 0);
      if (G('gameState') === 'title' && (was === 'demo' || G('titlePhase') === 'wipe')) break;      // the next phase starts with the next step
    }
    if (flags & 2) newRoomPort(sb);
    if (phasePort(G) === 'intro -1') { if (flags & 4) S('introStatus', 0); S('introCnt', 0x40); }      // the loading time of the first room is measured, not compared
    look?.(m, sb, i, m && phaseOriginal(m), phasePort(G));
    const view = (phase, state, radio) => {
      if (flags & 8) return { text: phase + ' ' + radio().join() };
      if (!/^(play|demo)$/.test(phase) && !phase.startsWith('intro') || phase === 'intro -1') return { text: phase === 'intro -1' || phase === 'start' ? 'playstart' : phase };      // the black screen before the intro
      const st = state(); if (!st) return { text: phase };
      if (phase.startsWith('intro')) st.mode = st.ctl = st.dir = 0; return { text: phase + ' ' + checksum(st), st };
    };
    const b = view(phasePort(G), () => (G('gameState') === 'title' ? null : statePort(sb)), () => [G('radioLedCnt'), G('gameState') === 'text' ? G('textBox').id : 0]);
    b.text += heard(sb); if (!m) { if (hash(b.text) !== sum) return { step: i, diff: 'differs from the recording' }; continue; }
    const a = view(phaseOriginal(m), () => (phaseOriginal(m) === 'demo' && !m.get('GameSubstatus') ? null : stateOriginal(m)), () => [m.get('RadioLedCnt'), m.get('GameMode') === 10 ? m.get('TextId') : 0]);
    a.text += heard(m); record?.push([flags, tick, hash(a.text)]);
    if (a.text === b.text) continue;
    const line = a.text + ' | ' + b.text + (a.st && b.st ? '   ' + differences(a.st, b.st).map((x) => x[0] + ': ' + x[1] + ' | ' + x[2]).join('; ') : '');
    if (line !== last) log(i + ' ' + line); last = line;
    if (!all) return { step: i, diff: line };
  }
  return { step: end, diff: last };
}
const hash = (t) => { let h = 0x811C; for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 0x0193) & 0xFFFF ^ (h >>> 9); return h & 0xFFFF; };

// The ending: the step at which each thing happens.
export async function ending({ all = false, log = console.log } = {}) {
  const m = original(); m.load(m.start); m.random = () => 0; m.set('SelectedItem', 0); m.sounds = []; m.call('SetGameStatus', { a: 8 }); m.press([]); m.frame();
  const sb = await loadPort({ random: () => 0 }), G = sb.__G; sb.__S('gameState', 'play'); sb.__S('tickCounter', m.get('TickCounter')); sb.sounds = []; G('escapeEnding')(); G('soundDriver').v.set(m.ram.subarray(0, 256));
  for (let i = 0; i < 9000; i++) {
    m.frame(); sb.tickSound(); G('update')();
    const over = m.get('GameStatus') !== 8, text = G('gameState') === 'text', st = m.get('EndingStatus');
    const a = over ? 'title' : [ENDING[st], m.get('GameMode') === 10 ? m.get('TextId') : 0, m.get('RadioFreq'), st > 4 ? m.get('RadioLedCnt') : 0, m.get('PlayerX')].join() + heard(m);
    const b = G('gameState') === 'title' ? 'title' : [G('endingStatus') === 4 && !G('endingRadio') ? 4 : G('endingStatus'), text ? G('textBox').id : 0, G('radioFreq'), st > 4 ? G('radioLedCnt') : 0, Math.floor(G('snake').x)].join() + heard(sb);
    if (a !== b) { log(i + ' ' + a + ' | ' + b); if (!all) return { step: i, diff: a + ' | ' + b }; }
    if (over) return { step: i, diff: '' };
  }
  return { step: 9000, diff: 'no end' };
}
// Snake crosses a checkpoint, plays on, dies and continues with F5: the same place, inventory and story again.
export const CHECKPOINTS = [[121, 0], [64, 11], [73, 69], [125, 93], [56, 123], [102, 75], [108, 104], [105, 78], [110, 107], [118, 116], [123, 56], [165, 8]];
const STORY = [['Poisoned', 'poisoned'], ['EquipRemoved', 'equipRemoved'], ['BossTank_KO', 'tankKO'], ['Bulldozer_KO', 'dozerKO'], ['DesertGuardsTextF', 'desertGuardTextShown'], ['MadnarMoved', 'madnarMoved'], ['JeniRocketF', 'jeniRocket'],
  ['SchneiderCaptured', 'schneiderCaptured'], ['JennifBrotherDead', 'jennifBrotherDead'], ['DestructionTimerOn', 'destructionOn'], ['EquipBagTaken', 'equipBagTaken'], ['CowardDuckSpeech', 'duckSpeechDone'], ['PrisonWall1Life', 'prisonWall1Life'], ['PrisonWall2Life', 'prisonWall2Life'], ['PreviousRoom', 'previousRoom'], ['RescuedCnt', 'rescuedCnt'], ['RadioFreq', 'radioFreq']];
export async function over([room, from], seed, { all = false, log = console.log } = {}) {
  const m = original(), s = scene(m, room, seed, {}); if (!s) return null;
  s.from = from; const r = rng(room * 31 + seed); let R = 1; m.random = () => R;
  for (const [f, g] of STORY.slice(0, 11)) if (f !== 'DestructionTimerOn' && f !== 'EquipRemoved' && r(2)) { (s.flags ||= {})[f] = 1; (s.port ||= []).push([g, true]); }
  enterOriginal(m, s); const sb = await enterPort(m.get('TickCounter'), s, () => (R + 0.5) / 128), G = sb.__G, S = sb.__S; let before = 0;
  const step = (k) => {
    R = r(128); m.press(['up', 'down', 'left', 'right', 'fire', 'punch', 'f1', 'f2', 'f3', 'f4'].filter((_, b) => k & (1 << b)));
    const light = LIGHT.includes(m.get('GameMode')); try { m.frame(); } catch (e) { if (m.get('Room') === 255) return false; throw e; }      // he walked off the map
    stepPort(sb, k, before, light, m.get('TickCounter')); before = k;
    if (m.get('GameMode') === 1) { try { m.frame(); } catch (e) { if (m.get('Room') === 255) return false; throw e; } newRoomPort(sb); }
    return m.get('Room') !== 255;
  };
  const check = (at) => {
    const d = differences(stateOriginal(m), statePort(sb)).map((x) => x[0] + ': ' + x[1] + ' | ' + x[2]);
    if (at) for (const [f, g] of STORY) if (+m.get(f) !== +G(g)) d.push(f + ': ' + m.get(f) + ' | ' + G(g));
    if (d.length) log(`checkpoint ${from}-${room} seed ${seed} ${at || 'after'}: ${d.join('; ')}`);
    return d.join('; ');
  };
  for (let i = 0, k = 0; i < 80; i++) { if (i % 12 === 0) k = r(5) ? 1 << r(4) : 0; if (!step(k)) return null; if (check('')) return { step: i, diff: 'before' }; if (m.get('GameMode')) break; }
  // everything that happened since must be gone again
  for (const [f, g] of STORY.slice(0, 14)) { const n = f.startsWith('PrisonWall') ? 7 : 1; m.set(f, n); S(g, n === 7 ? 7 : true); }
  m.set('RescuedCnt', 2); S('rescuedCnt', 2); m.set('RadioFreq', 0x48); S('radioFreq', 0x48); m.set('Class', 1); G('snake').class = 1;
  G('soundDriver').v.set(m.ram.subarray(0, 256)); m.sounds = []; sb.sounds = []; let long = 0, ours = 0;
  m.set('Life', 0); m.call('SetDead'); G('snake').life = 0; G('enterDead')(); sb.__S('deadTimer', 0x80);
  for (let i = 0; i < 400 && m.get('GameStatus') !== 6; i++, long++) { m.press([]); m.frame(); } for (let i = 0; i < 400 && G('gameState') !== 'gameover'; i++, ours++) { sb.tickSound(); G('update')(); }
  for (let i = 0; i < 3000 && m.get('GameStatus') === 6; i++, long++) { m.press(i === 20 ? ['f5'] : []); m.frame(); }
  const a = m.sounds.join(), b0 = sb.sounds.join();
  S('continueArmed', true); for (let i = 0; i < 3000 && G('gameState') === 'gameover'; i++, ours++) { sb.tickSound(); G('update')(); }
  if (a !== b0 || Math.abs(long - ours) > 1) return { step: 0, diff: `game over: ${a}, ${long} iterations | ${b0}, ${ours}` };
  for (let i = 0; i < 3000 && m.get('GameStatus') !== 5; i++) { m.press([]); m.frame(); }
  for (let i = 0; i < 3000 && G('gameState') !== 'play'; i++) G('update')();
  G('soundDriver').v.set(m.ram.subarray(0, 256));
  G('flushRoomEntryInit')(); S('roomLoadTicks', 0); before = 0;
  const d = check('continue'); if (d && !all) return { step: 0, diff: d };
  for (let i = 0, k = 0; i < 200; i++) { if (i % 12 === 0) k = r(5) ? 1 << r(4) : 0; if (!step(k)) break; const e = check(''); if (e) return { step: i, diff: e }; if (m.get('GameStatus') !== 5) break; }
  return { step: 200, diff: d };
}
// The five passwords, typed in the pause screen.
const PASSWORDS = { 'DS 4': 'PassDS_4', 'ANTA WA ERAI': 'PassANTA_WA', INTRUDER: 'PassINTRUDER', ISOLATION: 'PassISOLATION', 'HIRAKE GOMA': 'PassHIRAKE' };
export async function password(code, seed, { log = console.log } = {}) {
  const m = original(), s = scene(m, 1, seed, { hunt: true }), w = { addr: m.labels[PASSWORDS[code]].addr, bank: m.labels[PASSWORDS[code]].bank }; s.bot = null; m.random = () => 0;
  enterOriginal(m, s); const sb = await enterPort(m.get('TickCounter'), s, () => 0.004), G = sb.__G;
  const keys = []; for (let a = (w.bank << 13) | (w.addr & 0x1FFF); m.rom[a] !== 0xFF; a++) keys.unshift(m.rom[a]);
  if (keys.length !== code.length) throw new Error(code + ': ' + keys.length + ' keys');
  const tap = (f) => { m.press([]); f(); m.frame(); m.press([]); m.frame(); };
  tap(() => m.press(['f1'])); if (m.get('GameStatus') !== 7) throw new Error('not paused');
  for (const k of keys) tap(() => { m.keys[k >> 3] &= ~(1 << (7 - (k & 7))); });
  tap(() => m.press(['f1'])); if (m.get('GameStatus') !== 5) throw new Error('still paused');
  for (const c of code) G('passwordKey')(c); G('chkPasswords')();
  const d = differences(stateOriginal(m), statePort(sb)).filter((x) => ['cls', 'life', 'panel', 'weapon', 'item'].includes(x[0])).map((x) => x[0] + ': ' + x[1] + ' | ' + x[2]);
  const bcd = (o) => { const a = m.get('MaxAmmoGun', o), b = m.get('MaxAmmoGun', o + 1); return (b & 15) * 100 + (a >> 4) * 10 + (a & 15); };
  G('clampInventory')(); const max = [1, 2, 3, 4, 5, 6, 7].map((i) => (G('maxAmmoCheat') ? 999 : G('MAX_AMMO_LV')[G('snake').class][i]));
  if (max.join() !== [0, 2, 4, 6, 8, 10, 12].map(bcd).join()) d.push('max: ' + [0, 2, 4, 6, 8, 10, 12].map(bcd) + ' | ' + max);
  for (let i = 1; i < 26; i++) if (i !== 6 && !!m.get('ItemsTaken', i - 1) !== G('itemsTaken').has(i + 8)) d.push('taken ' + i + ': ' + m.get('ItemsTaken', i - 1) + ' | ' + G('itemsTaken').has(i + 8));
  if (d.length) log(code + ' seed ' + seed + ': ' + d.join('; ')); return { step: keys.length, diff: d.join('; ') };
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2), all = args.includes('--all'), names = args.filter((a) => a[0] !== '-');
  const show = (n, q) => { console.log(n + ': ' + (q.diff ? 'differs' : 'the same') + ', ' + q.step + ' steps'); if (q.diff) process.exitCode = 1; };
  for (const n of names.length ? names : ['title', 'start', 'over', 'passwords', 'ending']) {
    if (n === 'passwords') { for (const c in PASSWORDS) for (const seed of [1, 2, 3]) show(c + ' seed ' + seed, await password(c, seed)); continue; }
    if (n === 'ending') show(n, await ending({ all }));
    else if (n === 'over') for (const c of CHECKPOINTS) for (const seed of [1, 2]) { const q = await over(c, seed, { all }); if (q) show('checkpoint ' + c[1] + '-' + c[0] + ' seed ' + seed, q); }
    else show(n, await screens(n, { all }));
  }
}
