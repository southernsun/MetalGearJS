// Exports the original's music, effects, instruments and note table for web/sound.js -> web/assets/sound-data.json.
//   node Tools/export-sound.mjs          The bytes come from the assembled game (MetalGear.lst in ../MetalGear), unchanged.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildRom, ROM_CRC } from './z80/build-rom.mjs';

const { rom, labels, crc } = buildRom(); if (crc !== ROM_CRC) throw new Error('the rebuilt game has the wrong checksum');
const L = (n) => { const l = labels[n]; if (!l || l.bank < 4 || l.bank > 5) throw new Error('no sound label ' + n); return l.addr; };
const base = L('NoteFrequency'), end = 0x87B7;             // what follows is the first byte after the last effect (Tools/ThemeOfTaraPlayer: SOUND_END)
const at = 4 * 0x2000 + base - 0x6000, json = { base, index: L('idxSoundData'), instruments: L('Instruments'), notes: base, data: Buffer.from(rom.subarray(at, at + end - base)).toString('base64') };
const file = fileURLToPath(new URL('../web/assets/sound-data.json', import.meta.url));
fs.writeFileSync(file, JSON.stringify(json) + '\n'); console.log(`${end - base} bytes of sound -> ${file}`);
