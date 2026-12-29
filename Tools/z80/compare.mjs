// Runs the original game (msx.mjs) and web/game.js side by side: same room, same place, same keys, same random numbers,
// and compares their state after every iteration. See docs/tools/z80-compare.md.
import { Msx } from './msx.mjs';
import { loadPort } from '../trace/port-trace.mjs';
import { DIR_NUM, portGameMode } from '../trace/vars.mjs';

const ACT = 0x80, DIRS = ['up', 'down', 'left', 'right'];
export const rng = (seed) => { let s = seed >>> 0 || 1; return (n) => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s % n; }; };

let shared = null;
// The original just after its intro: Snake stands behind the fence of room 121.
export function original() {
  if (shared) return shared;
  const m = new Msx(); m.random = 0;
  const go = (until, keys = () => []) => { for (let i = 0; i < 9000; i++) { if (until()) return; m.press(keys(i)); m.frame(); } throw new Error('the original did not get there'); };
  go(() => m.get('GameStatus') === 1); go(() => m.get('GameStatus') === 5, (i) => (i & 1 ? ['fire'] : []));
  go(() => m.get('PlayerControlMod') === 0 && m.get('GameMode') === 0, (i) => (i & 1 ? ['punch'] : []));
  m.press([]); m.frame(); m.start = m.save(); return (shared = m);
}

// Free 3x3-tile spots of the room that is drawn now, by the original's own collision data.
export function freeSpots(m) {
  const solid = (tx, ty) => m.get('CollisionTiles', m.get('RoomTileBuffer', ty * 32 + tx)) & 1, out = [];
  for (let ty = 5; ty < 22; ty++) for (let tx = 3; tx < 29; tx++) {
    let ok = true; for (let j = -2; j <= 1 && ok; j++) for (let i = -2; i <= 1 && ok; i++) if (solid(tx + i, ty + j)) ok = false;
    if (ok) out.push([tx * 8, ty * 8]);
  }
  return out;
}

const bcd = (n) => ((n / 10 | 0) % 10) << 4 | n % 10;
// Put the original in a room: the calls of NextRoomLogic, with our own place for Snake.
export function enterOriginal(m, s) {
  m.load(m.start); m.set('PreviousRoom', s.from ?? 0); m.set('Room', s.room);
  m.set('Class', s.cls ?? 3); m.set('MaxLife', [0x18, 0x20, 0x28, 0x30][s.cls ?? 3]); m.set('Life', s.life ?? 0x30);
  for (let i = 0; i < 0x20; i++) m.set('Weapons', 0, i);
  (s.weapons || []).forEach(([id, n], i) => { m.set('Weapons', id, i * 4); m.set('Weapons', bcd(n % 100), i * 4 + 1); m.set('Weapons', n / 100 | 0, i * 4 + 2); m.set('WeaponsTaken', 1, id - 1); });
  m.set('SelectedWeapon', s.weapon || 0); m.set('WeaponInUse', s.weapon || 0);
  for (let i = 0; i < 0x70; i++) m.set('Equipment', 0, i);
  (s.items || []).forEach(([id, n], i) => { m.set('Equipment', id, i * 4); m.set('Equipment', bcd(n), i * 4 + 1); m.set('ItemsTaken', 1, id - 1); });
  m.set('SelectedItem', s.item || 0); m.set('NextRoomDirect', s.dir ?? 0); m.set('RadioCallFlag', 2);
  if (s.flags) for (const [k, v] of Object.entries(s.flags)) m.set(k, v);
  for (const l of ['SetRadioArea', 'UpdateRadio', 'SetAreaMusic2', 'AddDoorsData']) m.call(l);
  m.set('PlayerX', s.x); m.set('PlayerY', s.y); m.set('PlayerXdec', 0); m.set('PlayerYdec', 0); m.set('PlayerDirection', s.face || 2);
  m.set('PlayerControlMod', 0); m.set('PlayerAnimation', 0); m.set('GameMode', 0);
  if (s.freq != null) { m.set('RadioFreq', s.freq); m.set('Poisoned', s.poisoned); m.set('TransmiTaken', s.items.some(([i]) => i === 0x17) ? 1 : 0); }
  m.call('SetMaxAmmoVals');
  m.call('InitRoom2');
}

