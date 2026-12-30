// The MSX2 around the Z80, as far as this game uses it: RAM, the cartridge's four 8 KB windows, the V9938 with its
// commands (so there is a picture), keyboard, and the few BIOS routines that are called. No clock: every frame starts
// one interrupt, and one interrupt runs to its end, so an iteration is never skipped for lack of time.
import { Z80 } from './z80.mjs';
import { buildRom, ROM_CRC } from './build-rom.mjs';
import { resolveVariables } from '../trace/vars.mjs';

const RET = 0x3FFF;                              // returning here means the called routine has ended

export class Vdp {
  constructor() {
    this.vram = new Uint8Array(0x20000); this.reg = new Uint8Array(64); this.pal = new Uint8Array(32);
    this.latch = -1; this.addr = 0; this.palAt = 0; this.palLatch = -1; this.cmd = null; this.ahead = 0;
  }
  out(port, v) {
    if (port === 0x98) { this.vram[this.addr] = v; this.addr = (this.addr & 0x1C000) | ((this.addr + 1) & 0x3FFF); if (!(this.addr & 0x3FFF)) this.next(); return; }
    if (port === 0x99) {
      if (this.latch < 0) { this.latch = v; return; }
      const lo = this.latch; this.latch = -1;
      if (v & 0x80) this.write(v & 0x3F, lo); else this.addr = ((this.reg[14] & 7) << 14) | ((v & 0x3F) << 8) | lo;
      return;
    }
    if (port === 0x9A) {
      if (this.palLatch < 0) { this.palLatch = v; return; }
      this.pal[this.palAt * 2] = this.palLatch; this.pal[this.palAt * 2 + 1] = v; this.palLatch = -1; this.palAt = (this.palAt + 1) & 15; return;
    }
    const r = this.reg[17] & 0x3F; if (!(this.reg[17] & 0x80)) this.reg[17] = (this.reg[17] & 0x80) | ((r + 1) & 0x3F);
    if (r !== 17) this.write(r, v);
  }
  next() { this.reg[14] = (this.reg[14] + 1) & 7; this.addr = this.reg[14] << 14; }
  in(port) {
    if (port === 0x98) { const v = this.vram[this.addr]; this.addr = (this.addr & 0x1C000) | ((this.addr + 1) & 0x3FFF); if (!(this.addr & 0x3FFF)) this.next(); return v; }
    this.latch = -1; return this.status(this.reg[15] & 15);
  }
  status(n) { return n === 0 ? 0x80 : n === 2 ? 0x8C | (this.cmd ? 0x81 : 0) : n === 7 ? this.reg[44] : 0; }     // ready, no command running
  write(r, v) {
    this.reg[r] = v;
    if (r === 16) { this.palAt = v & 15; this.palLatch = -1; }
    else if (r === 44 && this.cmd) this.feed(v);
    else if (r === 46) this.run(v);
  }
  w(i) { return this.reg[i] | (this.reg[i + 1] << 8); }
  get(x, y) { const b = this.vram[((y & 1023) << 7) | ((x & 255) >> 1)]; return (x & 1) ? b & 15 : b >> 4; }
  put(x, y, c, op) {
    if ((op & 8) && !c) return;                  // the T operations leave out colour 0
    const a = ((y & 1023) << 7) | ((x & 255) >> 1), old = this.vram[a], o = (x & 1) ? old & 15 : old >> 4;
    const v = [c, c & o, c | o, c ^ o, ~c & 15][op & 7];
    this.vram[a] = (x & 1) ? (old & 0xF0) | v : (old & 15) | (v << 4);
  }
  run(v) {
    const cmd = v >> 4, op = v & 15, sx = this.w(32) & 511, sy = this.w(34) & 1023, dx = this.w(36) & 511, dy = this.w(38) & 1023;
    const arg = this.reg[45], ix = (arg & 4) ? -1 : 1, iy = (arg & 8) ? -1 : 1, clr = this.reg[44];
    let nx = (this.w(40) & 511) || 512; const ny = (this.w(42) & 1023) || 1024;
    this.cmd = null;
    const bytes = cmd >= 12;                     // the H commands work on whole bytes (2 pixels)
    const room = ix > 0 ? 256 - dx : dx + 1; let n = Math.min(nx, cmd === 14 ? room : room);
    if (cmd === 9 || cmd === 13) n = Math.min(n, ix > 0 ? 256 - sx : sx + 1);
    if (bytes) n = Math.max(1, n >> 1); if (cmd === 14) n = (ix > 0 ? 256 - (dx & ~1) : (dx & ~1) + 2) >> 1;
    const at = (x, y) => ((y & 1023) << 7) | ((x & 255) >> 1);
    switch (cmd) {
      case 15: case 11: this.cmd = { cmd, op, dx, dy, n, ny, ix, iy, i: 0, j: 0 }; this.feed(clr); return;
      case 14: for (let j = 0; j < ny; j++) for (let i = 0; i < n; i++) this.vram[at(dx + ix * i * 2, dy + iy * j)] = this.vram[at(dx + ix * i * 2, sy + iy * j)]; return;
      case 13: for (let j = 0; j < ny; j++) for (let i = 0; i < n; i++) this.vram[at(dx + ix * i * 2, dy + iy * j)] = this.vram[at(sx + ix * i * 2, sy + iy * j)]; return;
      case 12: for (let j = 0; j < ny; j++) for (let i = 0; i < n; i++) this.vram[at(dx + ix * i * 2, dy + iy * j)] = clr; return;
      case 9: for (let j = 0; j < ny; j++) for (let i = 0; i < n; i++) this.put(dx + ix * i, dy + iy * j, this.get(sx + ix * i, sy + iy * j), op); return;
      case 8: for (let j = 0; j < ny; j++) for (let i = 0; i < n; i++) this.put(dx + ix * i, dy + iy * j, clr & 15, op); return;
      case 7: { const maj = this.w(40) & 1023, min = this.w(42) & 1023; let x = dx, y = dy, e = maj >> 1;
        for (let i = 0; i <= maj; i++) { this.put(x, y, clr & 15, op); if (arg & 1) y += iy; else x += ix; e -= min; if (e < 0) { e += maj; if (arg & 1) x += ix; else y += iy; } if (x < 0 || x > 255) break; } return; }
      case 5: this.put(dx, dy, clr & 15, op); return;
      case 4: this.reg[44] = this.get(sx, sy); return;
      case 0: return;
      default: throw new Error('VDP command not built: ' + v.toString(16));
    }
  }
  feed(v) {                                      // HMMC/LMMC: the CPU sends the pixels
    const c = this.cmd, x = c.dx + c.ix * c.i * (c.cmd === 15 ? 2 : 1), y = c.dy + c.iy * c.j;
    if (c.cmd === 15) this.vram[((y & 1023) << 7) | ((x & 255) >> 1)] = v; else this.put(x, y, v & 15, c.op);
    if (++c.i === c.n) { c.i = 0; if (++c.j === c.ny) this.cmd = null; }
  }
}

