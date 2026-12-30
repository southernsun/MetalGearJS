// Headless RENDER (UI) verification. Every other suite asserts numbers — positions, timers,
// damage tables. None of them assert what actually reaches the screen, which is how #132 (the
// destroyed power switch drew nothing) sat behind a 92%-covered component, and how #118's
// hand-drawn reticle shipped.
//
// This suite records the 2D-context CALL LIST with its arguments, renders known scenes through the
// real draw(), and asserts specific draws happen at specific coordinates.
//
// It deliberately does NOT hash the whole frame. A golden-image/golden-hash test fails on every
// legitimate change, so it gets "updated" reflexively and stops meaning anything. Targeted queries
// ("the wreck is blitted at (96,8)") survive unrelated edits and still fail loudly when the thing
// they name stops being drawn.
//
// Run: node web/render.headless.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));

// ---- a recording 2D context -------------------------------------------------------------------
// Captures every op with its arguments, so a scene can be queried afterwards.
const draws = [];
function makeCtx() {
  const rec = {};
  for (const m of ['scale', 'clearRect', 'fillRect', 'strokeRect', 'drawImage', 'fillText',
                   'beginPath', 'moveTo', 'lineTo', 'closePath', 'fill', 'stroke', 'save',
                   'restore', 'clip', 'rect', 'transform', 'translate', 'setTransform'])
    rec[m] = (...a) => draws.push({ op: m, args: a.map((v) => (typeof v === 'number' ? Math.round(v) : v)),
                                    fill: rec.fillStyle });
  // Sprites are drawn through a 1px translate (asSprites): record where things really land.
  let ty = 0; const stack = [];
  rec.save = () => { stack.push(ty); }; rec.restore = () => { if (stack.length) ty = stack.pop(); };
  rec.translate = (x, y) => { ty += y; };
  { const di = rec.drawImage; rec.drawImage = (...a) => { const i = a.length === 9 ? 6 : 2; a[i] += ty; di(...a); };
    const fr = rec.fillRect; rec.fillRect = (x, y, w, h) => fr(x, y + ty, w, h); }
  rec.measureText = (t) => ({ width: String(t).length * 8 });
  rec.fillStyle = '#000'; rec.strokeStyle = '#000'; rec.font = ''; rec.lineWidth = 1;
  rec.textAlign = 'left'; rec.textBaseline = 'top'; rec.imageSmoothingEnabled = false;
  rec.globalAlpha = 1; rec.filter = 'none';
  return rec;
}
const recCtx = makeCtx();
// A stand-in for a decoded asset. The real ones are PNGs the harness can't decode, but draw()
// only branches on truthiness/dimensions — so a tagged object exercises every blit path AND lets
// an assertion name which asset was used.
const img = (tag, w = 64, h = 64) => ({ __tag: tag, width: w, height: h });
const el = () => ({ getContext: () => recCtx, addEventListener(){}, classList:{add(){},remove(){}},
                    style:{}, blur(){}, width:0, height:0 });

const sandbox = {
  console, Math: Object.create(Math), Date, JSON, Set, Map, Array, Object, URLSearchParams,
  isNaN, parseInt, parseFloat, requestAnimationFrame: () => 0,
  document: { getElementById: () => el(), createElement: () => el(), addEventListener(){} },
  window: { addEventListener(){} },
  location: { search: '', hash: '', href: '' },
  fetch: () => Promise.reject(new Error('no fetch in harness')),
  Image: class { set src(_) {} },
  performance: { now: () => 0 },
};
sandbox.Math.random = () => 0.5;          // deterministic: no random guard timers / dog waits
sandbox.globalThis = sandbox;

const A = (f) => JSON.parse(fs.readFileSync(path.join(dir, 'assets', f), 'utf8'));
let src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '');
vm.createContext(sandbox);
vm.runInContext(src + ';globalThis.__G=(n)=>eval(n);globalThis.__S=(n,v)=>{eval(n+"=v")};', sandbox);
const G = (n) => sandbox.__G(n);
const S = (n, v) => sandbox.__S(n, v);

const results = [];
const check = (name, cond, extra = '') => results.push({ name, ok: !!cond, extra });

// ---- scene helpers ----------------------------------------------------------------------------
S('pixelsOf', (im) => ({ cv: im, c: { putImageData() {} }, data: { data: [] } }));       // recolouring needs a real canvas
S('doorsData', A('doors.json')); S('doorTypes', A('door-types.json'));
S('doorGfx', A('door-gfx.json')); S('actorsData', A('actors.json'));
S('camerasData', A('cameras.json')); S('guardsData', {});
// draw() reads the Snake sprite atlas (assets.atlas) for the player frame — the real exported
// metadata, with a stand-in bitmap so the blit path runs.
G('assets').atlas = A('snake.json');
G('assets').sheet = img('snake', 256, 256);

function scene(room, fn) {
  draws.length = 0;
  G('assets').collision = A(`rooms/${room}.collision.json`);
  G('assets').room = img('room' + room, 256, 192);
  S('currentRoom', room);
  S('gameState', 'play');
  G('buildDoors')(room);
  G('guards').length = 0; S('guard', null);
  const s = G('snake');
  s.x = 128; s.y = 96; s.dir = 'down'; s.anim = G('ANIM_NORMAL'); s.controlMod = G('CONTROL_NORMAL');
  s.life = 24; s.maxLife = 24;
  if (fn) fn(s);
  frame();
  return draws.slice();
}
// Mirror what the game loop actually paints each frame: draw() then the dev overlays. Testing
// draw() alone would miss anything the loop layers on top (the room readout lives there so it
// overlays menus and the radio too).
function frame() {
  G('draw')();
  G('drawRoomHud')();
  if (G('devPerf')) G('drawPerfHud')();
}

// Query helpers over the recorded call list.
const blits = (d, tag) => d.filter((c) => c.op === 'drawImage' && c.args[0] && c.args[0].__tag === tag);
const blitAt = (d, tag, x, y) => blits(d, tag).some((c) => {
  const a = c.args;                       // drawImage(img,dx,dy) or drawImage(img,sx,sy,sw,sh,dx,dy,dw,dh)
  // drawImage has three overloads: (img,dx,dy), (img,dx,dy,dw,dh) and (img,sx,sy,sw,sh,dx,dy,dw,dh)
  return ((a.length === 3 || a.length === 5) && a[1] === x && a[2] === y)
      || (a.length === 9 && a[5] === x && a[6] === y);
});
const anyText = (d, txt) => d.some((c) => c.op === 'fillText' && String(c.args[0]).includes(txt));

