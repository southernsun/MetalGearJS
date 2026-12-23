// Self-test for the differential-trace tooling (Tools/trace/, docs/tools/differential-trace.md).
// It cannot run the emulator, so it checks the three things that would make a real comparison
// lie: (1) the RAM addresses resolved from Variables.asm agree with the assembler listing,
// (2) the port replay is deterministic and actually moves Snake on the recorded input, and
// (3) the diff finds an injected divergence at exactly the right frame and variable.
// Run: node web/trace.headless.mjs
import fs from 'node:fs';
import path from 'node:path';
import { resolveVariables, traceAddresses, TRACE_VARS } from '../Tools/trace/vars.mjs';
import { portTrace, portTraceRooms, roomEntryFrames } from '../Tools/trace/port-trace.mjs';
import { diffTraces, diffSegments } from '../Tools/trace/trace-diff.mjs';
import { romDir } from '../Tools/rom-source.mjs';

const results = [];
// Addresses as assembled, read once from MetalGear.lst (e.g. `ld a,(Room)` = 3A 30 C1 -> 0xC130).
// The listing is an untracked build product of the disassembly repo, so a fresh clone (CI) lacks
// it; these keep the Variables.asm check independent there. A local listing is checked as well.
const LISTED = {
  ControlsHold: 0xC007, GameStatus: 0xC000, Room: 0xC130, GameMode: 0xC151, PlayerControlMod: 0xC180,
  PlayerX: 0xC184, PlayerY: 0xC182, PlayerDirection: 0xC185, Life: 0xC131, DamageDelayTimer: 0xC199,
  AlertMode: 0xC602, SelectedWeapon: 0xC134, SelectedItem: 0xC135, Class: 0xC132,
};
const check = (name, cond, extra = '') => results.push({ name, ok: !!cond, extra });

// One assembled instruction that names `label` as its 16-bit operand, decoded to the address:
// `ld a,(L)` = 3A lo hi, `ld (L),a` = 32 lo hi, `ld hl,L` = 21 lo hi, `ld de,L` = 11 lo hi.
function listedAddress(lst, label) {
  for (const line of lst.split(/\r?\n/)) {
    const m = line.match(/^\S+\s+[0-9A-F]{4} (3A|32|21|11) ([0-9A-F]{2}) ([0-9A-F]{2})\s+(.*)$/);
    if (!m) continue;
    const ops = m[4].replace(/;.*$/, '').replace(/\s+/g, ' ').trim();
    if (ops === `ld a, (${label})` || ops === `ld (${label}), a` ||
        ops === `ld hl, ${label}` || ops === `ld de, ${label}`)
      return parseInt(m[3] + m[2], 16);
  }
  return null;
}

