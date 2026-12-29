// Exported ART checks: decodes the real PNGs and compares pixels with numbers taken from the
// disassembly (pattern bytes, RoomPaletteN entries), so an export with the wrong palette or a missing
// sprite cannot pass just because "something is drawn". (#141, #142)
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const check = (n, c, extra) => { console.log((c ? '  ok  ' : 'FAIL  ') + n + (extra ? '  [' + extra + ']' : '')); c ? pass++ : fail++; };
const at = (p) => fileURLToPath(new URL('./assets/' + p, import.meta.url));
const json = (p) => JSON.parse(fs.readFileSync(at(p), 'utf8'));

// Minimal PNG reader: 8-bit RGB/RGBA, non-interlaced (what the exporters write).
function png(p) {
  const b = fs.readFileSync(at(p));
  let o = 8, w = 0, h = 0, bpp = 4; const idat = [];
  while (o < b.length) {
    const len = b.readUInt32BE(o), type = b.toString('latin1', o + 4, o + 8), d = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') {
      w = d.readUInt32BE(0); h = d.readUInt32BE(4);
      if (d[8] !== 8 || (d[9] !== 6 && d[9] !== 2) || d[12]) throw new Error(p + ': unsupported PNG format');
      bpp = d[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(d);
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), st = w * bpp, out = Buffer.alloc(h * st);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (st + 1)];
    for (let x = 0; x < st; x++) {
      const a = x >= bpp ? out[y * st + x - bpp] : 0, u = y ? out[(y - 1) * st + x] : 0;
      const c = x >= bpp && y ? out[(y - 1) * st + x - bpp] : 0;
      const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c);
      const pred = [0, a, u, (a + u) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][f];
      out[y * st + x] = raw[y * (st + 1) + 1 + x] + pred;
    }
  }
  return { w, h, px: (x, y) => { const i = (y * w + x) * bpp; return bpp === 4 && !out[i + 3] ? null : [out[i], out[i + 1], out[i + 2]].join(','); } };
}
const count = (im, x0, y0, w, h, rgb) => { let n = 0; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const c = im.px(x, y); if (rgb ? c === rgb : c) n++; } return n; };

// ---- #142 pellet4: ShotGunShot4 = sprites 3-6 of SprSGunnerShot at (0,0) (16,0) (0,16) (16,16) ----
const sg = json('sgunner.json').frames, sheet = png('sgunner.png'), p4 = sg.pellet4;
check('#142 the sheet has a 32x32 pellet4 cell inside its bounds', !!p4 && p4.w === 32 && p4.h === 32 && p4.x + 32 <= sheet.w && p4.y + 32 <= sheet.h);
const quads = [[0, 0], [16, 0], [0, 16], [16, 16]].map(([x, y]) => count(sheet, p4.x + x, p4.y + y, 16, 16));
check('#142 its quadrants carry the pixel counts of SprSGunnerShot sprites 3-6', quads.join() === '16,19,16,20', quads.join());

