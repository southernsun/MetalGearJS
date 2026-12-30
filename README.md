# Metal Gear — Browser Port (MetalGearJS)

[![tests](https://github.com/southernsun/MetalGearJS/actions/workflows/test.yml/badge.svg)](https://github.com/southernsun/MetalGearJS/actions/workflows/test.yml)

A playable, faithful **browser reimplementation** of *Metal Gear* (Konami, MSX2, 1987,
cartridge code RC750) in vanilla JavaScript + Canvas — **no build step, no framework**. Snake
infiltrates Outer Heaven; you sneak past guards, collect gear, take down the bosses, and
destroy Metal Gear. Behaviour is ported routine-by-routine from the original MSX disassembly,
not reinvented.

**Play it at [metal-gear.nl](https://www.metal-gear.nl/)**, or run it yourself (see below).

> **Status:** the game is complete, from the title to the ending, and plays like the original in every comparison we have. It is still
> below version 1.0: small bugs can turn up, and a few differences are there on purpose
> ([the list](docs/faithfulness-divergences.md)). What changed in each version is in the [changelog](CHANGELOG.md). Bug reports are welcome.

<p align="center">
  <img src="docs/screenshots/gameplay.png" width="420" alt="Gameplay: Snake creeping through a vehicle yard, with the LIFE bar and CLASS rank HUD at the bottom">
  &nbsp;
  <img src="docs/screenshots/lasers.png" width="420" alt="A basement room of laser cameras with their infrared beams revealed by the goggles">
</p>
<p align="center"><sub>Left: stealth in the connected world. Right: laser cameras revealed with the infrared goggles.</sub></p>

## What you're looking at

This is the **whole game**, running in your browser:

- **The full world** — the title with its demos, the scripted intro, and all 235 rooms of Outer Heaven
  connected on foot and by elevator: the buildings, the basement, the desert and the roof.
- **Stealth & combat** — guard patrols with line-of-sight, the alert/red-alert system and
  card-budgeted reinforcements, prisoners to rescue (and a CLASS rank that goes up/down).
- **The arsenal & gear** — handgun/suppressor, SMG, grenades, rockets, mines, plastic bombs,
  the remote-guided missile; cardboard box, infrared goggles, gas mask, cards, rations.
- **Systems** — keycard doors, elevators, laser/camera corridors, the radio/transceiver,
  the capture → prison-escape arc, hazards (gas, pitfalls, electric floors, rolling barrels),
  the secret passwords, and the endgame countdown + ending.
- **The bosses** — the Shotgunner, Machine Gun Kid, Hind D, the Tank, the Bulldozer, Fire Trooper, the
  Arnolds, Coward Duck, Metal Gear itself and Big Boss.
- **The sound** — the original's own music and effects, played live by a port of its sound driver and of the
  MSX sound chip. There are no sound files.
- **Saved games** — as many as you like, with a picture and a name.

**How faithful?** Constants, formulas and state machines come straight from the `.asm` (each port cites its source routine).
The original game's own code also runs next to this one, with the same keys and random numbers, and a tool compares every step, the
pictures and the sounds ([`docs/tools/z80-compare.md`](docs/tools/z80-compare.md)). Every room, the boss fights, the menus, the title, the
opening and the ending play the same; what differs on purpose is listed in
[`docs/faithfulness-divergences.md`](docs/faithfulness-divergences.md). 34 test suites with about 2,000 checks guard all this.

## Play it

The browser blocks `fetch()` from `file://`, so the game is served over HTTP. With
[Node.js](https://nodejs.org/) 18+ installed:

    node web/serve.js          # serves http://localhost:8099 (honors $PORT)

Then open **http://localhost:8099**. The game boots through the title sequence (Konami logo →
the METAL GEAR logo swoop → "PUSH SPACE KEY"); **press any key** to skip the boot, then
**Space** or **M** to start (it plays the scripted intro first). The first keypress also
unlocks audio (browser policy), so an untouched boot runs silent. Nothing to install or build; the
game runs on the assets already in `web/assets/`.

### Controls

| Action | Keys |
|--------|------|
| Move | Arrows / WASD |
| Punch | M |
| Fire | Space |
| Weapon menu / Item menu | Q / E (move the cursor to select — no confirm key, like the ROM) |
| Select weapon / holster | 1–7 / 0 · cycle item: I |
| Radio (transceiver) | R (←/→ tune, ↑ = SEND; R exits) |
| Save, load or continue | [ (on many keyboards the key to the right of P), or the **Saved games** button |
| Pause | P (while you play; not on the title, in menus or during a text) |
| Advance / dismiss text | M or Enter (a press mid-print skips to the next page) |
| Continue on the GAME OVER screen | C |
| File a bug report | B (see below) |

The F-keys of the MSX are on letters here, so F5, F11 and the others keep working as usual in your browser.

### Saving and loading

Press **[** or click **Saved games** below the game. The game stops and you choose: save, load or continue. You can keep several
games, each with a name. You can save as soon as you can move Snake (not in a menu or during a text, in elevators, on the escape
ladders or during the parachute jump); loading works at any moment. The last checkpoint is kept by itself. Everything is stored in
your browser, so it is gone when you clear the site's data.

### Reporting a bug

Press **B**: the last ~20 seconds (picture and sound) are kept, and you can add a short description. Submit saves the clip to your
downloads and opens a prefilled GitHub issue; drag the clip into it and submit. It needs a GitHub account, but no token or server
setup. A fork can change the target with `BUG_REPO` in `web/game.js`.

### Dev hooks (URL options)

Append these to the URL for testing. All are `?query` params (combine with `&`) except
`#auto`, which is a hash — e.g. `http://localhost:8099/?room=20&arsenal` or
`?room=118&arsenal&mgko`.

| Option | Effect |
|--------|--------|
| `?room=<n>` | Jump straight to room `n`, Snake placed on open floor (ladder rooms 224–226 enter ladder mode; water rooms enter swim mode). Skips the title. |
| `?showroom` | Show the number of the room, top right. The **N** key does the same while playing. |
| `#auto` | Autostart — skip the title boot. |
| `?arsenal` | Grant every weapon with ammo + the suppressor, 3 rations, **all 8 keycards**, gas mask, flashlight, antidote, bomb suit, parachute, and cigarettes — for boss/dev testing without the collection walk. |
| `?goggles` | Grant + select the infrared goggles (reveals laser beams, e.g. `?room=24&goggles` — the right-hand screenshot above). |
| `?capture` | Drop Snake inside room 8's capture-trigger zone (exercises the capture → prison-escape arc). |
| `?alert` | Force the guard alert. |
| `?red` | Force a red alert (arms reinforcements). |
| `?sleep` | Make the current room's guard start asleep (to exercise sleep/wake). |
| `?collision` | Tint solid/collision tiles. |
| `?perf` | Show speed figures: frames per second, update and draw times. |
| `?mgko` | Destroy Metal Gear on spawn (use with `?room=118`) — shortcut to the Big Boss / countdown / escape / ending without the 16-bomb puzzle. |
| `?help` | Show all options and keys in the page. |

See [`docs/SESSION-STATE.md`](docs/SESSION-STATE.md) for deeper notes on each.

---

## For contributors

### Relationship to the disassembly

This repository is the **JavaScript/web port and its asset toolchain**. The original MSX
disassembly (the `.asm` sources — `constants/`, `data/`, `gfx/`, `logic/`, `sound/`,
`MetalGear.asm` — plus the `room_images/` reference screenshots) lives in a **separate repo**:

> **[southernsun/MetalGear](https://github.com/southernsun/MetalGear)** — a fork of
> [GuillianSeed/MetalGear](https://github.com/GuillianSeed/MetalGear).

The **playable game** (`web/`) is self-contained — it runs on the pre-exported assets checked
into `web/assets/`, so you do **not** need the disassembly to play. You only need it to
**re-export assets** or run the C# viewers (they read the real `.asm`/data tables). Clone it
as a **sibling** of this repo so it sits at `../MetalGear`:

    GitHub/
    ├── MetalGearJS/        # this repo
    └── MetalGear/          # the disassembly (southernsun/MetalGear)

The tools default to `../MetalGear`; override the location with the `MG_ROM_DIR` environment
variable if you keep it elsewhere.

### Repository layout

- [`web/`](web/) — the playable browser port (`game.js`, `sound.js`, `index.html`, `serve.js`) and its
  pre-exported assets ([`web/assets/`](web/assets/)), plus the headless test suites.
- [`Tools/`](Tools/) — the asset pipeline and viewers (**require the disassembly sibling**):
  - `Tools/*.mjs` — Node exporters/auditors that parse the `.asm` data tables into
    `web/assets/*.json` (items, radio, texts, actors, lasers, elevators, sound, …).
  - `Tools/z80/` — plays the original game beside ours and reports the first difference in state, picture or sound.
  - `Tools/RoomViewer/`, `Tools/MetalGearGfxViewer/`, `Tools/MetalGearSpriteMover/`,
    `Tools/ThemeOfTaraPlayer/` — .NET 8 (Windows) viewers and a music player; the viewers also export
    the pictures of the game headlessly.
  - `Tools/coverage/`, `Tools/audit/` — generate the coverage and per-room/sound audit docs.
- [`docs/`](docs/README.md) — documentation: ROM internals (`docs/rom/`), the C# tools
  (`docs/tools/`), and the browser port & audits. **Start at [`docs/README.md`](docs/README.md);**
  for the port specifically, [`docs/SESSION-STATE.md`](docs/SESSION-STATE.md).
- [`examples/`](examples/) — spriters-resource sprite/tileset rips used as reference material.
- `MetalGear.sln` — Visual Studio solution for the four C# tools.

### Tests

About 2,000 checks in **34 headless suites** ([`web/*.headless.mjs`](web/)) load the real `game.js` under `node:vm`. One of them
replays our game against a recording of the original: 527 scenes, 269,717 steps. GitHub runs all suites on every push. Run them:

    node Tools/test.mjs                # all; add names to filter, e.g. "doors rank"

With the disassembly beside this repo, assembled so that `MetalGear.lst` exists, you can also compare with the original itself:

    node Tools/z80/run.mjs             # every room (more: --menus, --exits, --missions, --story, --hunt, --deep)
    node Tools/z80/pictures.mjs        # the pictures of every room, pixel by pixel
    node Tools/z80/screens.mjs         # title, demos, opening, passwords, ending

### Asset pipeline

The assets in `web/assets/` are already exported and checked in, so playing needs nothing
else. To **regenerate** them, clone the disassembly as a sibling (`../MetalGear`, see above),
then:

- **Node exporters** (no .NET needed) parse the `.asm`/data tables, e.g.:

      node Tools/export-items.mjs        # data/itemsinrooms.asm  -> web/assets/items.json
      node Tools/export-texts.mjs        # data/texts.asm         -> web/assets/texts.json
      node Tools/export-actors.mjs       # data/actorsinrooms.asm -> web/assets/actors.json

  (also `export-radio`, `export-radiocalls`, `export-elevators`, `export-lasers`,
  `export-guard-palettes`, `export-respawn`, `export-sound`, …). If the disassembly isn't found, the script
  errors with how to fix it (`MG_ROM_DIR` / sibling clone).

- **C# tools** (Windows, [.NET 8 SDK](https://dotnet.microsoft.com/)) export the graphics headlessly, e.g.:

      dotnet run --project Tools/RoomViewer -- --export-web           # rooms/collision/doors/HUD/font
      dotnet run --project Tools/MetalGearSpriteMover -- --export-web  # Snake sprites

  See [`docs/SESSION-STATE.md`](docs/SESSION-STATE.md) for the full export command list and
  each tool's own `README.md` for running it interactively.

### ROM coverage

[`docs/rom-coverage.md`](docs/rom-coverage.md) tracks, per gameplay component, how much of the
original ROM has been reimplemented (currently **91% strict / 96% blended**, zero `todo`s). It
is generated from a curated map
([`Tools/coverage/coverage-map.json`](Tools/coverage/coverage-map.json)) plus routine labels
parsed from the disassembly:

    node Tools/coverage/refresh.mjs
    node Tools/coverage/coverage.mjs

## Legal notice

This repository is provided "as is" for **educational purposes only**. Metal Gear is a
trademark of Konami; any non-educational use may be illegal if you do not own an original copy
of the game. The original disassembly is © its respective authors (see
[southernsun/MetalGear](https://github.com/southernsun/MetalGear) /
[GuillianSeed/MetalGear](https://github.com/GuillianSeed/MetalGear)).
