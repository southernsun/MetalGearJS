# Why the faithfulness audit missed things — and what to change

Prompted by issue **#132** (the destroyed power switch drew no wreck). The 2026-06 audit filed
~60 issues and `docs/rom-coverage.md` reports **96% blended** coverage, yet a visible, one-routine
behaviour in an already-audited actor was absent. This is the post-mortem: what the audit's method
could not see, verified against the source rather than guessed.

Three distinct failure modes, with different fixes.

---

## Failure mode 1 — the main bank is outside the denominator

`Tools/coverage/coverage.mjs` builds its denominator from the routine labels of the `.asm` files
listed per component in `coverage-map.json`. That list covers **97 files**, all under `logic/` and
`data/`.

**`Banks0123.asm` is in no component's file list.** It is the main bank: **13,784 lines, 877 routine
labels**, of which **457 are never mentioned anywhere in `web/game.js`**. None of it was ever in the
denominator, so none of it could ever show as `todo`.

That is exactly how #132 hid. The power switch is split across two files:

| Routine | File | In the denominator? | Ported? |
|---|---|---|---|
| `InitPowerSwitch`, `PowerSwitchLogic`, `ChkRevertFade` | `logic/actors/powerswitch.asm` | yes | yes — the fade ramp is exact |
| `ErasePowerSw`, `DrawDestroyPowSw`, `ChkDrawDestroyPS` | `Banks0123.asm` | **no** | **no** |

The Hazards component scored 92% while half of the power switch had never been read. The audit
walked *per-actor files*, and this actor's destruction half does not live in its file.

**Fix applied:** `coverage.mjs` now prints a **"Main-bank blind spot"** section reporting the
label count and how many are uncited. It is deliberately *not scored* — much of the bank is
genuinely out of scope (VDP/VRAM plumbing, bank switching, MSX hardware) and inventing a
denominator would over- or under-claim. The point is that the number is visible instead of absent.

