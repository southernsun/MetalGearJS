// Headless verification for the roof traversal: bridges (BridgeLogic + ChkOnBridge),
// the parachute fall chain (ChkParachute/NextParachuteRoom/SetLandingRoom + FreeFall),
// the room-53 air flow (ChkRoofAirFlow/AirFlowLogic + the bomb suit gate), the jetpack
// event (room 40: descend -> the power switch -> takeoff -> hover), and sentinels.
// Run: node web/roof.headless.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const recCtx = new Proxy({ fillStyle: 0, strokeStyle: 0, lineWidth: 1 }, {
  get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => (t[k] = v, true),
});
const el = () => ({ getContext: () => recCtx, addEventListener(){}, classList:{add(){},remove(){}}, style:{}, blur(){}, width:0, height:0 });
const sandbox = {
  console, Math, Date, JSON, Set, Map, Array, Object, URLSearchParams, isNaN, parseInt, parseFloat,
  requestAnimationFrame: () => 0,
  document: { getElementById: () => el(), addEventListener(){} },
  window: { addEventListener(){}, AudioContext: undefined, webkitAudioContext: undefined },
  location: { search: '', hash: '', href: '' },
  fetch: () => Promise.reject(new Error('no fetch')),
  Image: class { set src(_) {} },
  performance: { now: () => 0 },
};
sandbox.globalThis = sandbox;
sandbox.__actors = fs.readFileSync(path.join(dir, 'assets', 'actors.json'), 'utf8');

let src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '\n');
const results = [];
sandbox.__check = (name, cond, extra='') => results.push({ name, ok: !!cond, extra });

