# Your to-do list from the 2026-12-15 review session

> **Update 2026-12-30:** section 1 (both exports) is done, section 2c is replaced by the automatic comparison
> ([tools/z80-compare.md](tools/z80-compare.md), nothing to record), and section 3 is committed. What is left is playing: section 2.

Everything here is a step left for you. The code it depends on is already in the working tree.

## 1. Run the asset exports (the code is ready and warns in the console until these exist)

- [ ] **#142, Shotgunner blast frame 4:** run the MetalGearSpriteMover WebExporter so
      `web/assets/sgunner.png` / `sgunner.json` get a 32x32 `pellet4` cell (ShotGunShot4: patterns
      ACh/B0h/B4h/B8h at (-16,-16), (-16,0), (0,-16), (0,0)).
- [ ] **#141, goggles door palette:** run
      `dotnet run --project Tools/RoomViewer -- --export-doors` so `door-gfx.json` gets a
      RoomPalette10 `gogglesImg` per door/wall graphic. (See the exporter notes below for whether the
      exporter already writes it.)

## 2. Play-test (steps are also on each GitHub issue)

- [ ] Boss music stops when Snake dies in a boss fight (Machine Gun Kid, room 20).
- [ ] Enemy bullets: shots at head height no longer hit; shots 8-11px to the side do.
- [ ] Tank (room 67): the cannon shell falls through Snake's row instead of exploding there.
- [ ] #139: rescued prisoners stay rescued after a continue.
- [ ] #142: the Shotgunner blast (room 57) stays one tight cluster.
- [ ] #141 (after the export): doors go grey with the room under the goggles.
- [ ] #68: INTRUDER shows 999 and the counter drops on the first shot.
- [ ] #146: room 5 lorry soldier starts inside again after you leave and come back.
- [ ] #147: room 3 has exactly the two relieve-ceremony guards, no extra stationary one.
- [ ] #140: west/east doors erase along their slant (diagonal), not with a flat horizontal edge.
- [ ] Save/load: get captured in room 8, SAVE, reload the page, LOAD: the capture scene must not replay.

## 2b. Notes

- [ ] **#138 lorries:** room 5's collision matches the trucks tile-for-tile. If you can still walk over a
      lorry, file a B-key report from that spot (room + position); I need it to find the gap.
- [ ] **actors.json was re-exported** (#147): only room 3 changed (its stand-in guards removed).

## 2c. Differential trace (new: compares the port with the original frame by frame)

Full guide: `docs/tools/differential-trace.md`.

- [ ] `node Tools/trace/make-openmsx-script.mjs` (writes `Tools/trace/out/record.tcl`).
- [ ] In openMSX with your Metal Gear ROM: F10, `source <repo>/Tools/trace/out/record.tcl`, `mg_trace_start`,
      then walk into a new room and play a short scene (start with a room without guards), then `mg_trace_stop`.
- [ ] `node Tools/trace/port-trace.mjs Tools/trace/out/rom-trace.jsonl --out Tools/trace/out/port-trace.jsonl`
- [ ] `node Tools/trace/trace-diff.mjs Tools/trace/out/rom-trace.jsonl Tools/trace/out/port-trace.jsonl`
- [ ] Send me the diff output (or the two .jsonl files) and I'll chase each divergence in the `.asm`.
- [ ] **Hands-free (TAS):** download the `.omr` from https://tasvideos.org/2974M. In openMSX start the
      **Panasonic FS-A1WSX** machine with the **Japanese** Metal Gear ROM, F10, `source .../record.tcl`,
      `mg_trace_replay <path to .omr>`. Then `port-trace.mjs ... --sync rooms` and `trace-diff.mjs`.

## 3. Commit

- [ ] Review the diff and commit. Version is bumped to **0.11.6** (0.11.5 is already committed) and `CHANGELOG.md` is updated. New docs: `docs/code-review-2026-12.md`, this file.
