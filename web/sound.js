// The original sound driver (../MetalGear: sound/bgmdriver.asm, sound/setsound.asm) and the sound chip of the MSX.
// The game asks for a sound by its number (web/assets/sound-data.json holds the original's own music and effects), the
// driver runs 60 times a second and writes to the chip's registers, and the chip makes the samples. `node
// Tools/z80/sounds.mjs` compares every register write with the original's.
//
// One file for three places: the page (class MGSound), the audio thread (registerProcessor at the end) and the tests.
(() => {
  // The driver's variables keep their place in page C0 of the original's memory (Variables.asm).
  const CH = [0x10, 0x30, 0x50, 0x70];                     // SoundWorkArea: three music channels, SoundWorkAreaSfx
  const SAVED = 0x90;                                      // SoundWorkArea2: the music while the radio or the pause is on
  const MIXER = 0xF0, RESTORE = 0xF1, SAVED_FLAG = 0xF2, RESTORED = 0xF3, MUSIC_TO_SET = 0xF4, FADE_STEP = 0xF5, FADE = 0xF6, MUTE = 0xF8, RADIO_OFFSET = 0xF9, BIG_BOSS_DEAD = 0xFB;
  // STRUCT SOUND (constants/structures.asm)
  const COUNTER = 0, LENGTH = 1, ID = 2, PTR = 3, CONFIG = 5, TEMPO = 6, ATTACK_VOL = 7, DECAY_VOL = 8, OCTAVE = 9, DECAY_CNT = 10, LOOP = 11, DECAY_STEPS = 12,
    RELEASE = 13, NOTE_MODE = 14, FREQ_MOD = 15, INSTR = 16, INSTR_PTR = 17, INSTR_CNT = 19, INSTR_LEN = 20, FREQ = 21, VOLUME = 23, RET = 24, VIB_WAIT = 26, VIB_CLK = 27, VIB_CFG = 28;

  class Driver {
    // data: { base, bytes, index, instruments, notes }: the bytes from address `base` on, and three addresses in them
    constructor(data, write) {
      this.d = data; this.m = data.bytes; this.v = new Uint8Array(256); this.write = write; this.radioFreq = 0; this.ix = CH[0]; this.c = 1; this.areaMusic = 0;
      this.v[MIXER] = 0xB8;
    }
    byte(a) { return this.m[(a & 0xFFFF) - this.d.base] ?? 0xFF; }
    word(a) { return this.byte(a) | this.byte(a + 1) << 8; }
    get(o) { return this.v[this.ix + o]; }
    set(o, x) { this.v[this.ix + o] = x; }
    get16(o) { return this.v[this.ix + o] | this.v[this.ix + o + 1] << 8; }
    set16(o, x) { this.v[this.ix + o] = x; this.v[this.ix + o + 1] = x >> 8; }

    // ---- setsound.asm
    setSound(id) {
      const v = this.v;
      if (id === 0x53) v[BIG_BOSS_DEAD] = id;
      if (id === 0x4D || id === 0x59) { v.copyWithin(SAVED, CH[0], CH[0] + 0x60); v[RESTORE] = 0; v[SAVED_FLAG] = 1; }        // SaveSoundState
      if (id < 0x29) {                                                    // SetSfx
        if (v[CH[2] + ID] >= 0x59 || id < v[CH[3] + ID]) return;          // the music is stopped, or the effect that plays is more important
        this.start(id, CH[3], 1); return;
      }
      if (!v[SAVED_FLAG]) v[FADE_STEP] = v[FADE] = v[MUSIC_TO_SET] = 0;
      if (id !== 0x59) v[CH[3] + ID] = 0;                                 // stops the effect
      this.start(id, CH[0], id < 0x5C ? 3 : 4);
    }
    start(id, at, channels) {                                             // GetSoundData
      for (let i = 0; i < channels; i++, at += 0x20) {
        const v = this.v, p = this.word(this.d.index - 2 + (id + i) * 2);
        v[at + COUNTER] = 1; v[at + ID] = id; v[at + PTR] = p; v[at + PTR + 1] = p >> 8; v[at + LOOP] = 0; v[at + NOTE_MODE] = 1; v[at + FREQ_MOD] = 0; v[at + INSTR] = 0; v[at + RET + 1] = 0;
      }
    }
    fadeTo(id) { this.v[MUSIC_TO_SET] = id; }                             // MusicToSet: the music fades out, then this one starts
    restore() { this.v[RESTORE] = 1; }                                    // RestoreSoundData: the saved music goes on where it was

    message(m) {                                                          // from the game
      if (m.state) this.v.set(m.state);
      if (m.sound !== undefined) this.setSound(m.sound); if (m.fadeTo !== undefined) this.fadeTo(m.fadeTo); if (m.restore) this.restore(); if (m.radio !== undefined) this.radioFreq = m.radio;
    }
    playing(i) { return i === 4 ? this.v[SAVED_FLAG] : this.v[CH[i] + ID]; }      // the number of the sound in a channel; 4: is music waiting?

    // ---- UpdateSound: once per interrupt
    tick() {
      const v = this.v;
      if (!v[SAVED_FLAG] && v[BIG_BOSS_DEAD] === 0x53 && !v[CH[1] + ID]) { v[BIG_BOSS_DEAD] = 0; this.areaMusic = 0x3B; this.setSound(0x3B); }     // then the music of the escape
      this.write(7, v[MIXER]);
      v[RESTORED] = 0;
      if (v[RESTORE]) { v.copyWithin(CH[0], SAVED, SAVED + 0x60); v[RESTORE] = 0; v[SAVED_FLAG] = 0; v[RESTORED] = 1; }
      if (!v[SAVED_FLAG] && v[MUSIC_TO_SET]) this.fadeOut();
      for (let i = 0; i < 4; i++) {
        this.ix = CH[i]; this.c = i * 2 + 1;
        if (this.get(ID)) this.channel(); else if (this.c !== 7) this.end();
      }
    }
    fadeOut() {                                                           // MusicFadeOut
      const v = this.v; v[FADE_STEP]++;
      if (v[FADE_STEP] < (v[CH[0] + ID] === 0x41 ? 14 : 3)) return;
      v[FADE_STEP] = 0; if (++v[FADE] < 11) return;
      const id = v[MUSIC_TO_SET]; v[MUSIC_TO_SET] = v[FADE_STEP] = v[FADE] = 0; this.setSound(id);
    }
    channel() {                                                           // ProcessChannelData
      if (this.get(ID) === 0x50) this.v[RADIO_OFFSET] = this.radioFreq - 6 * (this.radioFreq >> 4);      // the noise follows the frequency
      if (this.get(NOTE_MODE)) return this.noteTick();
      this.set(INSTR, 0); this.set(COUNTER, this.get(COUNTER) - 1);
      if (this.get(COUNTER)) return this.refresh();
      this.next();
    }
    next() {                                                              // ProcessChannelData3
      const p = this.get16(PTR), a = this.byte(p);
      if (a === 0xFE) return this.loop(p);
      if (a === 0xFF) return this.end();
      this.command(p);
    }
    command(p) { if (this.get(NOTE_MODE)) this.note(p); else this.effect(p); }

    // Effects and drums: raw frequency, noise and volume
    effect(p) {                                                           // ChkCmd_2x
      let b = -1, freq = 0;
      if ((this.byte(p) & 0xF0) === 0x20) {
        const cfg = this.byte(p++), len = this.byte(p); this.set(CONFIG, cfg);
        if (!this.get(INSTR)) this.set(LENGTH, len);
        this.set(INSTR_LEN, len);
        if (cfg === 0x20) b = 0;                                          // silence: only the length
        else { p++; if ((cfg & 8) && !(cfg & 4)) { this.write(12, this.byte(p++)); this.write(11, this.byte(p++)); } }
      }
      if (b < 0) {
        if ((this.byte(p) & 0xF0) === 0x10) { if (this.c !== 5 || !this.v[CH[3] + ID]) this.write(6, (this.byte(p) & 15) * 2); p++; }                // noise
        const a = this.byte(p); b = a >> 4; freq = (a & 15) << 8;
        if ((this.get(CONFIG) & 3) !== 1) freq |= this.byte(++p);
      }
      this.set16(this.get(INSTR) ? INSTR_PTR : PTR, p + 1);
      if (this.v[CH[0] + ID] === 0x50) freq = (freq & 0xFF00) | ((freq - this.v[RADIO_OFFSET]) & 0xFF);
      this.set16(FREQ, freq); this.frequency(); this.set(VOLUME, b);
      if (this.get(INSTR)) this.set(INSTR_CNT, this.get(INSTR_LEN)); else this.set(COUNTER, this.get(LENGTH));
      this.volume();
    }

    // Notes
    noteTick() {                                                          // NoteLogic
      this.set(COUNTER, this.get(COUNTER) - 1);
      if (!this.get(COUNTER)) return this.next();
      if (this.v[MUTE]) return;
      if (this.get(INSTR)) {                                              // InstrumentTick
        this.set(INSTR_CNT, this.get(INSTR_CNT) - 1); if (this.get(INSTR_CNT)) return;
        const p = this.get16(INSTR_PTR); if (this.byte(p) !== 0xFF) return this.effect(p);
        this.set(CONFIG, 0); this.set(VOLUME, 0); return this.volume();
      }
      if (this.get(FREQ_MOD) & 4) this.vibrato();
      this.set(DECAY_CNT, this.get(DECAY_CNT) - 1);
      const left = this.get(DECAY_CNT);
      if (left !== this.get(COUNTER)) this.set(DECAY_CNT, left - 1); else if (this.get(RELEASE) < left) return this.refresh();
      const vol = (this.get(DECAY_VOL) - 1) & 0xFF; if (vol & 0x80) return this.refresh();
      this.set(DECAY_VOL, vol); this.set(VOLUME, vol); this.volume();
    }
    vibrato() {                                                           // ChkVibratoAttack
      let wait = this.get(VIB_WAIT) + 1;
      if (!(this.get(FREQ_MOD) & 1)) { if (wait >= 10) { this.set(FREQ_MOD, this.get(FREQ_MOD) + 1); wait = 0; } }
      else if (wait >= this.get(VIB_CFG) >> 4) {
        this.set(VIB_CLK, ~this.get(VIB_CLK)); const by = this.get(VIB_CFG) & 15;
        this.set16(FREQ, this.get16(FREQ) + (this.get(VIB_CLK) ? -by : by)); this.frequency(); wait = 0;
      }
      this.set(VIB_WAIT, wait);
    }
    note(p) {                                                             // ProcessCommand
      for (;;) {
        let a = this.byte(p);
        if ((a & 0xF0) === 0xD0) { this.set(TEMPO, a & 15); a = this.byte(++p); }
        if (a >= 0xF0) { this.set(ATTACK_VOL, (a & 15) + 1); a = this.byte(++p); this.set(DECAY_STEPS, a >> 4); this.set(RELEASE, a & 15); a = this.byte(++p); }
        if (a < 0xE0) break;
        const cmd = a & 15; p++;
        if (cmd < 8) { this.set(OCTAVE, cmd); break; }
        if (cmd === 8) this.set(FREQ_MOD, this.get(FREQ_MOD) | 8);        // detune
        else if (cmd === 12) { this.set(FREQ_MOD, this.get(FREQ_MOD) | 4); this.set(VIB_CFG, this.byte(p++)); }
        else if (cmd === 15) { this.set(FREQ_MOD, 0); this.set(INSTR, 0); if (this.v[MUTE]) { this.set(CONFIG, 0); this.set(VOLUME, 0); this.volume(); } }
        else { this.set(INSTR, this.byte(p++)); break; }
      }
      const a = this.byte(p), n = a >> 4, len = (this.get(TEMPO) * ((a & 15) + 1)) & 0xFF;          // SetNote
      this.set(LENGTH, len); this.set16(PTR, p + 1);
      if (this.get(INSTR)) {                                              // SetInstrument
        this.set(COUNTER, len); if (this.v[MUTE]) return;
        const q = this.word(this.word(this.d.instruments - 2 + this.get(INSTR) * 2) + n * 2); this.set16(INSTR_PTR, q); return this.effect(q);
      }
      if (n === 12) { this.set16(FREQ, 0); this.set(VOLUME, 0); this.set(COUNTER, len); this.frequency(); return this.volume(); }          // MuteNote
      this.set(DECAY_VOL, this.get(ATTACK_VOL)); this.set(VOLUME, this.get(ATTACK_VOL)); this.set(FREQ_MOD, this.get(FREQ_MOD) & ~1);
      this.set(VIB_WAIT, 0); this.set(VIB_CLK, 0); this.set(COUNTER, len); if (this.v[MUTE]) return;
      this.set(DECAY_CNT, this.get(DECAY_STEPS) + len);
      this.set16(FREQ, this.byte(this.d.notes + n) << this.get(OCTAVE)); this.frequency(); this.volume();
    }

    // Loops and the end
    loop(p) {                                                             // CmdLoopLogic
      const n = this.byte(++p);
      if (n === 0) { this.set(NOTE_MODE, this.get(NOTE_MODE) ? 0 : 1); this.set16(PTR, p + 1); }     // notes <-> effects
      else if (n === 0xFF) { const to = this.word(p + 1); this.set16(PTR, to); this.set16(RET, p + 3); return this.command(to); }
      else {
        const done = (this.get(LOOP) + 1) & 0xFF;
        if (done === n) { this.set(LOOP, 0); this.set16(PTR, p + 3); }
        else { this.set(LOOP, ((done - n) & 0x80) ? done : done - 1); this.set16(PTR, this.word(p + 1)); }
      }
      this.set(COUNTER, this.get(COUNTER) + 1); this.channel();
    }
    end() {                                                               // CmdEndRetLogic
      if (this.get(RET + 1)) { this.set16(PTR, this.get16(RET)); this.set(RET + 1, 0); this.set(COUNTER, 1); return this.channel(); }
      for (const o of [ID, CONFIG, LOOP, INSTR, FREQ, FREQ + 1, VOLUME, VIB_CLK]) this.set(o, 0);
      if (this.c < 7) return this.volume();
      this.c = 5; this.ix = CH[2]; this.set(VOLUME, 5); this.writeFrequency(); this.writeVolume();     // the music gets its third channel back
    }

    // To the chip. An effect takes the third channel away from the music.
    refresh() { if (this.v[RESTORED]) { this.frequency(); this.volume(); } }
    frequency() {                                                         // UpdateChFreq
      const sfx = this.v[CH[3] + ID];
      if (this.c === 5 && sfx || this.c === 7 && !sfx) return;
      const c = this.c; if (c === 7) this.c = 5;
      this.writeFrequency(); this.c = c;
    }
    writeFrequency() {
      const f = this.get16(FREQ) + ((this.get(FREQ_MOD) & 8) ? 1 : 0);
      this.write(this.c, f >> 8 & 0xFF); this.write(this.c - 1, f & 0xFF);
      if (!this.get(INSTR) && this.get(NOTE_MODE)) this.set(CONFIG, 2);
    }
    volume() {                                                            // UpdateVolume
      const sfx = this.v[CH[3] + ID];
      if (this.c === 5 && sfx || this.c === 7 && !sfx) return;
      if (this.c === 7) this.c = 5;
      this.writeVolume();
    }
    writeVolume() {                                                       // UpdateChVol
      const v = this.v, cfg = this.get(CONFIG), bit = 1 << (this.c >> 1); let mix = v[MIXER], vol = this.get(VOLUME);
      mix = (cfg & 2) ? mix & ~bit : mix | bit; mix = (cfg & 1) ? mix & ~(bit << 3) : mix | bit << 3; v[MIXER] = mix; this.write(7, mix);
      if (!v[SAVED_FLAG] && this.get(NOTE_MODE) && v[FADE]) { vol = (vol - v[FADE]) & 0xFF; if (vol & 0x80 || cfg & 8) return; }
      if (cfg & 8) { if (cfg & 4) return; this.write(13, vol); vol = 0x10; }                                  // the volume follows the chip's envelope
      this.write(8 + (this.c >> 1), vol);
    }
  }

  // The chip (AY-3-8910 / YM2149): three square waves, noise and an envelope, at clock / 8.
  const CLOCK = 3579545 / 2 / 8, LEVEL = Float32Array.from({ length: 16 }, (_, i) => i ? Math.pow(10, (i - 15) * 3 / 20) : 0);     // 3 dB per step
  // How loud one channel is, and a soft limit for the rare moment that everything sounds at once.
  const GAIN = 0.75, soft = (x) => { const a = Math.abs(x); return a <= 0.7 ? x : Math.sign(x) * (0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3)); };
  class Chip {
    constructor(rate) { this.step = CLOCK / rate; this.r = new Uint8Array(16); this.r[7] = 0x3F; this.count = [0, 0, 0]; this.out = [0, 0, 0]; this.noise = 1; this.nCount = 0; this.eCount = 0; this.eAt = 0; this.shape = 0; this.frac = 0; this.dcIn = 0; this.dcOut = 0; }
    write(reg, x) { this.r[reg] = x; if (reg === 13) { this.shape = x & 15; this.eAt = 0; this.eCount = 0; } }
    envelope() {                                                          // 16 steps, then what the shape says
      const s = this.shape, at = this.eAt, up = s & 4 ? 1 : 0;
      if (at < 16) return up ? at : 15 - at;
      if (!(s & 8)) return 0;
      if (s & 1) return (s & 2 ? 1 - up : up) ? 15 : 0;
      const odd = (at >> 4) & 1, dir = s & 2 ? up ^ odd : up; return dir ? at & 15 : 15 - (at & 15);
    }
    fill(buf, from, to) {
      const r = this.r, per = [0, 1, 2].map((c) => (r[c * 2] | (r[c * 2 + 1] & 15) << 8) || 1), nPer = ((r[6] & 31) || 1) * 2, ePer = ((r[11] | r[12] << 8) || 1) * 2, mix = r[7];
      for (let i = from; i < to; i++) {
        let sum = 0, n = 0; this.frac += this.step;
        while (this.frac >= 1) {
          this.frac--; n++;
          if (++this.nCount >= nPer) { this.nCount = 0; this.noise = this.noise >> 1 | ((this.noise ^ this.noise >> 3) & 1) << 16; }
          if (++this.eCount >= ePer) { this.eCount = 0; if (++this.eAt >= 48) this.eAt -= 32; }
          for (let c = 0; c < 3; c++) {
            if (++this.count[c] >= per[c]) { this.count[c] = 0; this.out[c] ^= 1; }
            if ((this.out[c] | mix >> c & 1) & (this.noise & 1 | mix >> c + 3 & 1)) { const v = r[8 + c]; sum += LEVEL[v & 16 ? this.envelope() : v & 15]; }
          }
        }
        const x = n ? sum / n * GAIN : this.dcIn; this.dcOut = x - this.dcIn + 0.9985 * this.dcOut; this.dcIn = x; buf[i] = soft(this.dcOut);           // the MSX's output has no direct current either
      }
    }
  }

  // Driver and chip together: 60 ticks in every second of samples
  class Player {
    constructor(data, rate) { this.chip = new Chip(rate); this.driver = new Driver(data, (r, x) => this.chip.write(r, x)); this.per = rate / 60; this.left = 0; this.on = true; }
    message(m) { this.driver.message(m); }
    render(buf) {
      let at = 0;
      while (at < buf.length) {
        if (this.left <= 0) { this.driver.tick(); this.left += this.per; }
        const n = Math.min(buf.length - at, Math.ceil(this.left)); this.chip.fill(buf, at, at + n); at += n; this.left -= n;
      }
    }
  }

  const parse = (json) => { const s = atob(json.data), bytes = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i); return { ...json, bytes }; };
  globalThis.MGSound = { Driver, Chip, Player, parse };

  if (typeof registerProcessor === 'function') registerProcessor('mg-sound', class extends AudioWorkletProcessor {
    constructor(o) { super(); this.player = new Player(o.processorOptions.data, sampleRate); this.port.onmessage = (e) => this.player.message(e.data); }
    process(_, [out]) { this.player.render(out[0]); for (let i = 1; i < out.length; i++) out[i].set(out[0]); return true; }
  });
})();
