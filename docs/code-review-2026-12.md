# Code review — 2026-12-15

A review of `web/game.js` against the disassembly in `../MetalGear`. Baseline was green:
29 suites and 1078 checks. After this pass it is still green, at 29 suites and 1106 checks.

## Method

- Ran the suite and read `docs/README.md`, `SESSION-STATE.md`, `audit-gap-analysis.md` and the open
  issue list (60+ open issues, most already `ready-to-test`).
- Grepped for unregistered approximation markers (`approximat|TODO|stand-in|guess|…`). Only
  already-filed ones came up (#145).
- Re-ran the hand-sized hit-box check from failure mode 3 (`audit-gap-analysis.md`). Every inline
  `Math.abs(… snake.x/y) < N` test was checked against `ActorsShapeTouch` → `ImpactAreasInfo`
  (`data/shapes.asm`) and against the actor's logic-table entry.
- Checked the death and music state machine against `SetDead` (`logic/hud.asm`).
- Checked poison, i-frame, ammo-crate, rank and armor numbers against `GS_Playing`,
  `PlayModeLogic`, `touchenemy.asm`, `items.asm` and `maxammo.asm`. All matched, with no change
  needed.

## Fixed in this pass (v0.11.5)

| # | Wrong implementation | ROM truth | Test |
|---|---|---|---|
| R1 | Dying in a boss fight left the **boss music playing** under the death tune and GAME OVER | `SetDead` queues 44h on the single music channel; it also zeroes `DamageDelayTimer` | `hud` (3 checks) |
| R2 | **Every enemy bullet** used an invented ±7 × −30..+2 box, and the bullet was dismissed on hit | `ActorsShapeTouch`: shape 9 `(0,8,0,0Ch)` for 2Fh and 3Ah–3Eh, and shape 0Fh `(0,18h,0,18h)` for 2Bh. Nothing dismisses a bullet on touch | `hud` (9 checks) |
| R3 | Desert air shell hit box 20 × 20 | shape 0Fh, 24 × 24 | `midbosses` |
| R4 | Fire Trooper flame hit box 8 × 8 | shape 9, 8 × 12 | n/a: same mechanism as R2 |
| R5 | One shared 12 × 16 contact box for tank, bulldozer, Arnold and Fire Trooper | 0Dh `(8,18h,0,20h)`, 0Ch `(F0h,10h,0,20h)`, 08h `(0,8,0,10h)`, 13h `(4,10h,0,8)` | `midbosses` (5 checks) |
| R6 | Fake Madnar trap trigger centred on his feet | 18h `(F8h,10h,0,10h)`: 8px above | `madnar` (2 checks) |
| R7 | Tank cannon shell **burst with an explosion when it reached Snake's Y** | ID 17h runs `DummyLogic2`: it just falls, hurts through 0Fh, and leaves at the bottom | `midbosses` (3 checks) |

Each new check was confirmed to **fail on the old code** and pass on the new. The post-mortem is in
`audit-gap-analysis.md`, under failure mode 3 ("2026-12 code review").

## Still open: known wrong implementations, not yet fixed

These are filed `faithfulness` issues that are **not** `ready-to-test`. The ROM behaviour is still
missing from the port.

| Issue | Summary | Notes |
|---|---|---|
| #147 | `ID_GUARD_ELEVATOR` exported as a plain stationary guard | exporter + logic |
| #146 | `Guard1/2/3ExitedLorry` never set; the lorry emerge/return system is unported | needs a lorry-guard state machine |
| #145 | Ending cinematic stand-in assets (explosion flash, black room-251 backdrop) | asset decode |
| #144 | Floor items drawn from the HUD icon sheet, not `GfxItems` | asset decode + draw |
| #143 | Snake's death animation approximates sprites 39h–3Ch | sprite decode |
| #142 | Shotgun blast spread hand-set, not `idxSprOffsets` | **positions fixed in 0.11.5** (SprOffsets5 = one frame at -8,-8); frame-4 art still needs a WebExporter pass |
| #141 | Infrared goggles use a CSS grayscale filter, not `RoomPalette10` | palette port |
| #140 | Door-opening animation is one vertical wipe; the ROM has four directions and two durations differ | render port |
| #139 | ~~Rescued prisoners not persisted across a continue~~ | **fixed in 0.11.5**: `rescued` added to the snapshot; 3 checks in `checkpoints` |
| #138 | Snake can walk over parts of the enterable lorries | collision. Lorry interiors (e.g. room 199) look correct in the export, so the gap is likely in the parked-lorry exterior rooms and belongs with the #137 collision refactor |
| #68 | BCD stored as integer affects keycard ID display and cheat caps | representation |
| #90 | Tracking: behaviours deferred until a prerequisite system exists | umbrella |

## Recommended next order

1. **#139**: one field in the checkpoint snapshot, and it changes rank progression.
2. **#138**: collision, so it is felt in play.
3. **#142, #141**: small data ports with clear ROM tables.
4. **#140, #143, #144, #145**: decode work through `Tools/MetalGearGfxViewer`.
5. **#146, #147**: larger lorry and elevator-guard systems.

## Second pass (same day)

- Swept numeric constants with no ROM citation and every inline Snake hit test: nothing new beyond
  the first pass.
- Checked player walk speed (PlayerMovSpeed 200h = 2px/iteration), enemy-bullet clearing on room
  change (done in `buildGuard`), and the per-weapon guard damage table: all match.
- **Found and fixed:** seven run-long latches whose ROM bytes lie inside the `StoreGameStat` blocks
  were not in `serializeProgress`: EquipBagTaken (Equipment+89h), MachGunStatus/ShotGunnerStat speech
  bits (GameDataArea+30h/+31h), DoorBuild2LockedF (+2Ch), OpenBigBossDoor (+10h), JeniRocketF (+61h),
  JeniOpenDoorF (+63h). Offsets computed from `Variables.asm`. 3 checks in `checkpoints`.
