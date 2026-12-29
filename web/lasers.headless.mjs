// Headless verification for the laser systems: the beam corridors (InitLaserRoom /
// ChkTouchLaser / DrawLaserBeams / DrawMovingLasers — rooms 24/25/72, goggles-gated) and the
// cameras (CameraLogic surveillance + LaserCameraLogic turrets firing damaging laser shots —
// rooms 14/31 live, room 111 island). Loads the REAL web/game.js + the exported
// lasers.json/cameras.json/collision. Run: node web/lasers.headless.mjs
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
    rec[m] = (...a) => calls.push({ m, a, fillStyle: rec.fillStyle });
  rec.measureText = () => ({ width: 0 });
  rec.fillStyle = '#000'; rec.strokeStyle = '#000'; rec.font = ''; rec.lineWidth = 1;
  rec.textAlign = 'left'; rec.textBaseline = 'top'; rec.imageSmoothingEnabled = false;
  return rec;
}
const recCtx = makeCtx();
const el = () => ({ getContext: () => recCtx, addEventListener(){}, classList:{add(){},remove(){}}, style:{}, blur(){}, width:0, height:0 });
const sandbox = {
  console, Math, Date, JSON, Set, Map, Array, Object, URLSearchParams, isNaN, parseInt, parseFloat, String, Number,
  requestAnimationFrame: () => 0,
  document: { getElementById: () => el(), addEventListener(){} },
  window: { addEventListener(){}, AudioContext: undefined, webkitAudioContext: undefined },
  location: { search: '', hash: '', href: '' },
  fetch: () => Promise.reject(new Error('no fetch in harness')),
  Image: class { set src(_) {} },
  performance: { now: () => 0 },
};
sandbox.globalThis = sandbox;
sandbox.__lasers = JSON.parse(fs.readFileSync(path.join(dir, 'assets', 'lasers.json'), 'utf8'));
sandbox.__cams = JSON.parse(fs.readFileSync(path.join(dir, 'assets', 'cameras.json'), 'utf8'));
for (const r of [24, 31, 111])
  sandbox['__coll' + r] = JSON.parse(fs.readFileSync(path.join(dir, 'assets', 'rooms', r + '.collision.json'), 'utf8'));

let src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '// main() stripped\n');
const results = [];
sandbox.__check = (name, cond, extra='') => results.push({ name, ok: !!cond, extra });
sandbox.__calls = calls;

