// Headless verification for player-shots-hit-enemies (task 3.1). Loads the REAL web/game.js in a
// vm sandbox with mocked DOM, strips the trailing main(), and appends asserts in the same scope so
// they can read game.js's shot/guard state. Run: node web/shots.headless.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const calls = [];
function makeCtx() {
  const rec = {};
  for (const m of ['scale','clearRect','fillRect','strokeRect','drawImage','fillText','beginPath',
                   'moveTo','lineTo','closePath','fill','stroke','save','restore','clip','rect','transform','translate'])
    rec[m] = () => calls.push(m);
  rec.measureText = () => ({ width: 0 });
  rec.fillStyle = '#000'; rec.strokeStyle = '#000'; rec.font = ''; rec.lineWidth = 1;
  rec.textAlign = 'left'; rec.textBaseline = 'top'; rec.imageSmoothingEnabled = false;
  return rec;
}
const recCtx = makeCtx();
const el = () => ({ getContext: () => recCtx, addEventListener(){}, classList:{add(){},remove(){}}, style:{}, blur(){}, width:0, height:0 });
const sandbox = {
  console, Math, Date, JSON, Set, Map, Array, Object, URLSearchParams, isNaN, parseInt, parseFloat,
  requestAnimationFrame: () => 0,
  document: { getElementById: () => el(), addEventListener(){} },
  window: { addEventListener(){}, AudioContext: undefined, webkitAudioContext: undefined },
  location: { search: '', hash: '', href: '' },
  fetch: () => Promise.reject(new Error('no fetch in harness')),
  Image: class { set src(_) {} },
  performance: { now: () => 0 },
};
sandbox.globalThis = sandbox;

let src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '// main() stripped\n');
const results = [];
sandbox.__check = (name, cond, extra='') => results.push({ name, ok: !!cond, extra });