export async function enterPort(tick, s, random) {
  const sb = await loadPort({ random }), G = sb.__G, S = sb.__S, snake = G('snake');
  S('gameState', 'play'); S('currentRoom', s.from ?? 0);
  snake.class = s.cls ?? 3; snake.maxLife = G('RANK_MAX_LIFE')[s.cls ?? 3]; snake.life = s.life ?? 0x30;
  snake.x = s.x; snake.y = s.y; snake.dir = DIRS[(s.face || 2) - 1]; snake.controlMod = 0; snake.invulnTimer = 0; snake.anim = 0; snake.state = 'idle';
  G('weapons').clear(); for (const [id, n] of s.weapons || []) { G('weapons').set(id, n); G('weaponsTaken').add(id); }
  S('selectedWeapon', s.weapon || 0);
  G('items').clear(); for (const [id, n] of s.items || []) { G('items').set(id, n); G('itemsTaken').add(id + 8); }
  S('selectedItem', s.item || 0); S('enterDir', s.dir ?? 0);
  S('tickCounter', (tick * 2 + 1) & 255);
  for (const [n, v] of s.port || []) S(n, v);
  if (s.freq != null) { S('poisoned', !!s.poisoned); S('transmiTaken', s.items.some(([i]) => i === 0x17)); }
  G('setRoom')(s.room); S('roomLoadTicks', 0); if (s.freq != null) S('radioFreq', s.freq); G('flushRoomEntryInit')();
  return sb;
}

const GUARDS = new Set([4, 5, 0x0A, 0x0B, 0x0D, 0x0E, 0x13, 0x18, 0x1C, 0x1E, 0x30, 0x39]);
const NAMES = { 2: 'bridge', 6: 'camera', 0x35: 'camera', 7: 'mine', 8: 'gas', 9: 'tank', 0x0C: 'shell', 0x0F: 'barrel', 0x10: 'pitfall', 0x11: 'metalgear', 0x12: 'dozer', 0x14: 'jetpack', 0x15: 'jetpack',
  0x16: 'jetpack', 0x19: 'dog', 0x1B: 'dog', 0x1A: 'arnold', 0x1F: 'scorpion', 0x20: 'bigboss', 0x21: 'shotgunner', 0x22: 'mgk', 0x24: 'firetrooper', 0x26: 'hind', 0x29: 'duck', 0x2C: 'switch',
  0x31: 'prisoner', 0x32: 'prisoner', 0x33: 'prisoner', 0x34: 'prisoner', 0x38: 'prisoner', 0x37: 'fakemadnar', 0x3F: 'boomerang',
  0x2B: 'bullet', 0x2F: 'bullet', 0x36: 'lasershot', 0x3A: 'bullet', 0x3B: 'bullet', 0x3C: 'bullet', 0x3D: 'bullet', 0x3E: 'bullet', 0x17: 'shell', 0x41: 'blast' };