try {
  // ---- 1. addresses: Variables.asm map vs the assembled addresses ------------------------------
  const vars = resolveVariables();
  const traced = traceAddresses(vars);
  check('Variables.asm resolves: GameStatus is the map base 0xC000', vars.GameStatus === 0xC000);
  check('every traced variable has an address', traced.every((t) => Number.isInteger(t.addr)));
  for (const t of traced)
    check(`${t.rom} address 0x${t.addr.toString(16)} matches the assembled address`, t.addr === LISTED[t.rom],
      LISTED[t.rom] == null ? 'missing from LISTED' : '0x' + LISTED[t.rom].toString(16));
  const lstPath = path.join(romDir, 'MetalGear.lst');
  if (fs.existsSync(lstPath)) {
    const lst = fs.readFileSync(lstPath, 'utf8');
    const wrong = traced.filter((t) => listedAddress(lst, t.rom) !== LISTED[t.rom]).map((t) => t.rom);
    check('the LISTED addresses agree with the local MetalGear.lst', wrong.length === 0, wrong.join(','));
  } else {
    console.log('NOTE: no MetalGear.lst in ' + romDir + '; using the stored LISTED addresses only');
  }

  // ---- 2. port replay: a synthetic "emulator" trace entering room 0, then holding RIGHT -------
  const frames = 60;
  const start = { x: 88, y: 72 };          // a walkable spot in room 0 (port collision)
  const base = { ControlsHold: 0, Room: 121, GameMode: 0, PlayerControlMod: 0, PlayerX: start.x, PlayerY: start.y,
                 PlayerDirection: 2, Life: 24, DamageDelayTimer: 0, AlertMode: 0, SelectedWeapon: 0, SelectedItem: 0, Class: 0 };
  const rom = [{ ...base, f: 0 }];
  for (let i = 1; i <= frames; i++)
    rom.push({ ...base, f: i, Room: 0, ControlsHold: i > 1 ? 8 : 0 });   // frame 1 = room entry; then RIGHT
  const a = await portTrace(rom, { sync: 'auto' });
  check('auto-sync picks the room entry (frame 1)', a.syncFrame === 1, 'sync=' + a.syncFrame);
  check('the port trace has one sample per emulator frame from the sync on',
    a.trace.length === frames && a.trace[0].f === 1, 'n=' + a.trace.length);
  const x0 = a.trace[0].PlayerX, xN = a.trace[a.trace.length - 1].PlayerX;
  check('holding RIGHT (ControlsHold bit 3) moves Snake right in the replay', xN > x0, `x ${x0} -> ${xN}`);
  check('...and faces him right (PlayerDirection 4)', a.trace[a.trace.length - 1].PlayerDirection === 4);
  const b = await portTrace(rom, { sync: 'auto' });
  check('the replay is deterministic (two runs identical)',
    JSON.stringify(a.trace) === JSON.stringify(b.trace));

  // ---- 3. diff: port vs itself agrees; an injected change is found at its exact frame ---------
  const asRom = a.trace.map((p) => ({ ...p, ControlsHold: 0 }));
  check('a trace diffed against itself reports no divergence', diffTraces(asRom, a.trace).first === null);
  // A lasting shift from frame 30 on (a one-frame spike falls inside the diff's +-1 frame phase window).
  const bent = asRom.map((r) => (r.f >= 30 ? { ...r, PlayerX: r.PlayerX + 5 } : r));
  const d = diffTraces(bent, a.trace);
  check('an injected PlayerX change is reported at frame 30 (+1 for the phase window)',
    d.first && d.first.f >= 30 && d.first.f <= 31 && d.first.vars.some((v) => v.name === 'PlayerX'), JSON.stringify(d.first));
  const within = asRom.map((r) => (r.f >= 30 ? { ...r, PlayerX: r.PlayerX + 2 } : r));
  check('a 2px PlayerX difference is within tolerance (2px-per-iteration walk vs 1px-per-tick)', diffTraces(within, a.trace).first === null);
  // ---- 4. per-room mode: re-sync at every room entry, skipping the ROM's entry freeze ---------
  const two = [{ ...base, f: 0 }];
  for (let i = 1; i <= 40; i++) two.push({ ...base, f: i, Room: 0, ControlsHold: 0 });   // freeze, no move
  for (let i = 41; i <= 80; i++) two.push({ ...base, f: i, Room: i < 61 ? 0 : 121 });
  for (const r of two) if (r.f >= 21 && r.f <= 40 && r.Room === 0) r.ControlsHold = 8;
  for (let i = 0; i < two.length; i++) if (two[i].f >= 22 && two[i].f <= 60) two[i].PlayerX = base.PlayerX + (two[i].f - 21);
  check('roomEntryFrames finds both room entries', JSON.stringify(roomEntryFrames(two)) === '[1,61]',
    JSON.stringify(roomEntryFrames(two)));
  const segs = await portTraceRooms(two);
  check('per-room mode syncs room 0 on the frame before Snake first moves (freeze 20)',
    segs.segments[0].from === 21 && segs.segments[0].freeze === 20, JSON.stringify(segs.segments[0]));
  check('per-room mode yields one segment per room entry, tagged with the room',
    segs.segments.length === 2 && segs.segments[1].room === 121);
  check('diffSegments reports one row per segment', diffSegments(two, segs.trace).length === 2);
  check('ControlsHold is an input, never diffed', !TRACE_VARS.find((t) => t.name === 'ControlsHold').port);
} catch (e) {
  console.log('HARNESS ERROR: ' + (e && e.stack || e));
  process.exit(2);
}

let pass = 0;
for (const r of results) {
  console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  [' + r.extra + ']' : ''));
  if (r.ok) pass++;
}
console.log(`\ntrace.headless: ${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
