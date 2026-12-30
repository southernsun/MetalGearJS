# Changelog

All notable changes to the browser port. Newest first.

The version lives in `web/game.js` (`APP_VERSION` / `APP_BUILD`) and is shown in the page footer,
in every **B** bug report, and in the console — see [`docs/versioning.md`](docs/versioning.md).
**The newest entry here must match those constants**; `web/hud.headless.mjs` asserts it, so a
half-finished bump fails the suite.

Bump by the severity of the change:

| Bump | When |
| --- | --- |
| **PATCH** `0.9.0` → `0.9.1` | Bug fixes only, no new behaviour. |
| **MINOR** `0.9.0` → `0.10.0` | New behaviour or systems, or a broad faithfulness rework. |
| **MAJOR** → `1.0.0` | Reserved for when the `ready-to-test` playtest backlog is cleared. |

Issue numbers link to [the tracker](https://github.com/southernsun/MetalGearJS/issues).

---

## 0.19.5 — 2026-12-30

### Fixed
- Dr. Madnar stays in his cell when you find him before saving Ellen; he was gone for good, with the order of the bombs. In Coward
  Duck's room the prisoners come back until Jennifer's brother is saved. (#183)

## 0.19.4 — 2026-12-30

### Fixed
- The parachute has the colour of the area Snake jumped from (brown from the roof) instead of always blue. (#181)
- Ending: the countdown disappears after the explosion, and the explosion is gone behind Big Boss's last words. (#182)

## 0.19.3 — 2026-12-30

### Changed
- The text "Saving and loading" is gone from the page: the window behind `[` explains itself.

## 0.19.2 — 2026-12-30

### Fixed
- Single green and yellow pixels in prisoners and guards, in browsers that change pixel values against tracking. (#180)

## 0.19.1 — 2026-12-30

### Fixed
- After an update a browser could keep some files of the old version, which can give wrong colours. The game
  now asks for its files by version. (#179)

## 0.19.0 — 2026-12-30

### Changed
- **Saving and loading with one key:** `[` stops the game anywhere and asks what you want: save, load or continue. Choose with the arrow keys
  and Enter, or with the mouse; Esc goes back, `[` goes on with the game. On many keyboards `[` is the key to the right of P. (#178)

### Fixed
- After pausing with P and then opening the saved games, all sound stayed off. After typing SAVE or LOAD the music did not come back. (#178)

## 0.18.0 — 2026-12-30

### Changed
- **F-keys belong to the browser again:** F5 reloads, F11 is full screen, and the game does nothing with them. On the GAME OVER screen
  **C** continues (the screen says so too); to save or load use the button, or pause, type SAVE or LOAD and go on. **N** shows the room
  number. (#175)

### Fixed
- The start screen can no longer be paused. Like in the original, pausing works while you play, and not on the title, in the demo or the
  opening, in a menu, on the radio, during a text or on GAME OVER. The button is grey there. (#176)
- The "!" of a guard no longer comes back after a menu or the radio. (#177)
- A guard who steps into the water sinks in with his first foot, not with his second. (#177)

## 0.17.0 — 2026-12-30

The sound of the original: its own sound driver and the sound chip of the MSX now run in the browser. (#173, #174)

### Changed
- **Pitch:** all music and effects were one octave too low, and noise too slow. Both are right now, and so is the balance between loud and
  soft sounds.
- **Music** pauses and goes on where it was after the radio and the pause, fades out before the next piece, and gives up its third voice for
  an effect, like on the MSX.
- **Smaller download:** 9 KB of music data instead of 41 MB of sound files.
- **GAME OVER** and the big explosion of the ending last as long as their sound.

### Fixed
- **Extra sounds** are gone: arriving reinforcements are silent, and the alarm music no longer starts again for every guard that joins in.
- **Missing sounds** are back: every sting of a scorpion, the ambush at the lorries, the boss music of the four guards with silencers.
- **Radio:** when an alarm ends in a room with a call, that call comes again. The call keeps ringing at the right speed while Snake dies.
- **Land mine:** its alarm has the red alert music.
- **Moment:** shots, doors, hits, the title and the opening sound in exactly the same step as in the original.

## 0.16.0 — 2026-12-30

More than one saved game, and Snake swims again in the opening scene. (#171, #172)

### Added
- **Saved games:** keep as many as you like, each with a name, a picture, the room and the date. Save over one, load or delete it. Open the
  list with the button below the game, or with F5 (save) and F4 (load) while paused, like on the MSX.
- **Loading** works at any moment, also on the title and on GAME OVER.
- **The last checkpoint** is kept as well, also after closing the page. The one saved game of older versions is still in the list.

### Fixed
- **Opening scene:** Snake moves his arms under water and bobs on the waves again (broken since 0.15.0), and he no longer stands upright in
  the water when you start a second game.
- **Title:** GEAR stands 8 lines lower, with its bottom edge cut off. PLAY START starts to blink one step later.
- **Radio:** the right red, the line under the frequency, and Snake closes his mouth when his text is complete.
- **Demos:** a demo in which Snake dies ends at the right moment.

## 0.15.0 — 2026-12-30

The pictures of both games are now laid on each other, pixel by pixel, for every room and 63 places in the story. What differed is
fixed. The site explains how to save and load. (#170)

### Added
- **Site:** "Saving and loading" below the game explains how it works, and a message says whether it worked.

### Fixed
- **Saving:** typing SAVE while paused opened the item menu at the E, and INTRUDER opened the radio at the R. Letters typed while paused
  now only count as typed text. Dying after LOAD goes back to the loaded game, not to the start of the new one.
- **Doors:** an opening door turns black line by line, also in the south and in lifts, and stays black until the room is drawn again.
- **Who stands in front:** Snake, shots, crosshair, enemies and the status bar cover each other as in the original.
- **Guards:** wading guards show their upper half only, the ones with a jetpack wear it, the guards that capture Snake have the right
  colours, and the sleep sign goes away in an alarm.
- **Explosions:** shells in the desert burst in three pictures, and explosions at the edge of the screen come out at the other side.
- **Texts:** no enemies, CALL sign or countdown behind a text.
- **Colours:** the parachute, the countdown, pits, the walls of rooms 169, 172 and 200, and Metal Gear and the Hind D through the goggles.
- **Smaller things:** gas clouds, dogs, flames, the mine, Snake's pose after a fall or his last explosive, the blinking CALL sign, and the
  status bar that shakes along in a driving lorry.

## 0.14.3 — 2026-12-29

The logo, the title, the demos, the intro, game over and the ending now run beside the original too, step by step. (#169)

### Fixed
- **New game:** after GAME OVER without continuing, or after the ending, a new game starts empty. Weapons, rank, opened doors and beaten
  bosses of the last game stayed.
- **Continue:** also puts back the poison, the countdown, the captured state, the prison walls, the radio frequency and a few texts. The
  checkpoint holds the place where Snake came in, not one step later.
- **Arnolds:** they stay away once Snake has card 7. They came back every time he entered their room.
- **Passwords:** INTRUDER and ISOLATION raise the limits but give no ammo or rations, and after HIRAKE GOMA the cards no longer lie
  around in the rooms.
- **Demos:** Snake has his cigarettes and an empty gun, the guard of room 5 leaves his lorry at the right moment, the recorded keys go on
  while a room loads and while Snake dies, and the radio demo lasts as long as in the original.
- **Title and ending:** small timing differences (one step here and there, the fade 4 frames longer).

## 0.14.2 — 2026-12-29

The comparison with the original now has a bot that goes after items, enemies and doors, and 63 "missions": Big Boss, Metal Gear, walls
to blow up, the parachute, the lifts, the ladders at the end. (#168)

### Fixed
- **Metal Gear:** the door to Big Boss opens before the EMERGENCY text, not after it. The explosion starts one step later.
- **Desert gate (room 69):** the guard stays on watch after "Come in". Take the uniform off and he still raises the alarm.
- **Parachute:** no shooting while falling, and each stretch of the fall is 2 pixels longer.
- **Guards:** a stunned guard at the edge of the room no longer disappears. A shot that just ended can still wake a sleeping guard.
- **False Dr. Madnar:** he keeps sinking into the pit while he is punched.
- **Tank:** when all sprites are in use he can still fire while he stands at the top.

## 0.14.1 — 2026-12-29

The comparison with the original now also opens the menus, the radio and the telescope, takes every way out of every room, and
starts with alarms and random story progress. (#167)

### Fixed
- **Telescope:** looking into another room ends an alarm without reinforcements, and Snake's own room is set up again.
- **Menus and radio:** the delay of a held direction is shared by all screens. Closing the radio during a message counts as read.
- **Mines:** with the grenade launcher used before, a third mine is accepted again after a menu.
- **Walls:** breaking a wall stops the game for a moment; a bomb does nothing to it while Snake is in the box.
- **Guards** turn round at a door that was opened. **Dogs** wake at the right moment after a door.
- **Big Boss** also shoots from the far side of the room. The door in his room closes again on every visit.
- **Alarm** in rooms 69 and 71 starts again as in the original. The snoring sign in room 140 takes a place among the enemies.
- **Pitfalls** that are open are a little smaller after a menu. **Texts** open and close at the right moment.

---

## 0.14.0 — 2026-12-29

The original now runs next to our game with the same keys and random numbers, and every room is compared step by step
(`Tools/z80`). Everything that differed is fixed: 220 rooms, over 900,000 steps, no difference left. (#166)

### Added
- **Comparison with the original:** `node Tools/z80/run.mjs`, and a recording that the automatic tests replay on every push.

### Changed
- **Order of play:** Snake, his shots, the enemies one by one, hits, touches, doors and items follow each other as in the original.

### Fixed
- **Doors and walls** that you opened or broke stay open for the rest of the game; lifts, cells and a few others close again.
- **Snake** can fire while he punches; punching or touching an enemy works on its next move. Water hides him a moment later.
- **Shots:** at most six sprites at once, so three grenades or mines, or one rocket. Railings stop Snake's shots. The missile can
  be steered from the start. The last bomb, mine or missile still hits, and then no weapon is selected.
- **Enemies** move, turn, wait, look and shoot with the original's numbers: guards, sleepers, lift guards, lorry guards, dogs,
  scorpions, jetpacks, cameras, lasers and all bosses. Metal Gear and the Hind D stop Snake.
- **Alarm:** it ends, returns and calls reinforcements by the original's rules, also in rooms without reinforcements.
- **Poison** costs 4 life at a time, not 1. A dog bite does not raise the alarm. Room 9 has its twelfth mine.
- **Lasers of room 72** change ten times as fast. Every touch of a laser sounds the alarm again.
- **After being captured** Snake looks the way he did before. The pit of the fake Dr. Madnar only opens when Snake is near.
- **Text windows** take two moments to close.

---

## 0.13.13 — 2026-12-29

### Fixed
- **Title and radio** run at the original's speed, which is twice as fast. After a demo, game over or the ending the game starts
  again at the Konami logo. (#165)
- **Closing a menu or the radio** removes everything Snake has fired, planted or buried, as in the original. The screen is black
  for a moment when a menu opens or closes. (#165)
- **Fade to black** lowers every colour step by step. (#165)
- **Weapon menu:** the bomb, mine, missile and silencer icons stand 8 pixels further right, and "L-MAIN" and "P-BOMB" have their
  dash. (#165)

---

## 0.13.12 — 2026-12-29

### Fixed
- **The alarm ends** when you enter the basement of building 1, the desert, building 3 or one of the quiet rooms, and when a boss
  is beaten. It used to follow you there. (#164)

---

## 0.13.11 — 2026-12-29

### Fixed
- **Pause** looks and sounds like the original: PAUSE on a black box in the middle, its own sound, and the music stops until you
  go on. (#163)
- **Falling tank shells** in the desert (rooms 65 and 66) are announced by their whistle. (#163)

---

## 0.13.10 — 2026-12-29

### Fixed
- **Metal Gear explodes** instead of just disappearing: explosions over its body, the whole room flashing white, both cameras
  blowing up, and its own sound. Snake stands still until the EMERGENCY text appears. (#162)
- **Snake's colours** now use the exact colour levels of the rooms; his outline is pure black. (#162)

---

## 0.13.9 — 2026-12-29

### Fixed
- **Remote-controlled missile:** Snake stays still until the explosion is over, not only until the missile hits. (#161)
- **Wind on the roof:** when you hold down, Snake is not blown back; he keeps his place and can walk left and right. (#161)
- **Punch:** pressing again during a punch can still hit a guard who has just come within reach. (#161)

---

## 0.13.8 — 2026-12-29

### Fixed
- **One shot hurts every enemy it touches** at that moment, not just the first. (#157)
- **Rolling barrels and Metal Gear stop your shots**; rockets and missiles explode on them. Land mines also go off when a
  prisoner touches them. The guards at the elevator and the fake Dr. Madnar can be shot. (#157)
- **The bombs at Metal Gear's legs** must lie a little closer, as in the original. (#157)
- **Cameras:** touching one sets off the alarm but no longer costs life. Once the alarm is on they stay still until you leave
  the room, and shots pass them. Shots also pass laser cameras. (#160)
- **Touching the floor switch** gives the hit sound, without costing life. (#158)

---

## 0.13.7 — 2026-12-29

### Fixed
- **Punches** hit everybody within reach instead of one guard. The four guards with the silencer cannot be punched, the guards at
  the elevator and the fake Dr. Madnar can. (#155)
- **Only slow guards on patrol drop a ration or ammo** when you punch them down. (#156)
- **When an alarm ends**, guards no longer jump back to where they started. (#159)

---

## 0.13.6 — 2026-12-29

First results of going through the original's shared enemy rules.

### Fixed
- **Alarmed guards become the room's own type.** In 15 of the rooms with guards that is the red type: he keeps his distance and
  shoots twice. He also reacts at once, and killing him counts towards the end of the alarm. The guards placed in rooms
  108, 183 and 216 are red from the start. (#153)
- **Shooters and red guards take twice as many bullets**, as in the original. (#154)

---

## 0.13.5 — 2026-12-29

### Fixed
- **Flying guards who leave the screen are gone for good.** In our game they flew on outside the picture and came back, so the
  roof stayed full of them.
- **Guards who chase or back away from Snake can walk out of the room**, and are then gone too. They used to stop at the edge
  as if there were a wall. The same goes for dogs.

---

## 0.13.4 — 2026-12-29

The roof with the flying guards, compared with the video of the original.

### Fixed
- **The game could freeze when a bullet killed Snake** while other bullets were in the air. This has been in the game since the
  first version.
- **Flying guards look at Snake.** They always faced down.
- **Every flying guard you shoot down counts** towards the end of the alarm. They did not count, so on the roof the
  reinforcements never stopped. The alarm now also waits for the last one still flying.
- **The roof switch**: coming back from the room behind the door, the guard who turns on the floor is no longer there and
  the floor is safe.
- **The electric floor** starts its flashing at the right brightness, and the door flashes along with it.
- **Shadows of flying guards** are dark green instead of black.
- **Flying guards, details**: reinforcements have their own hit boxes and wait a little longer before the first shot; take-off
  and landing take the right number of steps.

---

## 0.13.3 — 2026-12-29

Differences found while watching the comparison video.

### Fixed
- **Shotgunner**: his blasts no longer fly through crates and walls.
- **Fire Trooper**: the fight runs at the original's speed. The MSX needs three frames per step here instead of two, so his
  flame grows and swings a third slower than it did in our game.
- **Coward Duck**: boomerangs in the air stay visible after his defeat. They already flew on and could still hurt Snake.
- **The countdown** stands 8 pixels further to the left, and in the ending 1 pixel lower.
- **Bullets and walls**: sideways bullets of Big Boss and the suppressor guards, and all bullets of the lorry shooters, pass
  through walls, as in the original. A breakable wall now stops bullets, and stops guards from seeing Snake, until it is broken.

---

## 0.13.2 — 2026-12-29

The smaller boss fights (Machine Gun Kid, Shotgunner, Tank, Arnolds, Fire Trooper, Coward Duck), compared with the video of
the original by replaying the player's moves in our game.

### Fixed
- **Jetpack guards in rooms 44, 48, 89 and 92 can be shot down again.** They could not be killed since 0.12.2.
- **Where things hit**: enemy bullets, shells, flames, dogs and most bosses touch Snake in the original places; before, the
  boxes were off. Grenades reach the Bulldozer from slightly further away, and dogs have their own hit box.
- **Text windows** grow open, wait half as long between pages (1.6 instead of 3.2 seconds), and stand behind the
  characters. The radio's window and two others have their original, smaller size. The prompt blinks twice as fast.
- **Colours**: weapon and item pictures, grenades, rockets and bombs use Snake's own colours instead of bright blue and
  yellow. The shadows on guards, prisoners and Big Boss are black instead of dark green.
- **Coward Duck**: a boomerang costs 16 life instead of 8, and flies the original path.
- **Fire Trooper** speaks on every visit, and his flames flicker one by one and stop bullets.
- **Arnolds** see Snake only on their own row, no longer start the boss music, and start facing left.
- **Shotgunner** rolls the original distance and cannot be hit before his first roll.
- **Machine Gun Kid** and the **Tank** start their steps and bursts at the original moment. The Kid stands in his corner
  while he speaks.
- Defeated Arnolds and the Fire Trooper disappear at once, without an explosion.

---

## 0.13.1 — 2026-12-29

The Hind D, Bulldozer and Big Boss fights, compared frame by frame with the video of the original.

### Fixed
- **Big Boss steps out and back like the original**: five steps out of cover, a pause facing the room, one shot, and
  five steps back to the same crate. He stands still while he waits.
- **Bulldozer**: it stops one pixel earlier, and its explosion is no longer 16 pixels too low. The Tank's explosion had
  the same error.
- **Enemy bullets** move once per game step, on whole pixels, and disappear at the original screen edges.
- **Explosions of grenades, rockets, bombs, mines and missiles** start one step later; the shot stays visible until then.
- **Bosses**: the Hind D, Tank and Bulldozer play the original death sound. The Hind D and the Tank stay defeated when
  you leave the room during the explosion, and the area music returns when the explosion starts.
- **Colours**: Big Boss wears dark blue-green and the ordinary prisoners dark red-brown, instead of bright green.
- The Hind D's rotor no longer hesitates once every five to six seconds.

---

## 0.13.0 — 2026-12-29

Found by comparing the game frame by frame with a video of the original, then checked against the disassembly.

### Added
- **Room changes go black while the room loads**, as on the MSX: about 0.4 seconds, or 0.6 to 1.4 seconds when the
  new room uses different tiles. The game stands still meanwhile and the sound continues.

### Fixed
- **Sprites are 1 pixel lower.** The MSX2 shows sprites one line below their stored position. Applies to all
  characters, shots and explosions, not to the background.
- **Snake's walk starts like the original:** he keeps his standing pose for the first 8 frames.
- **One "!" sign.** Only the guard who raises the alarm shows it, and it stays even if he is killed. Gunfire,
  lasers and a camera seeing you show none.
- **Doors open at the original speed**, which is half as fast as before. The demo's recorded controls now keep
  running while a door opens.
- **Guards turn like the original** at the points of their route: walking right or down they go one step past it,
  and they no longer flash a standing pose there.
- **Tank and Arnolds:** the tank's tracks and the Arnolds' legs no longer move while they stand still.
- **Touching a camera** shows the "!", uses the room's own alarm level and freezes the camera without flashing. A
  still cardboard box prevents the alarm.

## 0.12.2 — 2026-12-29

### Fixed
- **Characters stand where the original draws them.** Guards and prisoners were 3 pixels too high, Machine Gun
  Kid, Big Boss and the rolling Shotgunner 2 too low, the standing Shotgunner 3 too high, and Coward Duck 3 too
  low. Big Boss's and Coward Duck's upper bodies also get their 1-pixel shift.
- **The "!" sign** appears beside the guard's head and stays in place, instead of floating above him and moving
  along.
- **Jetpack guards:** the shadow is 8 pixels lower and waits on the ground during takeoff, and the explosion is
  8 pixels higher.

## 0.12.1 — 2026-12-29

### Fixed
- **The Zzz sign sits next to the sleeping guard's head.** It was 19 pixels too high and 8 too far right (#149).
- **Walls stop Snake when he leaves a lift between floors**, in room 240 and the long shafts 247-250 (#150).
- **Leaving a lift is silent.** The exits are always open in the original, so no door sound plays there. The door
  on each floor keeps its sound (#151).

## 0.12.0 — 2026-12-29

### Changed
- **The B bug report no longer needs a token or a server.** Submit saves the clip to your downloads and opens
  a GitHub issue with the description, room, state and version filled in; drag the clip into it and submit it
  from your own GitHub account.
- Clips are recorded at 1.5 Mbit/s, to stay under GitHub's 10 MB limit for attached videos.

### Removed
- The `/report` endpoint, with its access token, rate limiter, systemd unit and proxy configuration. The site
  is now static files only.

## 0.11.14 — 2026-12-23

### Added
- `?norec` in the URL starts the game without the background recorder of the **B** key, to find out whether
  that recorder causes the slowdown in long sessions (#2).

### Notes
- Room 29's radio sequence (gas-mask warning, then Schneider) is now covered by a test (#19).

## 0.11.13 — 2026-12-23

### Fixed
- **Scorpion poison drains 1 life every 128 frames**, not every 64: the original counts 64 game iterations of
  two frames each (#29). All other per-frame routines were checked for the same mistake; none was left.

## 0.11.12 — 2026-12-23

### Fixed
- **Parked lorries are solid.** Snake could walk through their side walls and cargo end in rooms 5, 7, 9, 64,
  65 and 104. Only the rear opening is walkable now, as in the original (#138).
- **The elevator exit opens when Snake reaches it**, so its door sound no longer plays about 7 pixels early.
  Nothing solid stands there in the original (#17).
- **Counters that ran at double speed** now use the original's rate (one game iteration is two frames): the
  stun after a punch (128 frames), the "!" sign (32, #57), the Zzz sign (#15), prisoner and patrolling-guard
  walk frames (#58), Snake's walk cycle (12) and the cardboard box shuffle.
- Snake keeps treading water in deep water when standing still, as in the original.

### Notes
- New suite `web/regressions.headless.mjs`: 39 checks for reported bugs that had no test of their own.

## 0.11.11 — 2026-12-23

### Fixed
- **Doors and breakable walls use the colours of the room they are in.** They were all exported with
  room 0's palette, so blue, green and teal rooms had orange doors. Each door is now exported per room
  palette, plus the infrared-goggles view (real `RoomPalette10`, no CSS filter) and the dark rooms (#141).
- **The ending plays as in the original.** Snake runs towards the camera with Outer Heaven exploding
  behind them, then turns to look at it (the port had them run left and look right). Both explosions last
  256 frames (were 128 and 96) with the original frame, sound and palette-flash timing (#145).
- **Death animation in the right order:** spin, lean back, fall. The port leaned first, then spun (#143).
- **Protection after a hit lasts 64 frames, not 32.** `DamageDelayTimer` counts game iterations (two
  frames each). This also halves the drain rate of gas, deep water and electric floors, as in the ROM.
- **The Shotgunner's blast has its fourth, widest frame** (#142).

### Notes
- Floor items were already the original art: the ROM draws them from the same icons as the HUD (#144).
- New suite `web/art.headless.mjs` decodes the exported PNGs and checks their pixels against ROM values.

## 0.11.10 — 2026-12-23

### Fixed
- **Standing guards look the right way.** The ROM's look-direction lists are 0-based (0 up, 1 down,
  2 left, 3 right) but were read as 1-based, so every sentinel faced the wrong way (rooms 11, 39, 69, 77,
  80, 82, 86, 87, 140). They now also start on the first entry of their list and hold each look for a
  random time (the R register) instead of a fixed 0x40.
- **The sleeping guards in room 140 never wake by themselves**, only by touch, noise or the alarm.
- **Telescope: a peeked room shows all of its actors** (dogs, cameras, prisoners, bosses...), not only
  guards, and drops the entry-edge guard as the ROM does: room 1 seen from room 5 shows 2 guards. A dark
  room peeked from outside is black (#87 playtest).
- **Aborting the attract demo's radio tutorial no longer leaves its text on screen** in the game (#10 playtest).

## 0.11.9 — 2026-12-23

### Fixed
- **Sleepy guards (rooms 26, 85, 138) doze off soon after you enter, as in the original.** Their first
  awake span is a random 5 or 64 iterations (`InitGuard`); the port always used the 192 of later spans.

### Added
- **Tests for the guard timers fixed in #100**: the sleepy guard's sleep and awake spans and both halves
  of the patrol look-pause must last their ROM iteration counts.

## 0.11.8 — 2026-12-23

### Fixed
- **Cleared the Node 20 deprecation warning in the `tests` GitHub action** by moving `actions/checkout`
  and `actions/setup-node` from v4 to v7. No game behaviour changes.

## 0.11.7 — 2026-12-23

### Fixed
- **The `tests` GitHub action passes again.** The `trace` suite needs the disassembly's
  `Variables.asm`, which CI did not have; the workflow now checks out `southernsun/MetalGear`. The
  suite no longer requires the untracked `MetalGear.lst`: it checks all 14 traced addresses against
  stored assembled values, and those against the listing when one is present. No game behaviour changes.

## 0.11.6 — 2026-12-15

### Fixed
- **A punch now locks Snake for as long as in the original.** `PunchCnt` = 8 counts ROM iterations
  (2 frames each); the port counted ticks, so the punch ended after 8 frames instead of 16. Found by
  the first differential trace. Breakable walls still lose 8 life per punch.

### Added
- **Differential trace against the original game** (`Tools/trace/`, see
  [`docs/tools/differential-trace.md`](docs/tools/differential-trace.md)). An openMSX Tcl recorder
  logs the original's RAM state every frame (addresses resolved from `Variables.asm`, never typed by
  hand); `port-trace.mjs` replays the same controller input into the real `web/game.js`;
  `trace-diff.mjs` reports the first frame where the two disagree. No game behaviour changes.
- Hands-free recording from an openMSX replay (`mg_trace_replay`, e.g. the TASVideos run), and a
  per-room mode (`port-trace --sync rooms`) that restarts the port at every room entry and reports one
  result per room.
- `web/trace.headless.mjs` self-tests the tooling: 13 RAM addresses checked against `MetalGear.lst`,
  a deterministic replay that moves Snake on recorded input, and a diff that finds an injected
  divergence at its exact frame.

## 0.11.5 — 2026-12-15

### Fixed
- **Dying in a boss fight now silences the boss music.** `SetDead` (logic/hud.asm) queues the death
  tune on the single music channel, replacing whatever plays; the port stopped only the area music,
  so the boss track kept playing under the death tune and the GAME OVER screen. `SetDead` also
  zeroes `DamageDelayTimer`, which the port now does too.
- **Enemy bullets hit through their ROM touch boxes.** Every enemy bullet used a hand-sized body
  box (±7 X, −30..+2 Y) with no ROM counterpart. They now use `ActorsShapeTouch` → `ImpactAreasInfo`:
  shape 9 (|dY| < 8, |dX| < 12 around the feet) for guard/turret/boss bullets and shape 0Fh (24 × 24)
  for the shotgunner blast. A bullet that touches Snake also keeps flying, as in the ROM (nothing
  dismisses an enemy bullet on touch).
- **Other hand-sized contact boxes replaced with ROM shapes:** the desert air shell (20 → 24), the
  Fire Trooper flame (8 → 12 wide), the four mid-boss bodies (one shared 12 × 16 box → the tank,
  bulldozer, Arnold and Fire Trooper boxes, two with Y offsets) and the fake Madnar trap trigger
  (the box sits 8px above his feet). Post-mortem in `docs/audit-gap-analysis.md`.
- **The tank's cannon shell no longer bursts at Snake's row.** It runs `DummyLogic2` in the ROM: it
  just falls, hurting (20h) through shape 0Fh as it passes, and leaves at the bottom. The port
  invented a burst + explosion SFX when the shell reached Snake's Y.
- **Rescued prisoners stay rescued after a continue** (#139). `RescuedArray` lies inside the block
  `StoreGameStat` snapshots, but the port did not save it, so every freed prisoner reappeared after
  a death and could be rescued again to farm rank.
- **The shotgunner blast no longer fans out** (#142, positions). Its frames use the shared
  `SprOffsets5` row, all four entries (-8,-8): one frame centred on the shot. The 4th frame's art
  is still to be exported, so #142 stays open for it. The draw code now handles frame 4 (a 32 × 32 block at
  (X−16, Y−16) from Wait 21) as soon as `sgunner.json` has a `pellet4` cell, and warns once in the
  console while it is missing.
- **Goggles door palette hook** (#141). Doors and walls now draw a `gogglesImg` (RoomPalette10)
  variant from `door-gfx.json` when the goggles are selected. The CSS grayscale filter is only a
  fallback when that asset is missing, and it now warns once instead of failing silently.
- **INTRUDER / ISOLATION cheat cap is 999** (#68). The ROM cap is BCD 999h = 999; the port used
  the literal 0x999 (2457), so ammo had to drop by 1458 before the 3-digit HUD counter moved.
- **Lorry soldiers reset to "inside" on room entry** (#146). `InitGuardLorry` clears the
  Guard1/2/3ExitedLorry flag of each lorry guard it builds (room 5: flag 1; room 7: flags 2 and 3).
  The emerge/return setters were already ported; the reset was missing, so a flag set on an earlier
  visit stayed set and could wrongly dismiss a guard in the lorry interiors (127/131/132).
- **Room 3 no longer exports a stand-in elevator guard** (#147). `export-actors.mjs` emitted
  `ID_GUARD_ELEVATOR` as a stationary plain guard; those two posts are the relieve ceremony
  (`buildElevRelief`). `actors.json` re-exported; only room 3 changed.
- **West/east doors erase along their slant** (#140). `EraseDoorWest`/`EraseDoorEast` black out a
  diagonal line (4px per column, the door's own shear); the port clipped the sheared door with a flat
  screen-space rectangle. The clip now sits inside the shear transform. Durations re-checked: north
  and east seed -1 but INCREMENT to 24 / 35 before `SetDoorOpen`, so 25 / 36 calls are correct.
- **Seven more progress latches are saved with the checkpoint** (second review pass). Their ROM bytes
  sit inside the blocks `StoreGameStat` copies, but the port left them out: `EquipBagTaken`, the
  Machine Gun Kid / Shotgunner speech bits, `DoorBuild2LockedF`, `OpenBigBossDoor`, `JeniRocketF` and
  `JeniOpenDoorF`. A continue kept post-checkpoint values for them, and a SAVE/LOAD lost them (so the
  capture scene could replay after loading a save).

---

## 0.11.4 — 2026-08-29

### Fixed
- **Music no longer plays over a hidden tab** (#148). The browser stops `requestAnimationFrame`
  while the tab is hidden (freezing the sim), but WebAudio kept running, so the looping music
  played on over the frozen game. The `visibilitychange` handler now suspends the whole
  `AudioContext` on hidden and resumes it on return — every source picks up exactly where it
  stopped, in step with the world. Browser-lifecycle behaviour; no ROM equivalent.

---

## 0.11.3 — 2026-08-08

### Changed
- **Every in-code approximation claim now has a record** (#133, closed). 24 comments asserted an
  approximation or divergence while the canonical index held 11 rows; the gap is now zero. Two were
  fixed (the shotgunner's hand-set speed, a stale respawn note), two registered as genuine
  divergences (both wait on the PSG driver reporting a track finished — no WebAudio equivalent, #35),
  and eight filed as bugs with the ROM evidence: #140 door-open directions, #141 `RoomPalette10`,
  #142 `idxSprOffsets` blast spread, #143 death sprites, #144 floor-item art, #145 ending assets,
  #146 `Guard1/2/3ExitedLorry`, #147 `ID_GUARD_ELEVATOR`. Each comment now points at its issue, so
  a comment can no longer *be* the record.
- `docs/faithfulness-divergences.md`: cleared the stale **Jennifer dead-brother** row (implemented in
  #134) and added the two sound-timing rows.

---

## 0.11.2 — 2026-08-08

### Changed
- **Door/wall collision is one derived map, not four predicates** (#137). The ROM keeps a single
  collision map and mutates it — `DrawWall` stamps a wall's tiles in, `RestoreSavedTiles` writes the
  background back — so the port now does the same: `effSolid` is the room map with each door's
  current state stamped in, and `blocked()` is a single lookup. `inOpenDoor` and `closedWallSolid`
  are **deleted**; `rebuildCollision()` runs on `buildDoors`, on `openDoor`, and when a door finishes
  opening, with a staleness guard so a swapped room map can never be read stale.
  Three bugs (#129 twice, plus the broken-wall stubs) were all two of those predicates disagreeing.
  `closedDoorBlocking` deliberately stays for the *door-opening* interaction — pushing into a closed
  doorway is what opens it, and its block rect can exceed the door's tiles — but it no longer
  duplicates the collision decision for walls. New `collisionSolidAt(x,y)` is the public query.
- Mutating a room's `solid` array in place now requires `invalidateCollision()` — the one cost of
  mirroring the ROM's single-map model. Only test fixtures do that; noted at the definition.

---

## 0.11.1 — 2026-08-08

### Fixed
- **Room 193 built 1 of its 3 prisoners** (#134). `buildPrisoner` took `prisoners[0]`, so two of the
  Coward Duck room's three `ID_PRISONER1` actors did not exist — two lost rescue credits toward
  rank — and the one it kept was the plain prisoner at (104,48), **not Jennifer's brother** at
  (128,84). His `text 140` rescue branch was already written and could never fire. Room 193 is the
  only multi-prisoner room in the game.
- **`JennifBrotherDead` is modelled** (#134). Killing the brother (`IDX_SAME_ID == 3`) now sets the
  flag *and* marks `RescuedArray+0Dh` — room 193 — rescued, so the other two are lost, then
  downgrades rank like any prisoner kill. Jennifer consequently stops **calling in**
  (`ChkRadioCalls`) and stops **answering** (`ChkReplyJeniffer`). The flag persists in the save.

### Changed
- `prisoner` (singular) is now `prisoners[]` across the 8 logic sites and 4 test suites. The rescued
  flag stays keyed by ROOM, which is what the ROM does: `InitPrisoner` finds `Room` in
  `RoomsPrisoner` with `cpir` and reads one `RescuedArray` byte, so all three of room 193's
  prisoners share it and one rescue erases the room. (My issue text had assumed per-prisoner keys
  were needed — reading `InitPrisoner` showed otherwise.)

---

## 0.11.0 — 2026-08-08

Both remaining finds from the death-path sweep.

### Added
- **Wall cameras can be destroyed** (#135). `ID_CAMERA` has `idxActorLife` **5** and takes grenade
  5 / rocket 10 / plastic bomb 5 / missile 5 — so **one explosive destroys it** — while hand gun and
  SMG do **0**, which is why shooting one correctly appears to do nothing. Cameras were in no target
  list at all, so no weapon could touch them. They now carry the ROM's `ActorShapeProject` box
  (row 2, ±8; row 0 for laser cameras), the `ActorShapeExpl` box (row 1, ±20) and their damage row,
  and on death run `ExplosionAnim` — the 3-frame small explosion over `0x10` iterations — then are
  **removed**, ending their patrol and their alarm trigger. Laser cameras take 0 from every weapon
  and stay indestructible; they die only with Metal Gear.

### Added
- **`node Tools/test.mjs`** — one command to run every headless suite, with a per-suite summary and
  assertion counts (`node Tools/test.mjs doors rank` filters, `--verbose` prints every line). CI now
  calls it instead of an inline shell loop. There was no single entry point before: no
  `package.json`, no `npm test`, and the suites live in `web/` — so "how do I run the tests?" had no
  obvious answer even though 28 suites and CI already existed.
- **`web/render.headless.mjs`** — the first suite that asserts what is actually **drawn**. It
  records the 2D-context call list with arguments and queries it: the room bitmap blits at the
  origin, a blown power switch blits its wreck at (96,8), a dying camera swaps its sprite for the
  explosion, the `?showroom` readout appears, and `draw()` throws in none of the eight game states.
  Deliberately not a golden-image hash — those fail on every legitimate change and get updated
  reflexively until they mean nothing.

### Fixed
- **Jetpack troopers explode instead of vanishing** (#136). `KillJetpack` replaces the trooper with
  a 3-frame explosion and only dismisses him at `0x10` iterations; he used to disappear on the same
  frame. His reinforcement slot still frees immediately — `CountEnemyType` compares the full id byte
  and `KillActor` sets bit 7, so a dying actor stops being counted at once (`respawnTick`'s live
  count now excludes them).

---

## 0.10.2 — 2026-08-07

### Fixed
- **You could walk into the leftover stubs of a bombed wall.** `inOpenDoor` treated an open door's
  whole rect as passable — correct for doorWAYS (types 1-6), which are drawn over solid tiles and
  must override them, but wrong for breakable walls: `RestoreSavedTiles` redraws the *saved
  background*, so the background's own collision decides. Room 59's block is open only in tile rows
  8-11; rows 4-7 and 12-16 stay solid and the ROM leaves those stubs standing. Checked across all
  20 breakable walls — every one has a fully-open row behind it, so bombing always yields a real
  passage. (#129 follow-up, user-reported.)

### Changed
- `docs/audit-gap-analysis.md` gains **failure mode 3**: port-invented abstractions with no ROM
  counterpart. `inOpenDoor` is not a ROM routine — the ROM keeps one mutable collision map where the
  port layers four override predicates — so a ROM→port audit is structurally blind to it. The
  standing cause is tracked as **#137**.
- `CLAUDE.md` gains **"Every escaped bug gets a post-mortem"**: with each fix, name the mechanism
  that hid the bug, add the check that would have caught it, record it in `audit-gap-analysis.md`,
  and file the standing cause separately when the fix only treats a symptom. It lists the five
  known failure modes to check a new bug against before assuming it is novel.

---

## 0.10.1 — 2026-08-07

### Fixed
- **The #129 wall-lane fix was inert in play.** There are two independent blocking paths and
  `normalControl` consults the *other* one first: `closedDoorBlocking` took the wall's whole rect
  via `doorBlockRect`, which carried a hand-written exception for room 165's type-14 wall only.
  So room 165 worked and **room 59's lane stayed sealed** — with the per-cell mask sitting right
  there in `closedWallSolid`, unused on that path. Both paths now share one `wallCellSolid()` rule
  and the hardcoded exception is gone (the exported mask says `[1,1,0]` — exactly what it encoded).
  (#129, user-reported after testing 0.10.0.)
- A missing `solid` mask now logs a **loud console warning** instead of silently falling back to
  whole-block-solid. `door-gfx.json` is cached separately from `game.js`, so a stale copy reproduces
  the original bug bit-for-bit on an otherwise current build.

### Changed
- `doors.headless.mjs` and `capture.headless.mjs` now assert through **`normalControl`** — holding a
  direction and stepping until Snake stops — instead of only `freeAt`/`touchDoor`/`closedWallSolid`.
  The static checks all passed while the game was still blocked; that is what let this ship.

---

## 0.10.0 — 2026-08-07

Breakable-wall collision taken from the ROM's own per-tile bitmap, and the basement dog spawner
implemented as the spawner it actually is.

### Added
- **Basement dog spawner** — `ID_SPAWN_DOG` is modelled as `InitSpawnDog`/`SpawnDogLogic`
  (`dogspawner.asm`): an invisible spawner that takes **Snake's entry position**, releases one dog
  every `30h` iterations while `NumBasementDogs` (the count of dogs in the room you just left)
  lasts, then dismisses itself. This is the real cross-room "the pack follows you" carry-over,
  replacing the placed-dog approximation. (#131)
- **Per-cell wall collision masks** — `door-gfx.json` now carries each breakable wall's `solid`
  mask, decoded from the ROM's `IdxColisTiles` bitmap by `RoomViewer`'s `SaveWallBlock`.
- **`mapzones.json`** — the ROM's own per-room area table (`idxMapZones`), exported by
  `--export-mapzones`.
- **Dev options are discoverable** — `?help` renders every URL option and key binding in the page,
  from a single `DEV_OPTIONS`/`DEV_KEYS` registry that the console banner also points at (the list
  previously existed only as scattered comments). New `?showroom`, and **F2** toggles the current
  room number on screen at any time.
- **Destroyed power switch** — blowing the controller with the remote missile now leaves the ROM's
  **wreck** on the wall instead of clean wall (`ErasePowerSw`). The art is decoded, not drawn: the
  ROM VDP-copies two 8×8 tiles from page 1, and `PowSwOffGfxX`'s two words invert through
  `TileToVramAdd`'s page-1 grid to room tiles `46h`/`47h` (normal rooms) and `4Ah`/`4Eh` (room 40),
  exported byte-exact by the new `--export-powerswitch`. The wreck lasts the room visit only —
  `SetupEnemyRoom` clears `PowerSwitchY` and re-arms the switch on every room change. (#132)

### Changed
- **Audit post-mortem** — [`docs/audit-gap-analysis.md`](docs/audit-gap-analysis.md) records why the
  faithfulness audit missed #132 and #131: `Banks0123.asm` (877 routine labels, 457 never mentioned
  in the port) is in no coverage component, and 13 in-code "documented divergence" claims have no
  row in the divergences index. `rom-coverage.md` now reports the main-bank gap instead of omitting
  it; the unregistered claims are tracked in #133.
- **Room maps are now one PNG per building floor** (12 maps, was 10 grouped by walk-component).
  The split uses `idxMapZones`, and the floor numbering is pinned by the elevator car stops plus
  three explicit radio lines (uniform → "basement of building no.1", mask → "1st floor",
  parachute → "floor 2"). All 235 rooms are still placed; derivation is written up in
  [`docs/room-maps/README.md`](docs/room-maps/README.md).

### Fixed
- **Breakable walls were solid across their whole tile block.** ROM collision is per *tile number*,
  and 8 of the 13 wall types mix solid tiles with walkable ones. Blocking the entire rect sealed off
  the lane the player must occupy: Snake could get no closer than 7px past the block (x=62 where
  `ChkTouchDoor` needed ≤57 in room 165, 30 vs 25 in room 59), so
  - **the prison cell wall could never be punched** — `ChkPrisonWalls` never reached its
    `PrisonWall1Life` decrement, making the cell inescapable (#130);
  - **room 59's side lane could not be walked at all**, hiding the room behind it (#129).
- The dog spawner is no longer drawn as a dog standing at (128,96) — inside a wall in several
  basement rooms (#131).
- **Shotgunner blast used a hand-set speed and the wrong aim.** `InitShotGunnerShot` calls the same
  `CalcShot2` with `a = 90h` as `InitGuardShot`, so the blast takes the ROM's **quantized** aim
  (`CalcQuadrantDegree`'s 64 quadrants → `SinTable`) at the `0x90` shot speed — 4.48 px per ROM
  iteration at `Dificulty 0`, not the 2.5 px/tick constant, and not a Euclidean-normalised vector.
  Difficulty scaling now reaches the shotgunner as well. The `GUARD_BULLET_SPEED` constant is gone.
  (First two items triaged out of #133.)

---

## 0.9.0 — 2026-08-07

The first versioned build. Establishes versioning itself, and carries a large ROM-faithfulness pass
across the alert system, weapons, radio/text/UI, mid-bosses and the telescope.

### Added
- **Versioning** — `APP_VERSION` / `APP_BUILD` in `web/game.js`, surfaced in the page footer, in
  bug-report metadata (a **Version** row in the GitHub issue table) and in the console. Reports
  filed before this build show `unknown (pre-0.9.0 build)`.
- **Room maps** — `docs/room-maps/`, ten PNGs tiling every one of the 235 rooms with its number and
  connections, split at the elevator shafts. Regenerate with
  `dotnet run --project Tools/RoomViewer -- --export-map`.
- **Exported assets replacing hand-drawn art** — the binocular reticle (`--export-target`, #118) and
  the rolling-barrel column (`--export-barrel`, #111) are now decoded from the ROM instead of drawn
  with canvas primitives.
- **Electrified-floor stencils** — per-room masks of the palette slot `PowerSwitchLogic` animates,
  so only the conductor pixels pulse (#112).
- **MapZone** — `idxMapZones` ported, unblocking the radio antenna requirement and the
  `MapZone == 4` bug-warning suppression (#78, and two items of #90).

### Fixed — guard alerts
- Reinforcement cap keyed on the **respawn enemy id** rather than the room's red-alert bit (wrong in
  29 of 96 rooms), counting only that enemy type so guards still on patrol no longer eat the budget;
  rooms 40/41/42/44/48/89/92 now send **jetpack troopers**; `ChkAlarmEnd2`'s rooms-≥-188 and
  room-216 rules added. Full write-up in
  [`docs/alert-system-analysis.md`](docs/alert-system-analysis.md). (#128)

### Fixed — weapons
- Shared 6-slot shot pool: per-weapon spawn caps removed (grenades 2 → 6, mines 3 → 6); the
  `weapondamage.asm` header byte is the `ChkPlayerShots` scan bound, not a cap (#61).
- Rocket / plastic bomb / missile require **shot slot 0** free (#63).
- SMG burst drift negated for horizontal fire (#62); missile steering on a fresh press (#64);
  laser-camera reach extended to the full `LaserLenghts` row (#66); the enemy-drop latch is consumed
  even when slot 0 is occupied (#67); shot speed expressed as the ROM's difficulty formula (#60).

### Fixed — radio, text and UI
- Incoming call suppressed when the first caller cannot answer (#43); `ReplyRequested` cleared on
  tuning (#76); the radio hum returns after a no-reply SEND (#77).
- `TW_Wait`'s full branch ladder — no prompt on auto-advancing texts, mode-0 pages self-advance
  (#44); mode 1 modelled distinctly (#79); skipped texts no longer set their event flags (#80);
  the STAFF roll prints at half speed and silently (#82).
- Keycard number in the HUD (#44); small weapon icons offset +8 (#81); menu cursor seeds the first
  empty slot (#89); Konami logo held 256 iterations and the attract demo plays Theme of Tara (#45);
  password space character (#75); title-skip stop-SFX (#84); elevator dismount facing inverted
  (#85); capture music fades instead of cutting (#86).

### Fixed — rooms, actors and movement
- Rolling barrel: launch direction read the previous room's player position, and the first leg now
  reproduces the ROM's leftward-acceleration quirk (#113); collision box matched to
  `ImpactAreasInfo` row 16.
- Tank idle beats and long-move state (#71); bulldozer's final charge no longer stutters (#72);
  desert shells accelerate sideways and leave a lingering explosion (#73).
- Punch duration 12 → 8 frames (#51); ladder mount/dismount need a fresh press (#52); punch SFX only
  on contact (#55); room 78's second collision shape (#49); guards hidden in the own-room telescope
  view (#87).
- Patrol-path export: table scans no longer read past a room's entry, and alert/silencer guards take
  no path slot — removing three `null` path points that could send a guard to a NaN position (#122).
  `SetDirToPoint` ported literally (#123).
- Telescope: exit returns to the **equipment menu**, so the scope stays active until another item is
  selected (#124). Direction-arrow coordinate corrected (#115).
- Continuing after death inside an elevator restores elevator control mode instead of a free walk
  (#125); punching a wall makes a sound again (#126); rolling-barrel colours corrected to the metal
  drum greys (#127).

### Changed
- `docs/faithfulness-divergences.md` corrected: the telescope "exit to play" row was a bug recorded
  as a deliberate divergence, and three deferred rows are now cleared.
