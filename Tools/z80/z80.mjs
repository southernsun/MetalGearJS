// A Z80 without timing: registers, flags and every documented instruction (plus SLL, IXH/IXL). It only has to give the
// same results as the real processor. `ld a, r` asks `bus.r()`, the original's only source of random numbers.
const S = 0x80, Z = 0x40, H = 0x10, P = 4, N = 2, C = 1, XY = 0x28;
const SZ = new Uint8Array(256), SZP = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let p = i; p ^= p >> 4; p ^= p >> 2; p ^= p >> 1;
  SZ[i] = (i & (S | XY)) | (i ? 0 : Z); SZP[i] = SZ[i] | ((p & 1) ? 0 : P);
}

export class Z80 {
  constructor(bus) {
    this.bus = bus;
    this.b = this.c = this.d = this.e = this.h = this.l = this.a = this.f = 0;
    this.ix = this.iy = this.pc = 0; this.sp = 0xF000;
    this.alt = [0, 0, 0, 0, 0, 0, 0, 0]; this.i = 0; this.iff = 0;
  }
  get bc() { return (this.b << 8) | this.c; } set bc(v) { this.b = (v >> 8) & 255; this.c = v & 255; }
  get de() { return (this.d << 8) | this.e; } set de(v) { this.d = (v >> 8) & 255; this.e = v & 255; }
  get hl() { return (this.h << 8) | this.l; } set hl(v) { this.h = (v >> 8) & 255; this.l = v & 255; }
  get af() { return (this.a << 8) | this.f; } set af(v) { this.a = (v >> 8) & 255; this.f = v & 255; }
  rd(a) { return this.bus.read(a & 0xFFFF); }
  wr(a, v) { this.bus.write(a & 0xFFFF, v & 255); }
  rd16(a) { return this.rd(a) | (this.rd(a + 1) << 8); }
  wr16(a, v) { this.wr(a, v); this.wr(a + 1, v >> 8); }
  n() { const v = this.rd(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; }
  nn() { const v = this.n(); return v | (this.n() << 8); }
  push(v) { this.sp = (this.sp - 2) & 0xFFFF; this.wr16(this.sp, v); }
  pop() { const v = this.rd16(this.sp); this.sp = (this.sp + 2) & 0xFFFF; return v; }

  // 8-bit register operand r: b c d e h l (hl) a. `x` = 0 or 'ix'/'iy' (then h/l are its halves).
  g(r, x) {
    switch (r) {
      case 0: return this.b; case 1: return this.c; case 2: return this.d; case 3: return this.e;
      case 4: return x ? this[x] >> 8 : this.h; case 5: return x ? this[x] & 255 : this.l; case 7: return this.a;
      default: return this.rd(this.hl);
    }
  }
  s(r, v, x) {
    v &= 255;
    switch (r) {
      case 0: this.b = v; break; case 1: this.c = v; break; case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: if (x) this[x] = (v << 8) | (this[x] & 255); else this.h = v; break;
      case 5: if (x) this[x] = (this[x] & 0xFF00) | v; else this.l = v; break;
      case 7: this.a = v; break; default: this.wr(this.hl, v);
    }
  }
  alu(op, v) {
    const a = this.a; let r;
    switch (op) {
      case 0: case 1: { const c = op === 1 ? this.f & C : 0; r = a + v + c;
        this.f = SZ[r & 255] | ((a ^ v ^ r) & H) | (((a ^ ~v) & (a ^ r) & 0x80) >> 5) | (r > 255 ? C : 0); this.a = r & 255; return; }
      case 2: case 3: case 7: { const c = op === 3 ? this.f & C : 0; r = a - v - c;
        const f = ((a ^ v ^ r) & H) | (((a ^ v) & (a ^ r) & 0x80) >> 5) | N | (r < 0 ? C : 0);
        if (op === 7) this.f = (SZ[r & 255] & ~XY) | (v & XY) | f; else { this.f = SZ[r & 255] | f; this.a = r & 255; } return; }
      case 4: this.a = a & v; this.f = SZP[this.a] | H; return;
      case 5: this.a = a ^ v; this.f = SZP[this.a]; return;
      case 6: this.a = a | v; this.f = SZP[this.a]; return;
    }
  }
  inc8(v) { const r = (v + 1) & 255; this.f = (this.f & C) | SZ[r] | ((r & 15) ? 0 : H) | (r === 0x80 ? P : 0); return r; }
  dec8(v) { const r = (v - 1) & 255; this.f = (this.f & C) | SZ[r] | N | ((r & 15) === 15 ? H : 0) | (r === 0x7F ? P : 0); return r; }
  add16(a, v) { const r = a + v; this.f = (this.f & (S | Z | P)) | (((a ^ v ^ r) >> 8) & H) | ((r >> 8) & XY) | (r > 0xFFFF ? C : 0); return r & 0xFFFF; }
  rot(op, v) {
    let r, c;
    switch (op) {
      case 0: c = v >> 7; r = (v << 1) | c; break;                 // rlc
      case 1: c = v & 1; r = (v >> 1) | (c << 7); break;           // rrc
      case 2: c = v >> 7; r = (v << 1) | (this.f & C); break;      // rl
      case 3: c = v & 1; r = (v >> 1) | ((this.f & C) << 7); break;// rr
      case 4: c = v >> 7; r = v << 1; break;                       // sla
      case 5: c = v & 1; r = (v >> 1) | (v & 0x80); break;         // sra
      case 6: c = v >> 7; r = (v << 1) | 1; break;                 // sll
      default: c = v & 1; r = v >> 1;                              // srl
    }
    r &= 255; this.f = SZP[r] | c; return r;
  }
  cc(y) { const f = this.f; const t = [Z, C, P, S][y >> 1]; return (y & 1) ? !!(f & t) : !(f & t); }
  rp(p, x) { return p === 0 ? this.bc : p === 1 ? this.de : p === 2 ? (x ? this[x] : this.hl) : this.sp; }
  srp(p, v, x) { v &= 0xFFFF; if (p === 0) this.bc = v; else if (p === 1) this.de = v; else if (p === 2) { if (x) this[x] = v; else this.hl = v; } else this.sp = v; }

  step() {
    let op = this.n(), x = 0;
    while (op === 0xDD || op === 0xFD) { x = op === 0xDD ? 'ix' : 'iy'; op = this.n(); }
    if (op === 0xCB) return this.cb(x);
    if (op === 0xED) return this.ed();
    const X = op >> 6, y = (op >> 3) & 7, z = op & 7;
    if (X === 1) {
      if (op === 0x76) return this.bus.halt();
      if (x && (y === 6 || z === 6)) {                             // (ix+d): the other operand is a plain register
        const d = (this.n() << 24) >> 24, a = this[x] + d;
        if (y === 6) this.wr(a, this.g(z)); else this.s(y, this.rd(a));
      } else this.s(y, this.g(z, x), x);
      return;
    }
    if (X === 2) { this.alu(y, x && z === 6 ? this.rd(this[x] + ((this.n() << 24) >> 24)) : this.g(z, x)); return; }
    if (X === 0) return this.x0(op, y, z, x);
    return this.x3(op, y, z, x);
  }
  x0(op, y, z, x) {
    const p = y >> 1, q = y & 1;
    switch (z) {
      case 0:
        if (y === 0) return;
        if (y === 1) { const t = this.af; this.af = (this.alt[6] << 8) | this.alt[7]; this.alt[6] = t >> 8; this.alt[7] = t & 255; return; }
        { const d = (this.n() << 24) >> 24;
          const go = y === 2 ? (this.b = (this.b - 1) & 255) !== 0 : y === 3 ? true : this.cc(y - 4);
          if (go) this.pc = (this.pc + d) & 0xFFFF; }
        return;
      case 1: if (q) this.srp(2, this.add16(this.rp(2, x), this.rp(p, x)), x); else this.srp(p, this.nn(), x); return;
      case 2:
        switch (y) {
          case 0: this.wr(this.bc, this.a); return; case 1: this.a = this.rd(this.bc); return;
          case 2: this.wr(this.de, this.a); return; case 3: this.a = this.rd(this.de); return;
          case 4: this.wr16(this.nn(), this.rp(2, x)); return; case 5: this.srp(2, this.rd16(this.nn()), x); return;
          case 6: this.wr(this.nn(), this.a); return; default: this.a = this.rd(this.nn()); return;
        }
      case 3: this.srp(p, this.rp(p, x) + (q ? -1 : 1), x); return;
      case 4: case 5: {
        const f = z === 4 ? 'inc8' : 'dec8';
        if (x && y === 6) { const a = this[x] + ((this.n() << 24) >> 24); this.wr(a, this[f](this.rd(a))); } else this.s(y, this[f](this.g(y, x)), x);
        return; }
      case 6: if (x && y === 6) { const a = this[x] + ((this.n() << 24) >> 24); this.wr(a, this.n()); } else this.s(y, this.n(), x); return;
      default: {
        const a = this.a, keep = this.f & (S | Z | P);
        switch (y) {
          case 0: { const c = a >> 7; this.a = ((a << 1) | c) & 255; this.f = keep | (this.a & XY) | c; return; }
          case 1: { const c = a & 1; this.a = (a >> 1) | (c << 7); this.f = keep | (this.a & XY) | c; return; }
          case 2: { const c = a >> 7; this.a = ((a << 1) | (this.f & C)) & 255; this.f = keep | (this.a & XY) | c; return; }
          case 3: { const c = a & 1; this.a = (a >> 1) | ((this.f & C) << 7); this.f = keep | (this.a & XY) | c; return; }
          case 4: { const f = this.f; let k = 0, c = f & C;
            if ((f & H) || (a & 15) > 9) k = 6; if (c || a > 0x99) { k |= 0x60; c = 1; }
            const r = ((f & N) ? a - k : a + k) & 255; this.f = SZP[r] | (f & N) | c | ((a ^ r) & H); this.a = r; return; }
          case 5: this.a = a ^ 255; this.f = (this.f & (S | Z | P | C)) | H | N | (this.a & XY); return;
          case 6: this.f = keep | (a & XY) | C; return;
          default: this.f = keep | (a & XY) | ((this.f & C) ? H : C); return;
        } }
    }
  }
  x3(op, y, z, x) {
    const p = y >> 1;
    switch (z) {
      case 0: if (this.cc(y)) this.pc = this.pop(); return;
      case 1:
        if (!(y & 1)) { const v = this.pop(); if (p === 3) this.af = v; else this.srp(p, v, x); return; }
        if (p === 0) { this.pc = this.pop(); return; }
        if (p === 1) { const t = [this.b, this.c, this.d, this.e, this.h, this.l]; [this.b, this.c, this.d, this.e, this.h, this.l] = this.alt; for (let i = 0; i < 6; i++) this.alt[i] = t[i]; return; }
        if (p === 2) { this.pc = this.rp(2, x); return; }
        this.sp = this.rp(2, x); return;
      case 2: { const a = this.nn(); if (this.cc(y)) this.pc = a; return; }
      case 3:
        switch (y) {
          case 0: this.pc = this.nn(); return;
          case 2: this.bus.out(this.n(), this.a); return; case 3: this.a = this.bus.in(this.n()); return;
          case 4: { const t = this.rd16(this.sp); this.wr16(this.sp, this.rp(2, x)); this.srp(2, t, x); return; }
          case 5: { const t = this.de; this.de = this.hl; this.hl = t; return; }
          case 6: this.iff = 0; return; case 7: this.iff = 1; return;
        } return;
      case 4: { const a = this.nn(); if (this.cc(y)) { this.push(this.pc); this.pc = a; } return; }
      case 5: if (y & 1) { const a = this.nn(); this.push(this.pc); this.pc = a; } else this.push(p === 3 ? this.af : this.rp(p, x)); return;
      case 6: this.alu(y, this.n()); return;
      default: this.push(this.pc); this.pc = y * 8;
    }
  }
  cb(x) {
    const a = x ? (this[x] + ((this.n() << 24) >> 24)) & 0xFFFF : 0, op = this.n();
    const X = op >> 6, y = (op >> 3) & 7, z = op & 7, v = x ? this.rd(a) : this.g(z);
    if (X === 1) { const t = v & (1 << y); this.f = (this.f & C) | H | (t ? 0 : Z | P) | (t & S) | (v & XY); return; }
    const r = X === 0 ? this.rot(y, v) : X === 2 ? v & ~(1 << y) : v | (1 << y);
    if (x) { this.wr(a, r); if (z !== 6) this.s(z, r); } else this.s(z, r);
  }
  ed() {
    const op = this.n(), y = (op >> 3) & 7, z = op & 7, p = y >> 1;
    if (op >> 6 === 1) switch (z) {
      case 0: { const v = this.bus.in(this.c); if (y !== 6) this.s(y, v); this.f = (this.f & C) | SZP[v]; return; }
      case 1: this.bus.out(this.c, y === 6 ? 0 : this.g(y)); return;
      case 2: { const a = this.hl, v = this.rp(p), c = this.f & C;
        if (y & 1) { const r = a + v + c, w = r & 0xFFFF; this.f = ((w >> 8) & (S | XY)) | (w ? 0 : Z) | (((a ^ v ^ r) >> 8) & H) | (((a ^ ~v) & (a ^ r) & 0x8000) >> 13) | (r > 0xFFFF ? C : 0); this.hl = w; }
        else { const r = a - v - c, w = r & 0xFFFF; this.f = ((w >> 8) & (S | XY)) | (w ? 0 : Z) | (((a ^ v ^ r) >> 8) & H) | (((a ^ v) & (a ^ r) & 0x8000) >> 13) | N | (r < 0 ? C : 0); this.hl = w; }
        return; }
      case 3: if (y & 1) this.srp(p, this.rd16(this.nn())); else this.wr16(this.nn(), this.rp(p)); return;
      case 4: { const v = this.a; this.a = 0; this.alu(2, v); return; }
      case 5: this.pc = this.pop(); return;
      case 6: return;
      default:
        if (y === 0) { this.i = this.a; return; }
        if (y === 1) return;
        if (y === 2) this.a = this.i; else if (y === 3) this.a = this.bus.r() & 255;
        else { const m = this.rd(this.hl), a = this.a;
          if (y === 4) { this.wr(this.hl, (a << 4) | (m >> 4)); this.a = (a & 0xF0) | (m & 15); }
          else if (y === 5) { this.wr(this.hl, (m << 4) | (a & 15)); this.a = (a & 0xF0) | (m >> 4); } else return;
          this.f = (this.f & C) | SZP[this.a]; return; }
        this.f = (this.f & C) | SZ[this.a]; return;
    }
    if (op >> 6 === 2 && z < 4 && y >= 4) {
      const d = (y & 1) ? -1 : 1, rep = y >= 6;
      if (z === 0) { do { this.wr(this.de, this.rd(this.hl)); this.hl += d; this.de += d; this.bc = this.bc - 1; } while (rep && this.bc); this.f = (this.f & (S | Z | C)) | (this.bc ? P : 0); return; }
      if (z === 1) { let v, r; do { v = this.rd(this.hl); r = (this.a - v) & 255; this.hl += d; this.bc = this.bc - 1; } while (rep && this.bc && r);
        this.f = (this.f & C) | (SZ[r] & (S | Z)) | ((this.a ^ v ^ r) & H) | (this.bc ? P : 0) | N; return; }
      if (z === 2) { do { this.wr(this.hl, this.bus.in(this.c)); this.hl += d; this.b = (this.b - 1) & 255; } while (rep && this.b); }
      else { do { const v = this.rd(this.hl); this.b = (this.b - 1) & 255; this.bus.out(this.c, v); this.hl += d; } while (rep && this.b); }
      this.f = (this.f & C) | N | (this.b ? 0 : Z); return;
    }
    throw new Error(`unknown instruction ED ${op.toString(16)} at ${(this.pc - 2).toString(16)}`);
  }
}