// ---- #141 doors take the ROOM's palette -------------------------------------------------------------
// Index 5 is the main colour of the upright doors. MSX 3-bit RGB -> 8 bit is c*255/7;
// a palette row is (index, 0RRR0BBB, 00000GGG).
const gfx = json('door-gfx.json'), doors = json('doors.json');
const RGB5 = {0: [3,2,1], 1: [1,2,3], 2: [3,2,1], 3: [2,2,2], 4: [1,2,2], 5: [4,2,1], 6: [3,2,1], 7: [1,2,2], 8: [1,2,2], 9: [3,3,2], 10: [2,2,2], 14: [1,2,1]};   // [R,G,B] of index 5, data/palettes.asm
const RGB3 = {0: [0,1,1], 1: [1,1,1], 2: [1,1,1], 3: [1,1,0], 4: [1,1,1], 5: [4,3,2], 6: [1,1,1], 7: [2,1,0], 8: [3,1,0], 9: [1,1,0], 10: [1,1,1], 14: [1,1,1]};   // index 3
const css = (t) => Object.fromEntries(Object.entries(t).map(([p, c]) => [p, c.map((v) => Math.floor(v * 255 / 7)).join(',')]));
const C5 = css(RGB5), C3 = css(RGB3);
// the south door (GfxDoorDown) has no index-5 pixels; its only room-palette index is 3
for (const [name, type, idx, IDX] of [['north', 1, 5, C5], ['south', 2, 3, C3], ['west', 3, 5, C5], ['east', 4, 5, C5], ['elevator', 5, 5, C5]]) {
  const g = gfx[type], n0 = (() => { const im = png(g.img); return count(im, 0, 0, im.w, im.h, IDX[0]); })();
  const bad = [];
  for (const [p, f] of Object.entries(g.byPal)) { const im = png(f); if (count(im, 0, 0, im.w, im.h, IDX[p]) < n0 || !n0) bad.push(p); }
  const gg = png(g.gogglesImg); if (count(gg, 0, 0, gg.w, gg.h, IDX[10]) < n0) bad.push('goggles');
  check(`#141 door-${name}: index ${idx} has the RoomPaletteN colour in every variant`, bad.length === 0, bad.length ? 'bad: ' + bad : n0 + ' px');
}
const missing = [];
for (const [r, ds] of Object.entries(doors)) for (const d of ds) {
  const g = gfx[d.type]; if (!g) continue;                      // type 6 is invisible
  if (d.pal == null || !g.gogglesImg || (d.pal !== 0 && !(g.byPal && g.byPal[d.pal]) && d.type <= 5)) missing.push(r + ':' + d.id);
}
check('#141 every placed door has a variant for its room palette, and a goggles one', missing.length === 0, missing.slice(0, 5).join(' '));
const files = Object.values(gfx).flatMap((g) => [g.img, g.gogglesImg, g.darkImg, ...Object.values(g.byPal || {})]).filter(Boolean);
check('#141 every referenced door image exists', files.every((f) => fs.existsSync(at(f))), files.length + ' files');

// ---- #127 the rolling barrel: SprsetPal19 (slot 2 = 44h,4 and 0Dh = 22h,2) + black, i.e. a grey drum ---
{
  const b = png('barrel.png'), cols = new Set(); let lit = 0;
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) { const c = b.px(x, y); if (c) { cols.add(c); lit++; } }
  const want = [4, 2, 0].map((v) => Array(3).fill(Math.round(v * 255 / 7)).join());
  const near = (c) => want.some((w) => w.split(',').every((v, i) => Math.abs(v - c.split(',')[i]) <= 1));
  check('#127 the barrel has exactly the 3 greys of SprsetPal19', cols.size === 3 && [...cols].every(near), [...cols].join(' | '));
  check('#127 ...on its 4452 decoded pixels', lit === 4452, 'lit=' + lit);
}

// ---- #162 Snake's colours are MSX2 levels, and the mask of colour 15 in Metal Gear's room is black in the room itself ----
{
  const s = png('snake.png'), L = [0, 1, 2, 3, 4, 5, 6, 7].map((v) => Math.floor(v * 255 / 7)), cols = new Set();
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) { const c = s.px(x, y); if (c) cols.add(c); }
  const teal = [L[1], L[2], L[2]].join(), tan = [L[6], L[4], L[3]].join();
  check('#162 snake.png: MSX2 levels only, outline pure black, SnakePal teal and tan', [...cols].every((c) => c.split(',').every((v) => L.includes(+v))) && [teal, tan, '0,0,0'].every((c) => cols.has(c)), [...cols].join(' | '));
  const m = png('metalgear-flash.png'), room = png('rooms/118.png'), mg = png('metalgear.png'), bg = png('metalgear-bg.png'); let bad = 0; const n = [0, 0];
  for (let f = 0; f < 2; f++) for (let y = 0; y < 192; y++) for (let x = 0; x < 256; x++) if (m.px(f * 256 + x, y)) {
    const inside = x >= 96 && x < 160 && y >= 32 && y < 128; n[f]++;
    if ((inside ? (f ? bg : mg).px(x - 96, y - 32) : room.px(x, y)) !== '0,0,0') bad++; }
  check('#162 metalgear-flash.png covers only black pixels, 17859 in all, more with the body than without', !bad && n[0] + n[1] === 17859 && n[0] > n[1], n.join(' + ') + ', wrong ' + bad);
}