// ---- 1. the baseline play frame ---------------------------------------------------------------
let d = scene(59);
check('a play frame draws the room bitmap at the origin', blitAt(d, 'room59', 0, 0));
check('a play frame issues drawing calls at all', d.length > 3, 'ops=' + d.length);
check('the HUD strip is painted below the play area (VIEW_H 192)',
  d.some((c) => c.op === 'fillRect' && c.args[1] >= 192), 'n=' + d.length);

// ---- 2. #132 the destroyed power switch MUST be blitted ---------------------------------------
// The regression this suite exists for: game logic said "destroyed", and nothing was drawn.
S('powSwOffImg', img('powswitch-off', 8, 16));
S('powSwOffRoofImg', img('powswitch-off-roof', 8, 16));
d = scene(37, () => {
  G('buildPowerSwitch')(37);
  const sw = G('powerSwitch');
  sw.life = 0;
  G('powerSwitchTick')();
});
check('#132 a blown power switch BLITS its wreck (not just a state flag)',
  blits(d, 'powswitch-off').length === 1, 'blits=' + blits(d, 'powswitch-off').length);
check('#132 the wreck lands at (switchX-4, switchY-8) = (96,8)', blitAt(d, 'powswitch-off', 96, 8));
d = scene(37, () => { G('buildPowerSwitch')(37); });
check('#132 an intact switch draws NO wreck', blits(d, 'powswitch-off').length === 0);

// ---- 3. #135 a dying camera draws the explosion, not the camera -------------------------------
S('cameraImg', img('camera', 64, 32));
S('explosionSSheet', img('explosion-s', 48, 16));
d = scene(31, () => { G('buildCameras')(31); });
const camBlits = blits(d, 'camera').length;
check('#135 an intact camera is drawn from the camera sheet', camBlits > 0, 'n=' + camBlits);
check('#135 an intact camera draws no explosion', blits(d, 'explosion-s').length === 0);
d = scene(31, () => {
  G('buildCameras')(31);
  const c = G('cameras')[0];
  c.life = 0; G('cameraTick')();        // -> dying = 0
});
check('#135 a DYING camera draws the explosion sprite instead',
  blits(d, 'explosion-s').length === 1 && blits(d, 'camera').length === camBlits - 1,
  'expl=' + blits(d, 'explosion-s').length + ' cam=' + blits(d, 'camera').length);

// ---- 4. the room-number readout (?showroom / F2) ----------------------------------------------
S('devShowRoom', false);
d = scene(59);
check('?showroom off: no room readout', !anyText(d, 'ROOM'));
S('devShowRoom', true);
d = scene(59);
check('?showroom on: the room number is drawn', anyText(d, 'ROOM 59'));
S('devShowRoom', false);

// The boomerangs are actors of their own: they stay visible after Coward Duck is defeated (seen in the video of the original).
S('boomerangSheet', img('boomerang', 48, 16));
d = scene(193, () => { S('duck', null); const b = G('boomerangs'); b.length = 0; b.push({ x: 100, y: 120, anim: 0 }); });
check('a boomerang is still drawn after Coward Duck is gone, at (X-8, Y-8) + the sprite line', blitAt(d, 'boomerang', 92, 113), blits(d, 'boomerang').length + ' drawn');
G('boomerangs').length = 0;

// DrawDestrucTimer: DE = 70C1h -> (112,193), 8px per digit, each digit two 8x8 glyphs. Measured in the video: X 112, Y 193.
S('freqDigitsImg', img('freq', 104, 8)); S('destructionOn', true); S('destructTimer', 2683);
d = scene(119);
check('the countdown: four digits from (112,193), 8px apart, two rows', blits(d, 'freq').length === 8 && [0, 8, 16, 24].every((x) => blitAt(d, 'freq', 112 + x, 193) && blitAt(d, 'freq', 112 + x, 201)), blits(d, 'freq').length + ' glyphs');
S('destructionOn', false);
S('gameState', 'ending'); S('endingStatus', 0); S('endingTimer', 100); draws.length = 0; G('draw')(); d = draws.slice();
check('the countdown in the ending: the same place', blits(d, 'freq').length === 8 && blitAt(d, 'freq', 112, 193) && blitAt(d, 'freq', 136, 201), blits(d, 'freq').length + ' glyphs');
S('gameState', 'play'); S('freqDigitsImg', null);

// ---- 5. draw() must not throw in any game state ------------------------------------------------
// Cheap but broad: a render crash in a state nobody screenshots is invisible until a player hits it.
for (const st of ['play', 'menu', 'radio', 'title', 'gameover', 'binoculars', 'text', 'ending']) {
  let threw = null;
  try {
    draws.length = 0;
    S('gameState', st);
    G('draw')();
  } catch (e) { threw = e.message; }
  check(`draw() does not throw in state "${st}"`, threw === null, threw || '');
}
S('gameState', 'play');