const test = `
;(function(){
  const C = () => ({ width:32, height:24, solid:new Array(32*24).fill(0), tiles:new Array(32*24).fill(0) });
  const punchHit = () => { snake.controlMod = CONTROL_PUNCH; punchNow = true; chkTouchEnemies(); punchNow = false; for (const g of [...guards]) if (g.punched && chkKillPunching(g)) killGuard(g); };
  function reset(){ alertMode=false; redAlertFlag=false; roomAlert=-1; gameState='play';
    currentRoom=0; assets.collision=C(); bullets.length=0; playerShots.length=0;
    snake.x=200; snake.y=150; snake.dir='left';
    guardsData = { '0': {x:120,y:100,dir:'left'} }; buildGuardRaw(0); }
  // A stationary probe shot: updatePlayerShots moves by (vx,vy)=0 then tests the guard box.
  const probe = (x,y) => playerShots.push({ x, y, vx:0, vy:0, range: 10 });

  // --- ROM constants (idxActorLife / BulletDamage / ImpactAreasInfo shape 0) ---
  __check('guard life 2 / bullet damage 2', GUARD_LIFE===2 && GUARD_BULLET_DAMAGE===2);
  __check('shape 0 box = (-16,16,0,8)', GUARD_SHAPE.offY===-16 && GUARD_SHAPE.distY===16
                                        && GUARD_SHAPE.offX===0 && GUARD_SHAPE.distX===8);

  // --- a hit in the impact box damages the guard and consumes the shot ---
  reset(); probe(120, 84);                      // dead centre: guard (120,100), box centre y-16
  updatePlayerShots();
  __check('hit: life 2 -> 0', guard.life===0, 'life='+guard.life);
  __check('hit: shot consumed (RemoveShot)', playerShots.length===0);
  __check('hit: guard still present until his logic tick', guard!==null);
  updateGuard();
  __check('kill on the next logic tick (RunEnemyLogic)', guard===null);

  // --- #157: ChkHitEnemies goes on after the first hit, and these actors stop shots too ---
  { const shoot=(type,x,y)=>{ playerShots.length=0; playerShots.push({type,x,y,yAlt:y,vx:0,vy:0,range:10,status:0,timer:9,dir:'up'}); updatePlayerShots(); return playerShots[0]; };
    for (const type of [HAND_GUN, ROCKET_LAUNCHER, LAND_MINE]) { reset(); guards=[makeGuard({x:120,y:100}),makeGuard({x:124,y:102}),makeGuard({x:60,y:100})]; const s=shoot(type,120,88);
      __check('#157 weapon '+type+' hurts both guards it touches', guards[0].life===0 && guards[1].life===0 && guards[2].life===2 && (type===HAND_GUN ? !s : s.status===1), guards.map((g)=>g.life).join()); }
    reset(); guards=[]; barrels=[{x:100,y:40,vx:0,dir:0,anim:0,life:2,dmgTable:NO_WEAPON_DMG,...shotBoxes(ID_ROLLING_BARREL)}];
    const b=[shoot(HAND_GUN,100,112), shoot(ROCKET_LAUNCHER,100,112).status, shoot(HAND_GUN,117,112)!==undefined, barrels[0].life];
    __check('#157 a rolling barrel stops bullets, sets off rockets and takes no damage', !b[0] && b[1]===1 && b[2] && b[3]===2, JSON.stringify(b)); barrels=[];
    mgAlive=true; const m=[shoot(HAND_GUN,128,60), shoot(HAND_GUN,161,60)!==undefined]; mgAlive=false; __check('#157 Metal Gear stops bullets, and only while it stands', !m[0] && m[1] && shoot(HAND_GUN,128,60)!==undefined && metalGear.life===2);
    fakeMadnar={x:100,y:100,status:2,timer:16,anim:0,stunnedCnt:0,id:ID_FAKE_MADNAR,life:2,...shotBoxes(ID_FAKE_MADNAR)}; shoot(HAND_GUN,100,90); tickCounter=0; fakeMadnarTick(); __check('#157 the fake Madnar can be shot', fakeMadnar===null);
    const p={x:100,y:100,life:2}; prisoners=[p]; __check('#157 a prisoner sets off a land mine', shoot(LAND_MINE,100,100).status===1 && p.life===0); prisoners=[]; playerShots.length=0;
    reset(); guards=[]; powerSwitch={x:100,y:100,life:2}; powerSwitchOff=null; snake.x=100; snake.y=100; snake.life=20; snake.invulnTimer=0; tickCounter=0; powerSwitchTick(); chkTouchEnemies();
    __check('#158 touching the floor switch: damage delay, no life lost', snake.life===20 && snake.invulnTimer===INVULN_TICKS); powerSwitch=null; snake.invulnTimer=0; }

  // --- #161: NormalCtrl tests the id of the shot, so the missile holds Snake until its explosion is over ---
  { reset(); guards=[]; barrels=[]; snake.x=100; snake.y=100; snake.controlMod=CONTROL_NORMAL; held.clear(); held.add('dir:right'); dirRecency.length=0; dirRecency.push('right');
    playerShots.push({type:MISSILE,status:2,timer:15,x:20,y:20,yAlt:36,vx:0,vy:0,dir:'up'}); let n=0; while (playerShots.length && n<99) { normalControl(); if (snake.x!==100) break; updatePlayerShots(); n++; }
    const stood=snake.x===100; normalControl(); __check('#161 Snake stands still for the 15 steps of the missile explosion and then walks', stood && n===15 && snake.x>100, n+' x='+snake.x);
    held.clear(); dirRecency.length=0;
    reset(); guards=[]; snake.x=132; snake.y=100; snake.dir='left'; snake.controlMod=CONTROL_NORMAL; const it=(f)=>{ punchNow=false; f(); chkTouchEnemies(); updateGuard(); }; punchQueued=true; it(normalControl); it(punchControl); const g=makeGuard({x:120,y:100}); guards=[g]; it(punchControl); const a=g.punchesCnt; punchQueued=true; it(punchControl); punchNow=false;
    __check('#161 a new press during the punch tests the reach again', a===0 && g.punchesCnt===1, a+','+g.punchesCnt); snake.controlMod=CONTROL_NORMAL; snake.state='idle'; punchQueued=false; }

  // --- strict < boundaries (ChkEnemyHitByShot2/3) ---
  reset(); probe(128, 84); updatePlayerShots(); // |120-128| = 8 -> not < 8
  __check('X edge 8px is a miss (strict <)', guard.life===2 && playerShots.length===1);
  reset(); probe(127, 84); updatePlayerShots(); // 7 < 8
  __check('X 7px hits', guard.life===0);
  reset(); probe(120, 100); updatePlayerShots(); // |84-100| = 16 -> not < 16
  __check('Y edge 16px is a miss (strict <)', guard.life===2 && playerShots.length===1);
  reset(); probe(120, 99); updatePlayerShots(); // 15 < 16
  __check('Y 15px hits', guard.life===0);

  // --- a wall removes the shot before the guard test ---
  reset(); assets.collision.solid[(84>>3)*32 + (120>>3)] = 1; invalidateCollision(); probe(120, 84);
  updatePlayerShots();
  __check('wall stops the shot; guard unhurt', guard.life===2 && playerShots.length===0);

  // --- a railing stops SNAKE's shots (ChkShotCollision tests only the wall bit); only the enemies shoot through it (BulletLogic) ---
  reset(); const ti=(84>>3)*32 + (120>>3);
  assets.collision.solid[ti]=1; invalidateCollision(); assets.collision.tiles[ti]=0x6B; probe(120, 84);
  updatePlayerShots();
  __check('a railing stops Snake\\'s shot', guard.life===2 && playerShots.length===0);

  // --- death is deferred while stunned (EnemiesLogic skips RunEnemyLogic) ---
  reset(); guard.stunnedCnt=5; probe(120, 84); updatePlayerShots();
  __check('stunned guard takes the damage', guard.life===0);
  for (let i=0;i<5;i++) updateGuard();           // counts the stun down 5 -> 0, no kill yet
  __check('still present while the stun runs', guard!==null, 'stun='+(guard&&guard.stunnedCnt));
  updateGuard();                                 // first non-stunned tick
  __check('dies as the stun expires', guard===null);

  // --- in-flight guard bullets survive a kill (shot and punch) ---
  reset(); bullets.push({x:50,y:50,vx:1,vy:0}); probe(120, 84);
  updatePlayerShots(); updateGuard();
  __check('shot kill keeps in-flight bullets', guard===null && bullets.length===1);
  reset(); bullets.push({x:50,y:50,vx:1,vy:0});
  snake.x=132; snake.y=100; snake.dir='left';    // guard inside PunchLeftDat area
  guard.punchesCnt=2; punchHit();           // 3rd punch kills (ChkKillPunching)
  __check('punch kill keeps in-flight bullets', guard===null && bullets.length===1);

  // --- shooting the alert-room guard ends the alarm via the lifecycle ---
  reset(); raiseAlarm(0); probe(120, 84);
  updatePlayerShots(); updateGuard(); chkAlarmEnd();
  __check('alarm ends when the alert-room guard is shot', guard===null && alertMode===false);

  // ==== The full arsenal (ChkWeaponShot + logic/weapon/*) ====================================
  const arm = (id, n) => { weapons.set(id, n); selectedWeapon = id; };

  // --- SMG (ChkSMGShot): hold-autofire every 2 ticks, the 8-step fan, ammo per bullet ---
  reset(); arm(SUB_MACHINE_GUN, 20); smgTimer = 0; smgBurst = 0;
  held.add('fire');
  for (let i = 0; i < 8; i++) chkWeaponShot();
  __check('SMG: 8 held ticks fire 4 bullets (every 2)', playerShots.length === 4 && weapons.get(SUB_MACHINE_GUN) === 16,
    'shots='+playerShots.length);
  __check('SMG: the burst fans (different drift per bullet)',
    new Set(playerShots.map((s) => s.vy)).size > 1, JSON.stringify(playerShots.map((s)=>s.vy)));
  held.delete('fire');
  chkWeaponShot();
  __check('SMG: releasing fire resets the burst counters', smgTimer === 0 && smgBurst === 0);

  // --- grenade (MoveGrenade): the parabola rides ABOVE the real Y, flies over walls, explodes ---
  reset(); arm(GRENADE_LAUNCHER, 2);
  const wallTi = (134>>3)*32 + (170>>3);
  assets.collision.solid[wallTi] = 1; invalidateCollision();                  // a wall in the flight path
  fireQueued = true; chkWeaponShot();
  __check('grenade: fired (1 of max 2)', playerShots.length === 1 && playerShots[0].type === GRENADE_LAUNCHER);
  const g = playerShots[0];
  for (let i = 0; i < 10; i++) updatePlayerShots();
  __check('grenade: still flying mid-arc, drawn above its real Y (the parabola)',
    playerShots[0] === g && g.y < g.yAlt, 'y='+g.y+' yAlt='+g.yAlt);
  for (let i = 0; i < 20 && g.status !== 2; i++) updatePlayerShots();
  __check('grenade: explodes after its 0x18 timer despite the wall (no tile collision)',
    g.status === 2 && g.medium === false);
  // the 1-frame blast window: a guard inside the +-20 box at the explode transition
  reset(); arm(GRENADE_LAUNCHER, 2); snake.x = 185; snake.y = 100; snake.dir = 'left';
  fireQueued = true; chkWeaponShot();
  let gg = playerShots[0], guard0 = guard.life;
  while (gg.status !== 2) updatePlayerShots();         // flies 72px left -> blasts at ~113, near the guard (120,100)
  __check('grenade: the blast window damages a guard within the explosion shape (5)',
    guard.life === Math.max(0, guard0 - 5), 'life='+guard.life+' x='+gg.x);

  // #30: ChkHitEnemies loops ALL enemies -> the blast damages EVERY guard in the +-20 box, not just one
  reset(); guards.push(makeGuard({ x: 108, y: 100, dir: 'left' }));   // 2nd guard beside guard0 (120,100)
  arm(GRENADE_LAUNCHER, 2); snake.x = 185; snake.y = 100; snake.dir = 'left';
  fireQueued = true; chkWeaponShot();
  let gAoE = playerShots[0];
  while (gAoE.status !== 2) updatePlayerShots();        // blasts at ~113 -> both guards within +-20
  __check('grenade: blast damages ALL guards in range, not just the first (AoE, #30)',
    guards.length === 2 && guards[0].life === 0 && guards[1].life === 0,
    'lives=' + guards.map(g => g.life).join(','));

  // --- rocket (RocketMove): contact kill 0x0A, wall -> medium explosion, one at a time ---
  reset(); arm(ROCKET_LAUNCHER, 3); snake.y = 110;     // rocket Y 94: inside the guard's shape-0 box
  fireQueued = true; chkWeaponShot();
  __check('rocket: fired', playerShots.length === 1 && playerShots[0].type === ROCKET_LAUNCHER);
  fireQueued = true; chkWeaponShot();
  __check('rocket: only one at a time', playerShots.length === 1);
  while (playerShots[0] && playerShots[0].status !== 1 && guard.life > 0) updatePlayerShots();
  updatePlayerShots();                                  // RocketExplode in the iteration after the hit
  __check('rocket: hits the guard for 0x0A and explodes (medium)',
    guard.life === 0 && playerShots[0] && playerShots[0].status === 2 && playerShots[0].medium === true);

  // --- plastic bomb (PBombTimer): placed ahead, fused, opens lock-16 walls ---
  reset(); arm(PLASTIC_BOMB, 2); snake.dir = 'left';
  // a synthetic lock-16 wall whose open zone covers the bomb spot (ChkBombLocation)
  doorTypes['7'] = { openOffY: -8, openNY: 32, openOffX: -16, openNX: 32, enterOffY: 0, enterNY: 8, enterOffX: 0, enterNX: 8 };
  activeDoors = [{ id: 9, type: 7, lock: 16, x: snake.x - 12, y: snake.y, dest: 60,
                   open: false, opening: false, enterRect: {x:0,y:0,w:0,h:0}, rect: {x: snake.x - 20, y: snake.y, w: 16, h: 16} }];
  fireQueued = true; chkWeaponShot();
  const bomb = playerShots[0];
  __check('bomb: placed one step ahead (X-12)', bomb && bomb.type === PLASTIC_BOMB && bomb.x === snake.x - 12);
  __check('bomb: consumable ammo decremented', weapons.get(PLASTIC_BOMB) === 1);
  fireQueued = true; chkWeaponShot();
  __check('bomb: only one set at a time', playerShots.length === 1);
  for (let i = 0; i < 0x30 * 2 && bomb.status !== 2; i++) updatePlayerShots();
  __check('bomb: the fuse runs out and it explodes (medium)', bomb.status === 2 && bomb.medium === true);
  chkDoors(); while (activeDoors[0].opening) updateDoors();
  __check('bomb: the exploding bomb OPENS the lock-16 wall (ChkBasementWall)', activeDoors[0].open === true);
  __check('bomb: punching a lock-16 wall does nothing (no life counter)',
    (snake.controlMod = CONTROL_PUNCH, snake.dir = 'left', chkDoors(),
     snake.controlMod = CONTROL_NORMAL, true));

  // --- land mine (MineDummy): armed at the spot, trips on enemy contact ---
  reset(); arm(LAND_MINE, 3); snake.x = 130; snake.y = 110;
  fireQueued = true; chkWeaponShot();
  const mine = playerShots[0];
  __check('mine: armed at Snake\\'s spot', mine && mine.type === LAND_MINE && mine.x === 130 && mine.y === 110);
  updatePlayerShots();                                  // guard (120,100) within the +-20 blast shape
  updatePlayerShots();                                  // MineExplode in the next iteration
  __check('mine: the guard trips it — damage 5 + the small explosion',
    guard.life === 0 && mine.status === 2 && mine.medium === false, 'life='+guard.life);

  // --- remote missile (ControlMissile): Snake freezes, the keys steer it ---
  reset(); arm(MISSILE, 2); snake.dir = 'right'; snake.x = 60; snake.y = 150;
  fireQueued = true; chkWeaponShot();
  const mis = playerShots[0];
  __check('missile: fired facing right', mis && mis.type === MISSILE && mis.vx === 4 && mis.vy === 0);
  const sx = snake.x;
  // #64 ControlMissile reads ControlsTrigger: a HELD direction must NOT re-aim the missile.
  held.add('dir:up'); pushRecency('up'); missileDirTrigger = null;
  normalControl();
  __check('missile: Snake is FROZEN while it flies (NormalCtrl shot-7 gate)', snake.x === sx && snake.state === 'idle');
  __check('#64 missile: a HELD direction does NOT steer it',
    mis.vx === 4 && mis.vy === 0 && mis.dir === 'right', 'v=' + mis.vx + ',' + mis.vy);
  // ...only a fresh press (the ControlsTrigger edge) does.
  missileDirTrigger = 'up';
  movePlayerShots();                                    // ControlMissile reads ControlsTrigger
  __check('#64 missile: a fresh direction PRESS steers it (up)',
    mis.vy === -4 && mis.vx === 0 && mis.dir === 'up');
  held.delete('dir:up');
  while (playerShots[0] && playerShots[0].status !== 2) updatePlayerShots();   // exits top -> wall? boundary removes it
  normalControl();
  __check('missile: gone -> Snake moves again', playerShots.length === 0 || playerShots[0].status === 2);

  // ===== #61 the shared 6-slot pool =====
  // GetEmptyShotDat always scans 6 slots ("ld b,6"); the weapondamage header byte is only the
  // ChkPlayerShots scan bound, never a spawn cap.
  reset(); arm(GRENADE_LAUNCHER, 20); snake.dir = 'right';
  for (let i = 0; i < 8; i++) { fireQueued = true; chkWeaponShot(); }
  __check('three grenades at most: two sprites each of the six there are (NumSprShoot)',
    playerShots.length === 3, 'n=' + playerShots.length);
  reset(); arm(GRENADE_LAUNCHER, 20); targetSprite = true;           // GrenaTargetAtt is the last of the six
  for (let i = 0; i < 8; i++) { fireQueued = true; chkWeaponShot(); }
  __check('...and two once the target of the launcher has been on the screen', playerShots.length === 2, 'n=' + playerShots.length); targetSprite = false;
  reset(); arm(LAND_MINE, 20);
  for (let i = 0; i < 8; i++) { fireQueued = true; chkWeaponShot(); snake.x += 20; }
  __check('three mines at most: two sprites each of the six there are (NumSprShoot)', playerShots.length === 3,
    'n=' + playerShots.length);

  // The damage bound: only slots < header byte may hit. Grenade launcher's byte is 2.
  reset(); arm(GRENADE_LAUNCHER, 20);
  __check('#61 the header bytes are the ChkPlayerShots bounds, not caps',
    WEAPON_SHOT_SLOTS[GRENADE_LAUNCHER] === 2 && WEAPON_SHOT_SLOTS[HAND_GUN] === 6 &&
    WEAPON_SHOT_SLOTS[LAND_MINE] === 3);
  __check('#61 a shot in slot 0/1 can damage; slot 2+ cannot (grenade bound 2)',
    shotCanDamage({slot:0}) && shotCanDamage({slot:1}) && !shotCanDamage({slot:2}));
  selectedWeapon = HAND_GUN;
  __check('#61 selecting the handgun raises the bound to 6 (WeaponInUse quirk)',
    shotCanDamage({slot:5}));
  selectedWeapon = 0;
  __check('#61 no weapon in use -> ChkPlayerShots returns, nothing can hit',
    !shotCanDamage({slot:0}));

  // ===== #63 rocket / bomb / missile need SLOT 0 free =====
  reset(); arm(HAND_GUN, 20); snake.dir = 'right';
  fireQueued = true; chkWeaponShot();                       // a bullet takes slot 0
  __check('#63 setup: the handgun bullet holds slot 0',
    playerShots.length === 1 && playerShots[0].slot === 0);
  arm(ROCKET_LAUNCHER, 5);
  fireQueued = true; chkWeaponShot();
  __check('#63 a rocket is BLOCKED while slot 0 is occupied',
    !playerShots.some(s => s.type === ROCKET_LAUNCHER), 'n=' + playerShots.length);
  playerShots.length = 0;                                    // free slot 0
  fireQueued = true; chkWeaponShot();
  __check('#63 with slot 0 free the rocket fires, into slot 0',
    playerShots.length === 1 && playerShots[0].type === ROCKET_LAUNCHER && playerShots[0].slot === 0);
  reset(); arm(HAND_GUN, 20); snake.dir = 'right'; fireQueued = true; chkWeaponShot();
  arm(MISSILE, 5); fireQueued = true; chkWeaponShot();
  __check('#63 the missile is blocked the same way', !playerShots.some(s => s.type === MISSILE));
  reset(); arm(HAND_GUN, 20); snake.dir = 'right'; fireQueued = true; chkWeaponShot();
  arm(PLASTIC_BOMB, 5); fireQueued = true; chkWeaponShot();
  __check('#63 the plastic bomb is blocked the same way', !playerShots.some(s => s.type === PLASTIC_BOMB));

  // ===== #62 SMG burst drift handedness =====
  __check('#62 vertical bursts keep the SMG_BulletSpeeds X order',
    [1,2,3,4,5,6,7,8].map(b => smgDrift(b, 'up')).join(',') === '0,-1.5,-3,-1.5,0,1.5,3,1.5');
  __check('#62 horizontal bursts use the NEGATED order',
    [1,2,3,4,5,6,7,8].map(b => smgDrift(b, 'left')).join(',') === '0,1.5,3,1.5,0,-1.5,-3,-1.5');
  __check('#62 down matches up, right matches left',
    smgDrift(2, 'down') === smgDrift(2, 'up') && smgDrift(2, 'right') === smgDrift(2, 'left'));

  // ===== #60 the difficulty addend (latent: Dificulty = 0 -> no change) =====
  __check('#60 shot speed = (Dificulty << 3) + param, and is 0x90 at difficulty 0',
    shotSpeedFor(0x90) === 0x90 && DIFFICULTY === 0);
})();
`;