// ---- #144 floor items share the HUD icons ------------------------------------------------------------
const ic = json('hud-icons.json').icons, hud = png('hud-icons.png');
const WEAPON_XY = [0x6000, 0x6020, 0x6040, 0x6060, 0x6081, 0x6091, 0x60A1, 0x60B1];   // data/weapongfxxy.asm
check('#144 weapon icon widths follow bit 0 of WeaponGfxXY (even 32, odd 16)',
  WEAPON_XY.every((w, i) => ic['w' + (i + 1)].w === ((w & 1) ? 16 : 32)));
{ // GfxItems uses colours 7 and 10, which SnakePal owns (Banks0123.asm:2890: 7 = 12h,2 -> R1 G2 B2; 0Ah = 63h,4 -> R6 G4 B3)
  const c = {}; for (let y = 0; y < hud.h; y++) for (let x = 0; x < hud.w; x++) { const k = hud.px(x, y); if (k) c[k] = (c[k] || 0) + 1; }
  const LEVEL = [0, 1, 2, 3, 4, 5, 6, 7].map((v) => Math.floor(v * 255 / 7));   // RoomViewer truncates
  const C = [[1, 2, 2], [6, 4, 3], [2, 6, 7], [6, 6, 1]].map((q) => q.map((v) => LEVEL[v]).join());
  check('HUD icons: colours 7 and 10 come from SnakePal, none from the boot palette', c[C[0]] === 699 && c[C[1]] === 308 && !c[C[2]] && !c[C[3]], Object.entries(c).map((e) => e.join('x')).join(' '));
}
{ // Snake's shots use the same two slots (data/weaponspratt.asm: grenade 7 + 0Ah, rocket 7 + 0Ch)
  const s = png('shots.png'), c = new Set(); for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) { const k = s.px(x, y); if (k) c.add(k); }
  const ok = (k) => ['36,73,73', '218,146,109'].some((v) => v === k);
  check('shots: slots 7 and 0Ah are the SnakePal colours, not the boot cyan and yellow', [...c].filter(ok).length === 2 && !c.has('73,218,255') && !c.has('218,218,36'), [...c].join(' | '));
}
for (const f of ['guard.png', 'prisoner.png', 'bigboss.png']) { // slot 0Fh is black (PalMenuWeapon 0,0); 2 and 0Dh are recoloured per room
  const s = png(f), c = {}; for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) { const k = s.px(x, y); if (k) c[k] = (c[k] || 0) + 1; }
  check(f + ': the overlap is pure black', c['0,0,0'] > 600 && Object.keys(c).length === 3, JSON.stringify(c));
}
{ // ActorSprColors8: the shadow is colour 9; RoomPalette8 (every room with jetpacks) has (0,1,1) there
  const s = png('shadow.png'), c = {}; for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) { const k = s.px(x, y); if (k) c[k] = (c[k] || 0) + 1; }
  check('the shadow of a flying guard is slot 9 of RoomPalette8, not black', JSON.stringify(c) === '{"0,36,36":107}', JSON.stringify(c));
}
check('#144 colour 0 is transparent (VDP_Copy_Dot is a transparent copy)',
  Object.values(ic).every((c) => { const n = count(hud, c.x, 0, c.w, 16); return n > 0 && n < c.w * 16; }));

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
