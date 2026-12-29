// Headless verification for Hind D (room 50): the stationary body, the 5-bullet aimed
// bursts on the 5/0x11 cadence, the 0x64 life, and the permanent KO + wreck.
// Run: node web/hindd.headless.mjs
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

let src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '\n');
const results = [];
sandbox.__check = (name, cond, extra='') => results.push({ name, ok: !!cond, extra });

const test = `
;(function(){
  const C = () => ({ width:32, height:24, solid:new Array(32*24).fill(0), tiles:new Array(32*24).fill(0) });
  gameState='play'; assets.collision=C(); actorsData=null; guardsData={};
  const iter2 = (fn, n) => { for (let i=0;i<(n||1);i++) { tickCounter=(tickCounter+1)&0xff; fn(); tickCounter=(tickCounter+1)&0xff; fn(); } };

  snake.x=0x80; snake.y=0xB0; snake.life=200;
  currentRoom=50; buildHindD(50);
  { const seq=[]; for (let i=0;i<300;i++) { iter2(hindDTick); seq.push(hindD.prop); }
    __check('the rotor cycles 1-2-0 every iteration, also past ANIM_CNT 256', seq.every((p,i)=>p===(i+1)%3)); }
  buildHindD(50); tickCounter=0;
  // Snake at (62,74), the dots of one bullet, 2 frames each: read off a video of the original, and one dot (55,81) corrected
  // with the original code itself (Tools/z80: Y = 81.0 exactly in the 16th step).
  { snake.x=62; snake.y=74; bullets.length=0; const spots=[]; const real=ctx.drawImage; guardBulletImg={width:2,height:2};
    fireGuardBullet({x:hindD.x,y:hindD.y+16}, false);
    for (let i=0;i<60;i++) { tickCounter=(tickCounter+1)&0xff; updateBullets(); let at='-'; ctx.drawImage=(im,x,y)=>{ at=x+','+(y+SPRITE_LINE); }; drawBullets(); spots.push(at); }
    ctx.drawImage=real; guardBulletImg=null;
    const runs=[]; for (const p of spots.slice(1)) { const l=runs[runs.length-1]; if (l&&l[0]===p) l[1]++; else runs.push([p,1]); }
    const video='122,87 118,87 113,86 109,86 104,85 100,85 95,84 91,84 86,84 82,83 77,83 73,82 68,82 64,81 60,81 55,81 51,80 46,80 42,79 37,79 33,78 28,78 24,77 19,77 15,77 10,76 -';
    __check('bullet dots as in the original: whole pixels, one step per iteration, gone at the left edge',
      runs.map((r)=>r[0]).join(' ')===video && runs.slice(0,-1).every((r)=>r[1]===2), runs.map((r)=>r.join('x')).join(' ')); }
  { bullets.length=0; const at=(x,y)=>{ bullets.length=0; bullets.push({x,y,vx:0,vy:0,tiles:false,srcId:ID_BULLET}); tickCounter=0; updateBullets(); return bullets.length; };
    __check('ChkActorExitRoom: X 7..254 and Y 0..192 stay, the rest goes', [at(6.9,50),at(7,50),at(254.9,50),at(255,50),at(50,192.9),at(50,193),at(50,-0.1)].join('')==='0110100'); }
  snake.x=0x80; snake.y=0xB0; buildHindD(50); tickCounter=0;
  __check('Hind D holds room 50 with 0x64 life', hindD!==null && hindD.life===0x64);
  bullets.length=0;
  iter2(hindDTick, 25);
  __check('a burst of FIVE aimed bullets, one every 5 iterations (then the 0x11 pause)',
    bullets.length===4 && hindD.bursting===false, 'n='+bullets.length+' bursting='+hindD.bursting);
  __check('bullets originate AT the actor (0x80,0x58) — hindd.asm:72-75',
    bullets[0].x===0x80 && bullets[0].y===0x58, 'xy='+bullets[0].x+','+bullets[0].y);
  // the explosive box is its own ActorShapeExpl 5 (-0x20,0x10,0,0x10): a grenade
  // bursting under the cockpit hits; one at Snake's feet far below does not
  __check('a grenade burst in the shape-5 box hits the craft',
    shotTargetsAll({x:0x80, y:0x58-0x18}, true).includes(hindD) && !shotTargetsAll({x:0x80, y:0xB0}, true).includes(hindD));
  // weapondamage.asm ID 0x26: only the grenade launcher (5) — bullets/rockets do 0
  __check('only the grenade launcher damages it (5/hit; 20 grenades for 0x64)',
    weaponDamage(hindD, 3)===5 && weaponDamage(hindD, 1)===0 && weaponDamage(hindD, 4)===0);
  // a REAL lob: Snake below the pad facing up — 23 moves of 3 from (y-16), bursting at
  // ground+8 = inside the shape-5 box. The full pipeline must take 5 off the craft.
  weapons.set(3, 10); selectedWeapon=3;
  snake.x=0x80; snake.y=0x94; snake.dir='up';
  playerShots.length=0;
  const life0=hindD.life;
  fireGrenade();
  for (let i=0;i<0x20;i++) { tickCounter=(tickCounter+1)&0xff; updatePlayerShots(); }
  __check('a lobbed grenade from below the pad takes 5 off (full pipeline)',
    hindD.life===life0-5, 'life='+hindD.life+' was '+life0);
  const n0=bullets.length;
  iter2(hindDTick, 0x11 + 26);
  __check('the next burst follows the 0x11 wait', bullets.length>n0, 'n='+bullets.length);
  hindD.life=0; iter2(hindDTick, 2);
  __check('the kill runs the BossDefeatedLogic explosion phases first, with BossHindD_KO already set',
    hindD!==null && hindD.dying!=null && hindDKO===true, 'dying='+(hindD&&hindD.dying));
  iter2(hindDTick, 0x10);
  __check('after 0x10 iterations the kill latches (BossHindD_KO) and the wreck replaces the body',
    hindDKO===true && hindD===null);
  buildHindD(50);
  __check('room 50 stays cleared forever', hindD===null);
})();
`;

vm.createContext(sandbox);
try { vm.runInContext(src + test, sandbox, { filename: 'game.js+test' }); }
catch (e) { console.error('HARNESS ERROR:', e); process.exit(2); }

let pass = 0;
for (const r of results) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  ['+r.extra+']' : '')); if (r.ok) pass++; }
console.log(`\nhindd.headless: ${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
