// Headless verification for the checkpoint / continue flow (logic/checkpoints.asm):
// ChkSaveGameStatus arms a checkpoint only on a (Room, PreviousRoom) pair in SaveStatRooms (and
// never once MetalGear_KO); StoreGameStat snapshots the full progress; RestoreGameStat rolls the
// whole game state back to that snapshot on death — so items/doors/rank gained since are LOST.
// Run: node web/checkpoints.headless.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const recCtx = new Proxy({ fillStyle: 0, strokeStyle: 0, lineWidth: 1 }, {
  get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => (t[k] = v, true),
});
const el = () => ({ getContext: () => recCtx, addEventListener(){}, classList:{add(){},remove(){},toggle(){}}, style:{}, blur(){}, focus(){}, select(){}, append(){}, setAttribute(){}, querySelectorAll: () => [], toDataURL: () => 'data:,', width:0, height:0 });
const sandbox = {
  console, Math, Date, JSON, Set, Map, Array, Object, URLSearchParams, isNaN, parseInt, parseFloat,
  requestAnimationFrame: () => 0,
  document: { getElementById: (id) => (sandbox.els[id] = sandbox.els[id] || el()), createElement: () => el(), addEventListener(){} }, els: {},
  setTimeout: () => 0, clearTimeout() {}, keys: [], store: {},
  localStorage: { getItem: (k) => (k in sandbox.store ? sandbox.store[k] : null), setItem: (k, v) => { sandbox.store[k] = String(v); } },
  window: { addEventListener(t, f){ if (t === 'keydown') sandbox.keys.push(f); }, AudioContext: undefined, webkitAudioContext: undefined },
  location: { search: '', hash: '', href: '' },
  fetch: () => Promise.reject(new Error('no fetch')),
  Image: class { set src(_) {} },
  performance: { now: () => 0 },
};
sandbox.globalThis = sandbox;

let src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '\n');
const results = [];
sandbox.__check = (name, cond, extra='') => results.push({ name, ok: !!cond, extra });