// ---- #142 the shotgun blast is ONE frame at (-8,-8) (SprOffsets5), not a spreading fan --------
S('sgSheet', img('sgunner', 112, 32));
S('sgMeta', A('sgunner.json'));
d = scene(59, () => {
  const b = G('bullets'); b.length = 0;
  b.push({ x: 100, y: 80, vx: 0, vy: 0, sgAge: 30, srcId: 0x2B });
});
{ // The MSX2 VDP shows sprites one line below their attribute Y; background tiles are not shifted.
  const wasG = G('guardSheet'), wasA = G('guardAtlas');
  S('guardSheet', img('gsheet')); S('guardAtlas', A('guard.json')); S('alertIcon', img('sign')); S('redAlertFlag', false);
  const q = scene(4, () => { const g = G('makeGuard')({ x: 120, y: 100, dir: 'left', path: [] }); G('guards').push(g); G('setAlertSign')(g, false); });
  check('sprite line: a guard at Y 100 is drawn at 100 - 27 + 1', blitAt(q, 'gsheet', 112, 74), JSON.stringify(blits(q, 'gsheet').map((c) => c.args.slice(5, 7))));
  check('sprite line: the "!" is a tile, not shifted', blitAt(q, 'sign', 128, 72));
  check('sprite line: ...and drawn under the sprites', q.findIndex((c) => c.args[0] && c.args[0].__tag === 'sign') < q.findIndex((c) => c.args[0] && c.args[0].__tag === 'gsheet'));
  G('guards').length = 0; S('alertSign', null); S('guardSheet', wasG); S('guardAtlas', wasA);
  S('cameraImg', img('cam')); const cam = (st, al) => scene(14, () => { S('alertMode', al); S('cameras', [{ x: 100, y: 100, dir: 1, status: st, flashCnt: 0 }]); });
  { // Seen in a video of the original: the Tank's tracks and the Arnolds' legs do not move while they stand still
    const was = ['tankSheet', 'arnoldSheet', 'arnoldLegsSheet'].map((k) => [k, G(k)]);
    S('tankSheet', img('tank')); S('arnoldSheet', img('arn')); S('arnoldLegsSheet', img('legs'));
    const tiles = (o, tag) => { S('midBosses', [{ x: 100, y: 100, dir: 'left', ...o }]); draws.length = 0; G('drawMidBosses')();
      return draws.filter((c) => c.op === 'drawImage' && c.args[0].__tag === tag).map((c) => c.args[1] / 16).join(); };
    check('tank: the tracks turn while it drives', tiles({ kind: 'tank', tankStatus: 0, anim: 4 }, 'tank') === '0,1,2,3,4,5,9,7,10');
    check('tank: ...and stop while it stands (TankIdle)', tiles({ kind: 'tank', tankStatus: 2, anim: 4 }, 'tank') === '0,1,2,3,4,5,6,7,8');
    const step = (o) => { const b = { kind: 'arnold', x: 128, y: 44, dir: 'left', vx: 0, wait: 9, ...o }; G('arnoldLogic')(b); return tiles(b, 'legs'); };
    { const sn = G('snake'), was = sn.y; sn.y = 100;
      check('Arnold: stands still while he watches', step({ status: 0, anim: 4, face: 'left', step: 0 }) === '10,11');
      check('Arnold: legs on ANIM_CNT bit 3 on the way back', step({ status: 2, x: 140, anim: 4 }) === '10,11' && step({ status: 2, x: 140, anim: 8 }) === '12,13');
      sn.y = 44; sn.x = 60;
      check('Arnold: ...and on bit 2 in a chase', step({ status: 1, anim: 4 }) === '12,13' && step({ status: 1, anim: 8 }) === '10,11');
      sn.y = was; }
    { const old = ['explosionBSheet', 'explosionSSheet'].map((k) => [k, G(k)]); S('explosionBSheet', img('expB')); S('explosionSSheet', img('expS'));
      S('midBosses', [{ kind: 'dozer', x: 112, y: 109.625, dying: 0 }]); draws.length = 0; G('drawMidBosses')();
      const at = draws.filter((c) => c.op === 'drawImage').map((c) => c.args.slice(5, 7).join()).join(' ');
      check('Bulldozer: BossExplosion1 on SprOffsets14 from the actor Y (video: 96,77 104,61 112,93)', at === '96,77 104,61 112,93', at); for (const [k, v] of old) S(k, v); }
    S('midBosses', []); for (const [k, v] of was) S(k, v); }
  { const old = ['sheetFor', 'guardPalettes', 'currentRoom', 'bigBossSheet', 'bigBossMeta', 'bigBoss', 'prisonerSheet', 'prisonerMeta', 'prisoners'].map((k) => [k, G(k)]);
    S('sheetFor', (sh, pal) => img(sh.__tag + '|' + (pal ? pal.u + '|' + pal.f : 'baked'))); S('guardPalettes', A('guard-palettes.json'));
    const tag = (fn) => { draws.length = 0; G(fn)(); return draws.filter((c) => c.op === 'drawImage').map((c) => c.args[0].__tag).join(); };
    S('currentRoom', 119); S('bigBossSheet', img('bb')); S('bigBossMeta', A('bigboss.json')); S('bigBoss', { x: 176, y: 56, sprite: 'down-walk1' });
    check('Big Boss wears SprsetPal18 (video: levels 1,2,2 and 5,4,3)', tag('drawBigBoss') === 'bb|36,73,73|182,146,109', tag('drawBigBoss'));
    S('currentRoom', 129); S('prisonerSheet', img('pr')); S('prisonerMeta', A('prisoner.json')); S('prisoners', [{ x: 100, y: 100, status: 'idle', phase: 0 }]);
    check('prisoners wear their room palette (video: levels 2,1,1)', tag('drawPrisoner') === 'pr|73,36,36|182,146,109', tag('drawPrisoner'));
    for (const [k, v] of old) S(k, v); }
  { const old = ['shotsSheet', 'shotsMeta'].map((k) => [k, G(k)]); S('shotsSheet', img('shots')); S('shotsMeta', A('shots.json'));
    const keys = []; for (let t = 15; t > 0; t--) { const p = G('playerShots'); p.length = 0; p.push({ type: 3, status: 2, timer: t, medium: false, x: 100, y: 80 });
      draws.length = 0; G('drawPlayerShots')(); keys.push(draws.filter((c) => c.op === 'drawImage').map((c) => c.args[1]).join()); }
    G('playerShots').length = 0; const run = (x) => keys.filter((k) => k === String(x)).length; const f = A('shots.json').frames;
    check('grenade: stays 1 iteration, then the explosion for 5 + 5 + 4 (SetShotSpr is not called by GrenadeExplode)',
      keys[0] === String(f.grenade.x) && run(f['sexp-1'].x) === 5 && run(f['sexp-2'].x) === 5 && run(f['sexp-3'].x) === 4, keys.join(' '));
    for (const [k, v] of old) S(k, v); }
  { const b = scene(4, () => S('roomLoadTicks', 5)); S('roomLoadTicks', 0);
    check('room load: the whole screen is black, HUD included, and nothing else is drawn',
      b.filter((c) => c.op === 'fillRect' && c.args.join() === '0,0,256,212').length === 1 && !b.some((c) => c.op === 'drawImage'), JSON.stringify(b).slice(0, 160)); }
  check('sprite line: a patrolling camera is a sprite', blitAt(cam(0, false), 'cam', 92, 93));
  check('sprite line: RenderCamera makes it a tile in alert mode', blitAt(cam(2, true), 'cam', 92, 92));
  S('cameras', []); S('alertMode', false); }