// Everything outside the room itself, as text: the inventory, and what the menus, the radio, the lift and the countdown show.
const dec = (b) => (b >> 4) * 10 + (b & 15);
const owned = (w, i) => 'w ' + w.map((e) => e.join(':')).sort().join(' ') + ' i ' + i.map(([id, n]) => (id === 0x16 ? id + ':' + n : id)).sort().join(' ');      // only rations are counted
function panelOriginal(m, mode, ctl) {
  const list = (v, n) => { const l = []; for (let i = 0; i < n; i++) if (m.get(v, i * 4)) l.push([m.get(v, i * 4), dec(m.get(v, i * 4 + 1)) + 100 * m.get(v, i * 4 + 2)]); return l; };
  let t = owned(list('Weapons', 7), list('Equipment', 25));
  if (mode > 1 && mode < 5 && !m.get('EquipRadioStatus')) return t + ' opening';
  if (mode === 2 || mode === 3) t += ' cursor ' + m.get('SelectIdx');
  if (mode === 4) t += ' radio ' + [m.get('RadioFreq').toString(16), m.get('EquipRadioStatus'), m.get('RadioLedCnt')];
  if (ctl === 2) t += ' lift ' + m.get('ElevatorY');
  if (m.get('DestructionTimerOn')) t += ' count ' + (dec(m.get('DestructTimerH')) * 100 + dec(m.get('DestructTimer')));
  return t;
}
function panelPort(G, mode, ctl) {
  let t = owned([...G('weapons')], [...G('items')]);
  if (mode > 1 && mode < 5 && G('roomLoadTicks')) return t + ' opening';
  if (mode === 2 || mode === 3) t += ' cursor ' + G('selectIdx');
  if (mode === 4) t += ' radio ' + [G('radioFreq').toString(16), G('radioState'), G('radioLedCnt')];
  if (ctl === 2) t += ' lift ' + Math.floor(G('elevatorY'));
  if (G('destructionOn')) t += ' count ' + G('destructTimer');
  return t;
}
export function stateOriginal(m) {
  const st = { room: m.get('Room'), mode: m.get('GameMode'), ctl: m.get('PlayerControlMod'), x: m.get('PlayerX'), y: m.get('PlayerY'), dir: m.get('PlayerDirection'), life: m.get('Life'),
    hurt: m.get('DamageDelayTimer'), alarm: m.get('AlertMode') ? 1 : 0, reinforce: m.get('AlertRespawnTimer'), budget: m.get('NumRespawnGuards'), weapon: m.get('SelectedWeapon'), item: m.get('SelectedItem'), cls: m.get('Class') };
  st.panel = panelOriginal(m, st.mode, st.ctl);
  const a = {};
  for (let i = 0; i < 16; i++) {
    const g = (o) => m.get('EnemyList', i * ACT + o), id = g(0);
    if (!id) continue;
    const k = GUARDS.has(id & 127) ? 'guard' : NAMES[id & 127]; if (!k || (id & 128)) continue;
    if (id === 7 && !g(13)) continue;                            // a mine that goes off
    if ([4, 5, 0x1E, 0x30].includes(id) && g(0x45)) continue;          // REMOVE_GUARD: hidden at the entrance, gone in his first logic
    (a[k] ||= []).push({ x: g(5), y: g(3), id, status: g(1), wait: g(0x12), life: g(13), anim: g(12), dir: g(0x11), slot: i, stun: g(0x1F) });
  }
  if (st.mode === 9) st.alarm = 0;                        // dead: whether the alarm is on makes no difference any more
  if (!st.alarm) st.reinforce = st.budget = 0;            // StopAlert leaves the old numbers; the next alarm sets new ones               // means nothing without the alarm, and SetAlertMode's callers set it
  st.actors = st.mode === 8 ? {} : a; st.shots = [];                            // the telescope shows another room: only which one is compared
  for (let i = 0; i < 6; i++) { const g = (o) => m.get('PlayerShotsList', i * 0x40 + o); if (g(0)) st.shots.push({ id: g(0), x: g(6), y: g(4), status: g(1) }); }
  return st;
}

