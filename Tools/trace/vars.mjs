// Differential-trace variable table: which ROM RAM bytes are traced, their addresses (resolved
// from the disassembly's Variables.asm, never hand-typed), and how to read the SAME quantity out
// of the port's state. Used by make-openmsx-script.mjs (emulator side), port-trace.mjs (port side)
// and trace-diff.mjs (the comparison). See docs/tools/differential-trace.md.
import { readRom } from '../rom-source.mjs';

// Parse Variables.asm: `map #c000` then `Label: # size` lines (size decimal or NNh). Returns
// { label: address }. Fails loudly on anything it cannot size, so an address is never guessed.
export function resolveVariables(src = readRom('Variables.asm')) {
  const out = {};
  let pos = null;
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, '');
    const m = line.match(/^\s*map\s+#([0-9a-f]+)/i);
    if (m) { pos = parseInt(m[1], 16); continue; }
    const v = line.match(/^([A-Za-z_][A-Za-z0-9_]*):?\s+#\s*([0-9A-Fa-f]+h?)\s*$/);
    if (!v) continue;
    if (pos === null) throw new Error('Variables.asm: a "#" entry appears before "map"');
    const size = /h$/i.test(v[2]) ? parseInt(v[2].slice(0, -1), 16) : parseInt(v[2], 10);
    if (!Number.isFinite(size)) throw new Error(`Variables.asm: cannot size ${v[1]} (${v[2]})`);
    out[v[1]] = pos;
    pos += size;
  }
  return out;
}

// ROM direction byte (1=Up, 2=Down, 3=Left, 4=Right; Variables.asm PlayerDirection) <-> port.
export const DIR_NUM = { up: 1, down: 2, left: 3, right: 4 };
export const NUM_DIR = { 1: 'up', 2: 'down', 3: 'left', 4: 'right' };

// GameMode (Variables.asm: 0=Playing, 1=NextRoom, 2=Weapons, 3=Equipment, 4=Radio, 5=Lorry,
// 6=Moving elevator, 7=OpenDoor, 8=Binoculars, 9=Dead, A=Text window, B=Captured) from the port.
export function portGameMode(g) {
  switch (g.gameState) {
    case 'play': return 0;
    case 'menu': return g.menuMode === 'weapon' ? 2 : 3;
    case 'radio': return 4;
    case 'lorry': return 5;
    case 'elevator': return 6;
    case 'opendoor': return 7;
    case 'binoculars': return 8;
    case 'dead': case 'gameover': return 9;
    case 'text': return 0x0A;
    case 'capture': return 0x0B;
    case 'madnarlate': return 0x0C;
    default: return -1;           // a port state with no GameMode equivalent (title, ending...)
  }
}

// The traced quantities. `rom` = Variables.asm label (one byte read at its address); `port(g)`
// reads the same value from the port (g = the sandbox, so game.js `let`s are visible through the
// __G accessor); `tol` = allowed absolute difference before it counts as a divergence.
// ControlsHold is the INPUT: recorded from the emulator, replayed into the port, never diffed.
// PlayerX/Y tol 2: the ROM moves 2px once per actor iteration (every other frame, PlayerMovSpeed
// 200h), the port 1px every frame, so mid-step they can be 2px apart while covering the same ground.
export const TRACE_VARS = [
  { name: 'ControlsHold',     rom: 'ControlsHold',     input: true },
  // GameStatus has no single port equivalent (the port's state machine is shaped differently): it is
  // RECORDED so a divergence can be read against the ROM's top-level phase, but never diffed.
  { name: 'GameStatus',       rom: 'GameStatus',       info: true },
  { name: 'Room',             rom: 'Room',             port: (g) => g.currentRoom,            tol: 0 },
  { name: 'GameMode',         rom: 'GameMode',         port: (g) => portGameMode(g),          tol: 0 },
  { name: 'PlayerControlMod', rom: 'PlayerControlMod', port: (g) => g.snake.controlMod,       tol: 0 },
  { name: 'PlayerX',          rom: 'PlayerX',          port: (g) => Math.floor(g.snake.x) & 0xFF, tol: 2 },
  { name: 'PlayerY',          rom: 'PlayerY',          port: (g) => Math.floor(g.snake.y) & 0xFF, tol: 2 },
  { name: 'PlayerDirection',  rom: 'PlayerDirection',  port: (g) => DIR_NUM[g.snake.dir] || 0, tol: 0 },
  { name: 'Life',             rom: 'Life',             port: (g) => g.snake.life,             tol: 0 },
  { name: 'DamageDelayTimer', rom: 'DamageDelayTimer', port: (g) => g.snake.invulnTimer,      tol: 1 },
  { name: 'AlertMode',        rom: 'AlertMode',        port: (g) => (g.alertMode ? 1 : 0),    tol: 0 },
  { name: 'SelectedWeapon',   rom: 'SelectedWeapon',   port: (g) => g.selectedWeapon,         tol: 0 },
  { name: 'SelectedItem',     rom: 'SelectedItem',     port: (g) => g.selectedItem,           tol: 0 },
  { name: 'Class',            rom: 'Class',            port: (g) => g.snake.class,            tol: 0 },
];

// Resolve every traced label to an address; throws if Variables.asm lacks one.
export function traceAddresses(vars = resolveVariables()) {
  return TRACE_VARS.map((t) => {
    const addr = vars[t.rom];
    if (addr == null) throw new Error(`Variables.asm has no label ${t.rom}`);
    return { ...t, addr };
  });
}