check('#142 a shotgun blast is blitted once (the 4 sprites stack via SprOffsets5)',
  blits(d, 'sgunner').length === 1, 'blits=' + blits(d, 'sgunner').length);
check('#142 ...at (X-8, Y-8) + the sprite line = (92,73), even late in its flight', blitAt(d, 'sgunner', 92, 73));
G('bullets').length = 0;

// ---- #142 frame 4: once the sheet carries a 32x32 pellet4 cell it is blitted at (X-16, Y-16) ----
d = scene(59, () => { const b = G('bullets'); b.length = 0; b.push({ x: 100, y: 80, vx: 0, vy: 0, sgAge: 42, srcId: 0x2B }); });
check('#142 frame 4 (sgAge >= 42) uses pellet4 at (X-16, Y-16) + the sprite line = (84,65)', blitAt(d, 'sgunner', 84, 65));
check('#142 ...from the exported cell (112,0) 32x32',
  blits(d, 'sgunner').some((c) => c.args.slice(1, 5).join() === '112,0,32,32'));
{ const f = Object.assign({}, A('sgunner.json').frames); delete f.pellet4; S('sgMeta', { frames: f }); }
d = scene(59, () => { const b = G('bullets'); b.length = 0; b.push({ x: 100, y: 80, vx: 0, vy: 0, sgAge: 42, srcId: 0x2B }); });
check('#142 without pellet4 frame 4 falls back to frame 3 at (X-8, Y-8) + the sprite line', blitAt(d, 'sgunner', 92, 73));
G('bullets').length = 0;

// ---- #141 goggles: a door with a RoomPalette10 variant draws THAT image, with no CSS filter ----
d = scene(59, () => {
  const ds = G('activeDoors'); const door = ds.find((x) => !x.open);
  if (door) door.img = img('door-normal', 32, 32);
  if (door) door.gogglesImg = img('door-goggles', 32, 32);
  S('selectedItem', 4);
});
check('#141 room 59 has a closed door to test with', G('activeDoors').some((x) => !x.open));
check('#141 goggles + exported variant: the door blits its goggles image',
  blits(d, 'door-goggles').length >= 1, 'blits=' + blits(d, 'door-goggles').length);
S('selectedItem', 0);

// ---- #141 door colours: the real buildDoors picks the variant of the room's palette ----------------
for (const g of Object.values(A('door-gfx.json')))
  for (const f of [g.img, g.gogglesImg, g.darkImg, ...Object.values(g.byPal || {})])
    if (f) G('doorImages').set(f, img(f, 32, 32));
d = scene(40);
check('#141 room 40 (RoomPalette8) draws its north door in palette 8, not palette 0',
  blits(d, 'door-north.p8.png').length === 1 && blits(d, 'door-north.png').length === 0);
d = scene(40, () => S('selectedItem', G('SELECTED_GOGGLES')));
check('#141 ...and in RoomPalette10 under the goggles', blits(d, 'door-north.goggles.png').length === 1);
d = scene(125, () => S('selectedItem', 0));
check('#141 dark room 125: its door is dark too', blits(d, 'door-north.dark.png').length === 1);
d = scene(125, () => S('selectedItem', G('SELECTED_GOGGLES')));
check('#141 the goggles do not light a dark room (ChkFlashLight)', blits(d, 'door-north.dark.png').length === 1);
d = scene(125, () => S('selectedItem', G('SELECTED_FLASHLIGHT')));
check('#141 the flashlight does', blits(d, 'door-north.dark.png').length === 0 && d.some((c) => c.op === 'drawImage' && /^door-north/.test(c.args[0].__tag)));
S('selectedItem', 0);

// ---- #144 floor items: the HUD icon cells, at the item's own X,Y ------------------------------------
S('hudIcons', img('hud-icons', 624, 16)); S('hudIconsAtlas', A('hud-icons.json'));
d = scene(59, () => S('roomItems', [{ id: 1, x: 0x40, y: 0x50 }, { id: 5, x: 0x60, y: 0x50 }, { id: 9, x: 0x80, y: 0x50 }]));
for (const [what, x, sx, w] of [['weapon 1 (32x16)', 0x40, 0, 32], ['weapon 5 (16x16)', 0x60, 128, 16], ['id 9 = the first ItemGfxXY entry', 0x80, 192, 16]])
  check('#144 floor ' + what, blits(d, 'hud-icons').some((c) => c.args.slice(1).join() === [sx, 0, w, 16, x, 0x50, w, 16].join()));
S('roomItems', []);

// ---- #143 the death animation (SetSprDead) ----------------------------------------------------------
{
  const key = (t) => { S('deadTimer', t); return G('deadFrameKey')(); };
  const seq = [0x7F, 0x7B, 0x77, 0x73, 0x70, 0x6F, 0x40, 0x3F, 1].map(key).join();
  check('#143 spin right/left/down/up from 80h to 70h, lean to 40h, then dead',
    seq === 'right-idle,left-idle,down-idle,up-idle,up-idle,die-lean,die-lean,die-dead,die-dead', seq);
}