const test = `
;(function(){
  lasersData = __lasers; camerasData = __cams; doorsData = {}; doorTypes = {};
  rooms.set(24,  { img: null, collision: __coll24 });
  rooms.set(31,  { img: null, collision: __coll31 });
  rooms.set(111, { img: null, collision: __coll111 });
  rooms.set(72,  { img: null, collision: __coll24 });   // synthetic stand-in for the moving-laser room
  gameState = 'play'; held.clear();
  const tick = (n) => { for (let i = 0; i < (n || 1); i++) update(); };

  // --- spawn (InitLaserRoom): the ROM tables, none during an alert ---
  setRoom(24);
  __check('room 24 spawns its 6 beams', lasers.length === 6 && lasers.every((b) => b.on === 1));
  alertMode = true;
  buildLasers(24);
  __check('an alerted entry spawns NO beams (Banks0123.asm:5654)', lasers.length === 0);
  alertMode = false; roomAlert = -1;
  setRoom(24);
  __check('a later quiet entry restores the beams', lasers.length === 6);

  // --- visibility (DrawLaserBeams): goggles-gated ---
  const beamDraws = () => __calls.filter((c) => c.m === 'fillRect' && c.fillStyle === '#ff0000').length;
  __calls.length = 0; selectedItem = 0; drawLasers();
  __check('no goggles: the beams draw NOTHING', beamDraws() === 0);
  items.set(SELECTED_GOGGLES, 1); selectedItem = SELECTED_GOGGLES;
  __calls.length = 0; drawLasers();
  __check('goggles selected: all 6 beams draw red', beamDraws() === 6);

  // --- touch (ChkTouchLaser): the exact inequalities; axis 0 = column at X over Y+8.. ---
  // room 24 beam[2]: on=1, y=0x50, x=0x40, len=0x20, axis=1 (a row at Y 0x50, X 0x40..0x60)
  const b = lasers[2];
  __check('beam 2 is the (0x50, 0x40) row beam', b.y === 0x50 && b.x === 0x40 && b.axis === 1 && b.len === 0x20);
  snake.x = 0x50; snake.y = b.y + 4;       // |dy| = 4: NOT < 4 -> miss
  chkTouchLasers();
  __check('4px above the row beam: no trip (strict <4)', alertMode === false && lasers.length === 6);
  snake.y = b.y + 3;                       // |dy| = 3 and X inside the span
  chkTouchLasers();
  __check('crossing the beam trips the RED alert and burns ALL beams',
    alertMode === true && redAlertFlag === true && lasers.length === 0);
  alertMode = false; redAlertFlag = false; roomAlert = -1;

  // --- the room-72 cycle (DrawMovingLasers): goggles-gated, 0xC0 per step ---
  currentRoom = 72; buildLasers(72);
  __check('room 72 spawns 10 beams (4 ON in the table)', lasers.length === 10
    && lasers.filter((x) => x.on === 1).length === 4);
  laserRoomTimer = 0; laserRoomCnt = 0;
  selectedItem = 0;
  for (let i = 0; i < 0x200; i++) movingLasersTick();
  __check('without the goggles the cycle never advances', laserRoomCnt === 0);
  selectedItem = SELECTED_GOGGLES;
  for (let i = 0; i < 19; i++) movingLasersTick();
  __check('19 iterations are not enough', laserRoomCnt === 0 && laserRoomTimer === 190); movingLasersTick();
  __check('each of the ten beams counts: C0h is reached in the 20th iteration, and advance to pattern 1 and apply it',
    laserRoomCnt === 1 && lasers.map((x) => x.on).join('') === lasersData.seq[1].join(''),
    'cnt='+laserRoomCnt);

  // --- surveillance cameras (room 31: a column patrol facing right, a row patrol facing up) ---
  selectedItem = 0; alertMode = false;
  setRoom(31);
  __check('room 31 spawns its 2 cameras', cameras.length === 2
    && cameras[0].dir === 3 && cameras[1].dir === 0 && !cameras[0].laser);
  const cam = cameras[0];
  cam.x = 64; cam.y = 96; cam.moving = true; Object.assign(cam.walk, { x: 64, y: 96, dir: 'down', vx: 0, vy: 1, target: cam.walk.path.findIndex((p) => p[1] > 97) });     // mid-patrol on the X 0x40 column
  snake.x = 200; snake.y = 200;                               // far away, off the lens row
  cameraTick();
  __check('unseen: the camera keeps patrolling (1px steps)', cam.status === 0 && cam.y === 97);
  snake.x = cam.x + 0x10 + 40; snake.y = cam.y;               // on the lens row, to its right
  cameraTick();
  __check('sighted: the camera stops and flashes (0x20) and the RED alert rises',
    cam.status === 1 && cam.flashCnt === 0x20 && alertMode && redAlertFlag);
  for (let i = 0; i < 0x20; i++) cameraTick();
  __check('after the flash the camera freezes (RenderCamera)', cam.status === 2);
  stopAlarm();

  // --- #135: a wall camera is DESTRUCTIBLE by explosives, never by bullets ---
  // idxActorLife[ID_CAMERA-1] = 5; weapondamage rows (index id-1): hand gun/SMG 0, grenade 5,
  // rocket 10, plastic bomb 5, mine FF(none), missile 5. DecEnemyLife subtracts and clamps at 0,
  // so 0 damage = no effect and one explosive (>= 5) destroys it. ActorShapeProject row 2 = +-8.
  setRoom(31);
  const dc = cameras[0];
  __check('#135 the camera carries Life 5 and the ROM shot box (+-8)',
    dc.life === 5 && dc.shotShape.distX === 8 && dc.shotShape.distY === 8, 'life=' + dc.life);
  __check('#135 its damage row: bullets 0, grenade 5, rocket 10, bomb 5, mine 0, missile 5',
    dc.dmgTable[1] === 0 && dc.dmgTable[2] === 0 && dc.dmgTable[3] === 5 && dc.dmgTable[4] === 10
    && dc.dmgTable[5] === 5 && dc.dmgTable[6] === 0 && dc.dmgTable[7] === 5);
  selectedWeapon = HAND_GUN;
  __check('#135 a camera is a shot target at all (it was in no target list before)',
    shotTargetsAll({ x: dc.x, y: dc.y, type: HAND_GUN, slot: 0 }, false).includes(dc));
  // a HAND GUN bullet hits it but takes nothing off (this is why shooting one looks inert)
  playerShots.length = 0;
  playerShots.push({ x: dc.x, y: dc.y, vx: 0, vy: 0, range: 5, type: HAND_GUN, slot: 0 });
  updatePlayerShots(); cameraTick();
  __check('#135 a bullet does NOT destroy it (0 damage)',
    cameras.includes(dc) && dc.life === 5 && dc.dying == null, 'life=' + dc.life);
  __check('#135 but an explosive would: weaponDamage >= Life 5 for grenade/rocket/bomb/missile',
    [GRENADE_LAUNCHER, ROCKET_LAUNCHER, PLASTIC_BOMB, MISSILE].every((w) => weaponDamage(dc, w) >= dc.life));
  // the ROCKET damages on CONTACT (10 vs Life 5) -> destroyed, exploding for 0x10 iterations
  playerShots.length = 0; selectedWeapon = ROCKET_LAUNCHER;
  playerShots.push({ x: dc.x, y: dc.y, vx: 0, vy: 0, range: 5, type: ROCKET_LAUNCHER, slot: 0 });
  updatePlayerShots(); cameraTick();
  __check('#135 a rocket takes Life 5 -> 0 and starts the explosion',
    dc.life === 0 && dc.dying === 0 && cameras.includes(dc), 'life=' + dc.life + ' dying=' + dc.dying);
  for (let i = 0; i < 4; i++) cameraTick();
  __check('#135 mid-explosion the camera is still listed', cameras.includes(dc) && dc.dying === 4);
  for (let i = 0; i < 0x10; i++) cameraTick();
  __check('#135 DismissActor at 0x10: the camera is REMOVED', !cameras.includes(dc));
  // #160: touching costs no life; frozen cameras are a picture
  { setRoom(31); stopAlarm(); const c = cameras[0]; gameState = 'play'; snake.life = 30; snake.invulnTimer = 0; selectedItem = 0; snake.x = c.x; snake.y = c.y; chkTouchEnemies(); cameraTick();
    __check('#160 touching a camera: alarm and damage delay, no life lost', alertMode && snake.life === 30 && snake.invulnTimer === INVULN_TICKS && actorTouchDmg(ID_CAMERA) === 0, 'life=' + snake.life);
    setRoom(31); stopAlarm(); const d = cameras[0]; snake.x = 250; snake.y = 180; alertMode = true; cameraTick(); alertMode = false; const x = d.x, y = d.y; for (let i = 0; i < 300; i++) cameraTick();
    __check('#160 a camera frozen by the alarm stays still afterwards and lets shots through', d.status === 2 && d.x === x && d.y === y && !shotTargetsAll({ x, y, type: HAND_GUN }, false).includes(d));
    stopAlarm(); }
  // a laser camera takes 0 from every weapon -- only Metal Gear's death kills it
  setRoom(111);
  const lcam = cameras[0];
  __check('#135 laser cameras take 0 damage from every weapon',
    [1,2,3,4,5,6,7].every((w) => lcam.dmgTable[w] === 0) && lcam.life === 2);
  selectedWeapon = ROCKET_LAUNCHER; playerShots.length = 0;
  playerShots.push({ x: lcam.x, y: lcam.y, vx: 0, vy: 0, range: 5, type: ROCKET_LAUNCHER, slot: 0 });
  updatePlayerShots(); cameraTick();
  __check('#135 / #160 a rocket flies past a laser camera (COLLISION_CFG 0)',
    playerShots.length === 1 && playerShots[0].status !== 2 && cameras.includes(lcam) && lcam.life === 2 && lcam.dying == null);
  playerShots.length = 0; selectedWeapon = 0;
  setRoom(31);

  // --- laser cameras (room 111): fire under, damage, shadow, resume ---
  setRoom(111);
  __check('room 111 spawns its 2 ceiling laser cameras',
    cameras.length === 2 && cameras.every((c) => c.laser && c.dir === 1));
  const lc = cameras[0];
  lc.x = 0x60; lc.y = 0x18; lc.moving = true;
  snake.x = lc.x + 0x40; snake.y = 0x60;                      // out of range: patrols
  laserCameraTick(lc);
  __check('out of range: the laser camera patrols', lc.status === 0 && laserShots.length === 0);
  snake.x = lc.x + 2;                                          // passing underneath (|dx| <= 4)
  laserCameraTick(lc);
  __check('passing underneath: it stops and FIRES (LaserCamChkShot)',
    lc.status === 1 && laserShots.length === 1 && lc.laserWait === 0x20);
  const shot = laserShots[0];
  snake.x = lc.x; snake.y = lc.y + 24; snake.invulnTimer = 0; const life0 = snake.life;
  for (let i = 0; i < 4; i++) { laserShotsTick(); chkTouchEnemies(); }          // the beam grows 1 seg/iteration
  __check('the laser shot grows and DAMAGES Snake under it (0x10, ActorTouchDamage)',
    shot.anim === 4 && snake.life === life0 - 0x10, 'life '+life0+'->'+snake.life);
  // near (within 0x60) but not underneath: the camera keeps to ITS PATH (CameraChkContinue
  // moves toward DestinationX, NOT the player) — here the path point is to its LEFT while
  // Snake stands to its RIGHT.
  lc.laserWait = 0; lc.pt = 0;                                 // path point (0x18, 0x40): left
  snake.x = lc.x + 0x20; snake.y = lc.y + 0x40;
  const x0 = lc.x;
  laserCameraTick(lc);
  __check('near but not under: the camera patrols its PATH, not the player',
    lc.x === x0 - 1, 'x '+x0+'->'+lc.x);
  snake.x = lc.x;                                              // exactly underneath (same X)
  snake.y = lc.y - 8;                                          // but BEHIND the lens (no fire)
  const x1 = lc.x;
  laserCameraTick(lc);
  __check('the camera holds while the player is at its exact X', lc.x === x1);
  snake.x = lc.x + 0x70; snake.y = lc.y + 0x40;                // beyond 0x60: resume patrol
  lc.laserWait = 0;
  laserCameraTick(lc);
  __check('player far away: the camera resumes its patrol', lc.status === 0 && lc.moving === true);

  // --- the shot lifecycle: grows to max then shrinks away ---
  laserShots.length = 0; snake.x = 0; snake.y = 0;
  laserShots.push({ x: 10, y: 10, anim: 0, max: 10 });
  let g = 0;
  while (laserShots.length && g++ < 100) laserShotsTick();
  __check('a shot grows to 11 segments and shrinks away (~22 iterations)', g >= 20 && g <= 26, 'g='+g);

  // ===== #66 LaserLenghts reach =====
  // damagelaser.asm:72-83 is 1,1,2,3,4,5,6,7,8,9,0Ah,0Bh indexed by (grown - 1). The port stopped
  // at 9, so a FULLY grown 11-segment beam reached 72px instead of the ROM's 80px.
  __check('#66 the table carries the full ROM row',
    JSON.stringify(LASER_LENGTHS) === JSON.stringify([1,1,2,3,4,5,6,7,8,9,10,11]));
  // laserShotsTick increments segs BEFORE the damage test, so seed segs = grown-1 with a high max.
  const farthestHit = (grown) => {
    let hit = -1;
    for (let dy = 0; dy < 260; dy++) {
      laserShots.length = 0;
      laserShots.push({ x: 100, y: 0, anim: grown, max: 10 });
      currentRoom = 115;   // NOT room 111 (its NumSprites=3 lasers cap the grown count at 7)
      snake.x = 100; snake.y = dy; snake.life = 24; snake.invulnTimer = 0; gameState = 'play';
      chkTouchEnemies();
      if (snake.life < 24) hit = dy;
    }
    return hit;
  };
  // half = table[grown-1] * 8; damage while |shotY + half - playerY| < half -> 0 < y < 2*half.
  __check('#66 a FULLY grown 11-segment beam reaches 80px half-span (farthest y 159, was 143)',
    farthestHit(11) === 159, 'farthest=' + farthestHit(11));
  __check('#66 a 10-segment beam reaches 72px (farthest y 143)',
    farthestHit(10) === 143, 'farthest=' + farthestHit(10));
  __check('#66 a 9-segment beam reaches 64px (farthest y 127)',
    farthestHit(9) === 127, 'farthest=' + farthestHit(9));
  // ChkLaserShot4 rejects a grown count of 0Ch BEFORE indexing, so 12 deals no damage at all.
  __check('#66 a grown count of 12 deals NO damage (cp 0Ch / ret z)', farthestHit(12) === -1);
  laserShots.length = 0;
})();
`;

vm.createContext(sandbox);
vm.runInContext(src + '\n' + test, sandbox, { filename: 'game.js+test' });

let pass = 0, fail = 0;
for (const r of results) {
  if (r.ok) { pass++; console.log('  ok  ' + r.name); }
  else { fail++; console.log('FAIL  ' + r.name + (r.extra ? '  [' + r.extra + ']' : '')); }
}
console.log(`\nlasers.headless: ${pass}/${results.length} checks passed`);
if (fail) process.exit(1);