export function statePort(sb) {
  const G = sb.__G, n = G('snake'), fl = (v) => Math.floor(v) & 255;
  const st = { room: G('currentRoom'), mode: portGameMode({ gameState: G('gameState'), menuMode: G('menuMode') }), ctl: n.controlMod, x: fl(n.x), y: fl(n.y), dir: DIR_NUM[n.dir] || 0, life: n.life,
    hurt: n.invulnTimer, alarm: G('alertMode') ? 1 : 0, reinforce: G('alertRespawnTimer'), budget: G('numRespawnGuards'), weapon: G('selectedWeapon'), item: G('selectedItem'), cls: n.class };
  st.panel = panelPort(G, st.mode, st.ctl);
  const a = {}, put = (k, l) => { for (const o of l || []) if (o && o.dying == null && !(o.exploding > 0)) (a[k] ||= []).push({ ...o, x: fl(o.x), y: fl(o.y), dir: DIR_NUM[o.dir] || o.dir }); };
  put('guard', G('guards')); put('guard', G('elevGuards')); put('camera', G('cameras')); put('mine', G('mines').filter((m) => !(m.exploding > 0) && m.life !== 0)); put('gas', G('gasClouds')); put('barrel', G('barrels')); put('switch', [G('powerSwitch')]); put('jetpack', G('jetpacks')); put('dog', G('dogs')); put('scorpion', G('scorpions'));
  put('bullet', G('bullets')); put('lasershot', G('laserShots')); put('boomerang', G('boomerangs')); put('prisoner', G('prisoners')); put('shell', G('tankShells').filter((s) => s.explode == null)); put('blast', G('tankShells').filter((s) => s.explode != null)); put('duck', [G('duck')]); put('hind', [G('hindD')]); put('bigboss', [G('bigBoss')]);
  put('pitfall', G('pitfalls')); put('bridge', G('roofBridges')); put('fakemadnar', [G('fakeMadnar')]);
  if (G('mgAlive')) put('metalgear', [{ x: 128, y: 128 }]);
  if (G('boss')) put(G('boss').kind === 'sg' ? 'shotgunner' : 'mgk', [G('boss')]);
  for (const b of G('midBosses')) put({ ft: 'firetrooper' }[b.kind] || b.kind, [b]);
  if (st.mode === 9) st.alarm = 0;                        // dead: whether the alarm is on makes no difference any more
  if (!st.alarm) st.reinforce = st.budget = 0;            // StopAlert leaves the old numbers; the next alarm sets new ones
  if (st.mode === 8) st.room = (G('binoc').next || [G('binoc').mode === 'show' ? G('binoc').snap.room : G('currentRoom')])[0];
  st.actors = st.mode === 8 ? {} : a; st.shots = G('playerShots').map((s) => ({ id: s.type, x: fl(s.x), y: fl(s.y), status: s.status }));
  return st;
}

// What differs? Positions of a kind of actor are compared as a sorted list, so the order of the lists does not matter.
export const FIELDS = ['room', 'mode', 'ctl', 'x', 'y', 'dir', 'life', 'hurt', 'alarm', 'reinforce', 'budget', 'weapon', 'item', 'cls', 'panel'];
const spots = (l) => (l || []).map((o) => o.x + ',' + o.y).sort().join(' ');
export function differences(o, p, skip = new Set()) {
  const out = [];
  for (const f of FIELDS) if (!skip.has(f) && o[f] !== p[f]) out.push([f, o[f], p[f]]);
  for (const k of new Set([...Object.keys(o.actors), ...Object.keys(p.actors)]))
    if (!skip.has(k) && spots(o.actors[k]) !== spots(p.actors[k])) out.push([k, spots(o.actors[k]), spots(p.actors[k])]);
  const shots = (l) => l.map((s) => s.id + '@' + s.x + ',' + s.y).sort().join(' ');
  if (!skip.has('shots') && o.mode !== 9 && shots(o.shots) !== shots(p.shots)) out.push(['shots', shots(o.shots), shots(p.shots)]);
  return out;
}

// A walk of random keys: a direction for a while, sometimes nothing, sometimes a button.
export function randomKeys(seed, n, { fire = 0, punch = 0 } = {}) {
  const r = rng(seed * 7919 + 13), keys = []; let dir = 0, left = 0;
  for (let i = 0; i < n; i++) {
    if (left-- <= 0) { dir = r(6) ? 1 << r(4) : 0; left = 4 + r(28); }
    keys.push(dir | (fire && r(100) < fire ? 16 : 0) | (punch && r(100) < punch ? 32 : 0));
  }
  return keys;
}