// ---- #145 the ending: Snake runs towards the camera, the blast is behind, black is the backdrop ------
{
  const at = A('snake.json').frames, ex = A('ending-explosion.json');
  S('endExplodeImg', img('blast', 400, 8)); S('endExplodeFlashImg', img('blast-flash', 400, 8)); S('endExplodeMeta', ex);
  let booms = 0; const real = G('endExplode'); S('endExplode', () => { booms++; });
  S('endingRadio', false); G('escapeEnding')();
  const shot = () => { draws.length = 0; G('drawEnding')(); return draws.slice(); };
  const snakeKey = (dd) => { const c = blits(dd, 'snake')[0]; return c && Object.keys(at).find((k) => at[k].x === c.args[1] && at[k].y === c.args[2]); };
  const tick = () => { S('tickCounter', (G('tickCounter') + 1) & 0xFF); G('endingTick')(); };
  S('tickCounter', 0); const k0 = snakeKey(shot()); S('tickCounter', 8); const k1 = snakeKey(shot());
  check('#145 the run uses sprites 4/5 (facing the camera) on TickCounter bit 3', k0 === 'down-walk1' && k1 === 'down-walk2', k0 + ',' + k1);
  let n = 0; while (G('endingStatus') === 0 && n < 999) { tick(); n++; }
  check('#145 the countdown takes 200 iterations, and one at 0', n === 201, 'n=' + n);
  const at2 = {}; let flashes = '', last = null; n = 0;
  while (G('endingStatus') === 1 && n < 999) {
    tick(); n++;
    const f = G('endBlastFrame'); if (f >= 0 && !(f in at2)) at2[f] = 256 - n;
    if (booms === 1 && at2.sfx === undefined) at2.sfx = 256 - n;
    const fl = G('endBlastFlash'); if (fl !== last) { if (last !== null) flashes += (256 - n).toString(16) + ' '; last = fl; }
    if (n === 100) { const dd = shot(); at2.snake = snakeKey(dd); at2.tiles = blits(dd, 'blast').length + blits(dd, 'blast-flash').length; }
  }
  check('#145 blast 1: 256 iterations, SFX at E8h, frames at E0h/D0h/C0h',
    n === 256 && at2.sfx === 0xE8 && at2[0] === 0xE0 && at2[1] === 0xD0 && at2[2] === 0xC0, n + ' ' + JSON.stringify(at2));
  check('#145 the palette flips every 16 counts from B8h (bit 4 of EndingCnt)', flashes.startsWith('b8 a8 98 88'), flashes);
  check('#145 Snake keeps running during blast 1, with all 31 non-empty tiles of frame 3 behind',
    /^down-walk/.test(at2.snake) && at2.tiles === ex.frames[2].map.filter(Boolean).length, at2.snake + ' ' + at2.tiles);
  let dd = shot();
  check('#145 then the blast is erased and Snake looks back (sprite 0, up)', snakeKey(dd) === 'up-idle' && blits(dd, 'blast').length + blits(dd, 'blast-flash').length === 0);
  n = 0; while (G('endingStatus') === 2 && n < 999) { tick(); n++; }
  check('#145 ...for 80h iterations', n === 0x80, 'n=' + n);
  n = 0; while (G('endingStatus') === 3 && n < 999) { tick(); n++; }
  check('#169 one iteration to see that the sound is over', G('endingRadio') === false); tick();
  check('#145 blast 2 is as long as the first, then the radio appears', n === 256 && booms === 2 && G('endingRadio') === true, n + ' ' + booms);
  // #182 the escape leaves the countdown running: DrawDestrucTimer stops at status 4, EndingLogic11 clears the screen
  { const digits = () => { draws.length = 0; G('drawCallSign')(); return draws.length; }, on = G('destructionOn'), fade = G('captureFade'); S('destructionOn', true);
    S('endingStatus', 3); const before = digits(); S('endingStatus', 4); const after = digits();
    check('#182 the countdown goes with Outer Heaven', before > 0 && after === 0, before + ' ' + after);
    S('endBlastFrame', 2); S('endingRadio', false); S('captureFade', 0); S('endingStatus', 9); for (let k = 0; k < 40 && G('endingStatus') === 9; k++) tick(); dd = shot();
    check('#182 nothing but black behind the last threat', G('endingStatus') === 10 && blits(dd, 'blast').length + blits(dd, 'blast-flash').length === 0);
    S('destructionOn', on); S('captureFade', fade); }
  S('endExplode', real); S('endingStatus', 0); S('endingRadio', false); S('escaped', false); S('gameState', 'play');
}

// ---- #140 / #170 west and east doors stand and go line by line (DrawDoorWest, EraseDoorWest, EraseDoorEast) ------
const slanted = (type, k) => {
  const dd = scene(11, () => {
    const door = G('activeDoors').find((x) => x.type === 3) || G('activeDoors')[0];
    door.type = type; door.shear = type === 4 ? -4 : 4; door.srect = { x: 40, y: 40, w: 8, h: 32 };
    door.img = img('door-slanted', 8, 32); door.open = false; door.opening = k > 0; door.openTotal = 64; door.openTimer = 64 - 2 * k;
  });
  return blits(dd, 'door-slanted').map((c) => c.args.slice(1).join());       // sx,sy,sw,sh,dx,dy,dw,dh
};
{
  const w = slanted(3, 0), e = slanted(4, 0);
  check('#170 a west door is 8 columns, each 4 pixels lower than the one before', w.length === 8 && w[0] === '0,0,1,32,40,40,1,32' && w[7] === '7,0,1,32,47,68,1,32', w[0] + ' ' + w[7]);
  check('#170 an east door: each 4 pixels higher', e.length === 8 && e[0] === '0,0,1,32,40,68,1,32' && e[7] === '7,0,1,32,47,40,1,32', e[0] + ' ' + e[7]);
  check('#140 a west door keeps the TOP of every column; its first four lines are erased below it (EraseDoorWest: 35, 34...)', slanted(3, 4)[2] === '2,0,1,32,42,48,1,32' && slanted(3, 20)[2] === '2,0,1,16,42,48,1,16', slanted(3, 20)[2]);
  check('#140 an east door half open keeps the BOTTOM half', slanted(4, 16)[2] === '2,16,1,16,42,76,1,16', slanted(4, 16)[2]);
  check('#170 of a west door the top line stays until the room is drawn again', slanted(3, 35)[2] === '2,0,1,1,42,48,1,1' && slanted(4, 32).length === 0, slanted(3, 35)[2]);
}

