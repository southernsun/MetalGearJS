// Plays every room for up to 300 steps with random keys, weapons and items, and checks each step against a recording of the
// ORIGINAL game (Tools/z80/golden.gz: checksums only). It needs no game file. When a step differs, `node Tools/z80/run.mjs
// --rooms N --seeds S` shows what: it plays the original beside our game. See docs/tools/z80-compare.md.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readGolden, readScreens, readPics } from '../Tools/z80/golden.mjs';

const PARTS = 8;
if (process.argv[2]) {
  const { replay, keysOf } = await import('../Tools/z80/compare.mjs'), part = +process.argv[2] - 1, out = [];
  for (const [i, s] of readGolden().entries()) if (i % PARTS === part) {
    let at = -1, note = '';
    s.keys ||= keysOf(s);
    try { at = await replay(s, s.tick, s.rec); } catch (e) { note = e.stack.split('\n').slice(0, 2).join(' '); }
    out.push([s.mission ?? s.room, s.run + (s.mode ? ' --' + s.mode + (s.mode === 'mission' ? 's' : '') : ''), s.steps, at, note]);
  }
  const name = ['title', 'start'][part];
  if (name) { const { screens } = await import('../Tools/z80/screens.mjs'), rec = readScreens()[name], q = await screens(name, { replay: rec }); out.push([name === 'title' ? '(title and demos)' : '(start and intro)', 0, rec.length, q.diff ? q.step : 0, q.diff && 'step ' + q.step + ': node Tools/z80/screens.mjs ' + name]); }
  // Their pictures, pixel by pixel. The rooms in play have no such list: pictures.mjs.
  const which = ['title', 'start'][part - 2];
  if (which) {
    const { screens } = await import('../Tools/z80/screens.mjs'), P = await import('../Tools/z80/pictures.mjs'), scr = P.screen(), want = new Map(readPics()[which]), n = want.size; let wrong = -1;
    await screens(which, { replay: readScreens()[which], screen: scr, look(m, sb, i) { if (!want.has(i)) { sb.__G('drawFigures')(); return; } if (P.pictureSum(P.picturePort(sb, scr)) !== want.get(i) && wrong < 0) wrong = i; want.delete(i); } });
    if (wrong < 0 && want.size) wrong = [...want.keys()][0];
    out.push([`(${n} pictures of the ${which})`, 0, n, wrong < 0 ? 0 : wrong, 'step ' + wrong + ': node Tools/z80/pictures.mjs --' + which + ' --out folder']);
  }
  process.send(out);
} else {
  const parts = await Promise.all(Array.from({ length: PARTS }, (_, i) => new Promise((done) => {
    const p = fork(fileURLToPath(import.meta.url), [String(i + 1)], { silent: true }); let got = null, err = '';
    p.stderr.on('data', (d) => { err += d; }); p.on('message', (m) => { got = m; });
    p.on('exit', () => { if (!got) console.log('HARNESS ERROR: part ' + (i + 1) + ' ' + err.slice(0, 400)); done(got); });
  })));
  const all = parts.flatMap((p) => p || []).sort((a, b) => (+a[0] || 0) - (+b[0] || 0));
  for (const [room, seed, steps, at, note] of all)
    console.log((at === 0 ? 'PASS' : 'FAIL') + ` room ${room} seed ${seed} plays like the original for ${steps} steps` + (at === 0 ? '' : `  [${note || 'differs at step ' + at + ': node Tools/z80/run.mjs --rooms ' + room + ' --seeds ' + seed}]`));
  const good = all.filter((r) => r[3] === 0).length;
  console.log(`original.headless: ${good}/${all.length} scenes the same`);
  process.exit(good === readGolden().length + 4 && parts.every(Boolean) ? 0 : 1);
}