// Walks with visits to the weapon menu (F2), the equipment menu (F3) and the radio (F4).
export function menuKeys(seed, n) {
  const r = rng(seed * 6007 + 3), walk = randomKeys(seed, n, { fire: 5, punch: 3 }), keys = [];
  while (keys.length < n) {
    for (let i = 10 + r(40); i > 0; i--) keys.push(walk[keys.length]);
    const key = [128, 256, 512][r(3)]; keys.push(key, 0);
    for (let k = 4 + r(16); k > 0; k--) {                        // a tap, sometimes held; between them a pause, longer on the radio
      const b = [1, 2, 4, 8, 16, 32, 1, 8][r(8)]; for (let i = r(4) ? 1 : 4 + r(20); i > 0; i--) keys.push(b);
      for (let i = r(key === 512 ? 30 : 5); i > 0; i--) keys.push(0);
    }
    if (key === 512) for (let i = 0; i < 30; i++) keys.push(i % 3 ? 0 : 32);       // read the text to the end
    keys.push(0, key);
  }
  return keys.slice(0, n);
}

const MAX_AMMO = [[50, 50, 15, 5, 5, 5, 5], [99, 99, 30, 10, 10, 10, 10], [99, 99, 60, 20, 15, 15, 15], [99, 99, 90, 30, 20, 20, 20]];     // at most MaxAmmoLv1-4
const ITEMS = [0, 1, 3, 4, 0x0A, 0x0D, 0x18, 0x19, 0x15, 0x12];
// How far the story is, and whether the alarm is on: the original's variable, its value, and the same in our game.
const STORY = [['BossHindD_KO', 1, 'hindDKO'], ['BossTank_KO', 1, 'tankKO'], ['Bulldozer_KO', 1, 'dozerKO'], ['FireTrooper_KO', 1, 'ftKO'], ['MadnarMoved', 1, 'madnarMoved'],
  ['JennifBrotherDead', 1, 'jennifBrotherDead'], ['MachGunStatus', 3, 'mgkDead'], ['MachGunStatus', 2, 'mgkSpeechDone'], ['ShotGunnerStat', 3, 'sgDead'], ['ShotGunnerStat', 2, 'sgSpeechDone'],
  ['BigBossStat', 2, 'bigBossSpeechDone'], ['EquipBagTaken', 1, 'equipBagTaken'], ['OpenBigBossDoor', 1, 'openBigBossDoor'], ['JeniOpenDoorF', 1, 'jeniOpenDoor']];