// ---- the text window is part of the bitmap: the sprites stand in front of it, the room behind ------
S('textsData', A('texts.json'));
d = scene(95, () => { G('setText')(108, 1); G('textBox').grow = 99; });
{
  const box = d.findIndex((c) => c.op === 'fillRect' && c.args.join() === '54,15,148,1');
  const room = d.findIndex((c) => c.op === 'drawImage' && c.args[0].__tag === 'room95');
  const man = d.findIndex((c) => c.op === 'drawImage' && c.args[0].__tag === 'snake');
  check('the text window is drawn over the room and UNDER the sprites', room >= 0 && box > room && man > box, [room, box, man].join(' < '));
}
S('textBox', null); S('gameState', 'play');

// ---- UpdateEnemySprStr runs before the logic, so a speech freezes the Kid BEFORE his first step ----
S('mgkSheet', img('mgk')); S('mgkMeta', A('mgk.json'));
{
  let x0;
  const kidX = (dd) => { const c = blits(dd, 'mgk')[0]; return c && c.args[5] + G('mgkMeta').anchorX; };
  S('mgkDead', false); S('mgkSpeechDone', false);
  d = scene(20, () => { G('buildBoss')(20); x0 = G('boss').x; G('bossTick')(); G('bossTick')(); });
  check('Machine Gun Kid: the step was taken, but he is SEEN at his start (224) while he speaks',
    G('gameState') === 'text' && G('boss').x === x0 - 4 && kidX(d) === x0 && x0 === 0xE0, 'x=' + G('boss').x + ' drawn=' + kidX(d));
  S('textBox', null); S('gameState', 'play'); draws.length = 0; frame();
  check('...and at the stepped place once the text is gone', kidX(draws) === x0 - 4, 'drawn=' + kidX(draws));
  S('boss', null);
}

// ---- #162 Metal Gear explodes: the sprites relative to (128,128), the room mask only while colour 15 is white ----
S('pixelsOf', (i) => ({ cv: img(i.__tag + '-white'), c: { putImageData() {} }, data: { data: [] } }));
S('mgImg', img('mg')); S('mgBgImg', img('mgbg')); S('mgFlashImg', img('mgflash', 512, 192)); S('explosionSSheet', img('exS')); S('explosionBSheet', img('exB')); S('explosionBWSheet', img('exW'));
{
  const at = (cnt, wreck) => { const dd = scene(118, () => { S('mgAlive', false); S('mgDestroyed', !!wreck); S('mgBlast', cnt); G('slotRoomActors')(118); });
    return { ex: [...blits(dd, 'exS'), ...blits(dd, 'exB'), ...blits(dd, 'exW')].map((c) => [c.args[0].__tag, c.args[1] / 16, c.args[5], c.args[6]].join(' ')).join('|'),
             mask: blits(dd, 'mgflash').map((c) => c.args[1] + ':' + c.args[5] + ',' + c.args[6]).join() }; };
  let r = at(3); check('#162 step 3: two small explosions, no white', r.ex === 'exS 0 120 81|exS 0 128 113' && !r.mask, r.ex + ' / ' + r.mask);
  r = at(12); check('#162 step 12: four pairs over a white room', r.ex === 'exS 2 120 81|exS 2 128 113|exS 1 112 97|exB 0 128 73' && r.mask === '0:0,0', r.ex + ' / ' + r.mask);
  check('#162 ...and Snake is white with it', blits(draws, 'snake-white').length === 1 && !blits(draws, 'snake').length);
  r = at(33, true); check('#162 step 33: no sprites, the mask without the body', !r.ex && r.mask === '256:0,0', r.ex + ' / ' + r.mask);
  S('mgBlast', null); S('mgDestroyed', false);
}

// ---- #175 the GAME OVER screen names the key that works in a browser: C, not F5 ----
{
  const seen = [], was = G('drawText'); S('drawText', (t, x, y) => seen.push(t + '@' + x + ',' + y)); S('continueArmed', false); G('drawGameOver')();
  check('#175 GAME OVER at (88,88), CONTINUE  C at (80,112)', seen.join('; ') === 'GAME  OVER@88,88; CONTINUE  C@80,112', seen.join('; ')); S('drawText', was);
}

// ---- #163 PrintPause: a black 40x8 box at (108,88) with PAUSE on it; the audio context stops and sound 4Dh plays ----
{
  const log = []; const ac = (n) => ({ state: 'running', suspend: () => { log.push(n + ' stop'); return Promise.resolve(); }, resume: () => { log.push(n + ' on'); return Promise.resolve(); }, destination: {} });
  const send = G('sendSound'); S('sendSound', (m) => log.push(JSON.stringify(m))); S('soundOn', true); S('audioCtx', ac('game')); S('running', true); S('currentRoom', 95); S('gameState', 'play'); S('fontImg', img('font')); S('fontMeta', A('font.json'));
  draws.length = 0; G('togglePause')();
  const box = draws.findIndex((c) => c.op === 'fillRect' && c.args.join() === '108,88,40,8'), last = draws.slice(box + 1).filter((c) => c.op === 'drawImage').map((c) => c.args[5] + ',' + c.args[6]).join(' ');
  check('#163 PAUSE stands at (108,88) on a black box, on top of everything', box > 0 && last === '108,88 116,88 124,88 132,88 140,88', last);
  G('togglePause')(); check('#163 the pause sound puts the music away (0x4D), going on brings it back', log.join('; ') === '{"restore":true};{"sound":77};{"restore":true}'.replaceAll(';', '; '), log.join('; ')); S('sendSound', send);
  S('audioCtx', null); S('running', false);
}

// ---- #165 the fade to black: every colour channel k levels down; menus: black while drawing, shots gone when closing ----
{
  S('gameState', 'capture'); S('captureFade', 2); draws.length = 0; G('drawCaptureFade')();
  const f = draws.filter((c) => c.op === 'fillRect');
  check('#165 fade step 2 takes 2/7 off every channel', f.length === 2 && f.every((c) => c.args.join() === '0,0,256,212'), JSON.stringify(f.map((c) => c.args)));
  S('captureFade', 0); S('gameState', 'play'); S('currentRoom', 1); S('selectedItem', 0);
  G('playerShots').push({ type: 5, x: 1, y: 1 }, { type: 6, x: 1, y: 1 }); S('laserRoomCnt', 3);
  G('openMenu')('weapon'); check('#165 opening a menu: 7 ticks black, the shots stay for now', S && vm.runInContext('roomLoadTicks', sandbox) === 7 && G('playerShots').length === 2);
  G('closeMenu')(); check('#165 closing it removes shots, bombs and mines and resets the lasers; 25 ticks black', vm.runInContext('playerShots.length === 0 && laserRoomCnt === 0 && roomLoadTicks === 25', sandbox));
  vm.runInContext("equipRemoved = true; selectedWeapon = 0; weapons.clear(); weapons.set(1, 9); weapons.set(6, 9); openMenu('weapon')", sandbox);
  check('#165 captured: an empty menu, the arrow behind the two weapons he had', vm.runInContext('menuEntries.length === 0 && selectIdx === 3', sandbox));
  vm.runInContext("equipRemoved = false; weapons.clear(); gameState = 'play'; roomLoadTicks = 0", sandbox);
}

