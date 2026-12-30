// Headless verification for the text system (SetText/TextBoxLogic/TW_PrintChar + the decoded
// idxTexts table). Loads the REAL web/game.js + the real texts.json in a vm sandbox and checks
// the decode (texts 3/10 wording, pages), the print cadence (one char per TickCounter & 3 == 0
// ROM iteration), the print SFX, page waits + the enter icon, skip-to-next-page, the text-10
// auto-advance timer, wrapping, and the per-type window geometry.
// Run: node web/text.headless.mjs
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
    rec[m] = (...a) => calls.push({ m, a });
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
sandbox.__texts = JSON.parse(fs.readFileSync(path.join(dir, 'assets', 'texts.json'), 'utf8'));
sandbox.__fontMeta = JSON.parse(fs.readFileSync(path.join(dir, 'assets', 'font.json'), 'utf8'));

let src = fs.readFileSync(path.join(dir, 'game.js'), 'utf8').replace(/\bmain\(\);\s*$/, '// main() stripped\n');
const results = [];
sandbox.__check = (name, cond, extra='') => results.push({ name, ok: !!cond, extra });
sandbox.__calls = calls;

const test = `
;(function(){
  textsData = __texts;
  fontImg = {}; fontMeta = __fontMeta;
  gameState = 'play';
  assets.textBuf = 'SFX23';
  const sfx = [];
  playBuf = (b) => sfx.push(b);
  // Readable decode of the raw ROM char codes (font glyph chart; see export-texts.mjs).
  const R = { 0x3a:'(c)', 0x3d:'!', 0x3e:'!!', 0x40:'-', 0x5b:'?', 0x5c:'.', 0x5e:'.', 0x5f:',', 0x60:',', 0x97:"'" };
  const rd = (s) => [...s].map((c) => R[c.charCodeAt(0)] || c).join('');

  // --- the decoded table (Tools/export-texts.mjs vs the disassembly's inline comments) ---
  const t3 = textsData[3];
  __check('text 3 = the mission briefing, 2 pages (the 0xFD page wait)',
    t3.pages.length === 2 && rd(t3.pages[0].join(' ')) === "THIS IS BIG BOSS... MISION! GAIN ACCESS TO THE ENEMY'S FORTRESS, OUTER HEAVEN."
      && rd(t3.pages[1].join(' ')) === 'TAKE ACTION NOT TO BE DISCOVERED BY THE ENEMY. ...OVER',
    JSON.stringify(t3.pages.map(p => rd(p.join(' ')))));
  __check('text 3 window config: type 3 (radio box) + prompt icon nibble', t3.cfg === 0x13, 'cfg='+t3.cfg);
  __check('text 10 = Snake calling out', rd(textsData[10].pages[0].join(' ')) === 'THIS IS SOLID SNAKE... YOUR REPLY,PLEASE.',
    rd(textsData[10].pages[0].join(' ')));
  __check('text 131 = RESCUED (prisoner)', rd(textsData[131].pages[0][0]) === 'RESCUED');

  // --- cadence: one char per TickCounter & 3 == 0 iteration (= every 8 of our 60Hz ticks) ---
  const opened = () => { while (textBox && textBox.grow < textBoxEffect(textBox)[0]) updateTextBox(); if (textBox) textBox.hold = 0; };   // let the window finish growing
  const tick = () => { tickCounter = (tickCounter + 1) & 0xff; updateTextBox(); };
  setText(3);
  __check('setText pauses play into the text mode', gameState === 'text' && textBox.id === 3);
  opened();
  // TW_PrintChar3 mask 3 at the FULL tick rate (text mode runs light — no TickInProgress
  // halving): one char per 4 ticks, ~15 chars/s.
  tickCounter = 0; sfx.length = 0;
  for (let i = 0; i < 4; i++) tick();
  __check('exactly 1 char after 4 ticks (mask 3, full tick rate)', textBox.shown === 1, 'shown='+textBox.shown);
  __check('print SFX per visible char', sfx.length === 1 && sfx[0] === 'SFX23', 'sfx='+sfx.length);
  for (let i = 0; i < 4 * 4; i++) tick();
  __check('5 chars after 20 ticks ("THIS "), space silent', textBox.shown === 5 && sfx.length === 4,
    'shown='+textBox.shown+' sfx='+sfx.length);

  // --- page wait + the blinking enter icon (cfg high nibble; char 0x3F at PromptXY) ---
  const page0len = textBox.pages[0].reduce((n, l) => n + l.length, 0);
  let g0 = 0;
  while (!textBox.wait && g0++ < 2000) tick();
  __check('page 0 printed -> waiting', textBox.wait === true && textBox.page === 0 && textBox.shown === page0len,
    'shown='+textBox.shown+'/'+page0len);
  const ARROW_SX = (0x3F - fontMeta.first) * fontMeta.charW;
  tickCounter = 0x10; __calls.length = 0; drawTextWindow();
  const icon = () => __calls.some(c => c.m === 'drawImage' && c.a[0] === fontImg && c.a[1] === ARROW_SX
                                       && c.a[5] === 0xD4 && c.a[6] === 0xA8);
  __check('enter icon blinks at PromptXY (212,168) while waiting', icon());
  tickCounter = 0x20; __calls.length = 0; drawTextWindow();
  __check('enter icon off-phase', !icon());
  // window geometry: type 3 = the radio text box at (32,116), 195x66: where TextBoxEffectDat's
  // growing ends (0x20 steps), measured the same in a recording of the original. TextBoxXYSize's 200x72 is only the saved area.
  __calls.length = 0; drawTextWindow();
  // DrawTextBoxIn: the last four bars are the white frame: top, bottom, left, right.
  const win = () => { const f = __calls.filter(c => c.m === 'fillRect').slice(-4); return f.length < 4 ? '-' : [f[0].a[0], f[0].a[1], f[0].a[2], f[2].a[3]].join(); };
  __check('type-3 window box at ROM geometry', win() === '32,116,195,66', win());
  // An even X: the black of the inside starts at 34 and is 192 wide, so the column next to the right side keeps the picture.
  __check('the inside is filled in whole bytes (DrawTextBoxIn3)', __calls.some(c => c.m === 'fillRect' && c.a.join() === '32,117,192,63'), __calls.filter(c => c.m === 'fillRect' && c.a[3] === 63).map(c => c.a.join()).join(' '));

  dismissText(); tick();
  __check('dismiss advances to page 1', textBox.page === 1 && textBox.shown === 0 && !textBox.wait);
  tick(); tick(); dismissText(); tick(); tick(); tick();        // wiped, then TextBox_End
  __check('skip mid-print jumps past the LAST page -> closes (SkipText)', textBox === null && gameState === 'play', JSON.stringify(textBox && [textBox.closing, textBox.page, textBox.shown]));

  // --- text 10 auto-advances after 0x60 iterations (TW_Wait, Banks0123.asm:8175) ---
  setText(10); opened();
  const len10 = textBox.pages[0].reduce((n, l) => n + l.length, 0);
  tickCounter = 0;
  while (textBox && textBox.shown < len10) tick();
  let guard_ = 0;
  while (textBox && !textBox.closing && guard_++ < 0x70 * 2 + 8) tick();
  tick(); tick();                                      // wiped; TW_GetTextPage and TextBox_End take a tick each
  __check('text 10 dismisses itself 4 + 96 TICKS after its last character (100 frames in a recording of the original)',
    textBox === null && gameState === 'play' && guard_ === 100, 'ticks='+guard_);

  // --- the window grows one step per tick before anything is printed (TextBoxAppear, TextBoxEffectDat) ---
  {
    setText(1); textBox.cfg = 1; tickCounter = 0; const box = [];
    for (let i = 0; i < 24 && textBox.shown === 0; i++) { tick(); __calls.length = 0; drawTextWindow(); box.push(win()); }
    __check('one more tick, TW_Init draws nothing, then step 1 = 24x7 at (116,25)', box.shift() === '-' && box[0] === '-' && box[1] === '116,25,24,7', box.slice(0, 3).join(' | '));
    __check('step 9 = 88x23 at (84,17)', box[9] === '84,17,88,23', box[9]);
    __check('step 18 is the full window, 160x41 at (48,8)', box[17] !== box[18] && box[18] === '48,8,160,41' && box[19] === box[18], box[18]);
    __check('the first character comes on the first mask tick after that (24)', textBox.shown === 1 && box.length === 23, 'ticks='+box.length);
    textBox = null; gameState = 'play'; setText(1); dismissText();
    __check('keys are ignored while the window grows', textBox !== null && textBox.page === 0 && !textBox.skipped);
    textBox = null; gameState = 'play';
    const size = [0, 1, 2, 3, 4].map(c => { const r = textBoxRect({ cfg: c }, TEXT_BOX_EFFECT[c][0] - 1); return [r.x, r.y, r.w, r.h].join(); });
    __check('final windows of the five types', size.join(' ') === '160,24,64,17 48,8,160,41 90,5,132,63 32,116,195,66 54,15,148,27', size.join(' '));
  }

  // --- wrap: a synthetic long line wraps at TextX + clearNX - 8 and steps +12 per line ---
  textsData[999] = { cfg: 3, pages: [[ 'A'.repeat(40) ]] };
  setText(999); opened();
  textBox.shown = 40;
  __calls.length = 0; drawTextWindow();
  const ys = [...new Set(__calls.filter(c => c.m === 'drawImage' && c.a[0] === fontImg).map(c => c.a[6]))];
  __check('long line wraps onto +12px rows', ys.length >= 2 && ys[1] - ys[0] === 12, JSON.stringify(ys));
  dismissText();

  // ===== TW_Wait branch order (#44, #79) =====
  // mode 2: timer only, no keys, no prompt.  mode 1: keys AND timer, never a prompt.
  // mode 0: keys; text 10 or a nibble-clear non-last page also runs the timer; a nibble-SET
  // non-last page shows the prompt and waits for a key; the last page waits for a key only.
  const mk = (over) => Object.assign({ id: 1, mode: 0, cfg: 0x00, page: 0,
                                       pages: [['a'], ['b']], wait: true }, over);
  __check('#79 mode 1 auto-advances on the timer', textWaitAutoAdvances(mk({ mode: 1 })));
  __check('#79 mode 1 NEVER shows the enter prompt',
    !textShowsEnterIcon(mk({ mode: 1, cfg: 0xF0 })));
  __check('#44 mode 2 auto-advances and shows no prompt',
    textWaitAutoAdvances(mk({ mode: 2 })) && !textShowsEnterIcon(mk({ mode: 2, cfg: 0xF0 })));
  __check('#44 mode 0, nibble CLEAR, non-last page -> auto-advances (was stalling)',
    textWaitAutoAdvances(mk({ cfg: 0x00 })));
  __check('#44 mode 0, nibble SET, non-last page -> prompt, no timer',
    !textWaitAutoAdvances(mk({ cfg: 0xF0 })) && textShowsEnterIcon(mk({ cfg: 0xF0 })));
  __check('#44 the LAST page never auto-advances and shows no prompt',
    !textWaitAutoAdvances(mk({ cfg: 0xF0, page: 1 })) &&
    !textShowsEnterIcon(mk({ cfg: 0xF0, page: 1 })));
  __check('#44 text 10 auto-advances regardless of the nibble',
    textWaitAutoAdvances(mk({ id: 10, cfg: 0xF0 })));

  // ===== #79 mode 1 accepts keys, mode 2 does not =====
  setText(1, 1); textBox.wait = true; textBox.pages = [['a'], ['b']]; textBox.page = 0; opened();
  dismissText();
  __check('#79 mode 1 advances on a key press', textBox && textBox.page === 1);
  setText(1, 2); textBox.wait = true; textBox.pages = [['a'], ['b']]; textBox.page = 0; opened();
  dismissText();
  __check('#79 mode 2 still ignores keys', textBox && textBox.page === 0);
  textBox = null; gameState = 'play';

  // ===== #80 a SKIPPED text must not set its event flag =====
  jeniRocket = false;
  setText(117); opened(); textBox.shown = 0; textBox.wait = false;   // mid-print
  dismissText();                                           // SkipText -> sets SkipTextF
  while (textBox) { dismissText(); updateTextBox(); }
  __check('#80 mashing through text 117 does NOT set JeniRocketF', jeniRocket === false);
  jeniRocket = false;
  setText(117); opened(); textBox.wait = true; textBox.shown = pageChars(textBox);
  while (textBox) { textBox.wait = true; dismissText(); updateTextBox(); }
  __check('#80 reading text 117 through DOES set JeniRocketF', jeniRocket === true);
  jeniRocket = false; textBox = null; gameState = 'play';

  // ===== #82 STAFF roll print speed + silence =====
  { // #82 measure the actual print RATE: mask 7 must yield half the characters of mask 3
    const realPlay = playBuf; playBuf = () => {};
    const printed = (id) => {
      endingStatus = 0; setText(id); opened(); textBox.pages = [['ABCDEFGHIJKLMNOP']];
      textBox.shown = 0; textBox.wait = false; tickCounter = 0;
      for (let k = 0; k < 64; k++) { tickCounter = (tickCounter + 1) & 0xff; updateTextBox(); }
      const n = textBox.shown; textBox = null; gameState = 'play'; return n;
    };
    const fast = printed(1), staff = printed(45);
    __check('#82 the STAFF roll (text 45) prints at HALF speed (mask 7 vs 3)',
      staff * 2 === fast, 'normal=' + fast + ' staff=' + staff);
    playBuf = realPlay;
  }
  { // drive the printer and count SFX per tick-mask
    const realPlay = playBuf; let blips = 0; playBuf = () => { blips++; };
    endingStatus = 10; setText(45); opened(); textBox.pages = [['ABCD']]; textBox.shown = 0; textBox.wait = false;
    for (let k = 0; k < 64; k++) { tickCounter = (tickCounter + 1) & 0xff; updateTextBox(); }
    __check('#82 the ending staff roll prints SILENTLY (EndingStatus 10)', blips === 0, 'blips='+blips);
    endingStatus = 0; blips = 0;
    setText(1); opened(); textBox.pages = [['ABCD']]; textBox.shown = 0; textBox.wait = false;
    for (let k = 0; k < 64; k++) { tickCounter = (tickCounter + 1) & 0xff; updateTextBox(); }
    __check('#82 a normal text still blips per character', blips > 0, 'blips='+blips);
    playBuf = realPlay; textBox = null; gameState = 'play';
  }
  { // DrawSnakeFrame runs with every character; TW_TextEnd closes his mouth
    setText(10); opened(); textBox.pages = [['ABCDEFGH']]; textBox.shown = 0; textBox.wait = false; tickCounter = 0; const seen = new Set();
    for (let k = 0; k < 200 && !textBox.wait; k++) { tickCounter = (tickCounter + 1) & 0xff; updateTextBox(); if (!textBox.wait) seen.add(textBox.talk || 0); }
    __check('#172 Snake moves his mouth while his text appears, and closes it when it stands there', seen.size > 1 && textBox.wait && textBox.talk === 0, [...seen].join());
    textBox = null; gameState = 'play';
  }
})();
`;

vm.createContext(sandbox);
try { vm.runInContext(src + test, sandbox, { filename: 'game.js+test' }); }
catch (e) { console.error('HARNESS ERROR:', e); process.exit(2); }

let pass = 0;
for (const r of results) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  ['+r.extra+']' : '')); if (r.ok) pass++; }
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
