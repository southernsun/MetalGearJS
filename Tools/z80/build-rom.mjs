// Rebuilds the game from the assembler listing (MetalGear.lst in the disassembly repo) and gives every label its
// address. The checksum proves that the bytes are the real cartridge. Nothing is written into this repo.
//
// A listing line is `line  ADDR bytes  source`; long data has no spaces between its bytes and `ds` shows one byte only,
// so a gap up to the next address is filled with that byte. A new `org` starts a new 8 KB bank group.
import zlib from 'node:zlib';
import { readRom } from '../rom-source.mjs';

export const ROM_CRC = 0xE85C5731;               // README.md of the disassembly: the English version

export function buildRom(lst = readRom('MetalGear.lst')) {
  const rom = new Uint8Array(0x20000).fill(0xFF);
  // The six source files: 4000-BFFF (banks 0-3), then 6000-BFFF for banks 4-6, 7-9, A-C and D-F.
  let base = 0, org = 0x4000, group = 0, addr = 0x4000, fill = -1;
  const labels = {};                             // name -> { addr, bank }
  const put = (a, b) => {
    const o = base + (a - org);
    if (o < 0 || o >= rom.length) throw new Error(`listing byte outside the ROM: ${a.toString(16)} in group ${group}`);
    rom[o] = b;
  };
  let inRom = false;
  for (const line of lst.split(/\r?\n/)) {
    const m = line.match(/^\d+\+* *([0-9A-F]{4}) (.*)$/);
    if (!m) continue;
    const a = parseInt(m[1], 16), rest = m[2];
    const o = rest.match(/^\s+org\s+#([0-9a-f]+)/i);
    if (o) {
      const to = parseInt(o[1], 16);
      if (inRom) { base = [0, 0x8000, 0xE000, 0x14000, 0x1A000][++group]; }
      org = to; addr = to; fill = -1; inRom = true; continue;
    }
    if (!inRom) continue;
    const b = rest.match(/^((?:[0-9A-F]{2} ){1,4}|(?:[0-9A-F]{2}){5,}(?=\s|$))/);
    if (a > addr && fill >= 0) { while (addr < a) put(addr++, fill); }
    if (b) {
      const hex = b[1].replace(/ /g, '');
      for (let i = 0; i < hex.length; i += 2) put(a + i / 2, (fill = parseInt(hex.slice(i, i + 2), 16)));
      addr = a + hex.length / 2;
    }
    // The source starts in column 12 of the byte field, or right after longer data; a label starts there.
    const l = rest.slice(b ? Math.max(12, b[0].length) : 12).match(/^ {0,2}([A-Za-z_]\w*):/);
    if (l) labels[l[1]] = { addr: a, bank: group === 0 ? (a - 0x4000) >> 13 : 4 + (group - 1) * 3 + ((a - 0x6000) >> 13) };
  }
  return { rom, labels, crc: zlib.crc32(rom) >>> 0 };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const { crc, labels } = buildRom();
  console.log(`checksum ${crc.toString(16).toUpperCase()} ${crc === ROM_CRC ? '= the original (English)' : '!= ' + ROM_CRC.toString(16).toUpperCase()}, ${Object.keys(labels).length} labels`);
  process.exit(crc === ROM_CRC ? 0 : 1);
}
