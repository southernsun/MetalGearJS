# Plan: a game editor for making our own game

**Goal:** an editor in the browser to build your own rooms, enemies, doors, items and texts, play them at once, and share them as one file. The Metal Gear port itself must not change.

## What I found
- Most content is already data in `web/assets`: doors, items, guards with their routes, texts, radio calls, lasers and room connections.
- Rooms are the gap: we only have finished pictures plus a tile grid. The original builds each room from 8 x 6 blocks of 32 x 32 pixels, with 6 block sets and 16 palettes. The editor needs those blocks.
- About 60 checks for one fixed room, and about a dozen room lists, sit in `web/game.js` (water, gas, dark rooms, checkpoints, bosses). These rules must become data too.

## Approach
- One engine, several games: a "game pack" is a folder or zip with rooms, data and pictures. Metal Gear becomes the first pack; `?game=name` starts another one.
- The editor is a separate page, `web/editor.html`, in plain JavaScript without a build step, like the game.

## Steps
1. **Building blocks:** export blocks, tiles and palettes from the disassembly, and draw rooms from them. Check: all 235 rooms match today's pictures, pixel by pixel.
2. **Game packs:** move the fixed room rules into data and load everything from a pack. Check: all tests and the comparison with the original still pass.
3. **Room editor:** paint with blocks, choose a palette, mark walls and water, connect rooms on a map, undo, save.
4. **Things in rooms:** place guards and draw their routes; add doors with cards, items, prisoners, cameras, lasers and gas.
5. **Play button:** test the room you are editing right away, with any weapon or item.
6. **Story:** texts, radio calls, start room, checkpoints, goals, and simple rules such as "guard defeated: door opens".
7. **New assets:** import PNG tiles and figures, with checks on size and number of colours; later also music and sounds.
8. **Share:** export and import one zip file, and a small example game of about 5 rooms.

A first usable version is steps 1 to 5. Bosses come last: each has its own code, so at first you can only place them as they are.

## Risks
- Step 2 touches the whole game; I would do it in small parts, with the full comparison after each part.
- **Rights:** the existing pictures, music and names belong to Konami. Sharing a game made with them has the same legal risk as this project. Packs should therefore also work with only your own assets.

## Questions for you
- Should your game keep the Metal Gear rules (stealth, cards, radio), or do you also want other kinds of play? I assume the same rules.
- Is the editor only for you, or for every visitor of the site? I assume only for you at first, running locally.
- Must it keep the MSX limits (16 colours, 256 x 192 rooms)? I assume yes, for the same look.
- Same repository or a new one? I suggest this one, so the engine stays shared.

---
Status: idea, written 2026-12-30 (v0.19.3). Nothing is built yet.