**Since 0.13.12:** the section is replaced by a status per line range (`mainBank` in `coverage-map.json`), after the whole class had
hidden the guard types as well (#153). `not-compared` is the work that is left.

### The sub-class that actually bites: `Erase*` / `Remove*` / `Rest*`

The port is a **full-redraw canvas renderer**; the ROM is a **dirty-rectangle VRAM renderer**. So
the ROM's whole erase/restore family — 82 routines — was reasonably treated as bookkeeping with no
port equivalent. For ~78 of them that is correct: `EraseTextXY`, `EraseDoorNorth`, `EraseLifeBar`,
`RestLasersBack`, `RestoreBackMine` (a 16×16 copy back from a saved-background buffer) all just
undo pixels we never persist.

But **four members paint new art rather than restoring the background**, and those carry real
visual state:

| Routine | Destroyed-state art | Status |
|---|---|---|
| `EraseMetalGear` | `MetalGearTileMap2` | already ported (`mgBgImg`) |
| `RemoveHindD` | `HindDTileMap2` | already ported (the wreck) |
| `DrawDestroyPowSw` | *(unnamed — see below)* | **missed → #132** |
| `EraseWallPrison2` / `EraseBasemWall` | restores saved tiles | correctly N/A |

### Why the power switch specifically, and not the other three

Metal Gear's and Hind D's wrecks are **named graphics** — `MetalGearTileMap2`, `HindDTileMap2`.
Grep finds them; they look like art; both were ported.

The power switch's wreck **has no name at all**. It is two bare coordinate words:

```asm
                    dw 3830h          ; every room except 40
PowSwOffGfxX:       dw 7050h          ; room 40 (the roof floor)
```

with `SY` always `10h`. Nothing in `gfx/`, no label to grep, and the routine that draws it is called
*"Erase"*. Recovering it means knowing that `TileToVramAdd` (`Banks0123.asm:2687`) stages the room
tileset in page 1 as a 32-wide grid (tile `A` at `x=(A&1Fh)*8, y=(A>>5)*8`) and inverting those
coordinates back into tile numbers `46h`/`47h` and `4Ah`/`4Eh`.

**The lesson:** the audit's discovery method is grep-by-name over routine and graphic labels. An
asset addressed by raw VRAM coordinates has no name to find. Any `VDP_Copy_*` whose source is *not*
a save-background buffer is authored content and must be decoded.

---

## Failure mode 2 — "documented divergence" that was never documented

`CLAUDE.md` sets the rule: a divergence is acceptable only when the ROM logic genuinely cannot be
reproduced, and it must then get (1) a call-site comment, (2) a row in
`faithfulness-divergences.md`, (3) a note in the change's tasks. **Unintentional gaps are bugs, not
divergences.**

The escape hatch was used without step (2). Counted across `web/game.js` and `Tools/*.mjs`:

- **24 comment lines** claim an approximation or divergence;
- **`faithfulness-divergences.md` has 11 substantive rows.**

So roughly **13 in-code claims have no index row** — several of them saying the words "documented
divergence" while being documented nowhere.

That is precisely how **#131** happened. `Tools/export-actors.mjs` said:

> the spawner's running-dog-from-the-edge entry + the `NumBasementDogs` cross-room carry-over count
> are approximated by a placed dog (documented divergence)

It was not in the index — and it was not a divergence. `ID_SPAWN_DOG` is an invisible spawner with
`COLLISION_CFG = 0`; exporting it as a placed dog put a phantom dog inside a wall in several
basement rooms. A reproducible behaviour had been written off as an accepted compromise, in a
comment, where nothing would ever re-examine it.

**The lesson:** an unregistered approximation is a *bug that has been talked out of being filed*.
The index is the only thing that forces a second look.

---

## Failure mode 3 — port abstractions the ROM has no counterpart for

Found when the #129 fix shipped, was reported still broken, was fixed properly, and *then* exposed a
third bug in the same area. All three trace to one thing.

**The ROM keeps ONE collision map and mutates it.** `DrawWall` stamps a wall's tiles in;
`RestoreSavedTiles` writes the saved background back when it breaks. "Does this pixel block?" is a
single lookup, always.

**The port keeps the room map immutable and layers predicates over it** — four of them:
`closedWallSolid`, `closedDoorBlocking`, `doorBlockRect`, `inOpenDoor`, consulted in a particular
order (`normalControl` asks `closedDoorBlocking` *before* `blocked`). Four places to state one fact.
Every bug in this area is a disagreement between them:

| Bug | Disagreement |
|---|---|
| #129, first fix | the per-cell mask went into `closedWallSolid`; `normalControl` checks `closedDoorBlocking` first, which used the whole rect via a `doorBlockRect` exception written for room 165 only. Room 165 worked, room 59 did not. |
| broken-wall stubs | `inOpenDoor` blanket-opens an open door's rect — right for doorWAYS drawn over solid tiles, wrong for a broken wall, where the ROM restores the background. Room 59's block is open only in tile rows 8-11; Snake walked into the stubs at rows 4-7 and 12-16. |

**Why no audit could have found it.** Both sweeps so far run **ROM → port**: *for each ROM routine,
is it ported?* `inOpenDoor` is not a ROM routine. The ROM has no concept of "an open door's
rectangle is passable" — there is nothing in the disassembly to diff it against. A complete
ROM-side audit scores 100% and still misses this entirely.

The missing question runs the other way: **this port function has no ROM counterpart — what is it
standing in for, and is that stand-in faithful?** Port-invented abstractions are exactly where
divergence hides, because there is no source to check them against. Tracked as **#137**.

### Collision under open doors (#138, found 2026-12)

`rebuildCollision` cleared the whole door block for every open door. The ROM only does that for a door opened
during the visit (`SetDoorOpen`); one that starts open is skipped by `DrawDoors`, so Snake could walk through
the side walls of every parked lorry (rooms 5, 7, 9, 64, 65, 104). **Why it escaped:** the first investigation
checked the exported collision map, which is right, and not the derived map that movement reads. The new checks
walk Snake at each lorry, compare the derived map with the exported one in every room with only open doors, and
flood-fill all doorways to prove none is sealed. #17 was the same class: an invented solid rect at the invisible
elevator exit made its door open 7 px early.

### And a testing lesson

The first #129 fix passed every assertion in the suite while the game was unchanged, because the
tests asserted the *predicates* (`freeAt`, `touchDoor`, `closedWallSolid`) rather than the
behaviour. A test that drives `normalControl` — hold a direction, step until Snake stops — would
have failed immediately. Movement-driven assertions are now in `doors.headless.mjs`; one of them
promptly caught `capture.headless.mjs` silently running with `doorGfx = {}`, testing the
stale-asset fallback rather than the real masks.

**Rule:** assert the behaviour a player would observe, not the helper that implements it.

**Same lesson, #100 (guard timers at 2x speed):** the fix shipped without a test that could fail. The
sleepy timers had none, and the #39 look-pause test advanced `tickCounter` by 2, so it only visited
the even ticks the fix lets through and passed with or without it. `alarm.headless.mjs` now steps
every tick and asserts the durations; removing any of the three gates fails it. **Rule:** a test for
an iteration gate must also step the ticks the gate is meant to skip.

**Found alongside it, the first awake span:** `InitGuard2` seeds `AwakeTime` with 5 or 40h, but the port
used the 0C0h from `GuardSleeping` for both. The #100 audit row compared the timers' *rate* and cited
only `guard.asm`; the initial seed is in `Banks0123.asm` (failure mode 1 again). **Rule:** when auditing
a timer, grep the field for *every* write (`ld (ix+ACTOR.AwakeTime)`), not only its decrement.

### 2026-12 code review: hand-sized hit boxes (same failure mode)

A port-wide review grepped every `Math.abs(… - snake.x/y) < N` test and looked each actor up in
`ActorsShapeTouch` → `ImpactAreasInfo` (`data/shapes.asm`). Five predicates had no ROM row behind
them; they were sized by eye:

| Port predicate | Was | ROM shape (offY, distY, offX, distX) |
|---|---|---|
| `hitsSnake` — every enemy bullet | ±7 X, −30..+2 Y, bullet dismissed on hit | shape 9 `(0,8,0,0Ch)`; 2Bh shotgunner `0Fh (0,18h,0,18h)`; never dismissed on touch |
| desert air shell (0Ch) | 20 × 20 | `0Fh (0,18h,0,18h)` |
| Fire Trooper flame (25h) | 8 × 8 | `9 (0,8,0,0Ch)` |
| mid-boss body contact (tank/dozer/Arnold/FT) | one shared 12 × 16 | `0Dh`, `0Ch`, `08h`, `13h` — four different boxes, two with Y offsets |
| fake Madnar trap trigger (37h) | 16 × 16 centred | `18h (F8h,10h,0,10h)` — 8px above the feet |
| tank cannon shell (17h) | burst + explosion when it reached Snake's Y, 20 × 20 | `DummyLogic2`: just falls; shape `0Fh`; no burst |

**Why nothing caught it:** the coverage sweep runs ROM → port, and `ChkTouchEnemy`/`ChkArea` *are*
ported (for guards), so the routine scores `done`; the per-actor call sites that re-implemented the
test inline with a literal box are not routines and are diffed against nothing. The suites asserted
"a bullet at Snake's position hurts", which both the right and the wrong box satisfy.

**Check added:** boundary assertions (one pixel inside / one outside each ROM box, plus a
head-height miss) in `hud.headless.mjs`, `midbosses.headless.mjs` and `madnar.headless.mjs`.
**Grep to re-run:** `grep -nE "Math\.abs\(.*snake\.[xy]\) < [0-9]" web/game.js` — every hit
should cite its `ActorsShapeTouch` row.

---

## Failure mode 4 — browser-lifecycle behaviour is outside every harness

**The escape (#148):** hiding the browser tab freezes the game (the browser stops
`requestAnimationFrame`) but the music kept playing — WebAudio is not tied to the frame loop, so
the looping `AudioBufferSourceNode`s sailed on over the frozen world. User-reported.

**Why nothing caught it:** every headless suite drives `update()`/`draw()` directly inside a
`node:vm` sandbox with `requestAnimationFrame: () => 0` and no real event loop — the
*browser-imposed* coupling between rAF, page visibility, and WebAudio simply does not exist in the
harness, and no ROM-side audit can flag it because the MSX has no equivalent (a cartridge cannot
lose its screen). This is the same structural shape as failure mode 3: behaviour with **no ROM
counterpart** is invisible to ROM→port sweeps — but here the counterpart-less side is the browser
platform itself, not a port abstraction.

**The fix + the check:** the `visibilitychange` handler suspends/resumes the whole `AudioContext`
in step with the frozen loop; `hud.headless.mjs` now captures `document` listeners (`__D`) and
asserts the suspend-on-hidden / resume-on-visible transitions (3 checks).

**Standing cause:** any place the port touches a browser lifecycle boundary deserves the same
question — what happens when the tab hides, the window blurs, or the context suspends? Known
handled: stuck-key clearing on blur/hidden (the earlier user report), audio suspend (#148).
Worth a look when touched next: the bug-report `MediaRecorder` pair across a long hidden spell,
and `AudioContext` interruptions on OS-level focus loss (laptop lid, mobile).

---

## Failure mode 5 — ROM iteration counts ported as tick counts

**The escape:** a punch locked control for 8 ticks; the original locks it for 16 frames. Found by
the first differential trace (openMSX recording, 2026-12-16): `PlayerControlMod` = 1 for exactly 16
frames per punch in the ROM, 8 in the port.

**Why nothing caught it:** `chkPunch` sets `PunchCnt` to 8 and `PunchLogic2` decrements it once per
ROM *iteration* (2 frames), but the port's `punchControl` runs every 60Hz tick, so copying the 8
halved the duration. The #51 test asserted `PUNCH_TICKS === 8`, i.e. it checked the constant was
copied from the `.asm`, not that the lock lasts as long as the ROM's — a "test asserts the helper"
case (#129) in a new costume. Every unit check agreed with the source; only a timing measurement
against the real game could disagree.

**The fix + the check:** `PUNCH_TICKS = 16`, and the punch-door check (`ChkDoors`) runs on iteration
boundaries so a punch still costs a breakable wall 8 life. `touch.headless.mjs` asserts 16 ticks.
The differential trace (`docs/tools/differential-trace.md`) is now the check for this whole class.

**Standing cause:** any counter the ROM decrements once per iteration but the port decrements on a
per-tick path. `DamageDelayTimer` was the next suspect and was one: `PlayModeLogic` decrements it in the
same pass that runs the punch counter, so its 20h is 64 ticks, not 32. Fixed in 0.11.11;
`touch.headless.mjs` times it through the real `update()`. Still **unmeasured**: the rate of `DeadLogic`
(`DeadTimer` 80h, ported as 128 ticks) and `EndingLogic` (ported as one iteration per tick). Both are light
enough to fit in one frame, but only a recording can prove it.

A sweep of the remaining counters in 0.11.12 found five more, all "fixed" earlier by copying the ROM number:
patrol walk frames (#58), the "!" sign (#57), the Zzz sign (#15), the punch stun and Snake's walk cycle.
`regressions.headless.mjs` times each of them by stepping the real update functions.
Poison (#29) was a sixth: it had been halved to keep its 2:1 ratio with the hit-protection timer, when that
timer was the wrong one. **Rule:** a ratio between two values proves nothing about either of them.

---

### 2026-12: tests that agreed with the port instead of the data

- **Sentinel facings.** Every sentinel looked the wrong way. The disassembly's `; 1=Up, 2=Down...` comment
  on `ACTOR.Direction` is wrong for guards (`idxSprites` 8 = GuardUp, `ChkSeePlayer2` jumps from 0), and
  the #123 fix had already found that for patrol guards without checking the sentinels. The roof test only
  asserted that the facing *changed*. It now names the facings expected from the path bytes. **Rule:** when
  an encoding turns out different from its comment, grep every other reader of that field.
- **Telescope actors (#87).** The suite replaced `binocSnapshot` with a stub, so nothing noticed that the
  real one only collected guards. It now peeks room 5's real neighbours with the real `actors.json`.
- **Door colours (#141).** Every door PNG was rendered with room 0's palette. The exporter was only ever
  compared with itself, and the reference screenshots in `room_images/` show rooms with their doors open, so
  no comparison contained a door. `art.headless.mjs` now checks the pixels of each variant against
  `palettes.asm`. **Rule:** an export that depends on a palette must say which rooms it is valid for.
- **Ending and death poses (#143, #145).** Both issues were filed as "missing art", so the *sequence* was
  never compared: the death spin came after the lean, and Snake ran left instead of towards the camera. The
  ending test only checked the order of the texts. Both are now asserted per counter value.
- **Zzz sign and lift exit (#149, #151).** Both had a passing test that repeated the port's own reading: the #15
  test applied 23h to the sprite top without the sign's shared offsets (`SprOffsets19`), and the #17 test
  demanded a sound from a door that `AddDoorsData` loads open. The routine that uses the value was read, not the
  one that sets it up. The tests now derive from the offset tables and drive every lift exit. **Rule:** before
  asserting a position or a door event, read the data loader too.
- **Sprite line, walk start, "!" and room loading (0.13.0).** Found with a video of the original. The sprite line and
  the loading time are not in the `.asm` at all (VDP and Z80 behaviour), so reading code could not reveal them; the
  27-frame room freeze had been noted in `differential-trace.md` but had no row in the divergence index. The walk
  start and the single sign are in the `.asm`, but the tests asserted the port: a sign per guard (#57, #110), and
  a red alert on touching a camera. **Rule:** `render.headless` now records where a blit really lands, and a
  "known divergence" in any doc needs a row in the index.
- **Boss fights (0.13.1).** Found with the same video. Big Boss: a registered divergence hid a port bug. We blamed the ROM
  for getting stuck, but the port had stored the facing in the movement direction; the row stopped anyone from looking
  again. Bulldozer: the tests set `phase` and `timer` by hand and never compared a position, and the explosion offset had
  no assertion. Bullets, KO flag and shot explosions: the old checks asserted the port's own values (speed per tick, flag
  at the end). Now: `hindd`, `midbosses`, `metalgear` and `render.headless.mjs` assert positions measured in the video.
  Colours: the guards got their room palette, but the two other sheets baked with the same stand-in green did not, and no
  test looked at colours. `render.headless` now checks the palette of both.
  Before registering a divergence that "fixes" the ROM, simulate the ROM code literally first.
- **Door speed (0.13.0).** #105 took the number of lines from `EraseDoorDat` and used it as ticks: failure mode 5
  again, and `doors.headless` asserted that same number. The sweep for this mode covered actor timers, not doors.
  Guards turned on arrival instead of one pixel past the point (`ChkReachPoint`): #39 read what happens at a path
  point, not the test that decides when it is reached.
  The tank's tracks and the Arnolds' legs were drawn from the animation counter alone; the tests checked their
  movement and never their frames.
- **Sprite anchors (0.12.2).** The exporter wrote a hand-typed `"anchorY": 30` for five actors, while the ROM
  positions each through `idxSprOffsets` (27 or 32). The #149 test had even used that anchor as its reference.
  Nothing compared an anchor with the ROM table; Snake's was right because it is computed. The tests now assert
  the offsets of every actor that was wrong. **Rule:** an anchor in an exporter cites its `SprOffsets` row.
- **Lift walls (#150).** The lift tests only walked on floors that exist, so nothing noticed that
  `elevatorControl` never tested collision. The test now walks right at all three heights in all 11 lift rooms.
- **Demo abort (#10).** The suite only let demos run to their end. It now aborts one mid-text.

---

### 2026-12: hit-box rows, copied by hand into the game and into its tests

Found by replaying a recorded playthrough in our game (0.13.2). `ActorsShapeTouch` holds the 0-based row of
`ImpactAreasInfo` (`ChkTouchEnemy2` does `inc a`, `GetShapeInfo` takes it off again). Each actor's row was looked up by hand,
and read as 1-based for all enemy bullets, the shells, the flames and most bosses. Why did nothing catch it? The tests held the
same hand-made numbers, so they agreed with the mistake. The boxes for Snake's shots had the same weakness: the Bulldozer had no
explosion box of its own (20 px instead of 24), and the dogs used the guard's.

Fix: one function per table (`touchShape`, `shotBoxes`) over the full tables. `shots.headless.mjs` parses `data/shapes.asm`
and compares all four tables when the sibling repo is present; real shots test the result everywhere.

### 2026-12: a comment that swallowed code

0.12.2 put a `//` comment in the middle of the jetpack guard's object line, so `vx`, `vy`, `anim` and `life: 2` became part of
the comment. `life` was `undefined`, a hit made it `NaN`, and he could not be killed in rooms 44, 48, 89 and 92. The roof suite
missed it because it used room 40's guard (built on another line) and set `life = 0` itself. Fix: a test builds the guard through
`buildJetpacks` and shoots him down with a real bullet.

### 2026-12: colours taken from the boot palette

The exporters used the boot values for palette slots 7 and 10, and a comment even gave the reason ("MSX2 default for untouched
slots"). `SnakePal` sets both. The palette document listed the layers without `SnakePal`, so the exporters followed the document.
`art.headless.mjs` now checks the exact colours of the icons, shots, guards, prisoners and Big Boss.

### 2026-12: what a side-by-side replay finds

The text window's waiting time, its size and its place behind the sprites were wrong for months while its suite passed. That suite
tested the window's own state; none of it looked at the time a player waits or at what is drawn in front. Playing the recorded
moves in the real game and subtracting the pictures showed all of it within minutes.

### 2026-12: four differences the comparison video showed at once (0.13.3)

- **Shotgun blasts through crates.** `ShotGunnerShot` ends with `ChkTileCollision`; the port had only its animation. The tests
  checked how he fires, not where the blast stops. Fix: a check against every row of the `EnemiesLogic` table: which enemy shots
  test tiles (`BulletLogic` 2Fh and 3Bh, `ShotGunnerShot` 2Bh) and which do not (`DummyLogic2` 3Ah, 3Dh). That also found the
  sideways bullets and the lorry shooters the wrong way round; the lorry shooters even had the right type in their comment.
- **One tile buffer.** #137 made movement read one live collision map, but shots, dogs and the sight of guards kept reading the
  room's starting map, so intact breakable walls were air to them. Fix: `liveSolid()` for all of them.
- **Invisible boomerangs.** `drawDuck` returned early without a duck and drew the boomerangs after that line. The tests ran the
  logic of the boomerangs only. Fix: a drawing test without him. No other draw function hides separate actors this way.
- **The countdown.** Y came from the CALL sign, X too (120), although the ROM has its own word, 70C1h. The ending used the
  coordinates of the ERASE rectangle (70C0h). Neither had a position test, which CLAUDE.md requires. Fix: one function, two tests.
- **Speed.** Iteration counts were right, but not their length: a step takes 3 frames in the Fire Trooper's room. Code reading
  cannot show that; only the video does.

### 2026-12: the roof and the flying guards (0.13.4)

Found by replaying 37:41-39:07 of the recorded playthrough.

| Bug | Why the checks missed it | Check added |
|---|---|---|
| Game loop threw when a bullet killed Snake with more bullets in the air | `updateBullets` walks `bullets` while `enterDead` empties it; every damage test used ONE bullet | `shots`: death with 2 and 4 bullets in the air |
| Shot-down jetpack guards did not spend `NumRespawnGuards` | `DecRespawnGuards` lives in `Banks0123.asm` and was ported into `killGuard` only; jetpacks have their own list and death path | `roof`: the limit after killing ids 15h and 14h |
| Jetpack guards always faced down | a code comment said so ("faces down throughout") with no divergence row, and the position test read only x and y, not the picture | `regressions`: picture per direction; `roof`: direction per Snake position |
| Switch guard present when coming from room 160 | the tests enter room 40 with one previous room only | `roof`: room 40 from 160 |
| Fade not restarted per switch, driven by the global tick | the ramp test set BRIGHT, DELTA and the tick by hand, so it could not see that nothing else set them | `roof`: first colours after the real creation; `hazards` no longer sets them per step |
| Door did not flash; shadow black | the stencil covers the room picture and doors are drawn separately; `shadow.png` has no exporter and no colour check | `roof`: door recolour; `art`: shadow pixels = RoomPalette8 slot 9 |

### 2026-12: actors never left the room (0.13.5)

- **What:** `ChkActorExitRoom` (`Banks0123.asm:12909`) dismisses EVERY actor past X 7..254, Y 0..192. The port had it for bullets
  only. Flying guards came back, chasing guards stopped at the edge, dogs ran on unseen.
- **Why not caught:** it is one line in the general loop (`EnemiesLogic3`), not in any actor's own file, and the port has no such
  loop: each list has its own tick function. 0.13.x ported the rule for bullets without asking which other lists need it.
  The 0.13.4 replay did show too many guards; that was put down to chance instead of being counted.
- **Check added:** `roof`: steps until a flying guard is gone (61 from the right, 197 from the left; the video agrees), no kill
  counted, and nobody new after six kills. `alarm`: a guard leaves on each of the four sides, and a dog leaves.
- **Rule:** when a routine of the general actor loop is ported, go through all lists: guards, jetpacks, dogs, scorpions, bosses, bullets.
  Scorpions turn back before the edge (`ChkScorpionLimits`), so they need nothing.

### 2026-12: sweep of the shared enemy rules (0.13.6 and later)

After three bugs in a row from the general actor loop, every shared rule in `Banks0123.asm` and `logic/{damagetoenemy,punchenemy,
touchenemy}.asm` was laid next to every actor id (life, three hit boxes, touch damage, death type, damage per weapon).

- **Guard types (#153, #154).** The port kept a guard's type as loose flags (`alert`, `redalert`, `respawnKill`) and gave everybody
  the id SLOW, so each rule that asks for the id had its own approximation. Nobody saw it because the tests set those flags
  by hand (`ag.redalert = true`) and never asked how a guard gets them. Fix: guards carry the ROM id, `transformAlertGuard` changes
  it, and the rules read it. Check: `alarm` builds real rooms and lets the alarm go off.
- **Punches and drops (#155, #156).** The rules were ported from the routine that does the hitting, without the list and the filter
  in front of it (`PunchEnemies`, `ChkDropItem`). All tests used one guard, always of the type for which the port was right.
  Check: `items`, one case per type and three guards at once.
- **Jump back at the end of an alarm (#159).** Port-invented, with a test (#110) that demanded it. `StopAlert` was never read next to it.
- **Shots (#157, #158).** Each new target was added to a hand-made list in `shotTargetsAll`; nothing compared that list with
  the hit box tables, where every id with a box is a target. Check: `shots`, two guards in one shot, and one case per actor
  that had been left out.
- **Cameras (#160).** A comment cited `ActorTouchDamage[ID_CAMERA-1] = 0x10`; that is the next entry (land mine), the table says 0.
  The number was typed in by hand while `actorTouchDmg(id)` existed. Check: `lasers` reads the table and touches a real camera.
- **Snake's control (#161).** Three conditions in `NormalCtrl` were ported from their comment ("too many shots", "pushed back by the
  air") instead of from what the code tests. Check: `roof` and `shots` drive `normalControl` with keys held.
- **Metal Gear's explosion (#162).** `IdsKillLogic` sends every dead actor to one of eight routines. The tank, the bulldozer and the
  Hind were compared with theirs, Metal Gear was not, because it "dies" in the bomb code and not in an actor of its own. The
  test asserted the end state only. Check: `metalgear` steps through all 35 iterations, `render` asserts the sprites.
  Along the way: Snake's sheet used colour levels read off a screenshot (`{6, 32, 72, 104, ...}`), so his black was (6,6,6) and did not
  flash along. Check: `render` reads snake.png and allows only colours of the MSX2 scale.
- **Pause and shell whistle (#163).** Both stood in `sound-audit-notes.md` as gaps, without an issue and without a row in the
  divergence index: a third list nobody goes through. The two were compared again by listing every `SetSoundEntry` in the
  original; no other sound is missing. Check: `render` (pause), and the list in that document has no open rows left.
- **Areas that end the alarm (#164).** `SetAreaMusic5` writes AlertMode. By its name it is a music routine, and only its music
  half and its transmitter half had been ported; the branch that writes 0 was described in our own comment as "exempts".
  `capture` even asserted an alarm in room 164, where the original ends it. Check: `alarm` walks rooms of each kind.
- **Speed of the title and the radio, shots after a menu (#165).** "One iteration is two ticks" was applied everywhere, though it
  only holds while playing: light screens finish within one tick. `title` forced `tickCounter` to an even value before every
  step, so it could not see the speed. `RenderScreen` was read as drawing only; it also empties `PlayerShotsList`.
  Check: `title` and `radio` count real ticks, `render` closes a menu with bombs planted.
  The weapon menu's icon offset and dash were found by putting its picture next to the video: `menu` tested slots, not icons.
- **Order of play, and some 60 rules, found by playing the original (#166).** Every routine had been read and most were ported
  right, yet nearly every room differed within 300 steps. Mechanism: reading compares one routine at a time. It does not show the
  ORDER of routines in an iteration, what a register still holds from the caller (`ld b,1` overwritten by `DecrementLife_4`,
  register A in `ListenShotsChkTouch`), return addresses thrown away (`DrawAlertSign`), 8-bit wrap-around, or places and sprites
  that are not given back. Our suites could not show it either: 26 of 32 asserted our own reading and had to be corrected.
  Check: `Tools/z80` runs the real code; `web/original.headless.mjs` replays 220 rooms against a recording of it on every push.
- **Menus, telescope, walls, alarms (#167, v0.14.1).** Why not caught: the first comparison only WALKED. It pressed no menu key, seldom
  reached a door, and always began without an alarm, so 600 routines of the original never ran (`Msx.seen`). 13 differences were behind
  them, most in what a screen leaves behind (`TargetSpr`, `ControlHoldWait`, the size of a pitfall, the alarm after the telescope).
  Check: `--menus`, `--exits` and `--story`, also in the recording: 426 scenes, 150,743 steps. Look at what never ran, not only at
  what is the same.
- **Metal Gear, gate guard, parachute, stunned guards (#168, v0.14.2).** Why not caught: keys at random never lay 16 bombs in the right
  order, jump from the roof or reach the gate in uniform, so Big Boss, bombs on walls, the parachute and the ladders never ran beside
  the original. Our own suite even asserted that the gate guard was gone after "Come in", and it called `forceOpenDoor` where the
  original only sets a byte for later visits.
  Check: `--hunt` (a bot with a goal) and `--missions` (63 places in the story), in the recording too: 527 scenes, 269,717 steps.
- **A new game kept the last one (#169, v0.14.3).** Why not caught: every suite and every comparison starts from a fresh page or sets its
  own state, so nothing ever started a SECOND game. `ClearGameVars` was read as "a clean slate for the demo" and ported as nine
  assignments there; `startIntro` had none. A demo that found the card already taken gave it away. The checkpoint had the same
  shape: a hand-written list, where the original copies whole blocks of memory.
  Check: `title` dirties everything and starts a game; `checkpoints` changes every stored value and wants it back;
  `Tools/z80/screens.mjs` plays title, demos, intro, continue and ending beside the original (11,600 steps are in the recording).
- **A flag that nothing set (#169, v0.14.3).** `card7Taken` was only read, stored and restored, so the Arnolds came back after card 7. In
  the original it is card 7's own byte in `ItemsTaken`. Why not caught: `enterPort` in `compare.mjs` and the `midbosses` suite set the flag
  by hand, so the harness did the game's work. Comparing `ItemsTaken` after a password showed it.
  Check: `checkpoints` wants every stored yes/no flag to be set somewhere in the game itself; `midbosses` takes the card.
- **Right state, wrong picture (#170, v0.15.0).** About 1 picture in 9 differed: doors that left out lines instead of drawing black
  ones (`EraseDoor*`), our own drawing order instead of sprite numbers, figures behind a text, wading guards, bursting shells, colours.
  Why not caught: the comparison read positions and counters only, and `render` checks what somebody thought of asserting. Some gaps
  stood in code comments ("not drawn", "approximated") without a row in the divergences, so nobody looked again.
  Check: `Tools/z80/pictures.mjs` lays the video memory of the original over our canvas; `render` has a number for each thing found.
- **SAVE opened a menu (#170, v0.15.0).** The letters typed while paused also reached the listeners for the item menu (E) and the radio
  (R). Why not caught: the suites called `chkPasswords()` with a filled buffer, or `saveGame()` itself, never the keys; the comparison has
  no keyboard events of ours at all. It came out when the site had to explain saving and the steps were tried in a browser.
  Check: `checkpoints` types SAVE, LOAD and INTRUDER through every keydown listener in the order of the page.
- **Not covered by that:** sound, saving on tape, the pictures of title, menus and radio, and the real length of an iteration.

## Failure mode 6 — a suite that depends on files only the developer's machine has

The `tests` action failed on v0.11.6 while all 30 suites passed locally.

**Why didn't we catch this?** `web/trace.headless.mjs` was the first suite to read the sibling
disassembly, and it had only been run on a machine that has it; the workflow checked out this repo
alone. Behind that sat a second dependency the CI error did not show: `MetalGear.lst` is an
untracked build product, so even a fresh clone of the disassembly repo fails the suite.

**Fix applied:** `.github/workflows/test.yml` checks out `southernsun/MetalGear` and sets
`MG_ROM_DIR`. The suite stores the 14 assembled addresses (`LISTED`) and always checks
`Variables.asm` against them; a local listing, when present, is checked against the same table.

**Check:** before pushing a suite that reads the disassembly, run it against a fresh clone, not the
working copy: `MG_ROM_DIR=<fresh clone> node Tools/test.mjs`.

---

## Failure mode 7 — a feature that depends on a credential with an expiry date

The **B** bug report stopped working when the GitHub token behind `/report` expired (reported 2026-12-29).

**Why we did not catch it:** the expiry date lived only in GitHub and on the server, and no suite covered
submitting a report, so the code stayed green while every report failed.

**Prevention:** v0.12.0 removed the credential and the endpoint; the browser opens a prefilled GitHub issue
instead. `web/regressions.headless.mjs` drives `submitBugReport` and asserts the issue URL, the saved clip,
the URL length limit, and that nothing is sent to a server.

## The sweep, run

Action 4 below, carried out. The ROM dispatches every actor death through `KillActor` →
`IdsKillLogic` (a nibble per actor id) → one of **8 kill logics**, covering all 66 actor slots.
Each was read and diffed against the port:

| # | Kill logic | Actors | Result |
|---|---|---|---|
| 0 | `DismissActor0` | 28 (bullets, gas, pitfalls, spawners, …) | plain removal — ok |
| 1 | `KillEnemy` | 22 (guards, dogs, bosses, …) | Big Boss opens the ladders' door (`DoorOpenArray+6Ah`) — **ported** (`forceOpenDoor(107)`) |
| 2 | `KillPrisoner2` | Ellen, Grey Fox, Madnar | `DowngradeRank` — **ported** |
| 3 | `KillPrisoner` | Prisoner1, Prisoner6 | `DowngradeRank` ported; **Jennifer's brother path missing → #134** |
| 4 | `KillJetpack` | 3 jetpack ids | 3-frame explosion then dismiss — **missing → #136** |
| 5 | `ExplosionAnim` | Camera, Land mine, Laser camera | **cameras aren't damageable at all → #135** |
| 6 | `BossDefeatedLogic` | Tank, Metal Gear, Bulldozer, Hind D | countdown, door 62h, SFX 53h, wreck tiles — **ported** |
| 7 | `EraseBitmapActor` | Power switch | **was missing → #132, fixed** |

Below that sits the `DismissActor3..9` drop chain, also checked: Arnold → CARD7 at (48,48),
Coward Duck → CARD8 at (56,112), last Silencer → suppressor at (98,36), plus the Fire Trooper /
Shot Gunner / MGK / Bulldozer / Big Boss status flags and their area-music restore — all present.

**Yield: 3 new issues (#134, #135, #136) from 8 kill logics.** The method works because the
dispatch table is an exhaustive list — every actor is in it exactly once, so nothing can be
"not thought of". Contrast the grep-by-name approach that missed #132.

## Our browser gives back what we draw, not every browser does (2026-12-30, #180)

Some pixels of the prisoners in rooms 146 and 148 were green on another computer.

**Why we didn't catch this.** Guards and prisoners are stored in green and coloured per room by reading the picture back from a canvas and looking for
one exact colour. Some browsers and extensions change a few of those values against tracking; those pixels were skipped. Our tests and browser
checks never add such noise. From the words "green pixels" we first blamed old files (#179, a real weakness, but not this one): with old files
the whole prisoner is green. The clip showed single pixels.

**What we did.** Colours are compared with some room, in one function. `regressions.headless.mjs` recolours real pictures with noise and
without and compares them. Lesson: ask for a picture before explaining one.

## Every check starts with fresh files, a player does not (2026-12-30, #179)

Found while looking for green pixels on another computer (which turned out to be #180): a browser can mix files of two versions.

**Why we didn't catch this.** The game itself was right: 1,800 pictures of room 146 are the same as the original, and going there from 223 other rooms
changes nothing. But our tests read the files from disk, and the browser checks use a new, empty browser. A returning player may still have
files of an older version: `guard-palettes.json` from before 0.13.2 has no colours for 97 rooms, and without them the green in which the figures
are stored stays, without any warning.

**What we did.** Every file is asked for by version, so old and new cannot mix. `hud.headless.mjs` checks the loaders and the script tags.
A report of wrong colours that we cannot repeat: first ask for the version at the bottom of the page.

## The pictures were checked, the sound after them was not (2026-12-30, #178)

After P and the window with the saved games, the sound stayed off for good; after typing SAVE or LOAD the music did not come back.

**Why we didn't catch this.** Two pauses share one flag: P puts the music away in the driver, the window stops the audio itself. Each was tested
alone. The tests of the window looked at `paused` and `savesOpen`, and the browser check of the sound never opened the window during a pause.

**What we did.** Closing the window now has one way out, which always gives everything back. `checkpoints.headless.mjs` checks the order of
sound off, music back and sound on for each way in: `[`, P and then `[`, and typing LOAD.

## Only the allowed was tested, never the forbidden (2026-12-30, #175, #176, #177)

The user could pause the start screen, and F5 did not reload the page.

**Why we didn't catch this.** Pause was tested where it works (in play) and where one earlier issue forbade it (ladders, room 204). The rule
in `togglePause` said "not when in play on the ladders", so every other state fell through as allowed. The comparison steps the game itself
and has no keyboard listeners, so it cannot see a key that does too much. The F-keys were chosen on purpose, and a test even asserted them;
nobody asked what the browser needs them for. The two pictures of #177 did show up in `pictures.mjs --menus`, in a list of 123 that we took
for the loading moment of a menu.

**What we did.** `checkpoints.headless.mjs` now goes through every game state: F1-F12 may do nothing and may not be kept from the browser, and
pausing may work in play only. Rules like these are written as "only in", not as "not in". #177 has tests for the tile on the right and for
the sign after a menu and after the radio. Lesson: the comment in the disassembly is not the code (the "left tile" was the right one).

## The comparison had an edge (2026-12-30, #172)

A player saw Snake lie still under water in the opening scene, and once stand upright there. v0.15.0 had caused it, one day after 7,000
pictures had been compared.

- **Why didn't we catch it?** `pictures.mjs` compared only scenes that start in play; `screens.mjs` did run the opening, but compared the
  state, and the figure of Snake is not in the state. Moving `AnimatePlayer` into `normalControl` broke its other caller
  (`IntroSceneControls`), and nothing drew the opening. The upright Snake was a leftover of the last game: `clearGameVars` is tested with
  the values of a checkpoint, and the figure is not one of them.
- **What the same check found once it covered the edge:** GEAR 8 lines too high (the exporter was right, the empty 8 lines above it on page
  1 were not known), the red of the radio (exported on `DefaultPalette`, not on the live `PalMenuWeapon`), four things one step early.
- **Now:** pictures of the logo, title, demos, opening, menus and radio are compared too, and 680 of them are checked on every push
  (`web/original.headless.mjs`). `title.headless.mjs` starts its game with a leftover figure.
- **Rule:** when code moves into one caller, look for the other callers of the ROM routine (`grep AnimatePlayer`, `SetPlayerSpr_`).

### All sound was an octave too low (#173), and some sounds did not exist (#174)

- **Why it was not caught:** the sound files came from our own player, and nobody ever held them against the original. The player's chip had
  one wrong number (clock / 16 for clock / 8), every file went through it, so all of them agreed with each other. The audit of sounds
  (`audit-sound.mjs`) reads tables: it knows which music belongs to a room, not what is heard or when. And the comparison with the original
  said "sound: not compared", which we wrote down and left.
- **Evidence:** in three places of a video of the original the pitch is 0.0 semitones from what the original code asks of the chip, and 12
  above our file. 82 of 220 rooms asked for a different sound than the original within 300 steps.
- **Port-invented:** the sound of an arriving reinforcement. There is no such request in the ROM, so no sweep from ROM to port could find it.
- **Now:** `sound.headless.mjs` checks the driver against a recording of the original and the chip against its data sheet; every step of
  `original.headless.mjs` includes the sounds that were asked for; `run.mjs` and `screens.mjs` report a different sound like any other difference.
- **Rule:** "not compared yet" in a document is an open bug. An exporter needs one check against something that is not ours.

## A fixed colour where the original keeps the last one (#181, v0.19.4)

- **The parachute was blue.** Sprite colour 13 is set per area and room 204 leaves it alone, so the parachute has the colour of the
  roof. Our exporter baked the colour the radio leaves behind. Why not caught: the picture comparison enters every room on its own,
  and the run beside the original compared the place of the parachute, not its colour.
- **Rule:** a colour that a room does not set comes from the room before. Compare such rooms after walking in, not only from a cold start.

- **The end of the ending (#182, v0.19.4).** The countdown stayed on screen and the explosion came back. Why not caught: the test of the
  ending started it by itself, without the countdown that is always running by then, and stopped at the radio. **Rule:** test a scene
  in the state the game reaches it in, and up to its last picture.

- **Dr. Madnar vanished (#183, v0.19.5).** Found before Ellen was free he was marked as rescued and never came back; the game could no
  longer be finished without knowing the bomb order. Why not caught: the test asked the helper which text belongs to him, not whether
  he is there on the second visit, and the test of room 193 asserted our own reading ("one rescue empties the room").
  **Rule:** for everyone who says "come back later", test the coming back.

## Actions

| # | Action | State |
|---|---|---|
| 1 | Report the main-bank gap in `rom-coverage.md` instead of omitting it | **done** |
| 2 | Decode + port `DrawDestroyPowSw` | **done** (#132) |
| 3 | Triage all 13 unregistered approximation claims — each is either a bug to file or a row to add | tracked in **#133** |
| 4 | When auditing an actor, read its `Banks0123.asm` death/removal path, not just its `logic/actors/` file | **done — see above** |
| 5 | Treat any `VDP_Copy_*` from a non-save-buffer source as authored art to decode | convention |
| 6 | Audit port-invented abstractions (no ROM counterpart) — collision predicates first | tracked in **#137** |
| 7 | Assert observable behaviour (drive `normalControl`), not the helper predicates | **done** for doors/walls |

### Checks worth running again

```sh
# routines in the main bank never mentioned in the port
node Tools/coverage/coverage.mjs          # prints the blind-spot section

# in-code approximation claims vs the canonical index
grep -nE '(approximat|divergence|simplif|not decoded|placeholder|stand-in)' web/game.js Tools/*.mjs \
  | grep -E '^\S+: *//'
awk -F'|' '/^\|/ && NF>3 {print $2}' docs/faithfulness-divergences.md
```