// ---- #170 found by comparing every room with the original, dot by dot (Tools/z80/pictures.mjs) ----
{
  const run = (code) => vm.runInContext(code, sandbox);
  const last = (dd, tag) => dd.map((c, i) => (c.op === 'drawImage' && c.args[0] && c.args[0].__tag === tag ? i : -1)).filter((i) => i >= 0).pop() ?? -1;
  S('selectedItem', 0); S('selectedWeapon', 0); S('textBox', null);
  // The bar is part of the bitmap: a figure at the bottom stands in front of it.
  let dd = scene(59, (s) => { s.y = 190; });
  check('#170 Snake stands in front of the status bar', last(dd, 'snake') > dd.map((c, i) => (c.op === 'fillRect' && c.args[1] >= 192 ? i : -1)).filter((i) => i >= 0).pop());
  // Text window open: the figures stand still, also when their place changes.
  const placed = (d) => blits(d, 'snake').map((c) => c.args[5] + ',' + c.args[6]).join();
  const before = placed(scene(59));
  draws.length = 0; G('snake').x += 2; S('gameState', 'text'); frame(); const frozen = placed(draws);
  S('gameState', 'play'); draws.length = 0; frame(); const after = placed(draws);
  check('#170 while a text is open the figures are not drawn anew (TextBoxPatch)', before !== '' && frozen === '' && after !== '' && after !== before, [before, frozen, after].join(' | '));
  // Snake in the water: SnakeAttrWater 0F6h, SnakeAttrWaterW 0F5h on bit 3 of TickCounter.
  const wet = (bob) => blits(scene(59, (s) => { s.anim = G('ANIM_WATER'); s.bob = bob; }), 'snake')[0].args[6];
  check('#170 in the water he goes one line up and down', wet(0) - wet(1) === 1, wet(0) + ' ' + wet(1));
  G('snake').anim = G('ANIM_NORMAL'); G('snake').bob = 0;
  // SetSprWater: any weapon in his hands.
  S('selectedWeapon', 1); G('snake').anim = G('ANIM_WATER'); check('#170 with a weapon in the water: the armed pose', /^armed-water-/.test(G('playerSpriteKey')()), G('playerSpriteKey')());
  S('selectedWeapon', 0); G('snake').anim = G('ANIM_NORMAL');
  // The beam of a camera: nine sprites every 16 lines, the tenth only 7 further (CameraLaser10, 8Fh).
  dd = scene(59, () => { S('laserShots', [{ x: 100, y: 16, max: 10, anim: 10 }]); });
  const beam = dd.filter((c) => c.op === 'fillRect' && c.args[2] === 2 && c.args[3] === 16).map((c) => c.args[1]);
  check('#170 the last piece of a camera beam is 7 lines below the one before', beam.length === 10 && beam[1] - beam[0] === 16 && beam[9] - beam[8] === 7, beam.join());
  S('laserShots', []);
  // Walls are made of the tiles their room has loaded: other tiles in 169, 172 and 200.
  const gfx = A('door-gfx.json');
  check('#170 rooms 172, 200 and 169 have a wall picture of their own', gfx[12].byRoom[172].img === 'wall-12.r172.png' && gfx[12].byRoom[200].img === 'wall-12.r200.png' && gfx[17].byRoom[169].img === 'wall-17.r169.png');
  check('#170 the left column of the wall in room 169 can be walked through, in room 93 not', gfx[17].byRoom[169].solid.every((r) => r.join() === '0,1') && gfx[17].solid.every((r) => r.join() === '1,1'));
  // SprSetJetGuard: the ordinary guards wear the jetpack there.
  check('#170 the rooms with jetpack guards (SpritesetRooms)', [...G('JETGUARD_SET_ROOMS')].join() === '40,41,42,44,48,89,92,154,160,162,187,221');
  // The goggles colour the big machines, because they are tiles.
  S('mgImg', img('mg')); G('infraredImgs').mg = img('mg-infrared');
  check('#170 Metal Gear is grey through the goggles', blits(scene(118, () => S('selectedItem', G('SELECTED_GOGGLES'))), 'mg-infrared').length === 1 && blits(scene(118, () => S('selectedItem', 0)), 'mg').length === 1);
  // The pit has the colours of its room.
  const pits = A('pitfall.json'); S('pitfallRows', pits); S('pitfallImg', img('pit', 64, 384));
  const pit = (room, item) => blits(scene(room, () => { S('selectedItem', item || 0); S('pitfalls', [{ x: 100, y: 100, state: 'open', size: 32 }]); }), 'pit').map((c) => c.args[2]);
  check('#170 a pit is drawn with the colours of the room, and grey through the goggles', Math.floor(pit(76)[0] / 64) === 0 && Math.floor(pit(205)[0] / 64) === pits.rooms[205] && Math.floor(pit(76, G('SELECTED_GOGGLES'))[0] / 64) === pits.goggles, [pit(76)[0], pit(205)[0]].join());
  S('pitfalls', []); S('selectedItem', 0);
  // An explosion that sticks out of the picture on the left: the sprite's X is one byte.
  S('shotsSheet', img('shots', 256, 32)); S('shotsMeta', A('shots.json'));
  const parts = blits(scene(59, () => { G('playerShots').push({ type: 6, status: 2, timer: 3, medium: true, slot: 0, x: 10, y: 100 }); }), 'shots').map((c) => c.args[5]);
  check('#170 the left half of an explosion at X 10 is seen at X 250', parts.join() === '250,10', parts.join());
  run('playerShots.length = 0');
  // SetShotSpr: a shot is seen where it was before a step that ends at a wall.
  run("playerShots.length = 0; newShot({ type: 7, x: 50, y: 60 }); playerShots[0].x = 54"); check('#170 a new shot is shown at its starting point', run('playerShots[0].shownX') === 50); run('playerShots.length = 0');
}

