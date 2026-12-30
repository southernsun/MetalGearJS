# Side-by-side comparison with the original (`Tools/z80`)

Plays the original game and `web/game.js` next to each other: same room, same place, same keys, same random numbers. After
every step it compares their state and reports the first step that differs. Nobody has to think of what to check, and nobody
has to play.

```
node Tools/z80/run.mjs                     every room, seeds 0-2 (about 25 seconds)
node Tools/z80/run.mjs --seeds 1-8         other random runs
node Tools/z80/run.mjs --rooms 60-63       a few rooms
node Tools/z80/run.mjs --deep              1200 steps instead of 300, Snake cannot die, any side, any rank
node Tools/z80/run.mjs --menus             visits to the menus, the radio and the telescope, with any inventory
node Tools/z80/run.mjs --exits --seeds 1-7 the seed is a way out: every door, every wall to break, every open side
node Tools/z80/run.mjs --story             an alarm that is on, bosses defeated or not, prisoners freed or not
node Tools/z80/run.mjs --hunt              a bot plays: it goes after items, prisoners, enemies, doors and walls (also with --story)
node Tools/z80/run.mjs --missions          63 places in the story: bosses, bombs, parachute, lifts, ladders (list: MISSIONS in compare.mjs)
node Tools/z80/screens.mjs                 the title with its four demos, the start and intro, continuing from 12 checkpoints, the passwords, the ending
node Tools/z80/pictures.mjs                the PICTURES of all rooms, pixel by pixel (options below)
node Tools/z80/golden.mjs                  write the recording for the automatic test again
```

Output: `room 7 seed 1 step 406  (original | ours)  budget: 2 | 3; guard: 112,120 | 112,120 80,160`.

## What it needs

`../MetalGear/MetalGear.lst`, the listing the assembler makes of the disassembly (not in git). Without it `run.mjs` says
SKIPPED. No game data is stored in this repo.

`web/original.headless.mjs` needs nothing: it replays our game against `golden.gz`, a recording of the original for 527 scenes
and 269,717 steps (every room walking, each room once with a menu, an exit or an alarm, all missions, and the bot in 39 rooms). That file holds two flags, the frame counter and a 16-bit checksum of the state per step, no game data. It is
part of `node Tools/test.mjs` and of the tests on GitHub. When it fails it names the `run.mjs` command that shows the difference.

## How it works

| File | Does |
| --- | --- |
| `build-rom.mjs` | rebuilds the game from the listing, with the address of every label; the checksum proves it is the real cartridge |
| `z80.mjs` | the processor |
| `msx.mjs` | memory banks, keyboard, the interrupt, and as much of the video chip as the game reads back; `Msx.seen` marks every routine that ran |
| `compare.mjs` | puts both games in a room, presses the same keys, reads the state of both, compares |
| `run.mjs` | all rooms, over several processes |
| `screens.mjs` | what comes before and after the game; also the steps in `screens.gz` |
| `pictures.mjs` | compares what both games draw |
| `canvas.mjs` | the small part of a browser canvas our game draws with |
| `sounds.mjs` | the sound driver: every register of the sound chip, after every tick |
| `golden.mjs` | records the original for the automatic test |

**Random numbers.** The original reads the processor's R register, which only counts to 127. The emulator returns a number we
choose, the same one for a whole step, and our `rndByte()` gets the same.

**Time.** One step is one iteration of the original's main loop (two frames while playing, one in menus and texts). How long an
iteration takes on the real machine is not simulated; see "Slowdown in busy rooms" in
[faithfulness-divergences](../faithfulness-divergences.md).

**What is compared.** Room, game mode, control mode, place, direction, life, damage delay, alarm, reinforcement timer and budget,
weapon, item, rank, the whole inventory, the cursor of a menu, frequency and lamps of the radio, the lift, the countdown, the place of every enemy, enemy shot and camera, Snake's own shots, and every sound the game asks for (`s2c` = start sound 2Ch,
`f2c` = fade out and then start 2Ch, `r` = back to the saved music). **Not** compared here: pictures (see below), the chip itself (`sounds.mjs`),
the words of a text and saving on tape.

## Pictures

```
node Tools/z80/pictures.mjs --rooms 60-63 --seeds 1-3 --every 5 --out folder
node Tools/z80/pictures.mjs --missions --every 12        also --hunt, --story and --exits, as with run.mjs
node Tools/z80/pictures.mjs --menus                      the menus, the radio and the telescope
node Tools/z80/pictures.mjs --title --every 9            the logo, the title and the four demos
node Tools/z80/pictures.mjs --start                      a new game: PLAY START, the opening, the first steps
```

It plays the same scenes, makes a picture of the original from its video memory, sprites and palette, lets `web/game.js` draw on
`canvas.mjs`, and lists every step where a pixel differs: `room 16 seed 2 step 41 all 54,85 16x32 (12)` = place, size and number of
pixels. `golden.mjs screens` stores checksums of 680 pictures of the title and the opening (`screen-pics.gz`) for the automatic test.
With `--out` it saves original, ours and the difference side by side. `--layer back` leaves the sprites out.

Differences that stay: the first picture of a menu or of the logo after a demo (loading, which is not simulated), room 16 (for one step the original shows a guard with the picture of a barrel, a leftover in a register), a few
pixels where guards overlap (which of their sprites is in front), and rooms where the bot arrives without the room's sprites being
loaded (121), which cannot happen in play.

## Results

First run (v0.13.13): almost no room lasted 300 steps. Since v0.14.0: seeds 0-10 are the same in all 220 rooms, and so are two
`--deep` runs (440 scenes, 493,487 steps). Since v0.14.1 also 880 `--menus`, 847 `--exits` and 660 `--story` scenes. Since v0.14.2 also 1,980 `--hunt`,
880 `--hunt --story` and 636 `--missions` scenes. Rooms without a free spot are skipped (2 of 222).