const test = `
;(function(){
  const C = () => ({ width:32, height:24, solid:new Array(32*24).fill(0), tiles:new Array(32*24).fill(0) });
  // minimal rooms so setRoom (called by restoreProgress) succeeds without actor data
  actorsData = null; guardsData = {}; doorsData = {}; itemsData = {};
  for (const n of [121, 64, 11]) rooms.set(n, { img:null, collision:C() });
  manifest = { start: 121 };
  gameState = 'play';

  // --- ChkSaveGameStatus: arms ONLY on a SaveStatRooms pair ----------------------------------
  checkpointSnapshot = null; pendingCheckpoint = false; mgDestroyed = false;
  previousRoom = 0; chkSaveGameStatus(121);
  __check('a non-checkpoint pair (121,0 is one) arms it', pendingCheckpoint === true);

  pendingCheckpoint = false;
  previousRoom = 5; chkSaveGameStatus(121);     // 121,5 is NOT in the table
  __check('a non-listed pair does not arm', pendingCheckpoint === false);

  pendingCheckpoint = false;
  previousRoom = 11; chkSaveGameStatus(64);     // 64,11 = "Exit to desert from building 1"
  __check('a listed pair (64,11) arms', pendingCheckpoint === true);

  // --- MetalGear_KO: no checkpoints once the base is doomed -----------------------------------
  pendingCheckpoint = false; mgDestroyed = true;
  previousRoom = 11; chkSaveGameStatus(64);
  __check('mgDestroyed (MetalGear_KO) blocks new checkpoints', pendingCheckpoint === false);
  mgDestroyed = false;

  // --- StoreGameStat: takePendingCheckpoint snapshots, then clears the latch -------------------
  currentRoom = 121; snake.x = 0xC0; snake.y = 0xB8; snake.dir = 'up';
  snake.class = 2; snake.maxLife = RANK_MAX_LIFE[2]; snake.life = 20;   // #36: checkpoint at PARTIAL life (20/32)
  weapons.clear(); weapons.set(HAND_GUN, 0x10);
  items.clear(); openedDoorIds.clear(); weaponsTaken.clear(); itemsTaken.clear();
  previousRoom = 0; pendingCheckpoint = true;
  takePendingCheckpoint();
  __check('StoreGameStat takes the snapshot and clears the latch',
    checkpointSnapshot && pendingCheckpoint === false && checkpointSnapshot.room === 121);
  takePendingCheckpoint();    // a second call with nothing pending is a no-op
  __check('takePendingCheckpoint is a no-op when nothing is armed', checkpointSnapshot.room === 121);

  // --- progress made AFTER the checkpoint --------------------------------------------------
  currentRoom = 64; previousRoom = 11;
  snake.class = 4; snake.maxLife = RANK_MAX_LIFE[4]; snake.life = 4;
  weapons.set(HAND_GUN, 0x40); weapons.set(ROCKET_LAUNCHER, 0x05);
  openedDoorIds.add(0x0B); itemsTaken.add(99);

  // --- RestoreGameStat: death rolls EVERYTHING back to the checkpoint ----------------------
  poisoned = true; escaped = false;
  restart();
  __check('death returns to the checkpoint room', currentRoom === 121, 'room='+currentRoom);
  __check('death restores the checkpoint position', snake.x === 0xC0 && snake.y === 0xB8);
  __check('death rolls back rank (class 4 -> 2)', snake.class === 2, 'class='+snake.class);
  __check('death restores the checkpoint-time life, NOT a full refill (20/32) (#36)',
    snake.life === 20 && snake.maxLife === RANK_MAX_LIFE[2]);
  __check('death rolls back ammo gained since the checkpoint', weapons.get(HAND_GUN) === 0x10);
  __check('weapons picked up since the checkpoint are LOST', !weapons.has(ROCKET_LAUNCHER));
  __check('doors opened since the checkpoint are LOST', !openedDoorIds.has(0x0B));
  __check('items taken since the checkpoint are LOST', !itemsTaken.has(99));
  __check('the continue clears Poisoned (DamageDelayTimer=0)', poisoned === false);
  __check('the continue resumes play', gameState === 'play');

  // --- no checkpoint yet: the legacy fallback respawns keeping inventory --------------------
  checkpointSnapshot = null; introCheckpoint = { x: 0x40, y: 0x50 };
  snake.class = 3; weapons.clear(); weapons.set(HAND_GUN, 0x22);
  restart();
  __check('with no checkpoint it falls back to the intro landing', currentRoom === 121 && snake.x === 0x40);
  __check('the fallback keeps the current inventory', weapons.get(HAND_GUN) === 0x22 && snake.class === 3);

  // #35: DeadLogic end -> GS_GameOver (GAME OVER / CONTINUE C) -> continue (C) or RebootGame to title
  currentRoom = 121; snake.x = 0xC0; snake.y = 0xB8; previousRoom = 0; pendingCheckpoint = true;
  takePendingCheckpoint();                              // a checkpoint to continue back to
  gameState = 'dead'; deadTimer = 1; continueArmed = false;
  update();
  __check('#35 the dead-timer expiry shows the GAME OVER screen', gameState === 'gameover');
  { const key = (k) => { let stop = false; const e = { key: k, preventDefault(){}, stopImmediatePropagation(){ stop = true; } }; for (const f of keys) { if (stop) break; f(e); } };
    key('F5'); __check('#175 F5 on GAME OVER is left to the browser', !continueArmed); key('c'); __check('#175 C continues', continueArmed); }
  gameOverTimer = 0; update();                          // continue from the checkpoint
  __check('#35 GAME OVER + C continues from the checkpoint', gameState === 'play' && currentRoom === 121);
  gameState = 'gameover'; gameOverTimer = 0; continueArmed = false;
  const playing = soundPlaying; soundPlaying = () => 0x44; update();
  __check('GAME OVER stays as long as its music plays', gameState === 'gameover'); soundPlaying = playing; update();   // no key -> reboot to title
  __check('#35 GAME OVER without a key reboots to the title', gameState === 'title');

  // ===== The checkpoint must carry the CONTROL MODE (#125) =====
  // GameDataAreas (logic/checkpoints.asm:114-126) copies "Room" then "PlayerControlMod", so the
  // mode is part of StoreGameStat/RestoreGameStat. Most SaveStatRooms pairs land in an ELEVATOR
  // room, and restoring as a plain walker there means no X clamp and free movement through the shaft.
  __check('#125 SaveStatRooms really do target elevator rooms',
    ['240,3','241,15','247,109','250,115'].every((k) => SAVE_STAT_ROOMS.has(k)));
  currentRoom = 240; snake.controlMod = CONTROL_ELEVATOR; snake.anim = ANIM_NORMAL;
  snake.x = 0xD8; snake.y = 0xB4;
  elevatorY = 0xB8; elevatorX = 0x70; elevatorLimitUp = 0x38; elevatorLimitDown = 0xB8;
  const snap = serializeProgress();
  __check('#125 the snapshot carries the control mode', snap.controlMod === CONTROL_ELEVATOR);
  __check('#125 ...and the cabin state that goes with it',
    snap.elev && snap.elev.y === 0xB8 && snap.elev.up === 0x38 && snap.elev.down === 0xB8);
  // Simulate the death/continue round trip.
  snake.controlMod = CONTROL_NORMAL; snake.anim = ANIM_NORMAL;
  elevatorY = 0; elevatorLimitUp = 0; elevatorLimitDown = 0;
  restoreProgress(snap);
  __check('#125 continuing restores ELEVATOR mode, not a free walk',
    snake.controlMod === CONTROL_ELEVATOR, 'mode=' + snake.controlMod);
  __check('#125 the cabin and its limits come back too',
    elevatorY === 0xB8 && elevatorLimitUp === 0x38 && elevatorLimitDown === 0xB8);
  // The mode is what enforces the shaft: ElevatorCtrl walks horizontally with the X 104..243 clamp.
  // (The clamp applies to a MOVE, so hold a direction rather than just teleporting him.)
  assets.collision = { width: 32, height: 24, solid: new Array(32*24).fill(0), tiles: new Array(32*24).fill(0) };
  snake.x = 120; held.add('dir:left'); pushRecency('left');
  for (let k = 0; k < 60; k++) elevatorControl();
  __check('#125 elevator mode holds Snake inside the cabin (X clamped at 104, no walking out)',
    snake.x === 104, 'x=' + snake.x);
  held.clear();
  // A non-elevator checkpoint still restores a plain walk.
  currentRoom = 8; snake.controlMod = CONTROL_NORMAL; snake.x = 100; snake.y = 100;
  const snap2 = serializeProgress();
  __check('#125 a normal-room snapshot carries no elevator state', snap2.elev === null);
  snake.controlMod = CONTROL_ELEVATOR;
  restoreProgress(snap2);
  __check('#125 ...and restores a plain walk', snake.controlMod === CONTROL_NORMAL);
  // Backward compatibility: a pre-#125 snapshot has neither field.
  const old = serializeProgress(); delete old.controlMod; delete old.anim; delete old.elev;
  snake.controlMod = CONTROL_ELEVATOR;
  restoreProgress(old);
  __check('#125 an older snapshot still loads (falls back to a walk)',
    snake.controlMod === CONTROL_NORMAL && snake.anim === ANIM_NORMAL);

  // #139: RescuedArray sits inside the GameDataArea block StoreGameStat copies, so the rescued
  // prisoners survive a continue. (They reappeared, letting rank be farmed by dying.)
  currentRoom = 8; snake.controlMod = CONTROL_NORMAL; snake.x = 100; snake.y = 100;
  rescuedRooms.clear(); rescuedRooms.add(1); rescuedRooms.add(193);
  const snapR = serializeProgress();
  rescuedRooms.add(57); rescuedRooms.delete(1);           // progress after the checkpoint
  restoreProgress(snapR);
  __check('#139 the snapshot carries the rescued prisoners', Array.isArray(snapR.rescued) && snapR.rescued.length === 2);
  __check('#139 a continue restores exactly the checkpoint-time rescues',
    rescuedRooms.has(1) && rescuedRooms.has(193) && !rescuedRooms.has(57), [...rescuedRooms].join(','));
  const oldR = serializeProgress(); delete oldR.rescued; rescuedRooms.add(5);
  restoreProgress(oldR);
  __check('#139 a pre-#139 snapshot restores with no rescues (no crash)', rescuedRooms.size === 0);
  rescuedRooms.clear();
  // Latches whose ROM bytes are inside the StoreGameStat blocks roll back with a continue and
  // survive a SAVE/LOAD: EquipBagTaken, MachGunStatus/ShotGunnerStat speech bits, DoorBuild2LockedF,
  // OpenBigBossDoor, JeniRocketF, JeniOpenDoorF.
  currentRoom = 8; snake.controlMod = CONTROL_NORMAL; snake.x = 100; snake.y = 100;
  equipBagTaken = true; mgkSpeechDone = true; sgSpeechDone = false; doorBuild2Open = false;
  openBigBossDoor = false; jeniRocket = true; jeniOpenDoor = false;
  const snapL = serializeProgress();
  equipBagTaken = false; mgkSpeechDone = false; sgSpeechDone = true; doorBuild2Open = true;
  openBigBossDoor = true; jeniRocket = false; jeniOpenDoor = true;          // progress after the checkpoint
  restoreProgress(snapL);
  __check('a continue restores the capture-scene latch (EquipBagTaken)', equipBagTaken === true);
  __check('...the boss speech bits (MachGunStatus / ShotGunnerStat)', mgkSpeechDone === true && sgSpeechDone === false);
  __check('...and rolls back post-checkpoint door/rocket flags',
    doorBuild2Open === false && openBigBossDoor === false && jeniRocket === true && jeniOpenDoor === false);
  equipBagTaken = false; mgkSpeechDone = false; jeniRocket = false;
  // #169 whatever is stored has to come back: change every value of a snapshot, restore it, store it again.
  { const s0 = serializeProgress(), skip = new Set(['room', 'x', 'y', 'dir', 'anim', 'controlMod', 'elev', 'checkpoint', 'class']), s1 = {};
    for (const [k, v] of Object.entries(s0)) s1[k] = skip.has(k) ? v : typeof v === 'boolean' ? !v : typeof v === 'number' ? v + 1 : ['weapons', 'items'].includes(k) ? [[7, 3]] : k === 'exitedLorry' ? v.map((x) => !x) : Array.isArray(v) ? [3] : v;
    restoreVars(s1); const s2 = serializeProgress(), lost = Object.keys(s1).filter((k) => k !== 'previousRoom' && JSON.stringify(s1[k]) !== JSON.stringify(s2[k]));
    __check('#169 every value of a checkpoint is put back', lost.length === 0, lost.join()); restoreVars(s0); }
  // #169 the checkpoint is stored when the room is set up (InitRoom2), not after the first step in it
  pendingCheckpoint = true; checkpointSnapshot = null; roomEntryInitPending = true; snake.x = 77; flushRoomEntryInit();
  __check('#169 the checkpoint holds the place where he came in', !pendingCheckpoint && checkpointSnapshot.x === 77);
  // #170 SAVE and LOAD, with the keys a player presses (every listener gets them): the E of SAVE must not open a menu.
  draw = () => {}; running = true; gameState = 'play'; textBox = null; mgDestroyed = false; roomEntryInitPending = false;
  const press = (k) => { let stop = false; const e = { key: k, preventDefault(){}, stopImmediatePropagation(){ stop = true; } }; for (const f of keys) { if (stop) break; f(e); } };
  const word = (w) => { press('p'); for (const c of w) press(c); const st = gameState; press('p'); return st; };
  setRoom(121); snake.class = 2; snake.x = 88; const during = word('save');
  __check('#170 typing SAVE while paused opens no menu, but the saved games', during === 'play' && gameState === 'play' && savesOpen && paused, during);
  const xOpen = snake.x; press('e'); press('p'); press('ArrowLeft');
  __check('#171 no key reaches the game while the saved games are open', gameState === 'play' && paused && savesOpen && !held.size);
  press('Escape'); press('Escape'); __check('#171 Esc goes back to the choice and then to the game', !savesOpen && !paused);
  // #178 [ stops the game, wherever it is, and gives the choice; [ again goes on with the same game, with its sound
  { const ev = (o) => { let stop = false; const e = { preventDefault(){}, stopImmediatePropagation(){ stop = true; }, ...o }; for (const f of keys) { if (stop) break; f(e); } }, was = gameState, got = [], ctxWas = audioCtx, snd = [], rm = restoreMusic, sc = soundChk;
    for (const st of ['title', 'gameover', 'ending', 'intro', 'menu', 'text', 'radio', 'binoculars', 'dead', 'play']) { gameState = st; paused = false; press('['); if (!savesOpen || !paused || savesView !== 'menu' || gameState !== st) got.push(st + ' open'); press('['); if (savesOpen || paused || gameState !== st) got.push(st + ' close'); }
    __check('#178 [ opens the choice and closes it again, everywhere', got.length === 0, got.join()); gameState = 'play';
    ev({ key: '[', ctrlKey: true, altKey: true }); const altgr = savesOpen; press('['); ev({ key: '\u00fc', code: 'BracketLeft' }); const place = savesOpen; press('['); ev({ key: '[', code: 'BracketLeft', metaKey: true }); ev({ key: '[', code: 'BracketLeft', ctrlKey: true });
    __check('#178 AltGr and the key right of P work too; Ctrl or Cmd with [ stays with the browser', altgr && place && !savesOpen);
    audioCtx = { state: 'running', suspend: () => { snd.push('off'); return Promise.resolve(); }, resume: () => { snd.push('on'); return Promise.resolve(); } }; restoreMusic = () => snd.push('music'); soundChk = (n) => snd.push(n);
    press('['); press('['); __check('#178 the sound stops and comes back', snd.join() === 'off,on' && !pauseMuted, snd.join()); snd.length = 0;
    press('p'); snd.length = 0; press('['); press('['); __check('#178 ... also when P had paused the game, music included', snd.join() === 'off,music,on' && !paused && !pauseMuted, snd.join()); snd.length = 0;
    word('load'); const v = savesView, played = snd.filter((n) => n === MUS.pause).length; press('['); __check('#178 typing LOAD: the list to load from, the music is back and the pause sound plays once', v === 'load' && played === 1 && snd.includes('music') && !paused && !pauseMuted, v + ' ' + snd.join());
    audioCtx = ctxWas; restoreMusic = rm; soundChk = sc; gameState = was; }
  // #175 the F-keys are the browser's: no listener of the game may see one or keep the browser from using it, wherever he is
  { const seen = []; const was = [gameState, paused, devShowRoom];
    for (const st of ['title', 'gameover', 'ending', 'intro', 'menu', 'text', 'radio', 'binoculars', 'play']) for (const p of [false, true]) for (let n = 1; n <= 12; n++) {
      gameState = st; paused = p; let stop = false; const e = { key: 'F' + n, preventDefault(){ seen.push(st + ' F' + n); }, stopImmediatePropagation(){ stop = true; } }; for (const f of keys) { if (stop) break; f(e); }
      if (gameState !== st || paused !== p || savesOpen) seen.push(st + ' F' + n + ' did something'); }
    __check('#175 no F-key does anything in the game', seen.length === 0, seen.slice(0, 5).join()); [gameState, paused, devShowRoom] = was; }
  // #176 pausing works in play only (Playing reads F1, GameMode 0), and going on always
  { const was = gameState, got = []; for (const st of ['title', 'gameover', 'ending', 'intro', 'menu', 'text', 'radio', 'binoculars', 'dead', 'play']) { gameState = st; paused = false; togglePause(); if (paused) got.push(st); paused = false; }
    __check('#176 no pause on the start screen or anywhere but in play', got.join() === 'play', got.join());
    gameState = 'play'; demoActive = true; togglePause(); __check('#176 no pause in the demo', !paused); demoActive = false; paused = false;
    gameState = 'play'; paused = true; gameState = 'text'; togglePause(); __check('#176 going on always works', !paused); gameState = was; }
  // #171 more than one saved game
  for (const k of Object.keys(store)) delete store[k];
  __check('#171 no saved games at first', savedGames().length === 0 && loadGame(1) === false);
  setRoom(121); snake.class = 2; snake.x = 88; const okA = saveGame('Shore');
  setRoom(64); snake.class = 1; snake.x = 40; const okB = saveGame('');
  const id = (n) => (savedGames().find((e) => e.name === n) || {}).id;
  __check('#171 two saves stand next to each other', okA && okB && savedGames().length === 2 && id('Shore') !== id('Game 1'), savedGames().map((e) => e.name).join());
  checkpointSnapshot = { room: 11 }; alertMode = true; textBox = { x: 1 }; loadGame(id('Shore'));
  __check('#170 loading brings the room, place and rank back', currentRoom === 121 && snake.class === 2 && snake.x === 88 && gameState === 'play');
  __check('#171 nothing of the running game stays (alarm, text)', !alertMode && !textBox);
  __check('#170 after loading a continue goes back to the loaded game', checkpointSnapshot.room === 121);
  loadGame(id('Game 1')); __check('#171 the other save has its own state', currentRoom === 64 && snake.class === 1 && snake.x === 40);
  snake.x = 44; saveGame('', id('Shore')); loadGame(id('Shore'));
  __check('#171 saving over one replaces only that one and keeps its name', savedGames().length === 2 && currentRoom === 64 && snake.x === 44);
  gameState = 'title'; titlePhase = 'gate'; const no = saveGame('x'); loadGame(id('Shore'));
  __check('#171 loading works on the title, saving does not', no === false && gameState === 'play' && currentRoom === 64);
  demoActive = true; const demo = saveGame('x'); demoActive = false; mgBlast = 5; const blast = saveGame('x'); mgBlast = null;
  __check('#171 no saving in a demo or while Metal Gear explodes', !demo && !blast);
  deleteSave(id('Shore')); __check('#171 deleting takes one away', savedGames().length === 1 && savedGames()[0].name === 'Game 1');
  // the last checkpoint is kept too; the start of a new game does not wipe it
  setRoom(64); previousRoom = 11; pendingCheckpoint = true; takePendingCheckpoint();
  setRoom(121); pendingCheckpoint = true; takePendingCheckpoint();
  __check('#171 the last checkpoint is stored, on top, once', savedGames().length === 2 && savedGames()[0].auto && savedGames()[0].s.room === 64);
  const full = localStorage.setItem; localStorage.setItem = () => { throw new Error('full'); };
  __check('#171 a browser that stores nothing: saving says no, a checkpoint does not crash', saveGame('x') === false && (pendingCheckpoint = true, setRoom(64), takePendingCheckpoint(), checkpointSnapshot.room === 64)); localStorage.setItem = full;
  delete store['metalgear.saves']; store['metalgear.save'] = JSON.stringify(serializeProgress());
  __check('#171 the one save of older versions is still there', savedGames().length === 1 && loadGame(savedGames()[0].id) && saveGame('new') && savedGames().length === 2);
  maxAmmoCheat = false; const m = word('intruder'); __check('#170 the R of INTRUDER does not open the radio', maxAmmoCheat && m === 'play', m);
})();
`;