function story(s, r) {
  s.flags = {}; const port = [];
  for (const [v, x, name] of STORY) if (r(3) === 0) { s.flags[v] = (s.flags[v] || 0) | x; port.push([name, true]); }
  if (port.some(([n]) => n === 'mgkDead')) port.push(['mgkSpeechDone', true]); if (port.some(([n]) => n === 'sgDead')) port.push(['sgSpeechDone', true]);
  s.from = r(222); s.rescued = r(4) === 0;
  if (r(2)) {
    const red = r(2), timer = r(3) ? 0x28 : 0, budget = 1 + r(10), at = r(2) ? s.room : s.from;
    Object.assign(s.flags, { AlertMode: 1, RoomAlert: at, RoomAlertTrigged: at, RedAlertFlag: red, AlertRespawnTimer: timer, NumRespawnGuards: budget });
    port.push(['alertMode', true], ['roomAlert', at], ['redAlertFlag', !!red], ['alertRespawnTimer', timer], ['numRespawnGuards', budget]);
  }
  s.port = port;
}
// Every way out of the room that is drawn now: its doors and walls to break, and its open sides. { dir, item, wall, at: [x, y] }
const WALL_DIRS = [2, 2, 3, 4, 3, 1, 2, 3, 4, 1, 4, 4, 1, 3];     // PunchWallDirs (opendoor.asm)
export function waysOut(m) {
  const spots = freeSpots(m), out = [];
  const near = (x, y, dir) => { const up = dir < 3; return spots.map(([a, b]) => [Math.abs(a - x) * (up ? 4 : 1) + Math.abs(b - y) * (up ? 1 : 4), a, b]).sort((a, b) => a[0] - b[0])[0]; };
  for (let i = 0; i < 8; i++) {
    const g = (o) => m.get('DoorsList', i * 16 + o), id = g(0), lock = g(2) & 31, type = g(3); if (!id || !type || type > 20) continue;
    const dir = type < 5 ? type : type === 5 ? 1 : type === 6 ? 4 : WALL_DIRS[type - 7], size = type < 3 || type === 5 ? 16 : 4;
    const b = near(g(6) + size, g(5) + (type === 1 || type === 5 ? 32 : type === 2 ? 0 : 32), dir); if (b) out.push({ dir, wall: type >= 7, item: lock >= 2 && lock <= 9 ? 11 + lock : 0, at: [b[1], b[2]] });
  }
  for (const [dir, x, y] of [[1, 128, 0], [2, 128, 191], [3, 0, 100], [4, 255, 100]]) {
    const side = spots.filter(([a, b]) => (dir === 1 ? b < 60 : dir === 2 ? b > 150 : dir === 3 ? a < 40 : a > 210)); if (!side.length) continue;
    side.sort((p, q) => (dir < 3 ? Math.abs(p[1] - y) - Math.abs(q[1] - y) : Math.abs(p[0] - x) - Math.abs(q[0] - x)));
    const best = side.filter((p) => p[dir < 3 ? 1 : 0] === side[0][dir < 3 ? 1 : 0]); out.push({ dir, item: 0, at: best[best.length >> 1] });
  }
  return out;
}
// The scene of one room for one seed: 0 = only walking; from 1 on with all weapons, an item, shots and punches.
// deep: longer, Snake keeps his life, and he comes in from any side with any rank, sometimes with the alarm on.
// story: with random story flags and often the alarm on.
// The keys follow from the scene, so a recording does not have to hold them.
export function keysOf({ seed, play: [kind, a, b] }) {
  if (kind === 'menus') return menuKeys(seed, 600);
  if (kind === 'walk') return randomKeys(seed, a, b);
  return [...Array.from({ length: 140 }, (_, i) => (b && i % 6 === 5 ? 32 : 1 << (a - 1))), ...randomKeys(seed, 260, { punch: 3 })];      // out through that side; a wall needs punches
}
export function scene(m, room, seed, { deep = false, story: tale = false, exits = false, menus = false, steps = deep ? 1200 : 300 } = {}) {
  const s = { room, seed: room * 17 + seed * 1009 + 1, x: 100, y: 100 };
  if (seed) {
    const r = rng(s.seed * 3 + 11);
    s.weapon = 1 + r(7); if (deep) { s.immortal = true; s.dir = 1 + r(4); s.cls = r(4); }
    s.weapons = [1, 2, 3, 4, 5, 6, 7].map((i) => [i, MAX_AMMO[s.cls ?? 3][i - 1]]);
    s.item = ITEMS[r(ITEMS.length)]; s.items = s.item ? [[s.item, 1]] : [];
  }
  if (tale) story(s, rng(s.seed * 7 + 5));
  if (exits) {                                    // the seed counts the ways out: he takes one and walks on at random behind it
    enterOriginal(m, s);
    const way = waysOut(m)[seed - 1]; if (!way) return null;
    s.immortal = true; if (way.item || seed % 2) { s.item = way.item || 11; s.items = [[s.item, 1]]; }
    [s.x, s.y] = way.at; s.face = way.dir;
    s.play = ['exit', way.dir, way.wall]; s.keys = keysOf(s);
    return s;
  }
  enterOriginal(m, s);
  const spots = freeSpots(m); if (!spots.length) return null;
  [s.x, s.y] = spots[rng(room * 31 + 5 + seed * 77)(spots.length)];
  s.play = menus ? ['menus'] : ['walk', steps, seed ? { fire: 7, punch: seed % 2 ? 7 : 2 } : {}]; s.keys = keysOf(s);
  if (menus) {
    s.immortal = true; const r = rng(s.seed * 5 + 1);
    s.items = ITEMS.concat([2, 5, 6, 7, 8, 9, 11, 0x0E, 0x16, 0x17]).filter((i) => i && (i === s.item || r(2))).map((i) => [i, i === 0x16 ? 1 + r(3) : 1]);
    s.weapons = s.weapons.filter(([i]) => i === s.weapon || r(3)); s.poisoned = r(2);
    s.freq = FREQS[r(FREQS.length)];
    m.call('SetRadioArea'); m.call('UpdateRadio');
    if (m.get('NumRadioPersons') && r(4)) s.freq = m.get('RadioPersonsDat', 0x20 * r(m.get('NumRadioPersons')));          // someone who can answer in this room
  }
  return s;
}
const FREQS = [0x85, 0x13, 0x79, 0x26, 0x48, 0x00, 0x99, 0x10];

