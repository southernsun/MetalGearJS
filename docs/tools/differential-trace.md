# Differential trace: the port against the original in openMSX

The headless suites check the port against numbers read from the `.asm`. They cannot catch a
behaviour nobody thought to assert. The differential trace does: it records the original game's
RAM state once per frame in the openMSX emulator, replays the same inputs into the real
`web/game.js`, and reports the **first frame** where the two disagree.

For room after room without playing yourself, use the [side-by-side comparison](z80-compare.md); this trace is for longer
scenes with real timing.

## What is recorded

`Tools/trace/vars.mjs` resolves each traced variable's RAM address from
`../MetalGear/.../Variables.asm` (the `map #C000` block and its `Label: # size` entries). No
address is typed by hand. `web/trace.headless.mjs` checks all 14 against stored
assembled addresses on every test run, and against `MetalGear.lst` when that (untracked) file exists.

| Variable | ROM address | Port equivalent | Tolerance |
| --- | --- | --- | --- |
| ControlsHold | C007 | input only, never compared | |
| Room | C130 | `currentRoom` | 0 |
| Life | C131 | `snake.life` | 0 |
| Class | C132 | `snake.class` | 0 |
| SelectedWeapon / SelectedItem | C134 / C135 | `selectedWeapon` / `selectedItem` | 0 |
| GameMode | C151 | `portGameMode()` | 0 |
| PlayerControlMod | C180 | `snake.controlMod` | 0 |
| PlayerY / PlayerX | C182 / C184 | `snake.y` / `snake.x` | 2 px |
| PlayerDirection | C185 | `snake.dir` (1 up, 2 down, 3 left, 4 right) | 0 |
| DamageDelayTimer | C199 | `snake.invulnTimer` | 1 |
| AlertMode | C602 | `alertMode` (0/1) | 0 |

`GameStatus` (C000) is recorded but not compared: the port's top-level state machine has a
different shape, so it is there to read a divergence against, not to diff.

The diff also allows a **one-frame phase window**: a port value matches if it is within tolerance
of the ROM's value one frame before, at, or after. The ROM reads the controls and runs its logic once
per iteration (2 frames) and the port every tick, so a direction change can land one frame apart
without being a bug. A wrong timer length or a missing pause outlasts the window.

PlayerX/PlayerY get 2px of tolerance because the ROM keeps a sub-pixel byte (`PlayerXdec`) and
the port moves 1px per 60Hz tick where the ROM moves 2px per actor iteration.

`ControlsHold` is the byte the game itself read from the keyboard/joystick, so the emulator trace
is also the input log. Bits: 0 up, 1 down, 2 left, 3 right, 4 fire (Space), 5 second button (M).

## Running it

You need openMSX with an MSX2 machine and your own Metal Gear ROM.

1. Generate the recorder script:

   ```
   node Tools/trace/make-openmsx-script.mjs
   ```

   It writes `Tools/trace/out/record.tcl`, which records to `Tools/trace/out/rom-trace.jsonl`
   (`Tools/trace/out/` is git-ignored).

2. In openMSX, start the game, play to the point before the scene you want to compare, open the
   console (F10) and run:

   ```
   source <path to this repo>/Tools/trace/out/record.tcl
   mg_trace_start
   ```

   Close the console, then **walk into a new room** (the sync point, see below) and play the scene.
   Reopen the console and run `mg_trace_stop`.

3. Replay the inputs into the port:

   ```
   node Tools/trace/port-trace.mjs Tools/trace/out/rom-trace.jsonl --out Tools/trace/out/port-trace.jsonl
   ```

4. Compare:

   ```
   node Tools/trace/trace-diff.mjs Tools/trace/out/rom-trace.jsonl Tools/trace/out/port-trace.jsonl
   ```

   Exit code 0 means every frame agrees. Exit code 1 prints the first divergent frame, five frames
   of context on each side (`--context N` to change), and how many frames each variable diverged.

## Hands-free: recording a replay (a TAS)

`record.tcl` can record an openMSX replay (`.omr`) instead of live play:

```
mg_trace_replay C:/path/to/movie.omr
```

It loads the replay view-only, turns the speed limit off, records every frame and stops by itself at
the end. Then replay it per room:

```
node Tools/trace/port-trace.mjs Tools/trace/out/rom-trace.jsonl --sync rooms --out Tools/trace/out/port-trace.jsonl
node Tools/trace/trace-diff.mjs Tools/trace/out/rom-trace.jsonl Tools/trace/out/port-trace.jsonl
```

`--sync rooms` restarts the port at every room entry, so one bad room does not hide the rest; the
diff then prints one line per room. Each room is synced on the last frame of the ROM's room-entry
freeze (the loading time, shown in the `entry-freeze` column) so the freeze does not mask what
follows it. Since 0.13.0 the port has this pause too (`changeRoom`, `ROOM_LOAD_TILESET`).

The published TAS of MSX Metal Gear (TASVideos publication 2974M, by dunnius, 26:28) needs the
**Japanese** ROM ("Metal Gear 1 (1987) (Konami) (J)"), the **Panasonic FS-A1WSX** machine, and was
made on openMSX 0.11 (syncs on 0.12): a replay only plays back on the ROM and machine it was made on,
and newer openMSX versions may desync it. `Variables.asm` has no Japanese/English conditional, so
the traced RAM addresses are the same for both versions. The TAS manipulates luck heavily and
avoids most damage, so it is good for room transitions, movement, punches and items, and weak for
guards and damage.

## Sync, and what limits a comparison

- **Sync point.** The port cannot rebuild everything that happened before the recording (guard
  positions, timers mid-count). `port-trace` starts from one emulator frame and copies Snake's
  state in. `--sync auto` (the default) picks the first room entry in normal play, where both sides
  build the room's actors fresh. Use `--sync N` to pick frame N yourself.
- **Input lag.** The ROM reads the controls in the interrupt before the frame that uses them. If a
  trace diverges by exactly one frame on every input change, try `--input-lag 1`.
- **Randomness.** Guard decisions use the ROM's random generator, which the port does not share
  state with. Divergences in guard-driven values (AlertMode, Life after a hit) inside rooms with
  patrolling guards may be RNG rather than logic. Start with rooms that have no guards, or scenes
  that do not depend on them (walking, doors, ladders, item pickup, menus).
- **Frame rate.** One ROM actor iteration is two 60Hz frames. The port runs actor logic on even
  ticks to match; an off-by-one-frame phase shows up as a 1-frame divergence right after the sync.

## When it finds a divergence

Treat it as a lead, not a verdict: read the `.asm` routine that owns the variable at that frame
and confirm which side is wrong. If the port is wrong, it is a bug: fix it, file the post-mortem in
`docs/audit-gap-analysis.md`, and keep the trace pair as a regression fixture if it is small.
