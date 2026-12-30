# Faithfulness divergences — deliberate & deferred

The browser port aims to mimic the original Metal Gear (MSX) ROM exactly (see
[`CLAUDE.md`](../CLAUDE.md) → "ROM faithfulness"). Where the port **knowingly** differs, this
file is the record: the deliberate, intentional divergences (which should *not* be "fixed" back
to the ROM), and the small set of comment-only inaccuracies. Behavioural bugs — places the port
diverges *unintentionally* — are not listed here; those are filed as GitHub issues under the
[`faithfulness`](https://github.com/southernsun/MetalGearJS/labels/faithfulness) label.

> **Note:** `.asm` / `file:line` citations refer to the separate MSX disassembly repo
> ([southernsun/MetalGear](https://github.com/southernsun/MetalGear)), expected as a sibling
> clone at `../MetalGear`. `web/game.js` paths are in this repo.

This file was seeded from the 2026-06 ROM-vs-port faithfulness audit (which filed issues
#27–#89). It is **hand-curated** — add to it whenever a deliberate divergence is introduced.

---

## A. Deliberate divergences (intentional — do NOT "fix")

Each of these reproduces the ROM's *intent* while diverging from its exact code, because a
faithful port either can't be reproduced yet or would reintroduce a bug. They are already
called out in `web/game.js` comments; this table is the index.

| Area | `web/game.js` | ROM source | Divergence & why |
| --- | --- | --- | --- |
| Hind D wreck drawing time | `hindDTick` | `hindd.asm` `RemoveHindD` → `DrawTileBlkTimp` | The ROM draws the wreck tile by tile within one iteration, so the last explosion frame stays about 6 frames longer (18 instead of 12 in the video). The port swaps the picture at once. |
| Ladder room-cross X-snap | `6942` (`snapToLadderColumn`) | `nextroom.asm` `SetRoomEntryXY` (preserves X) | ROM preserves Snake's X across a ladder room change; the port snaps X to the ladder column so he stays on the shaft if the two rooms' columns differ. Harmless when the real 224–226 shafts are aligned. |
| F-keys | the first `keydown` listener, `drawGameOver`, `drawPause` | `ReadFKeys`, `ChkContinueKey` (`Banks0123.asm`), `txtContinue` | F1-F5 of the MSX (pause, weapons, items, radio, continue) are P, Q, E, R and C here: in a browser the F-keys reload the page, open the search and so on, and the game leaves them alone. The GAME OVER screen therefore says CONTINUE  C instead of CONTINUE  F5. (#175) |
| Save medium | `openSaves`, `saveGame`, `loadGame`, `autoSave` | `saveload.asm`, `PauseMode` (`Banks0123.asm:10519`) | F5 and F4 while paused open SAVE MODE and LOAD MODE in the original: type a file name, and the last CHECKPOINT goes to or comes from cassette. Here [, the button, or typing SAVE or LOAD while paused, opens a window with Save, Load and Continue (#178), kept in `localStorage`, with any number of named games. A save holds the place where Snake is now, which is kinder; the last checkpoint is kept as an entry of its own. Loading also works on the title and on GAME OVER. (#171) |
| Sprites always loaded (#170) | `drawActors` | pattern memory | We draw every figure from its own picture. The original shows whatever is in the video chip: in room 16 a guard is a barrel for one step (a leftover in register A), and overlapping guards can swap a few pixels because a new enemy takes the first free sprites. |
| Ending / death timing (not on the real machine) | `endingTick`, `DEAD_TICKS` | `ending.asm` `EndingLogic`, `Banks0123.asm:12276` `DeadLogic` | One iteration per 60Hz tick, where gameplay uses two. `InterruptTick` skips a frame only when the previous iteration overran, which these light loops should not do: an iteration while Snake dies makes about 10,200 memory accesses, one in play about 15,400. Derived from the code and the 3.86 s blast SFX (= E8h frames), not from a recording. |
| Intro black beat | intro scene `status -1` (`3847-4017`) | `introscene.asm` | A short black beat was added to the intro that the ROM does not have, to smooth the JS transition. |
| Patrol look-around turn (Down/Right) | `PATROL_TURN` + patrol logic (`GUARD_LOOK_TICKS`) | `guard.asm:144` `GuardPatrolTurn` (`xor 2`) | The look-around turn (#39) is exact for Up→Left / Left→Up, but the ROM's `Direction xor 2` yields **out-of-range** direction values (0 / 6) for Down/Right facings — a genuine ROM bug (it then indexes the LOS jump-table and sprite table out of bounds). We port the routine's evident ±90° intent instead, completing the symmetric pair Down↔Right. The ~50% walk-through skip and the two-phase 0x10/0x10 timing are faithful. |
| Binoculars (telescope) | `7502-7610` (`enterBinoculars`/`exitBinoculars`/`binocOnKey`/`drawBinoculars`) | `Banks0123.asm:12256-12603` `BinocularMode`/`DrawBinocRoom`/`ExitBinocularMode` | **CORRECTED 2026-08-07 (#124):** this row used to claim "exit returns to play, not the equipment menu" as intentional, reasoned as *"the port's moving = selecting / close = play menu model would re-enter binoculars immediately on the menu close"*. Re-entering immediately is exactly what the ROM does — `ExitBinocularMode` restores `GameMode 3` (`SwitchGameMode`, `:12425`), so the telescope stays active until a different item is selected. That was a **bug, not a divergence**, and is now ported. Two intentional differences remain: (1) no `EnemyList`/power/radio/alert backup-and-restore — the ROM needs it because `DrawBinocRoom` overwrites shared room RAM, but the port renders from a transient snapshot and never mutates play state; (2) F3 (enter/exit) is remapped to closing the item menu / Escape-E-Q, as the browser has no MSX function keys. The peek state machine, `TimerBinocular` 0x80, the exit lock while peeking (#114), the full `ClearPage0` wipe (#117), the own-room actor hiding (#87), banner/arrow positions (#115/#116), and the reticle art are all faithful — the reticle is now the **exported** `SprTarget` asset (`assets/target.png`, `--export-target`), not hand-drawn (#118). |

> If you add a new deliberate divergence, (1) comment it at the call site in `web/game.js`,
> (2) add a row here, and (3) note it in the change's OpenSpec tasks/notes — per `CLAUDE.md`.

---

## B. Comment-only inaccuracies (behaviour is correct; the comment is wrong)

These are *not* behavioural bugs — the port matches the ROM — but a nearby code comment
mis-describes the ROM. Cheap doc fixes; left here so they aren't re-investigated as bugs.

| `web/game.js` | Problem |
| --- | --- |
| `3758` | Comment labels the demo-abort behaviour a divergence, but `ChkAnykeyStart` runs for `GameStatus < 3` (incl. demo), so the ROM also aborts on any key — behaviour matches. |
| `4868` | Stale comment ("medium 0.75, fast 1.0"); the actual `actors.json` speeds (0.5/0.625/0.75 = ROM `WalkSpeeds` 0x100/0x140/0x180) are correct. |
| IntroScene13 area | Comment over-attributes a checkpoint to `IntroScene13`. |

(Several hex-value comments that *did* describe a real behavioural divergence were filed as
issues instead — e.g. the poison `0x80` justification → #29, `ALERT_ICON` → #57, `titleCnt`
`0x20` → #45.)

---

### Video hardware and CPU timing

Effects of the Z80 and VDP at work, not of a rule in the code. Measured or confirmed in a 50 Hz video of the original.

| Area | ROM behaviour | Port | `web/game.js` |
| --- | --- | --- | --- |
| Snake's pose vs position | his patterns go straight to VRAM, his attributes through a double buffer (`SwapSprBuffer`), so a turn shows one iteration (2 frames) before the first step, and the standing pose lands with the last step | the walk cycle has this lead (`WALK_LEAD`); turning and stopping happen together with the step, to avoid extra input delay | `stopWalkAnim` |
| Slowdown in busy rooms | an iteration that does not finish in time takes 3 or 4 frames instead of 2 (`TickInProgress`): now and then in the Bulldozer's room (about 1 in 6 with two grenades in the air) and in rooms with many guards and bullets | only the constant slowdown in the Fire Trooper's room (3 frames) is ported, as a measured value; the Z80's load is not simulated, so other busy moments run faster | `update` (`lagTicks`) |
| Broken walls of type 12 from the inside | `EraseDoorDummy` never ends `GAME_MODE_OPEN_DOOR`: blowing up the wall of room 172 or 200, or punching the one in 54, from the inside freezes the game for good | the wall opens. In a normal game these rooms are only entered through that same wall, so it is already open | `openDoor` |
| Room loading time | the Z80 loads tiles and sprites with the screen off (`InitRoom3`-`InitRoom5`); no wait in the code | fixed spans measured from a 50 Hz video, x 60/50 (`ROOM_LOAD_SAME`, `ROOM_LOAD_TILESET`). Menus and the radio: 6, 12 and 21 frames (`SCREEN_LOAD_*`). Not applied when starting, continuing or loading a game, or in the attract demo | `changeRoom` |

### Speed and sound output

| Area | Original | Port |
| --- | --- | --- |
| Speed | 60 Hz on a Japanese MSX, 50 Hz (everything 17% slower, music too) on a European one | always 60 Hz |
| Loudness | the analogue output of the MSX | the same balance between the voices (3 dB per step), with a soft limit for the rare moment that everything sounds at once (`web/sound.js` `soft`) |

**Cleared 2026-12-30:** GAME OVER and the ending waited a fixed time, because we could not know when a sound had ended. The original's sound
driver now runs in our game (`web/sound.js`), so both wait for it. `GAME_OVER_TICKS` only counts when the sound data did not load. (#173)

## C. Deferred until a prerequisite system exists

These ROM behaviours can't be ported faithfully yet because a system they depend on isn't
modeled. They are an **acceptable divergence** under `CLAUDE.md` *only until* the prerequisite
lands. Tracked in GitHub issue **#90** (and the two latent ones already have their own issues).

| ROM behaviour | Blocked on | Tracking |
| --- | --- | --- |
| Aimed-shot speed difficulty addend (`Dificulty*8 + param`) | A real difficulty value — the formula itself is now ported with `DIFFICULTY = 0` | #60 |

**Cleared 2026-08-08:** the **Jennifer dead-brother** suppression landed with #134 — `KillPrisoner`
now sets `JennifBrotherDead` (room 193's third prisoner, `IDX_SAME_ID == 3`), and both
`ChkRadioCalls` and `ChkReplyJeniffer` read it.

**Cleared 2026-08-07:** the radio **antenna** requirement and the radio **MapZone** gates both
landed once `idxMapZones` was ported (`mapZoneFor`, #78) — that also wired `SetAreaMusic5`'s
transmitter-alert exemption. The **rooms 16/116 electric floors** turned out to be live already
(room 16 via its `ID_GUARD_SWITCH` operator, room 116 via a normal `ID_POWER_SWITCH`).

When a prerequisite system is implemented, port the corresponding behaviour and remove its row
here.