const BIT = ['up', 'down', 'left', 'right', 'fire', 'punch', 'f1', 'f2', 'f3', 'f4'];
// The keys of our menus and radio, as the keyboard handlers pass them on. True = the key was all this iteration did.
function menuKeysPort(G, S, k, before) {
  const hit = k & ~before, st = G('gameState'), menu = G('menuMode');
  if (st === 'play') {
    const open = hit & 128 ? () => G('openMenu')('weapon') : hit & 256 ? () => G('openMenu')('item') : hit & 512 ? () => G('openRadio')() : null;
    if (!open) return false;
    open(); if (G('gameState') === 'play') return false;
    S('roomLoadTicks', 1); return true;                          // the next iteration draws the screen
  }
  if (st === 'menu' && hit & (menu === 'weapon' ? 128 : 256)) { G('closeMenu')(); S('roomLoadTicks', 0); return true; }
  if (st === 'binoculars') {
    const b = G('binoc'); if (b.mode !== 'idle' || b.next) return false;
    if (hit & 256) { G('exitBinoculars')(); return true; }
    S('binocDirTrigger', hit & 1 ? 'up' : hit & 2 ? 'down' : hit & 4 ? 'left' : hit & 8 ? 'right' : null); return false;
  }
  if ((st === 'radio' || st === 'text' && G('textReturnState') === 'radio') && hit & 512) { G('closeRadio')(); S('roomLoadTicks', 0); return true; }
  const dir = hit & 1 ? 'up' : hit & 2 ? 'down' : hit & 4 ? 'left' : hit & 8 ? 'right' : null;
  if (st === 'menu') { S('menuDirTrigger', dir); S('menuFireTrigger', !!(hit & 16)); }
  if (st === 'radio') { S('radioUpTrigger', dir === 'up'); S('radioDirTrigger', dir === 'left' || dir === 'right' ? dir : null); }
  return false;
}
// One iteration of our game. Our even tick is the original's iteration; in the light modes (menus, texts) every tick is one.
function stepPort(sb, k, before, light, tick) {
  const G = sb.__G, S = sb.__S;
  if (menuKeysPort(G, S, k, before)) return;
  if (G('gameState') === 'text' && k & 32 && !(before & 32)) G('dismissText')();
  G('applyDemoControl')(k);
  S('tickCounter', (light ? tick - 1 : tick * 2 - 1) & 255);
  G('update')(); S('roomLoadTicks', 0); S('lagTicks', 0);
  if (!light) { G('update')(); S('roomLoadTicks', 0); S('lagTicks', 0); }
}
// NEXT_ROOM takes the original an iteration of its own; here the new room is there at once.
function newRoomPort(sb) { sb.__S('roomEntryInitPending', true); sb.__G('flushRoomEntryInit')(); }
const randomOf = (s) => { const r = rng(s.seed * 104729 + 7); let R = 1; return { next: () => { R = r(128); }, r: () => R, js: () => (R + 0.5) / 128 }; };