{ // #170, found by laying the pictures of both games on each other (Tools/z80/pictures.mjs)
  const run = (code) => vm.runInContext(code, sandbox), black = (dd) => { const a = dd.findIndex((c) => c.op === 'drawImage'); return dd.slice(a).filter((c) => c.op === 'fillRect').map((c) => c.args.join()); };
  // EraseDoor*: black lines, whatever is behind the door, and black until the room is drawn again.
  const door = (type, k, erased) => black(scene(11, () => { const l = G('activeDoors'); l.length = 1; Object.assign(l[0], { type, x: 40, y: 40, img: null, open: !!erased, erased: !!erased, opening: k > 0, openTotal: 64, openTimer: 64 - 2 * k }); }));
  const has = (type, k, r, erased) => door(type, k, erased).includes(r);
  check('#170 a north door goes black from the left', has(1, 10, '40,40,10,32'), door(1, 10).slice(0, 3).join(' '));
  check('#170 a south door without a picture goes black from the right', has(2, 10, '62,40,10,8'), door(2, 10).slice(0, 3).join(' '));
  check('#170 west: columns from below, never the top line', has(3, 4, '40,72,1,4') && has(3, 99, '47,69,1,35'), door(3, 4).slice(0, 3).join(' '));
  check('#170 east: columns from above', has(4, 4, '40,68,1,4') && has(4, 4, '47,40,1,4'), door(4, 4).slice(0, 3).join(' '));
  check('#170 a lift door goes black from the centre', has(5, 5, '47,40,10,32'), door(5, 5).slice(0, 3).join(' '));
  check('#170 an opened door stays black until the room is drawn again', has(2, 0, '40,40,32,8', true) && !door(2, 0).includes('40,40,32,8'));
  // BigExplosionLogic: three pictures, 16x16, 16x16 and 32x32.
  S('explosionBSheet', img('exB', 64, 16)); S('shellBurstImg', null); S('tankShellSheet', img('shell'));
  const burst = (n) => { const dd = scene(65, () => run(`tankShells.length = 0; tankShells.push({ x: 100, y: 90, explode: ${n} })`)); run('tankShells.length = 0');
    return [...blits(dd, 'exB'), ...blits(dd, 'exB-white'), ...blits(dd, 'shots'), ...blits(dd, 'shell')].map((c) => c.args.slice(1).join()).join('|'); };
  check('#170 a shell that lands bursts in three pictures', burst(0x0D) === '0,0,16,16,92,83,16,16' && burst(8) === '16,0,16,16,92,83,16,16' && burst(7) === '256,0,32,32,84,75,32,32', [burst(13), burst(8), burst(7)].join(' / '));
  { const d = [255, 0, 0, 255, 255, 255, 0, 255, 255, 255, 255, 255], real = G('pixelsOf'); S('pixelsOf', (i) => ({ cv: i, c: { putImageData() {} }, data: { data: d } })); S('shellBurstImg', null); run('shellBurst()'); S('pixelsOf', real);
    check('#170 its red and yellow change places (BigExplSprCols)', d.join() === '255,255,0,255,255,0,0,255,255,255,255,255', d.join()); }
  // The digits of the countdown are palette red.
  { const d = [255, 36, 36, 255], real = G('pixelsOf'); S('pixelsOf', (i) => ({ cv: i, c: { putImageData() {} }, data: { data: d } })); S('redDigitsImg', null); run('redDigits({ width: 8 })'); S('pixelsOf', real); S('redDigitsImg', null);
    check('#170 the countdown is red without a tint', d.join() === '255,0,0,255', d.join()); }
  // The lorry shakes the page, so the status bar goes along.
  const wob = G('LORRY_WOBBLE'), at = wob.findIndex((v) => v), low = (cnt) => scene(4, () => { S('gameState', 'lorry'); S('lorryCnt', cnt); }).filter((c) => c.op === 'fillRect' && c.args[1] > 180 && c.args[3] < 60).map((c) => c.args[1]);
  const still = low(0x90), shaken = low(at * 2);
  check('#170 a driving lorry shakes the status bar too', still.length > 0 && still.join() === shaken.map((y) => y + wob[at]).join(), wob[at] + ': ' + still + ' / ' + shaken);
  // Guards: split over their sprites, wading ones show their upper half twice, no sleep sign in an alarm.
  const wasG = G('guardSheet'), wasA = G('guardAtlas'); S('guardSheet', img('gsheet')); S('guardAtlas', A('guard.json')); S('zzzImg', img('zzz')); S('zzzMeta', A('zzz.json'));
  const gd = (o, alarm) => { const dd = scene(4, () => { S('alertMode', !!alarm); const g = G('makeGuard')({ x: 120, y: 100, dir: 'left', path: [] }); Object.assign(g, o); G('guards').push(g); }); S('alertMode', false); return dd; };
  const at5 = (dd, tag) => blits(dd, tag).map((c) => c.args.slice(5).join()).join('|');
  check('#170 a wading guard is his head part drawn twice', at5(gd({ wading: true, spr: 0 }), 'gsheet').split('|').every((r) => /,16,16$/.test(r)) && blits(gd({ wading: true, spr: 0 }), 'gsheet').length >= 1, at5(gd({ wading: true, spr: 0 }), 'gsheet') + ' & ' + at5(gd({ wading: true, spr: 1 }), 'gsheet'));
  check('#170 the sleep sign is gone in an alarm', blits(gd({ asleep: true }), 'zzz').length === 1 && !blits(gd({ asleep: true }, true), 'zzz').length);
  G('guards').length = 0; S('guardSheet', wasG); S('guardAtlas', wasA);
  S('gameState', 'play');
}

let pass = 0;
for (const r of results) {
  console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  [' + r.extra + ']' : ''));
  if (r.ok) pass++;
}
console.log(`\nrender.headless: ${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
