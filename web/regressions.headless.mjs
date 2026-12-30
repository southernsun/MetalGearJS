// Regression checks for reported bugs that no other suite names. They drive the real web/game.js with
// the real exported data. ROM counts are ITERATIONS (2 ticks), so durations are timed here, not read
// back from constants (docs/audit-gap-analysis.md, failure mode 5).
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { Canvas, readPng, pngSize } from '../Tools/z80/canvas.mjs';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const A = (f) => JSON.parse(fs.readFileSync(path.join(dir, 'assets', f), 'utf8'));
const draws = [];
const ctx = new Proxy({ measureText: () => ({ width: 0 }) }, {
  get: (t, k) => (k in t ? t[k] : (...a) => { draws.push([k, ...a]); }), set: (t, k, v) => { t[k] = v; return true; } });
const els = new Map();
const mk = () => ({ getContext: () => ctx, addEventListener() {}, classList: { add() {}, remove() {} }, style: {}, blur() {},
                    focus() {}, appendChild() {}, querySelector: () => null, setAttribute() {}, removeAttribute() {}, play: () => Promise.resolve(), pause() {}, load() {} });
const el = (id) => { if (!els.has(id)) els.set(id, mk()); return els.get(id); };
const sandbox = {
  console, Math: Object.create(Math), Date, JSON, Set, Map, Array, Object, URLSearchParams, isNaN, parseInt, parseFloat,
  requestAnimationFrame: () => 0, setTimeout: () => 0, clearTimeout() {},
  document: { getElementById: el, addEventListener() {}, createElement: mk, activeElement: null },
  window: { addEventListener() {} }, location: { search: '', hash: '', href: '' },
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  fetch: () => Promise.reject(new Error('no fetch')), Image: class { set src(_) {} }, performance: { now: () => 0 },
};
// #180 a real (small) canvas, once clean and once in a browser that changes some of the values it gives back
sandbox.__canvas = (noise) => { const cv = new Canvas(), c = cv.getContext('2d'), read = c.getImageData.bind(c); let n = 7;
  if (noise) c.getImageData = (...a) => { const q = read(...a); for (let i = 0; i < q.data.length; i++) { n = (n * 1103515245 + 12345) & 0x7fffffff; if ((n >> 8) % 5 === 0) q.data[i] += (n >> 12) % 7 - 3; } return q; };
  return cv; };
sandbox.__picture = (f) => { const file = path.join(dir, 'assets', f), [width, height] = pngSize(file); return { src: 'assets/' + f, width, height, pixels: () => readPng(file) }; };
sandbox.Math.random = () => 0.5;
sandbox.globalThis = sandbox; sandbox.__A = A; sandbox.mkEl = mk; sandbox.URLFull = URL; sandbox.__draws = draws;
const results = [];
sandbox.__check = (n, c, x) => results.push([n, !!c, x]);