vm.createContext(sandbox);
try { vm.runInContext(src + test, sandbox, { filename: 'game.js+test' }); }
catch (e) { console.error('HARNESS ERROR:', e); process.exit(2); }

// #169 a flag that is stored but never set by the game itself (card7Taken) is a flag the tests set for it
{ const code = src.replace(/\/\/.*/g, ''), at = code.indexOf('function serializeProgress'), body = code.slice(at, code.indexOf('\n}', at));
  const flags = [...new Set(body.match(/\b[a-z]\w*\b/g))].filter((n) => new RegExp('\\b(let|var)\\b[^;\\n]*\\b' + n + '\\s*=\\s*(true|false)').test(code));
  const never = flags.filter((n) => ![...code.matchAll(new RegExp('(?<![.\\w])' + n + '\\s*=(?!=)\\s*([^;,\\n]+)', 'g'))].some((m) => !/^(false|s\.|!!s\.)/.test(m[1])));
  results.push({ name: '#169 every stored flag is set somewhere in the game', ok: flags.length > 20 && !never.length, extra: flags.length + ' flags; never: ' + never.join() }); }

let pass = 0;
for (const r of results) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  ['+r.extra+']' : '')); if (r.ok) pass++; }
console.log(`\ncheckpoints.headless: ${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