const test = `
;(function(){
  const C = () => ({ width:32, height:24, solid:new Array(32*24).fill(0), tiles:new Array(32*24).fill(0) });
  actorsData = JSON.parse(__actors);
  for (const r of [204, 5, 6, 10, 45, 53, 40]) rooms.set(r, { img:null, collision:C() });
  gameState='play'; assets.collision=C();
  const iter2 = (fn, n) => { for (let i=0;i<(n||1);i++) { tickCounter=(tickCounter+2)&0xfe; fn(); chkTouchEnemies(); } };   // one ROM iteration: EnemiesLogic, then ChkTouchEnemies

  // ==== Bridges (rooms 45/46) ====
  currentRoom=45; buildBridges(45);
  __check('room 45 places its EIGHT bridge segments', roofBridges.length===8);
  __check('per-index speeds (BridgesSpeeds 0x40..0x100)',
    Math.abs(roofBridges[0].vx)===0x40/256 && Math.abs(roofBridges[3].vx)===1);
  const sign0 = Math.sign(roofBridges[0].vx);
  snake.x=999; snake.y=999;
  iter2(bridgeTick, 0x20);
  __check('all segments reverse together every 0x20 iterations', Math.sign(roofBridges[0].vx)===-sign0);
  // on a segment: protected from the chasm but NOT carried (SetOnBridge is only a flag)
  assets.collision.tiles.fill(1);
  const b=roofBridges[0]; snake.x=Math.round(b.x); snake.y=b.y;
  const sx=snake.x;
  iter2(bridgeTick, 4);
  __check('on a segment (shape 7): no fall and NOT carried (SetOnBridge only flags)',
    currentRoom===45 && snake.x===sx, 'room='+currentRoom+' x='+snake.x+' was '+sx);
  // the seam between two segments (b.y+8 == next.y-8): the boundary row is covered
  snake.y=b.y+8;
  iter2(bridgeTick, 1);
  __check('the segment seams (the +-8 boundary rows) are covered — no phantom fall',
    currentRoom===45, 'room='+currentRoom);
  // the fall: chasm tiles (1) with no segment underfoot
  for (const bb of roofBridges) bb.y = 999;
  selectedItem = 0;
  assets.collision.tiles.fill(1);
  snake.x=128; snake.y=100; snake.life=24; snake.invulnTimer=0;
  iter2(bridgeTick, 1); chkOnBridge();
  __check('missing the bridges over the chasm = the FreeFall (no parachute): dead in room 5',
    currentRoom===5 && (snake.life===0 || gameState==='dead'), 'room='+currentRoom+' life='+snake.life);

  // ==== The parachute chain ====
  gameState='play'; snake.life=24; snake.controlMod=CONTROL_NORMAL;
  items.set(SELECTED_PARACHUTE,1); selectedItem=SELECTED_PARACHUTE;
  currentRoom=45; assets.collision=C(); buildBridges(45); for (const bb of roofBridges) bb.y=999;
  assets.collision.tiles.fill(1);
  snake.x=128; snake.y=100;
  iter2(bridgeTick, 1); chkOnBridge();
  __check('with the PARACHUTE: the fall cuts to the brick wall (204), drifting',
    currentRoom===204 && snake.controlMod===CONTROL_PARACHUTE && parachuteCnt===2);
  for (let i=0;i<400 && parachuteCnt===2;i++) { tickCounter=(tickCounter+1)&0xff; parachuteControl(); }
  __check('the first screen ends into a SECOND brick-wall screen (HeightParachuteCnt)',
    currentRoom===204 && parachuteCnt===1, 'cnt='+parachuteCnt);
  for (let i=0;i<400 && currentRoom===204;i++) { tickCounter=(tickCounter+1)&0xff; parachuteControl(); }
  __check('the second screen LANDS in room 5 (from the room-45 jump), walking again',
    currentRoom===5 && snake.controlMod===CONTROL_NORMAL, 'room='+currentRoom);
  __check('the touchdown is the FIXED yard spot (SetLandingPos2: 0x68,0x38), facing up',
    snake.x===0x68 && snake.y===0x38 && snake.dir==='up', 'x='+snake.x+' y='+snake.y);

  // ==== The air flow (room 53) ====
  gameState='play'; currentRoom=53; assets.collision=C();
  snake.x=0x80; snake.y=0x58; snake.controlMod=CONTROL_NORMAL; selectedItem=0;
  chkRoofAirFlow();
  __check('the wind band catches Snake without the bomb suit', snake.controlMod===CONTROL_AIRFLOW);
  // #161: holding down in the wind, Snake keeps his place and can still go sideways (InAirFlow)
  { const y0=snake.y; snake.controlMod=CONTROL_NORMAL; snake.state='idle'; punchQueued=false; held.clear(); held.add('dir:down'); dirRecency.length=0; dirRecency.push('down'); const x0=snake.x;
    const was=playerShots.splice(0); for (let i=0;i<10;i++) normalControl(); const a=[snake.controlMod===CONTROL_NORMAL, snake.y===y0, snake.x===x0];
    held.add('dir:left'); dirRecency.push('left'); for (let i=0;i<10;i++) normalControl(); a.push(snake.y===y0, snake.x<x0);
    held.clear(); dirRecency.length=0; normalControl(); a.push(snake.controlMod===CONTROL_AIRFLOW); snake.x=x0; playerShots.push(...was);
    __check('#161 roof wind: down holds him, left still works, letting go blows him back', a.every(Boolean), a.join()); }
  for (let i=0;i<60 && snake.controlMod===CONTROL_AIRFLOW;i++) airFlowControl();
  __check('the wind pushes him back UP to Y < 0x30, then walking', snake.y<0x30 && snake.controlMod===CONTROL_NORMAL);
  items.set(SELECTED_BOMB_SUIT,1); selectedItem=SELECTED_BOMB_SUIT;
  snake.y=0x58; chkRoofAirFlow();
  __check('the BOMB BLAST SUIT defeats the wind', snake.controlMod===CONTROL_NORMAL);

  // ==== The jetpack event (room 40) ====
  selectedItem=0; alertMode=false; redAlertFlag=false; alertRespawnTimer=0;
  currentRoom=40; buildPowerSwitch(40); buildJetpacks(40);
  __check('room 40: the floor starts OFF; the jetpack guard is staged', powerSwitchOn===false && jetpacks.length===1);
  guardsData={}; guards.length=0; guard=null;
  iter2(jetpackTick, 1);
  __check('the descent raises the alarm + arms 0x5A reinforcements', alertMode===true && alertRespawnTimer>0);
  iter2(jetpackTick, 60);
  __check('reaching the switch CREATES the power switch — the floor goes LIVE',
    powerSwitchOn===true && powerSwitch && powerSwitch.x===0x44);
  iter2(jetpackTick, 0x20 + 4);
  __check('the guard takes off into the hover', jetpacks[0] && jetpacks[0].mode==='fly');
  // #42: the jetpack guard's BODY deals NO contact damage (COLLISION_CFG=2, shots only)
  snake.life=24; snake.invulnTimer=0; snake.x=jetpacks[0].x; snake.y=jetpacks[0].y;
  bullets.length=0; chkTouchEnemies();
  __check('jetpack body contact does NOT damage Snake (#42)', snake.life===24, 'life='+snake.life);
  // #136 KillJetpack (Banks0123.asm:13320): shot dead he does NOT vanish — the 3-frame explosion
  // replaces his sprite and DismissActor only runs at ANIM_CNT 0x10.
  jetpacks[0].life=0; iter2(jetpackTick, 1);
  __check('#136 shot dead, the jetpack EXPLODES first (not removed on the same frame)',
    jetpacks.length===1 && jetpacks[0].dying===0, 'n='+jetpacks.length);
  iter2(jetpackTick, 4);
  __check('#136 mid-explosion he is still in the list', jetpacks.length===1 && jetpacks[0].dying===4);
  iter2(jetpackTick, 12);
  __check('#136 DismissActor at 0x10 iterations: now he leaves', jetpacks.length===0);
  // CountEnemyType compares the FULL id byte and KillActor sets bit 7, so a dying trooper stops
  // counting toward the reinforcement cap at once — the 0x10-iteration explosion must not hold it.
  jetpacks.push({ x:0x40, y:0x40, mode:'fly', wait:0x20, vx:0, vy:0, anim:0, life:0,
                  shotShape:GUARD_SHAPE, reinforcement:true });
  iter2(jetpackTick, 1);
  __check('#136 a dying trooper still occupies the array', jetpacks.length===1 && jetpacks[0].dying===0);
  __check('#136 but does NOT count as live for the respawn cap (CountEnemyType skips killed ids)',
    jetpacks.filter((j)=>j.dying==null).length===0);
  iter2(jetpackTick, 16); jetpacks.length = 0;

  // ---- 0.13.4: compared with the video of the original (roof, 37:41-39:07) ----
  { snake.life=40; gameState='play'; guards.length=0; alertMode=false; alertRespawnTimer=0; numRespawnGuards=0; bullets.length=0; previousRoom=44; currentRoom=40;
    buildPowerSwitch(40); buildJetpacks(40); snake.x=228; snake.y=136; const j=jetpacks[0], y0=j.y; let n=0;
    while (!powerSwitchOn && n<100) { iter2(jetpackTick,1); n++; }
    __check('the switch guard comes down facing up, 2px per step, and flips the switch in the step AFTER he reaches Y 86h', y0===0x60 && j.y===0x86 && n===20 && j.dir==='right', 'n='+n+' y='+j.y+' '+j.dir);
    __check('InitPowerSwitch: the fade starts at BRIGHT 4 going up, and the floor changes colour from the 4th step on', powerFadeBright===4 && powerFadeDelta===1 && !electricLive());
    iter2(powerSwitchTick,2); const early=electricLive(); iter2(powerSwitchTick,1); __check('...the first colour shown is 5', !early && electricLive() && powerFadeBright===5, 'bright='+powerFadeBright);
    let gaps=0; for (let i=0;i<600;i++) { iter2(powerSwitchTick,1); if (!electricLive()) gaps++; } __check('...and the floor keeps pulsing for as long as the switch lives', gaps===0, 'gaps='+gaps);
    iter2(jetpackTick,0x20); __check('takeoff: 1Fh pixels in 20h steps', j.y===0x86-0x1F && j.mode==='fly' && j.wait===0x2D, 'y='+j.y+' '+j.mode);
    for (const [x,y,d] of [[j.x,200,'down'],[j.x,2,'up'],[2,j.y,'left'],[250,j.y,'right']]) { snake.x=x; snake.y=y; iter2(jetpackTick,1); __check('a flying guard turns to Snake: '+d, j.dir===d, j.dir); }
    // Every flying guard shot down counts for the limit (KillActor: ids 14h, 15h, 16h), and the alarm waits for those still flying.
    numRespawnGuards=3; j.life=0; iter2(jetpackTick,1); __check('a flying guard shot down spends one from the limit', numRespawnGuards===2, 'left='+numRespawnGuards);
    jetpacks.length=0; buildJetpacks(44); jetpacks[0].life=0; iter2(jetpackTick,1); __check('...also when he is still taking off', numRespawnGuards===1);
    jetpacks.length=0; const F=makeJetpack(100,100,'fly',ID_JETPACK,{dir:'left'}); jetpacks.push(F); respawnData={40:{id:22,locs:[[240,80],[16,160]]}}; alertMode=true; roomAlert=40; alertRespawnTimer=0; numRespawnGuards=0;
    chkAlarmEnd(); const held=alertMode; jetpacks.length=0; chkAlarmEnd(); __check('the alarm on the roof ends when the last flying guard is gone, not before', held && !alertMode, held+' '+alertMode);
    alertMode=true; roomAlert=40; alertRespawnTimer=1; numRespawnGuards=5; snake.x=100; iter2(respawnTick,1); const r=jetpacks[0], b=shotBoxes(ID_JETPACK);
    __check('a reinforcement: InitJetpack (left, 2Dh, already accelerating) with his own hit boxes', r && r.dir==='left' && r.wait===0x2D && Math.abs(r.vx)===0x30/256 && JSON.stringify(r.explShape)===JSON.stringify(b.explShape) && JSON.stringify(r.shotShape)===JSON.stringify(b.shotShape), JSON.stringify(r));
    stopAlarm(); jetpacks.length=0; previousRoom=160; buildPowerSwitch(40); buildJetpacks(40); __check('back from room 160 the switch guard is not there', jetpacks.length===0 && !powerSwitchOn); previousRoom=-1;
    const px=[36,72,72,255, 109,109,109,255, 36,72,72,0]; recolourPixels(px,[36,72,72],[255,255,255]);
    __check('the door pulses with the floor: only its slot-5 pixels change', px.join()==='255,255,255,255,109,109,109,255,36,72,72,0', px.join()); }

  // ---- 0.13.5: ChkActorExitRoom. Measured in the video: a guard from the right is gone after ~61 steps ----
  { jetpacks.length=0; bullets.length=0; snake.x=228; snake.y=136; snake.life=48; gameState='play'; alertMode=true; numRespawnGuards=6; alertRespawnTimer=0;
    const fly=(x,y)=>{ const j=makeJetpack(x,y,'fly',ID_JETPACK,{wait:0x2D,dir:'left'}); jetpackMove(j); jetpacks.push(j); let n=0; while (jetpacks.includes(j) && n<900) { bullets.length=0; iter2(jetpackTick,1); n++; } return n; };
    const r=fly(240,80), l=fly(16,160);
    __check('a flying guard who leaves the room is gone for good', r===61 && l===197, r+' '+l);
    __check('...and that is not a kill: the limit stays', numRespawnGuards===6, 'left='+numRespawnGuards);
    // six kills, then nobody new
    respawnData={40:{id:22,locs:[[240,80],[16,160]]}}; currentRoom=40; roomAlert=40; alertRespawnTimer=5; numRespawnGuards=6; let kills=0, late=0;
    for (let i=0;i<3000;i++) { bullets.length=0; tickCounter=(tickCounter+2)&0xfe; respawnTick(); if (kills<6) { const j=jetpacks.find((q)=>q.dying==null && q.life>0); if (j && i%20===0) { j.life=0; kills++; } } const b=jetpacks.length; jetpackTick(); chkAlarmEnd(); if (kills===6 && !alertMode) late=Math.max(late,jetpacks.filter((q)=>q.dying==null).length); }
    __check('after six kills nobody new appears and the alarm ends', kills===6 && !alertMode && late===0 && jetpacks.length===0, kills+' '+alertMode+' '+late+' '+jetpacks.length); jetpacks.length=0; stopAlarm(); }

  // ==== Sentinels (room 39) + HideGuards ====
  // Room 39 has 4 sentinels in two pairs (Y 72 north, Y 176 south); HideGuardRoom39 culls the
  // pair on the side Snake enters from — from the roof elevator (242) the NORTH pair, else SOUTH.
  stopAlarm(); enterDir=0;
  previousRoom=242; currentRoom=39; buildGuard(39);
  __check('from the elevator (242) the NORTH sentinel pair is hidden -> 2 south remain',
    guards.length===2 && guards.every(g=>g.sentinel && g.y===176));
  previousRoom=38; buildGuard(39);
  __check('from elsewhere the SOUTH pair is hidden -> 2 north remain',
    guards.length===2 && guards.every(g=>g.sentinel && g.y===72));
  const s=guards[0]; const d0=s.dir; s.sentinelWait=1;
  tickCounter=0; updateGuardOne(s); tickCounter=1; updateGuardOne(s); tickCounter=2; updateGuardOne(s);
  __check('the look direction cycles through its list', s.dir!==d0 || s.sentinelIdx>0, 'dir='+s.dir);
  __check('room 39 sentinels look RIGHT first, then DOWN (Path data 3,1 is 0-based)', d0==='right' && s.dir==='down', d0+'->'+s.dir);
  __check('SENTINEL_WAIT is re-seeded from the 7-bit R register', s.sentinelWait>=1 && s.sentinelWait<=256);
  __check('sentinels hold their post (no patrol drift)', s.x===guards[0].x && s.stepping===false);

  // ==== The escape ending (EndingLogic, logic/ending.asm) ====
  // Stub the text + title-restore so the cinematic drives deterministically (texts close instantly).
  let endTexts = [];
  setText = (id) => { endTexts.push(id); gameState = 'ending'; textReturnState = 'ending'; };
  titleClear = () => {}; drawLogoParked = () => {};
  escapeEnding();
  __check('escape -> the ending: run + the 200-unit countdown (status 0)',
    gameState==='ending' && endingStatus===0 && endingTimer===200);
  let g=0; while (endingStatus===0 && g++<1000) { tickCounter=0; endingTick(); }
  __check('the countdown reaches zero and Outer Heaven explodes (status 1)',
    endingStatus>=1);
  g=0; while (gameState==='ending' && g++<6000) { tickCounter=(tickCounter+2)&0xff; endingTick(); }
  __check('the report / KNK news / staff / threat texts play in order (155,31,45,15)',
    endTexts.join(',')==='155,31,45,15', endTexts.join(','));
  __check('the dial auto-tuned to the news frequency 120.77 (0x77)', radioFreq===0x77);
  __check('the ending finishes -> back to the title', gameState==='title' && !escaped);
})();
`;

vm.createContext(sandbox);
try { vm.runInContext(src + test, sandbox, { filename: 'game.js+test' }); }
catch (e) { console.error('HARNESS ERROR:', e); process.exit(2); }

let pass = 0;
for (const r of results) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  ['+r.extra+']' : '')); if (r.ok) pass++; }
console.log(`\nroof.headless: ${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