const test = `;(function () {
  const C = __check;
  const sfx = []; sound = (id) => { sfx.push(id); };
  actorsData = __A('actors.json'); doorsData = __A('doors.json'); doorTypes = __A('door-types.json');
  doorGfx = __A('door-gfx.json'); textsData = __A('texts.json'); guardsData = {};
  const enter = (n) => {
    gameState = 'play'; textBox = null; alertMode = false; redAlertFlag = false; roomAlert = -1; tickCounter = 0;
    bullets.length = 0; playerShots.length = 0; held.clear(); dirRecency.length = 0; sfx.length = 0;
    currentRoom = n; assets.collision = __A('rooms/' + n + '.collision.json'); connections = {};
    buildDoors(n); buildGuardRaw(n);
    snake.life = snake.maxLife = 24; snake.invulnTimer = 0; snake.controlMod = CONTROL_NORMAL; snake.anim = ANIM_NORMAL;
    snake.state = 'idle'; snake.x = 8; snake.y = 8; selectedItem = 0;
  };
  const hold = (d) => { held.clear(); dirRecency.length = 0; if (d) { held.add('dir:' + d); pushRecency(d); } };
  const step = () => { tickCounter = (tickCounter + 1) & 0xFF; };
  const ticksWhile = (cond, f, max = 2000) => { let n = 0; while (cond() && n < max) { step(); if ((tickCounter & 1) === 0) f(); n++; } return n; };

  // #3 the sleepy guard says so
  enter(138); { const g = guards[0]; g.awakeTimer = 1; step(); step(); updateGuardOne(g);
    C('#3 room 138: dozing off opens text 33 (I\\'M SLEEPY)', g.asleep && textBox && textBox.id === 33, textBox && textBox.id); }

  // #4 the bug form pauses the game, and closing it resumes
  enter(5); draw = () => {}; drawRoomHud = () => {}; running = true; paused = false; last = 0;
  { const t0 = tickCounter; loop(1000); loop(1100); C('#4 (control) the loop ticks while playing', tickCounter !== t0); }
  showBugForm({}, { room: 5, state: 'play', life: 1, maxLife: 2, pos: { x: 0, y: 0 } });
  { const t0 = tickCounter; loop(1000); loop(1100); loop(1200);
    C('#4 no game ticks while the bug form is open', bugFormOpen && tickCounter === t0, 'ticks=' + (tickCounter - t0)); }
  closeBugForm(); { const t0 = tickCounter; loop(2000); loop(2100); C('#4 closing the form resumes the game', !bugFormOpen && tickCounter !== t0); } running = false;

  // #8 the lorry guard patrols at normal guard speed (GuardLorryWalk -> GuardLogic), every tick
  enter(5); { const g = guards.find((q) => q.lorry); ticksWhile(() => g.lorryStat !== 2, () => updateGuardOne(g));
    let moved = 0; for (let i = 0; i < 20; i++) { const x = g.x, y = g.y; step(); if ((tickCounter & 1) === 0) updateGuardOne(g); moved += Math.abs(g.x - x) + Math.abs(g.y - y); }
    C('#8 lorry guard walks 0.5 px per tick on patrol', g.lorryStat === 2 && Math.abs(moved - 10) < 1.01, 'moved=' + moved); }

  // #11/#18 first facing = spawn towards path point 0 (GetPathPoint -> SetDirToPoint)
  enter(4); C('#11 room 4: both guards start upwards', guards.map((g) => g.dir).join() === 'up,up', guards.map((g) => g.dir).join());
  enter(30); C('#18 room 30: guard 1 starts down, guard 2 right (not up at the entrance)', guards.map((g) => g.dir).join() === 'down,right', guards.map((g) => g.dir).join());

  // #13 a text cannot swallow the death countdown (DeadLogic: 80h iterations of one tick, from the one after SetDead)
  enter(128); enterDead(); setText(33, 2);
  { let n = 0; while (gameState === 'dead' && n < 400) { update(); n++; }
    C('#13 dying always reaches GAME OVER, even if a text is triggered', gameState === 'gameover' && n === 129, gameState + ' ' + n); }

  // #15/#149 Zzz: placed from the ROM offset tables relative to the guard sprite, one frame per 16 iterations
  enter(140); { const g = guards[0]; assets.guardZ = 1; zzzImg = { tag: 'zzz' }; zzzMeta = __A('zzz.json');
    guardSheet = { tag: 'g' }; guardAtlas = __A('guard.json'); __draws.length = 0; drawGuardOne(g);
    const d = __draws.find((q) => q[0] === 'drawImage' && q[1] === zzzImg);
    const b = __draws.find((q) => q[0] === 'drawImage' && q[1] === guardSheet);
    // sign = guard actor + (0, -23h) + SprOffsets19 (-8,-16); guard sprite = guard actor + SprOffsets1 (-27,-8)
    C('#149 the Zzz is 8 px left of and 16 px above the guard sprite', !!d && !!b && d[6] - b[6] === -16 - -8 && d[7] - b[7] === -0x23 - 8 - -27, d && b && [d[6] - b[6], d[7] - b[7]].join());
    const f = g.zzzFrame; g.zzzTimer = 0; let n = 0; while (g.zzzFrame === f && n < 99) { animateZzz(g); n++; }
    C('#15 a Zzz frame lasts 16 iterations', n === 16, 'n=' + n); }

  // Actor sprites sit at the ROM's shared offsets (idxSprOffsets, actorspriteattr.asm:549), not at a guessed anchor
  { const G = __A('guard.json'), P = __A('prisoner.json'), M = __A('mgk.json'), S = __A('sgunner.json'), B = __A('bigboss.json');
    const at = (m, f) => m.anchorX + ',' + ((f && f.anchorY) || m.anchorY);
    C('sprite anchors: guard and prisoner use SprOffsets1 (-27)', at(G) === '8,27' && at(P) === '8,27', at(G) + ' ' + at(P));
    C('sprite anchors: Machine Gun Kid uses SprOffsets20, Big Boss SprOffsets8 (-32)', at(M) === '8,32' && at(B) === '8,32' && B.frameWidth === 17, at(M) + ' ' + at(B));
    C('sprite anchors: Shotgunner stands at -27 and rolls at -32', at(S, S.frames.stand) === '8,27' && ['roll1', 'roll2', 'roll3'].every((k) => at(S, S.frames[k]) === '8,32'));
    const pos = (img) => __draws.filter((q) => q[0] === 'drawImage' && q[1] === img).map((q) => (q.length > 5 ? q.slice(6, 8) : q.slice(2, 4)).join()).join(' ');
    sgSheet = { tag: 'sg' }; sgMeta = S; boss = { kind: 'sg', x: 100, y: 100, sprite: 'roll1', anim: 0 }; __draws.length = 0; drawBoss();
    C('a rolling Shotgunner is drawn at Y-32', pos(sgSheet) === '92,68', pos(sgSheet)); boss = null;
    duckSheet = { tag: 'duck' }; duck = { x: 100, y: 100, status: 0, vx: 1, anim: 0, frame: 0 }; __draws.length = 0; drawDuck(); const d1 = pos(duckSheet);
    duck.frame = 1; __draws.length = 0; drawDuck();
    C('Coward Duck: (-27,-11), and his torso 1px right in walk frame 2', d1 === '92,73 92,89' && pos(duckSheet) === '93,73 92,89', d1 + ' | ' + pos(duckSheet)); duck = null;
    jetguardSheet = { tag: 'jet' }; shadowSheet = { tag: 'sh' }; explosionSSheet = { tag: 'ex' };
    buildJetpacks(44); __draws.length = 0; const y0 = jetpacks[0].y; jetpacks[0].y -= 10; drawJetpacks(); const s1 = pos(shadowSheet);
    jetpacks[0].mode = 'fly'; jetpacks[0].y = 100; __draws.length = 0; drawJetpacks();
    C('jetpack: the shadow waits on the ground at takeoff, then follows at Y+30', s1 === (jetpacks[0].x - 8) + ',' + y0 && pos(shadowSheet) === (jetpacks[0].x - 8) + ',130', s1 + ' | ' + pos(shadowSheet));
    const cells = () => __draws.filter((q) => q[0] === 'drawImage' && q[1] === jetguardSheet).map((q) => q[2] / 16 + '@' + q[7]).join(' '), seen = {};
    __draws.length = 0; drawJetpacks(); C('jetpack: on his feet he stands 1px lower (SprOffsets11)', /@69 .@84/.test(cells()), cells()); jetpacks[0].floor = false;
    for (const d of ['down', 'left', 'up', 'right']) { jetpacks[0].dir = d; __draws.length = 0; drawJetpacks(); seen[d] = cells(); }
    C('jetpack: each direction has its own picture at (-32,-16)', JSON.stringify(seen) === JSON.stringify({ down: '0@68 4@84', left: '1@68 5@84', up: '2@68 6@84', right: '3@68 7@84' }), JSON.stringify(seen));
    jetpacks[0].dying = 0; __draws.length = 0; drawJetpacks();
    C('jetpack: he explodes at Y-24', pos(explosionSSheet) === (jetpacks[0].x - 8) + ',76', pos(explosionSSheet)); jetpacks = [];
    enter(4); { const g = guards[0]; alertIcon = { tag: '!' }; g.x = 101; g.y = 102; raiseAlarm(4, false, null, g); enterAlert(g); g.x = 120; __draws.length = 0; drawAlertSign();
      C('the ! is a fixed tile at (X+8, Y-24) rounded to 8', pos(alertIcon) === '104,72', pos(alertIcon));
      guards.length = 0; __draws.length = 0; drawAlertSign();
      C('the ! stays when its guard is killed', pos(alertIcon) === '104,72');
      // #177 the ! is painted into the room: once a menu or the radio had the screen, the room is drawn without it
      gameState = 'play'; openMenu('weapon'); closeMenu(); C('#177 the ! is gone after a menu', gameState === 'play' && !alertSign);
      setAlertSign(g); openRadio(); closeRadio(); C('#177 the ! is gone after the radio', gameState === 'play' && !alertSign);
      g.y = 20; setAlertSign(g); C('the ! of a guard near the top is drawn at Y 0', alertSign.y === 0);
      enter(4); alertSign = null; raiseAlarm(4, false, 0x5A); C('gunfire raises the alarm without a !', alertMode && !alertSign); } }
  // #180 every recolouring gives the same picture in a browser that adds noise to what a page reads back
  { const real = document.createElement, was = [guardPalettes, explosionBSheet], worst = {}; guardPalettes = __A('guard-palettes.json'); explosionBSheet = __picture('explosion-b.png');
    const both = (name, make) => { const two = [false, true].map((n) => { document.createElement = () => __canvas(n); recolouredSheets.clear(); return make().data; }); let w = 0; for (let i = 0; i < two[0].length; i++) if (i % 4 === 3 || two[0][i | 3]) w = Math.max(w, Math.abs(two[0][i] - two[1][i])); worst[name] = Math.max(worst[name] || 0, w); };
    for (const f of ['prisoner.png', 'guard.png']) for (const r of [30, 97, 146, 148, 180]) if (guardPalettes.rooms[r]) both(f, () => sheetFor(__picture(f), guardPalettes.rooms[r]));
    both('grey', () => { const q = pixelsOf(__picture('prisoner.png')); recolourPixels(q.data.data, [40, 120, 40], [1, 2, 200]); q.c.putImageData(q.data, 0, 0); return q.cv; });
    document.createElement = real; [guardPalettes, explosionBSheet] = was; recolouredSheets.clear();
    C('#180 no pixel keeps its old colour when the browser adds noise', Object.keys(worst).length === 3 && Object.values(worst).every((w) => w <= 3), JSON.stringify(worst)); }
  // #181 the parachute is drawn in sprite colour 13, which room 204 does not set: it keeps the colour of the room before
  { const real = document.createElement, was = [guardPalettes, assets.sheet, assets.atlas], snap = [snake.anim, snake.invulnTimer], seen = [], di = ctx.drawImage; guardPalettes = __A('guard-palettes.json'); document.createElement = () => __canvas(false);
    const count = (cv, f, c) => { let n = 0; for (let y = 0; y < 34; y++) for (let x = f.x; x < f.x + 32; x++) { const i = (y * cv.width + x) * 4, d = cv.data; if (d[i + 3] && Math.abs(d[i] - c[0]) + Math.abs(d[i + 1] - c[1]) + Math.abs(d[i + 2] - c[2]) < 6) n++; } return n; };
    const look = (c) => { let n = -1; ctx.drawImage = (cv, x) => { if (cv.data) n = count(cv, { x }, c); }; drawSnake(); ctx.drawImage = di; return n; };
    assets.sheet = __picture('snake.png'); assets.atlas = __A('snake.json'); snake.anim = ANIM_PARACHUTE; snake.invulnTimer = 0;
    setSprPal13(43); setSprPal13(204); seen.push(look([146, 109, 73])); setSprPal13(44); setSprPal13(45); seen.push(look([182, 146, 109]));
    gameState = 'play'; currentRoom = 45; openRadio(); closeRadio(); seen.push(look([0, 73, 182]));
    document.createElement = real; [guardPalettes, assets.sheet, assets.atlas] = was; [snake.anim, snake.invulnTimer] = snap; parachuteSheets.clear();
    C('#181 the parachute: brown after 43, lighter after 44, blue after the radio in 45', seen.join() === '145,145,145', seen.join()); }
  // #177 ChkGuardWater looks for tile 6Dh on the RIGHT (L of GetTileInXY); the waves 6Fh-76h must be on both sides
  { enter(107); const g = { x: 94, y: 68, dir: 'right', anim: 0, water: false }, at = (x) => { g.x = x; g.water = null; chkGuardWater(g); return tileAt((x - 4) >> 3, 8).toString(16) + ' ' + tileAt(((x - 4) >> 3) + 1, 8).toString(16) + ' ' + g.water; };
    C('#177 a guard stands in the water as soon as his right foot does (room 107)', at(90) === '61 61 false' && at(94) === '61 6d true' && at(100) === '6d 6d true', [90, 94, 100].map(at).join('; ')); }
  // Touching a camera: GuardSetAlarm draws the ! and takes the room's alert level, with the red alert music
  { enter(14); alertSign = null; const c = { x: 100, y: 100, dir: 1, life: 1, status: 0, wait: 99, moving: false, walk: { x: 100, y: 100 } }; cameras = [c];
    snake.x = 100; snake.y = 100; snake.invulnTimer = 9; tickCounter = 0; chkTouchEnemies(); cameraTick(); cameraTick();
    C('touching a camera: ! beside it, red music, the room decides red or not', alertSign && alertSign.x === 104 && alertSign.y === 72 && c.status === 2 && redAlertMusic && redAlertFlag === redAlertBit(14), JSON.stringify(alertSign)); cameras = []; alertSign = null; }
  // Walk start, measured frame by frame in a video of the original and in SetSprIdle/SetSprWalk2
  { enter(1); guards.length = 0; selectedWeapon = 0; snake.anim = ANIM_NORMAL; snake.controlMod = CONTROL_NORMAL; snake.x = 56; snake.y = 176; snake.dir = 'up'; normalControl();
    held.add('dir:up'); dirRecency.push('up'); const keys = []; for (let i = 0; i < 23; i++) { normalControl(); keys.push(playerSpriteKey()); }
    const run = (k, a, b) => keys.slice(a, b).every((q) => q === 'up-' + k);
    C('Snake keeps the standing frame for 4 iterations (8 ticks), then 6 (12) per walk frame', run('idle', 0, 4) && run('walk1', 4, 10) && run('walk2', 10, 16) && run('walk1', 16, 22), keys.join());
    { const a = snake.anim, p = snake.walkPhase; snake.anim = ANIM_LADDER; const k = [2, 0, 1].map((v) => { snake.walkPhase = v; return playerSpriteKey(); }); snake.anim = a; snake.walkPhase = p;
      C('ladder: the first step already changes the climbing frame', k.join() === 'ladder-1,ladder-2,ladder-1', k.join()); }
    held.clear(); dirRecency.length = 0; normalControl(); C('...and stops on the standing frame', playerSpriteKey() === 'up-idle'); }
  // Path points (ChkReachPoint): in a video of the original, room 2's guard shows X 71 72 73 73 74 at the point X = 72
  { enter(4); guards.length = 0; const walk = (path, x, y, dir, n) => { const g = makeGuard({ x, y, dir, path }); g.target = 1; headForPoint(g); guards.push(g); guard = g;
      snake.x = 20; snake.y = 180; const r = Math.random; Math.random = () => 0.1; const out = [];
      for (let i = 0; i < n; i++) { tickCounter = i * 2; updateGuardOne(g); out.push(g.x + ',' + g.y); if (!g.stepping) out.push('stood'); } Math.random = r; guards.length = 0; return out.join(' '); };
    const a = walk([[69, 48], [72, 48], [80, 48]], 69, 48, 'right', 6), b = walk([[75, 48], [72, 48], [72, 40]], 75, 48, 'left', 5);
    C('a guard walking right turns one pixel past the point, back on it, without standing', a === '70,48 71,48 72,48 73,48 73,48 74,48', a);
    C('a guard walking left turns on the point itself', b === '74,48 73,48 72,48 72,47 72,46', b); }
  // Room change: the screen is off and the game stands still while the room loads
  { enter(4); rooms.set(1, { image: null }); rooms.set(8, { image: null }); rooms.set(138, { image: null }); let t = 0; const load = (a, b) => { currentRoom = a; changeRoom(b); return roomLoadTicks; };
    C('room load: 26 ticks with the same tileset', load(4, 8) === 26, roomLoadTicks); C('room load: 64 ticks into tileset 4', roomTileset(138) !== roomTileset(8) ? load(8, 138) === ROOM_LOAD_TILESET[roomTileset(138)] : false, roomLoadTicks);
    C('room load times are whole iterations', [ROOM_LOAD_SAME, ...ROOM_LOAD_TILESET].every((v) => v % 2 === 0));
    const t0 = tickCounter, n = roomLoadTicks; for (let i = 0; i < n; i++) update(); C('no game logic runs while loading', tickCounter === t0 && roomLoadTicks === 0); }

  // #151 lift exits load open (AddDoorsData), so leaving a lift is silent; #150 walls stop Snake between floors
  { const lift = SND.elevatorDoor, E = __A('elevatorrooms.json'), bad = []; let entered = null, exits = 0, walls = 0;
    enterDoor = (d) => { entered = [d.dest, snake.x]; };
    for (const r of Object.keys(E).map(Number)) for (const y of [0x34, 0x74, 0xB4]) {
      enter(r); entered = null; snake.controlMod = CONTROL_ELEVATOR; snake.x = 104; snake.y = y;
      hold('right'); for (let i = 0; i < 160 && !entered; i++) { step(); if ((tickCounter & 1) === 0) { elevatorControl(); chkDoors(); } }
      const floor = E[r].floors.find((f) => f.playerY === y && f.room);
      if (floor) { exits++; if (!entered || entered[0] !== floor.room || entered[1] !== 232) bad.push([r, y, entered]); }
      else if (entered) bad.push([r, y, entered]);
      if ([240, 247, 248, 249, 250].includes(r) && !floor) { walls++; if (snake.x !== 128) bad.push([r, y, 'x=' + snake.x]); }
      if (sfx.includes(lift)) bad.push([r, y, 'sound']); }
    C('#151 every lift exit leads to its floor at X 232, without a sound', exits === 17 && !bad.length, exits + ' ' + JSON.stringify(bad));
    enter(240); snake.controlMod = CONTROL_ELEVATOR; snake.x = 104; snake.y = 0x74; hold('right'); for (let i = 0; i < 160; i++) { step(); elevatorControl(); }
    C('#150 room 240: a wall stops Snake at X 128 halfway up', walls === 11 && snake.x === 128, walls + ' x=' + snake.x); }

  // #19 room 29 (RadioRoom_029): Big Boss's gas-mask warning by auto-tune, then Schneider on request
  { const R = __A('radio.json'), p = __A('radiocalls.json')[29];
    C('#19 room 29 rings, auto-tunes to Big Boss (text 25), and Schneider answers with 26', R.callRooms.includes(29) && p[0].freq === 0x85 && p[0].autoTune && p[0].textId === 25 && p[1].freq === 0x79 && p[1].waitCall && p[1].textId === 26, JSON.stringify(p));
    C('#19 text 25 is the gas-mask warning', /GAS MASK/.test(JSON.stringify(textsData[25]))); }

  // #2 ?norec keeps the background recorder off
  { let streams = 0; MediaRecorder = class { static isTypeSupported() { return false; } start() {} }; canvas.captureStream = () => { streams++; return { getVideoTracks: () => [], getTracks: () => [] }; };
    location.search = '?norec'; initBugReporter(); C('#2 ?norec starts no recorder', bugReporterAvailable() && streams === 0 && !bugSlots); location.search = '';
    // The B clip has to fit GitHub's 10 MB video attachment limit, even for a full recording window.
    const opts = []; MediaRecorder = class { static isTypeSupported() { return false; } constructor(s, o) { opts.push(o); } start() {} };
    MediaStream = class {}; setInterval = () => 0; initBugReporter(); bugSlots = null;
    const bytes = opts.length === 1 ? (opts[0].videoBitsPerSecond + opts[0].audioBitsPerSecond) * BUG_WINDOW_MS / 8000 : Infinity;
    C('B report: a full window stays under 10 MB', bytes < 10e6, 'bytes=' + bytes); }

  // B report: submit saves the clip and opens a prefilled GitHub issue, with no request to any server
  { const saved = [], opened = [], fetched = [], realCreate = document.createElement, realFetch = fetch;
    document.createElement = () => { const a = mkEl(); a.click = () => saved.push(a.download); return a; };
    fetch = (u) => { fetched.push(u); return Promise.reject(new Error('no fetch')); };
    window.open = (u) => { opened.push(u); return {}; };
    const report = (desc) => {
      bugPending = { blob: {}, meta: { room: 29, previousRoom: 28, state: 'play', life: 20, maxLife: 24, class: 1, pos: { x: 10, y: 20 }, dir: 1,
        alert: true, when: '2026-12-29T10:11:12.345Z', version: APP_VERSION, build: APP_BUILD, url: 'http://x/?a=1&b=2#auto', ua: 'UA' } };
      submitBugReport(desc); return new URLFull(opened[opened.length - 1]); };
    const u = report('Door & wall #5 stuck'), body = u.searchParams.get('body');
    C('B report: opens the new-issue page of this repo', u.origin + u.pathname === 'https://github.com/southernsun/MetalGearJS/issues/new', u.href);
    C('B report: title carries the description and room', u.searchParams.get('title') === 'Bug: Door & wall #5 stuck (room 29)', u.searchParams.get('title'));
    C('B report: body carries description, state, version and URL', ['Door & wall #5 stuck', '| Room | 29 (from 28) |', 'play · ALERT', APP_VERSION + ' (' + APP_BUILD + ')', 'http://x/?a=1&b=2#auto'].every((s) => body.includes(s)), body);
    C('B report: the clip is saved under the name the issue asks for', saved[0] === 'clip-20261229-101112.webm' && body.includes(saved[0]), saved[0]);
    const long = report('\u{1F40D}'.repeat(2000));
    C('B report: a long emoji description still fits the URL limit', opened.length === 2 && long.href.length <= 8000 && long.searchParams.get('body').includes('| Browser | UA |'), 'len=' + long.href.length);
    C('B report: nothing is sent to a server', fetched.length === 0 && !bugPending);
    window.open = () => null; let href = null; const realToast = bugToast; bugToast = (m, k, h) => { href = h; };
    bugPending = { blob: {}, meta: { room: 1, previousRoom: 0, when: '2026-12-29T10:11:12.345Z' } }; submitBugReport('');
    C('B report: a blocked tab still offers the link', String(href).includes('/issues/new?'), String(href));
    bugToast = realToast; document.createElement = realCreate; fetch = realFetch; }

  // #21 the alerted guard's waits are iterations
  enter(4); { const g = guards[0]; alertMode = true; roomAlert = 4; enterAlert(g); alertRespawnTimer = 0; g.alertWait = 0x14;
    const n = ticksWhile(() => g.status === 'waitalert', () => updateGuardOne(g));
    C('#21 the 14h wait before the chase lasts 40 ticks', n >= 39 && n <= 40, 'n=' + n); }

  // #57 / #58 / stun
  enter(4); { const g = guards[0]; tickCounter = 1; raiseAlarm(4, false, null, g); enterAlert(g); const n = ticksWhile(() => alertSign, () => chkEraseAlertSign());
    C('#57 the ! sign lasts 10h iterations = 32 ticks', n >= 31 && n <= 32, 'n=' + n); }
  enter(4); { const g = guards[0]; let last = (g.spr & 1), at = []; for (let i = 1; i <= 70; i++) { step(); if ((tickCounter & 1) === 0) updateGuardOne(g); if ((g.spr & 1) !== last) { at.push(i); last = (g.spr & 1); } }
    C('#58 a patrol guard swaps walk frames every 8 iterations = 16 ticks', at.length >= 3 && at[1] - at[0] === 16 && at[2] - at[1] === 16, at.join()); }
  enter(4); { const g = guards[0], y0 = g.y; g.stunnedCnt = GUARD_STUN_TICKS; let top = y0;
    const n = ticksWhile(() => g.stunnedCnt > 0, () => { updateGuardOne(g); top = Math.min(top, g.y); });
    C('a punched guard is stunned for 40h iterations = 128 ticks, bouncing up 8 px and back', n >= 127 && n <= 128 && top === y0 - 8 && g.y === y0, n + ' ' + (y0 - top)); }
  enter(4); { snake.x = 0x60; snake.y = 0x60; guards.length = 0; guard = null; assets.collision = { width: 32, height: 24, solid: new Array(768).fill(0), tiles: new Array(768).fill(0) };
    hold('right'); let last = snake.walkPhase, at = []; for (let i = 1; i <= 50; i++) { step(); if ((tickCounter & 1) === 0) normalControl(); if (snake.walkPhase !== last) { at.push(i); last = snake.walkPhase; } }
    C('Snake swaps walk frames every 6 iterations = 12 ticks (SetSprWalk2)', at[1] - at[0] === 12 && at[2] - at[1] === 12, at.join()); }

  // #22 only reinforcement kills spend the budget
  enter(4); { numRespawnGuards = 3; killGuard(guards[0]); const a = numRespawnGuards;
    guards[0].id = ID_GUARD_ALERT; killGuard(guards[0]); C('#22 a patrol guard costs nothing, a reinforcement 1', a === 3 && numRespawnGuards === 2, a + ',' + numRespawnGuards); numRespawnGuards = 0; }

  // #23 a camera waits R>>1; R counts to 127 (bit 7 never changes), so 1..63
  { const waits = [0, 0.004, 0.999].map((r) => { Math.random = () => r; const c = { moving: true, path: [{ x: 5, y: 5 }, { x: 9, y: 5 }], x: 5, y: 5 }; c.walk = camWalker(c); camPatrol(c); return c.wait; });
    Math.random = () => 0.5; C('#23 camera wait is 1..63', waits.join() === '1,1,63', waits.join()); }

  // #33 / #48 per-actor tables (idxActorLife, ActorTouchDamage)
  enter(150); C('#33 the four suppressor guards have life 4 and touch damage 4', guards.length === 4 && guards.every((g) => g.life === 4 && g.touchDmg === 4), guards.map((g) => g.life + '/' + g.touchDmg).join());
  C('#48 a guard bullet does 8 and a slow guard 2', actorTouchDmg(ID_GUARD_BULLET) === 8 && actorTouchDmg(ID_GUARD_SLOW) === 2);

  // #85 arriving with left held faces right, and the other way round
  { const f = (h) => { enter(240); gameState = 'elevator'; elevatorStatus = 1; snake.dir = 'up'; tickCounter = 0; hold(h); elevatorTick(); return snake.dir; };
    const got = [f('left'), f('right'), f(null)].join(); C('#85 floor reached: held left -> right, right -> left, none -> unchanged', got === 'right,left,up', got); }

  // #86 capture fades the music
  { const fades = [], real = musicTo; musicTo = (id) => { fades.push(id); }; enter(4); fades.length = 0; let alertStops = 0; const rs = stopAlarm; stopAlarm = () => { alertStops++; }; gameState = 'capture'; captureStatus = 5; captureTimer = 1; tickCounter = 0; captureTick(); captureTick();
    C('#86 CaptureSetup fades the music and leaves the alert alone', captureStatus === 6 && fades.join() === '92' && alertStops === 0, fades + '/' + alertStops); musicTo = real; stopAlarm = rs; }

  // #92 ChkDogNearPlayer boxes
  { snake.x = 100; snake.y = 100; const near = (d, x, y) => dogNearPlayer({ dir: d, x, y });
    C('#92 dog moving left/right: |dY| < 30h and X within 20h', near(3, 120, 147) && !near(3, 120, 148) && !near(3, 133, 100) && near(3, 132, 100));
    C('#92 dog moving up/down: |dX| < 30h and Y within 18h', near(1, 147, 120) && !near(1, 148, 120) && !near(1, 100, 125) && near(1, 100, 124)); }

  // #93 RoomsNoAlert (Banks0123.asm:1756)
  C('#93 rooms 129 and 143 are alert-free; 17 rooms in all', NO_ALERT_ROOMS.has(129) && NO_ALERT_ROOMS.has(143) && NO_ALERT_ROOMS.size === 17);

  // #126 a punch 1 px short of a wall still sounds
  { enter(4); guards.length = 0; guard = null; const solid = new Array(768).fill(0); for (let y = 0; y < 24; y++) solid[y * 32 + 20] = 1;
    assets.collision = { width: 32, height: 24, solid, tiles: new Array(768).fill(0) };
    snake.x = 100; snake.y = 100; hold('right'); for (let i = 0; i < 90; i++) { step(); normalControl(); }
    const x = snake.x; sfx.length = 0; punchQueued = true; step(); normalControl();
    C('#126 punching the wall Snake is standing against plays SFX 9', sfx.includes(9) && snake.controlMod === CONTROL_PUNCH, 'x=' + x);
    snake.controlMod = CONTROL_NORMAL; snake.x = 60; sfx.length = 0; punchQueued = true; step(); normalControl();
    C('#126 punching air is silent', sfx.length === 0); }

  // #138 a door that starts open changes no collision; one opened during the visit clears its block
  { const solidUnder = (n) => { enter(n); rebuildCollision(); return effSolid.every((v, i) => (v !== 0) === (assets.collision.solid[i] !== 0) || activeDoors.some((d) => !d.open)); };
    const rooms = Object.keys(doorsData).map(Number).filter((n) => doorsData[n].every((d) => d.open)); const bad = rooms.filter((n) => !solidUnder(n));
    C('#138 in every room with only open doors the map is untouched', rooms.length > 20 && !bad.length, rooms.length + ' rooms; bad: ' + bad); }

  // ...and every doorway can still be walked back into: flood from the arrival point with the real probes
  { const bad = []; let n = 0;
    for (const r of Object.keys(doorsData).map(Number)) {
      if (r >= 240 || r === 204) continue;       // elevator rooms: #17 above; 204 is the ROM's unused "(?!)" room (arrival Y 248, off-screen)
      enter(r); for (const d of activeDoors) if (d.type < 7) { d.open = true; d.startedOpen = true; } rebuildCollision();
      for (const d of activeDoors) { if (d.type > 5 || d.id === 0x40 || d.id === 0x6C) continue;
        const p = PLAYER_IN_DOOR_DAT[d.type - 1]; const X = (d.x + p[1]) & 0xFF, Y = (d.y + p[0]) & 0xFF; n++;
        const seen = new Set([X + ',' + Y]), q = [[X, Y]]; let hit = false;
        while (q.length && !hit && seen.size < 9000) { const [x, y] = q.shift(); if (pointInRect(d.enterRect, x, y)) { hit = true; break; }
          for (const k in DELTA) { const nx = x + DELTA[k].dx, ny = y + DELTA[k].dy, key = nx + ',' + ny; if (nx < 0 || ny < 0 || nx > 255 || ny > 191 || seen.has(key) || blocked(nx, ny, k, true)) continue; seen.add(key); q.push([nx, ny]); } }
        if (!hit) bad.push(r + ':' + d.id + '(t' + d.type + ')'); } }
    C('#138 every doorway that is already open can be walked into', n > 150 && !bad.length, n + ' doors; blocked: ' + bad.join(' ')); }

  // #138 parked lorries: walking at them from every side never puts Snake inside a solid body cell
  for (const [room, trucks] of [[5, [[4, 4], [12, 8], [20, 4]]], [7, [[4, 12], [8, 8], [12, 8]]], [9, [[4, 8], [20, 8]]], [64, [[4, 8], [8, 8]]], [65, [[24, 8]]], [104, [[8, 3], [16, 3]]]]) {
    let bad = '', bumps = 0;
    for (const [tx, ty] of trucks) for (const [d, x, y] of [['right', tx * 8 - 14, ty * 8 + 20], ['left', tx * 8 + 46, ty * 8 + 20], ['down', tx * 8 + 16, ty * 8 - 14], ['up', tx * 8 + 16, ty * 8 + 44]]) {
      enter(room); guards.length = 0; guard = null; const c = assets.collision;
      const solid = () => c.solid[(snake.y >> 3) * 32 + (snake.x >> 3)] !== 0;
      snake.x = x; snake.y = y; if (y < 0 || solid() || !freeAt(x, y)) continue;
      hold(d); for (let i = 0; i < 60 && currentRoom === room && gameState === 'play'; i++) { step(); if ((tickCounter & 1) === 0) normalControl(); if (solid()) { bad += d + '@' + snake.x + ',' + snake.y + ' '; break; } }
      if (Math.abs(snake.x - x) + Math.abs(snake.y - y) < 60) bumps++;
    }
    C('#138 room ' + room + ': the lorry bodies stop Snake', !bad && bumps > 0, bad || bumps + ' approaches stopped');
  }
})();`;
vm.createContext(sandbox);
const src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '');
try { vm.runInContext(src + test, sandbox, { filename: 'game.js+test' }); }
catch (e) { console.log('HARNESS ERROR: ' + e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; }
let ok = 0;
for (const [n, c, x] of results) { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x != null ? '  [' + x + ']' : ''}`); if (c) ok++; }
console.log(`regressions.headless: ${ok}/${results.length} checks passed`);
if (ok !== results.length || !results.length) process.exitCode = 1;