// Everything we compare, as one text; its checksum is what golden.gz holds for every step.
const canon = (st) => FIELDS.map((f) => st[f]).join() + '|' + Object.keys(st.actors).sort().map((k) => k + ':' + spots(st.actors[k])).join(';')
  + '|' + (st.mode === 9 ? '' : st.shots.map((s) => s.id + '@' + s.x + ',' + s.y).sort().join(' '));
export function checksum(st) { let h = 0x811C; for (const c of canon(st)) h = Math.imul(h ^ c.charCodeAt(0), 0x0193) & 0xFFFF ^ (h >>> 9); return h & 0xFFFF; }

// Play one scene in both; stop at the first difference (or go on with `stop: false`). `record` gets [flags, TickCounter, checksum]
// of the original for every step: 1 = light mode, 2 = a new room, 4 = the scene ends here.
export async function play(s, { skip, stop = true, onStep, record } = {}) {
  const m = original(), rnd = randomOf(s);
  m.random = rnd.r;
  enterOriginal(m, s);
  const tick0 = m.get('TickCounter'), sb = await enterPort(tick0, s, rnd.js), G = sb.__G;
  if (record) record.tick = tick0;
  const start = differences(stateOriginal(m), statePort(sb), skip);
  if (start.length && stop) return { step: 0, diff: start, m, sb };
  const frame = () => { try { m.frame(); return true; } catch (e) { if (m.get('Room') === 255) return false; throw e; } };      // he walked off the map
  for (let i = 0; i < s.keys.length; i++) {
    let heal = 0; rnd.next(); const k = s.keys[i], light = [2, 3, 4, 8, 10].includes(m.get('GameMode'));
    if (s.immortal && m.get('GameMode') === 0) { heal = 8; m.set('Life', m.get('MaxLife')); G('snake').life = G('snake').maxLife; }
    m.press(BIT.filter((_, b) => k & (1 << b)));
    if (!frame()) { record?.push([4, 0, 0]); return { step: i, diff: [], ended: true }; }
    const tick = m.get('TickCounter'); stepPort(sb, k, s.keys[i - 1] || 0, light, tick);
    const entered = m.get('GameMode') === 1;
    if (entered) { if (!frame()) { record?.push([4, 0, 0]); return { step: i, diff: [], ended: true }; } newRoomPort(sb); }
    const o = stateOriginal(m), p = statePort(sb), d = differences(o, p, skip);
    const ended = m.get('GameStatus') !== 5 || m.get('Room') === 255;
    record?.push([(light ? 1 : 0) | (entered ? 2 : 0) | (ended ? 4 : 0) | heal, tick, checksum(o)]);
    if (onStep) onStep(i + 1, o, p, d, k, sb);
    if (d.length && stop) return { step: i + 1, diff: d, o, p, m, sb, k };
    if (ended) return { step: i + 1, diff: [], ended: true };
  }
  return { step: s.keys.length, diff: [] };
}

// Play our game alone against a recording of the original: the first step whose checksum differs, or 0.
export async function replay(s, tick0, rec) {
  const rnd = randomOf(s), sb = await enterPort(tick0, s, rnd.js);
  for (let i = 0; i < rec.length; i++) {
    const [flags, tick, sum] = rec[i]; if (flags === 4 && !tick && !sum) return 0;
    if (flags & 8) sb.__G('snake').life = sb.__G('snake').maxLife;
    rnd.next(); stepPort(sb, s.keys[i], s.keys[i - 1] || 0, flags & 1, tick);
    if (flags & 2) newRoomPort(sb);
    if (checksum(statePort(sb)) !== sum) return i + 1;
  }
  return 0;
}