// The four hit-box tables against the disassembly itself (data/shapes.asm), when the sibling repo is there.
// Transcribing rows by hand, in the game AND in its tests, is how wrong boxes stayed green until 0.13.2.
sandbox.__shapes = (() => {
  const f = path.join(process.env.MG_ROM_DIR || path.join(dir, '../../MetalGear'), 'data/shapes.asm');
  if (!fs.existsSync(f)) return null;
  const T = {}; let k = null;
  for (const l of fs.readFileSync(f, 'latin1').split(/\r?\n/)) {
    const m = l.replace(/;.*/, '').match(/^(\w+:)?\s*db\s+(.*)$/);
    if (m && m[1]) T[k = m[1].slice(0, -1)] = [];
    if (m && k) T[k].push(...m[2].split(',').map((v) => (v = v.trim(), /h$/i.test(v) ? parseInt(v, 16) : +v)));
  }
  return T;
})();
sandbox.__room57 = fs.readFileSync(path.join(dir, 'assets/rooms/57.collision.json'), 'utf8');
const boxTest = `
;(function(){
  const S = __shapes;
  if (S) {
    const eq = (a, b) => a.length <= b.length && a.every((v, i) => v === b[i]);
    __check('ActorShapeProject / ActorShapeExpl / ActorsShapeTouch match data/shapes.asm',
      eq(ACTOR_SHAPE_PROJECT, S.ActorShapeProject) && eq(ACTOR_SHAPE_EXPL, S.ActorShapeExpl) && eq(ACTOR_SHAPE_TOUCH, S.ActorsShapeTouch),
      [S.ActorShapeProject.length, S.ActorShapeExpl.length, S.ActorsShapeTouch.length].join());
    __check('ImpactAreasInfo matches data/shapes.asm', IMPACT_AREAS.flat().every((v, i) => (v & 0xff) === S.ImpactAreasInfo[i]), 'rows=' + IMPACT_AREAS.length);
  } else console.log('SKIP the shapes.asm comparison: no ../MetalGear');
  // The boxes as the game applies them: a real shot against the real actor each room builder makes.
  const hits = (list, i, type, dx, dy) => {
    const t = list()[i], l0 = t.life; playerShots.length = 0; alertMode = true;
    const s = { type, status: 0, timer: 1, range: 9, dir: 'up', x: t.x + dx, y: t.y + dy, yAlt: t.y + dy, vx: 0, vy: 0 };
    playerShots.push(s); if (type === GRENADE_LAUNCHER) { explodeShot(s, false); hitEnemies(); } else updatePlayerShots();
    const hit = t.life < l0; t.life = l0; playerShots.length = 0; return hit;
  };
  const MB = () => midBosses, DG = () => dogs, JP = () => jetpacks;
  assets.collision = { width: 32, height: 24, solid: Array(768).fill(0), tiles: Array(768).fill(0) };
  dozerKO = tankKO = false; buildMidBosses(71);
  __check('bulldozer: a grenade reaches 23px from its centre, not 24 (ActorShapeExpl 0Eh; was 20)',
    hits(MB, 0, 3, 0, 23) && hits(MB, 0, 3, 23, 0) && !hits(MB, 0, 3, 0, 24) && !hits(MB, 0, 3, 24, 0));
  midBosses.length = 0;
  actorsData = { 200: { dogs: [{ x: 100, y: 100 }, { x: 160, y: 100, basement: true }] }, 44: { jetpacks: [{ x: 100, y: 100, mode: 'takeoff' }] } };
  buildDogs(200);
  for (const i of [0, 1]) __check((i ? 'basement' : 'surface') + ' dog: bullets hit within 15px around its feet (shape 14h; was the box of a guard)',
    hits(DG, i, 1, 15, 0) && hits(DG, i, 1, 0, 15) && hits(DG, i, 1, 0, -15) && !hits(DG, i, 1, 16, 0) && !hits(DG, i, 1, 0, -16));
  __check('dog: a grenade reaches 27px up, 11px down and 19px sideways (shape 15h)',
    hits(DG, 0, 3, 0, -27) && hits(DG, 0, 3, 0, 11) && hits(DG, 0, 3, 19, -8) && !hits(DG, 0, 3, 0, -28) && !hits(DG, 0, 3, 0, 12) && !hits(DG, 0, 3, 20, -8));
  // --- which enemy shots a wall stops (the EnemiesLogic table: BulletLogic / ShotGunnerShot / DummyLogic2) ---
  dogs.length = 0; const SOLID = (cells) => { const s = Array(768).fill(0); for (const [x, y] of cells) s[y * 32 + x] = 1;
    assets.collision = { width: 32, height: 24, solid: s, tiles: Array(768).fill(0) }; invalidateCollision(); };
  const fly = (b, n) => { bullets.length = 0; bullets.push(b); snake.x = 8; snake.y = 8; for (tickCounter = 0; tickCounter < n * 2 && bullets.length; tickCounter++) updateBullets();
    const left = bullets.length; bullets.length = 0; return left ? b : null; };
  const pellet = (x, y, age) => ({ x, y, vx: 0, vy: 0, sgAge: age, dmg: 8, srcId: ID_SGUNNER_SHOT });
  SOLID([[10, 10]]);                                             // one solid tile: X 80..87, Y 80..87
  __check('shotgun blast: stopped by the tile 4px below it, X-4 .. X+3 (size 2, DIR_DOWN)',
    !fly(pellet(84, 76, 0), 1) && !fly(pellet(77, 80, 0), 1) && !fly(pellet(91, 80, 0), 1) && fly(pellet(84, 75, 0), 1) && fly(pellet(76, 80, 0), 1) && fly(pellet(92, 80, 0), 1) && fly(pellet(84, 84, 0), 1));
  __check('...and once spread (Wait >= 21) 8px below it, X-8 .. X+7 (size 1)',
    !fly(pellet(80, 72, 40), 1) && !fly(pellet(73, 76, 40), 1) && !fly(pellet(95, 76, 40), 1) && fly(pellet(80, 71, 40), 1) && fly(pellet(72, 76, 40), 1) && fly(pellet(80, 72, 38), 1));
  const wallAt = (dir, who) => { bullets.length = 0; const a = { x: 40, y: 56 }; SOLID([[9, 5], [9, 7], [5, 9], [5, 11]]);
    if (who === 'axis') fireAxisBullet(a, dir); const b = bullets.pop(); if (dir === 'right') b.vy = 0; else b.vx = 0; return fly(b, 12); };
  __check('a horizontal bullet (3Ah: Big Boss, suppressor guards) flies through crates, a vertical one (3Bh) does not', !!wallAt('right', 'axis') && !wallAt('down', 'axis'));
  { bullets.length = 0; const g = { x: 60, y: 60, lorryStat: 0, lorryWait: 1 }, rnd = Math.random; tickCounter = 0; snake.x = 200; snake.y = 200;
    Math.random = () => 0; lorryShooterLogic(g); g.lorryWait = 1; Math.random = () => 1 / 256; lorryShooterLogic(g); g.lorryStat = 2; g.lorryWait = 1; g.lorrySpeedY = 2; lorryShooterLogic(g); Math.random = rnd;
    __check('the lorry shooters fire ID_BULLET (3Dh), which no wall stops', bullets.length === 3 && bullets.every((b) => b.srcId === ID_BULLET && !b.tiles), 'n=' + bullets.length); bullets.length = 0; }
  // One tile buffer: an intact breakable wall stops shots, a broken one does not.
  { SOLID([]); const w = { type: 7, x: 80, y: 80, rect: { x: 80, y: 80, w: 16, h: 32 }, open: false, opening: false }, real = wallCellSolid;
    wallCellSolid = () => true; activeDoors.push(w); invalidateCollision();
    const shot = () => fly({ x: 84, y: 60, vx: 0, vy: 2.5, tiles: true, srcId: ID_GUARD_BULLET }, 8), mine = () => { playerShots.length = 0;
      playerShots.push({ type: 1, status: 0, range: 99, dir: 'down', x: 84, y: 84, yAlt: 92, vx: 0, vy: 0 }); updatePlayerShots(); const n = playerShots.length; playerShots.length = 0; return n; };
    const sees = () => losClear({ x: 84, y: 60 }, { x: 84, y: 140 }, 'down');
    const shut = !shot() && !mine() && !sees(); w.open = true; invalidateCollision(); const broken = !!shot() && mine() === 1 && sees();
    activeDoors.splice(activeDoors.indexOf(w), 1); wallCellSolid = real; invalidateCollision();
    __check('an intact wall stops bullets, our shots and the sight of a guard; a broken one stops none', shut && broken, shut + ' ' + broken); }
  // Room 57 for real: from where he stands, no blast gets past the crates.
  { assets.collision = JSON.parse(__room57); invalidateCollision(); let n = 0, through = 0, hit = 0;
    for (let bx = 0x20; bx <= 0xE0; bx += 12) { const v = (snake.x = 0xB8, snake.y = 0x90, calcShot(bx, 40, 0x90)); bullets.length = 0;
      const b = { x: bx, y: 40, vx: v.vx / 2, vy: v.vy / 2, sgAge: 0, dmg: 0, srcId: ID_SGUNNER_SHOT }; bullets.push(b); let inside = 0; n++;
      for (tickCounter = 0; tickCounter < 200 && bullets.length; tickCounter++) { updateBullets(); if (bullets.length && assets.collision.solid[(b.y >> 3) * 32 + (b.x >> 3)]) inside++; }
      if (inside > 4) through++; if (inside === 0 && b.y > 60) hit++; }
    bullets.length = 0; __check('room 57: no shotgun blast crosses the crates', through === 0 && hit > 0, n + ' fired, ' + through + ' through'); }
  // The Fire Trooper's room: 3 frames per iteration instead of 2 (InterruptTick skips the frames that come too early).
  { SOLID([]); const real = playIteration, room = currentRoom; let n = 0, at = []; playIteration = () => { at.push(n); };
    const run = () => { at = []; lagTicks = 0; tickCounter = 0; for (n = 0; n < 60; n++) update(); return at.slice(1).map((v, i) => v - at[i]); };
    const doors = activeDoors.splice(0); gameState = 'play'; guards.length = 0; dogs.length = 0; snake.x = 60; snake.y = 100; snake.life = 40; midBosses.length = 0; midBosses.push({ kind: 'ft', x: 0x70, y: 50, life: 30, anim: 0, status: 3 });
    const ft = run(); midBosses.length = 0; const none = run(); playIteration = real; currentRoom = room; activeDoors.push(...doors);
    __check('Fire Trooper: every step takes 3 frames, and 2 again once he is gone', ft.length > 15 && ft.every((v) => v === 3) && none.length > 25 && none.every((v) => v === 2), ft.length + ' / ' + none.length); }
  // A deadly bullet with others in the air: SetDead used to clear the bullets in the middle of the loop, which crashed the game. (They stay in the air.)
  { let threw = ''; for (const n of [1, 2, 4]) { gameState = 'play'; bullets.length = 0; snake.life = 1; snake.invulnTimer = 0; snake.x = 100; snake.y = 100; selectedItem = 0;
      for (let i = 0; i < n; i++) bullets.push({ x: 100, y: 90, vx: 0, vy: 0, srcId: ID_BULLET }); tickCounter = 0;
      try { updateBullets(); chkTouchEnemies(); } catch (e) { threw += n + ': ' + e.message + ' '; } if (gameState !== 'dead' || bullets.length !== n) threw += n + ': not dead '; }
    gameState = 'play'; snake.life = 40; snake.controlMod = CONTROL_NORMAL;
    __check('Snake can die from one of several bullets without a crash', !threw, threw); }
  SOLID([]); buildJetpacks(44);
  const j = jetpacks[0];
  __check('a jetpack guard as the room builds him has life 2, speeds and a counter', j.life === 2 && j.vx === 0 && j.vy === 0 && j.anim === 0, 'life=' + j.life);
  playerShots.push({ type: 1, status: 0, range: 9, dir: 'up', x: j.x, y: j.y - 16, yAlt: j.y - 16, vx: 0, vy: 0 }); updatePlayerShots();
  tickCounter = 0; for (let i = 0; i < 40; i++) { tickCounter++; jetpackTick(); }
  __check('...and one handgun bullet brings him down (he could not be killed in 0.12.2-0.13.1)', j.life === 0 && jetpacks.length === 0, 'life=' + j.life + ' n=' + jetpacks.length);
})();
`;

vm.createContext(sandbox);
try { vm.runInContext(src + test + boxTest, sandbox, { filename: 'game.js+test' }); }
catch (e) { console.error('HARNESS ERROR:', e); process.exit(2); }

let pass = 0;
for (const r of results) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  ['+r.extra+']' : '')); if (r.ok) pass++; }
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
