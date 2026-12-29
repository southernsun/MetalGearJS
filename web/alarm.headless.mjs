// Headless verification for guard-alarm-system (task 7.1). Loads the REAL web/game.js in a vm sandbox
// with mocked DOM, strips the trailing main(), and appends asserts in the same scope so they can read
// game.js's alarm state/functions. Run: node web/alarm.headless.mjs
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
// The real RespawnInfo export, for the reinforcement cap/type checks (#128).
sandbox.__respawn = fs.readFileSync(path.join(dir, 'assets', 'respawn.json'), 'utf8');
sandbox.__actors = JSON.parse(fs.readFileSync(path.join(dir, 'assets', 'actors.json'), 'utf8'));

const test = `
;(function(){
  const C = () => ({ width:32, height:24, solid:new Array(32*24).fill(0), tiles:new Array(32*24).fill(0) });
  function reset(room){ alertMode=false; redAlertFlag=false; roomAlert=-1; alertRespawnTimer=0; numRespawnGuards=0;
    items.clear();   // no keycards -> NumRespawnGuards = 0 highest-card + 3 = 3
    guards.length=0; guard=null; currentRoom=room; gameState='play'; assets.collision=C(); snake.x=128; snake.y=100; }

  // --- RedAlertRooms bit table (room 7,11 red; room 0 low) ---
  __check('redAlertBit 7 = red', redAlertBit(7) === true);
  __check('redAlertBit 0 = low', redAlertBit(0) === false);
  __check('redAlertBit 11 = red', redAlertBit(11) === true);

  // --- raise: low vs red ---
  reset(0); raiseAlarm(0);
  __check('raise low: alertMode set, not red', alertMode && !redAlertFlag);
  reset(7); raiseAlarm(7);
  __check('raise red: red flag set', alertMode && redAlertFlag);
  reset(0); raiseAlarm(0); raiseAlarm(7);
  __check('raise is a no-op when already up', roomAlert===0);

  // --- noise (ChkAlertTrigger): secure vs normal ---
  reset(5); chkAlertTrigger();              // room 5 is in ROOM_SHOT_SECURE
  __check('shot in secure room raises no alarm', alertMode===false);
  reset(0); chkAlertTrigger();
  __check('shot in normal room raises the alarm', alertMode===true);
  reset(122); chkAlertTrigger();            // room 122: IsolatedRoom (RoomsMusic&7==1), NOT in RoomShotSecure
  __check('shot in an IsolatedRoom raises no alarm (RoomsMusic&7==1)', alertMode===false);

  // --- red alert arms the card-based reinforcement budget (NumRespawnGuards); low alert doesn't ---
  reset(7); raiseAlarm(7);   // a plain guard SIGHTING in a red-alert room: GuardSetAlarm6 seeds 0x1E (not 0x28)
  __check('red alert sets redAlertFlag + arms reinforcements (timer 0x1E, budget 3)',
    redAlertFlag===true && alertRespawnTimer===0x1E && numRespawnGuards===3);
  // #59: a guard sighting in a red room shows the SIGN but plays the NORMAL alert track (not red music)
  __check('#59 red-room sighting: sign on, but red-alert MUSIC off', redAlertFlag===true && redAlertMusic===false);
  reset(7); raiseAlarm(7, true);   // a CAMERA/LASER trigger (forceRed) -> SetAlertMode5 red-alert music
  __check('#59 a camera/laser trigger plays the red-alert music', redAlertMusic===true);
  reset(0); raiseAlarm(0);
  __check('low alert: redAlertFlag clear, no reinforcement timer', redAlertFlag===false && alertRespawnTimer===0);
  // SetAlertMode2/3/4: the budget is the highest keycard owned + 3, and 0 in room 216.
  reset(0); items.set(SELECTED_CARD1+3, 1); raiseAlarm(0);   // CARD4 (the 4th card)
  __check('NumRespawnGuards = highest keycard (4) + 3', numRespawnGuards===7);
  reset(216); raiseAlarm(216);
  __check('room 216 (4th desert lorry) never respawns', numRespawnGuards===0);

  // --- chkAlarmEnd: a LOW alert ends on leaving / clearing the room; a RED alert PERSISTS across
  //     rooms until its reinforcement budget (NumRespawnGuards) is spent (faithful ChkAlarmEnd) ---
  reset(0); raiseAlarm(0); currentRoom=1; chkAlarmEnd();
  __check('low alert ends on leaving the trigger room', alertMode===false);
  reset(0); raiseAlarm(0); guards.length=0; guard=null; chkAlarmEnd();
  __check('low alert ends when the alert room is cleared', alertMode===false);
  reset(7); raiseAlarm(7); currentRoom=8; chkAlarmEnd();
  __check('red alert PERSISTS across rooms while reinforcements remain', alertMode===true);
  numRespawnGuards=0; chkAlarmEnd(); chkAlarmEnd();   // budget spent -> respawn off, then the room ends it
  __check('red alert ends once the reinforcement budget is spent', alertMode===false && alertRespawnTimer===0);

  // --- guard entered during an alarm starts alerted ---
  reset(0); guardsData = { '0': {x:120,y:100,dir:'left'} }; raiseAlarm(0); guards.length=0; guard=null; currentRoom=0; buildGuard(0); updateGuard();      // TransformAlertGuard, in his first iteration
  __check('guard built alerted during the alarm', guard && guard.state==='alert');

  // --- a killed guard does NOT respawn IN PLACE (chkGuardRespawn removed); reinforcements come
  //     from RespawnInfo spots via respawnTick, not where the guard died ---
  reset(0); guardsData = { '0': {x:120,y:100,dir:'left'} }; raiseAlarm(0); guards.length=0; guard=null; currentRoom=0;
  for(let i=0;i<200;i++){ chkAlarmEnd(); if(guard) updateGuard(); }
  __check('no in-place respawn after a kill (low alert, room clear -> ends)', guard===null && alertMode===false);

  // --- sleeping guard: holds until woken ---
  reset(0); snake.x=210; snake.y=100; guardsData={'0':{x:120,y:100,dir:'left',sleeping:true}}; buildGuardRaw(0); currentRoom=0;
  __check('guard starts asleep', guard.asleep===true);
  updateGuard();
  __check('sleeping guard stays asleep (no alarm, far)', guard.asleep===true && guard.state!=='alert');
  reset(0); snake.x=122; snake.y=100; guardsData={'0':{x:120,y:100,dir:'left',sleeping:true}}; buildGuardRaw(0); currentRoom=0;
  chkTouchEnemies(); updateGuard();             // game order: the touch scan sets the flag updateGuard reads
  __check('touch wakes the sleeping guard and raises the alarm', guard.asleep===false && alertMode===true);

  // --- alarm end reverts guard to patrol + stops alarm ---
  reset(0); guardsData={'0':{x:120,y:100,dir:'left'}}; raiseAlarm(0); guards.length=0; guard=null; currentRoom=2; chkAlarmEnd();
  __check('stopAlarm clears alertMode when leaving (low)', alertMode===false);

  // ==== Alert-guard sub-AI: the RED-ALERT stand-off (guardalert.asm) =======================
  reset(0); assets.collision=C(); guardsData={'0':{x:120,y:100,dir:'left'}}; buildGuardRaw(0); currentRoom=0;
  const ag = guards[0]; enterAlert(ag);
  snake.x=ag.x+8; snake.y=ag.y;                       // right on top of a NORMAL alert guard
  __check('a normal alert guard is never "near" (ChkNearPlayer false -> chases onto Snake)', guardNearPlayer(ag)===false);
  ag.redalert=true;                                   // ID_GUARD_REDALERT keeps its distance
  snake.x=ag.x+0x10; snake.y=ag.y+0x10;
  __check('a red-alert guard within 0x30 on both axes is "near"', guardNearPlayer(ag)===true);
  snake.x=ag.x+0x40; snake.y=ag.y;
  __check('a red-alert guard beyond 0x30 is not near', guardNearPlayer(ag)===false);
  // GuardWalk2 -> SetGuardWalkAway: a near red-alert guard heads AWAY from Snake.
  ag.status='walk'; ag.counter=1; ag.dir='right'; ag.moving=true; snake.x=ag.x+0x10; snake.y=ag.y;
  guardAlertLogic(ag);
  __check('a near red-alert guard walks AWAY from Snake (level with him: he steps aside first, GetOppositePlayer)', ag.dir==='up');
  // GuardWaitShot: a red-alert guard fires AGAIN the moment it resumes from a wait-shot.
  ag.redalert=true; ag.status='waitshot'; ag.counter=1; ag.moving=false; snake.x=ag.x+0x40; snake.y=ag.y; bullets.length=0;
  guardAlertLogic(ag);
  __check('a red-alert guard double-shoots on resuming the chase', ag.status==='walk' && bullets.length>0);
  // a NORMAL guard does not double-shoot on resume.
  ag.redalert=false; ag.status='waitshot'; ag.counter=1; ag.moving=false; bullets.length=0;
  guardAlertLogic(ag);
  __check('a normal guard does NOT double-shoot on resume', ag.status==='walk' && bullets.length===0);

  // ==== ChkGuardWater / MoveAwayExit: an alert guard turns away from an EXIT tile (id 1) ===
  reset(0); const wcoll=C(); const wgx=120, wgy=100;
  wcoll.tiles[(wgy>>3)*wcoll.width + ((wgx-4)>>3)] = 1;   // an exit tile (door/lorry/gap) at the feet
  assets.collision=wcoll;
  guardsData={'0':{x:wgx,y:wgy,dir:'down'}}; buildGuardRaw(0); currentRoom=0;
  const wg=guards[0]; enterAlert(wg); wg.dir='down'; wg.status='walk'; wg.moving=true; wg.counter=5;
  guardAlertLogic(wg);
  __check('an alert guard on an exit tile turns 180° away from it (down -> up)', wg.dir==='up');
  reset(0); assets.collision=C();                         // open floor: no forced turn
  guardsData={'0':{x:120,y:100,dir:'down'}}; buildGuardRaw(0); currentRoom=0;
  const wg2=guards[0]; enterAlert(wg2); snake.x=120; snake.y=160; wg2.dir='down'; wg2.status='walk'; wg2.moving=true; wg2.counter=5;
  guardAlertLogic(wg2);
  __check('no exit tile: the guard keeps chasing (no forced 180°)', wg2.dir==='down');

  // ==== GuardWaitChkAlert (status-4 init beat) + the alarm trigger ====
  reset(0); assets.collision=C(); guardsData={'0':{x:120,y:100,dir:'left'}}; buildGuardRaw(0); currentRoom=0;
  const wa=guards[0]; alertMode=false; enterAlert(wa);   // transform-to-alert without the alarm up yet
  __check('a freshly-alerted guard starts in the status-4 wait-check-alert beat', wa.status==='waitalert' && wa.alertWait===1);
  guardAlertLogic(wa);
  __check('after the beat it enters the chase and TRIGGERS the alarm', wa.status==='walk' && alertMode===true);

  // ==== SetRespawnTime: per-room reinforcement-schedule override at alert-guard init ====
  // SetRespawnTime fires at alert-guard INIT (enterAlert), not at the alarm itself (#110): raiseAlarm
  // sets the card budget, then the guard that alerts applies the per-room override.
  reset(0); items.clear(); currentRoom=187; guardsData={'187':{x:120,y:100,dir:'left'}}; buildGuardRaw(187);
  raiseAlarm(187); enterAlert(guards[0]);                 // base budget 3, then InitGuardAlert overrides
  __check('SetRespawnTime: room 187 overrides the budget to 10', numRespawnGuards===0x0A);
  __check('SetRespawnTime: room 187 sets a random timer 0x10..0x1F', alertRespawnTimer>=0x10 && alertRespawnTimer<=0x1F);
  reset(0); currentRoom=92; guardsData={'92':{x:120,y:100,dir:'left'}}; buildGuardRaw(92);
  raiseAlarm(92); enterAlert(guards[0]);
  __check('SetRespawnTime: roof building 2 (rooms 88-92) also gets the budget-10 override', numRespawnGuards===0x0A);
  reset(0); currentRoom=216; guardsData={'216':{x:120,y:100,dir:'left'}}; buildGuardRaw(216);
  raiseAlarm(216); enterAlert(guards[0]);
  __check('SetRespawnTime: room 216 keeps no respawn (budget + timer 0)', numRespawnGuards===0 && alertRespawnTimer===0);
  reset(0); currentRoom=50; guardsData={'50':{x:120,y:100,dir:'left'}}; buildGuardRaw(50);
  raiseAlarm(50); enterAlert(guards[0]);                  // a non-special room keeps the card budget (3)
  __check('SetRespawnTime: a non-special room keeps the card-based budget', numRespawnGuards===3);

  // ==== #110: multi-guard sighting — the SEER alerts, not the global guards[0] ====
  reset(0); assets.collision=C(); currentRoom=0; snake.anim=ANIM_NORMAL; snake.state='idle';
  snake.x=60; snake.y=100; snake.dir='left';
  const farG  = makeGuard({ x:200, y:60,  dir:'left', path:[[200,60],[120,60]] });   // upper row: cannot see Snake
  const nearG = makeGuard({ x:120, y:100, dir:'left', path:[[40,100],[120,100]] });  // Snake's row, facing him: sees
  guards=[farG, nearG]; guard=guards[0]; respawnData={0:{id:0x0A,locs:[]},5:{id:0x0A,locs:[]}};     // what TransformAlertGuard makes of them
  tickCounter=0; updateGuard();
  __check('#110 the guard that SEES Snake is the one that alerts + flashes "!" (not guards[0])',
    nearG.state==='alert' && alertSign && alertSign.x===128 && alertSign.y===72 && farG.state!=='alert',
    'near='+nearG.state+' far='+farG.state);
  __check('#110 the seer does not keep patrolling (it faces Snake and reacts)',
    nearG.dir==='left' && nearG.state==='alert');
  tickCounter=0; updateGuard();                            // the other guard joins via the alertMode branch
  __check('#110 the second guard joins the alert the next iteration', farG.state==='alert');
  __check('...without a second "!": GuardSetAlarm returns when the alarm is on', alertSign && alertSign.x===128 && alertSign.y===72);

  // ==== #110 (regression): a normal sighting in a room that merely HAS a RespawnInfo entry must NOT
  //      end the alarm the instant it is raised. ChkAlarmEnd2 counts CountEnemyType(RespawnInfo.id) —
  //      the ALERTED guards (TransformAlertGuard re-IDs a patrolling guard to that type the moment it
  //      alerts), not only the spawned reinforcements. Counting only reinforcements ended the alarm the
  //      same tick it was raised in EVERY room with a respawn entry (room 1 has one, id 0x0A); stopAlarm
  //      then teleported the seer back to its patrol start every frame — the "alerts, runs at me, then
  //      jumps back to a previous spot" of #110. ====
  reset(0); assets.collision=C(); currentRoom=0; snake.anim=ANIM_NORMAL; snake.state='idle';
  respawnData = { '0': { id: 0x0A, locs: [[64,16],[240,144]] } };  // room 0 now HAS a respawn entry (like room 1)
  snake.x=60; snake.y=100; snake.dir='left';
  const seer = makeGuard({ x:120, y:100, dir:'left', path:[[40,100],[200,100]] });  // patrols (path[0]=[40,100]) and sees Snake
  guards=[seer]; guard=guards[0];
  tickCounter=0; updateGuard();                            // sees Snake -> raiseAlarm + enterAlert(seer)
  __check('#110 a patrol guard in a respawn-entry room alerts on sighting', seer.state==='alert' && alertMode===true);
  const seerX=seer.x, seerY=seer.y;                        // its chase position the moment before the alarm check
  chkAlarmEnd();                                           // the next-frame alarm check must NOT end it
  __check('#110 the alarm does NOT end the instant a normal sighting raises it (respawn-entry room)', alertMode===true);
  __check('#110 the alerted seer is NOT snapped back to its patrol start (path[0]=[40,100])',
    seer.state==='alert' && seer.x===seerX && seer.y===seerY, 'pos='+seer.x+','+seer.y);
  guards.length=0; guard=null; chkAlarmEnd();              // ends only once the room is cleared of alerted enemies
  __check('#110 the alarm ends once the respawn-entry room is cleared of alerted enemies', alertMode===false);

  // ==== #110 (regression): the end of the alarm does not touch the guards (StopAlert, #159) ====
  reset(0); assets.collision=C(); currentRoom=0; respawnData=null;
  const g0 = makeGuard({ x:120, y:100, dir:'left', path:[[120,100],[40,100]] });
  const g1 = makeGuard({ x:200, y:60,  dir:'left', path:[[200,60],[120,60]] });
  guards=[g0, g1]; guard=guards[0];
  raiseAlarm(0); enterAlert(g0); enterAlert(g1);
  currentRoom=2; chkAlarmEnd();                            // leaving the trigger room ends the (low) alarm
  __check('#159 the alarm is over, but alarmed guards stay where they are and keep chasing',
    !alertMode && g0.state==='alert' && g1.state==='alert' && g0.x===120 && g1.x===200, 'g0='+g0.state+' g1='+g1.state);
  respawnData = null;

  // ==== Exact LOS / sight bands (chkdiscover.asm ChkView*) ================================
  reset(0); assets.collision=C(); currentRoom=0; snake.anim=ANIM_NORMAL; snake.state='idle';
  guardsData={'0':{x:120,y:100,dir:'up'}}; buildGuardRaw(0); const lg=guards[0]; lg.touched=false;
  lg.dir='up'; snake.y=80;                              // Snake above a guard looking up
  snake.x=120+7; __check('LOS up: |dx|=7 is inside the ±8 band', guardSeesSnake(lg)===true);
  snake.x=120+8; __check('LOS up: |dx|=8 is outside the band (strict < 8)', guardSeesSnake(lg)===false);
  // the up/left vs down/right level-row asymmetry (ROM ret c vs ret nc)
  snake.x=120; snake.y=100;                             // exactly level with the guard
  lg.dir='up';   __check('LOS up includes the exactly-level row', guardSeesSnake(lg)===true);
  lg.dir='down'; __check('LOS down excludes the exactly-level row', guardSeesSnake(lg)===false);
  // guard horizontal band = 6
  lg.dir='left'; snake.x=80; snake.y=100;
  snake.y=100+5; __check('LOS left (guard): |dy|=5 is inside the ±6 band', guardSeesSnake(lg)===true);
  snake.y=100+6; __check('LOS left (guard): |dy|=6 is outside the band', guardSeesSnake(lg)===false);
  // #101: the handrail see-through (LOS_SEETHROUGH) applies only in the Building tileset (id 0),
  // matching ChkViewObstacles (CurrentTileSet == 0) — not a hardcoded water-room set.
  reset(0); const lc=C(); currentRoom=105;             // 105 is a Building-tileset room (roomTileset 0)
  lc.solid[(100>>3)*lc.width + ((120>>3)-2)]=1;        // a solid cell two tiles left of the guard
  lc.tiles[(100>>3)*lc.width + ((120>>3)-2)]=0x6B;     // ...that is a RAILING tile
  assets.collision=lc; guardsData={'105':{x:120,y:100,dir:'left'}}; buildGuardRaw(105); currentRoom=105;
  const rg=guards[0]; rg.touched=false; rg.dir='left'; snake.x=80; snake.y=100;
  __check('#101 LOS sees THROUGH a railing in a Building-tileset room (105)', guardSeesSnake(rg)===true);
  lc.tiles[(100>>3)*lc.width + ((120>>3)-2)]=0x55;     // a plain solid wall tile (not see-through)
  __check('LOS is blocked by a solid non-railing wall', guardSeesSnake(rg)===false);
  lc.tiles[(100>>3)*lc.width + ((120>>3)-2)]=0x6B; currentRoom=100;   // room 100 is NOT the Building tileset
  __check('#101 the railing BLOCKS LOS outside the Building tileset (room 100)', guardSeesSnake(rg)===false);

  // ==== ListenShotsChkTouch: an exploding shot's NOISE wakes sleeping guards / sentinels ====
  reset(0); assets.collision=C(); snake.x=10; snake.y=10;   // Snake far away (no LOS, no touch)
  guardsData={'0':{x:120,y:100,dir:'left',sleeping:true}}; buildGuardRaw(0); currentRoom=0;
  const sgz=guards[0]; sgz.touched=false; selectedWeapon=0; invSuppressor=false; playerShots.length=0;
  __check('no shot in flight: nothing to hear', listenShotsChkTouch(sgz)===false);
  shotStatus.fill(0); playerShots.push({status:0});          // a flying (non-exploding) shot
  __check('a flying shot is not heard (only status 1 = it goes off)', listenShotsChkTouch(sgz)===false);
  playerShots.length=0; playerShots.push({status:2});        // the explosion that is left of a rocket
  __check('what is left of an explosion is not heard', listenShotsChkTouch(sgz)===false);
  playerShots[0].type=GRENADE_LAUNCHER; __check('...but a grenade is, all the time that it explodes', listenShotsChkTouch(sgz)===true);
  playerShots.length=0; playerShots.push({status:1});        // the wall or the fuse sets it off
  __check('an exploding shot is heard', listenShotsChkTouch(sgz)===true);
  playerShots.length=0; __check('nothing in flight: the empty place is not heard', listenShotsChkTouch(sgz)===false);
  playerShots.push({status:0,slot:1}); shotStatus[2]=1; __check('ROM quirk: after a shot in flight the old status of an empty place is', listenShotsChkTouch(sgz)===true);
  shotStatus.fill(0); playerShots.length=0; playerShots.push({status:1});
  selectedWeapon=HAND_GUN; invSuppressor=true;               // suppressor gate (handgun/SMG)
  __check('a silenced handgun/SMG suppresses the noise discovery', listenShotsChkTouch(sgz)===false);
  selectedWeapon=ROCKET_LAUNCHER;                            // a loud weapon is never gated
  __check('a loud weapon is heard regardless of the suppressor', listenShotsChkTouch(sgz)===true);
  // integration: GuardSleeping wakes + alarms on the explosion
  selectedWeapon=0; invSuppressor=false; alertMode=false; redAlertFlag=false; roomAlert=-1;
  alertRespawnTimer=0; numRespawnGuards=0; sgz.asleep=true;
  updateGuard();
  __check('GuardSleeping: an exploding shot wakes the guard and raises the alarm', sgz.asleep===false && alertMode===true);
  // integration: a SENTINEL raises the alarm on the explosion (SentinelLogic -> ListenShotsChkTouch)
  reset(0); assets.collision=C(); snake.x=10; snake.y=10;
  guardsData={'0':{x:120,y:100,dir:'left',sentinel:true,dirs:[1,4,2,3]}}; buildGuardRaw(0); currentRoom=0;
  playerShots.length=0; playerShots.push({status:1});
  updateGuard(); __check('SentinelLogic: outside room 140 a sentinel hears nothing', alertMode===false);
  currentRoom=140; updateGuard(); currentRoom=0;
  __check('SentinelLogic: an exploding shot raises the alarm', alertMode===true);
  playerShots.length=0;

  // ==== InitGuardAlert2/3 / ChkDismissGuard: lorry-interior alert-guard dedup (rooms 127/131/132) ==
  reset(0); assets.collision=C(); currentRoom=127; guardExitedLorry=[false,false,false];
  guardsData={'127':{x:120,y:100,dir:'left'}}; buildGuardRaw(127); const ld1=guards[0];
  enterAlert(ld1);                                          // flag clear, alarm down -> not dismissed
  __check('lorry room 127: a guard alerts normally when its soldier has NOT exited', guards.length===1 && ld1.state==='alert');
  reset(0); assets.collision=C(); currentRoom=127; guardExitedLorry=[true,false,false];
  guardsData={'127':{x:120,y:100,dir:'left'}}; buildGuardRaw(127); const ld2=guards[0];
  enterAlert(ld2);                                          // soldier already exited -> dismissed
  __check('lorry room 127: the guard is DISMISSED when its soldier already exited', guards.length===0);
  reset(0); assets.collision=C(); currentRoom=131; guardExitedLorry=[false,true,false]; alertMode=true;
  guardsData={'131':{x:120,y:100,dir:'left'}}; buildGuardRaw(131); const ld3=guards[0];
  enterAlert(ld3);                                          // alarm already up -> InitGuardAlert skips the check
  __check('the lorry dismiss is skipped once the alarm is already up', guards.length===1 && ld3.state==='alert');
  guardExitedLorry=[false,false,false]; alertMode=false;

  respawnData={5:{id:0x0A,locs:[]}};
  // ==== Multi-guard rooms (the room actor lists spawn EVERY guard) =========================
  reset(5); guardsData = {};
  actorsData = { 5: { guards: [
    { y: 100, x: 80,  fast: false, path: [[100, 40], [100, 120]] },
    { y: 140, x: 180, fast: true,  path: [[140, 180], [60, 180]] },
  ], prisoners: [] } };
  currentRoom = 5; buildGuard(5);
  __check('a 2-guard room spawns BOTH with their paths',
    guards.length === 2 && guard === guards[0] && guards[1].speed > guards[0].speed,
    'n='+guards.length);
  const ax = guards[0].x, by = guards[1].y;
  for (let i = 0; i < 60; i++) updateGuard();
  __check('both patrol independently', guards[0].x !== ax && guards[1].y !== by,
    guards[0].x+','+guards[1].y);
  raiseAlarm(5);
  updateGuard();
  __check('the alarm alerts every guard', guards.every((g) => g.state === 'alert'));
  guards[0].life = 0; guards[0].stunnedCnt = 0;
  updateGuard(); chkAlarmEnd();
  __check('one down: the other keeps the alarm alive', guards.length === 1 && alertMode === true);
  __check('the guard alias tracks the survivor', guard === guards[0]);
  guards[0].life = 0;
  updateGuard(); chkAlarmEnd();
  __check('room cleared: the alarm ends', guards.length === 0 && alertMode === false);

  // #39: ChkWaitPathPoint stop + GuardPatrolTurn/Wait two-phase look-around (deterministic via stubbed RNG)
  actorsData = null; alertMode = false; redAlertFlag = false;
  snake.x = 240; snake.y = 10;                                   // far away: no LOS during the look
  guardsData = { '0': { x: 100, y: 100, dir: 'up', path: [[100,100],[100,60]] } };
  currentRoom = 0; buildGuard(0);
  const g39 = guards[0];
  const _rnd = Math.random; Math.random = () => 0.9;            // bit 0 of the R register set: ChkWaitPathPoint STOPS
  updateGuard();                                                // spawns on point 0 -> reach -> face new dir (up) -> stop
  __check('#39 a stop enters the look (phase 1, facing the travel dir up)',
    g39.lookPhase === 1 && g39.dir === 'up' && g39.waitTimer === 0x10);
  // #100: the 0x10 look timer ticks at the ~30Hz ROM iteration; keep tickCounter even so each
  // updateGuard() lands on the iteration boundary (0x10 iterations = one look phase).
  tickCounter = 0;
  for (let i = 0; i < 0x10; i++) { updateGuard(); tickCounter = (tickCounter + 2) & 0xff; }
  __check('#39 after 0x10 it turns to look perpendicular (up -> left), phase 2',
    g39.lookPhase === 2 && g39.dir === 'left');
  for (let i = 0; i < 0x10; i++) { updateGuard(); tickCounter = (tickCounter + 2) & 0xff; }
  __check('#39 after another 0x10 it restores the travel facing (up) and resumes patrol',
    g39.lookPhase === 0 && g39.dir === 'up');
  // and the ~50% walk-through: an even number keeps the guard moving (no stop)
  Math.random = () => 0.1;
  buildGuard(0); const g39b = guards[0]; updateGuard();
  __check('#39 an even random number does NOT stop him (keeps walking)', g39b.lookPhase === 0);
  Math.random = _rnd;

  // ===== #100 the guard timers last ROM iterations =====
  // Steps EVERY 60Hz tick, odd ones included: the #39 test above only visits even ticks, so it
  // would pass with the (tickCounter & 1) gates removed. Starting on an odd tick makes N
  // iterations take exactly 2N ticks.
  const ticksUntil = (done) => {
    let n = 0;
    do { updateGuard(); tickCounter = (tickCounter + 1) & 0xff; n++; } while (!done() && n < 2000);
    return n;
  };
  Math.random = () => 0.9;                                      // ChkWaitPathPoint STOPS
  buildGuard(0); const g100 = guards[0];
  tickCounter = 0; updateGuard(); tickCounter = 1;              // reach point 0 -> look phase 1
  const turn = ticksUntil(() => g100.lookPhase === 2);
  __check('#100 GuardPatrolTurn holds for Wait = 0x10 iterations ', turn === 16, 'ticks=' + turn);
  const wait = ticksUntil(() => g100.lookPhase === 0);
  __check('#100 GuardPatrolWait holds for Wait = 0x10 iterations ', wait === 16, 'ticks=' + wait);

  guardsData = { '0': { x: 100, y: 100, dir: 'down', sleeping: true, path: [[100,100]] } };
  buildGuard(0); const z100 = guards[0];
  tickCounter = 1;
  const slept = ticksUntil(() => !z100.asleep);
  __check('#100 GuardSleeping: SleepingTime 0 = 256 iterations', slept === 256, 'ticks=' + slept);
  __check('#100 ...and he wakes by himself, without an alarm', alertMode === false);
  const awake = ticksUntil(() => z100.asleep);
  __check('#100 ChkSleepyGuard: AwakeTime 0xC0 = 192 iterations, after the one in which he wakes', awake === 193, 'ticks=' + awake);
  const again = ticksUntil(() => !z100.asleep);
  __check('#100 the next sleep lasts 256 iterations again', again === 256, 'ticks=' + again);
  // InitGuard (rooms 26/85/138): he starts awake for a random 5 or 40h iterations, then GuardSleeping
  // seeds 0C0h for every later awake span.
  guardsData = { '0': { x: 100, y: 100, dir: 'down', sleeping: true, sleepAwake: true, path: [[100,100]] } };
  for (const [name, r, iters] of [['short', 0, 5], ['long', 1 / 128, 0x40]]) {   // R = 0 / 1
    Math.random = () => r;
    buildGuard(0); const f100 = guards[0]; tickCounter = 1;
    const first = f100.asleep ? 0 : ticksUntil(() => f100.asleep);
    __check('InitGuard: the ' + name + ' first awake span is ' + iters + ' iterations', first === iters, 'ticks=' + first);
    ticksUntil(() => !f100.asleep);
    const later = ticksUntil(() => f100.asleep);
    __check('...and after a sleep he stays awake for 0xC0 iterations (' + name + ')', later === 193, 'ticks=' + later);
  }

  // ===== room 140: the sleepers in the mines room are SENTINELS and never wake by themselves =====
  actorsData = __actors; guardsData = {}; currentRoom = 140; buildGuardRaw(140);
  snake.x = 8; snake.y = 8;
  __check('room 140 places 3 sleeping sentinels', guards.length === 3 && guards.every((g) => g.asleep && g.sentinel));
  __check('they face right, right, left (Path data 3, 3, 2)', guards.map((g) => g.dir).join() === 'right,right,left',
    guards.map((g) => g.dir).join());
  tickCounter = 1;
  const woke = ticksUntil(() => guards.some((g) => !g.asleep));
  __check('room 140: still asleep after 2000 ticks, no text or alarm', woke === 2000 && !alertMode, 'ticks=' + woke);
  const s140 = guards[0]; snake.x = s140.x; snake.y = s140.y; snake.invulnTimer = 0; chkTouchEnemies(); updateGuard();
  __check('room 140: touching one wakes him and raises the alarm', !s140.asleep && alertMode === true);
  alertMode = false; redAlertFlag = false; actorsData = null; snake.x = 240; snake.y = 10; currentRoom = 0;
  tickCounter = 0;                                              // back to even: later checks step on it
  Math.random = _rnd;

  actorsData = null;

  // ===== #12 the alert LEVEL for the reported room 128 =====
  // GuardSetAlarm (chkdiscover.asm:327-336): only rooms < 128 have a predefined level; every room
  // from 128 up is forced to a LOW alert (no reinforcements). The bit table is MSB-first per byte.
  __check('#12 rooms >= 128 are always LOW alert (the ROM boundary)',
    !redAlertBit(128) && !redAlertBit(129) && !redAlertBit(150) && !redAlertBit(200));
  __check('#12 room 127 is still read from the table (boundary is < 128, not <= 128)',
    redAlertBit(127) === true);
  reset(128); raiseAlarm(128);
  __check('#12 a guard sighting in room 128 raises a LOW alert with NO reinforcements',
    alertMode && !redAlertFlag && !redAlertMusic && alertRespawnTimer === 0,
    'red=' + redAlertFlag + ' timer=' + alertRespawnTimer);
  reset(128); raiseAlarm(128, false, 0x5A);
  __check('#12 gunfire in room 128 still seeds 0x5A but stays a LOW alert (#28 seeds are per-source)',
    !redAlertFlag && alertRespawnTimer === 0x5A);
  reset(128); raiseAlarm(128, true);
  __check('#12 a camera/laser in room 128 DOES force red (SetAlertMode5 overrides the table)',
    redAlertFlag && redAlertMusic);
  // A LOW alert raised elsewhere must not follow you in: ChkAlarmEnd clears it on leaving.
  reset(5); currentRoom = 5; raiseAlarm(5);
  __check('#12 room 5 raises a LOW alert', alertMode && !redAlertFlag);
  currentRoom = 128; chkAlarmEnd();
  __check('#12 that low alert ENDS on entering 128 (it cannot look like a wrong level there)',
    !alertMode && !redAlertFlag);

  // ===== ChkActorExitRoom: chasers and dogs walk out of the room and are gone (0.13.5) =====
  { const out={}; for (const [d,x,y] of [['left',20,100],['right',240,100],['up',120,15],['down',120,180]]) {
      reset(0); assets.collision=C(); guardsData={'0':{x,y,dir:d}}; buildGuardRaw(0); currentRoom=0; alertMode=true; roomAlert=0; const g=guards[0]; enterAlert(g);
      for (let i=0;i<60 && guards.length;i++) { setDirFast(g,d); g.status='walk'; g.moving=true; g.counter=99; updateGuard(); }
      out[d]=guards.length; }
    __check('a chasing guard can leave the room left and right and is then gone; above and below the map is tile 0, a wall', JSON.stringify(out)==='{"left":0,"right":0,"up":1,"down":1}', JSON.stringify(out));
    reset(0); const w=C(); for (let y=0;y<w.height;y++) w.solid[y*w.width]=1; assets.collision=w; const g=makeGuard({x:240,y:100,dir:'right',speed:1,path:[[240,100]]});
    __check('...but not where the tile at the other end of the row is a wall (the lookup wraps)', !chaserBlocked(240,100,'right') && chaserBlocked(250,100,'right'));
    reset(0); assets.collision=C(); snake.x=120; snake.y=100; dogs=[{x:9,y:40,vx:-3,vy:0,anim:0,life:2,status:2,wait:20,dir:3,basement:false}]; for (let i=0;i<8;i++) { tickCounter=0; dogTick(); }
    __check('a dog that runs out of the room is gone', dogs.length===0, JSON.stringify(dogs)); dogs=[]; }

  // ===== Reinforcements: cap, counted type, and the spawned actor (#128) =====
  respawnData = JSON.parse(__respawn);          // the real table, not the stub above
  // ChkRespawnEnemy: B = 3 for ID_GUARD_REDALERT/ID_JETPACK else 4, compared against
  // CountEnemyType(RespawnInfo id) — NOT against every guard in the room.
  __check('#128 the RespawnInfo ids are the three the table uses',
    ID_GUARD_ALERT_R === 10 && ID_GUARD_REDALERT_R === 11 && ID_JETPACK_R === 22);
  const spawnRun = (room, iters) => {
    reset(room); currentRoom = room; guards = []; guard = null; jetpacks = [];
    raiseAlarm(room, false, 0x1E);               // arm reinforcements
    bullets.length = 0;
    numRespawnGuards = 99;                       // keep the budget out of the way
    for (let t = 0; t < iters; t++) { tickCounter = (tickCounter + 2) & 0xff; respawnTick(); }
    return { guards: guards.length, jets: jetpacks.length };
  };
  // id 10 (ID_GUARD_ALERT) -> cap 4. Room 7 is id 10 but NOT a red-alert room: the old code took
  // the cap from redAlertFlag and stopped at 3.
  let r7 = spawnRun(7, 400);
  __check('#128 an id-10 room fills to FOUR reinforcements (cap from the id, not the room bit)',
    r7.guards === 4, 'n=' + r7.guards);
  // id 11 (ID_GUARD_REDALERT) -> cap 3. Room 24 is id 11.
  let r24 = spawnRun(24, 400);
  __check('#128 an id-11 room stops at THREE', r24.guards === 3, 'n=' + r24.guards);
  // Patrolling guards must NOT eat the cap — only alerted/reinforcement actors count.
  reset(7); currentRoom = 7; jetpacks = []; bullets.length = 0;
  guards = [makeGuard({ x: 40, y: 40, path: [[40,40]] }), makeGuard({ x: 60, y: 60, path: [[60,60]] })];
  guards.forEach((g) => { g.state = 'patrol'; });
  guard = guards[0];
  raiseAlarm(7, false, 0x1E); numRespawnGuards = 99;
  guards.forEach((g) => { g.state = 'patrol'; });   // keep them on patrol for the test
  for (let t = 0; t < 400; t++) { tickCounter = (tickCounter + 2) & 0xff; respawnTick(); }
  const reinf = guards.filter((g) => g.id === ID_GUARD_ALERT).length;
  __check('#128 guards still on patrol do not consume the reinforcement cap',
    reinf === 4, 'reinforcements=' + reinf + ' total=' + guards.length);
  // id 22 (ID_JETPACK) -> a flying trooper, cap 3. Rooms 40/41/42/44/48/89/92.
  let r40 = spawnRun(40, 400);
  __check('#128 an id-22 room sends JETPACK troopers, not foot soldiers',
    r40.jets === 3 && r40.guards === 0, 'jets=' + r40.jets + ' guards=' + r40.guards);

  // ===== SetAreaMusic2-5: which rooms end the alarm at the door, with and without the transmitter (#164) =====
  {
    for (const n of [2, 9, 28, 54, 64, 93]) if (!rooms.get(n)) rooms.set(n, { img: null, collision: null });
    const enter = (n, on, bug) => { reset(1); transmiTaken = bug; alertMode = on; roomAlert = on ? 1 : -1; alertRespawnTimer = on ? 0x28 : 0; numRespawnGuards = on ? 5 : 0; setRoom(n); const r = alertMode; transmiTaken = false; return r; };
    __check('#164 a red alarm goes on in rooms 2 and 28', enter(2, true, false) && enter(28, true, false));
    __check('#164 it ends in the basement (54), the desert (64), the courtyard (9) and building 3 (93)', [54, 64, 9, 93].every((n) => !enter(n, true, false)));
    __check('#164 the transmitter switches it on in room 2, off in 54, 64 and 9', enter(2, false, true) && [54, 64, 9].every((n) => !enter(n, true, true)));
    reset(150); currentRoom = 150; alertMode = true; roomAlert = 1; alertRespawnTimer = 0x28; numRespawnGuards = 5;
    guards = [makeGuard({ x: 40, y: 40, path: [[40, 40]] })]; guards[0].silencer = true; guard = guards[0]; killGuard(guard);
    __check('#164 the last of the four guards of room 150 ends it', !alertMode && roomItems[0] && roomItems[0].id === 8);
    reset(20); currentRoom = 20; alertMode = true; roomAlert = 1; alertRespawnTimer = 0x28; numRespawnGuards = 5; buildBoss(20); mgkDead = false; buildBoss(20); boss.life = 0; bossTick();
    __check('#164 so does beating a boss', !alertMode && mgkDead); mgkDead = false; boss = null;
  }

  // ===== ChkAlarmEnd2's room rules (#128) =====
  // Rooms >= 188 (except 216) stop the alarm once respawning is off.
  reset(190); currentRoom = 190; guards = [makeGuard({ x: 40, y: 40, path: [[40,40]] })];
  guard = guards[0]; guard.state = 'alert';
  raiseAlarm(190); alertRespawnTimer = 0; roomAlert = 190;
  chkAlarmEnd();
  __check('#128 a room >= 188 ends the alarm even with an alerted guard present',
    alertMode === false, 'alert=' + alertMode);
  // ...but a room below 188 keeps it while an alerted guard remains.
  reset(7); currentRoom = 7; guards = [makeGuard({ x: 40, y: 40, path: [[40,40]] })];
  guard = guards[0]; transformAlertGuard(guard);
  raiseAlarm(7); alertRespawnTimer = 0; roomAlert = 7;
  chkAlarmEnd();
  __check('#128 a room < 188 holds the alarm while its alert enemies live', alertMode === true);

  // ===== #153 / #154: guard types and the alarm transformation =====
  actorsData = __actors;
  const T = (room) => { reset(room); currentRoom = room; assets.collision = C(); buildGuardRaw(room); return guards; };
  const ids = (room) => T(room).map((g) => g.id.toString(16) + ':' + g.life).join(' ');
  __check('#154 placed guards carry the ROM id and its life', ids(1) === '5:2 4:2 5:2' && ids(108) === 'b:4 b:4 b:4' && ids(216) === 'b:4 b:4 b:4' && ids(127) === 'a:2' && ids(90).startsWith('d:4') && ids(150) === '39:4 39:4 39:4 39:4',
    [1, 108, 216, 127, 90, 150].map(ids).join(' | '));
  { T(22); const g = guards[0]; g.x = 101; g.y = 61; g.life = 1; snake.x = 100; snake.y = 150; raiseAlarm(22); numRespawnGuards = 5; tickCounter = 1; updateGuardOne(g);
    __check('#153 in room 22 the alarm makes a RED guard of him: even coordinates, facing Snake, his life kept', g.id === ID_GUARD_REDALERT && g.redalert && g.life === 1 && g.x === 100 && g.y === 60 && g.dir === 'down' && g.moving && g.vx === 0 && g.vy === 0, JSON.stringify([g.id, g.redalert, g.life, g.x, g.y, g.dir, g.moving]));
    tickCounter = 2; updateGuardOne(g); __check('#153 ...and he decides in the next iteration (it was 20 later)', g.status !== 'walk' || g.counter > 1, g.status + ' ' + g.counter);
    killGuard(g); __check('#153 killing a transformed guard spends one from the limit', numRespawnGuards === 4, 'left=' + numRespawnGuards); }
  { T(1); const g = guards[0]; numRespawnGuards = 5; killGuard(g); __check('#153 killing a guard on patrol does not', numRespawnGuards === 5);
    raiseAlarm(1); transformAlertGuard(guards[0]); __check('#153 room 1 gives the ordinary alarm guard', guards[0].id === ID_GUARD_ALERT && !guards[0].redalert); }
  { reset(88); currentRoom = 88; const g = makeGuard({ x: 100, y: 60, shooter: true, id: ID_SHOOTER, path: [[100, 60]] }); guards = [g]; alertRespawnTimer = 0x80; numRespawnGuards = 7; transformAlertGuard(g, ID_GUARD_ALERT);
    __check('#153 a transformation leaves the reinforcement timer alone (SetRespawnTime is InitGuardAlert only)', alertRespawnTimer === 0x80 && numRespawnGuards === 7 && g.id === ID_GUARD_ALERT && g.life === 4); }
  { reset(150); currentRoom = 150; const g = makeGuard({ x: 100, y: 60, silencer: true, id: ID_GUARD_SILENCER, path: [[100, 60]] }); guards = [g]; numRespawnGuards = 3; transformAlertGuard(g, ID_GUARD_SILENCER); killGuard(g);
    __check('#153 a silencer guard keeps his id and does not count', g.id === ID_GUARD_SILENCER && numRespawnGuards === 3); }
  { const r = spawnRun(24, 400); __check('#154 red reinforcements have 4 life points', r.guards === 3 && guards.every((g) => g.life === 4 && g.redalert)); }
})();
`;

vm.createContext(sandbox);
try { vm.runInContext(src + test, sandbox, { filename: 'game.js+test' }); }
catch (e) { console.error('HARNESS ERROR:', e); process.exit(2); }

let pass = 0;
for (const r of results) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  ['+r.extra+']' : '')); if (r.ok) pass++; }
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