export class Msx {
  constructor({ verify = true } = {}) {
    const { rom, labels, crc } = buildRom();
    if (verify && crc !== ROM_CRC) throw new Error(`the rebuilt game has checksum ${crc.toString(16)}, expected ${ROM_CRC.toString(16)}`);
    this.rom = rom; this.labels = labels; this.vars = resolveVariables();
    this.ram = new Uint8Array(0x4000); this.bank = [0, 1, 2, 3]; this.vdp = new Vdp(); this.keys = new Uint8Array(11).fill(255);
    this.random = 0; this.cpu = new Z80(this); this.seen = null; this.sounds = []; this.entry = labels.SetSoundEntry.addr;
    this.boot();
  }
  read(a) {
    if (a >= 0xC000) return this.ram[a - 0xC000];
    if (a >= 0x4000) return this.rom[(this.bank[(a - 0x4000) >> 13] << 13) | (a & 0x1FFF)];
    return a === 6 || a === 7 ? 0x98 : a === 0x2D ? 1 : 0;                                  // VDP port, MSX2
  }
  write(a, v) {
    if (a >= 0xC000) {
      this.ram[a - 0xC000] = v;
      if (v && (a === 0xC0F4 || a === 0xC0F1)) this.sounds.push(a === 0xC0F1 ? 'r' : 'f' + v.toString(16));                   // MusicToSet, RestoreSoundData
    } else if (a >= 0x6000) {
      this.bank[(a - 0x4000) >> 13] = v & 15;
      if (a === 0x6000 && v === 4 && this.cpu.pc - this.entry < 32 && this.cpu.pc > this.entry) this.sounds.push('s' + this.read(this.cpu.sp + 1).toString(16));      // SetSoundEntry, with the number still on the stack
    }
  }
  out(p, v) { if (p >= 0x98 && p <= 0x9B) this.vdp.out(p, v); }
  in(p) { return p >= 0x98 && p <= 0x9B ? this.vdp.in(p) : 255; }
  r() { return typeof this.random === 'function' ? this.random() : this.random; }
  halt() {}
  bios(a) {
    const c = this.cpu;
    switch (a) {
      case 0x13E: c.a = this.vdp.in(0x99) | 0x80; break;                                    // RDVDP
      case 0x47: this.vdp.write(c.c, c.b); break;                                           // WRTVDP
      case 0x141: c.a = this.keys[c.a & 15] ?? 255; break;                                  // SNSMAT
      case 0x93: break;                                                                     // WRTPSG
      case 0x96: c.a = 255; break;                                                          // RDPSG: joystick at rest
      case 0x5F: this.ram[0xF3E0 - 0xC000] = 0x62; break;                                  // CHGMOD: RG1SAV, 16x16 sprites
      case 0x24: break;                                                                     // ENASLT
      case 0x138: c.a = 0; break;                                                           // RSLREG
      default: c.f |= 1; this.unknown = (this.unknown || new Set()).add(a);                 // cassette: "failed"
    }
  }
  run(limit = 30e6) {                            // until the routine returns to RET
    const c = this.cpu;
    for (let n = 0; n < limit; n++) {
      if (c.pc < 0x4000) { if (c.pc === RET) return n; this.bios(c.pc); c.pc = c.pop(); continue; }
      if (this.seen && c.pc < 0xC000) this.seen[(this.bank[(c.pc - 0x4000) >> 13] << 13) | (c.pc & 0x1FFF)] = 1;
      c.step();
    }
    throw new Error('did not end; pc=' + c.pc.toString(16));
  }
  boot() {
    const c = this.cpu; c.pc = this.labels.Start.addr;
    for (let n = 0; c.pc !== this.labels.DummyLoop.addr; n++) {
      if (n > 5e6) throw new Error('boot hangs at ' + c.pc.toString(16));
      if (c.pc < 0x4000) { this.bios(c.pc); c.pc = c.pop(); } else c.step();
    }
  }
  frame() { this.cpu.push(RET); this.cpu.pc = this.labels.InterruptTick.addr; const n = this.run(); this.cpu.pc = this.labels.DummyLoop.addr; return n; }
  // Call a routine by its label, with registers. Sets the bank it lives in, as its callers do.
  call(label, regs = {}) {
    const l = this.labels[label]; if (!l) throw new Error('no label ' + label);
    const w = (l.addr - 0x4000) >> 13; if (w) this.bank[w] = l.bank;
    Object.assign(this.cpu, regs); this.cpu.push(RET); this.cpu.pc = l.addr; this.run(); return this.cpu;
  }
  addr(v) { const a = typeof v === 'number' ? v : this.vars[v]; if (a == null) throw new Error('no variable ' + v); return a; }
  get(v, o = 0) { return this.ram[this.addr(v) + o - 0xC000]; }
  set(v, x, o = 0) { this.ram[this.addr(v) + o - 0xC000] = x; }
  // Keys as the game sees them: up down left right fire punch f1-f5.
  press(keys = []) {
    this.keys.fill(255);
    const at = { up: [8, 5], down: [8, 6], left: [8, 4], right: [8, 7], fire: [8, 0], punch: [4, 2], f1: [6, 5], f2: [6, 6], f3: [6, 7], f4: [7, 0], f5: [7, 1], ret: [7, 7] };
    for (const k of keys) this.keys[at[k][0]] &= ~(1 << at[k][1]);
  }
  save() { const c = this.cpu; return { ram: this.ram.slice(), bank: [...this.bank], vram: this.vdp.vram.slice(), reg: this.vdp.reg.slice(), pal: this.vdp.pal.slice(), sp: c.sp, alt: [...c.alt] }; }
  load(s) { this.ram.set(s.ram); this.bank = [...s.bank]; this.vdp.vram.set(s.vram); this.vdp.reg.set(s.reg); this.vdp.pal.set(s.pal); this.cpu.sp = s.sp; this.cpu.alt = [...s.alt]; }
  // The visible picture: 256x212 colours of three times 3 bits (r << 6 | g << 3 | b). sprites: true draws them on top, without
  // the limit of eight on a line (the game shuffles them, so they flicker instead of missing); 'only' gives a picture of -1 and them.
  picture(sprites = true) {
    const v = this.vdp, out = new Int16Array(256 * 212), page = (v.reg[2] >> 5) & 3, sc = v.reg[23], pal = [];
    for (let c = 0; c < 16; c++) pal.push(((v.pal[c * 2] >> 4) & 7) << 6 | (v.pal[c * 2 + 1] & 7) << 3 | (v.pal[c * 2] & 7));
    if (!(v.reg[8] & 32)) pal[0] = pal[v.reg[7] & 15];                                      // colour 0 is transparent: the backdrop
    if (sprites !== 'only' && !(v.reg[1] & 0x40)) return out;                                // screen off
    for (let y = 0; y < 212; y++) for (let x = 0; x < 256; x++) out[y * 256 + x] = sprites === 'only' ? -1 : pal[v.get(x, (page << 8) + ((y + sc) & 255))];
    if (!sprites || (v.reg[8] & 2)) return out;
    const att = ((v.reg[11] & 3) << 15 | (v.reg[5] & 0xFC) << 7), gen = (v.reg[6] & 63) << 11, size = v.reg[1] & 2 ? 16 : 8;
    for (let y = 0; y < 212; y++) {
      const row = [];
      for (let n = 0; n < 32; n++) {
        const at = att + n * 4, sy = v.vram[at]; if (sy === 216) break;
        const l = (y + sc - sy - 1) & 255; if (l >= size) continue;
        const col = v.vram[att - 512 + n * 16 + l], pat = gen + (size === 16 ? v.vram[at + 2] & 0xFC : v.vram[at + 2]) * 8 + l;
        row.push({ x: v.vram[at + 1] - (col & 0x80 ? 32 : 0), col, bits: size === 16 ? v.vram[pat] << 8 | v.vram[pat + 16] : v.vram[pat] << 8 });
      }
      for (let x = 0; x < 256; x++) {
        const on = (q) => x >= q.x && x < q.x + 16 && (q.bits >> (15 - (x - q.x))) & 1;
        for (let i = 0; i < row.length; i++) {
          if (!on(row[i])) continue; let c = row[i].col & 15; if (!c && !(v.reg[8] & 32)) continue;
          for (let j = i + 1; j < row.length && row[j].col & 0x40; j++) if (on(row[j])) c |= row[j].col & 15;      // CC: the colours of the pair are combined
          out[y * 256 + x] = pal[c]; break;
        }
      }
    }
    return out;
  }
}
