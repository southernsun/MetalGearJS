/*
 * Metal Gear (MSX2) — Solid Snake browser prototype.
 *
 * Renders an exported room background, walks Snake around it with the original
 * walk/idle animation and tile collision, and lets him punch (with the exported
 * punch sound effect). All assets are pre-exported static files under assets/ —
 * this script does no ROM decoding of its own.
 *
 * Faithfulness notes (sources are in the disassembly):
 *  - Directions match the ROM: 1=Up, 2=Down, 3=Left, 4=Right (PlayerDirection).
 *  - Collision uses Snake's size/shape 0 box, two probe points per direction,
 *    ported from logic/collisions.asm (BoxColliderDat) — the player movement
 *    code calls ChkTileCollision_ with B=0 (Banks0123.asm ChkPlayerColl).
 *  - The collision map marks a tile solid when its tile number's bit is set in
 *    the room's CollisionTiles bitmap (see room-collision.json).
 */

'use strict';

// ---- Version ---------------------------------------------------------------
// SINGLE SOURCE OF TRUTH for the build the player is running. Surfaced in three places:
//   1. the page footer (index.html #version) — so a viewer can read it without opening devtools,
//   2. every B bug report's metadata -> the GitHub issue table, so a report says which build it came
//      from (the whole point: reports arrive from a deployed site, not from a dev checkout),
//   3. a console banner on load.
// The site deploys as STATIC files (web/deploy/DEPLOY.md — copy the folder, no build step), so this
// is hand-maintained rather than injected. Bump it in the same commit as the change it describes:
//   PATCH  fixes only          MINOR  new behaviour/systems          MAJOR  reserved for 1.0
// APP_BUILD is the date of that bump — it is what tells you whether the server has the newest copy.
const APP_VERSION = '0.16.0';
const APP_BUILD = '2026-12-30';
const APP_VERSION_FULL = `v${APP_VERSION} (${APP_BUILD})`;

// ---- Display ---------------------------------------------------------------
const VIEW_W = 256, VIEW_H = 192;   // native SCREEN 5 page (a room is 256x192)
const HUD_H  = 20;                  // bottom HUD strip (the ROM HUD sits at screen Y 192-211)
const SCALE  = 2;                   // integer upscale (2x native 256x212 -> 512x424 display)
// The MSX2 VDP shows a sprite one line BELOW the Y in its attribute table, and the ROM writes plain Y + offset
// (UpdateActorSprDat Banks0123.asm:5858, SetSnakeSprAtt :5406, SetShotSpr2 :5608, SetElevatorSpr). So every
// real sprite is drawn 1px lower; background tiles (room, doors, items, pits, the "!") are not.
const SPRITE_LINE = 1;
const TICK_HZ = 60;                 // logical update rate (the game ran at 60Hz)
const TICK_MS = 1000 / TICK_HZ;

// ---- Tunables (movement feel — see tasks 8.3) ------------------------------
const SPEED        = 2;    // PlayerMovSpeed = 200h: pixels per iteration
const WALK_TICKS   = 6;    // SetSprWalk2 / SetSprLadder2: `cp 6` iterations per walk frame
// SetSprIdle (Banks0123.asm:9713) resets PlayerFrameNum to 0, the STANDING frame. SetSprWalk2 only moves on
// every 6th iteration, then every 6: frames 0, 1, 2, 1, 2... walkPhase: 2 = standing (frame 0), 0 = frame 1,
// 1 = frame 2.
// On screen the pose runs ONE ITERATION ahead of the position: LoadSnakeSprs writes the patterns straight to
// VRAM (SetSnakeSprPatt), but the attributes go through the double buffer that SwapSprBuffer shows an iteration
// later. So he glides 4 iterations in the standing pose, as in a video of the original: the timer starts 1 ahead.
const WALK_STANDING = 2;
let WALK_LEAD = 1;           // Tools/z80/pictures.mjs compares pose and place of the same iteration and sets 0
function stopWalkAnim(lead = WALK_LEAD) { snake.heldPose = null; snake.animTimer = lead; snake.walkPhase = WALK_STANDING; }
function stepWalkAnim(ticks = WALK_TICKS) {
  snake.heldPose = null;
  if (++snake.animTimer >= ticks) { snake.animTimer = 0; snake.walkPhase = snake.walkPhase === 0 ? 1 : 0; }
}
// SetSprDeepWater uses the same two counters: every 4th iteration the next frame, and until the first change he keeps the
// sprite he came with.
function stepDeepWater() {
  snake.animTimer = (snake.animTimer + 1) & 0xFF;
  if (snake.animTimer !== 4) return;             // `cp 4 / ret nz`
  snake.animTimer = 0; snake.deepFrame ^= 1; snake.deepSprite = 'deepwater-' + (1 + snake.deepFrame);
}
const PUNCH_TICKS  = 8;    // chkPunch (Banks0123.asm:8949) sets PunchCnt = 8 and PunchLogic2 decrements
                           // it once per ROM ITERATION (2 frames), so control stays in PUNCH for 8
                           // iterations. Measured in an
                           // openMSX trace: PlayerControlMod = 1 for exactly 16 frames per punch.
                           // (Was 8: half the ROM lock, the differential trace's first real find.)
                           // chkPunchOpenDoors is gated to iteration boundaries so a punch still costs
                           // a breakable wall 8 life, as in the ROM. (#51)
const SPAWN_X = 128, SPAWN_Y = 157; // Snake's start in room 0 — open floor, free to move all directions
// Where Snake lands after a non-door room crossing, from the ROM's EntryRoomXY table
// (logic/nextroom.asm SetRoomEntryXY: dw 0B800h,1200h,0F200h,0C00h indexed by NextRoomDirect
// 1=Up,2=Down,3=Left,4=Right — high byte = pixel). The entry AXIS snaps to these; the
// perpendicular axis is preserved from the exit. NB the table is ASYMMETRIC (up 184 / down 18
// aren't VIEW_H∓margin), so don't derive it from a single margin.
const ENTRY_UP_Y = 0xB8;    // 184 — entering a room going up (land near the bottom)
const ENTRY_DOWN_Y = 0x12;  // 18  — entering going down (land near the top)
const ENTRY_LEFT_X = 0xF2;  // 242 — entering going left (land near the right edge)
const ENTRY_RIGHT_X = 0x0C; // 12  — entering going right (land near the left edge)
// Where Snake crosses to the neighbour room, from the ROM's ChkExitRoom (Banks0123.asm:9418):
// PlayerX < 12 -> left, >= 244 -> right; PlayerY < 16 -> up, >= 186 -> down. The crossing fires at
// these edges, NOT at the screen border — exiting ~12px sooner leaves the correct amount of travel
// in the next room (and pairs with the ENTRY_* values so a fresh entry never immediately re-exits).
const EXIT_LEFT_X = 12, EXIT_RIGHT_X = 244, EXIT_UP_Y = 16, EXIT_DOWN_Y = 186;
const crossesEdge = (dir, x, y) =>
  dir === 'left' ? x < EXIT_LEFT_X : dir === 'right' ? x >= EXIT_RIGHT_X :
  dir === 'up'   ? y < EXIT_UP_Y   : dir === 'down'  ? y >= EXIT_DOWN_Y : false;
// Per-type door-open animation length: EraseDoorDat's counters (logic/doors/erasedoor.asm:550) give 25 lines
// north, 33 south, 36 west, 36 east and 13 for the elevator, up to SetDoorOpen. (#105) One line per ITERATION =
// 2 ticks (a video of the original: 28px of a south door in 54 frames), after one iteration of InitOpenDoor.
const DOOR_OPEN_TICKS_BY_TYPE = { 1: 50, 2: 66, 3: 72, 4: 72, 5: 26 };
const WALL_BREAK_TICKS = 2;   // a wall: InitOpenDoor and then RestoreSavedTiles, all at once
const DOOR_INIT_TICKS = 2;    // InitOpenDoor: sets the counter and plays the SFX, erases nothing yet
const DOOR_OPEN_TICKS = 50;   // fallback / drawDoors progress denominator

// ---- Per-actor attribute tables (issue #48) --------------------------------
// The ROM keys an actor's HP and contact damage off its actor ID (constants/Enums.asm), via
// flat tables indexed by (ID-1). The port previously flattened these into shared scalars
// (GUARD_LIFE/TOUCH_DAMAGE/BULLET_DAMAGE), which silently gave non-guard actors the guard
// defaults. These are the real ROM tables — read HP/touch-damage through them so per-actor
// values are data, not code. (Touch-SHAPE and the AlertRespawnTimer seeds are handled at their
// own sites; the contact boxes come from touchShape() below.)
const ID_JETPACK_TAKEOFF = 0x14;
const ID_CAMERA = 0x06, ID_JETPACK_SWITCH = 0x15, ID_JETPACK = 0x16, ID_DOG = 0x19, ID_DOG_BASEMENT = 0x1B;
const ID_SCORPION = 0x1F, ID_FLAME = 0x25, ID_HIND_D = 0x26, ID_POWER_SWITCH = 0x2C, ID_CAMERA_LASER = 0x35;
const ID_TANK = 0x09, ID_BULLDOZER = 0x12, ID_ARNOLD = 0x1A, ID_FIRE_TROOPER = 0x24;
const ID_GUARD_MEDIUM = 0x05, ID_GUARD_FAST = 0x1E, ID_GUARD_ALERT = 0x0A, ID_GUARD_REDALERT = 0x0B, ID_SHOOTER = 0x0D;
const ID_GUARD_ELEVATOR = 0x0E, ID_GUARD_EXIT_LORRY = 0x13, ID_GUARD_SWITCH = 0x18, ID_LORRY_SHOOTER = 0x1C, ID_SENTINEL = 0x30;
const ID_GUARD_SLOW = 0x04, ID_LAND_MINE = 0x07, ID_GUARD_SILENCER = 0x39, ID_PRISONER1 = 0x31;
const ID_BIG_BOSS = 0x20, ID_MACH_GUN_KID = 0x22, ID_COWARD_DUCK = 0x29;
const ID_SGUNNER_SHOT = 0x2B, ID_GUARD_BULLET = 0x2F, ID_BULLET_HORIZ = 0x3A, ID_BULLET_VERT = 0x3B;
const ID_TANK_SHELL_AIR = 0x0C, ID_TANK_SHELL_BOSS = 0x17, ID_LASER_SHOT = 0x36;
const ID_SHOT_M_GUN_KID = 0x3C, ID_BULLET = 0x3D, ID_TANK_BULLET = 0x3E, ID_BOOMERANG = 0x3F;

// idxActorLife (data/actorspriteattr.asm:127) — default LIFE seeded by SetupActor, indexed (ID-1).
const ACTOR_LIFE = [
  0xFF,0xFF,0xFF,0x02,0x02,0x05,0xFF,0x1E,0x37,0x02,0x04,0x02,0x04,0x04,0x02,0xFF, // ID 0x01-0x10
  0x02,0x28,0x02,0x02,0x02,0x02,0xFF,0x02,0x02,0x28,0x02,0x02,0x80,0x02,0x02,0x28, // ID 0x11-0x20
  0x14,0x14,0xFF,0x1E,0xFF,0x64,0xFF,0xFF,0x14,0xF0,0x14,0x02,0x02,0x02,0x02,0x02, // ID 0x21-0x30
  0x02,0x02,0x02,0x02,0x02,0x02,0x02,0x02,0x04,0x02,0x02,0x02,0x02,0x02,0x02,0x02, // ID 0x31-0x40
];
// ActorTouchDamage (data/shapes.asm:36) — damage dealt to Snake on contact, indexed (ID-1).
// 0xFF here is a crush/instakill (tank, bulldozer, pitfall). All enemy bullets (0x2B/0x2F/0x3A-0x3E)
// are 8; the boomerang (0x3F) is 0x10.
const ACTOR_TOUCH_DMG = [
  0x00,0x00,0x00,0x02,0x02,0x00,0x10,0x00,0xFF,0x02,0x02,0x20,0x02,0x02,0xFF,0xFF, // ID 0x01-0x10
  0x00,0xFF,0x02,0x02,0x02,0x02,0x20,0x02,0x02,0x08,0x02,0x02,0x00,0x02,0x02,0x08, // ID 0x11-0x20
  0x04,0x04,0x00,0x04,0x08,0x00,0x00,0x00,0x04,0x00,0x08,0x00,0x00,0x00,0x08,0x02, // ID 0x21-0x30
  0x00,0x00,0x00,0x00,0x00,0x10,0x00,0x00,0x04,0x08,0x08,0x08,0x08,0x08,0x10,0x00, // ID 0x31-0x40
  0x10,                                                                            // ID 0x41
];
const actorLife = (id) => ACTOR_LIFE[id - 1];
const actorTouchDmg = (id) => ACTOR_TOUCH_DMG[id - 1];
// NumSprEnemies (data/actorspriteattr.asm:6), indexed (ID-1): how many of the 22 enemy sprites an actor takes.
const NUM_SPR_ENEMIES = [
  0, 2, 0, 4, 4, 2, 2, 2, 18, 4, 4, 4, 4, 4, 18, 0,    // ID 0x01-0x10
  8, 18, 4, 6, 6, 6, 2, 4, 4, 8, 4, 4, 0, 4, 2, 4,     // ID 0x11-0x20
  4, 4, 0, 4, 2, 8, 0, 0, 4, 8, 4, 0, 4, 0, 2, 4,      // ID 0x21-0x30
  4, 4, 4, 4, 2, 10, 4, 4, 4, 2, 2, 1, 2, 1, 1, 2,     // ID 0x31-0x40
  4,                                                   // ID 0x41
];
// ActorsShapeTouch (data/shapes.asm:27), indexed by actor ID - 1; FFh = never touches.
const NO = 0xFF;
const ACTOR_SHAPE_TOUCH = [
  NO, 0x07, NO, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0D, 0x08, 0x08, 0x0F, 0x08, 0x08, 0x10, NO,
  NO, 0x0C, 0x08, 0x08, 0x08, 0x08, 0x0F, 0x08, 0x19, 0x08, 0x19, 0x08, 0x08, 0x08, 0x08, 0x08,
  0x08, 0x1A, 0x08, 0x13, 0x09, NO, 0x0F, 0x08, 0x08, NO, 0x0F, 0x08, 0x08, 0x0F, 0x09, 0x08,
  0x17, 0x17, 0x17, 0x17, 0x08, 0x09, 0x18, 0x17, 0x08, 0x09, 0x09, 0x09, 0x09, 0x09, 0x0F, NO,
  0x16,
];
// ImpactAreasInfo (data/shapes.asm:47): offset Y, distance Y, offset X, distance X.
const IMPACT_AREAS = [
  [-16, 16, 0, 8],  [0, 20, 0, 20],  [0, 8, 0, 8],  [-24, 24, 0, 24],
  [-32, 32, 0, 16],  [-32, 16, 0, 16],  [-36, 32, 0, 16],  [0, 8, 0, 16],
  [0, 8, 0, 12],  [16, 12, 0, 8],  [-48, 48, 0, 32],  [-16, 16, 0, 32],
  [8, 24, 0, 32],  [-24, 24, 0, 32],  [0, 24, 0, 24],  [20, 16, 0, 16],
  [72, 72, 0, 12],  [72, 72, 0, 16],  [4, 16, 0, 8],  [20, 8, 0, 12],
  [0, 16, 0, 16],  [-8, 20, 0, 20],  [16, 24, 0, 24],  [-8, 16, 0, 16],
  [-8, 32, 0, 32],  [0, 12, 0, 12],  [-4, 8, 0, 12],  [0, 20, 0, 16],
];
// The box in which Snake's feet touch an actor. The value in ActorsShapeTouch IS the 0-based row: ChkTouchEnemy2
// (touchenemy.asm:83) tests for FFh with `inc a` and leaves value+1 in A; GetShapeInfo takes that 1 off again.
// Always go through here: rows picked by hand were off by one for every bullet and most bosses until 0.13.2.
const boxOf = (table, id) => {
  const row = table[id - 1];
  if (row === NO) return { offY: 0, distY: 0, offX: 0, distX: 0 };    // never hit
  const [offY, distY, offX, distX] = IMPACT_AREAS[row];
  return { offY, distY, offX, distX };
};
const touchShape = (id) => boxOf(ACTOR_SHAPE_TOUCH, id);
// Where Snake's weapons hit an actor (ChkPlayerShots, damagetoenemy.asm): ActorShapeProject for the hand gun, SMG,
// rocket and missile, ActorShapeExpl for the grenade, mine and plastic bomb (data/shapes.asm:5, :17). Same row rule.
const ACTOR_SHAPE_PROJECT = [
  NO, NO, NO, 0, 0, 2, NO, NO, 3, 0, 0, 2, 0, 0, 0x11, NO,
  0x0A, 0x0E, 0, 0, 0, 0, 2, 0, 0x14, 0, 0x14, 0, NO, 0, 2, 0,
  0, 0, NO, 0x12, 2, 4, NO, NO, 0, 6, NO, 2, NO, NO, NO, 0,
  0, 0, 0, 0, 0, NO, 0, 0, 0, NO, NO, NO, NO, NO, NO, NO, NO,
];
const ACTOR_SHAPE_EXPL = [
  NO, NO, NO, 1, 1, 1, NO, NO, 3, 1, 1, 2, 1, 1, 0x11, NO,
  0x0B, 0x0E, 1, 1, 1, 1, 2, 1, 0x15, 1, 0x15, 1, NO, 1, 1, 1,
  1, 0x1B, NO, 0x0F, NO, 5, NO, NO, 1, 6, NO, NO, NO, NO, NO, 1,
  1, 1, 1, 1, 1, NO, 1, 1, 1, NO, NO, NO, NO, NO, NO, NO, NO,
];
const shotBoxes = (id) => ({ shotShape: boxOf(ACTOR_SHAPE_PROJECT, id), explShape: boxOf(ACTOR_SHAPE_EXPL, id) });
// Armor (the bullet-proof vest) halves damage ONLY for these shot IDs — ChkUsingArmor
// (logic/touchenemy.asm:169-187): ID_SGUNNER_SHOT, ID_GUARD_BULLET, and ID_BULLET_HORIZ..ID_TANK_BULLET.
// It explicitly does NOT cover body contact, mines, explosions, or the boomerang (0x3F). (Issue #27.)
const ARMOR_HALVES = new Set([
  ID_SGUNNER_SHOT, ID_GUARD_BULLET, ID_BULLET_HORIZ, ID_BULLET_VERT, ID_SHOT_M_GUN_KID, ID_BULLET, ID_TANK_BULLET]);

// ---- Guard tunables (ported from chkdiscover.asm / guard.asm) --------------
const GUARD_CHASE_WALK_TICKS = 4;   // AnimateGuard (guardalert.asm:403) `bit 2,ANIM_CNT`: every 4 iterations
// Patrol stop-and-look (ChkWaitPathPoint -> GuardPatrolTurn -> GuardPatrolWait, #39): at a path
// point there's a ~50% chance to KEEP walking; otherwise the guard stands 0x10 facing its travel
// direction, then turns ±90° and looks 0x10 more (LOS active the whole time), then resumes.
const GUARD_LOOK_TICKS = 0x10;   // Wait set in ChkWaitPathPoint / GuardPatrolTurn (each phase)
// ChkViewVertical/Horizontal: Snake is in the sight band when |perp| < HALF (strict). ChkViewVertical
// uses HALF 8 (up/down); ChkViewHorizontal uses HALF 6 for a guard, HALF 4 for a camera.
const LOS_BAND_UD = 8;        // facing up/down: |dx| < 8 (ChkViewVertical, H=0x08)
const LOS_BAND_LR = 6;        // guard facing left/right: |dy| < 6 (ChkViewHorizontal, H=0x06)
const LOS_BAND_LR_CAM = 4;    // camera facing left/right: |dy| < 4 (ChkViewHorizontal, H=0x04)
// ChkViewObstacles: handrail tiles (0x68-0x6C, 0x6E) and 0x8B-0x8E are SEE-THROUGH — LOS passes
// them even though they're solid for movement (you can see across the water-channel railings).
const LOS_SEETHROUGH = new Set([0x68, 0x69, 0x6A, 0x6B, 0x6C, 0x6E, 0x8B, 0x8C, 0x8D, 0x8E]);
// Punch hitbox + KO/death, ported exactly from the ROM (logic/punchenemy.asm ChkArea /
// Banks0123.asm ChkKillPunching). A punch in direction D lands iff the guard is within a
// 12px radius (strict <) of a point offset PUNCH_AREA[D] from Snake, on BOTH axes.
const PUNCH_AREA = {                  // (Xoffset, Yoffset) added to the guard before the test
  up:    { xoff: 0,   yoff: 12 },     // PunchUpDat
  down:  { xoff: 0,   yoff: -12 },    // PunchDownDat
  left:  { xoff: 12,  yoff: 0 },      // PunchLeftDat
  right: { xoff: -12, yoff: 0 },      // PunchRightDat
};
// PunchEnemies (punchenemy.asm): the only ids a punch works on. Silencer guards, flying guards and prisoners are not there.
const ID_FAKE_MADNAR = 0x37, ID_PITFALL = 0x10, ID_BRIDGE = 0x02, ID_SHOTGUNNER = 0x21;
const PUNCHABLE = new Set([ID_GUARD_SLOW, ID_GUARD_MEDIUM, ID_GUARD_FAST, ID_GUARD_ALERT, ID_GUARD_REDALERT, ID_SHOOTER,
  ID_GUARD_ELEVATOR, ID_GUARD_EXIT_LORRY, ID_GUARD_SWITCH, ID_LORRY_SHOOTER, ID_SENTINEL, ID_FAKE_MADNAR]);
const PUNCH_RADIUS = 12;              // ChkArea X/Y radius (0Ch), comparison is strict <
const GUARD_STUN_TICKS = 0x40;        // StunnedCnt set by a connecting punch (64 ROM iterations)
const GUARD_REPUNCH_LOCK = 0x38;      // can't re-punch while StunnedCnt >= this (~9-iteration lockout)
const GUARD_PUNCHES_TO_KILL = 3;      // ChkKillPunching: the 3rd punch kills the guard

// ---- Combat tunables (alert chase + bullets + Snake damage) ----------------
// Sources: guardalert.asm (GuardWalk chases via GetDirToPlayer + SetWalkSpeedFast;
// DirectionSpeeds2 = ±2 vs patrol ±1), guardshot.asm (InitGuardShot: ID_GUARD_BULLET
// 0x2F, sprite 0x72, shot-speed param 0x90, SFX 5), data/shapes.asm (ActorTouchDamage = 2),
// logic/touchenemy.asm (DamageDelayTimer = 0x20), logic/hud.asm (DecrementLife_B clamps at 0,
// SetDead), Banks0123.asm (InitPlayerVars life 0x18, DeadLogic DeadTimer 0x80).
// Alert speed EQUALS Snake's speed in the ROM, not double it: the guard's fast speed
// (DirectionSpeeds2 = ±2 px/frame) is the same 2 px/frame Snake walks at (PlayerMovSpeed = 0x0200,
// i.e. +2 px/frame in 8.8 fixed-point). Patrol is half that (DirectionSpeeds = ±1). So we scale
// to our Snake: alert = SPEED, patrol = SPEED/2.
const GUARD_CHASE_SPEED = SPEED;      // alert == Snake (ROM DirectionSpeeds2 == PlayerMovSpeed)
const ALERT_ICON_TICKS  = 0x10;       // SetAlertRoom (chkdiscover.asm:313-314): AlertIconTimer = 0x10 ROM iterations
                                      //   (16 iters, ~0.27s) — the "!" flash, NOT a persistent badge (#57)
// (There is no hand-set enemy-bullet magnitude any more. Every aimed enemy shot goes through
// calcShot(), the literal CalcShot2 port — ShotSpeed = Dificulty*8 + param, decomposed over
// CalcQuadrantDegree's 64 quadrants via SinTable. At Dificulty 0 the 0x90 param yields 4.48 px per
// ROM iteration on-axis. The old GUARD_BULLET_SPEED constant's last user was the shotgunner. #133.)
// Guard TOUCH box (ChkTouchEnemy2: ActorsShapeTouch[ID_GUARD-1] = 8 → ImpactAreasInfo row 8,
// data/shapes.asm: 0, 8, 0, 0Ch). ChkArea (logic/punchenemy.asm): touch iff
// |guardY+offY − snakeY| < distY AND |guardX+offX − snakeX| < distX, strict <, Y then X.
const GUARD_TOUCH_SHAPE = touchShape(ID_GUARD_SLOW);
const BULLET_DAMAGE = actorTouchDmg(ID_GUARD_BULLET); // ActorTouchDamage[ID_GUARD_BULLET] = 8 (was a flat
                                      //   2 — the ROM value is 8; #48 corrects every enemy bullet to 8)
const INVULN_TICKS  = 0x20;           // DamageDelayTimer: i-frames after any enemy hit (32 ROM iterations)
const SNAKE_MAX_LIFE = 0x18;          // InitPlayerVars starting life (24); MaxLife also 24 this slice
const DEAD_TICKS = 0x80;              // DeadTimer: dead-state countdown before the GAME OVER screen (128 @ 60Hz)
const GAME_OVER_TICKS = 0x100;       // GS_GameOver F5 window — the ROM waits for the game-over music to
                                     //   finish (SoundWorkArea+2); no equivalent signal here, so a fixed span — registered divergence, #35

// ---- Player handgun shots (ChkHandGunShot + ShootDirSpeeds + BulletLogic) -------------------
// Literal ROM values: shot speed ±6 px/frame along the facing axis (ShootDirSpeeds), a range timer
// of 0x10 frames, max 6 shots (GetEmptyShotDat), spawned from the gun (PlayerY-14). Railing tiles
// (0x6B/0x6E) stop Snake's shots (ChkShotCollision) but not those of the enemies (BulletLogic). Projectiles run once
// per ROM iteration, so speeds/ranges/fuses are literal ROM values.
const PLAYER_SHOT_SPEED = 6;          // ShootDirSpeeds (±6 px/iteration)
const PLAYER_SHOT_RANGE = 0x10;       // PLAYER_SHOT.Timer (16 iterations)
const PLAYER_SHOT_MAX = 6;            // max player shots on screen
const PLAYER_SHOT_GUN_Y = 14;         // spawn Y = PlayerY - 14 (gun height)
const RAILING_LEFT = 0x6B, RAILING_RIGHT = 0x6E;  // tiles an enemy's shot passes through
const playerShots = [];               // active player shots: { x, y, vx, vy, range }

// ---- Shot-vs-enemy hits (logic/damagetoenemy.asm ChkPlayerShots → ChkEneHitByShot) ----------
// The guard's projectile impact box is shape 0 (ActorShapeProject[ID_GUARD-1] = 0, data/shapes.asm)
// → ImpactAreasInfo row 0 (data/shapes.asm:47): offY=0F0h(−16), distY=10h(16), offX=0, distX=8.
// A shot hits iff |guardY−16−shotY| < 16 AND |guardX−shotX| < 8 (strict <, Y checked first).
const GUARD_SHAPE = boxOf(ACTOR_SHAPE_PROJECT, ID_GUARD_SLOW);
const GUARD_BULLET_DAMAGE = 2;  // BulletDamage[ID_GUARD-1] (data/weapondamage.asm:18): handgun does 2
const GUARD_LIFE = actorLife(ID_GUARD_SLOW);   // idxActorLife[ID_GUARD_SLOW] = 2 (data/actorspriteattr.asm);
                                //   TransformAlertGuard never resets LIFE, so alert keeps the spawn 2

// ---- Collision box, ported from logic/collisions.asm (BoxColliderDat shape 0)
// Two probe points per direction, each [offsetY, offsetX] relative to Snake's
// logical position (= the actor origin / sprite anchor).
const PROBES = {
  up:    [[-5, -6], [-5,  5]],
  down:  [[ 4, -6], [ 4,  5]],
  left:  [[-4, -8], [ 3, -8]],
  right: [[-4,  7], [ 3,  7]],
};
// BoxColliderDat size/shape 2 (logic/collisions.asm:120-133) — a NARROWER box than shape 0.
// ChkPlayerColl (Banks0123.asm:8998-9007) runs the normal shape-0 test, and then in ROOM 78 ONLY
// runs a SECOND test with B=2, blocking if either collides. Room 78 is the ditch/water-channel
// entrance, where the tighter box keeps Snake out of spots shape 0 alone would allow. (#49)
const PROBES_SHAPE2 = {
  up:    [[-5, -4], [-5,  3]],
  down:  [[ 4, -4], [ 4,  3]],
  left:  [[-4, -5], [ 3, -5]],
  right: [[-4,  4], [ 3,  4]],
};
const PROBES_SHAPE1 = {              // size 1: the dogs and the spread shotgun blast
  up:    [[-9, -8], [-9, 7]],
  down:  [[ 8, -8], [ 8, 7]],
  left:  [[-8, -9], [ 7, -9]],
  right: [[-8,  8], [ 7,  8]],
};
const ROOM_SECOND_SHAPE = 78;         // the only room with the extra ChkTileCollision_ pass
const DELTA = {
  up:    { dx: 0, dy: -1 },
  down:  { dx: 0, dy:  1 },
  left:  { dx: -1, dy: 0 },
  right: { dx:  1, dy: 0 },
};

// ---- Canvas ----------------------------------------------------------------
const canvas = document.getElementById('screen');
canvas.width  = VIEW_W * SCALE;
canvas.height = (VIEW_H + HUD_H) * SCALE;   // room (0..192) + bottom HUD strip (192..212)
let ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;   // keep pixels crisp when scaling
ctx.scale(SCALE, SCALE);             // draw in native coords; scale handles upscale

const gate = document.getElementById('gate');
const errEl = document.getElementById('err');
const pauseBtn = document.getElementById('pause');
if (pauseBtn) pauseBtn.addEventListener('click', () => { togglePause(); pauseBtn.blur(); });

// ---- Assets ----------------------------------------------------------------
// `assets.room` / `assets.collision` always point at the *active* room; the room
// manager swaps them. All rooms are preloaded into `rooms` so cuts are instant.
const assets = { room: null, sheet: null, atlas: null, collision: null, punchBuf: null, doorBuf: null };
const rooms = new Map();      // room number -> { img, collision }
let connections = {};         // room number (string) -> { up, down, left, right }
let manifest = { rooms: [], start: 0 };
let currentRoom = 0;
let doorsData = {};           // room number (string) -> [ {id,type,x,y,dest} ]
let doorTypes = {};           // type (string) -> { openOffX/Y, openNX/Y, enterOffX/Y, enterNX/Y }
let doorGfx = {};             // type (string) -> { img, w, h, offX, offY } (sprite geometry)
const doorImages = new Map(); // door png filename -> Image
let activeDoors = [];         // door state for the active room (built by setRoom)
let guardsData = {};          // room -> injected guard def (dev/test seam; no production demo guard)
let guards = [];              // ALL the active room's guards (EnemyList holds up to 16)
let guard = null;             // alias: guards[0] or null (kept in sync for the suites)
let itemsData = {};           // room number (string) -> [{id,y,x}] (items.json, AddRoomItems data)
let roomItems = [null, null, null];   // ItemsInTheRoom: 3 FIXED slots — a pickup only zeroes its
                                      //   slot (EraseTakenItem), holes do not compact
let spawnedItemLatch = false; // SpawnedItems: at most one enemy drop per room
let guardSheet = null;        // guard spritesheet image
// SpritesetRooms: these rooms load SprSetJetGuard, whose SprJetGuard is unpacked over SprGuard. So the ordinary guards wear a jetpack.
let guardJetSheet = null;
const JETGUARD_SET_ROOMS = new Set([40, 41, 42, 44, 48, 89, 92, 154, 160, 162, 187, 221]);
let guardPalettes = null;     // guard-palettes.json: room -> {u:[r,g,b], f:[r,g,b]} (per-area SprsetPal)
let activeGuardSheet = null;  // guard.png recoloured for the current room's sprite palette
const recolouredSheets = new Map();   // sheet -> (palette key -> recoloured canvas), see sheetFor
let guardAtlas = null;        // guard atlas (frameWidth/Height, anchor, frames)
let alertIcon = null;         // decoded "!" alert icon image
let alertIconRed = null;      // decoded red "!" for a red alert (GuardSetAlarm red sign)
let alertSource = null;       // currently-playing alert music node (so it can be stopped)
let alertPlaying = false;     // latch so the alert sound isn't retriggered each frame
let audioCtx = null;
let audioBus = null;          // master mix node -> speakers AND the bug-report capture tap
let captureDest = null;       // MediaStreamAudioDestinationNode feeding the bug recorder's audio
// All sound connects here, not straight to audioCtx.destination, so the recorder can tap it.
// Falls back to the raw destination before the bus exists (it's created with the AudioContext).
function audioOut() { return audioBus || (audioCtx && audioCtx.destination); }
let guardBulletImg = null;    // decoded guard-bullet sprite (optional)
let hudIcons = null;          // weapon/item HUD icon sheet (hud-icons.png, DrawWeaponHUD/DrawItemHUD)
let hudIconsAtlas = null;     // hud-icons.json: icon key ("w<id>"/"i<id>") -> {x,y,w}
let fontImg = null;           // game font glyph sheet (font.png, gfxFont; DrawChar)
let fontMeta = null;          // font.json: { charW, charH, first, count }
let zzzImg = null;            // sleeping "Zzz" sign frames (zzz.png, SprZzz)
let zzzMeta = null;           // zzz.json: { frameWidth, frameHeight, frames }
let names = null;             // names.json: { weapons:{id:name}, items:{id:name} } (idxWeaponName/idxItemName)
let callSignImg = null;       // decoded CALL sign (call-sign.png — gfxCALL 2bpp tiles, LoadFont)
let pitfallRows = null;       // pitfall.json: which of the pictures below each other has the colours of a room, and of the goggles
let pitfallImg = null;        // the open pit (pitfall.png — GfxPitfall via PitfallTileMap, 64x64)
let callRooms = new Set();    // rooms whose RoomsMusic byte has bit 3 = incoming call (radio.json)
let radioCallFlag = 2;        // RadioCallFlag: 0=pending, 1=incoming call (ringing), 2=stopped
let incomingCallTimer = 0;    // IncomingCallTimer (pending delay, then the ring countdown)
let callTickCounter = 0;      // the call system's TickCounter, in ROM ITERATIONS (see chkIncomingCall)
let callRingSrc = null;       // the playing ring SFX source — tracked so SetAreaMusic6 can cut it
// ---- Radio / transceiver state (RadioLogic, GameMode 4 — Banks0123.asm:10675) ---------------
let radioState = 1;           // EquipRadioStatus: 1=idle, 2=signal up, 3=reply, 4=signal off
let radioFreq = 0x85;         // RadioFreq (BCD byte, shown as "120."+digits) — the game starts
                              // tuned to Big Boss's FREQ_BIGBOSS 0x85 (Banks0123.asm:11794)
let radioCmd = 0;             // RadioCmd: 1 = SEND (shows SEND instead of RECV)
let replyRequested = false;   // ReplyRequested (set by SEND; lets wait-call entries answer)
let autoReplyDone = false;    // AutoReplyDone (latches an auto-reply until the freq is retuned)
let radioLedCnt = 0;          // RadioLedCnt (0-12 lit LED cells)
let radioLedDelay = 0;        // RadioLedDelay (0x10 before the first LED, then 2 per LED)
let replyPerson = null;       // ReplyRadioPerson — the matched radiocalls entry
let controlHoldWait = 0;      // ControlHoldWait: one byte for the radio and both menus, never set when they open
const holdWait = () => (controlHoldWait = (controlHoldWait - 1) & 0xff) > 0;      // `dec (hl) / ret nz`
let radioPersons = [];        // RadioPersonsDat: the current room's callers (UpdateRadio)
let radiocallsData = null;    // radiocalls.json (idxRoomRadio flattened)
let radioDirTrigger = null;   // latched left/right press for the next radio iteration
let missileDirTrigger = null; // ControlsTrigger edge steering the remote missile (ControlMissile)
let ladderDirTrigger = null;  // ControlsTrigger edge for ChkStartClimb / ChkExitLadders (#52)
let radioUpTrigger = false;   // latched UP press (SEND)
let radioNoiseSrc = null;     // looping radio-noise ambience (SFX 0x50; muted by 0x5C)
let radioBgImg = null, snakePortraitImg = null, freqDigitsImg = null, ledOnImg = null,
    ledHalfImg = null;
let snakeTalkImgs = [];       // SnakePicture0/1/2 talking-portrait frames
// ---- Elevator state (GetElevatorRoomDat / ElevatorRoomLogic) --------------------------------
let elevatorsData = null;     // elevatorrooms.json: room -> { up, down, floors }
let elevatorY = 0;            // ElevatorY (the cabin; X is fixed at 0x70 by SetElevatorPosY)
let elevatorX = 0x70;         // ElevatorX
let elevatorDir = 0;          // ElevatorDir: 1=up, 2=down
let elevatorStatus = 0;       // ElevatorStatus: 0=moving, 1=floor stop, 2=shaft exit
let elevatorLimitUp = 0;      // ElevatorLimitUp/Down (per elevator room)
let elevatorLimitDown = 0;
let elevatorImg = null, elevatorMeta = null;   // the composed SprElevator cabin
// ---- Laser beams + cameras (laserconfig.asm / camera.asm / lasershot.asm) -------------------
let lasersData = null;        // lasers.json: room -> beams [{on,y,x,len,axis}] + seq (room 72)
let camerasData = null;       // cameras.json: room -> [{y,x,dir,laser,path}]
let musicLoops = null;        // music-loops.json: trackKey -> {start,end} seconds (issue #16)
let cameraImg = null;         // camera.png: 4 facings x 2 rows (normal blue / flash red)
let targetImg = null;         // target.png: the binocular reticle (SprTarget, exported 32x32 white)
let targetMeta = null;        // target.json: {width,height,originX,originY} from BinocularSprAtt
let lasers = [];              // the active room's beams
let laserRoomTimer = 0;       // LaserRoomTimer (room 72 cycle wait, 0xC0)
let laserRoomCnt = 0;         // LaserRoomCnt (which LasersOnOff pattern; reset at game init)
let cameras = [];             // the active room's cameras
let laserShots = [];          // live laser-camera shots
// ---- Boot / title state (GS_KonamiLogo / MenuLogoLogic) -------------------------------------
let titlePhase = null;        // 'konami-reveal'|'konami-hold'|'swoop'|'wipe'|'text-wait'|'ready'
let titleCnt = 0;             // the active phase's counter (reveal ticks / WaitCounter / MenuCnt)
const KONAMI_HOLD = 256;      // WaitCounter seeded 0 then decremented -> wraps to a 256 hold (#45)
let konamiLogoImg = null;     // konami-logo.png (gfxKonamiLogo(2)/gfxKonami via KonamiLogoTiles)
let metalImg = null, gearImg = null;   // gfxMetalGearLogo blocks (MetalTilesDat/GearTilesDat)
let titleCanvas = null, titleCtx = null;   // offscreen surface the swoop ACCUMULATES on
// ---- Capture flow state (GAME_MODE_CAPTURED / capturescene.asm) -----------------------------
let equipRemoved = false;     // EquipRemoved: menus/HUD empty, nothing selectable (arrays kept)
let equipBagTaken = false;    // EquipBagTaken: the capture scene is once-only
let transmiTaken = false;     // TransmiTaken: the bag's bug — the alarm never ends while carried
let captureStatus = 0;        // CaptureStatus + the guards' merged script step
let captureTimer = 0;         // CaptureTimer / the guards' waits
let captureFade = 0;          // FadeOutLogic progress (0..7 palette steps -> black)
let captureGuards = [];       // the two scripted capture guards: { x, y, dir, walk, phase }
let prisonWall1Life = 0x28;   // PrisonWall1Life — Snake's cell wall (40 punches, init :11798)
let prisonWall2Life = 0x28;   // PrisonWall2Life — Grey Fox's cell wall
let devCapture = false;       // ?capture: jump into the scene (the trigger zone isn't walkable yet)
const bullets = [];           // active guard bullets: { x, y, vx, vy }
let gameState = 'play';       // 'play' | 'dead' (SetDead/DeadLogic) | 'menu' (GameMode 2/3 equipment screens)
let menuMode = null;          // 'weapon' (GameMode 2) | 'item' (GameMode 3) while gameState === 'menu'
let selectIdx = 1;            // SelectIdx — 1-based slot on the menu grid (weapons 1-7, items 1-25)
let menuEntries = [];         // the compacted owned entries, snapshotted on open (CompactWeapons /
                              // CompactEquipment run once per open; the ROM works off that in-RAM
                              // list — consuming the last of an item zeroes its slot, no recompact)
let menuDirTrigger = null;    // ControlsTrigger: direction pressed this frame (latched for menuTick)
let menuFireTrigger = false;  // ControlsTrigger: Fire pressed this frame (latched for menuTick)
let deadTimer = 0;            // counts down in the dead state (DeadTimer)
let gameOverTimer = 0;        // GS_GameOver: counts down the F5 window after the dead animation (#35)
let continueArmed = false;    // RestoreGameFlag — F5 pressed on the GAME OVER screen -> continue

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image: ' + src));
    img.src = src;
  });
}
const loadJSON = (src) =>
  fetch(src).then(r => { if (!r.ok) throw new Error('Failed to load ' + src + ' (' + r.status + ')'); return r.json(); });

async function loadAssets() {
  const [sheet, atlas, mani, conns, dData, dTypes, dGfx, iData] = await Promise.all([
    loadImage('assets/snake.png'),
    loadJSON('assets/snake.json'),
    loadJSON('assets/manifest.json'),
    loadJSON('assets/connections.json'),
    loadJSON('assets/doors.json'),
    loadJSON('assets/door-types.json'),
    loadJSON('assets/door-gfx.json'),
    loadJSON('assets/items.json').catch(() => ({})),
  ]);
  // Guard sprite + alert icon + bullet + HUD icons are optional (graceful fallbacks if absent).
  [guardSheet, guardAtlas, alertIcon, guardBulletImg, hudIcons, hudIconsAtlas, fontImg, fontMeta, alertIconRed, zzzImg, zzzMeta, names] = await Promise.all([
    loadImage('assets/guard.png').catch(() => null),
    loadJSON('assets/guard.json').catch(() => null),
    loadImage('assets/alert-icon.png').catch(() => null),
    loadImage('assets/guard-bullet.png').catch(() => null),
    loadImage('assets/hud-icons.png').catch(() => null),
    loadJSON('assets/hud-icons.json').catch(() => null),
    loadImage('assets/font.png').catch(() => null),
    loadJSON('assets/font.json').catch(() => null),
    loadImage('assets/alert-icon-red.png').catch(() => null),
    loadImage('assets/zzz.png').catch(() => null),
    loadJSON('assets/zzz.json').catch(() => null),
    loadJSON('assets/names.json').catch(() => null),
  ]);
  [prisonerSheet, prisonerMeta, greyFoxSheet, ellenSheet, madnarSheet] = await Promise.all([
    loadImage('assets/prisoner.png').catch(() => null),
    loadJSON('assets/prisoner.json').catch(() => null),
    loadImage('assets/greyfox.png').catch(() => null),   // SprPrisoner2 in room 164's blue
    loadImage('assets/ellen.png').catch(() => null),     // SprElen (room 167)
    loadImage('assets/madnar.png').catch(() => null),    // SprMadnar (rooms 182/189)
  ]);
  // Incoming radio call data: per-room call bit (RoomsMusic bit 3, data/musicradioconfig.asm)
  // and the decoded CALL sign graphic (gfxCALL via LoadFont).
  const radio = await loadJSON('assets/radio.json').catch(() => null);
  callRooms = new Set(radio ? radio.callRooms : []);
  callSignImg = await loadImage('assets/call-sign.png').catch(() => null);
  pitfallImg = await loadImage('assets/pitfall.png').catch(() => null);
  pitfallRows = await loadJSON('assets/pitfall.json').catch(() => null);
  fakeMadnarSheet = await loadImage('assets/fakemadnar.png').catch(() => null);
  scorpionSheet = await loadImage('assets/scorpion.png').catch(() => null);
  scorpionMeta = await loadJSON('assets/scorpion.json').catch(() => null);
  gasSheet = await loadImage('assets/gas.png').catch(() => null);
  [barrelSheet, barrelMeta] = await Promise.all([
    loadImage('assets/barrel.png').catch(() => null),    // SprRollingBarrel column, 2 roll frames
    loadJSON('assets/barrel.json').catch(() => null),
  ]);
  // The DESTROYED power switch (ErasePowerSw): two room tiles, exported byte-exact — see
  // powerSwitchOff below.
  [powSwOffImg, powSwOffRoofImg, powSwOffMeta] = await Promise.all([
    loadImage('assets/powerswitch-off.png').catch(() => null),
    loadImage('assets/powerswitch-off-roof.png').catch(() => null),
    loadJSON('assets/powerswitch-off.json').catch(() => null),
  ]);
  respawnData = await loadJSON('assets/respawn.json').catch(() => null);
  guardPalettes = await loadJSON('assets/guard-palettes.json').catch(() => null);
  endExplodeImg = await loadImage('assets/ending-explosion.png').catch(() => null);            // EndingExplosion tiles (base palette)
  endExplodeFlashImg = await loadImage('assets/ending-explosion-flash.png').catch(() => null); // the palette-flash variant
  endExplodeMeta = await loadJSON('assets/ending-explosion.json').catch(() => null);
  bridgeSheet = await loadImage('assets/bridge.png').catch(() => null);
  guardJetSheet = await loadImage('assets/guard-jet.png').catch(() => null);
  jetguardSheet = await loadImage('assets/jetguard.png').catch(() => null);
  shadowSheet = await loadImage('assets/shadow.png').catch(() => null);
  dogSheet = await loadImage('assets/dog.png').catch(() => null);
  duckSheet = await loadImage('assets/cowardduck.png').catch(() => null);
  boomerangSheet = await loadImage('assets/boomerang.png').catch(() => null);
  hindDImg = await loadImage('assets/hindd.png').catch(() => null);
  hindDWreckImg = await loadImage('assets/hindd-wreck.png').catch(() => null);
  for (const [k, f] of [['hindd', 'hindd'], ['wreck', 'hindd-wreck'], ['mg', 'metalgear'], ['mgBg', 'metalgear-bg'],
    ['switch', 'powerswitch-off'], ['switchRoof', 'powerswitch-off-roof']])
    infraredImgs[k] = await loadImage('assets/' + f + '.goggles.png').catch(() => null);
  airscrewSheet = await loadImage('assets/airscrew.png').catch(() => null);
  explosionBSheet = await loadImage('assets/explosion-b.png').catch(() => null);
  explosionBWSheet = await loadImage('assets/explosion-b-w.png').catch(() => null);
  explosionSSheet = await loadImage('assets/explosion-s.png').catch(() => null);
  mgImg = await loadImage('assets/metalgear.png').catch(() => null);
  mgBgImg = await loadImage('assets/metalgear-bg.png').catch(() => null);
  mgFlashImg = await loadImage('assets/metalgear-flash.png').catch(() => { console.warn('metalgear-flash.png is missing: Metal Gear explodes without the white flashes'); return null; });
  tankSheet = await loadImage('assets/tank.png').catch(() => null);
  dozerSheet = await loadImage('assets/bulldozer.png').catch(() => null);
  arnoldSheet = await loadImage('assets/arnold.png').catch(() => null);
  arnoldLegsSheet = await loadImage('assets/arnold-legs.png').catch(() => null);
  ftSheet = await loadImage('assets/firetrooper.png').catch(() => null);
  flameSheet = await loadImage('assets/flame.png').catch(() => null);
  tankShellSheet = await loadImage('assets/tankshell.png').catch(() => null);
  textsData = await loadJSON('assets/texts.json').catch(() => null);          // decoded idxTexts
  elevatorsData = await loadJSON('assets/elevatorrooms.json').catch(() => null);
  lasersData = await loadJSON('assets/lasers.json').catch(() => null);    // LasersRoom24/25/72
  camerasData = await loadJSON('assets/cameras.json').catch(() => null);  // RoomsWithCamera + paths
  musicLoops = await loadJSON('assets/music-loops.json').catch(() => null);  // per-track loop points
  cameraImg = await loadImage('assets/camera.png').catch(() => null);     // SprCamera 4 dirs x 2 colours
  [targetImg, targetMeta] = await Promise.all([
    loadImage('assets/target.png').catch(() => null),                     // SprTarget binocular reticle
    loadJSON('assets/target.json').catch(() => null),
  ]);
  [shotsSheet, shotsMeta] = await Promise.all([
    loadImage('assets/shots.png').catch(() => null),                      // weapon projectiles/explosions
    loadJSON('assets/shots.json').catch(() => null),
  ]);
  actorsData = await loadJSON('assets/actors.json').catch(() => null);    // real guards/prisoners
  [mgkSheet, mgkMeta, sgSheet, sgMeta] = await Promise.all([
    loadImage('assets/mgk.png').catch(() => null),                        // Machine Gun Kid frames
    loadJSON('assets/mgk.json').catch(() => null),
    loadImage('assets/sgunner.png').catch(() => null),                    // Shotgunner frames
    loadJSON('assets/sgunner.json').catch(() => null),
  ]);
  [bigBossSheet, bigBossMeta] = await Promise.all([
    loadImage('assets/bigboss.png').catch(() => null),                    // SprBigBoss frames (room 119)
    loadJSON('assets/bigboss.json').catch(() => null),
  ]);
  [elevatorImg, elevatorMeta] = await Promise.all([
    loadImage('assets/elevator.png').catch(() => null),
    loadJSON('assets/elevator.json').catch(() => null),
  ]);
  [konamiLogoImg, metalImg, gearImg] = await Promise.all([
    loadImage('assets/konami-logo.png').catch(() => null),
    loadImage('assets/metal.png').catch(() => null),
    loadImage('assets/gear.png').catch(() => null),
  ]);
  // Radio screen assets (RadioLogic / DrawRadio) + per-room callers.
  radiocallsData = await loadJSON('assets/radiocalls.json').catch(() => null);
  [radioBgImg, snakePortraitImg, freqDigitsImg, ledOnImg, ledHalfImg, ...snakeTalkImgs] = await Promise.all([
    loadImage('assets/radio-bg.png').catch(() => null),
    loadImage('assets/snake-portrait.png').catch(() => null),
    loadImage('assets/freq-digits.png').catch(() => null),
    loadImage('assets/led-on.png').catch(() => null),
    loadImage('assets/led-half.png').catch(() => null),
    loadImage('assets/snake-talk0.png').catch(() => null),
    loadImage('assets/snake-talk1.png').catch(() => null),
    loadImage('assets/snake-talk2.png').catch(() => null),
  ]);
  assets.sheet = sheet;
  assets.atlas = atlas;
  manifest = mani;
  connections = conns;
  doorsData = dData;
  doorTypes = dTypes;
  doorGfx = dGfx;
  itemsData = iData;

  // Load the door sprite PNGs referenced by door-gfx.json.
  const doorPngs = [...new Set(Object.values(doorGfx).flatMap((g) => [g.img, g.gogglesImg, g.darkImg, ...Object.values(g.byPal || {}), ...Object.values(g.byRoom || {}).flatMap((r) => [r.img, r.gogglesImg])]).filter(Boolean))];
  await Promise.all(doorPngs.map(async (name) => doorImages.set(name, await loadImage('assets/' + name))));

  // Preload every room in the manifest so transitions are instant + synchronous. The
  // goggles variant is the same room rendered with RoomPalette10 (ChkGogglesPal's grey
  // infrared palette — the per-room tile slots go grey, fixed slots stay).
  await Promise.all(manifest.rooms.map(async (n) => {
    const [img, goggles, dark, collision, electric] = await Promise.all([
      loadImage(`assets/rooms/${n}.png`),
      loadImage(`assets/rooms/${n}.goggles.png`).catch(() => null),
      DARK_ROOMS.has(n) ? loadImage(`assets/rooms/${n}.dark.png`).catch(() => null) : null,
      loadJSON(`assets/rooms/${n}.collision.json`),
      // The electrified-floor stencil (PowerSwitchLogic's animated palette slot) — see
      // drawPowerSwitchFloor. Only the five ChkElectricFloor rooms have one.
      ELECTRIC_TILES[n] ? loadImage(`assets/rooms/${n}.electric.png`).catch(() => null) : null,
    ]);
    rooms.set(n, { img, goggles, dark, collision, electric });
  }));

  setRoom(manifest.start);
}

// ---- Room manager ----------------------------------------------------------
let previousRoom = -1;        // PreviousRoom (some init logic keys on where Snake came from)
let enterDir = 0;             // NextRoomDirect (1=Up/from-south 2=Down 3=Left 4=Right) on edge crossings
let roomEntryInitPending = false;   // see flushRoomEntryInit (LocatePlayerEntry -> SetupEnemyRoom order)
function setRoom(n) {
  alertSign = null; roomLoadTicks = 0;               // SetupEnemyRoom: AlertIconTimer = 0
  const r = rooms.get(n);
  if (!r) { console.warn('Room not loaded:', n); return; }
  previousRoom = currentRoom;
  // SetupEnemyRoom (Banks0123.asm:6128) counts the basement dogs with CountEnemyType(ID_DOG_BASEMENT)
  // and stores it in NumBasementDogs BEFORE it erases the EnemyList — so the value is the number of
  // dogs in the room being LEFT. That is the budget the next room's ID_SPAWN_DOG releases, which is
  // how a dog pack follows you through the basement. Counted here for the same reason: buildDogs()
  // below replaces `dogs` with the new room's.
  numBasementDogs = dogs.reduce((c, d) => c + (d.basement && d.life > 0 ? 1 : 0), 0);
  currentRoom = n;
  areaAlarm(n);
  chkAlarmEnd();                                    // SetupEnemyRoom begins with it, before it clears EnemyList
  if (gameState === 'play') chkSaveGameStatus(n);   // ChkSaveGameStatus: arm a checkpoint on the pair
  if (n === 111) switchOffMsx = true;               // ChkSwitchMsxOff: room 111 arms Big Boss's MSX order
  assets.room = r.img;
  assets.roomGoggles = r.goggles || null;
  assets.roomDark = r.dark || null;
  assets.collision = r.collision;
  openBigBossDoor = false;                          // InitRoom2 (Banks0123.asm:11884)
  buildDoors(n);
  buildGuard(n);
  buildRoomItems(n);
  buildPrisoner(n);
  buildLasers(n);           // InitLaserRoom: the room's beams (none while the alert is up)
  buildCameras(n);          // InitCamera / InitCameraLaser
  buildBoss(n);             // InitMachGunKid (room 20, unless MachGunStatus says dead)
  buildPitfalls(n);         // InitPitfall + the HELP-ME voice (room 166)
  buildScorpions(n);        // InitScorpion (the desert rooms 102/208/209)
  buildMines(n);            // InitMines (the buried mine fields, rooms 9/64/114/120)
  buildShellSpawner(n);     // InitSpawnTankShell (the desert barrage, rooms 65/66)
  buildDesertSecurity(n);   // InitDesertSecurity (room 69's uniform-gated door)
  buildElevRelief(n);       // InitSpawnGuardElev (room 3's relieve ceremony)
  buildGasClouds(n);        // InitGas (the gas rooms' drifting clouds)
  buildBarrels(n);          // InitRollingBarrel (141/153/191/205) — direction deferred, see below
  buildPowerSwitch(n);      // InitPowerSwitch / the electric floor (37/110/40)
  buildBridges(n);          // InitBridge (the moving walkways, 45/46)
  buildJetpacks(n);         // InitJetpackTakeoff / the room-40 switch event
  buildDogs(n);             // InitDog (room 207)
  buildDuck(n);             // InitCowardDuck (room 193, gated on CARD8)
  buildMidBosses(n);        // Tank (67) / Bulldozer (71) / Arnolds (83) / Fire Trooper (95)
  buildHindD(n);            // Hind D (room 50)
  buildMetalGear(n);        // Metal Gear (room 118)
  buildBigBoss(n);          // Big Boss (room 119)
  buildFakeMadnar(n);       // the room-189 trap
  slotRoomActors(n);
  // InitShooter (rooms 88/90/91): the ambush shooters set the alarm directly (AlertMode=1 +
  // AlertRespawnTimer word 0x0A80 -> timer 0x80, budget 0x0A) WITHOUT transforming the shooters —
  // they run ShooterLogic until they self-transform. (Room 206's shooters do NOT raise the alarm.)
  shooterAlarm(n);
  chkLorryMov(n);           // the moving-lorry ride (GameMode 5)
  chkMadnarMoved(n);
  // Actor init that reads the PLAYER's position must wait until the caller has placed Snake at the
  // room's entry point — the ROM's LocatePlayerEntry (:11863) runs BEFORE SetupEnemyRoom (:11925),
  // but setRoom() runs first here. Flushed by flushRoomEntryInit() ahead of the first actor tick.
  roomEntryInitPending = true;
  targetSprite = false;     // InitRoom2 frees the shots' sprites
  playerShots.length = 0; shotStatus.fill(0);   // room change clears any in-flight player shots
  updateAreaMusic();        // SetAreaMusic6: the RoomsMusic nibble picks the track

  // SetAreaMusic6 (Banks0123.asm:1609-1612): entering a room first cuts a playing ring SFX.
  // Then ChkRadioCalls (Banks0123.asm:1689): RadioCallFlag defaults to 2 (stopped); a room whose
  // RoomsMusic byte (data/musicradioconfig.asm) has bit 3 arms a pending call —
  // IncomingCallTimer = 32 (the bit value 8 doubled twice), RadioCallFlag = 0. The ROM's caller
  // gates — Schneider's frequency once he's captured, Jennifer below Class 3 / her brother dead,
  // the antenna for MapZone >= 5 — depend on systems outside this slice; every exported room
  // passes them, so they are not invented here.
  stopCallRing();
  if (callRooms.has(n) && incomingCallPossible(n)) { incomingCallTimer = 32; radioCallFlag = 0; }
  else radioCallFlag = 2;

  // UpdateRadio (Banks0123.asm:2379): load the room's radio callers (radiocalls.json =
  // idxRoomRadio flattened); an auto-tune entry sets the frequency on entry (UpdateRadio3).
  radioPersons = (radiocallsData && radiocallsData[n]) || [];
  for (const p of radioPersons) if (p.autoTune) radioFreq = p.freq;

}
// SetAreaMusic2 to 5 (Banks0123.asm:1551-1604), at every room change (NextRoomLogic, before the actors are set up) and
// after a boss: quiet areas switch the alarm OFF (C = 0), whoever carries the transmitter gets it switched ON everywhere else.
const alarmFreeRoom = (n) => mapZoneFor(n) === 4 || mapZoneFor(n) >= 8 || NO_ALERT_ROOMS.has(n) || (n >= 64 && n < 69) || n >= 0xF0;
function areaAlarm(n) {
  if (alarmFreeRoom(n)) { if (alertMode) stopAlarm(); alertRespawnTimer = 0x1E; return; }
  if (!transmiTaken) return;
  const on = alertMode;
  alertMode = true; alertRespawnTimer = 0x1E;
  if (!on) playAlert();
}
// SetAreaMusic (:1548): beating a boss, the Arnolds, Coward Duck or the four guards of room 150 ends the alarm.
function areaAlarmReset() {
  if (alertMode) stopAlarm();
  if (!binocPeeking) areaAlarm(currentRoom);
}

// ---- EnemyList: 16 places, 22 sprites -------------------------------------------------------
// AddEnemy (Banks0123.asm) gives a new actor the first free place, and the sprites of NumSprEnemies as long as there are
// any. With no place or too few sprites left it does not appear at all: that, and nothing else, limits the bullets.
// The places are worked through in order, so an actor added by a LATER place first moves in the next iteration.
let extraActors = [];            // actors that take a place but are no object here: { id, slot, nspr, alive }
const REMOVED_LATER = new Set([0x04, 0x05, 0x1E, 0x30]);      // GuardLogic / SentinelLogic: REMOVE_GUARD -> RemoveActor_
const EXTRA_ALIVE = {
  0x01: () => roofBridges.length > 0, 0x03: () => helpmeActive, 0x11: () => mgAlive || mgBlast != null, 0x1D: () => !!dogSpawner, 0x23: () => lasers.length > 0,
  0x27: () => !!shellSpawner, 0x28: () => !!elevSpawner, 0x2E: () => !!desertSecurity,
};
const roomActorLists = () => [guards, elevGuards, cameras, mines, gasClouds, barrels, jetpacks, dogs, scorpions, bullets, laserShots,
  boomerangs, prisoners, tankShells, pitfalls, midBosses, ftFlames, roofBridges || [], [powerSwitch, duck, hindD, boss, bigBoss, fakeMadnar].filter(Boolean),
  extraActors.filter((e) => e.alive())];
function takeSlot(o, id) {
  const used = new Set(), taken = new Set(); let left = 22, slot = 0, lent = 0;
  for (const l of roomActorLists()) for (const a of l) if (a !== o && a.slot != null) { used.add(a.slot); for (const n of a.layers || []) taken.add(n); left -= a.nspr - (a.lent || 0); lent += a.lent || 0; }
  // AddEnemy5 takes a sprite for free when its Y is 0E0h. The six at the top of the tank are drawn there while he is at Y 16
  // (16 - 48 = 0E0h), so a shell or a bullet can get them although they are his.
  const tank = midBosses.find((b) => b.kind === 'tank' && b.drawnY === 16);
  lent = tank ? 6 - lent : 0; left += lent;
  for (const e of extraActors) if (e.gone) { left -= e.nspr; for (const n of e.layers || []) taken.add(n); }       // ROM quirk: a guard who leaves on entry keeps his sprites
  while (used.has(slot)) slot++;
  const need = NUM_SPR_ENEMIES[id - 1] || 0;
  if (slot > 15 || need > left) return false;
  o.slot = slot; o.nspr = need; o.lent = Math.min(need, lent);
  o.layers = [];                                   // AddEnemy5: the first free ones; the lower, the further in front
  for (let n = 0; n < 22 && o.layers.length < need; n++) if (!taken.has(n) || (tank && tank.layers && tank.layers.indexOf(n) >= 0 && tank.layers.indexOf(n) < 6)) o.layers.push(n);
  return true;
}
function slotRoomActors(n) {     // SetupEnemyRoom: the room's own list, in order
  extraActors = [];
  const a = actorsData && actorsData[n];
  if (!a || !a.list) return;
  const free = roomActorLists().flat().filter((o) => o.slot == null);
  for (const [id, x, y] of a.list) {
    const i = free.findIndex((o) => o.x === x && o.y === y);
    let o = i >= 0 ? free.splice(i, 1)[0] : EXTRA_ALIVE[id] && EXTRA_ALIVE[id]() ? { id, alive: EXTRA_ALIVE[id] } : null;
    if (id === 0x40) { const e = o = { id, alive: () => !e.left }; }      // the sign of a sleeping guard
    if (!o && REMOVED_LATER.has(id)) { const e = o = { id, alive: () => !e.gone }; }        // he leaves in his first iteration
    if (!o) continue;                                   // DismissActor0 in his Init routine
    if (id === 0x23) {                                  // InitLaserRoom writes every beam into a place of its own
      extraActors.push(...lasers.map((b, slot) => ({ id, slot, nspr: 0, alive: () => lasers.includes(b) })));
      continue;
    }
    if (o.alive) extraActors.push(o);
    if (!takeSlot(o, id)) mines = mines.filter((m) => m !== o);   // room 9: the 12th mine finds no sprites
  }
}
function addBullet(b) {
  if (!takeSlot(b, b.srcId)) return false;
  bullets.push(b);
  return true;
}
// EnemiesLogic (Banks0123.asm:12612): place after place. -1 = outside the loop, where a function handles all its actors.
let placeNow = -1;
const here = (o) => placeNow < 0 || (o.slot || 0) === placeNow;
const extraHere = (id) => here(extraActors.find((e) => e.id === id) || {});

// ---- Room items (AddRoomItems, logic/addroomitems.asm) ---------------------------------------
// The ROM places items only in rooms 122-217 (idxRoomItemsIdx), exported to items.json. The early
// cluster rooms hold none — faithfully empty. (The old DEMO_ITEMS overlay that seeded cards/box/
// weapons into rooms 1-10 was removed now that the connected world ships the real pickups.)

// Taken flags (SetItemAsTaken, logic/items.asm): guns 1-4 and the suppressor mark WeaponsTaken,
// equipment 9+ marks ItemsTaken — but explosives 5-7, RATION, and AMMO_CRATE are deliberately
// never marked, so they respawn on re-entry.
const weaponsTaken = new Set(), itemsTaken = new Set();
const itemRespawns = (id) =>
  (id >= PLASTIC_BOMB && id < SUPRESSOR) || id === P_RATION || id === P_AMMO_CRATE;
const isItemTaken = (id) =>
  !itemRespawns(id) && (id < ARMOR_ID ? weaponsTaken.has(id) : itemsTaken.has(id));
function setItemAsTaken(id) {
  if (itemRespawns(id)) return;
  (id < ARMOR_ID ? weaponsTaken : itemsTaken).add(id);   // suppressor (8) sits in WeaponsTaken
}
const PLASTIC_BOMB = 5, ARMOR_ID = 9;                    // Enums.asm (PLASTIC_BOMB / ARMOR)

// Build the active room's live items: placement data minus taken items, max 3 slots
// (ItemsInTheRoom holds 3 structures). Resets the one-drop-per-room latch (SpawnedItems).
function buildRoomItems(n) {
  spawnedItemLatch = false;
  roomItems = [null, null, null];
  let slot = 0;
  for (const it of (itemsData[String(n)] || [])) {
    // AddRoomItems2 (addroomitems.asm:44-49): the rocket launcher is withheld until Jennifer's
    // rocket-promise radio text (117) sets JeniRocketF; reaching it before then STOPS adding the
    // rest of the list too. (#34)
    if (it.id === ROCKET_LAUNCHER && !jeniRocket) break;
    if (isItemTaken(it.id)) continue;            // AddRoomItems5: an already-taken item is skipped
    if (slot >= 3) break;                        // ItemsInTheRoom holds 3 structures
    roomItems[slot++] = { id: it.id, y: it.y, x: it.x };
  }
}

// ---- Pickup (ChkTakeItems / ChkTakeItem, logic/items.asm) ------------------------------------
// Box: |itemY + 16 - playerY| < 16, then |itemX + NX/2 - playerX| < radius — NX/2=16, radius=20
// for 32-wide items (weapons 1-4), NX/2=8, radius=12 for 16-wide (everything else). Strict <.
function chkTakeItems() {
  for (let i = 0; i < roomItems.length; i++) {
    const it = roomItems[i];
    if (!it) continue;
    const wide = itemIsWide(it.id);
    if (Math.abs(it.y + 16 - snake.y) >= 16) continue;
    if (Math.abs(it.x + (wide ? 16 : 8) - snake.x) >= (wide ? 20 : 12)) continue;
    roomItems[i] = null;                                 // EraseTakenItem: zero the slot (no compaction)
    takeItem(it.id);
    playPickup();                                        // SFX 0x24 "pick up item"
    chkItemTakeText(it.id);                              // description path (Western-gated)
  }
}

// The pickup-description path (ErasePickedItem3 tail, logic/items.asm:399-414): a description
// shows only when the taken item EMPTIED the room (the TempData2 last-item check). ItemTakeText
// (data/itemtaketextid.asm) maps the pickup id to a text id (0/255 = none) — and then the
// Western ROM's IF (!JAPANESE) gate returns unless that text is 62 ("I TOOK BACK THE WEAPONS
// AND EQUIPMENTS", the post-capture equipment recovery). The disassembly marks the gate as a
// BUG/LIMITATION vs the Japanese version, which shows every description. So all normal pickups
// are silent BY THIS PORTED LOGIC — not a missing feature — and text 62 becomes reachable when
// the capture flow lands.
const ITEM_TAKE_TEXT = [   // ItemTakeText (data/itemtaketextid.asm), indexed by pickup id - 1
  16, 56, 46, 119, 69, 18, 29, 43, 65, 67, 96, 75, 151, 0, 85, 98,
  13, 152, 120, 81, 121, 11, 37, 63, 55, 103, 110, 153, 143, 8, 255, 71,
  40, 62, 21,
];
function chkItemTakeText(id) {
  if (roomItems.some(Boolean)) return;          // not the room's last item
  const text = ITEM_TAKE_TEXT[id - 1] || 0;
  if (text === 0 || text === 255) return;       // no description available for this item
  if (text !== 62) return;                      // the Western gate (logic/items.asm:409-413)
  setText(62);
}

// ChkTakeItem4 dispatch: ammo crate / weapon / suppressor / equipment item.
function takeItem(id) {
  if (id === P_AMMO_CRATE) { pickAmmoCrate(); return; }
  if (id < SUPRESSOR) { pickUpWeapon(id); return; }
  setItemAsTaken(id);
  if (id === SUPRESSOR) { invSuppressor = true; return; }     // PickSupressor: InvSupressor flag
  // Equipment: add to the inventory (inventory id = pickup id - 8, AddItemInventory) or
  // increment its units (AddItemAmount). A card's units hold its identification number.
  const inv = id - SUPRESSOR;
  if (inv === 0x1A) { recoverEquipment(); return; }           // the trash bag (logic/items.asm:122)
  items.set(inv, (items.get(inv) || 0) + ITEM_TAKE_AMOUNT[id - 1]);
  // AddItemInventory3: picking up the antenna forces a pending incoming call (items.asm:162-170). (#109)
  if (inv === SELECTED_ANTENNA) { incomingCallTimer = 0x10; radioCallFlag = 0; }
  clampInventory();
}

// PickUpWeapon + GetWeapon3: add/refill the weapon with its ItemTakeAmount (0 for guns 1-4,
// 5 for explosives); Snake's FIRST weapon is auto-selected — unless it's the grenade launcher.
function pickUpWeapon(id) {
  setItemAsTaken(id);
  const first = weapons.size === 0;
  weapons.set(id, (weapons.get(id) || 0) + ITEM_TAKE_AMOUNT[id - 1]);
  if (first && id !== GRENADE_LAUNCHER) selectedWeapon = id;
  clampInventory();
}

// PickAmmoCrate: +0x20 handgun, +0x20 SMG, +6 grenades, +2 rockets — owned weapons only.
function pickAmmoCrate() {
  for (const [w, n] of [[HAND_GUN, 20], [SUB_MACHINE_GUN, 20], [GRENADE_LAUNCHER, 6], [ROCKET_LAUNCHER, 2]])
    if (weapons.has(w)) weapons.set(w, weapons.get(w) + n);
  clampInventory();
}

// MaxAmmoRatioF cheats (passwords.asm): INTRUDER lifts every weapon's cap to 999, ISOLATION the
// rations cap (SetMaxAmmoVals checks the flags before clamping).
let maxAmmoCheat = false, maxRationsCheat = false;
// The ROM's cheat cap is BCD 999h = decimal 999 (the port stores units as plain integers, so the
// literal 0x999 meant 2457: the HUD clamps the display at 999, but ammo then had to be spent
// down by 1458 rounds before the counter visibly moved). (#68)
const MAX_CHEAT_UNITS = 999;
// LimitAmmo / ChkMaxAmount with the current rank's maxima (SetMaxAmmoVals row per Class).
function clampInventory() {
  const max = MAX_AMMO_LV[snake.class] || MAX_AMMO_LV[0];
  for (const [w, a] of weapons) weapons.set(w, Math.min(a, maxAmmoCheat ? MAX_CHEAT_UNITS : (max[w] || 0)));
  if (items.has(SELECTED_RATION))
    items.set(SELECTED_RATION, Math.min(items.get(SELECTED_RATION),
      maxRationsCheat ? MAX_CHEAT_UNITS : (MAX_RATIONS_LV[snake.class] || 3)));
}

// ---- Passwords + save/load (passwords.asm + the cassette save of GameProgressBuffer) -----------
// The ROM's five secret passwords are CHEAT codes typed while PAUSED (checked on ExitPauseMode):
// DS 4 = class +2 · ANTA WA ERAI = class +1 · INTRUDER = max ammo · ISOLATION = max rations ·
// HIRAKE GOMA = all 8 cards + Grey Fox's cell open. Typing SAVE or LOAD is ours: it opens the saved games too.
let passwordBuffer = '';
const PASSWORDS = [
  // SetMaxClass djnz cascade (passwords.asm:156-164): DS 4 (c=0) → +1 class; ANTA WA ERAI (c=1)
  // → IncClassLv ×3 = max class (the header literally reads "ANTA WA ERAI: Max. class level"). (#38)
  { code: 'DS 4',        apply: () => incClassLv() },                                          // class +1
  { code: 'ANTA WA ERAI', apply: () => { incClassLv(); incClassLv(); incClassLv(); } },         // class +3 (max)
  { code: 'INTRUDER',   apply: () => { maxAmmoCheat = true; } },         // SetMaxAmmount: only the limits, the ammo stays as it is
  { code: 'ISOLATION',  apply: () => { maxRationsCheat = true; } },
  { code: 'HIRAKE GOMA', apply: () => { for (let c = 0; c < 8; c++) if (!items.has(SELECTED_CARD1 + c)) {
      setItemAsTaken(SELECTED_CARD1 + c + 8);    // AddCardToEquip3: ItemsTaken
      items.set(SELECTED_CARD1 + c, 0x31 + c); } // the card's identification number, as ItemTakeAmount stores it (#44)
    openedDoorIds.add(0x0B); } },
];
// ReadKeyboard/AddCharPassBuf: roll into a 12-char buffer. The ROM's tables include the SPACE
// code 0x47, so a space is a real buffer character that has to be typed ("DS 4", "ANTA WA ERAI",
// "HIRAKE GOMA"). (The port accepted only [a-z0-9], matching the codes contiguously — #75.)
function passwordKey(k) {
  if (/^[a-z0-9]$/i.test(k)) passwordBuffer = (passwordBuffer + k.toUpperCase()).slice(-12);
  else if (k === ' ') passwordBuffer = (passwordBuffer + ' ').slice(-12);
}
function chkPasswords() {                       // ChkPasswords, on ExitPauseMode
  const b = passwordBuffer;
  if (b.endsWith('SAVE') || b.endsWith('LOAD')) { passwordBuffer = ''; openSaves(); return; }
  // Only the class-changing codes play SFX 0x26 — and they do it inside IncClassLv (incClassLv).
  // INTRUDER/ISOLATION/HIRAKE GOMA (SetMaxAmmount/SetMaxRations/SetAllCards) play no SFX. (#74)
  for (const p of PASSWORDS) if (b.endsWith(p.code)) { passwordBuffer = ''; p.apply(); clampInventory(); return; }
}

function serializeProgress() {                  // the GameProgressBuffer equivalent
  return {
    room: currentRoom, x: snake.x, y: snake.y, dir: snake.dir, class: snake.class, life: snake.life,
    weapons: [...weapons], items: [...items], selectedWeapon, selectedItem, invSuppressor,
    doors: [...openedDoorIds], weaponsTaken: [...weaponsTaken], itemsTaken: [...itemsTaken],
    rescuedCnt, transmiTaken, checkpoint: introCheckpoint, jennifBrotherDead,
    // RescuedArray (Variables.asm, GameDataArea+40h, 17h bytes) lies inside the GameDataArea block
    // StoreGameStat copies (A0h bytes), so the rescued prisoners are part of the snapshot. (#139)
    rescued: [...rescuedRooms],
    // More latches whose ROM bytes sit inside the StoreGameStat blocks (Variables.asm offsets):
    // EquipBagTaken Equipment+89h, MachGunStatus / ShotGunnerStat GameDataArea+30h/+31h (the
    // speech bits live in the same bytes as the dead bits we already saved), DoorBuild2LockedF
    // +2Ch, OpenBigBossDoor +10h, JeniRocketF +61h, JeniOpenDoorF. Leaving them out let a continue
    // keep post-checkpoint progress (and a LOAD lose pre-save progress), e.g. the capture scene
    // replaying after a load, or a boss's intro speech never replaying after a rollback.
    equipBagTaken, mgkSpeechDone, sgSpeechDone, doorBuild2Open, openBigBossDoor, jeniRocket, jeniOpenDoor,
    maxAmmoCheat, maxRationsCheat,
    tankKO, dozerKO, ftKO, hindDKO, mgkDead, sgDead, bigBossDead, mgDestroyed, escaped,
    exitedLorry: [...guardExitedLorry],          // Guard1/2/3ExitedLorry
    madnarMoved, switchOffMsx, schneiderCaptured,             // SwitchOffMSXF / SchneiderCaptured (radio gates)
    // Also inside the blocks of GameDataAreas: Room+06h, +08h, +09h, +0Bh-10h, +12h, GameDataArea+37h, +3Ah, +56h.
    previousRoom, radioFreq, poisoned, equipRemoved, destructionOn, destructTimer, prisonWall1Life, prisonWall2Life, weaponInUse,
    bigBossSpeechDone, desertGuardTextShown, fakeMadnarDone,
    // GameDataAreas (logic/checkpoints.asm:114-126) — the block StoreGameStat copies — starts
    // `dw Room / db 20h` then `dw PlayerControlMod / db 20h`, so the CONTROL MODE and the player
    // animation are part of the snapshot, not just the position. Most SaveStatRooms pairs land in
    // an ELEVATOR room (240,3 · 241,15 · 247,109 · 250,115 …), so dropping the mode meant a
    // continue put you in a lift shaft under free-walk rules — no X clamp, walking through the
    // walls. (User-reported.)
    controlMod: snake.controlMod, anim: snake.anim,
    // The cabin state that goes with control mode 2; without it the mode is restored but the lift
    // itself is wherever the last ride left it.
    elev: snake.controlMod === CONTROL_ELEVATOR
      ? { y: elevatorY, x: elevatorX, up: elevatorLimitUp, down: elevatorLimitDown } : null,
  };
}
function restoreVars(s) {
  snake.class = s.class; snake.maxLife = RANK_MAX_LIFE[snake.class]; snake.life = s.life;
  weapons.clear(); for (const [k, v] of s.weapons) weapons.set(k, v);
  items.clear(); for (const [k, v] of s.items) items.set(k, v);
  selectedWeapon = s.selectedWeapon; selectedItem = s.selectedItem; invSuppressor = s.invSuppressor;
  openedDoorIds.clear(); for (const d of s.doors) openedDoorIds.add(d);
  weaponsTaken.clear(); for (const w of s.weaponsTaken) weaponsTaken.add(w);
  itemsTaken.clear(); for (const i of s.itemsTaken) itemsTaken.add(i);
  rescuedCnt = s.rescuedCnt; transmiTaken = s.transmiTaken; introCheckpoint = s.checkpoint;
  jennifBrotherDead = !!s.jennifBrotherDead;   // a run-long flag like transmiTaken (#134)
  rescuedRooms.clear(); for (const r of (s.rescued || [])) rescuedRooms.add(r);   // RescuedArray (#139)
  equipBagTaken = !!s.equipBagTaken; mgkSpeechDone = !!s.mgkSpeechDone; sgSpeechDone = !!s.sgSpeechDone;
  doorBuild2Open = !!s.doorBuild2Open; openBigBossDoor = !!s.openBigBossDoor;
  jeniRocket = !!s.jeniRocket; jeniOpenDoor = !!s.jeniOpenDoor;
  maxAmmoCheat = s.maxAmmoCheat; maxRationsCheat = s.maxRationsCheat;
  tankKO = s.tankKO; dozerKO = s.dozerKO; ftKO = s.ftKO; hindDKO = s.hindDKO;
  mgkDead = s.mgkDead; sgDead = s.sgDead; bigBossDead = s.bigBossDead; mgDestroyed = s.mgDestroyed;
  escaped = s.escaped;
  if (s.exitedLorry) guardExitedLorry = [...s.exitedLorry];
  switchOffMsx = !!s.switchOffMsx; madnarMoved = !!s.madnarMoved; schneiderCaptured = !!s.schneiderCaptured;
  poisoned = !!s.poisoned; equipRemoved = !!s.equipRemoved; destructionOn = !!s.destructionOn; destructTimer = s.destructTimer || 0;
  prisonWall1Life = s.prisonWall1Life ?? 0x28; prisonWall2Life = s.prisonWall2Life ?? 0x28; weaponInUse = s.weaponInUse || 0;
  if (s.radioFreq != null) radioFreq = s.radioFreq;
  bigBossSpeechDone = !!s.bigBossSpeechDone; desertGuardTextShown = !!s.desertGuardTextShown; fakeMadnarDone = !!s.fakeMadnarDone;
}
// ClearGameVars (items.asm:525): a new game and every demo start with all of this empty. freshGame is what the page started with.
let freshGame = null;
function clearGameVars() {
  restoreVars(freshGame);
  snake.class = 0; snake.maxLife = snake.life = RANK_MAX_LIFE[0]; snake.invulnTimer = 0; snake.punchTimer = 0;      // InitPlayerVars
  checkpointSnapshot = null; pendingCheckpoint = false; introCheckpoint = null; passwordBuffer = '';
  stopWalkAnim(); snake.cameWith = snake.deepSprite = snake.entryPose = null; snake.deepFrame = 0; snake.bob = 0;       // no figure of the last game
  duckSpeechDone = false; autoReplyDone = false; replyRequested = false; radioCallFlag = 0; incomingCallTimer = 0;
  alertMode = false; redAlertFlag = false; redAlertMusic = false; roomAlert = -1; alertRespawnTimer = 0; numRespawnGuards = 0;
  mgBlast = null; mgBombBuffer = []; boss = null; dogs = []; captureStatus = 0; captureFade = 0; endingStatus = 0; deadTimer = 0;
  controlHoldWait = 0; smgTimer = 0; smgBurst = 0; parachuteCnt = 0; deepWaterDraining = false; gasDraining = false;
  bullets.length = 0; playerShots.length = 0; shotStatus.fill(0); textBox = null; lagTicks = 0; radioFreq = 0x85;     // FREQ_BIGBOSS
  currentRoom = 0;                               // so that PreviousRoom is 0
}
function restoreProgress(s) {
  restoreVars(s);
  gameState = 'play';
  if (s.previousRoom != null) currentRoom = s.previousRoom;      // setRoom makes it PreviousRoom
  setRoom(s.room);
  snake.x = s.x; snake.y = s.y; snake.dir = s.dir;
  // Restore the saved control mode / animation (see serializeProgress). Older snapshots predate
  // these fields, so fall back to a plain walk.
  snake.controlMod = s.controlMod != null ? s.controlMod : CONTROL_NORMAL;
  snake.anim = s.anim != null ? s.anim : ANIM_NORMAL;
  snake.state = 'idle';
  if (snake.controlMod === CONTROL_ELEVATOR) {
    if (s.elev) {
      elevatorY = s.elev.y; elevatorX = s.elev.x;
      elevatorLimitUp = s.elev.up; elevatorLimitDown = s.elev.down;
    } else {                                     // pre-`elev` snapshot: rebuild from the room data
      const ed = elevatorsData ? elevatorsData[s.room] : null;
      elevatorLimitUp = ed ? ed.up : 0x38;
      elevatorLimitDown = ed ? ed.down : 0xB8;
      elevatorX = 0x70;
      const fl = ed && ed.floors.find((f) => Math.abs(f.playerY - snake.y) < 8);
      elevatorY = fl ? fl.elevY : elevatorLimitDown;
    }
    elevatorStatus = 0;
  }
}
// ---- Saved games (LoadSaveLogic, logic/saveload.asm; PauseMode, Banks0123.asm:10519) -------------
// While paused F5 opens the ROM's SAVE MODE and F4 its LOAD MODE: type a file name, and the last checkpoint goes to or comes from
// the cassette. DIVERGENCE (docs/faithfulness-divergences.md, "Save medium"): a list on the page kept in localStorage, and a save
// holds the place where Snake is now. The last checkpoint is kept as well, as the entry with auto: true.
// An entry: { id, name, when, version, auto, pic, s }, s = serializeProgress().
const SAVES_KEY = 'metalgear.saves', OLD_SAVE_KEY = 'metalgear.save', SAVE_NAME_MAX = 24;
function savedGames() {                         // newest first, the checkpoint on top; always read again: another tab may have saved
  let list = null;
  try {
    list = JSON.parse(localStorage.getItem(SAVES_KEY));
    if (!Array.isArray(list)) {                 // up to v0.15 there was one save, without a name
      const old = JSON.parse(localStorage.getItem(OLD_SAVE_KEY));
      list = old ? [{ id: 1, name: 'Saved game', when: '', s: old }] : [];
    }
  } catch (e) { list = list || []; }
  return list.filter((e) => e && e.s && e.s.weapons).sort((a, b) => !!b.auto - !!a.auto || (a.when < b.when ? 1 : a.when > b.when ? -1 : b.id - a.id));
}
function storeSaves(list) {
  try { localStorage.setItem(SAVES_KEY, JSON.stringify(list)); return true; } catch (e) { return false; }   // no storage, or full
}
function savePicture() {                        // the room as it is now, half size
  try {
    draw();                                     // without PAUSE on it
    const c = document.createElement('canvas'); c.width = VIEW_W / 2; c.height = VIEW_H / 2;
    c.getContext('2d').drawImage(canvas, 0, 0, VIEW_W * SCALE, VIEW_H * SCALE, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } catch (e) { return ''; }
}
// Only where Snake can be moved: the same rooms as F1 (fkeysBlocked), and not in a scene that is not in the snapshot.
const canSave = () => gameState === 'play' && !demoActive && !fkeysBlocked() && mgBlast == null;
function saveGame(name, id) {                   // id = the save to replace; false when it did not work
  if (!canSave()) return false;
  const list = savedGames(), old = list.find((e) => e.id === id && !e.auto);
  const entry = { id: old ? old.id : 1 + Math.max(0, ...list.map((e) => e.id)), name: String(name || (old && old.name) || nextSaveName(list)).trim().slice(0, SAVE_NAME_MAX),
                  when: new Date().toISOString(), version: APP_VERSION, pic: savePicture(), s: serializeProgress() };
  return storeSaves([entry, ...list.filter((e) => e !== old)]);
}
function nextSaveName(list) { let n = 1; while (list.some((e) => e.name === 'Game ' + n)) n++; return 'Game ' + n; }
function autoSave() {                           // the start of the game is no progress: a new game leaves the old checkpoint alone
  if (demoActive || checkpointSnapshot.room === 121) return;
  const list = savedGames();
  storeSaves([{ id: 0, auto: true, name: 'Last checkpoint', when: new Date().toISOString(), version: APP_VERSION, s: checkpointSnapshot }, ...list.filter((e) => !e.auto)]);
}
function deleteSave(id) { return storeSaves(savedGames().filter((e) => e.id !== id)); }
function loadGame(id) {                         // from anywhere: in a game, on the title, in a demo, on GAME OVER
  const e = savedGames().find((x) => x.id === id);
  if (!e) return false;
  demoActive = false; demoMusic = false; demoTutorialCnt = 0;
  held.clear(); fireQueued = false; punchQueued = false; missileDirTrigger = null; ladderDirTrigger = null;
  if (bossMusicSrc) { try { bossMusicSrc.stop(); } catch (x) {} bossMusicSrc = null; }
  stopRadioNoise(); stopAlert(); stopAreaMusic();
  if (freshGame) clearGameVars();               // nothing of the running game stays
  restoreProgress(e.s);
  stopWalkAnim();
  checkpointSnapshot = e.s; pendingCheckpoint = false;     // the tape fills GameProgressBuffer: a continue goes back to it
  startAreaMusic();
  if (gate) gate.classList.add('hidden');
  return true;
}

// The window. It stops the game like the bug form does, and restores the pause that was there.
let savesOpen = false, savesPrevPaused = false;
const savesEl = (id) => document.getElementById(id);
function openSaves() {
  if (!running || savesOpen || bugFormOpen || !savesEl('saves')) return;
  savesOpen = true; savesPrevPaused = paused; paused = true;
  held.clear();
  pauseMuted = true; if (audioCtx) audioCtx.suspend().catch(() => {});
  savesEl('saves').classList.remove('hidden');
  renderSaves('');
  const name = savesEl('saves-name');
  if (name) { name.value = nextSaveName(savedGames()); if (canSave()) { name.focus(); name.select(); } else savesEl('saves-close').focus(); }
}
function closeSaves(resume) {                   // resume: a game was loaded, so play
  if (!savesOpen) return;
  savesOpen = false;
  savesEl('saves').classList.add('hidden');
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  paused = resume ? false : savesPrevPaused;
  if (pauseBtn) pauseBtn.textContent = paused ? '▶ Resume' : '⏸ Pause';
  if (paused) { redrawStatic(); return; }
  pauseMuted = false; if (audioCtx) audioCtx.resume().catch(() => {});
  last = 0; acc = 0; requestAnimationFrame(loop);
}
function saveInfo(e) {                          // "Room 118 · class 3 · life 24 · 30 Dec 2026, 14:02"
  const when = e.when ? new Date(e.when).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
  return [`Room ${e.s.room}`, `class ${e.s.class + 1}`, `life ${e.s.life}`, when].filter(Boolean).join(' · ');
}
function renderSaves(msg, bad) {
  const list = savesEl('saves-list'), info = savesEl('saves-msg'), games = savedGames(), ok = canSave();
  savesEl('saves-new').classList.toggle('hidden', !ok);
  info.textContent = msg || (ok ? '' : 'You can save as soon as you can move Snake (not in elevators, on the escape ladders or during the jump).');
  info.className = 'rf-info' + (bad ? ' bad' : '');
  list.textContent = '';
  if (!games.length) { const d = document.createElement('div'); d.className = 'rf-info'; d.textContent = 'No saved games yet.'; list.append(d); }
  for (const e of games) {
    const row = document.createElement('div'); row.className = 'save-row';
    const pic = document.createElement(e.pic ? 'img' : 'span'); pic.className = 'save-pic'; if (e.pic) { pic.src = e.pic; pic.alt = ''; }
    const txt = document.createElement('div'); txt.className = 'save-txt';
    const nm = document.createElement('b'); nm.textContent = e.name;
    const inf = document.createElement('span'); inf.textContent = saveInfo(e);
    const btns = document.createElement('div'); btns.className = 'save-btns';
    // `sure`: what cannot be undone asks for a second click
    const button = (label, sure, act) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.setAttribute('aria-label', label + ': ' + e.name);
      let asked = !sure;
      b.addEventListener('click', () => { if (asked) act(); else { asked = true; b.textContent = sure; b.classList.add('sure'); } });
      btns.append(b);
    };
    button('Load', '', () => { if (loadGame(e.id)) { closeSaves(true); unlockAudio().then(startAreaMusic); } else renderSaves('This game could not be loaded.', true); });
    if (ok && !e.auto) button('Save here', 'Replace it?', () => savesDone(saveGame('', e.id), `Saved in "${e.name}".`));
    button('Delete', 'Delete it?', () => savesDone(deleteSave(e.id), `"${e.name}" is deleted.`));
    txt.append(nm, inf, btns); row.append(pic, txt); list.append(row);
  }
}
function savesDone(ok, msg) {
  renderSaves(ok ? msg : 'That did not work: this browser does not let the site store (more) data.', !ok);
  savesEl('saves-name').value = nextSaveName(savedGames());
  savesEl('saves-close').focus();
}
function saveFromForm() { const n = savesEl('saves-name').value.trim(); savesDone(saveGame(n), `Saved as "${n || savedGames().find((e) => !e.auto).name}".`); }
function wireSaves() {
  if (!savesEl('saves')) return;
  savesEl('saves-open').addEventListener('click', (e) => { e.currentTarget.blur(); openSaves(); });
  savesEl('saves-close').addEventListener('click', () => closeSaves(false));
  savesEl('saves-save').addEventListener('click', saveFromForm);
}
// While the window is open no key reaches the game (typing in the name field still works: that is the browser's own doing).
window.addEventListener('keydown', (e) => {
  if (!savesOpen) return;
  e.stopImmediatePropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeSaves(false); }
  else if (e.key === 'Enter' && e.target && e.target.id === 'saves-name') { e.preventDefault(); if (!e.repeat) saveFromForm(); }
}, true);
// PauseMode: F4 = load, F5 = save. Both open the same window.
window.addEventListener('keydown', (e) => {
  if (!paused || bugFormOpen || gameState !== 'play' || (e.key !== 'F4' && e.key !== 'F5') || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (!e.repeat) openSaves();
});

// ---- Checkpoints (logic/checkpoints.asm) -------------------------------------------------------
// ChkSaveGameStatus: on entering one of the SaveStatRooms (room, previousRoom) transitions — and
// NOT after Metal Gear is destroyed (MetalGear_KO) — the full progress is snapshot (StoreGameStat
// copies GameDataAreas into GameProgressBuffer). RestoreGameStat replays it on a game over, so a
// death reverts to the last checkpoint (progress made since it is lost). Reuses serializeProgress.
const SAVE_STAT_ROOMS = new Set([
  '121,121', '121,0', '240,3', '240,31', '242,39', '241,15', '241,27', '242,53', '241,63',
  '243,72', '245,206', '243,95', '245,207', '244,88', '246,154', '243,81', '245,205', '247,109',
  '250,115', '165,8', '10,204', '64,11', '73,69', '125,93', '56,123', '102,75', '108,104',
  '105,78', '110,107', '118,116', '123,56',
]);
let checkpointSnapshot = null, pendingCheckpoint = false;
function chkSaveGameStatus(room) {        // called from setRoom (room transition)
  if (mgDestroyed) return;                // MetalGear_KO: no checkpoints once the base is doomed
  if (SAVE_STAT_ROOMS.has(room + ',' + previousRoom)) pendingCheckpoint = true;
}
function takePendingCheckpoint() {        // snapshot after the entry position has settled
  if (!pendingCheckpoint) return;
  pendingCheckpoint = false;
  checkpointSnapshot = serializeProgress();
  autoSave();
}

// ---- Enemy drops (ChkDropItem Banks0123.asm:12832 + SpawnItem logic/spawnitem.asm) -----------
// Rolled only on the third-PUNCH kill (the shot-kill path never reaches ChkDropItem; and the
// ROM's logic bug limits drops to ID_GUARD_SLOW — our guard's type, so it costs nothing here):
// (r >> 2) & 3 -> 0 = ration, 1 = ammo crate (ListDropItems), >= 2 = nothing. The item spawns
// at (X-8, Y-4), only once per room (SpawnedItems) and only if the first item slot is free.
// The ROM filters on ID_GUARD_SLOW: nobody else drops anything, also not a slow guard once he is alarmed.
function chkDropItem(g) {
  if (g.id !== ID_GUARD_SLOW) return;
  const roll = (rndByte() >> 2) & 3;
  if (roll >= 2) return;
  spawnItem(roll === 0 ? P_RATION : P_AMMO_CRATE, g.x - 8, g.y - 4);
}
function spawnItem(id, x, y) {
  // SpawnItem2 checks ONLY slot 0 of ItemsInTheRoom — a drop is possible while slots 1/2 still
  // hold items (picking up the slot-0 item frees it; slots never compact).
  // SpawnItem2 (logic/spawnitem.asm:38-49) sets SpawnedItems BEFORE testing slot 0, so a rolled
  // drop CONSUMES the one-per-room latch even when slot 0 was occupied and nothing spawned.
  // (The port returned first, letting a later kill drop once slot 0 freed up — issue #67.)
  if (spawnedItemLatch) return;
  spawnedItemLatch = true;
  if (roomItems[0]) return;                              // slot 0 busy: latch spent, nothing spawns
  roomItems[0] = { id, y, x };
  playSpawn();                                           // SFX 0x25 "spawn item"
}

// ---- Rank progression (Banks0123.asm: IncRescued :9634 / IncClassLv :9643 / UpdateLevels
// :9654 / DowngradeRank :9581) ------------------------------------------------------------
let rescuedCnt = 0;              // RescuedCnt: rescues toward the next rank (0-4)
const rescuedRooms = new Set();  // RescuedArray analog, keyed by room number
// DowngradeRank (Banks0123.asm:9581-9590): RescuedArray is indexed in REVERSE of RoomsPrisoner
// (InitPrisoner's `cpir` leaves c = 22 - position). The downgrade zeroes RescuedArray[0..17] but
// SAVES/RESTORES index 0Dh (=13 → RoomsPrisoner[9] = room 193, Jennifer's brother). So the
// preserved set is indices 18-22 (rooms 203/164/167/182/189) PLUS index 13 (room 193) — NOT room
// 202 (index 17, which IS reset). The prisoner.asm:40 "first 6 not restored" comment is imprecise:
// it's the first FIVE of RoomsPrisoner plus the explicitly-restored 193. (#37)
const SPECIAL_PRISONER_ROOMS = new Set([189, 182, 167, 164, 203, 193]);

// IncRescued: every 5th rescued prisoner raises the rank.
function incRescued() {
  if (++rescuedCnt < 5) return;
  rescuedCnt = 0;
  incClassLv();
}
// IncClassLv: Class caps at 3; SFX 0x26; UpdateLevels refills life at the new maximum.
function incClassLv() {
  if (snake.class >= 3) return;
  snake.class++;
  playBuf(assets.rankUpBuf);
  updateLevels(true);
}
// UpdateLevels: MaxLife 24/32/40/48 per Class; rank-up REFILLS life, a downgrade only clamps
// (DowngradeRank saves/restores Life around UpdateLevels). Ammo/ration ceilings re-clamp.
function updateLevels(refill) {
  snake.maxLife = RANK_MAX_LIFE[snake.class];
  snake.life = refill ? snake.maxLife : Math.min(snake.life, snake.maxLife);
  clampInventory();
}
// DowngradeRank: reset the counter and the REGULAR prisoners' rescued flags (specials stay
// rescued) — this happens even at Class 0; then Class-1 with SFX 0x27 and clamped levels.
function downgradeRank() {
  for (const r of [...rescuedRooms]) if (!SPECIAL_PRISONER_ROOMS.has(r)) rescuedRooms.delete(r);
  rescuedCnt = 0;
  if (snake.class === 0) return;
  snake.class--;
  playBuf(assets.rankDownBuf);
  updateLevels(false);
}

// ---- Text window (SetText → GAME_MODE_TEXT_BOX) -------------------------------------------
// Real port of the ROM text pipeline. texts.json is the decoded text table (idxTexts + the
// dictionary, Tools/export-texts.mjs; format in docs/rom-data-formats.md "Texts") — strings
// hold the RAW ROM char codes, which index font.png directly. A text prints one character per
// TickCounter & 3 == 0 TICK (TW_PrintChar2, Banks0123.asm:7989; the STAFF roll uses
// mask 7), with
// print SFX 0x23 per non-space character (TW_PrintChar6), 8px advance (4px for the 0x97
// apostrophe), +12px per line (TW_PrintNewLine :8113), and a wrap when X passes
// TextX + TextNX − 8 (:8010). A page wait (the 0xFD between pages) waits for M/Enter
// (TW_Wait), blinking the enter icon — char 0x3F at PromptXY on TickCounter bit 4
// (DrawEnterIcon :8207) — when the TextBoxType high nibble is set; text 10 instead
// auto-advances after 0x60 iterations (:8175). A key press DURING printing skips straight to
// the next page (SkipText :8130 — it does not finish the current one). Window geometry per
// type (cfg & 0x0F) is the ROM's TextBoxXYSize/TextXYSize (:8374-8387); the box is a black
// fill with a WHITE border — DrawTextBoxIn (logic/textboxappear.asm:58-62) frames the box
// with DrawRect in TextBoxEff_Col, which every TextBoxEffectDat row sets to 0x0E (white).
// The window GROWS from its centre, one step per tick, before the first character is printed
// (TextBoxAppear :7932 -> DrawTextBoxIn). The size on screen is what that growing ends at:
// TextBoxXYSize (:8383) is only the area that is saved and restored, and it is larger than the
// window for types 2, 3 (radio) and 4.
const TEXT_BOX_EFFECT = [                   // TextBoxEffectDat (:8365): [count, Y, X, stepY, stepX, NY, NX]
  [0x08, 0x1F, 0xBC, 1, 4, 2, 0x08],
  [0x13, 0x1A, 0x78, 1, 4, 4, 0x10],
  [0x1E, 0x22, 0x94, 1, 2, 4, 0x10],
  [0x21, 0x94, 0x80, 1, 3, 1, 0x03],        // type 3: the radio text box
  [0x0C, 0x1A, 0x78, 1, 6, 4, 0x10],
];
const textBoxEffect = (t) => TEXT_BOX_EFFECT[t.cfg & 0x0F] || TEXT_BOX_EFFECT[0];
// The window rectangle after `s` steps (the last one is count - 1): both edges move out by a
// step, and DrawTextBoxIn3 draws the frame one line taller than NY (`inc e`).
function textBoxRect(t, s) {
  const [, y, x, sy, sx, ny, nx] = textBoxEffect(t);
  return { x: x - s * sx, y: y - s * sy, w: nx + 2 * s * sx, h: ny + 2 * s * sy + 1 };
}
const TEXT_XY = [        // [textY, textX, clearNY, clearNX, promptY, promptX] (TextXYSize :8374)
  [0x1C, 0xA4, 0x08, 0x38, 0x1C, 0xD4],
  [0x0C, 0x34, 0x20, 0x98, 0x24, 0xC4],
  [0x08, 0x5C, 0x38, 0x80, 0x38, 0xD4],
  [0x78, 0x24, 0x38, 0xB8, 0xA8, 0xD4],
  [0x12, 0x38, 0x14, 0x88, 0x1E, 0xB8],
];
const APOSTROPHE = 0x97;                    // half-width char (TW_PrintChar5)
let textsData = null;                       // texts.json: id -> { cfg, pages: [[lines]] }
let textBox = null;                         // { id, cfg, pages, page, shown, wait, waitCnt, grow, hold }
                                            // grow = window steps done (-1 = TW_Init still to run), hold = idle ticks
let textReturnState = 'play';

// SetText (Banks0123.asm:7808): open text `id` in its window, pausing the current mode.
// mode = SkipTextMode: 0 keys page/skip (default); 2 = SetTextUnskippable (:7798) — keys are
// ignored entirely and each page auto-advances on the wait timer (the capture scene texts).
function setText(id, mode) {
  // While Snake is dead the ROM's GAME_MODE_DEAD owns the dispatch (DeadLogic) — no text box may
  // open over it. Letting setText flip gameState to 'text' here would strand the dead countdown
  // (update() routes to updateTextBox and never reaches the DeadLogic restart) — a softlock that
  // can't be escaped (issue #13). Defensive: never open text while dead.
  if (gameState === 'dead') return;
  const t = textsData ? textsData[id] : null;
  if (!t) { console.warn('No text', id); return; }
  // While playing, an iteration takes two ticks: TW_Init comes after the second. The radio and the ending are light, one tick each.
  // MessageLogic: the EMERGENCY text first clears the sprites in both buffers, two iterations (MetalGear_KO 1 -> 3).
  const wait = (gameState === 'radio' || gameState === 'ending' ? -1 : -2) - (id === 150 ? 2 : 0);
  textReturnState = gameState;
  gameState = 'text';
  textBox = { id, cfg: t.cfg, pages: t.pages, page: 0, shown: 0, wait: false, waitCnt: 0x60,
              grow: wait, hold: 0, mode: mode || 0 };
}
const pageChars = (t) => t.pages[t.page].reduce((n, l) => n + l.length, 0);
const textCharAt = (t, i) => {              // i-th printable char of the current page
  for (const line of t.pages[t.page]) {
    if (i < line.length) return line[i];
    i -= line.length;
  }
  return ' ';
};
// Next page, or close and return to the paused mode (TextBox_End → PrevGameMode).
function advanceTextPage(t) {
  if (t.page + 1 < t.pages.length) { t.page++; t.shown = 0; t.wait = false; t.waitCnt = 0x60; t.hold = 1; }   // TW_GetTextPage
  else t.closing = 2;                       // the text is wiped; TW_GetTextPage and TextBox_End take a tick each
}
function closeText(t) {
    // TextBoxExit (Banks0123.asm:8301-8324): READING certain radio texts sets event
    // flags — Jennifer's rocket promise (117), Jennifer opening the compass door (118),
    // and Schneider's discovery (138).
    // TextBoxExit (:8305-8308) returns BEFORE any flag when SkipTextF is set: "Do not mark the
    // next messages as read, so the player does not miss it accidentally". Mashing through the
    // text must NOT arm the event. (#80)
    if (!t.skipped) {
      if (t.id === 117) jeniRocket = true;
      else if (t.id === 118) jeniOpenDoor = true;
      else if (t.id === 138) schneiderCaptured = true;
    }
    textBox = null; gameState = textReturnState;
    if (gameState === 'play') redrawPitfalls();               // DrawOpenPitfalls, after the background is back
    if (gameState === 'ending') endingTextClosed();
}
let jeniRocket = false, schneiderCaptured = false;   // JeniRocketF / SchneiderCaptured
let switchOffMsx = false;   // SwitchOffMSXF — set on entering room 111 (ChkSwitchMsxOff); after this,
                            // contacting Big Boss by radio gets the "switch off your MSX" message
function updateTextBox() {
  const t = textBox;
  if (!t) { gameState = textReturnState; return; }
  // Every state below runs once per TICK: text mode is light, so an iteration never overruns into
  // the next tick (TickInProgress) as it does while playing.
  const steps = textBoxEffect(t)[0];
  if (t.grow < steps) {                     // TW_Init, then TextBoxAppear: one window step per tick
    if (++t.grow === steps) t.hold = 1;     // DrawTextBoxIn4 (finished); then TW_GetTextPage takes a tick
    return;
  }
  if (t.closing) { if (--t.closing === 0) closeText(t); return; }
  if (t.hold > 0) { t.hold--; return; }
  if (!t.wait) {
    // TW_PrintChar3 (Banks0123.asm:7994): print delay mask 3 on TickCounter (~15 chars/s).
    // TW_PrintChar2 (Banks0123.asm:7986-7994) picks the mask from the text id: the STAFF roll
    // (text 45) prints at mask 7 (half speed), everything else at mask 3. (#82)
    if ((tickCounter & (t.id === 45 ? 7 : 3)) !== 0) return;
    if (t.shown >= pageChars(t)) { t.wait = true; t.talk = 0; return; }   // the FF token -> TW_TextEnd (same mask)
    const ch = textCharAt(t, t.shown++);
    // TW_PrintChar6 (:8035-8043): the print SFX is suppressed during the ending staff roll
    // (`ld a,(EndingStatus) / cp 10 / call nz`). Spaces are always silent. (#82)
    if (ch !== ' ' && endingStatus !== 10) playBuf(assets.textBuf);   // SFX 0x23
    const it = tickCounter & 0x1C; t.talk = it === 0 ? 1 : (it & 4) ? 2 : 0;       // DrawSnakeFrame, with every character
    return;
  }
  // TW_Wait (Banks0123.asm:8143-8198), in the ROM's own branch order:
  //   mode 2            -> timer only, keys ignored, no prompt
  //   mode 1            -> keys accepted (dismissText) AND the timer; never a prompt (#79)
  //   text 10           -> keys AND the timer
  //   last page         -> keys only: no timer, no prompt
  //   high nibble set   -> keys + the blinking prompt, no timer
  //   otherwise         -> keys AND the timer (a mode-0 page with the nibble clear self-advances)
  // (The port only auto-advanced text 10 and mode 2, so other mode-0 pages stalled. #44)
  // The 0x60 timer counts TICKS: 96 of them, measured as such in a recording of the original.
  if (!textWaitAutoAdvances(t)) return;
  if (--t.waitCnt <= 0) advanceTextPage(t);
}
// Does this page's wait run the 0x60 timer? See the TW_Wait branch order above.
function textWaitAutoAdvances(t) {
  if (t.mode === 2 || t.mode === 1) return true;
  if (t.id === 10) return true;
  if (t.page + 1 >= t.pages.length) return false;     // PendingTextFlag == 0: key only
  return (t.cfg & 0xF0) === 0;                        // prompt shown -> key only; else timer
}
// The blinking enter prompt (DrawEnterIcon) is reached ONLY on the mode-0 path, for a non-last
// page whose TextBoxType high nibble is set. Modes 1 and 2 branch to the timer before it, so a
// prompt must never appear on them. (#44)
function textShowsEnterIcon(t) {
  return t.wait && !t.closing && t.mode !== 1 && t.mode !== 2 &&
         t.id !== 10 && t.page + 1 < t.pages.length && (t.cfg & 0xF0) !== 0;
}
// M / Enter: mid-print = SkipText (jump to the next page); waiting = advance. Unskippable
// texts (SkipTextMode 2) ignore the keys entirely (TW_PrintChar/TW_Wait mode checks);
// mode 1 DOES accept them (SetTextUnskip2 checks the keys before branching to the timer). (#79)
function dismissText() {
  const t = textBox;
  if (!t || t.mode === 2 || t.closing) return;
  if (t.grow < textBoxEffect(t)[0] || t.hold > 0) return;     // TextBoxAppear and TW_GetTextPage do not read the keys
  if (!t.wait && t.mode === 1) return;          // TW_PrintChar: SkipTextMode 1 takes the key only when the page is there
  // SkipText (:8130) sets SkipTextF when a key cuts a page short — that latch is what TextBoxExit
  // tests to withhold the event flags. Advancing a page that had ALREADY finished printing is the
  // normal read-through, not a skip. (#80)
  if (!t.wait) t.skipped = true;
  advanceTextPage(t);
  if (t.closing) t.closing++; else t.hold++;     // the key is read in a tick of its own
}
function drawTextWindow() {
  const t = textBox;
  if (!t) return;
  if (t.grow < 1) return;                                     // TW_Init: nothing drawn yet
  const type = t.cfg & 0x0F, last = textBoxEffect(t)[0] - 1;
  // DrawTextBoxIn: the frame of the step before in black, the inside, and the new frame in white (0Eh). FillRect works on
  // whole bytes (two dots, from an even X), so at an even X the last column of the inside keeps what it showed.
  ctx.fillStyle = '#000';
  let r = textBoxRect(t, 0);
  const frame = () => { ctx.fillRect(r.x, r.y, r.w, 1); ctx.fillRect(r.x, r.y + r.h - 1, r.w, 1); ctx.fillRect(r.x, r.y, 1, r.h); ctx.fillRect(r.x + r.w - 1, r.y, 1, r.h); };
  for (let s = 1; s <= Math.min(t.grow, last); s++) {
    frame(); r = textBoxRect(t, s);
    ctx.fillRect((r.x + 1) & ~1, r.y + 1, (r.w - 2) & ~1, r.h - 3);
  }
  ctx.fillStyle = '#fff'; frame();
  if (t.grow < last || t.closing) return;
  const [ty, tx, , clearNX, py, px] = TEXT_XY[type] || TEXT_XY[0];
  let x = tx, y = ty, drawn = 0;
  outer: for (const line of t.pages[t.page]) {
    for (const ch of line) {
      if (drawn >= t.shown) break outer;
      if (x > tx + clearNX - 8) { x = tx; y += 12; }          // wrap (TW_PrintChar4)
      drawText(ch, x, y);
      x += ch.charCodeAt(0) === APOSTROPHE ? 4 : 8;           // half-width apostrophe
      drawn++;
    }
    x = tx; y += 12;                                          // explicit newline (+12)
  }
  // Blinking enter icon (DrawEnterIcon, char 0x3F) — mode-0 non-last pages with the high nibble.
  if (textShowsEnterIcon(t) && (tickCounter & 0x10))               // bit 4, at the full tick rate
    drawText(String.fromCharCode(0x3F), px, py);
}

// ---- Prisoners (PrisonerLogic, logic/actors/prisoner.asm) --------------------------------
// REAL prisoners come from the room actor lists (actors.json — most plain prisoner rooms
// share the `ActorPrisoner` block at X 0x80, Y 0x60); their rescue texts are the real
// PrisonerTexts. Grey Fox (164) additionally renders from the SprPrisoner2 sheet in the
// room's blue sprite palette (greyfox.png). (The old DEMO_PRISONERS overlay in cluster rooms
// 3/5-9 was removed now that the connected world ships the real prisoners.)
let actorsData = null;        // actors.json: room -> { guards: [...], prisoners: [...] }
const PRISONER_LIFE = actorLife(ID_PRISONER1);   // idxActorLife[ID_PRISONER1] = 2 (one handgun bullet kills)
let prisoners = [];               // the active room's prisoners (usually 0 or 1; room 193 has 3)
// JennifBrotherDead (Variables.asm:326) — set by KillPrisoner when Jennifer's brother is killed.
// ChkRadioCalls (:1712) then stops her CALLING IN and ChkReplyJeniffer (:11144) stops her
// ANSWERING. Persists for the run; not per room. (#134)
let jennifBrotherDead = false;
let prisonerSheet = null, prisonerMeta = null;   // prisoner.png / prisoner.json (optional)
let greyFoxSheet = null;      // greyfox.png — SprPrisoner2, room 164's blue palette (same layout)
let ellenSheet = null;        // ellen.png — SprElen, tan + the red dress (room 167)
let fakeMadnarSheet = null;
let madnarSheet = null;       // madnar.png — SprMadnar, the white-coat doctor (182/189)
// ---- Pitfalls + the HELP-ME voice (PitfallLogic / ChkPitfall / ChkSayHelpMe) ----------------
// A closed pitfall triggers when Snake comes within ±40px of its centre (ChkTriggerPitfall),
// opens 2px per iteration to 64px (SFX 7 "Pitfall opens"), and from then on standing inside
// the hole KILLS outright (ChkPitfall: DecrementLife_B with all life). The HELP-ME voice
// (ID_HELPME_VOICE, room 166) cries text 128 (unskippable) every 0xC0 iterations.
let pitfalls = [];            // the active room's pitfalls: { x, y, state, size }
let helpmeActive = false, helpmeTimer = 0;

// InitPrisoner: place the room's prisoner unless his rescued flag is set.
// Pitfalls + the help-me voice come from the room actor list too (InitPitfall: closed,
// collision-armed; room 190's pre-opened pitfall is out of the exported world).
function buildPitfalls(n) {
  const a = actorsData && actorsData[n];
  pitfalls = ((a && a.pitfalls) || []).map((p) => ({ x: p.x, y: p.y, state: 'closed', size: 0 }));
  helpmeActive = !!(a && a.helpme) && !rescuedRooms.has(167);   // InitEllenVoice: silent once she is free
  helpmeTimer = 0x20;
}

// One iteration of the pitfall + help-me logic.
// RenderPitfallP0: whenever the screen is drawn again a hole that is fully open (40h) becomes 3Fh, and so does its deadly part.
function redrawPitfalls() { for (const p of pitfalls) if (p.size >= 0x40) p.size = 0x3F; }
function shooterAlarm(n) {
  if (![88, 90, 91].includes(n) || !actorsData || !actorsData[n] || !actorsData[n].guards.some((g) => g.shooter)) return;
  if (!alertMode) {
    alertMode = true; redAlertFlag = devForceRed || redAlertBit(n); redAlertMusic = devForceRed; roomAlert = n;
    if (gameState !== 'binoculars') playAlert();
  }
  alertRespawnTimer = 0x80; numRespawnGuards = 0x0A;          // InitShooter's 0x0A80, also when the alarm was on already
}
function pitfallTick() {
  if (helpmeActive && extraHere(0x03) && --helpmeTimer <= 0) {
    helpmeTimer = 0xC0;                         // ChkSayHelpMe: re-cry delay
    setText(128, 2);                            // "HELP ME!" (unskippable)
  }
  for (const p of pitfalls) {
    if (!here(p)) continue;
    if (p.state === 'closed') { if (p.touched) { p.state = 'opening'; playBuf(assets.pitfallBuf); } }    // SFX 7 "Pitfall opens"
    else if (p.state === 'opening' && (p.size += 2) >= 0x40) { p.size = 0x40; p.state = 'open'; }
  }
}

// The hole: the ROM pre-draws the full 64x64 pit image (SetupPitfall: GfxPitfall tiles via
// PitfallTileMap — exported as pitfall.png) and reveals a CENTRE-OUT window of it as the
// hole grows (PitfallLogic3/RenderPitfallP0: the source window expands from the image
// centre with HOLE_SIZE). The brick rim and black interior come from the real art.
function drawPitfalls() {
  // Dark rooms: RoomPalette11 blacks palette slots 5 and 9 — the ONLY colours the pit art
  // uses besides black — so without the flashlight the open hole is pitch black like the
  // rest of the room (and still lethal). Verified against the exported art's colour set.
  if (DARK_ROOMS.has(currentRoom) && selectedItem !== SELECTED_FLASHLIGHT) return;
  const top = 64 * (!pitfallRows ? 0 : selectedItem === SELECTED_GOGGLES && !DARK_ROOMS.has(currentRoom) ? pitfallRows.goggles : pitfallRows.rooms[currentRoom] || 0);
  for (const p of pitfalls) {
    if (p.size <= 0) continue;
    const half = p.size >> 1;
    if (pitfallImg) {
      const part = (dx, dy, w, h) => ctx.drawImage(pitfallImg, 32 + dx, top + 32 + dy, w, h, p.x + dx, p.y + dy, w, h);
      if (p.size === 0x3F) { part(-32, -32, 62, 64); continue; }        // RenderPitfallP0: 3Fh is 31 whole bytes wide
      // PitfallLogic3: each iteration a line above and a line below (VDP_Copy_Byte: from an even X), and every second
      // iteration two columns left and right. The last one, 40h, draws nothing.
      for (let j = 1; j <= Math.min(half, 31); j++) {
        const odd = j & 1; part(-j - odd, -j, 2 * j, 1); part(-j - odd, j, 2 * j, 1);
        if (!odd) { part(-j, -j, 2, 2 * j); part(j - 2, -j, 2, 2 * j); }
      }
    } else {                                   // fallback if the export is missing
      ctx.fillStyle = '#1a1208';
      ctx.fillRect(p.x - half, p.y - half, p.size, p.size);
    }
  }
}

// ---- Scorpions (ScorpionLogic, logic/actors/scorpion.asm; rooms 102/208/209) --------------
// Desert wildlife: wanders in random DIAGONALS (ScorpionSpeedDat — dir 1=up-left,
// 2=down-right, 3=down-left, 4=up-right; ±1px per iteration), charges when the player is
// within 0x51 (GetDistancePlayer), turns back at the room margins (ChkScorpionLimits).
// A sting deals NO direct damage — it POISONS (ChkScorpion, touchenemy.asm:115-121:
// Poisoned=1 + the damage SFX, skipping TouchPlayer); poison then drains 1 life every
// 0x40 ITERATIONS (GS_Playing, Banks0123.asm:12197-12206) until the ANTIDOTE is used
// (not consumed). Life 2 (idxActorLife), bullet box shape 2 = (0,8,0,8).
let scorpions = [];
let poisoned = false;                                // Poisoned (cleared by ChkUseAntidote)
const SCORPION_SPEED = { 1: [-1, -1], 2: [1, 1], 3: [1, -1], 4: [-1, 1] };  // (dy, dx)
// ScorpionSeePlayer charges via CalcShot with the DEFAULT ShotSpeed 0x80 (+difficulty*8
// — no difficulty setting here, so the base); the quantized-angle velocity comes from
// calcShot() per iteration.
const SCORPION_FRAME = { 1: 0, 3: 2, 4: 4, 2: 6 };   // sheet: UL1,UL2,LD1,LD2,RU1,RU2,DR1,DR2
let scorpionSheet = null, scorpionMeta = null;

function buildScorpions(n) {
  const a = actorsData && actorsData[n];
  scorpions = ((a && a.scorpions) || []).map((s) => ({
    x: s.x, y: s.y, vx: 0, vy: 0, dir: 0,
    status: 2, wait: 8, anim: 0, life: 2,
    frame: SCORPION_FRAME[((rndByte() ^ romTicks()) & 3) + 1],   // InitScorpion: only the sprite is random
    ...shotBoxes(ID_SCORPION),
  }));
}

function scorpionNewDir(s, out) {                    // ScorpionNewDir: one random number for the time and the direction
  const r = (rndByte() ^ s.anim) & 3;
  s.wait = r + 5; s.dir = r + 1;
  if (out) s.dir = { 1: 2, 2: 1, 3: 4, 4: 3 }[s.dir];
  [s.vy, s.vx] = SCORPION_SPEED[s.dir];
  s.frame = SCORPION_FRAME[s.dir] + ((s.anim & 4) ? 1 : 0);  // SetScorpionSprId
}
function scorpionTick() {
  if ((tickCounter & 1) !== 0) return;               // ROM iteration boundary
  for (let i = scorpions.length - 1; i >= 0; i--) {
    const s = scorpions[i];
    if (!here(s)) continue;
    if (s.life <= 0) {                               // KillActor on the logic tick
      playBuf(assets.guardDeadBuf);
      scorpions.splice(i, 1);
      continue;
    }
    s.anim = (s.anim + 1) & 0xff;
    const out = s.y < 0x11 || s.y >= 0xB0 || s.x < 0x11 || s.x >= 0xF0;  // ChkScorpionLimits
    switch (s.status) {
      case 0: {                                      // ScorpionWander
        // GetDistancePlayer (guardalert.asm:443-465) returns Chebyshev max(|dx|,|dy|), NOT Manhattan
        // — on diagonals the old |dx|+|dy| started the charge from up to ~40% too far. (#46)
        const dist = Math.max(Math.abs(snake.x - Math.floor(s.x)), Math.abs(snake.y - Math.floor(s.y)));
        if (dist < 0x51) {                           // ScorpionSeePlayer: charge (CalcShot)
          s.status = 1; s.wait = 8;
          // CalcShot with the default ShotSpeed 0x80: the QUANTIZED-angle dash (see
          // calcShot), aimed once — the scorpion always shoots PAST Snake, never
          // parking on him. At zero distance both blocks are 0 -> degree 32: a
          // full-speed down-right diagonal.
          const v = calcShot(s.x, s.y, 0x80);
          s.vx = v.vx; s.vy = v.vy;
          break;
        }
        if (out) {                                   // ScorpionTurn: opposite diagonal
          s.dir = { 1: 2, 2: 1, 3: 4, 4: 3 }[s.dir];
          const [dy, dx] = SCORPION_SPEED[s.dir]; s.vy = dy; s.vx = dx;
          s.frame = SCORPION_FRAME[s.dir] + ((s.anim & 4) ? 1 : 0);  // SetScorpionSprId
        } else if (--s.wait <= 0) scorpionNewDir(s, out);
        break;
      }
      case 1: {                                      // ScorpionAttack: toward the player
        if (out || --s.wait <= 0) { s.status = 2; s.wait = 0x14; s.vx = 0; s.vy = 0; }
        break;
      }
      case 2:                                        // ScorpionWait, then a fresh wander
        if (--s.wait <= 0) { s.status = 0; scorpionNewDir(s, out); }
        break;
    }
    moveActor(s);
  }
}

function drawScorpions() {
  for (const s of scorpions) {
    if (!turn(s)) continue;
    // SetScorpionSprId runs only on init / new dir / turn — the sprite HOLDS between
    // direction picks (and through the whole charge); it is not a free-running anim.
    const f = s.frame != null ? s.frame : SCORPION_FRAME[s.dir];
    if (scorpionSheet)
      ctx.drawImage(scorpionSheet, f * 16, 0, 16, 16, Math.floor(s.x - 8), Math.floor(s.y - 8), 16, 16);
  }
}

// ---- Land mines (InitMines, logic/actors/mine.asm) ----------------------------------------
// Buried mines placed per room (actorsinrooms.asm): INVISIBLE unless the mine detector item is
// selected (then drawn as DrawMine's 5x5 marker). Player contact destroys the mine (LIFE=0,
// touchenemy.asm:110-113) and deals ActorTouchDamage[ID_LAND_MINE-1] = 0x10 (TouchPlayer);
// SFX = the bomb blast 0x1C. Rooms 9 (12), 64 (9), 114 (8), 120 (9).
const SELECTED_MINE_DETECTOR = 7;            // Enums.asm SELECTED_MINE_DETECTOR (ItemMineDetect)
let mines = [];
function buildMines(n) {
  const a = actorsData && actorsData[n];
  mines = ((a && a.mines) || []).map((m) => ({ x: m.x, y: m.y, exploding: 0 }));
}
function mineTick() {
  if ((tickCounter & 1) !== 0) return;       // ROM iteration boundary
  for (let i = mines.length - 1; i >= 0; i--) {
    const m = mines[i];
    if (!here(m)) continue;
    if (m.exploding > 0) { if (--m.exploding <= 0) mines.splice(i, 1); continue; }
    if (m.life === 0) { m.exploding = 0x10; playBuf(assets.guardDeadBuf); }   // touched (ChkTouchEnemy2: LIFE = 0): KillActor, SFX 0x16
  }
}
// ExplosionAnim: the small explosion, frames at ANIM_CNT 0, 5 and 10
function drawMineBlasts() {
  if (explosionSSheet) for (const m of mines) if (turn(m) && m.exploding > 0) {
    const n = 0x10 - m.exploding, f = n < 5 ? 0 : n < 10 ? 1 : 2;
    ctx.drawImage(explosionSSheet, f * 16, 0, 16, 16, m.x - 8, m.y - 8, 16, 16);
  }
}
// DrawMine (mine.asm): 5x5 dots from (95h, 65h) of the second page, at (-3, -3). The colours are palette 7, 8, 14 and 15.
const MINE_PICTURE = ['fffff', 'f787f', 'fe88f', 'f787f', 'fffff'], MINE_COLORS = { 7: '#244949', 8: '#ff0000', e: '#ffffff', f: '#000000' };
function drawMines() {
  const reveal = selectedItem === SELECTED_MINE_DETECTOR;   // DrawMines: only with the detector
  for (const m of mines) {
    if (!(m.exploding > 0) && reveal) {
      MINE_PICTURE.forEach((row, y) => [...row].forEach((c, x) => {
        ctx.fillStyle = MINE_COLORS[c]; ctx.fillRect(m.x - 3 + x, m.y - 3 + y, 1, 1);
      }));
    }
  }
}

// ---- Desert security (desertsecurity.asm; room 69) ----------------------------------------
// Not a visible guard: when Snake nears the desert guards WEARING THE UNIFORM, the lock-12
// building-2 door opens ("Come in", text 127); without it, the alarm triggers. A warning (text 35)
// prints once on entry. Dismissed if Snake came from building 2 (room 73) or while the alarm is up.
const SELECTED_UNIFORM = 0x18;               // Enums.asm SELECTED_UNIFORM
const SELECTED_COMPASS = 0x0B;               // Enums.asm SELECTED_COMPASS (navigates the desert, room 103)
let desertSecurity = null, desertGuardTextShown = false;
function buildDesertSecurity(n) {
  // InitDesertSecurity: an unconditional StopAlert on entering room 69 (clears the alert so the
  // uniform/"Come in" flow can run), then dismiss if Snake arrived from building 2 (room 73). (#97)
  if (n === 69) areaAlarmReset();                          // StopAlert ends in SetAreaMusic2: the transmitter starts it again
  desertSecurity = (n === 69 && previousRoom !== 73) ? { status: 0, timer: 0x10, doorStep: 0 } : null;
}
function desertSecurityTick() {
  if (!desertSecurity || !extraHere(0x2E) || (tickCounter & 1) !== 0) return;   // ROM iteration boundary
  if (alertMode) { desertSecurity = null; return; }         // DesertSecurityLogic: removed in alert
  const ds = desertSecurity;
  if (ds.timer > 0) {                                        // ChkDesertGuardTxt: the warning text
    if (--ds.timer === 0 && !desertGuardTextShown) { desertGuardTextShown = true; setText(35, 2); }
  }
  if (ds.status === 0) {                                     // DesertSecurity1: is Snake near the guards?
    if (snake.y >= 128 || snake.x < 0x38 || snake.x >= 0xB8) return;
    ds.status = 1;                                           // and on to DesertSecurity2 at once
  }
  if (selectedItem !== SELECTED_UNIFORM) {                   // DesertSecurity2: no uniform -> alarm
    raiseAlarm(currentRoom, false, 0x1E); desertSecurity = null; return;   // DesertSecurity2: `ld a,1Eh`
  }
  if (ds.doorStep === 2) return;                             // he stays on guard: the warning may still come, and so may the alarm
  if (ds.doorStep === 0) { ds.doorStep = 1; setText(127, 2); return; }   // DesertSecurity3: "Come in"
  doorBuild2Open = true; ds.doorStep = 2;                    // DesertSecurity4: DoorBuild2LockedF
}

// ---- Elevator-guard relieve ceremony (guardelevator.asm / elevatorguardspawner.asm; room 3) -
// The full two-guard ceremony, ported faithfully. The two posted guards stand at X 0x50 / 0x90,
// look around (GuardRandomDir), and after the relieve time walk off to the right while the left
// guard announces "Relieve" (text 1); a spawner (SpawnGuardElev) periodically marches a fresh
// pair in from the right (X 0xF2) to the two posts. If the player enters the corridor (PlayerY <
// 0x3D, GuardElevSetAlert / GuardElevLeave) the alarm sounds: the first guard turns into a chasing
// alert guard (TransformAlertGuard) and the second flees to the right (GuardElevFlees, speed 4).
// Status: 0 Walk-to-post, 1 Idle/look, 2 Leave, 3 Alert (look at Snake), 4 Flee.
const ELEV_WALK = 0, ELEV_IDLE = 1, ELEV_LEAVE = 2, ELEV_ALERT = 3, ELEV_FLEE = 4;
const ELEV_DIR_NUM = { up: 1, down: 2, left: 3, right: 4 };
const ELEV_DIR_STR = { 1: 'up', 2: 'down', 3: 'left', 4: 'right' };
let elevGuards = [], elevSpawner = null;
// posted = a placed guard standing idle at its post; otherwise a relieve guard entering from 0xF2.
function makeElevGuard(x, y, posted, destX) {
  const g = { x, y, dir: posted ? 'down' : 'left', status: posted ? ELEV_IDLE : ELEV_WALK,
    wait: 0, moving: !posted, destX: posted ? x : (destX != null ? destX : 0x50), lookTimer: 0x1E,
    vx: posted ? 0 : -1, vy: 0, walkPhase: 0,
    slot: [1, 2, 3, 4, 5, 6, 7, 8].find((n) => !elevGuards.some((o) => o.slot === n)),    // AddEnemy: the first free one stepping: false, asleep: false,
    id: ID_GUARD_ELEVATOR, life: actorLife(ID_GUARD_ELEVATOR), ...shotBoxes(ID_GUARD_ELEVATOR), touchDmg: actorTouchDmg(ID_GUARD_ELEVATOR),
    punchesCnt: 0, stunnedCnt: 0, state: 'idle', anim: 0, nspr: 4 };
  g.layers = [-4, -3, -2, -1].map((n) => n + g.slot * 4);   // only these guards take sprites in room 3
  if (!posted && g.destX !== 0x90) g.wait = 0x40;          // InitGuardRelieve: time to spawn #2
  return g;
}
function buildElevRelief(n) {
  elevGuards = []; elevSpawner = null;
  if (n !== 3) return;
  const fromElev = previousRoom === ELEVATOR_ROOM;         // PreviousRoom == 240 (came up/down)
  // InitSpawnGuardElev: a shorter loop count when the player came from the elevator (no posts up).
  elevSpawner = { wait: 0x1E, loops: fromElev ? 5 : 0x13 };
  // InitGuardElevat: the two placed guards are dismissed if the player arrived via the elevator.
  if (!fromElev) { elevGuards.push(makeElevGuard(0x50, 0x30, true)); elevGuards.push(makeElevGuard(0x90, 0x30, true)); }
}
function elevReach(g) {                                     // GuardReachElevator: stop, look down, idle
  g.wait = 0; g.status = ELEV_IDLE; g.moving = false; g.dir = 'down'; g.lookTimer = 0x1E;
}
function elevRandomDir(g) {                                 // GuardRandomDir: look L/R/down (never up)
  if (--g.lookTimer > 0) return;
  const r = rndByte();
  g.lookTimer = (r & 0x0F) + 0x20;
  const dn = ELEV_DIR_NUM[g.dir], a = ((dn & 1) + ((r ^ g.anim) & 1) + dn) & 3;
  if (a !== 0) g.dir = ELEV_DIR_STR[a + 1];                 // "do not look up"
}
function elevTransform(g) {                                 // TransformAlertGuard: -> real chaser
  const ng = makeGuard({ x: g.x, y: g.y, dir: g.dir, speed: SPEED / 2, id: ID_GUARD_ELEVATOR });
  ng.anim = g.anim;                                     // it is the same actor: ANIM_CNT goes on, and his waits depend on it
  ng.life = g.life; ng.punchesCnt = g.punchesCnt; ng.slot = g.slot; ng.nspr = g.nspr; ng.layers = g.layers;
  transformAlertGuard(ng);
  guards.push(ng);
  g.remove = true;
}
// GuardElevSetAlert: the guard who sees him and the one in the next slot stop and look at Snake for 0Fh iterations.
function elevSetAlert(g) {
  const face = snake.x < g.x ? 'left' : 'right';
  for (const x of elevGuards) if (x === g || x.slot === g.slot + 1) { x.status = ELEV_ALERT; x.moving = false; x.dir = face; x.lookTimer = 0x0F; }
  if (alertMode) return;
  raiseAlarm(currentRoom, false, 0x3C);
  skipPlaces = true;
  setAlertSign(g, true);                                    // `ld h,10h`: the red sign
}
function elevGuardLogic(g) {
  if (g.status < ELEV_ALERT && alertMode) { elevTransform(g); return; }
  switch (g.status) {
    case ELEV_WALK:                                         // GuardElevatorWalk: march to the post
      if (snake.y < 0x3D) { elevSetAlert(g); break; }
      if (g.x === g.destX) { elevReach(g); break; }
      if (g.destX === 0x90) break;                          // the second guard never spawns another
      if (--g.wait === 0) elevGuards.push(makeElevGuard(0xF2, 0x30, false, 0x90));   // the second guard from the right
      break;
    case ELEV_IDLE:                                         // GuardElevIdle: look around, then leave
      if (snake.y < 0x3D) { elevSetAlert(g); break; }
      g.wait = (g.wait - 1) & 0xFF;                         // dec from 0 -> 0xFF: ~255-iteration post
      if (g.wait !== 0) { elevRandomDir(g); break; }
      g.status = ELEV_LEAVE; g.moving = true; setDirSlow(g, 'right');
      if (g.destX === 0x50) setText(1, 2);                  // the left guard announces "Relieve"
      break;
    case ELEV_LEAVE:                                        // GuardElevLeave: walk off to the right
      if (snake.y < 0x3D && snake.x + 0x10 >= g.x) elevSetAlert(g);
      break;
    case ELEV_ALERT: {                                      // GuardElevAlert: slot 1 becomes a chaser, slot 2 flees
      if (--g.lookTimer > 0) break;
      const [one, two] = [1, 2].map((n) => elevGuards.find((x) => x.slot === n));
      if (one) elevTransform(one);
      if (two) { two.status = ELEV_FLEE; two.moving = true; two.dir = 'right'; two.vx = 4; two.vy = 0; }
      if (g === one) return;
      break;
    }
  }
  endStep(g);
  if (leftRoom(g)) g.remove = true;
}
function elevReliefTick() {
  if (currentRoom !== 3) return;
  if (!extraHere(0x28)) { /* not his place */ }
  else if (alertMode) elevSpawner = null;                    // SpawnGuardElev -> DismissActor0
  else if (elevSpawner && --elevSpawner.wait <= 0) {
    elevSpawner.wait = 0x1E;
    if (--elevSpawner.loops <= 0) { elevSpawner.loops = 0x17; elevGuards.push(makeElevGuard(0xF2, 0x30, false, 0x50)); }
  }
  for (let slot = 1; slot < 16; slot++) {
    const g = elevGuards.find((x) => x.slot === slot);       // a guard spawned now takes a later slot, so he acts this iteration too
    if (!g || g.remove || !here(g)) continue;
    if (g.stunnedCnt > 0) { g.stunnedCnt--; stunnedBounce(g); continue; }
    g.anim = (g.anim + 1) & 0xff;
    if (g.life <= 0) { g.remove = true; playBuf(assets.guardDeadBuf); }   // RunEnemyLogic -> KillActor
    else if (g.punched) { if (chkKillPunching(g)) g.remove = true; else { endStep(g); if (leftRoom(g)) g.remove = true; } }
    else elevGuardLogic(g);
  }
  elevGuards = elevGuards.filter((g) => !g.remove);
}
function drawElevRelief() {
  for (const g of elevGuards) if (turn(g)) drawGuardOne(g);               // reuse the guard sprite renderer
}

// ---- Gas clouds (GasLogic, logic/actors/gas.asm) ------------------------------------------
// Every gas room's ID_GAS spots: hidden for a RANDOM time (the R register, up to 255
// iterations), then visible 0x20 iterations animating 2 frames every 8 (Anim2FramesActor),
// then hidden again with a fresh random delay. Pure ambience — no collision.
let gasClouds = [];
function buildGasClouds(n) {
  const a = actorsData && actorsData[n];
  gasClouds = ((a && a.gas) || []).map((g) => ({
    x: g.x, y: g.y, visible: false, timer: rndByte() || 256, anim: 0, frame: 0,
  }));
}
function gasCloudTick() {
  if ((tickCounter & 1) !== 0) return;             // ROM iteration boundary
  for (const g of gasClouds) {
    if (!here(g)) continue;
    g.anim = (g.anim + 1) & 0xff;
    if (g.visible && (g.anim & 7) === 0) g.frame ^= 1;           // Anim2FramesActor, only while it shows
    if (--g.timer > 0) continue;
    g.visible = !g.visible; g.frame = 0;
    g.timer = g.visible ? 0x20 : rndByte() || 256;       // InitGas: `ld a,r`
  }
}
function drawGasClouds() {
  if (!gasSheet) return;
  for (const g of gasClouds) {
    if (!turn(g)) continue;
    if (!g.visible) continue;
    const f = g.frame;                             // 2 frames, swapped every 8 iterations
    ctx.drawImage(roomSheet(gasSheet), f * 16, 0, 16, 16, Math.floor(g.x - 8), Math.floor(g.y - 8), 16, 16);
  }
}
let gasSheet = null;

// ---- Rolling barrels (RollingBarrelLogic, logic/actors/rollingbarrels.asm) ----------------
// Rooms 141/153/191/205 (the ROM aliases 153 and 191 to ActorsRoom141 through idxActorsRooms):
// ONE barrel actor sits at the top-centre (x 128, y 8) and rolls horizontally, accelerating
// ±8/256 px per iteration and bouncing between X 56 and 200 (SFX 0x1D).
// It is NOT a single barrel: the actor draws 18 sprites as a 16-wide COLUMN of 9 stacked segments
// spanning Y 8..152 — a rolling wall you dodge through the bottom corridor. Touching ANY of it =
// ALL LIFE (ActorTouchDamage[ID_ROLLING_BARREL-1] = 0xFF).
// The art is the REAL SprRollingBarrel, exported to assets/barrel.png +
// barrel.json by `dotnet run --project Tools/MetalGearSpriteMover -- --export-barrel`
// (RollBarrels1/2 OR-pairs laid out by SprOffsets7; colours from idxActorSprCols[ID-1] =
// ActorSprColors3 {02h,4Dh} resolved through SprsetPal19 -> grey 146 / dark grey 73, OR-ing to
// slot 0Fh = black — a metal drum). It was a
// single badly-drawn 16x16 blob (#20), then a procedural gradient cylinder (#111) — both wrong.
const ROM_DIR_DOWN = 2, ROM_DIR_LEFT = 3;             // ACTOR.Direction values (1=Up 2=Down 3=Left 4=Right)
let barrels = [];
function buildBarrels(n) {
  const a = actorsData && actorsData[n];
  // dir mirrors ACTOR.Direction, which SetupEnemyRoom leaves ZERO for a fresh barrel — see the
  // acceleration quirk in barrelTick. Only a wall bounce ever writes it.
  barrels = ((a && a.barrels) || []).map((b) => ({ x: b.x, y: b.y, vx: 0, dir: 0, anim: 0,
    life: 2, dmgTable: NO_WEAPON_DMG, ...shotBoxes(ID_ROLLING_BARREL) }));   // they stop shots
}
// InitRollingBarrel reads PlayerX to pick the start direction, and the ROM runs it AFTER the player
// has been placed: the room-change routine is LocatePlayerEntry (Banks0123.asm:11863) THEN
// SetupEnemyRoom (:11925). Our setRoom() builds actors first and the caller positions Snake
// afterwards, so reading snake.x inside buildBarrels saw the PREVIOUS room's X — the barrel then
// started rolling straight at the door you had just come through. Deferred here instead and flushed
// before the first actor tick, which is the ROM's order. (#113)
// The deferred half of SetupEnemyRoom: actor init that depends on where the player ended up. Runs
// once, before the first actor tick of the new room, so it sees the ENTRY position — the ROM's
// LocatePlayerEntry -> SetupEnemyRoom order (Banks0123.asm:11863/11925). (#113)
function flushRoomEntryInit() {
  if (!roomEntryInitPending) return;
  takePendingCheckpoint();                       // InitRoom2: ChkSaveGameStatus, before anybody moves
  roomEntryInitPending = false;
  if (boss && boss.kind === 'sg' && boss.status === 0) {                  // InitShotGunner: he rolls towards Snake
    boss.vx = snake.x < boss.x ? -4 : 4; boss.dir = boss.vx < 0 ? 'left' : 'right';
  }
  for (const g of guards) if (g.shooter && g.state !== 'alert') initShooter(g);
  for (const g of guards) if (g.state === 'alert' && g.status === 'waitalert') { setDirFast(g, dirToPlayer(g).far); animateGuard(g); g.walkAwayDir = g.dir; }   // InitGuardAlert
  for (const j of jetpacks) if (j.mode === 'takeoff') j.dir = dirToPlayer(j).far;        // InitJetpackTakeoff: where Snake comes in
  initBarrelDirections();
  // InitSpawnDog (dogspawner.asm:8-18): SpawnX/SpawnY = GetPlayerXY, i.e. the dogs come in where
  // Snake entered. (The routine's `cp 20` guard on Player X is dead code — both branches store D.)
  if (dogSpawner) { dogSpawner.x = snake.x; dogSpawner.y = snake.y; }
}
function initBarrelDirections() {
  // InitRollingBarrel (rollingbarrels.asm:115-128): DE = +80h (right) by default; PlayerX >= 80h
  // switches it to -80h (left). 0x80 in 8.8 fixed point = 0.5 px/iteration, away from the player.
  for (const b of barrels) b.vx = snake.x < 0x80 ? 0.5 : -0.5;
}
function barrelTick() {
  if ((tickCounter & 1) !== 0) return;             // ROM iteration boundary
  for (const b of barrels) {
    if (!here(b)) continue;
    b.anim = (b.anim + 1) & 0xff;                  // Anim2FramesActor mask 3: 2 frames / 4 iterations
    // ChkBarrelBounce (rollingbarrels.asm:82-107) runs BEFORE the acceleration. Right wall: X >= 200
    // -> X = 199, speed -80h, Direction = DIR_DOWN; left wall: X < 56 -> X = 57, speed +80h,
    // Direction = DIR_LEFT. (The ROM re-uses DIR_DOWN/DIR_LEFT as "moving left"/"moving right"
    // markers here — they are never a real facing for this actor.) SFX 0x1D on either.
    if (b.x >= 200) { b.x = 199 + b.x % 1; b.vx = -0.5; b.dir = ROM_DIR_DOWN; playBuf(assets.barrelHitBuf); }
    else if (b.x < 56) { b.x = 57 + b.x % 1; b.vx = 0.5; b.dir = ROM_DIR_LEFT; playBuf(assets.barrelHitBuf); }
    // RB_IncrementSpeed (rollingbarrels.asm:64-73): `ld a,(Direction); rra` — carry = bit 0 — picks
    // +8 (accelerate right) or -8 (accelerate left), in 8.8 fixed point.
    // ROM QUIRK, reproduced deliberately: InitRollingBarrel never sets Direction, and SetupEnemyRoom
    // (Banks0123.asm:6128-6132) zeroes the whole EnemyList first, so Direction is 0 on the FIRST leg
    // -> bit 0 clear -> the barrel always accelerates LEFT until its first wall bounce sets a real
    // marker. So a barrel launched rightward (player in the left half) decelerates over ~16
    // iterations, stops, and rolls back left. (The port used to accelerate along the current
    // direction of travel, which never turned it around.) #113
    b.vx += (b.dir & 1) ? 8 / 256 : -8 / 256;
    b.x += b.vx;
  }
}
function drawBarrels() {
  if (!barrelSheet || !barrelMeta) return;
  const { frameWidth: fw, frameHeight: fh, offsetX, offsetY } = barrelMeta;
  for (const b of barrels) {
    if (!turn(b)) continue;
    // Anim2FramesActor with mask 3 (RollingBarrelLogic:9) — 2 frames, swapped every 4 iterations.
    const f = (b.anim >> 2) & 1;
    ctx.drawImage(barrelSheet, f * fw, 0, fw, fh,
                  Math.floor(b.x) + offsetX, Math.floor(b.y) + offsetY, fw, fh);
  }
}
let barrelSheet = null, barrelMeta = null;

// ---- Power switches + the electric floor (powerswitch.asm / damageelectric.asm) -----------
// Rooms with electrified floor tiles (ChkElectricFloor): 16/37/110 use tiles 0x60/0x61,
// room 40 uses 0x45/0x46, room 116 uses 0x40/0x41. The floor is LIVE while PowerSwitchOn —
// set by the room's switch actor (ID_POWER_SWITCH in 37/110, ID_JETPACK_SWITCH in 40);
// SHOOTING the switch dead turns the floor off for the visit. Standing on a live tile:
// SFX 0x18, an 8-frame damage delay, 2 life per zap. (Room 16's GUARD_SWITCH operator and
// room 116's Metal Gear floor land with their own slices — those floors stay inert here.)
const ELECTRIC_TILES = { 16: [0x60, 0x61], 37: [0x60, 0x61], 110: [0x60, 0x61],
                         40: [0x45, 0x46], 116: [0x40, 0x41] };
let powerSwitch = null;        // { x, y, life, jetpack } — the room's destructible switch
let powerSwitchOn = false;
// PowerSwitchY/PowerSwitchX (Banks0123.asm:13608) — where the WRECKED switch is drawn once it has
// been blown up, or null for "no power switch destroyed". ErasePowerSw/ChkDrawDestroyPS (:13617,
// :13647) redraw it every frame while PowerSwitchOn == 0 and the coordinates are non-zero.
let powerSwitchOff = null;
let powSwOffImg = null, powSwOffRoofImg = null, powSwOffMeta = null;
let powerFadeBright = 4, powerFadeDelta = 1;   // PowerSwitchLogic palette fade: BRIGHT 0..6
let powerSwitchAnim = 0;                       // its ANIM_CNT: the fade runs from the moment the switch appears
// InitPowerSwitch (powerswitch.asm): BRIGHT = 4, fading in, the floor live.
function startPowerSwitch(x, y) {
  powerSwitch = { x, y, life: 2, dmgTable: POWER_SWITCH_DMG, ...shotBoxes(ID_POWER_SWITCH) };
  powerSwitchOn = true; powerFadeBright = 4; powerFadeDelta = 1; powerSwitchAnim = 0;
}
// weapondamage.asm row for ID_POWER_SWITCH (index 0x2C-1=43): every weapon is 0xFF (no damage)
// EXCEPT the remote-control MISSILE (=5). With LIFE 2, only the missile (weapon id 7) can blow the
// fuse — the whole point of the electric-floor puzzle. (Was destroyable by any weapon — issue #26.)
const POWER_SWITCH_DMG = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 5 };
function buildPowerSwitch(n) {
  const a = actorsData && actorsData[n];
  const p = a && a.powerswitch;
  // SetupEnemyRoom (Banks0123.asm:6094-6106) zeroes PowerSwitchOn AND PowerSwitchY/X on every room
  // change, and InitPowerSwitch re-arms the switch — so a blown switch is NOT remembered: the wreck
  // shows for the rest of this room visit only, and the switch (and its floor) is back if you leave
  // and return. Reproduced literally.
  powerSwitchOff = null;
  // A JETPACK switch (room 40) does NOT arm the floor at entry — the jetpack guard's
  // descend-and-flip event creates the real power switch mid-scene (JetpackSwitchLogic2).
  if (p && p.jetpack) { powerSwitch = null; powerSwitchOn = false; return; }
  powerSwitch = null; powerSwitchOn = false;
  if (p) startPowerSwitch(p.x, p.y);
}
function chkElectricFloor() {
  if (!powerSwitchOn) return;
  const pair = ELECTRIC_TILES[currentRoom];
  if (!pair || !assets.collision || !assets.collision.tiles) return;
  if (snake.invulnTimer > 0) return;               // the damage delay gates repeats
  const c = assets.collision;
  const tileAt = (x) => c.tiles[((snake.y >> 3) * c.width) + (x >> 3)];   // GetTilePlayer row
  const l = tileAt(snake.x - 4), r = tileAt(snake.x + 4);
  if (l === pair[0] || l === pair[1] || r === pair[0] || r === pair[1]) {
    playBuf(assets.electricBuf);                   // SFX 0x18
    snake.invulnTimer = 8;                         // DamageDelayTimer = 8
    snake.life = Math.max(0, snake.life - 2);      // DecrementLife_2
    if (snake.life === 0) enterDead();
  }
}
function powerSwitchTick() {
  if (!here(powerSwitch || {})) return;
  if (powerSwitch && powerSwitch.life <= 0) {      // shot dead: the floor dies with it
    // ErasePowerSw (Banks0123.asm:13603-13645): mark it destroyed, remember where it stood as
    // PowerSwitchY = ACTOR.Y - 8 / PowerSwitchX = ACTOR.X - 4, SetRoomPal (the floor colour stops
    // pulsing) and DismissActor, then draw the WRECK there — two 8x8 room tiles, the second 8px
    // below the first, VDP-copied from page 1. It is not a sprite and not an explosion: room 40
    // (the roof floor) reads PowSwOffGfxX = {50h,70h}, every other room the word before it,
    // {30h,38h}; SY is always 10h, and TileToVramAdd's page-1 grid (tile A at x=(A&1Fh)*8,
    // y=(A>>5)*8) inverts those to room tiles 46h/47h and 4Ah/4Eh. Exported byte-exact by
    // `--export-powerswitch`. (The port used to just delete the switch, leaving clean wall.)
    powerSwitchOff = { x: powerSwitch.x - 4, y: powerSwitch.y - 8, roof: currentRoom === 40 };
    powerSwitch = null;
    powerSwitchOn = false;
  }
  // PowerSwitchLogic (powerswitch.asm:24-58): every 4 iterations (ANIM_CNT & 3) BRIGHT += DELTA,
  // then the palette entry becomes rgb(BRIGHT,BRIGHT,BRIGHT) — D = BRIGHT<<4|BRIGHT (R,B),
  // E = BRIGHT (G). 4 iterations = 8 of our 60Hz ticks.
  //
  // ChkRevertFade is `cp 7 / call nc` — it fires on BRIGHT >= 7 INCLUDING the 0xFF wrap when the
  // fade-out runs past zero, and it rewrites BRIGHT *before* the colour is read:
  //   BRIGHT hits 7   -> clamped to 6, DELTA = -1   (so 7 is never displayed; the peak is 6)
  //   BRIGHT hits 0xFF-> clamped to 1, DELTA = +1   (0 IS displayed on the way down — full black)
  // Displayed ramp: ...5,6,6,5,4,3,2,1,0,1,2,3,4,5,6,6,... (The port used to clamp to 1..7 with a
  // pure-white peak at 7 — wrong at both ends. Earlier still it was a yellow sine pulse — #24.)
  if (powerSwitchOn && (tickCounter & 1) === 0 && (++powerSwitchAnim & 3) === 0) {
    powerFadeBright = (powerFadeBright + powerFadeDelta) & 0xFF;
    if (powerFadeBright >= 7) {                       // cp 7 -> carry clear
      if (((powerFadeBright + 1) & 0xFF) === 0) powerFadeBright = 1;   // the 0xFF wrap
      else powerFadeBright = 6;
      powerFadeDelta = powerFadeDelta === 1 ? -1 : 1;
    }
  }
}
// PowerSwitchLogic doesn't repaint tiles — it rewrites ONE palette entry (slot 9, or slot 5 in
// rooms 40/116) to rgb(BRIGHT,BRIGHT,BRIGHT), so exactly the pixels drawn through that slot pulse
// and every other pixel in those tiles is untouched. Our rooms are flat PNGs with no palette left,
// so RoomViewer exports a STENCIL of that slot per electric room (<n>.electric.png, written by
// --export-web); we recolour just those pixels. (Was a 'lighten' blend over the whole 8x8 tile,
// which washed out the entire floor slab instead of its live conductor pixels — issue #112.)
// The tinted stencils are cached per BRIGHT level (only 0..6 ever occur).
const electricTintCache = new Map();
function electricTint(img, bright) {
  const key = `${currentRoom}:${bright}`;
  let cv = electricTintCache.get(key);
  if (cv) return cv;
  cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const c2 = cv.getContext('2d');
  const v = Math.round((bright & 7) * 255 / 7);        // RGB component 0..7 -> 0..255
  c2.fillStyle = `rgb(${v},${v},${v})`;
  c2.fillRect(0, 0, cv.width, cv.height);
  c2.globalCompositeOperation = 'destination-in';      // keep only the stencil's pixels
  c2.drawImage(img, 0, 0);
  electricTintCache.set(key, cv);
  return cv;
}
// ChkDrawDestroyPS (Banks0123.asm:13647-13658): while a switch has been blown up in this room
// (PowerSwitchY non-zero and PowerSwitchOn == 0), the wreck is re-rendered over the background.
// Two 8x8 room tiles stacked into an 8x16 image at (PowerSwitchX, PowerSwitchY) — the switch's
// own position offset by (-4,-8), so it sits centred on where the panel was.
function drawDestroyedPowerSwitch() {
  if (!powerSwitchOff) return;
  const img = powerSwitchOff.roof ? infrared('switchRoof', powSwOffRoofImg) : infrared('switch', powSwOffImg);
  if (!img) return;
  ctx.drawImage(img, powerSwitchOff.x, powerSwitchOff.y);
}
// The door is drawn from the same tiles, so its slot-5 (or 9) pixels pulse with the floor. The slot's colour is read from the
// room picture under the stencil; no other slot has that colour (counted in room 40: 14491 of 14491 pixels).
function recolourPixels(d, from, to) {
  for (let i = 0; i < d.length; i += 4)
    if (d[i + 3] && d[i] === from[0] && d[i + 1] === from[1] && d[i + 2] === from[2]) { d[i] = to[0]; d[i + 1] = to[1]; d[i + 2] = to[2]; }
}
let pixelsOf = (img) => {
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
  const c = cv.getContext('2d'); c.drawImage(img, 0, 0); return { cv, c, data: c.getImageData(0, 0, cv.width, cv.height) };
};
const electricSlotColour = new Map();                // room -> [r,g,b]
function electricDoor(img, plain = img) {               // `plain`: the same door in the room's own colours, which show where colour 9 is
  const r = rooms.get(currentRoom);
  if (!electricLive() || !r || !r.electric || !r.img || !img.width) return img;
  let from = electricSlotColour.get(currentRoom);
  if (!from) {
    const s = pixelsOf(r.electric).data.data, p = pixelsOf(r.img).data.data;
    for (let i = 3; i < s.length && !from; i += 4) if (s[i]) from = [p[i - 3], p[i - 2], p[i - 1]];
    electricSlotColour.set(currentRoom, from || (from = [-1, -1, -1]));
  }
  const key = img.src + ':' + powerFadeBright;
  let cv = electricTintCache.get(key);
  if (!cv) {
    const q = pixelsOf(img), v = Math.round(powerFadeBright * 255 / 7);
    const d = q.data.data, p = plain === img ? d : pixelsOf(plain).data.data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] && p[i] === from[0] && p[i + 1] === from[1] && p[i + 2] === from[2]) d[i] = d[i + 1] = d[i + 2] = v;
    q.c.putImageData(q.data, 0, 0);
    electricTintCache.set(key, cv = q.cv);
  }
  return cv;
}
// PowerSwitchLogic writes the palette for the first time in its 4th iteration.
const electricLive = () => powerSwitchOn && powerSwitchAnim >= 4;
function drawPowerSwitchFloor() {
  if (!electricLive()) return;
  const r = rooms.get(currentRoom);
  const stencil = r && r.electric;
  if (!stencil) return;
  ctx.drawImage(electricTint(stencil, powerFadeBright), 0, 0);
}

// ---- The roof: bridges, the air flow, the parachute, the jetpack event --------------------
// Bridges (BridgeLogic, logic/actors/bridge.asm; rooms 45/46): EIGHT walkway segments
// sweep horizontally over the chasm, each at its own speed (BridgesSpeeds 0x40..0x100 in
// 8.8 = 0.25..1px/iteration), ALL reversing every 0x20 iterations (the controller).
// Touching a segment (touch shape 7 — GetShapeInfo's inc/dec nets ImpactAreasInfo ROW 7:
// offY=0 distY=8, offX=0 distX=16) sets the isOnBridge flag — NOTHING ELSE: the ROM does
// not carry Snake, he has to walk. The 16px-spaced segments' +-8 bands tile the column
// seamlessly: the ROM's strict <8 never sees the odd boundary rows (its player Y stays
// even at 2px/iteration), so our sub-pixel Y uses <=8 — the same effective coverage.
// Standing on the chasm tiles (tile number 1) with no flag is THE FALL (ChkOnBridge).
const BRIDGE_SPEEDS = [0x40, 0x80, 0xC0, 0x100, 0x100, 0xC0, 0x80, 0x40];
let roofBridges = [];
let bridgeSheet = null;   // (the parachute pose now lives in snake.png as 'parachute-fall')
function buildBridges(n) {
  const a = actorsData && actorsData[n];
  // InitBridge: MOVEMENT_CNT starts at 0x10 (then 0x20 per flip) — the segments
  // oscillate +-16px*speed AROUND their data positions, staying aligned with the
  // fixed ends. (A 0x20 start swings them 0..+32 to the right of the ROM positions.)
  roofBridges = ((a && a.bridges) || []).map((b, i) => ({
    x: b.x, y: b.y, vx: (BRIDGE_SPEEDS[i % 8] / 256), cnt: 0x11,          // the first iteration goes to the set-up
  }));
}
function bridgeTick() {
  if ((tickCounter & 1) !== 0 || !roofBridges.length || !extraHere(0x01)) return;     // the controller's place is the first
  let flip = false;
  const ctl = roofBridges[0];
  if (--ctl.cnt <= 0) { ctl.cnt = 0x20; flip = true; }       // BridgeCtrlLogic
  for (const b of roofBridges) {
    if (flip) b.vx = -b.vx;
    b.x += b.vx;
  }
}
function chkOnBridge() {
  if (!roofBridges.length || roofBridges.some((b) => b.touched)) return;       // SetOnBridge: flag only, no fall
  // ChkOnBridge -> GetTilePlayer: the tile at (X-4, Y) and the NEXT tile column —
  // both must be the chasm tile (1) to fall; the fixed bridge ends use other tiles.
  const c = assets.collision;
  if (!c || !c.tiles) return;
  const ti = ((snake.y >> 3) * c.width) + ((snake.x - 4) >> 3);
  if (c.tiles[ti] === 1 && c.tiles[ti + 1] === 1)
    startFall(currentRoom === 45 ? 1 : 2);
}
function drawBridges() {
  if (!bridgeSheet) return;
  // Sprite 0x35 (actorspriteattr.asm:360): TWO 16x16 singles at offsets (-16,-8) and
  // (0,-8) — a 32x16 walkway centered on the actor X (matching touch shape 7 |dx|<16).
  for (const b of roofBridges) {
    if (!turn(b)) continue;
    ctx.drawImage(bridgeSheet, 0, 0, 16, 16, Math.floor(b.x - 16), Math.floor(b.y - 8), 16, 16);
    ctx.drawImage(bridgeSheet, 16, 0, 16, 16, Math.floor(b.x), Math.floor(b.y - 8), 16, 16);
  }
}

// The fall (ChkParachute, logic/nextroom.asm:204-254): jumping off the roof (room 117's
// open edge door 0x91) or missing a bridge (45/46). WITH the PARACHUTE selected: two
// screens of the brick wall (room 204, HeightParachuteCnt=2), drifting down in parachute
// control; the landing rooms are 5 (from 45), 6 (from 46), 10 (from 117). WITHOUT it:
// FreeFall — Snake lands in the yard dead (all life).
const PARACHUTE_LANDING = { 1: 5, 2: 6, 3: 10 };
// SetLandingPos2 (nextroom.asm:540-573): each yard has a FIXED landing spot —
// room 5 (lorries) (0x68,0x38), room 6 (dogs left) (0x80,0xA8), room 10 (dogs
// right) (0xA0,0x80) — used by both the parachute landing and the dead free-faller.
const LANDING_XY = { 5: [0x68, 0x38], 6: [0x80, 0xA8], 10: [0xA0, 0x80] };
let parachuteCnt = 0, parachuteJumpId = 0;
function startFall(jumpId) {
  parachuteJumpId = jumpId;
  if (selectedItem === SELECTED_PARACHUTE) {
    const pose = playerSpriteKey();
    parachuteCnt = 2;                              // HeightParachuteCnt
    stopAlarm();                                   // StopAlert on the jump
    changeRoom(204);
    snake.x = 0x80; snake.y = 0x30;                // SetParachuteMode: centered, top
    snake.controlMod = CONTROL_PARACHUTE;
    snake.anim = ANIM_PARACHUTE;
    snake.state = 'idle'; snake.entryPose = pose;  // AnimatePlayer turns him in his first iteration here
  } else {                                         // FreeFall: lands dead in the yard
    const room = PARACHUTE_LANDING[jumpId] || 10;
    changeRoom(room);
    [snake.x, snake.y] = LANDING_XY[room];         // SetLandingPos2
    snake.invulnTimer = 0;
    damage(0xFF);
  }
}
// ParachuteLogic (Banks0123.asm:8564): fall 1px/iteration, swaying ±1 with TickCounter
// bit 4; exiting the bottom of room 204 either repeats the wall or lands (SetLandingRoom).
function parachuteControl() {
  snake.y += 1;
  snake.x += (romTicks() & 16) ? -1 : 1;
  snake.state = 'idle';
  if (snake.y >= 186) {                            // ChkExitRoom -> NextParachuteRoom
    if (--parachuteCnt > 0) { changeRoom(204); snake.y = 0x30; return; }  // SetParachuteStartY (X keeps the drift)
    const room = PARACHUTE_LANDING[parachuteJumpId] || 10;
    changeRoom(room);
    [snake.x, snake.y] = LANDING_XY[room];         // SetLandingXY -> SetLandingPos2
    snake.dir = 'up';                              // PlayerDirection = up on touchdown
    snake.controlMod = CONTROL_NORMAL;
    snake.anim = ANIM_NORMAL;
    snake.entryPose = 'up-idle'; snake.animTimer = WALK_LEAD; snake.walkPhase = WALK_STANDING;      // SetLandingXY: SnakeSprId, PlayerFrameNum and PlayerAnimWaitCnt 0
  }
}

// The roof air flow (ChkRoofAirFlow, Banks0123.asm:9284-9316): room 53's band
// (Y 0x50-0x5F, X 0x48-0xBF) blows Snake back UP (3px/iteration until Y < 0x30) unless
// the BOMB BLAST SUIT is selected — the gate the user remembered.
function chkRoofAirFlow() {
  if (currentRoom !== 53 || selectedItem === SELECTED_BOMB_SUIT) return false;
  if (snake.y < 0x50 || snake.y >= 0x60) return false;
  if (snake.x < 0x48 || snake.x >= 0xC0) return false;
  if (held.has('dir:down')) return true;           // InAirFlow: he holds his place and can still go left or right
  snake.controlMod = CONTROL_AIRFLOW;
  playBuf(assets.airflowBuf);                      // SFX "Pushed back by roof air"
  return true;
}
function airFlowControl() {                        // his legs stay as they were: nothing animates him
  if (snake.y < 0x30) snake.controlMod = CONTROL_NORMAL;   // ExitAirFlow
  else snake.y -= 3;
}

// ---- Jetpack guards (logic/actors/jetpack.asm) --------------------------------------------
// Room 40's ID_JETPACK_SWITCH: a flying guard descends to the wall switch (Y 0x86), flips
// it with the CLICK (creating the POWER SWITCH actor at (0x44,0x70) — the floor goes
// LIVE), then takes off; rooms 44/48's ID_JETPACK_TAKEOFF guards launch when seen. A
// flying jetpack hovers in a figure-eight (acceleration toward alternating Y 0x60/0x70 /
// X 0x78/0x88 targets) and snipes at Snake on a random 0x1E+ cadence. Life 2.
let jetpacks = [];
let jetguardSheet = null, shadowSheet = null;
function buildJetpacks(n) {
  const a = actorsData && actorsData[n];
  jetpacks = ((a && a.jetpacks) || []).map((j) =>                 // InitJetpackTakeoff: on his feet, looking at Snake
    makeJetpack(j.x, j.y, j.mode, ID_JETPACK_TAKEOFF, { dir: dirToPlayer(j).far, floor: true }));   // SprOffsets11: shadow at +0
  // InitJetpackSwitch: he is not there when Snake comes back out of room 160, so the floor stays safe.
  if (a && a.powerswitch && a.powerswitch.jetpack && previousRoom !== 160)
    jetpacks.push(makeJetpack(a.powerswitch.x, a.powerswitch.y, 'descend', ID_JETPACK_SWITCH, { dir: 'up', shadowY: a.powerswitch.y + 30 }));
}
function makeJetpack(x, y, mode, id, more) {
  return { x, y, mode, wait: 0x20, shadowY: y, vx: 0, vy: 0, anim: 0, life: actorLife(id), ...shotBoxes(id), ...more };
}
// JetPackMove: accelerate towards (78h,60h), or (88h,70h) in the second half of ANIM_CNT.
function jetpackMove(j) {
  const late = (j.anim & 0x80) !== 0;
  j.vy += (Math.floor(j.y) < (late ? 0x70 : 0x60) ? 0x18 : -0x18) / 256;
  j.vx += (Math.floor(j.x) < (late ? 0x88 : 0x78) ? 0x30 : -0x30) / 256;
}
// ChkActorExitRoom (Banks0123.asm:12909), after every actor's MoveActor: past the edge of the room he is dismissed for
// good. That is not a kill, so it does not count for the reinforcement limit.
function leftRoom(a) {
  const x = Math.floor(a.x) & 0xff, y = Math.floor(a.y) & 0xff;
  return y >= 193 || x >= 255 || x < 7;
}
function jetpackTick() {
  if ((tickCounter & 1) !== 0) return;
  for (let i = jetpacks.length - 1; i >= 0; i--) {
    const j = jetpacks[i];
    if (!here(j)) continue;
    // KillJetpack (Banks0123.asm:13320), the kill logic IdsKillLogic assigns to the three jetpack
    // ids: the trooper is replaced by a 3-frame explosion — sprite 7Ah while ANIM_CNT < 5, 7Bh
    // while < 0Ah, 7Ch after — and only DismissActor'd at 0x10. He used to vanish on the same frame.
    // He does NOT hold his reinforcement slot while exploding: KillActor sets bit 7 on ACTOR.ID and
    // CountEnemyType (:7411) compares the FULL byte, so a dying actor stops being counted the
    // instant it is killed — see respawnTick's live count.
    // (#136. The explosion COLOURS are identical to ExplosionAnim's — ExplosionSprColx1 and
    // ExplosionSprColx3 are both `dw 4806h` — and so are the patterns: NormalExplosion1-3 and
    // SmallExplosion1-3 both use 38h/3Ch, 40h/44h, 48h/4Ch. So the small-explosion sheet is exact.)
    if (j.dying != null) {
      if (++j.dying >= 0x10) jetpacks.splice(i, 1);
      continue;
    }
    if (j.life <= 0) {
      j.dying = 0; playBuf(assets.guardDeadBuf);
      // NumSprites is 4 until he flies, for the shadow stays where it is; so its two sprites are never given back.
      if (j.mode !== 'fly') { extraActors.push({ nspr: 2, gone: true, alive: () => false }); j.nspr = 4; }
      if (numRespawnGuards > 0) numRespawnGuards--;      // KillActor -> DecRespawnGuards: ids 14h, 15h and 16h all count
      continue;
    }
    j.floor = false;
    j.anim = (j.anim + 1) & 0xff;
    switch (j.mode) {
      case 'descend':                              // JetpackSwitchLogic: down to the switch
        if (!j.started) { j.started = true; if (!alertMode) raiseAlarm(currentRoom, false, 0x5A); }
        if (j.y < 0x86) j.y += 2;                  // MoveActor, until he stands at the switch
        else {
          playBuf(assets.clickBuf);                // SFX 0x15
          startPowerSwitch(0x44, 0x70); powerSwitchAnim = 1;            // the floor goes LIVE
          j.dir = dirToPlayer(j).far;
          j.mode = 'takeoff'; j.wait = 0x20;
        }
        break;
      case 'takeoff':                              // JetpacTakeoff: rise, then fly
        if (--j.wait > 0) j.y -= 1;
        else {
          j.mode = 'fly'; j.wait = 0x2D;
          if (!alertMode) raiseAlarm(currentRoom, false, 0x1E);
        }
        break;
      case 'fly': {                                // JetPackMove: the hover oscillation
        j.dir = dirToPlayer(j).far;                // GetDirToPlayer: he keeps looking at Snake
        jetpackMove(j);
        if (--j.wait <= 0) {                       // a random-cadence shot at the player
          j.wait = 0x1E + ((rndByte() ^ j.anim) & 0x0F);
          fireGuardBullet(j, false);               // ID_BULLET (0x3D): flies through walls
        }
        j.y += j.vy; j.x += j.vx;                  // MoveActor, after the logic
        if (leftRoom(j)) jetpacks.splice(i, 1);
        break;
      }
    }
    // No body-contact damage: InitJetpack/InitJetpackTakeoff/InitJetpackSwitch all set
    // COLLISION_CFG=2 (player SHOTS only, bit0 clear), so only the jetpack's bullets hurt
    // Snake — touching the guard is harmless. (jetpack.asm:20/84/145; issue #42)
  }
}
let blackShadow = null;                            // RoomPalette10: slot 9 is black
function blackSheet(img) {
  if (blackShadow || !img.width) return blackShadow || img;
  const q = pixelsOf(img), d = q.data.data; for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 0;
  q.c.putImageData(q.data, 0, 0); return blackShadow = q.cv;
}
function drawJetpacks() {
  // SprJetGuard (loaded over the guard slots in jetpack rooms): two stacked OR-pairs
  // per facing (sheet: tops D,L,U,R = frames 0-3, bottoms = frames 4-7) + the SprShadow
  // ground spot. Airborne attr (JetPackDown, SprOffsets12): body at y-32/y-16 with the
  // shadow cast at y+30. It is only updated while flying (NumSprites 6); in the takeoff and the descent
  // to the switch (NumSprites 4) it stays where the init frame drew it. On his feet (JetPackDown_, SprOffsets11) the
  // body is 1px lower. The shadow is ActorSprColors8's slot 9: RoomPalette8's (0,1,1) in every room with jetpacks.
  if (!jetguardSheet) return;
  for (const j of jetpacks) {
    if (!turn(j)) continue;
    const x = Math.floor(j.x - 8);
    if (j.dying != null) {                          // KillJetpack: the explosion replaces him (#136)
      if (explosionSSheet) {
        const f = j.dying < 5 ? 0 : j.dying < 10 ? 1 : 2;
        ctx.drawImage(explosionSSheet, f * 16, 0, 16, 16, x, Math.floor(j.y - 24), 16, 16);   // NormalExplosion1-3: (-24, -8)
      }
      continue;
    }
    if (shadowSheet) ctx.drawImage(selectedItem === SELECTED_GOGGLES ? blackSheet(shadowSheet) : shadowSheet, 0, 0, 16, 16, x, Math.floor(j.mode === 'fly' ? j.y + 30 : j.shadowY), 16, 16);
    const f = { down: 0, left: 1, up: 2, right: 3 }[j.dir] || 0;
    ctx.drawImage(jetguardSheet, f * 16, 0, 16, 16, x, Math.floor(j.y - (j.floor ? 31 : 32)), 16, 16);
    ctx.drawImage(jetguardSheet, (4 + f) * 16, 0, 16, 16, x, Math.floor(j.y - 16), 16, 16);
  }
}

// ---- Dogs (DogLogic, logic/actors/dog.asm; room 207) --------------------------------------
// Sleep (random 0x20-0x38 iterations, lying) -> listen (random 20-32, sitting) -> a coin
// flip back to sleep or RUN: charge at the player on ONE AXIS at 3px/iteration, re-aiming
// (with a BARK, SFX 3) every random 20-32 iterations, flipping to the other axis on wall
// collisions. Life 2, touch damage 2.
let dogs = [];
let dogSheet = null;
// NumBasementDogs (Variables.asm) — how many basement dogs were in the room just left; the
// ID_SPAWN_DOG spawner in the room you enter releases exactly that many. Set in setRoom().
let numBasementDogs = 0;
// The room's ID_SPAWN_DOG, or null. It is NOT a dog: InitSpawnDog (dogspawner.asm:7-21) assigns no
// sprite, sets COLLISION_CFG = 0 (no collision with the player OR his shots), and overwrites its
// SpawnX/SpawnY with the PLAYER's position — its own data coordinate is never used. Every basement
// room carries it at the same (128,96), which is inside a wall in several of them, so exporting it
// as a placed dog drew a phantom second dog standing in the scenery. (User-reported.)
let dogSpawner = null;
function buildDogs(n) {
  const a = actorsData && actorsData[n];
  dogs = ((a && a.dogs) || []).map((d) => ({
    x: d.x, y: d.y, vx: 0, vy: 0, anim: d.basement ? rndByte() : 0, frame: 0, life: 2,      // InitDogBasement: ANIM_CNT = R
    ...shotBoxes(d.basement ? ID_DOG_BASEMENT : ID_DOG),
    basement: !!d.basement,
    // InitDogBasement: a placed dog lies asleep (status 0, Timer 0x40). A surface dog (room 207)
    // uses the sleep/listen/charge DogLogic.
    status: 0,
    wait: d.basement ? 0x40 : 0x20 + ((rndByte() ^ romTicks()) & 3) * 8,
    dir: d.basement ? (snake && snake.y < d.y ? 1 : 2) : 2,
  }));
  // Timer 30h; position deferred to flushRoomEntryInit (it must read Snake's ENTRY position).
  dogSpawner = (a && a.dogSpawner) ? { from: enterDir, x: 0, y: 0, timer: 0x30 } : null;
}
// SpawnDogLogic (dogspawner.asm:31-46), once per ROM iteration: count the timer down; on 0, spawn
// one ID_DOG_BASEMENT at the spawn point and decrement NumBasementDogs — reloading the timer with
// 30h — until the budget is empty, then DismissActor0 removes the spawner. A spawned dog enters
// already running (InitDogBasement's spawned path), unlike a placed one which lies asleep.
function dogSpawnerTick() {
  if (!dogSpawner || !extraHere(0x1D) || (tickCounter & 1) !== 0) return;      // ROM iteration boundary
  if (--dogSpawner.timer > 0) return;
  if (numBasementDogs <= 0) { dogSpawner = null; return; } // DismissActor0
  numBasementDogs--;
  dogSpawner.timer = 0x30;
  if (dogs.filter((d) => d.basement).length >= 2) return;  // InitDogBasement: the third one is dismissed
  const d = { x: dogSpawner.x, y: dogSpawner.y, vx: 0, vy: 0, anim: 0, frame: 0, life: 2, ...shotBoxes(ID_DOG_BASEMENT),
    basement: true, status: 1, wait: 0, dir: 0 };
  if (!takeSlot(d, ID_DOG_BASEMENT)) return;
  if (dogSpawner.from === 1 || dogSpawner.from === 2) dogRunVert(d); else dogRunHoriz(d);     // InitRunningDog: NextRoomDirect
  dogs.push(d);
}
const DOG_SPEEDS = { 1: [-3, 0], 2: [3, 0], 3: [0, -3], 4: [0, 3] };  // (dy, dx)
const DIR_NAME = [null, 'up', 'down', 'left', 'right'];
const dogBlocked = (d, dir, far, probes) => tileCollision(d.x + DOG_PROBE[dir][0] * far, d.y + DOG_PROBE[dir][1] * far, DIR_NAME[dir], probes);
const dogRnd = (d) => ((rndByte() ^ d.anim) & 3) + 5;      // GetRandom3
function dogAim(d) {                                       // DogMove2: the far axis, or the near one when that is blocked
  const { far, near } = dirToPlayer(d);
  d.dir = ELEV_DIR_NUM[dogBlocked(d, ELEV_DIR_NUM[far], 8, PROBES_SHAPE1) ? near : far];
  [d.vy, d.vx] = DOG_SPEEDS[d.dir];
  d.wait = dogRnd(d) * 4;
}
// DogBasementLogic (dogbasement.asm): a free-roaming dog — sleep (0) -> run (1) -> chase (2). It
// runs in a cardinal direction at 3px, turns when an 8px-ahead probe hits a wall, and when it gets
// near the player it chases, re-aiming on its current axis with a bark every 0x18 iterations.
const DOG_PROBE = { 1: [0, -1], 2: [0, 1], 3: [-1, 0], 4: [1, 0] };
function dogRun(d, dir) { d.dir = dir; [d.vy, d.vx] = DOG_SPEEDS[dir]; }
function dogRunVert(d) { d.frame = 0; dogRun(d, Math.floor(snake.y) < d.y ? 1 : 2); }      // SetVertDogSpeed
function dogRunHoriz(d) { d.frame = 0; dogRun(d, Math.floor(snake.x) < d.x ? 3 : 4); }     // SetDogHorSpeed
function dogNearPlayer(d) {                                                 // ChkDogNearPlayer
  // One byte arithmetic: near the top or the left edge the range starts below 0, and then he is never near.
  const between = (p, v, r) => { const lo = (p - r) & 0xFF; return lo < v && ((lo + 2 * r) & 0xFF) >= v; };
  if (d.dir === 3 || d.dir === 4) {                                         // moving horizontally (ChkDogNearPlayer3)
    return Math.abs(snake.y - d.y) < 0x30 && between(snake.x, d.x, 0x20);
  }
  return Math.abs(snake.x - d.x) < 0x30 && between(snake.y, d.y, 0x18);     // moving vertically (ChkDogNearPlayer2)
}
function dogChgDir(d) {                                                     // ChkDogChgDir: turn at a wall
  if ((d.anim & 7) === 0) d.frame ^= 1;                                     // Anim2FramesActor
  if (!dogBlocked(d, d.dir, 8, PROBES_SHAPE2)) return;
  if (d.x >= 242 || d.x < 12 || d.y < 28 || d.y >= 180) return;             // at the edge he runs out of the room
  let dir = d.dir >= 3 ? 1 : 3;                                             // the first free one from there, 19h pixels away
  for (let k = 0; k < 4; k++, dir = dir % 4 + 1) if (!dogBlocked(d, dir, 0x19, PROBES_SHAPE2)) { dogRun(d, dir); return; }
}
function basementDogMove(d) {
  if (d.dir <= 2 && d.x < 0x20) d.x = 0x20;
  if (d.status === 0) {                                                     // DogBaseSleep
    if ((d.anim & 31) === 0) d.frame ^= 1;
    if (--d.wait <= 0) { dogRunVert(d); d.status = 1; }
  } else if (d.status === 1) {                                              // DogBaseRun: roam until near the player
    if (dogNearPlayer(d)) { d.status = 2; d.wait = 0x18; }
    dogChgDir(d);
  } else {                                                                  // DogBaseChase
    dogChgDir(d);
    if (--d.wait <= 0) {
      playBuf(assets.barkBuf);                                              // SFX 3
      d.wait = 0x18;
      if (d.dir <= 2) dogRunVert(d); else dogRunHoriz(d);
    }
  }
}
function dogTick() {
  dogSpawnerTick();
  if ((tickCounter & 1) !== 0) return;
  for (let i = dogs.length - 1; i >= 0; i--) {
    const d = dogs[i];
    if (!here(d)) continue;
    if (d.life <= 0) { playBuf(assets.guardDeadBuf); dogs.splice(i, 1); continue; }
    d.anim = (d.anim + 1) & 0xff;
    if (d.basement) basementDogMove(d);
    else if (d.status === 0) {                     // DogSleep
      if (--d.wait <= 0) { d.status = 1; d.wait = dogRnd(d) * 4; d.sleep = d.wait * 2; }
    } else if (d.status === 1) {                   // DogListen: a coin flip
      if (--d.wait <= 0) {
        if ((rndByte() ^ d.anim) & 1) { d.status = 2; dogAim(d); }
        else { d.status = 0; d.wait = d.sleep; }
      }
    } else if (dogBlocked(d, d.dir, 8, PROBES_SHAPE1)) dogAim(d);             // DogMove: charge...
    else if (--d.wait <= 0) { playBuf(assets.barkBuf); dogAim(d); }           // ...and aim again, with a bark (SFX 3)
    d.x += d.vx; d.y += d.vy;                      // MoveActor
    if (leftRoom(d)) dogs.splice(i, 1);            // a bite (ChkTouchEnemies) raises no alarm
  }
}
// dog.png pair-frames (pattern base 0x60): down1=0,1 down2=2,3 left1=4,5 left2=6,7
// up1=8,9 up2=10,11 right1=12,13 right2=14,15 lying=16 listening=17. Up/down frames are
// two pairs STACKED (16x32); left/right side-by-side (32x16).
const DOG_RUN_BASE = { 2: 0, 3: 4, 1: 8, 4: 12 };
function drawDogs() {
  if (!dogSheet) return;
  for (const d of dogs) {
    if (!turn(d)) continue;
    // surface dog: status 0 lying / 1 listening / 2 running. basement dog: 0 lying, 1/2 running.
    const lying = d.status === 0, listening = !d.basement && d.status === 1;
    if (lying || listening) {
      const f = lying && !d.frame ? 16 : 17;       // asleep in the basement he lifts his head now and then
      ctx.drawImage(dogSheet, f * 16, 0, 16, 16, Math.floor(d.x - 8), Math.floor(d.y - 8), 16, 16);
      continue;
    }
    const second = d.basement ? d.frame : !(d.anim & 4);          // AnimateRunningDog: bit 2 set = the first frame
    const base = DOG_RUN_BASE[d.dir] + (second ? 2 : 0);
    if (d.dir === 1 || d.dir === 2) {              // tall frames: SprOffsets15 (-16,-8)/(0,-8)
      ctx.drawImage(dogSheet, base * 16, 0, 16, 16, Math.floor(d.x - 8), Math.floor(d.y - 16), 16, 16);
      ctx.drawImage(dogSheet, (base + 1) * 16, 0, 16, 16, Math.floor(d.x - 8), Math.floor(d.y), 16, 16);
    } else {                                       // long frames: SprOffsets16 (-8,-16)/(-8,0)
      ctx.drawImage(dogSheet, base * 16, 0, 16, 16, Math.floor(d.x - 16), Math.floor(d.y - 8), 16, 16);
      ctx.drawImage(dogSheet, (base + 1) * 16, 0, 16, 16, Math.floor(d.x), Math.floor(d.y - 8), 16, 16);
    }
  }
}

// ---- Coward Duck (CowardDuckLogic, logic/actors/cowardduck.asm; room 193) -----------------
// Jennifer's brother's jailer: gated on CARD8 (he reappears until it's taken). Intro text
// 139 once + boss music; then the loop — sidestep toward the player 8 iterations at 2px,
// stop and THROW A BOOMERANG (elliptical flight via the sine table, clockwise by side,
// random short range, returns and vanishes), wait 5, return toward the room centre, and
// again. Life 0x14, touch 8; his death drops CARD8 at (0x38, 0x70) (DismissActor4).
let duck = null, duckSpeechDone = false;
let boomerangs = [];
let duckSheet = null, boomerangSheet = null;
// Card8Taken (the flag set when CARD8 is collected): the port tracks card ownership in `items`, so
// derive it instead of carrying a separate flag (kept in sync with save/load and the HIRAKEGOMA
// cheat for free). InitCowardDuck reads Card8Taken (cowardduck.asm:307), so the jailer reappears
// until the card is actually picked up — even after the duck is killed and drops it.
function card8Taken() { return items.has(SELECTED_CARD1 + 7); }   // CARD8 = SELECTED_CARD1+7 (0x15)
function buildDuck(n) {
  boomerangs = [];
  const a = actorsData && actorsData[n];
  if (!a || !a.duck || card8Taken()) { duck = null; return; }
  duck = { x: a.duck.x, y: a.duck.y, homeX: a.duck.x, status: 0, timer: 3,
           vx: 0, anim: 0, frame: 0, life: 0x14, ...shotBoxes(ID_COWARD_DUCK) };
  startBossMusic();                                // SetBossMusic
}
function duckTick() {
  if ((tickCounter & 1) !== 0 || !duck || !here(duck)) return;
  const d = duck;
  if (d.life <= 0) {                               // DismissActor4: the CARD8 drop
    playBuf(assets.guardDeadBuf);
    roomItems[0] = { id: 0x1D, x: 0x38, y: 0x70 }; // CARD8 pickup
    playBuf(assets.spawnBuf);
    duck = null;
    stopBossMusic(); areaAlarmReset();
    return;
  }
  d.anim = (d.anim + 1) & 0xff;
  duckLogic(d);
  d.x += d.vx;                                     // MoveActor runs after the logic
}
function duckLogic(d) {
  switch (d.status) {
    case 0:                                        // the intro speech (text 139, once)
      if (--d.timer > 0) return;
      if (!duckSpeechDone) { duckSpeechDone = true; setText(139, 2); }
      d.timer = 0x10; d.status = 1;
      return;
    case 1:                                        // CD_ChoseLR: toward the player
      if (--d.timer > 0) return;
      d.timer = 8; d.vx = snake.x >= d.x ? 2 : -2; d.status = 2;
      return;
    case 2:                                        // CD_MoveAndShot
      if ((d.anim & 7) === 0) d.frame ^= 1;        // Anim2FramesActor: toggles, and keeps the pose afterwards
      if (--d.timer > 0) return;
      d.timer = 5; d.vx = 0; d.status = 3;
      {                                            // InitBoomerang
        const b = { sx: d.x, sy: d.y - 0x10, x: d.x, y: d.y - 0x10, angY: 64, dAngY: -2, angX: 64, dAngX: -4,
          ccw: d.x < 0x80, short: (rndByte() & 1) !== 0, counter: d.x < 0x80 ? 2 : 0, anim: 0 };
        if (!takeSlot(b, ID_BOOMERANG)) return;
        boomerangs.push(b);
      }
      playBuf(assets.boomerangBuf);                // SFX 6
      return;
    case 3:                                        // CD_ChoseLRCenter
      if (--d.timer > 0) return;
      d.timer = 8; d.vx = d.x >= 0x80 ? -2 : 2; d.status = 4;
      d.frame = 0;                                 // SpriteId 18h
      return;
    case 4:                                        // CW_MoveRestart
      if ((d.anim & 7) === 0) d.frame ^= 1;
      if (--d.timer > 0) return;
      d.timer = 8; d.vx = 0; d.status = 1;
      return;
  }
}
function boomerangTick() {
  if ((tickCounter & 1) !== 0) return;
  for (let i = boomerangs.length - 1; i >= 0; i--) {
    const b = boomerangs[i];
    if (!here(b)) continue;
    b.anim++;
    b.angY += b.dAngY;
    let a = b.angY;
    if (b.angY >= 64 || b.angY < 0) {              // BoomInvertYSpeed, which leaves the new delta + 2 in A
      b.dAngY = -b.dAngY;
      if (b.dAngY === -2) { boomerangs.splice(i, 1); continue; }   // returned: dismissed
      a = b.dAngY + 2;
    }
    // GetSinCos: B = SinTable[3Fh - (A & 3Fh)], 0-255. The ROM halves it for Y (or quarters, short range) and
    // quarters it for X.
    const cosY = SIN_TABLE[0x3F - (a & 0x3F)];
    b.angX += b.dAngX;
    a = b.angX;
    if (b.angX >= 0x40 || b.angX < 0) { a = b.dAngX = -b.dAngX; b.counter++; }   // BoomChgXDelta: the new delta in A
    const cosX = SIN_TABLE[0x3F - (a & 0x3F)];
    b.y = b.sy + (b.short ? cosY >> 2 : cosY >> 1);        // srl b: whole pixels
    b.x = b.sx + ((b.counter >= 2 && b.counter < 4) ? -(cosX >> 2) : cosX >> 2);
  }
}
function drawDuck() {
  drawBoomerangs();                                // actors of their own: they fly on after his defeat
  if (!duck || !duckSheet || !turn(duck)) return;
  const fire = duck.status === 3;
  const base = fire ? 2 : 0;
  // Anim2FramesActor (mask 7) toggles the walk pose (CowardDuck1/2) while moving, and he keeps the last pose while
  // he waits — frame B borrows the fire pose's legs, like the ROM's CowardDuck2 rows.
  const walk2 = !fire && duck.frame === 1;
  const dx = Math.floor(duck.x - 8);
  // CowardDuck1/Fire: SprOffsets1 (-27/-11, -8); CowardDuck2's raw rows put the torso 1px to the right.
  ctx.drawImage(duckSheet, base * 16, 0, 16, 16, dx + (walk2 ? 1 : 0), Math.floor(duck.y - 27), 16, 16);
  ctx.drawImage(duckSheet, (walk2 ? 3 : base + 1) * 16, 0, 16, 16, dx, Math.floor(duck.y - 11), 16, 16);
}
function drawBoomerangs() {
  // The boomerang: SprBoomenrang's 3 spin frames (white, color 0x0E), advancing every
  // 2 iterations (BoomerangLogic's SPIN_CNT).
  for (const b of boomerangs) {
    const f = (b.anim >> 1) % 3;
    if (boomerangSheet)
      ctx.drawImage(boomerangSheet, f * 16, 0, 16, 16, Math.floor(b.x - 8), Math.floor(b.y - 8), 16, 16);
  }
}

// ---- The mid-bosses: Tank (67), Bulldozer (71), Arnolds (83), Fire Trooper (95) -----------
// Each is a permanent-KO boss with the Mercenary music. Tank (tank.asm): drifts up/down at
// 0.5px/iteration with idle beats; the CANNON fires a shell when Snake stands in its
// column (±4), and the MACHINE GUNS burst 0x2D iterations every 0x1E from alternating
// sides, a bullet every 8 with a cycling 0-4 X-speed fan. Life 0x37; touch = crush (all
// life); shell blast 0x20 damage. Bulldozer (bulldozer.asm): pushes DOWN in accelerating
// phases (0x60/0x80/0xC0/0xE0 per 256) with 0x10 stops, halting at Y 160; life 0x28,
// touch = crush. Arnolds (arnold.asm, x2, gated on CARD7): watch flipping randomly, then
// dash at 3px/iteration when Snake crosses their row (±0x10); life 0x28 each, touch 8;
// the SECOND death drops CARD7 at (0x30,0x30). Fire Trooper (firetropper.asm, gated on
// FireTrooper_KO): intro text 108, stalks horizontally (2px/iteration, X 0x60-0x80) and
// sweeps his EIGHT flames out and back (flame touch 8); life 0x1E, touch 4.
let midBosses = [], ftFlames = [];
let tankSheet = null, dozerSheet = null, arnoldSheet = null, ftSheet = null;
let arnoldLegsSheet = null, flameSheet = null, tankShellSheet = null;
let tankKO = false, dozerKO = false, ftKO = false;
let tankShells = [];
function buildMidBosses(n) {
  midBosses = []; ftFlames = []; tankShells = [];
  // Per-enemy damage columns (idxWeaponPow, data/weapondamage.asm): the TANK (ID 9)
  // dies only to LAND MINES (5), the BULLDOZER (ID 0x12) only to GRENADES (5), the
  // ARNOLDS (ID 0x1A) only to ROCKETS (10); the Fire Trooper takes the defaults.
  const TANK_DMG   = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 5, 7: 0 };
  const DOZER_DMG  = { 1: 0, 2: 0, 3: 5, 4: 0, 5: 0, 6: 0, 7: 0 };
  const ARNOLD_DMG = { 1: 0, 2: 0, 3: 0, 4: 10, 5: 0, 6: 0, 7: 0 };
  if (n === 67 && !tankKO) {
    // ActorsRoom067: (0x90, 0x10) — the sprite hangs y-48..0 ABOVE the actor, so it
    // emerges from the top gate.
    midBosses.push({ kind: 'tank', x: 0x90, y: 0x10, vy: 0.5, life: 0x37, anim: 0,
                     cannon: 0x3C, mgTimer: 0x1E, mgOn: false, mgSide: 1, mgShot: 0,
                     // InitTank (tank.asm:7-25): MovingTime 0x9A, Status 0 (TankMove), speed +0.5 down.
                     moveTime: 0x9A, tankStatus: 0, tankStatusCopy: 0, stopTime: 0, dmgTable: TANK_DMG,
                     ...shotBoxes(ID_TANK) });
    startBossMusic();
  } else if (n === 71 && !dozerKO) {
    // ActorsRoom071: (0x70, 0x20), the 48x48 blade block centered on the actor.
    midBosses.push({ kind: 'dozer', x: 0x70, y: 0x20, vy: 0x60 / 256, life: 0x28, anim: 0,
                     phase: 0, timer: 0x30, dmgTable: DOZER_DMG,
                     ...shotBoxes(ID_BULLDOZER) });
    startBossMusic();
  } else if (n === 71) {
    areaAlarmReset();       // InitBulldozer -> DismissActor9 -> SetBulldozerKO -> SetAreaMusic: his empty room ends the alarm
  } else if (n === 83 && !itemsTaken.has(SELECTED_CARD1 + 6 + 8)) {        // InitArnold: Card7Taken is card 7's byte in ItemsTaken
    // ActorsRoom083: both at x 0x80 — the top row (y 0x2C) and the bottom row (0xB2).
    midBosses.push({ kind: 'arnold', x: 0x80, y: 0x2C, life: 0x28, anim: 0, status: 0,
                     wait: arnoldRndWait(), vx: 0, dir: 'left', face: 'left', dmgTable: ARNOLD_DMG,
                     ...shotBoxes(ID_ARNOLD) });
    midBosses.push({ kind: 'arnold', x: 0x80, y: 0xB2, life: 0x28, anim: 0, status: 0,
                     wait: arnoldRndWait(), vx: 0, dir: 'left', face: 'left', dmgTable: ARNOLD_DMG,
                     ...shotBoxes(ID_ARNOLD) });
    // InitArnold (arnold.asm:7-28): Direction = DIR_LEFT + bit 6 of Y, which is 0 for both rows (2Ch, B2h), and
    // NO SetBossMusic: the area music keeps playing.
  } else if (n === 95 && !ftKO) {
    // ActorsRoom095: (0x70, 0x20).
    midBosses.push({ kind: 'ft', x: 0x70, y: 0x20, life: 0x1E, anim: 0, status: 0,
                     wait: 2, vx: 0, facing: 'right', step: 0, jet: 0,   // InitFireTrooper: SpriteId 2Ch
                     ...shotBoxes(ID_FIRE_TROOPER) });
    // The 8 flame actors exist from the start, hidden. InitFlame: ANIM_CNT = R, so each flickers at its own time.
    ftFlames = Array.from({ length: 8 }, () => {
      const a0 = rndByte();
      return { x: 0x70, y: 0x20, a0, anim: a0, hidden: true, life: 0xFF, kind: 'flame', dmgTable: null,
               ...shotBoxes(ID_FLAME) };
    });
    startBossMusic();
  }
}
// SetArnoldRndWait (arnold.asm:266): r = (R xor ANIM_CNT) >> 3, wait = r + r/2 + 1 = 1..47 iterations.
const arnoldRndWait = (b) => { const r = (rndByte() ^ (b ? b.anim : 0)) >> 3; return r + (r >> 1) + 1; };
function midBossTick() {
  if ((tickCounter & 1) !== 0) return;
  for (let i = tankShells.length - 1; i >= 0; i--) {        // the tank's cannon shells
    const s = tankShells[i];
    if (!here(s)) continue;
    if (s.explode != null) {                                // the landed ID_BIG_EXPLOSION: Moving = 0, it does NOT fall
      if (--s.explode <= 0) tankShells.splice(i, 1);        // it lingers 0x12 iterations, and still hurts. (#73)
      continue;
    }
    if (s.timer != null) {                                  // desert air shell (ThankShellLogic)
      // ThankShellLogic (tankshell.asm:33-42): AddActorSpeedX +-18h EVERY iteration, so the X
      // speed ACCELERATES (0x18/256 = 0.09375 px/iter^2) — the shell curves out, it does not
      // drift at a constant rate. (#73)
      s.vx = (s.vx || 0) + (s.left ? -0x18 : 0x18) / 256;
      if (s.timer > 1) { s.x += s.vx; s.y += 6; }           // MoveActor; it stands still from the moment it bursts
      if (leftRoom(s)) { tankShells.splice(i, 1); continue; }
      if (--s.timer <= 0) {                                 // flying time elapsed
        playBuf(assets.explosionBuf);                       // SFX 0x1A
        // The actor TRANSFORMS into ID_BIG_EXPLOSION (Timer 0x12, Moving 0) rather than being
        // removed — a lingering hitbox at the landing point.
        s.explode = 0x12; s.timer = null;
      }
      continue;
    }
    // The tank's cannon shell (ID_TANK_SHELL_BOSS 17h) runs DummyLogic2 (Banks0123.asm logic table,
    // "Tank shell"): it just falls at SpeedY 6 — no burst at Snake's row, no explosion. Contact is
    // the generic ChkTouchEnemy: ActorsShapeTouch 0Fh = (14h,10h,0,10h), ActorTouchDamage 20h, and
    // the shell keeps falling through Snake until it leaves the playfield.
    s.y += 6;                                               // InitTankShellBoss: SpeedY 6
    if (leftRoom(s)) tankShells.splice(i, 1);
  }
  for (let i = midBosses.length - 1; i >= 0; i--) {
    const b = midBosses[i];
    if (!here(b)) continue;
    if (b.life <= 0) { midBossKill(b, i); continue; }
    b.anim = (b.anim + 1) & 0xff;
    if (b.kind === 'tank') {
      b.drawnY = Math.floor(b.y);                            // his sprites follow an iteration later
      if (Math.abs(snake.x - b.x) < 5 && b.cannon === 1) {     // cannon column: PlayerX-X+4 < 9 unsigned = ±4 (#102)
        const s = { x: b.x, y: b.y + 4 };
        if (takeSlot(s, ID_TANK_SHELL_BOSS)) { tankShells.push(s); playBuf(assets.rocketBuf); }                          // shell shot
        b.cannon = 0x1E;
      } else if (b.cannon > 1) b.cannon--;
      if (!b.mgOn && --b.mgTimer <= 0) { b.mgOn = true; b.mgTimer = 0x2D; }   // falls through: the burst starts at once
      if (!b.mgOn) { /* AnimateTank */ }
      else if (--b.mgTimer <= 0) { b.mgOn = false; b.mgTimer = 0x1E; b.mgSide = -b.mgSide; }
      else if ((b.anim & 7) === 0) {                        // the machine-gun fan
        b.mgShot = (b.mgShot + 1) & 7;
        const sp = b.mgShot < 5 ? b.mgShot : 8 - b.mgShot;   // SpeedXUnsigned: 0,1,2,3,4,3,2,1
        // TankShotLogic (tankshot.asm:48-50): SpeedX = SpeedXUnsigned − 2 → a SYMMETRIC −2..+2 fan,
        // IDENTICAL for both guns (the firing side only shifts the spawn X by ±16, NOT the spread).
        // SpeedY 6/iteration (3/tick); the fast fall keeps the cone narrow (the classic safe spots). (#31)
        if (addBullet({ x: b.x + 16 * b.mgSide, y: b.y - 0x0E,
                           vx: (sp - 2) / 2, vy: 3, dmg: 8, srcId: ID_TANK_BULLET })) playShot();
      }
      // AnimateTank (tank.asm:137-165) + TankStatusLogic's 3 states. Every 128 iterations
      // (ANIM_CNT & 7Fh == 0) the tank STOPS: Status = 2 (idle) for StopTime 0x28, then restores
      // the previous status. Status 0 TankMove flips direction every 0x32 iterations between
      // +0.5 (down) and -0.5 (up); on a down->up flip GetRandom3 (`ld a,r / xor ANIM_CNT / and 3`)
      // has a 1-in-4 chance of entering Status 1 TankMoveLong instead — hold up for 0x9A, then
      // resume down. There is NO position clamp in the ROM; the timers alone bound the drift.
      // (The port oscillated continuously with a hard Y clamp and no idle beats — #71.)
      if ((b.anim & 0x7F) === 0 && b.tankStatus !== 2) {      // AnimateTank: the periodic standstill
        b.tankStatusCopy = b.tankStatus;
        b.tankStatus = 2; b.stopTime = 0x28;
      }
      b.stood = b.tankStatus === 2;                          // TankIdle leaves the sprite alone, also as it ends
      if (b.tankStatus === 2) {                              // TankIdle: frozen
        if (--b.stopTime <= 0) { b.tankStatus = b.tankStatusCopy; b.y += b.vy; }   // Moving = 1, then MoveActor
      } else if (b.tankStatus === 1) {                       // TankMoveLong: hold, then go down
        if (--b.moveTime <= 0) { b.moveTime = 0x9A; b.tankStatus = 0; b.vy = 0.5; }
        b.y += b.vy;
      } else {                                               // TankMove
        if (--b.moveTime <= 0) {
          b.moveTime = 0x32;
          if (b.vy < 0) b.vy = 0.5;                          // was moving up -> go down
          else {                                             // was moving down -> up, maybe long
            b.vy = -0.5;
            if (((rndByte() ^ b.anim) & 3) === 0) { b.tankStatus = 1; b.moveTime = 0x9A; }
          }
        }
        b.y += b.vy;
      }
    } else if (b.kind === 'dozer') {
      // BulldozerLogic (bulldozer.asm:8-22): a 7-entry status table — Moving, Stop1, Moving,
      // Stop2, Moving, Stop3, then status 6 = BulldozerDummy, which does NOTHING. So after the
      // third stop sets SpeedY 0xE0 the dozer plows straight down until Y >= 160, with no further
      // pause. (The port kept alternating stop/move beats, adding one extra stutter near the
      // bottom — #72.) Y >= 160 -> StopBulldozer, checked before the dispatch.
      // EnemiesLogic runs MoveActor AFTER the logic: the first run is 47 steps, the later ones 48.
      if (b.y >= 160) b.vy = 0;                             // StopBulldozer at the bottom
      else if (b.phase >= 6) { /* BulldozerDummy: straight down at 0xE0 */ }
      else if (b.phase & 1) {                               // a stop beat (Stop1/2/3)
        if (--b.timer <= 0) {
          b.phase++;
          b.timer = 0x30;
          b.vy = [0x60, 0x80, 0xC0, 0xE0][Math.min(3, b.phase >> 1)] / 256;
        }
      } else if (--b.timer <= 0) { b.phase++; b.timer = 0x10; b.vy = 0; }   // BuldozerMoving
      b.y += b.vy;                                          // MoveActor
    } else if (b.kind === 'arnold') {
      arnoldLogic(b);
      b.x += b.vx;                                          // MoveActor
    } else if (b.kind === 'ft') {
      fireTrooperLogic(b);
      b.x += b.vx;                                          // MoveActor
      for (const f of ftFlames) f.anim = (f.anim + 1) & 0xff;
    }
  }
}
// ArnoldLogic (arnold.asm): watch -> chase (3px, re-aiming each random wait and at every wall) -> when Snake leaves
// the row, WALK BACK to x 80h (1px) and REST. ANY weapon hit (even 0 damage — TOUCH_INFO is set before the damage
// lookup) pushes him 2px per iteration AWAY from the player, shots disabled. MoveActor runs after this.
function arnoldWalkSpr(b, mask) { b.face = b.dir; b.step = (b.anim & mask) ? 1 : 0; }   // SetArnoldWalkSpr
function arnoldSeePlayer(b) {                               // ArnoldSeePlayer
  b.status = 1; b.wait = arnoldRndWait(b);
  b.dir = snake.x < b.x ? 'left' : 'right';
  arnoldWalkSpr(b, 4);
  b.vx = b.dir === 'left' ? -3 : 3;                         // SetChaseSpeed (DogSpeeds)
}
function arnoldRest(b) {                                    // ArnoldReturn2
  b.face = b.dir; b.step = 0; b.status = 0; b.vx = 0; b.wait = arnoldRndWait(b);
}
function arnoldLogic(b) {
  // PlayerY - Y + 10h < 21h, UNSIGNED: Snake within 16px above or below.
  const inRow = ((Math.floor(snake.y) - b.y + 0x10) & 0xff) < 0x21;
  if (b.hitBy && b.status !== 3) {                          // ArnoldBounceBack
    b.pushCnt = b.hitBy + 3;
    b.oldStatus = b.status; b.oldVx = b.vx;
    b.vx = snake.x < b.x ? 2 : -2;                          // away from the player
    b.status = 3; b.shotsOff = true;                        // ...and on into ArnoldBounceBack3
  }
  b.hitBy = 0;
  switch (b.status) {
    case 0:                                                 // ArnoldWatch
      if (inRow) arnoldSeePlayer(b);
      else if (--b.wait <= 0) {                             // ArnoldTurn: a random standing pose
        b.wait = arnoldRndWait(b);
        b.face = ((rndByte() ^ b.anim) & 1) ? 'right' : 'left';   // SpriteId 82h or 84h b.step = 0;
      }
      return;
    case 1:                                                 // ArnoldTowardsPlayer
      if (!inRow) {                                         // ArnoldStopChase
        if (b.x === 0x80) { arnoldRest(b); return; }
        b.status = 2; b.dir = b.x < 0x80 ? 'right' : 'left';
        arnoldWalkSpr(b, 4);
        b.vx = b.dir === 'left' ? -1 : 1;                   // SetWalkSpeed -> DirectionSpeeds
        return;
      }
      arnoldWalkSpr(b, 4);
      if (blocked(b.x, b.y, b.dir) || --b.wait <= 0) arnoldSeePlayer(b);   // ChkTileCollision where he stands
      return;
    case 2:                                                 // ArnoldReturn
      if (inRow) { arnoldSeePlayer(b); return; }
      arnoldWalkSpr(b, 8);
      if (b.x === 0x80) arnoldRest(b);
      return;
    case 3: {                                               // ArnoldBounceBack3: the sprite is left alone
      const hit = blocked(b.x, b.y, b.vx < 0 ? 'left' : 'right');
      if (!hit && --b.pushCnt > 0) return;
      b.vx = hit ? 0 : b.oldVx;                             // wall: stop; else resume
      b.status = b.oldStatus; b.shotsOff = false;
      arnoldWalkSpr(b, 4);
    }
  }
}
// FireTrooperLoogic's 6-status machine (firetropper.asm). The flames are a RAY of 8 actors at cumulative (gapX, gapY)
// steps from the plant point, extended straight down (FT_ThrowFlames) and then swept like a pendulum (FT_MoveFlames:
// ANGLE 3Fh..18h with DELTA +-4; step = sin/16 down, +-cos/16 across, the X sign cycling with FLAME_MOV_ID), pulled in
// one per iteration, then he walks toward the player's side again, clamped to X 60h..80h. MoveActor runs after this.
function ftMoveToPlayer(b) {                                // FT_MoveToPlayer
  b.vx = snake.x < b.x ? -2 : 2;
  b.facing = b.vx < 0 ? 'left' : 'right'; b.step = 0;
}
function fireTrooperLogic(b) {
  // FT_GetFlames puts the pointers on the stack: the flame next to him is the last actor, and drawn behind the others.
  const jet = ftFlames.slice().reverse();
  switch (b.status) {
    case 0:                                                 // FireTrooperIntro: he speaks on EVERY entry (no flag)
      if (--b.wait <= 0) { b.status = 1; setText(108, 1); } // SetTextUnskip2: mode 1 (#79)
      return;
    case 1:                                                 // FT_GetFlames + FT_MoveToPlayer
      ftMoveToPlayer(b); b.status = 2;
      return;
    case 2: {                                               // FT_Walk: clamp to 60h..80h
      if ((b.anim & 3) === 0) b.step ^= 1;                  // Anim2FramesActor
      const plant = b.x >= 0x80 ? 0x80 : (b.x < 0x60 ? 0x60 : null);
      if (plant == null) return;
      b.x = plant; b.startX = plant; b.startY = b.y; b.vx = 0;
      b.facing = 'down'; b.jet = 0x10; b.status = 3;
      b.angle = 0x3F; b.delta = 4; b.movId = 2;
      for (const f of ftFlames) { f.x = plant; f.y = b.y + 0x0B; f.hidden = false; }
      return;
    }
    case 3: {                                               // FT_ThrowFlames: extend down
      if (--b.jet <= 0) { b.jet = 0x50; b.status = 4; return; }
      const gap = 0x10 - b.jet;
      jet.forEach((f, k) => { f.y = b.startY + (k + 1) * gap; f.x = b.startX; });
      return;
    }
    case 4: {                                               // FT_MoveFlames: the pendulum
      if (--b.jet <= 0) { b.jet = ftFlames.length + 1; b.status = 5; return; }
      b.angle += b.delta;
      if (b.angle < 0x18) { b.angle = 0x18; b.delta = -b.delta; b.movId = (b.movId + 1) & 3; }
      else if (b.angle >= 0x3F) { b.angle = 0x3F; b.delta = -b.delta; b.movId = (b.movId + 1) & 3; }
      const sin = SIN_TABLE[b.angle], cos = SIN_TABLE[0x3F - b.angle];
      const sx = (b.movId === 1 || b.movId === 2) ? -1 : 1;
      const stepY = sin >> 4, stepX = sx * (cos >> 4);
      b.facing = b.angle >= 0x2C ? 'down' : (sx < 0 ? 'left' : 'right');
      jet.forEach((f, k) => { f.y = b.startY + (k + 1) * stepY; f.x = b.startX + (k + 1) * stepX; });
      return;
    }
    case 5:                                                 // FT_BringInFlames: the far end first, then RestartFireTropper
      if (--b.jet <= 0) { b.status = 1; ftMoveToPlayer(b); return; }
      jet[b.jet - 1].hidden = true;
  }
}
function midBossKill(b, i) {
  // IdsKillLogic (Banks0123.asm): the tank and the bulldozer die through BossDefeatedLogic's 0x10-iteration
  // 3-phase explosion; the Arnolds and the Fire Trooper are KillEnemy: gone in the same iteration, no explosion.
  if (b.dying == null) {
    b.dying = b.kind === 'tank' || b.kind === 'dozer' ? 0 : 0x10;
    playBuf(assets.guardDeadBuf);                           // KillActor: SFX 0x16 for every actor
    // BossDefeatedLogic, first iteration: set the flag behind KO_POINTER and restore the area music.
    // InitBulldozer stores BossTank_KO there (bulldozer.asm:99, "(!?)"), so it marks the tank as dead.
    if ((b.kind === 'tank' || b.kind === 'dozer') && !tankKO) { tankKO = true; stopBossMusic(); areaAlarmReset(); }
    if (b.dying === 0) return;
  } else if (++b.dying < 0x10) return;
  midBosses.splice(i, 1);
  if (b.kind === 'dozer') dozerKO = true;                   // SetBulldozerKO (DismissActor9)
  if (b.kind === 'ft') { ftKO = true; ftFlames = []; }      // FireTrooper_KO (the flames die too)
  if (b.kind === 'arnold' && !midBosses.some((x) => x.kind === 'arnold')) {
    roomItems[0] = { id: 0x1C, x: 0x30, y: 0x30 };          // CARD7 (DismissActor3)
    playBuf(assets.spawnBuf);
  }
  if (!midBosses.length) { stopBossMusic(); areaAlarmReset(); }   // the area music returns
}

// ---- Desert tank-shell barrage (shellspawner.asm; rooms 65/66) -----------------------------
// While the desert tank (room 67) lives, shells rain from the sky (InitSpawnTankShell dismisses
// once BossTank_KO). SpawnTankShell cycles: SFX 0x0B, then drops an ID_TANK_SHELL_AIR at a
// (every-4th aimed at Snake, else random) X — falling SpeedY 6 with an X drift, exploding after a
// 0x0A-0x19 flying timer for 0x20 contact damage. Reuses the tankShells pool (timer/vx = air shell).
let shellSpawner = null;
function buildShellSpawner(n) {
  shellSpawner = (n === 65 || n === 66) && !tankKO ? { status: 0, wait: 0x14, anim: 0 } : null;
}
function shellSpawnerTick() {
  if (!shellSpawner || !extraHere(0x27) || (tickCounter & 1) !== 0) return;     // ROM iteration boundary
  const s = shellSpawner;
  s.anim = (s.anim + 1) & 0xff;
  if (--s.wait > 0) return;
  if ((s.status & 1) === 0) {                                // status 0: the shot SFX, then arm
    s.status = 1; s.wait = 0x14;
    playBuf(assets.shellWhistleBuf);                         // SFX 0x0B: the whistle of the shell
    return;
  }
  s.status = 0; s.wait = 0x32;                               // status 1: drop a shell (SpawnTankShell2)
  const b = (rndByte() ^ s.anim) >> 1, x = (s.anim & 3) === 0 ? snake.x : (b + (b >> 1) + 0x20) & 0xff;   // every 4th aimed
  // InitTankShell (tankshell.asm:8-24): Timer = ((r ^ TickCounter) & 0x0F) + 0x0A, and the
  // left/right choice is that same value's bit 0. ResetActorSpeed zeroes the X speed — the drift
  // ACCELERATES from nothing (see ThankShellLogic), it does not start at +-0.5. (#73)
  const t = 0x0A + ((rndByte() ^ romTicks()) & 0x0F), shell = { x, y: 0, vx: 0, left: (t & 1) !== 0, timer: t };
  if (takeSlot(shell, ID_TANK_SHELL_AIR)) tankShells.push(shell);
}

function drawMidBosses() {
  for (const s of tankShells) if (turn(s)) {       // TankShell (attr :457): the SprCannonShell pair
    if (s.explode != null && s.explode < 0x12 && shotsMeta && shotsSheet && explosionBSheet) {      // BigExplosionLogic: Wait from 0Dh, from 8, and the big white one
      const f = shotsMeta.frames['mexp-3'];
      if (s.explode >= 8) ctx.drawImage(shellBurst(), s.explode >= 0x0D ? 0 : 16, 0, 16, 16, Math.floor(s.x) - 8, Math.floor(s.y) - 8, 16, 16);
      else if (f) ctx.drawImage(flash15(shotsSheet), f.x, f.y, f.w, f.h, Math.floor(s.x) - (f.w >> 1), Math.floor(s.y) - (f.h >> 1), f.w, f.h);
      continue;
    }
    if (tankShellSheet)
      ctx.drawImage(tankShellSheet, 0, 0, 16, 16, Math.floor(s.x - 8), Math.floor(s.y - 8), 16, 16);
  }
  for (const b of midBosses) {
    if (!turn(b)) continue;
    if (b.dying != null) {       // BossDefeatedLogic replaces the sprites (tank, bulldozer)
      drawBossExplosion(b.x, b.y, b.dying);
      continue;
    }
    let blink = (b.anim & 4) ? 1 : 0;
    // AnimateTank jumps to TankIdle before it sets the sprite, and stops on ANIM_CNT & 7Fh = 0: tracks at frame 1.
    if (b.kind === 'tank' && (b.tankStatus === 2 || b.stood)) blink = 0;
    if (b.kind === 'tank' && tankSheet) {
      // Tank1/Tank2 (actorspriteattr.asm:325-328) on SprOffsets6: a 3x3 pair block at
      // offY -48/-32/-16, offX -24/-8/+8; the bottom (tread) row animates 6,7,8 <-> 9,7,10.
      const row2 = blink ? [9, 7, 10] : [6, 7, 8];
      const frames = [0, 1, 2, 3, 4, 5, ...row2];
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
        ctx.drawImage(tankSheet, frames[r * 3 + c] * 16, 0, 16, 16,
                      Math.floor(b.x - 24 + c * 16), Math.floor(b.y - 48 + r * 16), 16, 16);
    } else if (b.kind === 'dozer' && dozerSheet) {
      // Bulldozer (attr raw rows): a 3x3 pair block CENTERED on the actor (+-24).
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
        ctx.drawImage(dozerSheet, (r * 3 + c) * 16, 0, 16, 16,
                      Math.floor(b.x - 24 + c * 16), Math.floor(b.y - 24 + r * 16), 16, 16);
    } else if (b.kind === 'arnold' && arnoldSheet) {
      // ArnoldLeft/Right 1/2 on SprOffsets9: a 2x2 pair block spanning y-32..0, x-16..16;
      // the torso pairs use the blue colors, the leg pairs the olive ones (ActorSprColors10
      // splits the rows — hence the two sheets). Frame map per facing/step (base 0x38).
      const step = b.step;                 // set by arnoldLogic: SetArnoldWalkSpr / SetArnoldSprStill
      const A = b.face === 'left'
        ? (step ? { tl: 14, tr: 15, bl: 12, br: 13 } : { tl: 8, tr: 9, bl: 10, br: 11 })
        : (step ? { tl: 6, tr: 7, bl: 4, br: 5 } : { tl: 0, tr: 1, bl: 2, br: 3 });
      ctx.drawImage(arnoldSheet, A.tl * 16, 0, 16, 16, Math.floor(b.x - 16), Math.floor(b.y - 32), 16, 16);
      ctx.drawImage(arnoldSheet, A.tr * 16, 0, 16, 16, Math.floor(b.x), Math.floor(b.y - 32), 16, 16);
      const legs = arnoldLegsSheet || arnoldSheet;
      ctx.drawImage(legs, A.bl * 16, 0, 16, 16, Math.floor(b.x - 16), Math.floor(b.y - 16), 16, 16);
      ctx.drawImage(legs, A.br * 16, 0, 16, 16, Math.floor(b.x), Math.floor(b.y - 16), 16, 16);
    } else if (b.kind === 'ft' && ftSheet) {
      // FireTrooperL/D/R (SprOffsets3/4): the head pair at y-11 (FireTrooperL2 alone is 94h: -10) and
      // the legs at y+4. Heads: L=0, D=1, R=2; legs: walk 3<->5, firing 4 (kept while the flames come in).
      const head = b.facing === 'down' ? 1 : (b.facing === 'left' ? 0 : 2);
      const firing = b.status >= 3;
      const legsF = firing ? 4 : (b.step ? 5 : 3);
      const bob = !firing && b.step && b.facing === 'left' ? -10 : -11;
      ctx.drawImage(ftSheet, legsF * 16, 0, 16, 16, Math.floor(b.x - 8), Math.floor(b.y + 4), 16, 16);
      ctx.drawImage(ftSheet, head * 16, 0, 16, 16, Math.floor(b.x - 8), Math.floor(b.y + bob), 16, 16);      // the lower sprite numbers
    }
  }
  for (const f of ftFlames) if (turn(f)) {       // Fire1/Fire2: red + CC yellow pairs, white core
    if (flameSheet && !f.hidden && f.x >= 7 && f.x < 255)   // FlameOutScreen; Anim2FramesActor, mask 7, from sprite 10h at ANIM_CNT a0
      ctx.drawImage(flameSheet, (((f.anim >> 3) - (f.a0 >> 3)) & 1) * 16, 0, 16, 16,
                    Math.floor(f.x - 8), Math.floor(f.y - 8), 16, 16);
  }
}

// ---- Hind D (HindDLogic, logic/actors/hindd.asm; room 50) ---------------------------------
// The roof gunship: a STATIONARY body (the HindDTileMap tile block at (0x40,0), exported
// as hindd.png; the wreck HindDTileMap2 replaces it on death) with the 3-frame rotor
// sprites (SprAirScrew, HindDProp1-3; its SFX every 4 iterations). It fires 5-bullet
// AIMED bursts — a bullet every 5 iterations, spawned AT the actor position (128,0x58)
// — pausing 0x11 between bursts. Life 0x64; permanent BossHindD_KO latch. The actor has
// NO touch shape (ActorsShapeTouch[0x25] = 0xFF) — walking through it is original.
let hindD = null;
// The big machines are tiles, so the goggles turn them grey with the room (ChkGogglesPal, RoomPalette10).
const infraredImgs = {};
const infrared = (key, img) => (selectedItem === SELECTED_GOGGLES && infraredImgs[key]) || img;
let hindDImg = null, hindDWreckImg = null, airscrewSheet = null;
let hindDKO = false;
// HindDTileMap (16 x 11 tiles, drawn at 4000h = tile (8,0)) through the room's CollisionTiles. HindDTileMap2, drawn when he
// is beaten, holds the tiles of the empty room again.
const HIND_SOLID = [
  '0111111111011110', '0010111111110100', '0000111111110000', '0000011111100000', '1111011111101111', '1111011111101111',
  '1111011111101111', '1111001101001111', '0000001111101111', '0000001111001111', '0000000110001111',
];
function buildHindD(n) {
  invalidateCollision();
  hindD = (n === 50 && !hindDKO)
    ? { x: 0x80, y: 0x58, life: 0x64, anim: 0, prop: 0, shootDelay: 5, shots: 5, bursting: true,
        // bullets: ActorShapeProject 4 (ImpactAreasInfo row 4: -0x20,0x20,0,0x10);
        // explosives: ActorShapeExpl 5 (row 5: -0x20,0x10,0,0x10) — the grenade must
        // burst right under the cockpit block.
        ...shotBoxes(ID_HIND_D),
        // weapondamage.asm, the ID 0x26 column: ONLY the grenade launcher hurts it
        // (5 per hit -> 20 grenades for the 0x64 life); everything else is 0.
        dmgTable: { 1: 0, 2: 0, 3: 5, 4: 0, 5: 0, 6: 0, 7: 0 } }
    : null;
  if (hindD) startBossMusic();
}
function hindDTick() {
  if ((tickCounter & 1) !== 0 || !hindD || !here(hindD)) return;
  const h = hindD;
  if (h.life <= 0) {                               // BossDefeatedLogic -> RemoveHindD
    // The big-boss death (BossDefeatedLogic, Banks0123.asm:13375): 0x10 iterations of
    // the 3-phase explosion (sprites 0x7F/0x80/0x81) before the wreck replaces it.
    // KillActor plays SFX 0x16, and the KO flag and the area music are set on the FIRST iteration:
    // leaving the room during the explosion does not bring him back.
    if (h.dying == null) { h.dying = 0; hindDKO = true; playBuf(assets.guardDeadBuf); stopBossMusic(); areaAlarmReset(); }
    else if (++h.dying >= 0x10) { hindD = null; invalidateCollision(); }               // RemoveHindD
    return;
  }
  h.anim = (h.anim + 1) & 0xff;                             // ANIM_CNT
  h.prop = (h.prop + 1) % 3;                                // AnimationCnt: its own 0-1-2 counter
  if ((h.anim & 3) === 0) playBuf(assets.propellerBuf);     // SFX 2 every 4 iterations
  if (h.bursting) {
    if (--h.shootDelay <= 0) {
      h.shootDelay = 5;
      if (--h.shots <= 0) { h.bursting = false; h.shootDelay = 0x11; return; }
      // HindDLogic spawns ID_BULLET at the ACTOR's own XY (hindd.asm:72-75);
      // fireGuardBullet aims from (x, y-16), so compensate to originate at (h.x, h.y).
      fireGuardBullet({ x: h.x, y: h.y + 16 }, false);   // 0x3D: through walls
    }
  } else if (--h.shootDelay <= 0) {
    h.bursting = true; h.shootDelay = 5; h.shots = 5;
  }
}
// HindDProp1/2/3 (actorspriteattr.asm:470-495): per frame, (offY, offX, sprite-index)
// rows relative to the actor at (0x80, 0x58). Frame 0 = both outer rotors (2x2 each);
// frames 1/2 = the single centered blur sweeping left then right. SprAirScrew singles,
// color 0x0E white (ActorSprColors12).
const HINDD_PROPS = [
  [[-80, -64, 0], [-80, -48, 1], [-64, -64, 2], [-64, -48, 3],
   [-80, 32, 12], [-80, 48, 13], [-64, 32, 14], [-64, 48, 15]],
  [[-48, -48, 4], [-48, -32, 5], [-32, -48, 6], [-32, -32, 7]],
  [[-48, 16, 8], [-48, 32, 9], [-32, 16, 10], [-32, 32, 11]],
];
function drawHindDBody() {                         // ChkDrawHindD: background tiles
  if (currentRoom !== 50) return;
  const img = hindDKO && !hindD ? infrared('wreck', hindDWreckImg) : infrared('hindd', hindDImg);
  if (img) ctx.drawImage(img, 0x40, 0);
}
function drawHindD() {
  if (currentRoom !== 50 || !hindD || !turn(hindD)) return;
  if (hindD.dying != null) { drawBossExplosion(hindD.x, hindD.y, hindD.dying); return; }
  if (airscrewSheet)
    for (const [dy, dx, s] of HINDD_PROPS[hindD.prop])
      ctx.drawImage(airscrewSheet, s * 16, 0, 16, 16,
                    Math.floor(hindD.x + dx), Math.floor(hindD.y + dy), 16, 16);
}

// The shared big-boss death blast (BossExplosion1/2/3, actorspriteattr.asm:458-464):
// phases <5 / <10 show the SprExplosionB fireball pair at (-32,-16) with SprExplosionS
// puffs at (-48,-8) and (-16,0) (frames 0 then 1, yellow/red, white core); the final
// phase is BossExplosion3's WHITE 2x2 flash block (ExpSprColWhtRed) + the frame-2 puffs.
let explosionBSheet = null, explosionBWSheet = null, explosionSSheet = null;
function drawBossExplosion(x, y, cnt) {
  if (!explosionBSheet || !explosionSSheet) return;
  const pair = (sheet, f, px, py) =>
    ctx.drawImage(sheet, f * 16, 0, 16, 16, Math.floor(px), Math.floor(py), 16, 16);
  if (cnt < 10) {
    const f = cnt < 5 ? 0 : 1;
    pair(explosionBSheet, f, x - 16, y - 32);
    pair(explosionSSheet, f, x - 8, y - 48);
    pair(explosionSSheet, f, x, y - 16);
  } else {
    if (explosionBWSheet) {                          // BossExplosion3's white core
      pair(explosionBWSheet, 4, x - 24, y - 40); pair(explosionBWSheet, 5, x - 8, y - 40);
      pair(explosionBWSheet, 6, x - 24, y - 24); pair(explosionBWSheet, 7, x - 8, y - 24);
    }
    pair(explosionSSheet, 2, x - 8, y - 48);
    pair(explosionSSheet, 2, x, y - 16);
  }
}

// ---- METAL GEAR (room 118) + BIG BOSS (room 119) ------------------------------------------
// Metal Gear: the towering body (MetalGearTileMap, 64x96, drawn at (0x60,0x08); the bare
// background block replaces it when destroyed) flanked by two laser cameras. It is immune
// to everything except the famous SIXTEEN-BOMB LEG ORDER (damagetoenemy.asm:166-213): an
// EXPLODING plastic bomb near the legs pushes Left(1)/Right(2) — by bomb X vs the centre
// 0x80 — into a 16-deep shift buffer (newest first); when the buffer matches
// PlasticBombOrder (stored last..first), both cameras die and Metal Gear is destroyed —
// setting OpenBigBossDoor (the lock-14 door to Big Boss). Wrong bombs do NOTHING; the
// buffer keeps shifting, so the sequence can always be restarted.
// The PLAY order (the asm comment): R,R,L,R,L,L,R,L,L,R,R,L,R,L,R,R.
// PlasticBombOrder bytes verbatim (damagetoenemy.asm:238-253), newest-first.
const MG_BOMB_ORDER = [2, 2, 1, 2, 1, 2, 2, 1, 1, 2, 1, 1, 2, 1, 2, 2];  // stored last..first
let mgAlive = false, mgDestroyed = false, mgBombBuffer = [];
let mgImg = null, mgBgImg = null, mgFlashImg = null;
let mgBlast = null;                               // null, or ANIM_CNT of the dying Metal Gear (DestroyMetalG)
// Weapons do nothing to these two (ID_METAL_GEAR and ID_ROLLING_BARREL, weapondamage.asm), but shots stop at them.
const NO_WEAPON_DMG = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
const ID_METAL_GEAR = 0x11, ID_ROLLING_BARREL = 0x0F;
const metalGear = { x: 0x80, y: 0x80, life: 2, dmgTable: NO_WEAPON_DMG, ...shotBoxes(ID_METAL_GEAR) };   // ActorsRoom118
let bigBoss = null, bigBossDead = false, bigBossSpeechDone = false;
function buildMetalGear(n) {
  mgAlive = n === 118 && !mgDestroyed;
  mgBlast = null;
  mgBombBuffer = [];
  applyMetalGearTiles();      // the body's tiles carry its collision (DrawTileBlkTimp)
}
// Called from explodeShot for plastic bombs in room 118.
function chkMetalGearBomb(b) {
  if (!mgAlive || currentRoom !== 118) return;
  if (!shotTargetsAll(b, true).includes(metalGear)) return;   // ActorShapeExpl row 0Bh: x 80h ± 20h, y 70h ± 10h
  mgBombBuffer.unshift(b.x <= 0x80 ? 1 : 2);       // Left=1 / Right=2, newest first
  mgBombBuffer = mgBombBuffer.slice(0, 16);
  if (mgBombBuffer.length === 16 && mgBombBuffer.every((v, i) => v === MG_BOMB_ORDER[i]))
    destroyMetalGear(false);
}
// Metal Gear's destruction (BossDefeatedLogic, Banks0123.asm:13388-13401): kill the laser cameras,
// swap to the wreck tiles, ARM THE SELF-DESTRUCT (DestructionTimerOn + the 0x3000 countdown + SFX
// 0x53), and OPEN door 99 (118<->119: DoorOpenArray+62h=0 — open from now on, no push). `silent`
// skips the unskippable EMERGENCY text 150 — used by the ?mgko dev shortcut. OpenBigBossDoor is kept
// as the ChkBigBossDoor fallback.
// It takes 36 iterations (mgBlastTick), in which Snake cannot move (PlayModeLogic skips PlayerControlLogic).
function destroyMetalGear(silent) {
  if (silent) { cameras = []; for (mgBlast = -1; mgBlast != null;) mgBlastTick(true); return; }
  mgAlive = false; mgBlast = -1;                 // KillActor sets ANIM_CNT to 0 in the next iteration and runs DestroyMetalG at once
  for (const c of cameras) c.life = 0;           // both laser cameras explode along with it
  playBuf(assets.guardDeadBuf);                  // KillActor: SFX 0x16
}
function mgBlastTick(silent) {
  if (mgBlast == null || !extraHere(0x11) || (!silent && (tickCounter & 1) !== 0)) return;
  switch (++mgBlast) {
    case 0:                                      // BossDefeatedLogic, first iteration
      mgAlive = false;
      destructionOn = true;
      destructTimer = 3000;                      // 0x3000 BCD = 3000 decimal units
      forceOpenDoor(99);
      stopAreaMusic(); startAreaMusic();         // SetAreaMusic6: Beyond Big Boss everywhere now
      if (!silent) playBuf(assets.metalGearDeadBuf);   // SFX 0x53
      break;
    case 0x21: mgDestroyed = true; applyMetalGearTiles(); break;   // ClearMetalGear: the wreck's tiles
    case 0x22: openBigBossDoor = true; break;
    case 0x23:
      mgBlast = null;
      if (!silent) setText(150, 2);              // ShowEmergencyText: "EMERGENCY!! ...ESCAPE QUICKLY!!"
  }
}
// DestroyMetalG sets palette entry 15 to white (ANIM_CNT bit 1 clear) or black, its normal colour. That entry is in the
// room, Snake, the shots and the HUD icons. Colours 0 and 15 are both black, so the room needs the exported mask; in
// the sheets colour 0 is transparent, so there every black pixel is colour 15.
const mgWhite = () => mgBlast != null && mgBlast >= 0 && (mgBlast & 2) === 0;
const whiteSheets = new Map();
// RoomPalette11, a dark room without the flashlight: colour 12, the grey of Snake's boots and of the icons, is black too.
const GREY12 = [109, 109, 109];
const darkSheets = new Map();
function darkSheet(img) {
  if (!DARK_ROOMS.has(currentRoom) || selectedItem === SELECTED_FLASHLIGHT || !img || !img.width) return img;
  let cv = darkSheets.get(img);
  if (!cv) { const q = pixelsOf(img); recolourPixels(q.data.data, GREY12, [0, 0, 0]); q.c.putImageData(q.data, 0, 0); darkSheets.set(img, cv = q.cv); }
  return cv;
}
function flash15(img) {
  img = darkSheet(img);
  if (!mgWhite() || !img || !img.width) return img;
  let cv = whiteSheets.get(img);
  if (!cv) {
    const q = pixelsOf(img);
    recolourPixels(q.data.data, [0, 0, 0], [255, 255, 255]); q.c.putImageData(q.data, 0, 0);
    whiteSheets.set(img, cv = q.cv);
  }
  return cv;
}
// ExplosionMG..ExplosionMG6 (data/actorspriteattr.asm:491-540): [sheet, frame, dx, dy] per 16x16 pair, relative to the
// actor at (80h,80h). s = SprExplosionS (38h-4Ch), b = SprExplosionB (60h-6Ch), w = its white core (70h-7Ch).
const MG_EXPLOSION = [
  { until: 0x05, parts: [['s', 0, -8, -48], ['s', 0, 0, -16]] },
  { until: 0x0A, parts: [['s', 1, -8, -48], ['s', 1, 0, -16], ['s', 0, -16, -32]] },
  { until: 0x0F, parts: [['s', 2, -8, -48], ['s', 2, 0, -16], ['s', 1, -16, -32], ['b', 0, 0, -56]] },
  { until: 0x14, parts: [['s', 2, -16, -32], ['b', 1, 0, -56], ['b', 0, -8, -32]] },
  { until: 0x19, parts: [['w', 4, -8, -64], ['w', 5, 8, -64], ['w', 6, -8, -48], ['w', 7, 8, -48], ['b', 1, -8, -32]] },
  { until: 0x21, parts: [['w', 4, -16, -40], ['w', 5, 0, -40], ['w', 6, -16, -24], ['w', 7, 0, -24]] },
];
function drawMgBlast() {
  if (drawOnly && drawOnly.id !== 0x11 || mgBlast == null || mgBlast < 0) return;
  const e = MG_EXPLOSION.find((x) => mgBlast < x.until);
  if (!e) return;                                // EmptySprColx6: the sprites are gone from 21h on
  const sheets = { s: explosionSSheet, b: explosionBSheet, w: explosionBWSheet };
  for (const [k, f, dx, dy] of e.parts)
    if (sheets[k]) ctx.drawImage(sheets[k], f * 16, 0, 16, 16, metalGear.x + dx, metalGear.y + dy, 16, 16);
}
function drawMetalGear() {
  if (currentRoom !== 118) return;
  const img = mgDestroyed ? infrared('mgBg', mgBgImg) : infrared('mg', mgImg);
  if (img) ctx.drawImage(img, 0x60, 0x20);   // ChkDrawMetalGear: DE = 6020h (X, Y)
  if (mgWhite() && mgFlashImg) ctx.drawImage(mgFlashImg, mgDestroyed ? 256 : 0, 0, 256, 192, 0, 0, 256, 192);
}
// DrawTileBlkTimp writes the body INTO the room's tile map, so its collision IS the
// tiles': these masks are CollTilesMetalGear applied to MetalGearTileMap/TileMap2 —
// the body blocks movement (with the leg-side gaps), the destroyed background keeps
// only the back-wall rows. Applied over tile rect (12,4)..(19,15).
const MG_SOLID = [
  '11111111', '11111111', '11111111', '11111111', '11111110', '00111111',
  '01111111', '11111111', '11111111', '01111100', '01111100', '01111110',
];
const MG_SOLID_BG = [
  '11111111', '11111111', '11111111', '11111111', '00000000', '00000000',
  '00000000', '00000000', '00000000', '00000000', '00000000', '00000000',
];
function applyMetalGearTiles() {
  const c = assets.collision;
  if (!c || currentRoom !== 118) return;
  const mask = mgDestroyed ? MG_SOLID_BG : MG_SOLID;
  for (let r = 0; r < 12; r++)
    for (let col = 0; col < 8; col++)
      c.solid[(4 + r) * c.width + 12 + col] = mask[r][col] === '1' ? 1 : 0;
  invalidateCollision();        // the map in use was built before him: he blocked nothing until the first door opened
}

// ---- The destruction countdown (DecNukeTimer / DrawDestrucTimer) --------------------------
// Metal Gear's death arms the base's self-destruct: a 0x3000 countdown that ticks in
// EVERY mode (even the elevators), drawn as red digits in the CALL-sign slot. Reaching
// zero kills Snake with the base. Cigarettes used during the countdown add 2000 units
// (and are consumed); the escape ladders during the countdown are the true ending.
let destructionOn = false, destructTimer = 0;
let destructShown = null;                         // DrawCallTimer comes before DecNukeTimer: the count of the iteration before
function destructTick() {
  if (!destructionOn || (tickCounter & 1) !== 0) return;
  if (--destructTimer <= 0) {
    destructionOn = false;
    snake.invulnTimer = 0;
    damage(0xFF);                                  // the base takes Snake with it
  }
}
// DrawDestrucTimer (logic/hud.asm:64): `ld de,70C1h` = X 112, Y 193 (D is the X here), one digit left of the CALL sign.
// The ending draws its last count through the same routine.
// The same digits as on the radio, whose palette has another red in slot 8: here it is 70h, 0.
let redDigitsImg = null;
// BigExplSprCols: a bursting shell has colours 8 and 46h where the other explosions have 6 and 48h: red and yellow change places.
let shellBurstImg = null;
function shellBurst() {
  if (shellBurstImg || !explosionBSheet.width) return shellBurstImg || explosionBSheet;
  const q = pixelsOf(explosionBSheet), d = q.data.data, red = [255, 0, 0], yellow = [255, 255, 0], tmp = [1, 2, 3];
  recolourPixels(d, red, tmp); recolourPixels(d, yellow, red); recolourPixels(d, tmp, yellow); q.c.putImageData(q.data, 0, 0);
  return shellBurstImg = q.cv;
}
function redDigits(img) {
  if (redDigitsImg || !img || !img.width) return redDigitsImg || img;
  const q = pixelsOf(img); recolourPixels(q.data.data, [255, 36, 36], [255, 0, 0]); q.c.putImageData(q.data, 0, 0);
  return redDigitsImg = q.cv;
}
function drawDestructTimer(count = destructTimer) {
  const s = String(Math.max(0, count | 0)).padStart(4, '0');   // BCD display
  const radio = freqDigitsImg; freqDigitsImg = redDigits(radio);
  for (let i = 0; i < 4; i++) drawRedDigit(+s[i], 0x70 + i * 8, 0xC1);
  freqDigitsImg = radio;
}

// Big Boss (bigboss.asm): the real 6-state corridor/crate hit-and-run in room 119. He circles a
// rectangular track — vertical corridors at X 24/200, horizontal corridors at Y 56/168 — hiding at
// the crate cover spots (X 0x30/0x70/0xB0 along the horizontal runs, Y 0x58/0x98 along the vertical
// ones), popping out to fire STRAIGHT axis bullets (ID_BULLET_HORIZ/VERT) down the corridor at
// Snake, and running away when Snake closes within 0x48. After the confession (text 147, once).
// Life 0x28 (idxActorLife); death opens the escape door + latches BigBossStat. Spawn: ActorsRoom119
// ID_BIG_BOSS dw 3038h = (X 0x30, Y 0x38).
const BB_COVER_X = [0x30, 0x70, 0xB0];     // BBChkCovered3 cover spots (horizontal corridors)
const BB_COVER_Y = [0x58, 0x98];           // BBChkCovered cover spots (vertical corridors)
const BB_SPEED = 4;                        // BigBossSetSpeed: SetWalkSpeedFast2 (±2) "Speed x2" = ±4 px per
                                           // ROM iteration (twice player speed — the fast hit-and-run). The
                                           // tick is 30Hz-gated, so this is the literal per-iteration step.
const bbHoriz = (b) => b.y === 56 || b.y === 168;          // BBChkUpDownCorridors: in a horizontal corridor
const bbCovered = (b) => bbHoriz(b) ? BB_COVER_X.includes(b.x) : BB_COVER_Y.includes(b.y);
// Byte arithmetic: a Snake at the far side of the room (more than 183 pixels away) wraps round and counts as near.
const bbWithin = (d, r) => ((d + r) & 0xff) <= 2 * r;
const bbNear = (b) => bbWithin(snake.x - b.x, 0x48) && bbWithin(snake.y - b.y, 0x48);      // BBChkPlayerNear
const bbCanShoot = (b) => bbWithin(bbHoriz(b) ? snake.x - b.x : snake.y - b.y, 0x30);      // BBChkShoot
const bbOpposite = (d) => ({ left: 'right', right: 'left', up: 'down', down: 'up' })[d];   // GetOppositeDir
const bbRandWait = (b) => 1 + ((rndByte() ^ b.anim) & 0x1F);   // SetRandomWait1_20 (1..32)
function bbAim(b) {                          // BBSetDirToPlayer: move ALONG the corridor toward Snake
  if (bbHoriz(b)) b.dir = snake.x < b.x ? 'left' : 'right';
  else b.dir = snake.y < b.y ? 'up' : 'down';
}
// BigBossSetSpr/2: SpriteId = direction*2 + 0x3F, +1 when ANIM_CNT bit 1 is clear. The sprite only changes
// when this runs, so he stands still while he waits.
function bbSetSpr(b, dir = b.dir) { b.sprite = dir + ((b.anim & 2) ? '-walk1' : '-walk2'); }
// BBAimToPlayer (bigboss.asm): only the SPRITE faces across the room (by bit 7 of his position). .Direction
// keeps the way he stepped out, which BB_Shoot reverses to bring him back to the same crate.
function bbFaceInward(b) {
  bbSetSpr(b, bbHoriz(b) ? ((b.y & 0x80) ? 'up' : 'down') : ((b.x & 0x80) ? 'left' : 'right'));
}
function bbCalcAway(b) {                     // BigBossCalcAway: run the opposite way down the corridor
  if (bbHoriz(b)) b.dir = snake.x < b.x ? 'right' : 'left';
  else b.dir = snake.y < b.y ? 'down' : 'up';
}
function bbTurnCorner(b) {                   // BBChkTurnCorner: switch axis at the track corners
  if (b.dir === 'up' || b.dir === 'down') {           // moving vertically -> turn at a horizontal corridor
    if (b.y === 56 || b.y === 168) b.dir = (b.x & 0x80) ? 'left' : 'right';
  } else if (b.x === 24 || b.x === 200) {             // moving horizontally -> turn at a vertical corridor
    b.dir = (b.y & 0x80) ? 'up' : 'down';
  }
}
// InitBulletHor / InitBulletVert (logic/actors/bullethv.asm): the straight axis bullet fired by
// AddEnemyShot2 (Big Boss BB_Shoot, the suppressor guards). The speed ALONG the axis is 0x500 in
// 8.8 px TOWARD the screen centre — chosen by bit7 of the SHOOTER's position, not aimed at Snake —
// plus a small random drift on the perpendicular axis (-0x40..+0x3F in 8.8). `dir` only selects
// the axis (left/right = horizontal bullet, up/down = vertical). Sprite 0x72, SFX 5. Only the vertical one is tile-checked
// (BulletLogic); the horizontal one runs DummyLogic2 ("This bullet does not check collisions", Banks0123.asm).
// Speeds are halved vs the ROM's 8.8 px because the port steps at 60Hz, not the ROM's 30Hz.
function fireAxisBullet(a, dir) {
  const SP = (0x500 / 256) / 2;                                  // 5.0 px/iteration -> 2.5 px/frame
  const drift = ((rndByte() - 0x40) / 256) / 2;                   // -0x40..+0x3F in 8.8, /2
  let vx, vy;
  let srcId;
  if (dir === 'left' || dir === 'right') {                       // InitBulletHor: X by bit7 of X
    vx = (a.x & 0x80) ? -SP : SP; vy = drift; srcId = ID_BULLET_HORIZ;
  } else {                                                       // InitBulletVert: Y by bit7 of Y
    vy = (a.y & 0x80) ? -SP : SP; vx = drift; srcId = ID_BULLET_VERT;
  }
  if (addBullet({ x: a.x, y: a.y - 16, vx, vy, tiles: srcId === ID_BULLET_VERT, srcId })) playShot();   // 0x3A runs DummyLogic2: no tile check
}
function buildBigBoss(n) {
  bigBoss = (n === 119 && !bigBossDead)
    ? { x: 0x30, y: 0x38, life: 0x28, anim: 0, status: 0, wait: 2, moving: 0, dir: 'right', sprite: 'right-walk2' }
    : null;
  if (bigBoss) startBossMusic();
}
function bigBossTick() {
  if ((tickCounter & 1) !== 0 || !bigBoss || !here(bigBoss)) return;       // ROM iteration cadence (~30Hz)
  const b = bigBoss;
  if (b.life <= 0) {                                      // DismissActor: open the escape door + latch
    playBuf(assets.guardDeadBuf);
    bigBossDead = true; openBigBossDoor = true;
    forceOpenDoor(107);                                   // DoorOpenArray+6Ah = 0: the ladders' door
    bigBoss = null; stopBossMusic(); areaAlarmReset();
    return;
  }
  b.anim = (b.anim + 1) & 0xff;
  bigBossLogic(b);
  if (b.moving) {                                         // MoveActor runs after the logic
    if (b.dir === 'left') b.x -= BB_SPEED; else if (b.dir === 'right') b.x += BB_SPEED;
    else if (b.dir === 'up') b.y -= BB_SPEED; else b.y += BB_SPEED;
  }
}
function bigBossLogic(b) {                                // BigBossLogic (bigboss.asm)
  switch (b.status) {
    case 0:                                               // BigBossSpeech
      if (--b.wait > 0) return;
      b.status = 1; b.wait = bbRandWait(b);
      if (!bigBossSpeechDone) { bigBossSpeechDone = true; setText(147, 1); }   // mode 1 (#79)
      return;
    case 1:                                               // BigBossThink
      if (bbNear(b)) { b.status = 2; b.moving = 1; bbCalcAway(b); bbSetSpr(b); return; }   // BigBossSetRunAway
      if (bbCanShoot(b)) {
        if (--b.wait > 0) return;
        b.status = 3; b.wait = 5;                         // step out along the corridor
      } else b.status = 2;                                // BBSetMovToPlayer
      b.moving = 1; bbAim(b); bbSetSpr(b);
      return;
    case 2:                                               // BigBossRun
      bbSetSpr(b);
      bbTurnCorner(b);
      if (!bbCovered(b)) return;
      if (bbNear(b)) { bbCalcAway(b); bbSetSpr(b); return; }
      if (!bbCanShoot(b)) return;
      b.status = 1; b.moving = 0; bbFaceInward(b);
      return;
    case 3:                                               // BigBossShowUp
      bbSetSpr(b);
      if (--b.wait > 0) return;
      b.status = 4; b.moving = 0; b.wait = 5; bbFaceInward(b);
      return;
    case 4:                                               // BB_Shoot: fire across the room, step back
      if (--b.wait > 0) return;
      b.status = 5; b.moving = 1; b.dir = bbOpposite(b.dir);
      fireAxisBullet(b, bbHoriz(b) ? 'down' : 'left');    // BBChkUpDownCorridors: ID_BULLET_VERT / _HORIZ
      return;
    case 5:                                               // BigBossCover
      bbSetSpr(b);
      if (!bbCovered(b)) return;
      b.status = 1; b.moving = 0; b.wait = bbRandWait(b); bbFaceInward(b);
      return;
  }
}
let bigBossSheet = null, bigBossMeta = null;
function drawBigBoss() {
  if (!bigBoss || !turn(bigBoss)) return;
  // SprBigBoss frames (bigboss.png): 4 directions x 2 leg phases, toggled on the anim counter
  // (BigBossSetSpr: SpriteId = Direction*2 + 0x3F, +1 on ANIM_CNT bit 1).
  const key = bigBoss.sprite;
  if (bigBossSheet && bigBossMeta) {
    const m = bigBossMeta, f = m.frames[key] || m.frames[bigBoss.dir + '-walk1'];
    if (f) ctx.drawImage(roomSheet(bigBossSheet), f.x, f.y, m.frameWidth, m.frameHeight,
                         Math.floor(bigBoss.x - m.anchorX), Math.floor(bigBoss.y - m.anchorY),
                         m.frameWidth, m.frameHeight);
    return;
  }
  const a = assets.atlas;                           // fallback: the guard sheet stand-in
  if (!a || !assets.sheet) return;
  const f = a.frames[bigBoss.dir + '-walk1'] || a.frames[bigBoss.dir + '-idle'];
  if (f) ctx.drawImage(assets.sheet, f.x, f.y, a.frameWidth, a.frameHeight,
                       Math.floor(bigBoss.x - a.anchorX), Math.floor(bigBoss.y - a.anchorY),
                       a.frameWidth, a.frameHeight);
}

// ---- Fake Madnar (fakemadnar.asm; room 189) -----------------------------------------------
// Looks like the prisoner you came for — touching him springs the TRAP: text 109 ("YOU
// ARE CAUGHT IN A TRAP... I WILL GET YOU FOXHOUNDER!"), he drops through the floor, a
// PITFALL opens at (0x80,0x60) under Snake's approach, and he never appears again
// (RescuedArray latch). He does no damage and is punchable (the famous fake-check).
let fakeMadnar = null, fakeMadnarDone = false;
function buildFakeMadnar(n) {
  const a = actorsData && actorsData[n];
  fakeMadnar = (a && a.fakemadnar && !fakeMadnarDone)
    ? { x: a.fakemadnar.x, y: a.fakemadnar.y, status: 0, timer: 0x10, anim: 1,
        id: ID_FAKE_MADNAR, life: actorLife(ID_FAKE_MADNAR), stunnedCnt: 0, punchesCnt: 0, ...shotBoxes(ID_FAKE_MADNAR) }
    : null;
}
function fakeMadnarTick() {
  if ((tickCounter & 1) !== 0 || !fakeMadnar || !here(fakeMadnar)) return;
  const f = fakeMadnar;
  if (f.stunnedCnt > 0) { f.stunnedCnt--; stunnedBounce(f); return; }
  if (f.life <= 0) { fakeMadnar = null; playBuf(assets.guardDeadBuf); return; }   // KillEnemy: gone, and his trap with him
  f.anim = (f.anim + 1) & 0xff;
  if (f.punched) {                                 // ChkKillPunching in place of his logic; MoveActor goes on
    if (chkKillPunching(f)) { fakeMadnar = null; playBuf(assets.guardDeadBuf); } else if (f.status === 3) f.y += 1;
    return;
  }
  // FakeMadnadLogic's staging (fakemadnar.asm): touch -> the freed pose; the NEXT
  // iteration speaks (text 109, gameplay pauses); the pitfall is added — with its open
  // SFX — only on the iteration AFTER the text closes; then he SINKS into it
  // (SpeedY 0x100 = 1px/iteration for 0x10 iterations) and is dismissed.
  switch (f.status) {
    case 0:                                        // FakeMadnarWait
      if (f.touched) f.status = 1;                 // TOUCH_INFO bit 7, of the previous iteration
      return;
    case 1:                                        // FakeMadnarSpeak
      fakeMadnarDone = true;                       // the RescuedArray latch
      setText(109, 2);                             // the trap speech (unskippable)
      f.status = 2;
      return;
    case 2:                                        // FakeMadnarTrap (after the text)
      { const p = { x: 0x80, y: 0x60, state: 'closed', size: 0 }; if (takeSlot(p, 0x10)) pitfalls.push(p); }   // AddEnemy ID_PITFALL: closed, like
                                                   // any other: Snake has to be within 40 pixels to open it
      f.timer = 0x10; f.status = 3; f.y += 1;      // MoveActor follows in the same iteration
      return;
    case 3:                                        // FakeMadnarFall: he sinks away
      f.y += 1;
      if (--f.timer <= 0) fakeMadnar = null;
  }
}
function drawFakeMadnar() {
  const f = fakeMadnar;
  if (!f || !turn(f)) return;
  const sheet = fakeMadnarSheet || madnarSheet || prisonerSheet;      // SprMadnar; white and grey have changed places (ActorSprColors16)
  if (sheet && prisonerMeta) {
    const key = f.status === 0 ? ((f.anim & 16) ? 'idle-2' : 'idle-1') : 'rescued';
    const fr = prisonerMeta.frames[key];
    if (fr) { ctx.drawImage(sheet, fr.x, fr.y, prisonerMeta.frameWidth, prisonerMeta.frameHeight,
                            Math.floor(f.x - prisonerMeta.anchorX), Math.floor(f.y - prisonerMeta.anchorY),
                            prisonerMeta.frameWidth, prisonerMeta.frameHeight); return; }
  }
  ctx.fillStyle = '#d8c060';
  ctx.fillRect(Math.floor(f.x - 6), Math.floor(f.y - 12), 12, 20);
}

// ---- The moving lorries (ChkLorryMov/LorryMoving, logic/lorry.asm) ------------------------
// Entering one of the MOVING LORRY interiors (199/217/219/213/215/173) starts the ride:
// 0x90 iterations of GameMode 5 — controls dead, the screen SHAKING through the
// VertScrollOffset wobble, the engine SFX looping, and (once per game, LorryMovTextF)
// text 91: "I GOOFED. THE LORRY STARTED TO MOVE". The ride ends back in play — walking
// out of the lorry's door then lands wherever it drove to (the interiors' exit doors).
const MOVING_LORRIES = new Set([199, 217, 219, 213, 215, 173]);
const LORRY_WOBBLE = [2, -1, 1, -2, 2, -3, -1, 0];   // VertScrollOffset
let lorryCnt = 0, lorryTextDone = false, madnarMoved = false, eventCnt = 0;
function chkLorryMov(n) {
  if (!MOVING_LORRIES.has(n)) return;
  lorryCnt = 0x90; lorryTextDone = false;          // InitRoom2 resets LorryMovTextF: the text comes on every ride
  gameState = 'lorry';
  playLorryEngine();
}
// ChkMadnarMsx / chkMadnarLate (logic/madnarbigbossevent.asm): the first time in the empty cell 133, text 89 tells that
// Dr. Madnar has been moved.
function chkMadnarMoved(n) {
  if (n !== 133 || madnarMoved) return;
  eventCnt = 2; gameState = 'madnarlate';
}
function madnarLateTick() {
  if ((tickCounter & 1) !== 0) return;
  eventCnt--;
  if (eventCnt === 0) setText(89, 2);
  else if (eventCnt < 0) { gameState = 'play'; madnarMoved = true; }
}
function lorryTick() {
  if ((tickCounter & 1) !== 0) return;
  if (--lorryCnt <= 0) {                           // LorryEnd
    stopLorryEngine();
    gameState = 'play';
    return;
  }
  if (lorryCnt === 0x8E && !lorryTextDone) {       // the I-GOOFED text; the count stands still while it is shown
    lorryTextDone = true;
    setText(91, 2);
  }
}
const lorryShakeY = () =>
  gameState === 'lorry' && lorryCnt < 0x80 ? LORRY_WOBBLE[(lorryCnt & 0x0E) >> 1] : 0;
let lorryEngineSrc = null;
function playLorryEngine() {
  stopLorryEngine();
  if (!audioCtx || !assets.lorryBuf) return;
  lorryEngineSrc = audioCtx.createBufferSource();
  lorryEngineSrc.buffer = assets.lorryBuf;
  lorryEngineSrc.loop = true;
  lorryEngineSrc.connect(audioOut());
  lorryEngineSrc.start();
}
function stopLorryEngine() {
  if (lorryEngineSrc) { try { lorryEngineSrc.stop(); } catch (e) {} lorryEngineSrc = null; }
}

// InitPrisoner (prisoner.asm:7-37) runs PER ACTOR, and a room can hold more than one: room 193
// (Coward Duck) carries THREE ID_PRISONER1 actors and is the only such room in the game. The port
// used to build `prisoners[0]` alone, so two of the three did not exist — two lost rescue credits —
// and the one it kept was the plain prisoner at (104,48), NOT Jennifer's brother at (128,84).
//
// The rescued flag is per ROOM, not per prisoner: InitPrisoner finds `Room` in RoomsPrisoner with
// `cpir` and reads RescuedArray at that index, so all three of room 193's prisoners share one byte
// and one rescue erases the room. `rescuedRooms` (keyed by room) already models that correctly.
// (#134)
function buildPrisoner(n) {
  const list = (actorsData && actorsData[n] && actorsData[n].prisoners) || [];
  prisoners = rescuedRooms.has(n) ? [] : list.map((p, i) => ({
    x: p.x, y: p.y, status: 'idle', phase: 0, animTimer: rndByte() & 0x0F, waitTimer: 0, cry: 2, life: PRISONER_LIFE,
    idxSameId: i + 1,                       // IDX_SAME_ID: CountEnemyType including itself (1-based)
  }));
}
// ChkRescJenBro / KillPrisoner (Banks0123.asm:13278): Jennifer's brother is room 193's prisoner
// with IDX_SAME_ID == 3 — the third in actor order, at (X 0x80, Y 0x54).
const isJenniferBrother = (p) => currentRoom === 193 && p.idxSameId === 3;

// PrisonerLogic: idle (2-frame animation + touch check) -> wait (2 ticks in the freed pose)
// -> rescued (SetAsRescued + IncRescued; he stays standing until the room changes). A LIFE-0
// prisoner dies on his logic tick (RunEnemyLogic -> KillActor: SFX 0x16 -> KillPrisoner ->
// DowngradeRank). Touching a prisoner causes no damage and no alarm (TouchPlayer exempts
// the prisoner IDs).
function updatePrisoner() {
  for (let i = prisoners.length - 1; i >= 0; i--) updateOnePrisoner(prisoners[i], i);
}
function updateOnePrisoner(p, i) {
  if (!here(p)) return;
  if (p.life === 0) {                                   // KillActor -> KillPrisoner
    playBuf(assets.guardDeadBuf);                       // SFX 0x16 (enemy dead)
    // KillPrisoner (Banks0123.asm:13278-13290): killing JENNIFER'S BROTHER sets JennifBrotherDead
    // and ALSO marks RescuedArray+0Dh (= room 193) as rescued — so the other two prisoners in the
    // room are gone for good and can never be rescued. Then it falls into KillPrisoner2's
    // DowngradeRank like any other prisoner.
    if (isJenniferBrother(p)) {
      jennifBrotherDead = true;
      rescuedRooms.add(193);
    }
    downgradeRank();
    prisoners.splice(i, 1);
    return;
  }
  if (p.status === 'idle') {
    if (currentRoom === 167 && --p.cry <= 0) { p.cry = 0xC0; setText(128, 2); }     // ChkSayHelpMe: Ellen herself calls too
    if (++p.animTimer >= 16) { p.animTimer = 0; p.phase ^= 1; }   // Anim2FramesActor (b=0Fh): every 16 iterations
    // PrisonerIdle (prisoner.asm:82-88): in the Coward Duck room the prisoner (Jennifer's brother)
    // can't be rescued until CARD8 is taken. The animation still ticks; only the touch check is gated.
    if (currentRoom === 193 && !card8Taken()) return;
    if (p.touched) { p.status = 'wait'; p.waitTimer = 3; }   // PrisonerIdle2: freed pose + TIMER 2, then PrisonerRescued
  } else if (p.status === 'wait' && --p.waitTimer <= 0) {
    p.status = 'rescued';                               // RescuedLogic3
    rescuedRooms.add(currentRoom);                      // SetAsRescued
    incRescued();
    setText(prisonerTextId(p));                         // the room's rescue dialogue
  }
}

// The rescue dialogue id (PrisonerRescued, logic/actors/prisoner.asm:216-260): Ellen's room
// 167 -> text 129; Coward Duck's room 193 -> ChkRescJenBro (the prisoner at Y 0x54 is
// Jennifer's brother -> text 140, any other -> 131); otherwise the PrisonerTexts room table.
// Madnar's special actor logic is out of scope (his rooms aren't exported).
const PRISONER_TEXTS = {   // PrisonerTexts (logic/actors/prisoner.asm:271-289): room -> text id
  129: 90, 134: 52, 136: 54, 144: 78, 145: 131, 146: 32, 148: 28, 152: 28, 159: 27,
  161: 84, 164: 59, 180: 123, 186: 101, 190: 107, 194: 144, 195: 77, 198: 116, 202: 115,
  203: 131,
};
// (DEMO_PRISONER_TEXTS removed — the demo prisoners are gone; real rooms use PrisonerTexts above.)
function prisonerTextId(p) {
  if (currentRoom === 167) return 129;                          // Ellen
  if (currentRoom === 193) return p.y === 0x54 ? 140 : 131;     // ChkRescJenBro
  // Dr. Madnar (182): "save Ellen first" (124) until she's rescued, then the Metal Gear
  // briefing (125) — the Madnar event's Ellen gate.
  if (currentRoom === 182) return rescuedRooms.has(167) ? 125 : 124;
  return PRISONER_TEXTS[currentRoom] ?? 131;
}

// Draw the prisoner (idle-1/idle-2 alternating; the freed pose once touched). Fallback figure
// if the decoded sheet is missing.
function drawPrisoner() {
  for (const p of prisoners) if (turn(p)) drawOnePrisoner(p);
}
function drawOnePrisoner(p) {
  const key = p.status === 'idle' ? (p.phase ? 'idle-2' : 'idle-1') : 'rescued';
  // Room 164's prisoner is Grey Fox (SprPrisoner2, blue), 167's is Ellen (SprElen,
  // tan + the red dress), and 182's is DR. MADNAR (SprMadnar, the white coat) —
  // their sprite sets swap the sheet at the same patterns.
  const sheet = (currentRoom === 164 && greyFoxSheet) ? greyFoxSheet
              : (currentRoom === 167 && ellenSheet) ? ellenSheet
              : (currentRoom === 182 && madnarSheet) ? madnarSheet : roomSheet(prisonerSheet);
  if (sheet && prisonerMeta && prisonerMeta.frames[key]) {
    const f = prisonerMeta.frames[key], m = prisonerMeta;
    ctx.drawImage(sheet, f.x, f.y, m.frameWidth, m.frameHeight,
                  Math.floor(p.x - m.anchorX), Math.floor(p.y - m.anchorY), m.frameWidth, m.frameHeight);
    return;
  }
  const x = Math.floor(p.x), y = Math.floor(p.y);       // fallback: small grey figure
  ctx.fillStyle = '#9a9a9a'; ctx.fillRect(x - 6, y - 14, 12, 10);
  ctx.fillStyle = '#caa07a'; ctx.fillRect(x - 4, y - 20, 8, 6);
}

// Floor items (DrawRoomItems, logic/drawitemsinroom.asm). The ROM copies them from the SAME VRAM icons as
// the HUD: WeaponGfxXY for ids 1-8, ItemGfxXY[id - 9] above; 32x16 when the X word is even, else 16x16;
// transparent copy (VDP_Copy_Dot, op 48h) at the item's X,Y. hud-icons.png is exported from those two
// tables with colour 0 transparent, so it IS the floor-item art. (#144)
function drawRoomItems() {
  for (const it of roomItems) {
    if (!it) continue;
    if (it.id < ARMOR_ID) drawHudIcon('w', it.id, it.x, it.y);
    else drawHudIcon('i', it.id - SUPRESSOR, it.x, it.y);
  }
}

// Build the active room's door state. The footprint rect and sprite both come from
// the decoded door graphic (door-gfx.json); entry placement uses PLAYER_IN_DOOR_DAT
// (see enterDoor). Doors start closed.
function buildDoors(n) {
  const list = doorsData[String(n)] || [];
  activeDoors = list.map((d) => {
    const base = doorGfx[String(d.type)] || { img: null, w: 16, h: 16, offX: 0, offY: 0, shear: 0 };
    const own = base.byRoom && base.byRoom[n], g = own ? { ...base, ...own, byPal: null } : base;    // a wall made of this room's own tiles
    return {
      id: d.id, type: d.type, lock: d.lock || 0, dest: d.dest, closes: !!d.closes,
      // Doors are drawn with the ROOM's palette (SetRoomPal slots 1/3/5/9): 'pal' = IdsRoomPal picks
      // the matching export; g.img is the RoomPalette0 rendering. (#141)
      img: g.img ? (doorImages.get((g.byPal && g.byPal[d.pal]) || g.img) || doorImages.get(g.img)) : null,
      imgName: g.img || null, room: n,
      darkImg: g.darkImg ? (doorImages.get(g.darkImg) || null) : null,   // RoomPalette11: unlit dark rooms
      // RoomPalette10 variant for the infrared goggles (#141).
      gogglesImg: g.gogglesImg ? (doorImages.get(g.gogglesImg) || null) : null,
      rect: doorCollRect(d.type, d.x, d.y),                          // collision/touch footprint
      // The entry trigger is the per-type DoorOpenEnterDat zone (door-types.json enter* fields),
      // distinct from both the open area and the collision footprint — e.g. the north door (type 1)
      // enters at (X, Y+16) 32x16, and type 6 / type 20 get their DISTINCT enter strips for free
      // (was: the collision footprint for every type but 6/20, cutting some rooms early). (#104)
      enterRect: (() => {
        const t = doorTypes[String(d.type)];
        return (t && t.enterNX != null)
          ? { x: d.x + t.enterOffX, y: d.y + t.enterOffY, w: t.enterNX, h: t.enterNY }
          : doorCollRect(d.type, d.x, d.y);
      })(),
      srect: { x: d.x + g.offX, y: d.y + g.offY, w: g.w, h: g.h },   // sprite draw rect
      shear: g.shear || 0,
      x: d.x, y: d.y,
      // IdDoorsLogic bits 7-6 == 10b (SetDefaultDoorLock): the door STARTS OPEN — never
      // drawn, walked straight through (the lorry backs in room 5).
      // AddDoorsData (Banks0123.asm:1342) also forces every type-6 door (the invisible elevator exits and
      // room 224's) open on load, so they never open and never play a sound. (#151)
      open: d.type === 6 || !!d.open || openedDoorIds.has(d.id),   // DoorOpenArray: event-opened doors stay open
      startedOpen: d.type === 6 || !!d.open || openedDoorIds.has(d.id),   // already open on entry: rebuildCollision leaves it alone (#138)
      opening: false, openTimer: 0,
    };
  });
  rebuildCollision();          // #137: the doors' state is part of the collision map
}

// Collision footprint per door type, from drawdoors.asm (SetOpenDoorTiles / SetDoorEWColl).
// Render and collision differ — especially the angled E/W doors, whose collision sits 32px
// below the draw anchor and is 16px wide.
function doorCollRect(type, x, y) {
  switch (type) {
    case 1: return { x: x - 4, y: y, w: 32, h: 32 };       // north  (4x4 tiles at X-4)
    case 2: return { x: x, y: y, w: 32, h: 8 };            // south  (4x1 tiles at X,Y)
    case 3: return { x: x - 8, y: y + 32, w: 16, h: 32 };  // west   (2x4 tiles at X-8, Y+32)
    case 4: return { x: x, y: y + 32, w: 16, h: 32 };      // east   (2x4 tiles at X,   Y+32)
    case 5: return { x: x - 4, y: y, w: 32, h: 32 };       // elevator door (DrawDoorElevator: 4x4 at X-4)
    // Elevator-room floor exit (type 6 = DrawDoorDummy, invisible): its zone comes from
    // DoorOpenEnterDat row 6 — open at (X-8, Y+24) and enter through (X+8..X+24, Y+24..Y+40);
    // one rect spanning both keeps the standard push-open-walk-in flow.
    case 6: return { x: x - 8, y: y + 24, w: 32, h: 16 };
    // The breakable walls are tile blocks at the door XY (DrawWall, drawdoors.asm:237-309;
    // sizes = [cols*8 wide, rows*8 tall] from each TilesBasemWall*/TilesWallPrison* table header
    // in data/doors.asm:923-1082). They are solid until bombed (lock 16) or punched (lock 11/15).
    case 7:  return { x, y, w: 32, h: 48 };                // TilesBasemWall60  (6r x 4c)
    case 8:  return { x, y, w: 32, h: 8 };                 // TilesBasemWall61  (1r x 4c)  rooms 61/115
    case 9:  return { x, y, w: 24, h: 104 };               // TilesBasemWall59  (13r x 3c) rooms 59/96
    case 10: return { x, y, w: 40, h: 104 };               // TilesBasemWall58  (13r x 5c)
    case 11: return { x, y, w: 40, h: 96 };                // TilesBasemWall63  (12r x 5c)
    case 12: case 13: return { x, y, w: 32, h: 8 };        // TilesWallPrison2  (1r x 4c) floor walls
    case 14: return { x, y, w: 24, h: 104 };               // TilesWallPrison1  (13r x 3c) Snake's cell
    case 15: return { x, y, w: 16, h: 96 };                // TilesWallPrison   (12r x 2c) 164's side
    case 16: return { x, y, w: 64, h: 80 };                // TilesWallBld3_108 (10r x 8c)
    case 17: return { x, y, w: 16, h: 96 };                // TilesBasemWall93  (12r x 2c) rooms 93/169
    case 18: return { x, y, w: 40, h: 96 };                // TilesBasemWall100 (12r x 5c)
    case 19: return { x, y, w: 48, h: 40 };                // TilesBasemWall112 (5r x 6c)
    default: return { x, y, w: 16, h: 16 };
  }
}
// The active room's connection in `dir`, or null (also null if the neighbor
// isn't a loaded room — a dead end for this slice).
function neighbor(dir) {
  const c = connections[String(currentRoom)];
  const n = c ? c[dir] : null;
  return (n != null && rooms.has(n)) ? n : null;
}

// Decode the SFX WAVs once, after a user gesture (autoplay policy).
async function loadSounds() {
  if (!audioCtx) return;
  const decode = async (url) => {
    try { return await audioCtx.decodeAudioData(await fetch(url).then(r => r.arrayBuffer())); }
    catch (e) { console.warn('Sound unavailable:', url, e); return null; }
  };
  if (!assets.punchBuf)  assets.punchBuf  = await decode('assets/punch.wav');
  if (!assets.doorBuf)   assets.doorBuf   = await decode('assets/door.wav');
  if (!assets.alertBuf)  assets.alertBuf  = await decode('assets/alert.wav');
  if (!assets.redAlertBuf) assets.redAlertBuf = await decode('assets/red-alert.wav');   // distinct Red Alert music
  if (!assets.deadBuf)   assets.deadBuf   = await decode('assets/dead.wav');
  if (!assets.pickupBuf) assets.pickupBuf = await decode('assets/pickup.wav');  // SFX 0x24
  if (!assets.spawnBuf)  assets.spawnBuf  = await decode('assets/spawn.wav');   // SFX 0x25
  if (!assets.handgunBuf)   assets.handgunBuf   = await decode('assets/handgun.wav');    // SFX 0x0C
  if (!assets.silencerBuf)  assets.silencerBuf  = await decode('assets/silencer.wav');   // SFX 0x0E
  if (!assets.clickBuf)     assets.clickBuf     = await decode('assets/click.wav');      // SFX 0x15
  if (!assets.damageBuf)    assets.damageBuf    = await decode('assets/damage.wav');     // SFX 0x10
  if (!assets.guardDeadBuf) assets.guardDeadBuf = await decode('assets/guard-dead.wav'); // SFX 0x16
  if (!assets.rankUpBuf)    assets.rankUpBuf    = await decode('assets/rankup.wav');     // SFX 0x26
  if (!assets.rankDownBuf)  assets.rankDownBuf  = await decode('assets/rankdown.wav');   // SFX 0x27
  if (!assets.textBuf)      assets.textBuf      = await decode('assets/textprint.wav');  // SFX 0x23
  if (!assets.cursorBuf)    assets.cursorBuf    = await decode('assets/cursor.wav');     // SFX 0x20 (menu cursor move)
  if (!assets.useItemBuf)   assets.useItemBuf   = await decode('assets/useitem.wav');    // SFX 0x21 (use item)
  if (!assets.callBuf)      assets.callBuf      = await decode('assets/call.wav');       // SFX 0x22 (incoming radio call)
  if (!assets.radioNoiseBuf) assets.radioNoiseBuf = await decode('assets/radio-noise.wav'); // SFX 0x50 (radio noise)
  if (!assets.elevatorDoorBuf) assets.elevatorDoorBuf = await decode('assets/elevator-door.wav'); // SFX 0x1B
  if (!assets.logoMoveBuf)  assets.logoMoveBuf  = await decode('assets/logo-move.wav');  // SFX 0x47 (logo moving)
  if (!assets.logoStopBuf)  assets.logoStopBuf  = await decode('assets/logo-stop.wav');  // SFX 0x4A (logo stops)
  if (!assets.wallHitBuf)    assets.wallHitBuf    = await decode('assets/wall-hit.wav');    // SFX 0x0A (punch breakable wall)
  if (!assets.punchWallBuf)  assets.punchWallBuf  = await decode('assets/punch-wall.wav');  // SFX 9 (punch solid wall)
  if (!assets.wallBrokenBuf) assets.wallBrokenBuf = await decode('assets/wall-broken.wav'); // SFX 0x1E (wall broken)
  if (!assets.laserBuf)      assets.laserBuf      = await decode('assets/laser.wav');       // SFX 4 (laser shot)
  if (!assets.smgBuf)           assets.smgBuf           = await decode('assets/smg.wav');            // SFX 0x0D
  if (!assets.grenadeThrowBuf)  assets.grenadeThrowBuf  = await decode('assets/grenade-throw.wav');  // SFX 0x12
  if (!assets.rocketBuf)        assets.rocketBuf        = await decode('assets/rocket.wav');         // SFX 0x13
  if (!assets.missileBuf)       assets.missileBuf       = await decode('assets/missile.wav');        // SFX 0x14
  if (!assets.bombSetBuf)       assets.bombSetBuf       = await decode('assets/bomb-set.wav');       // SFX 0x17
  if (!assets.explosionBuf)     assets.explosionBuf     = await decode('assets/explosion.wav');      // SFX 0x1A
  if (!assets.bombExplosionBuf) assets.bombExplosionBuf = await decode('assets/bomb-explosion.wav'); // SFX 0x1C
  if (!assets.bulletShotBuf)    assets.bulletShotBuf    = await decode('assets/bullet-shot.wav');    // SFX 5
  if (!assets.mercenaryBuf)     assets.mercenaryBuf     = await decode('assets/mercenary.wav');      // boss music 0x3E
  if (!assets.taraBuf)          assets.taraBuf          = await decode('assets/tara.wav');           // area music 0 (Theme of Tara + intro)
  if (!assets.sneakingBuf)      assets.sneakingBuf      = await decode('assets/sneaking.wav');       // area music 1 (Sneaking Mission)
  if (!assets.tx55Buf)          assets.tx55Buf          = await decode('assets/tx55.wav');           // area music 2 (TX-55 Metal Gear)
  if (!assets.escapeBuf)        assets.escapeBuf        = await decode('assets/escape.wav');         // area music 4 / the countdown (Beyond Big Boss)
  if (!assets.foxhunterBuf)     assets.foxhunterBuf     = await decode('assets/foxhunter.wav');      // 0x41 Return of Fox Hunter (the ending music)
  if (!assets.pauseBuf)         assets.pauseBuf         = await decode('assets/pause.wav');          // SFX 0x4D
  if (!assets.shellWhistleBuf)  assets.shellWhistleBuf  = await decode('assets/shell-whistle.wav');  // SFX 0x0B
  if (!assets.metalGearDeadBuf) assets.metalGearDeadBuf = await decode('assets/metalgear-destroyed.wav');  // SFX 0x53
  if (!assets.endingExplosionBuf) assets.endingExplosionBuf = await decode('assets/ending-explosion.wav'); // SFX 0x56 (ending explosion)
  if (!assets.shotgunBuf)       assets.shotgunBuf       = await decode('assets/shotgun.wav');        // SFX 0x0F
  if (!assets.pitfallBuf)       assets.pitfallBuf       = await decode('assets/pitfall.wav');        // SFX 7
  if (!assets.barrelHitBuf)     assets.barrelHitBuf     = await decode('assets/barrel-hit.wav');     // SFX 0x1D
  if (!assets.electricBuf)      assets.electricBuf      = await decode('assets/electric.wav');       // SFX 0x18
  if (!assets.airflowBuf)       assets.airflowBuf       = await decode('assets/airflow.wav');        // roof air push
  if (!assets.barkBuf)          assets.barkBuf          = await decode('assets/bark.wav');           // SFX 3
  if (!assets.boomerangBuf)     assets.boomerangBuf     = await decode('assets/boomerang.wav');      // SFX 6
  if (!assets.propellerBuf)     assets.propellerBuf     = await decode('assets/propeller.wav');      // SFX 2
  if (!assets.lorryBuf)         assets.lorryBuf         = await decode('assets/lorry-moving.wav');   // SFX 0x1F
}
// Live one-shot SFX sources, so SFX 0x28 ("stop SFXs", GoToMenu) can silence them (#84). Entries
// drop themselves on end, so the set stays small.
const liveSfx = new Set();
function playBuf(buf) {
  if (!audioCtx || !buf) return;
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.connect(audioOut());
  src.onended = () => liveSfx.delete(src);
  liveSfx.add(src);
  src.start();
}
// SFX 0x28 = "stop sounds": cut every one-shot SFX currently playing. Music/ring have their own
// stop paths (stopAreaMusic / stopCallRing) and are untouched.
function stopSfx() {
  for (const src of liveSfx) { try { src.stop(); } catch (e) {} }
  liveSfx.clear();
}
const playPunch = () => playBuf(assets.punchBuf);
const playDoor  = () => playBuf(assets.doorBuf);
const playElevatorDoor = () => playBuf(assets.elevatorDoorBuf);   // SFX 0x1B (DoorOpenSfxs types 5/6)
const playCursor  = () => playBuf(assets.cursorBuf);    // SFX 0x20 (MenuWeaponMove/MenuEquipMove)
const playUseItem = () => playBuf(assets.useItemBuf);   // SFX 0x21 (UseItemSfx)

// The incoming-call ring (SFX 0x22) is a TRACKED source, unlike the fire-and-forget playBuf
// sounds: SetAreaMusic6 (Banks0123.asm:1609-1612) cuts it when a room is entered. The
// retrigger uses SetSoundEntryChk semantics (DrawCallTimer, logic/hud.asm:45): a ring that
// is STILL PLAYING is left alone — never cut and restarted (the same lesson as the
// wall-punch buzz; restarting mid-burst chopped the tail).
let callRingUntil = 0;
function playCallRing() {
  if (!audioCtx || !assets.callBuf) return;
  if (callRingSrc && audioCtx.currentTime < callRingUntil) return;   // Chk: already playing
  stopCallRing();
  callRingSrc = audioCtx.createBufferSource();
  callRingSrc.buffer = assets.callBuf;
  callRingSrc.connect(audioOut());
  callRingSrc.start();
  callRingUntil = audioCtx.currentTime + assets.callBuf.duration;
}
function stopCallRing() {
  if (callRingSrc) { try { callRingSrc.stop(); } catch (e) {} callRingSrc = null; }
}

// ---- Input -----------------------------------------------------------------
// ROM controls: punch = Fire2/M (chkPunch, bit 5), weapon fire = Fire/Space (ChkHandGunShot, bit 4).
const held = new Set();
const PUNCH_KEYS = new Set(['m', 'M']);            // Fire2 / M -> punch
const FIRE_KEYS = new Set([' ', 'Spacebar']);      // Fire / Space -> fire the selected weapon
const DIR_KEYS = {
  ArrowUp: 'up', w: 'up', W: 'up',
  ArrowDown: 'down', s: 'down', S: 'down',
  ArrowLeft: 'left', a: 'left', A: 'left',
  ArrowRight: 'right', d: 'right', D: 'right',
};
// Recency of pressed directions so multi-key input resolves to one facing.
const dirRecency = [];
let punchQueued = false;
let punchNow = false;                    // this iteration: ControlsTrigger bit 5 with the punching pose
let fireQueued = false;

function pushRecency(dir) {
  const i = dirRecency.indexOf(dir);
  if (i >= 0) dirRecency.splice(i, 1);
  dirRecency.push(dir);
}
function currentDir() {
  for (let i = dirRecency.length - 1; i >= 0; i--) {
    const d = dirRecency[i];
    if (held.has('dir:' + d)) return d;
  }
  return null;
}

// Password / SAVE / LOAD entry: while PAUSED every letter, digit and space goes into the password buffer (the ROM checks it on
// ExitPauseMode) and nowhere else: this listener comes first, or the E of SAVE would open a menu and the R of INTRUDER the radio.
// 'p' is the pause toggle, not a character.
window.addEventListener('keydown', (e) => {
  if (!paused || bugFormOpen || gameState !== 'play' || e.ctrlKey || e.metaKey || e.altKey || !/^[a-oq-z0-9 ]$/i.test(e.key)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (!e.repeat) passwordKey(e.key);
});

// Equipment menus (DrawWeaponMenu/DrawEquipMenu): Q opens the weapon screen, E the item screen
// (F1/F2/F3 are browser-reserved — documented binding). In a menu the d-pad moves the cursor —
// and moving IS selecting (CtrlMenuWeapon/MenuEquipLogic; no confirm press) — Space (Fire) uses
// the selected item on the item screen (ChkUseItem), and Q/E/Esc close. Keydown only latches the
// triggers; menuTick() consumes them so held directions repeat like the ROM (ControlHoldWait).
window.addEventListener('keydown', (e) => {
  if (gameState === 'menu') {
    e.preventDefault();
    const d = DIR_KEYS[e.key];
    if (d) { if (!e.repeat) menuDirTrigger = d; held.add('dir:' + d); pushRecency(d); }
    // ChkUseItem triggers on Fire (ControlsTrigger bit 4, menuequipment.asm:52-54); Enter is
    // accepted too as this port's confirm key (input-binding divergence, like R for radio).
    else if (FIRE_KEYS.has(e.key) || e.key === 'Enter') { if (!e.repeat) menuFireTrigger = true; }
    else if (e.key === 'Escape' || e.key === 'q' || e.key === 'Q' || e.key === 'e' || e.key === 'E') {
      closeMenu();
      // If this close just entered binoculars, stop the SAME keypress from reaching the binoculars
      // input listener below (it shares Esc/Q/E as its exit keys) and bouncing straight back out.
      if (gameState === 'binoculars') e.stopImmediatePropagation();
    }
    return;
  }
  if (e.repeat) return;
  if (e.key === 'q' || e.key === 'Q') { e.preventDefault(); openMenu('weapon'); }
  else if (e.key === 'e' || e.key === 'E') { e.preventDefault(); openMenu('item'); }
});

// Title keys (ChkAnykeyStart, Banks0123.asm:10617): any key before the menu skips to the
// finished title; on the menu only Fire 1 / Fire 2 (Space / M) starts — others do nothing.
window.addEventListener('keydown', (e) => {
  if (gameState !== 'title') return;
  e.preventDefault();
  if (e.repeat) return;
  if (titlePhase === 'gate') return;        // the audio gate consumes the very first press
  if (titlePhase === 'playstart') return;   // GS_PlayStart: ChkAnykeyStart is gone (GameStatus 3)
  titleIdle = 0;                            // any key resets the idle->demo countdown
  if (titlePhase !== 'ready') { titleSkip(); return; }
  if (FIRE_KEYS.has(e.key) || PUNCH_KEYS.has(e.key)) titleStartGame();
});

window.addEventListener('keydown', (e) => {
  if (gameState === 'title') return;                 // the title listener owns boot input
  if (gameState === 'gameover') {                    // GS_GameOver: ChkContinueKey watches F5 only
    if (e.key === 'F5') { e.preventDefault(); continueArmed = true; }
    return;
  }
  if (demoActive) { e.preventDefault(); endDemo(true); return; }   // a key aborts the attract demo
  if (gameState === 'ending') { e.preventDefault(); return; }  // the ending cinematic ignores input
  if (gameState === 'intro') { e.preventDefault(); return; }  // CONTROL_INTRO ignores the player
  if (gameState === 'menu') return;                  // menu handles its own input
  if (gameState === 'text') {                        // text window keys, faithful to the ROM:
    // TW_PrintChar/TW_Wait check exactly Fire2 (M) and RET (Enter) — Space/Fire is NOT a
    // text key in the ROM. A press mid-print skips to the next page; waiting advances.
    // Arrows/Space still get preventDefault so the BROWSER page doesn't scroll while the
    // window is open (user-reported: the screen "jumped" on stray presses).
    if (DIR_KEYS[e.key] || FIRE_KEYS.has(e.key)) { e.preventDefault(); return; }
    if (PUNCH_KEYS.has(e.key) || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) dismissText(); }
    return;
  }
  if (gameState === 'radio') {                       // RadioIdle input: latch for radioTick
    const d = DIR_KEYS[e.key];
    if (d) {
      e.preventDefault();
      held.add('dir:' + d); pushRecency(d);          // ControlsHold for the tune repeat
      if (!e.repeat) {
        if (d === 'up') radioUpTrigger = true;       // SEND
        else if (d === 'left' || d === 'right') radioDirTrigger = d;
      }
    }
    return;
  }
  if (gameState === 'binoculars') {                  // BinocularLogic input (F3 exits, d-pad peeks)
    e.preventDefault();
    if (e.repeat) return;
    binocOnKey(e.key);
    return;
  }
  if (PUNCH_KEYS.has(e.key)) { e.preventDefault(); if (!e.repeat) punchQueued = true; }
  if (FIRE_KEYS.has(e.key)) { e.preventDefault(); if (!e.repeat) fireQueued = true; held.add('fire'); }
  const dir = DIR_KEYS[e.key];
  if (dir) {
    e.preventDefault(); held.add('dir:' + dir); pushRecency(dir);
    // ControlsTrigger edge for ControlMissile — the in-flight missile re-aims on a fresh press
    // only, never on a held direction (#64).
    if (!e.repeat) { missileDirTrigger = dir; ladderDirTrigger = dir; }
  }
});
window.addEventListener('keyup', (e) => {
  const dir = DIR_KEYS[e.key];
  if (dir) held.delete('dir:' + dir);
  if (FIRE_KEYS.has(e.key)) held.delete('fire');   // ControlsHold bit 4 (the SMG autofire)
});
// A keyup delivered while the window/tab is unfocused never reaches the listener above,
// leaving the key latched ("stuck") until the next physical press — clear all held state
// whenever focus is lost (user-reported).
window.addEventListener('blur', () => held.clear());
// A hidden tab also stops requestAnimationFrame, freezing the sim — but WebAudio is not tied to
// the frame loop, so the looping music sailed on over the frozen game (#148, user-reported; no
// ROM equivalent — an MSX cannot lose its screen). Suspend the whole context in step with the
// frozen loop; resume() picks every source up exactly where it stopped, and audioCtx.currentTime
// freezes with it so the SFX throttle timestamps (callRingUntil etc.) stay consistent.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    held.clear();
    if (audioCtx && audioCtx.state === 'running') audioCtx.suspend().catch(() => {});
  } else if (audioCtx && audioCtx.state === 'suspended' && !pauseMuted) {
    // Rejected only if the autoplay policy still blocks us (no gesture yet) — then the next
    // keypress unlocks it as before.
    audioCtx.resume().catch(() => {});
  }
});

// Weapon/item selection. The ROM uses F1-F7 for weapons (ReadFKeys -> SelectWeapon) and a menu for
// items; browsers reserve the function keys, so this binds weapons to the number keys (1 = handgun)
// and cycles the current item with the 'i' key — a documented input-binding divergence.
window.addEventListener('keydown', (e) => {
  if (e.repeat || gameState === 'menu') return;
  if (e.key >= '1' && e.key <= '7') selectWeapon(+e.key);
  else if (e.key === '0') selectedWeapon = 0;        // holster (no weapon -> unarmed walk + can't fire)
  else if (e.key === 'i' || e.key === 'I') { e.preventDefault(); cycleItem(); }
});

// Pause toggle (P).
window.addEventListener('keydown', (e) => {
  if (e.key === 'p' || e.key === 'P') { e.preventDefault(); togglePause(); }
});

// F2 toggles the room-number readout (same thing ?showroom turns on at boot), so you can
// identify a room without reloading. Dev/QA only — not a ROM key.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'F2') return;
  e.preventDefault();
  devShowRoom = !devShowRoom;
});

// ---- In-game bug reporter (DEV/QA tool — NOT a ROM feature) -----------------------------------
// Press B to file a GitHub issue with the last ~20s of gameplay attached. Two MediaRecorders run
// in "ping-pong": each captures a 40s window, staggered by 20s, so at any instant one of them has
// already been recording >=20s ending now. That recorder's chunks are a single, self-contained,
// in-order WebM (header + complete 1s clusters, nothing dropped) — so the delivered clip always
// plays. The stream is canvas video PLUS the audio-bus tap (captureDest), so the clip has sound.
// On B the clip is frozen, then a small form lets the user add a short description or cancel; on
// submit the clip is saved to the player's downloads and GitHub's own "new issue" page opens with
// the description + room/state metadata filled in. The player drags the clip in and submits as
// themselves. No token and no server: GitHub cannot prefill an attachment, hence the manual drag.
const BUG_REPO = 'southernsun/MetalGearJS';
const BUG_VIDEO_BPS = 1500000, BUG_AUDIO_BPS = 128000;   // a full 40s window is ~8 MB: GitHub's free-plan
                                                         // limit for a video attachment is 10 MB
const BUG_URL_MAX = 8000;                // GitHub rejects longer request URLs; the description is trimmed to fit
const BUG_CLIP_MS = 20000;              // we want at least this many ms of footage before the press
const BUG_WINDOW_MS = 2 * BUG_CLIP_MS;  // each recorder fills a full window, then restarts
let bugSlots = null, bugBusy = false, bugToastTimer = 0, bugVideoStream = null;
let bugFormOpen = false, bugPending = null;   // { blob, meta } frozen at B-press, awaiting submit
let bugPrevPaused = false;                     // the pause state to restore when the form closes

function bugReporterAvailable() {
  return typeof MediaRecorder !== 'undefined' && typeof canvas.captureStream === 'function';
}
function pickBugMime() {
  for (const m of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'])
    if (MediaRecorder.isTypeSupported(m)) return m;
  return '';
}
const bugSafeStop = (rec) => { try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (e) {} };
// Video (canvas) + audio (the bus tap, once the AudioContext exists) as one recorded stream.
// CACHED: this used to build a fresh MediaStream on every window restart — one every 20s, forever.
// The track set only changes when the audio tap appears (unlockAudio -> bugRefreshAudio), so cache
// it and rebuild only then. (Long-session slowdown, issue #2.)
let bugCombinedStream = null, bugStreamHadAudio = false;
function bugStream() {
  const hasAudio = !!captureDest;
  if (bugCombinedStream && bugStreamHadAudio === hasAudio) return bugCombinedStream;
  const tracks = bugVideoStream.getVideoTracks();
  if (captureDest) for (const t of captureDest.stream.getAudioTracks()) tracks.push(t);
  bugCombinedStream = new MediaStream(tracks);
  bugStreamHadAudio = hasAudio;
  return bugCombinedStream;
}
// Write the running build into the page footer and log it once. Safe if the element is missing
// (the headless suites mock the DOM), so this never gates startup.
function showVersion() {
  try {
    const el = document.getElementById('version');
    if (el) el.textContent = APP_VERSION_FULL;
  } catch (e) { /* no DOM (headless): the console line below still runs */ }
  try {
    console.log(`Metal Gear browser port ${APP_VERSION_FULL}`);
    // Point at the option list rather than dumping it — ?help renders DEV_OPTIONS/DEV_KEYS.
    console.log('Dev options: add ?help to the URL (or F2 for the room number).');
  } catch (e) {}
}
function initBugReporter() {
  if (!bugReporterAvailable()) return;            // headless / unsupported browser: no-op
  // ?norec: play without the always-on recorder (the B key then reports it is unavailable). It is the one
  // thing running unbounded beside the game, so this isolates it when chasing the long-session slowdown (#2).
  if (new URLSearchParams(location.search).has('norec')) return;
  bugVideoStream = canvas.captureStream(30);       // a 30fps mirror of the visible canvas
  const mime = pickBugMime();
  const makeSlot = () => {
    const slot = { rec: null, chunks: [], startedAt: 0 };
    slot.begin = () => {
      // Release the finished recorder before opening the next window. Without this the retiring
      // MediaRecorder is still reachable from its own onstop closure at the moment it fires, so its
      // encoder (and the chunk array it captured) lingers — one more per slot every 20s for the
      // whole session. Detaching the handlers lets it go immediately. (Issue #2.)
      const old = slot.rec;
      if (old) { old.ondataavailable = null; old.onstop = null; }
      slot.rec = null;
      slot.chunks = [];
      slot.startedAt = performance.now();
      const rec = new MediaRecorder(bugStream(), Object.assign(
        { videoBitsPerSecond: BUG_VIDEO_BPS, audioBitsPerSecond: BUG_AUDIO_BPS }, mime ? { mimeType: mime } : {}));
      slot.rec = rec;
      rec.ondataavailable = (e) => { if (e.data && e.data.size) slot.chunks.push(e.data); };
      rec.onstop = () => { rec.ondataavailable = null; rec.onstop = null; slot.begin(); };
      rec.start(1000);                             // 1s timeslice: chunks flush without stopping
    };
    return slot;
  };
  const a = makeSlot(), b = makeSlot();
  bugSlots = [a, b];
  a.begin();
  setInterval(() => bugSafeStop(a.rec), BUG_WINDOW_MS);               // A: windows at 0,40,80…
  setTimeout(() => {                                                  // B: staggered by 20s
    b.begin();
    setInterval(() => bugSafeStop(b.rec), BUG_WINDOW_MS);            // B: windows at 20,60,100…
  }, BUG_CLIP_MS);
  bugWireForm();
}
// The AudioContext (and its capture tap) only exists after the first user gesture; restart the
// rolling recorders so the next segments include the audio track (onstop -> begin -> bugStream).
function bugRefreshAudio() {
  if (!bugSlots) return;
  bugCombinedStream = null;              // force bugStream() to pick up the new audio track
  for (const s of bugSlots) bugSafeStop(s.rec);
}
function bugBestSlot() {                            // the slot covering >=20s ending now (tightest)
  const now = performance.now();
  let ready = null, fallback = null;
  for (const s of bugSlots) {
    if (!s.rec || !s.chunks.length) continue;
    const el = now - s.startedAt;
    if (el >= BUG_CLIP_MS && (!ready || el < now - ready.startedAt)) ready = s;
    if (!fallback || el > now - fallback.startedAt) fallback = s;   // early game: the longest one
  }
  return ready || fallback;
}
function bugToast(msg, kind, href) {
  const t = document.getElementById('report-toast');
  if (!t) return;
  t.textContent = msg;
  if (href) { t.append('  '); const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.textContent = 'open ↗'; t.append(a); }
  t.className = 'show' + (kind ? ' ' + kind : '');
  clearTimeout(bugToastTimer);
  bugToastTimer = setTimeout(() => { t.className = ''; }, kind === 'ok' ? 15000 : 5000);
}

// --- the description form (add a note + Submit, or Cancel) ---
function bugWireForm() {
  const form = document.getElementById('report-form');
  if (!form) return;
  const doSubmit = () => { const ta = document.getElementById('report-desc'); submitBugReport(ta ? ta.value : ''); };
  const cancel = document.getElementById('report-cancel');
  const submit = document.getElementById('report-submit');
  if (cancel) cancel.addEventListener('click', cancelBugReport);
  if (submit) submit.addEventListener('click', doSubmit);
  // Keep keystrokes inside the form (typing, Esc, Ctrl/Cmd+Enter) from reaching the game's
  // window-level handlers: stopPropagation prevents the bubble to window without blocking the
  // textarea's own text input. Esc cancels, Ctrl/Cmd+Enter submits.
  form.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); cancelBugReport(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doSubmit(); }
  });
  form.addEventListener('keyup', (e) => e.stopPropagation());
  form.addEventListener('mousedown', (e) => { if (e.target === form) cancelBugReport(); }); // backdrop
}
function showBugForm(blob, meta) {
  const form = document.getElementById('report-form');
  if (!form) { submitBugReport(''); return; }       // no UI -> submit without a description
  const info = document.getElementById('report-info');
  if (info) info.textContent = `room ${meta.room} · ${meta.state} · ${(blob.size / 1024).toFixed(0)} KB`
    + (captureDest ? ' · with audio' : ' · video only (start the game so audio is captured)');
  const ta = document.getElementById('report-desc');
  if (ta) ta.value = '';
  form.classList.remove('hidden');
  bugFormOpen = true;
  held.clear();                                     // stop Snake walking while the form is up
  // Freeze the sim while the modal form is up (guards/bullets/damage keep running otherwise — the
  // form is a DOM overlay that doesn't gate the loop). Reuse the existing `paused` flag (loop()
  // returns early on it); remember the prior value so closing restores a manual pause instead of
  // clobbering it. No redrawStatic()/PAUSED overlay here — the form covers the canvas.
  bugPrevPaused = paused;
  paused = true;
  if (ta) setTimeout(() => ta.focus(), 0);
}
function closeBugForm() {
  const form = document.getElementById('report-form');
  if (form) form.classList.add('hidden');
  bugFormOpen = false;
  paused = bugPrevPaused;                            // restore the pre-form pause state
  if (!paused) { last = 0; acc = 0; requestAnimationFrame(loop); }   // restart the stopped loop (as togglePause does)
}
function cancelBugReport() {
  if (!bugFormOpen && !bugPending) return;
  bugPending = null;
  closeBugForm();
  bugToast('Bug report cancelled');
}
function bugClipName(when) {                        // 2026-12-29T10:11:12.345Z -> clip-20261229-101112.webm
  return 'clip-' + when.slice(0, 19).replace(/[-:]/g, '').replace('T', '-') + '.webm';
}
function bugIssueUrl(meta, clipName) {
  const pos = meta.pos || {};
  const build = (chars) => {                        // chars = code points, so a cut never splits a surrogate pair
    const desc = chars.join('').trim();
    const line = Array.from(desc.replace(/\s+/g, ' '));
    const title = line.length
      ? `Bug: ${line.slice(0, 70).join('')}${line.length > 70 ? '…' : ''} (room ${meta.room})`
      : `Bug report — room ${meta.room} (${meta.when.slice(0, 19).replace('T', ' ')})`;
    const body = [
      `**Gameplay recording:** drag \`${clipName}\` from your downloads here, replacing this line.`,
      '',
      '### Description', desc || '_No description provided._', '',
      '| Field | Value |',
      '| --- | --- |',
      `| Room | ${meta.room} (from ${meta.previousRoom}) |`,
      `| State | ${meta.state}${meta.alert ? ' · ALERT' : ''} |`,
      `| Snake | life ${meta.life}/${meta.maxLife} · class ${meta.class} · facing ${meta.dir} @ (${pos.x}, ${pos.y}) |`,
      `| Captured | ${meta.when} |`,
      `| Version | ${meta.version} (${meta.build}) |`,
      `| URL | ${String(meta.url || '').slice(0, 300)} |`,
      `| Browser | ${String(meta.ua || '').slice(0, 300)} |`,
    ].join('\n');
    return `https://github.com/${BUG_REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  };
  let chars = Array.from(meta.description || '').slice(0, 1000), url = build(chars);
  while (url.length > BUG_URL_MAX && chars.length) { chars = chars.slice(0, -20); url = build(chars); }
  return url;
}
function bugSaveClip(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// Synchronous on purpose: the download and window.open must run inside the submit click/keypress, or
// the browser treats the new tab as an unrequested popup.
function submitBugReport(desc) {
  if (!bugPending) return;
  const { blob, meta } = bugPending;
  bugPending = null;
  meta.description = String(desc || '').trim();
  if (bugFormOpen) closeBugForm();
  try {
    const name = bugClipName(meta.when), url = bugIssueUrl(meta, name);
    bugSaveClip(blob, name);
    const tab = window.open(url, '_blank');
    if (tab) { tab.opener = null; bugToast(`Saved ${name} — drag it into the GitHub issue`, 'ok', url); }
    else bugToast(`Saved ${name} — the new tab was blocked, open the GitHub issue here:`, 'ok', url);
  } catch (e) {
    bugToast('Report failed: ' + ((e && e.message) || e), 'err');
  }
}
// B-press: freeze the last ~20s as a blob, then open the description form.
async function openBugReport() {
  if (bugBusy || bugFormOpen) return;
  if (!bugSlots) { bugToast('Recording unavailable in this browser', 'err'); return; }
  const slot = bugBestSlot();
  if (!slot) { bugToast('No footage captured yet — try again in a moment', 'err'); return; }
  bugBusy = true;
  bugToast('Capturing clip…');
  try {
    try { if (slot.rec.state !== 'inactive') slot.rec.requestData(); } catch (e) {}  // flush <1s tail
    await new Promise((r) => setTimeout(r, 90));
    const blob = new Blob(slot.chunks, { type: (slot.chunks[0] && slot.chunks[0].type) || 'video/webm' });
    // Unlocking audio restarts the recorders, so B as the very first key can land on an emptied slot.
    if (!blob.size) { bugToast('No footage captured yet — try again in a moment', 'err'); return; }
    bugPending = {
      blob,
      meta: {
        room: currentRoom, previousRoom, state: gameState,
        life: snake.life, maxLife: snake.maxLife, class: snake.class,
        pos: { x: Math.round(snake.x), y: Math.round(snake.y) }, dir: snake.dir,
        alert: !!alertMode, when: new Date().toISOString(),
        version: APP_VERSION, build: APP_BUILD,     // which build the report came from
        url: location.href, ua: navigator.userAgent,
      },
    };
    showBugForm(blob, bugPending.meta);
  } catch (e) {
    bugToast('Capture failed: ' + ((e && e.message) || e), 'err');
  } finally {
    bugBusy = false;
  }
}

// Bug report (B). Skipped while paused (there 'b' is a password-buffer char, like the ROM's typed
// SAVE/LOAD/cheat entry) so the two never collide. While the form is open the 'b' goes to the
// textarea (the form stops it bubbling here), so this won't re-trigger.
window.addEventListener('keydown', (e) => {
  if (e.repeat || (e.key !== 'b' && e.key !== 'B')) return;
  if (paused && gameState === 'play') return;
  e.preventDefault();
  openBugReport();
});

// Radio toggle (R — the ROM's F4 key; browsers reserve the F-keys, a documented binding
// divergence like Q/E). Faithful F4 semantics: it also exits from INSIDE a printing radio
// text (TextBoxLogic checks F4 first, Banks0123.asm:7842 → TextBoxExit + ExitRadio).
window.addEventListener('keydown', (e) => {
  if (e.repeat || (e.key !== 'r' && e.key !== 'R')) return;
  e.preventDefault();
  if (gameState === 'play') openRadio();
  else if (gameState === 'radio') closeRadio();
  else if (gameState === 'text' && textReturnState === 'radio') closeRadio();
});

// ---- Player control modes --------------------------------------------------
// Snake runs through the ROM's control-mode state machine (PlayerControlLogic dispatches on
// PlayerControlMod; Banks0123.asm), and the drawn sprite follows PlayerAnimation. This slice
// implements NORMAL (walk) and PUNCH; later changes plug in ladder-walk (6) / ladder-climb (7) /
// water / box as new branches. CONTROL_* / PlayerAnimation values are from constants/Enums.asm.
const CONTROL_NORMAL = 0, CONTROL_PUNCH = 1, CONTROL_ELEVATOR = 2, CONTROL_DEAD = 3,
      CONTROL_PARACHUTE = 4, CONTROL_AIRFLOW = 5,
      CONTROL_LADDER_WALK = 6, CONTROL_LADDER_CLIMB = 7;        // CONTROL_* (8 = intro)
const SELECTED_ARMOR = 1;                           // Enums.asm:84 (the bullet-proof vest: halves damage)
const SELECTED_BOMB_SUIT = 2;                       // Enums.asm:85 (the roof air-flow gate)
const SELECTED_PARACHUTE = 0x0C;                    // Enums.asm (the roof fall gate)
const ANIM_NORMAL = 0, ANIM_PUNCH = 1, ANIM_WATER = 2, ANIM_PARACHUTE = 3, ANIM_DEEP_WATER = 4,
      ANIM_LADDER = 5, ANIM_DEAD = 6, ANIM_BOX = 7;              // PlayerAnimation (2/4/7 reserved)

// ---- Escape ladders (rooms 224-226; guardalert-style escape, Banks0123.asm) ----------------
// The building-2 roof escape. Entered via SetLadderRoomEntry (here: the ?room=224 dev hook, as the
// door is end-game). Walk the floor left/right; Up on a ladder tile (0x08) climbs; the top of 226
// is the escape. ROM Y constants map directly to our 0..191 (floor 0x9E, climb-floor 0x99, top<16,
// bottom>=186). Climb is half walk speed (ROM PlayerMovSpeed climb 0x0100 vs walk 0x0200).
const LADDER_ROOMS = new Set([224, 225, 226]);
const LADDER_WALK_FLOOR_Y = 0x9E, LADDER_CLIMB_FLOOR_Y = 0x99;   // SetLadderRoomEntry / ChkStartClimb
const LADDER_ENTRY_X = 0xD8;                                     // SetLadderRoomEntry entrance X
const LADDER_TOP_Y = 16, LADDER_BOTTOM_Y = 186, ESCAPE_TOP_Y = 0x10;  // ChkNextLadderRoom / room-226
const LADDER_CLIMB_SPEED = SPEED / 2;                            // climb = half walk (0x0100 vs 0x0200)
let escaped = false;                                             // LeavedOuterHeaven
let endingStatus = 0, endingCnt = 0, endingTimer = 0;            // EndingStatus / EndingCnt / DestructTimer
let endingRadio = false;                                        // the ending's radio segment
let endBlastFrame = -1, endBlastFlash = false;   // what EndingExplosion last drew / which palette is set
let endExplodeImg = null, endExplodeFlashImg = null, endExplodeMeta = null;   // EndingExplosion tile atlas (+ flash variant)

// ---- Water (ChkWater/ChkWaterTiles, Banks0123.asm) -----------------------------------------
// Water mode is GATED on the room being a water room (RoomsWater) — the tile check only runs
// there, so tile numbers that look like water in other tilesets don't trigger it. Inside a water
// room, the tile under Snake sets shallow (anim 2, tiles 0x73-0x74 + brick 0x6D + shadow in a
// non-deep room) or deep (anim 4, 0x75-0x76 + shadow in a deep room). Control stays normal walk.
const ROOMS_WATER = new Set([70, 73, 74, 77, 78, 105, 106, 107, 211, 212]);  // RoomsWater (DEEP_WATER_ROOMS ⊂ this)
const DEEP_WATER_DRAIN = 2;          // DecrementLife_2: deep water without oxygen loses 2 life...
const DEEP_WATER_DELAY = 8;          // ...every 8 frames (DecrementLife_C, c=8, via DamageDelayTimer)
// SELECTED_OXYGEN — the scuba/oxygen tank that prevents the drain (SetInWaterMode3, Banks0123.asm).
// Now wired to the inventory; oxygen isn't an ownable item yet, so this is still always false in
// practice (you always drain in deep water) until the oxygen item is added.
const hasScubaTank = () => selectedItem === SELECTED_OXYGEN;
let deepWaterDraining = false;       // true while taking deep-water damage (suppresses the i-frame blink)
// ---- Gas rooms (ChkGasRooms, logic/damagegas.asm) -------------------------------------------
// In a gas room without the GAS MASK selected, Snake loses 2 life every 0x10 frames
// (DecrementLife_C via the shared damage-delay timer). Rooms: GasRooms (:53) — 29 is in the
// 2F corridor loop; 112/114 are building 3's. The mask (pickup 13) sits in room 138, behind
// room 8's CARD1 door.
const GAS_ROOMS = new Set([29, 94, 96, 97, 98, 100, 101, 112, 114]);
const SELECTED_GAS_MASK = 5;
// The DARK rooms (SetRoomPal, Banks0123.asm:2946-2964): black without the FLASHLIGHT.
const DARK_ROOMS = new Set([123, 124, 125, 220, 221]);
const SELECTED_FLASHLIGHT = 3;
let gasDraining = false;
function chkGasRooms() {
  gasDraining = GAS_ROOMS.has(currentRoom) && selectedItem !== SELECTED_GAS_MASK;
  if (gasDraining && snake.invulnTimer === 0) {
    snake.invulnTimer = 0x10;                  // the gas damage delay
    snake.life = Math.max(0, snake.life - 2);
    if (snake.life === 0) enterDead();
  }
}

// ---- HUD: life bar, rank, weapon/item (logic/hud.asm RenderHUD) ------------
// MaxLife grows with rank (Class) per UpdateLevels (Banks0123.asm): rank 1->24, 2->32, 3->40, 4->48.
// The bar's full scale is 0x30 = 48 (DrawLife). Class caps at 3 (IncClassLv) -> 1..4 stars (DrawClass).
const RANK_MAX_LIFE = [24, 32, 40, 48];   // MaxAmmo/UpdateLevels life levels per Class 0..3
const LIFE_BAR_SCALE = 0x30;              // DrawLife full-bar width (48)
// ---- Pickup data (logic/items.asm + data/itemtakeamount.asm + logic/maxammo.asm) -----------
// Pickup ids: weapons 1..7, SUPRESSOR 8, equipment 9+ (inventory id = pickup id - 8).
const P_RATION = 0x1E, P_AMMO_CRATE = 0x23;                  // RATION / AMMO_CRATE (Enums.asm)
// ItemTakeAmount[id-1] (data/itemtakeamount.asm): guns 1-4 grant 0 (ammo comes from crates),
// explosives 5-7 grant 5, a card's "units" hold its identification number (31h..38h), ration +1.
const ITEM_TAKE_AMOUNT = [
  0, 0, 0, 0, 5, 5, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 1, 0, 0,
  0, 0, 0];
// MaxAmmoLv1-4 + per-rank ration caps (logic/maxammo.asm SetMaxAmmoVals, BCD-read): the
// ammo/ration ceilings grow with Class. Indexed [snake.class][weapon id].
const MAX_AMMO_LV = [
  { 1: 50, 2: 50, 3: 15, 4: 5, 5: 5, 6: 5, 7: 5 },          // MaxAmmoLv1 (Class 0)
  { 1: 100, 2: 100, 3: 30, 4: 10, 5: 10, 6: 10, 7: 10 },    // MaxAmmoLv2
  { 1: 200, 2: 200, 3: 60, 4: 20, 5: 15, 6: 15, 7: 15 },    // MaxAmmoLv3
  { 1: 300, 2: 300, 3: 90, 4: 30, 5: 20, 6: 20, 7: 20 },    // MaxAmmoLv4
];
const MAX_RATIONS_LV = [3, 6, 9, 18];                        // SetMaxAmmoVals ration caps
// WeaponGfxXY/ItemGfxXY odd-X rule (DrawRoomItems): weapons 1-4 are 32x16, everything else 16x16.
const itemIsWide = (id) => id >= HAND_GUN && id <= ROCKET_LAUNCHER;

let tickCounter = 0;   // free-running frame counter (TickCounter) — drives the red damage flash

// ---- Game state ------------------------------------------------------------
const snake = {
  x: SPAWN_X, y: SPAWN_Y, dir: 'down', state: 'idle', animTimer: WALK_LEAD, walkPhase: WALK_STANDING, punchTimer: 0, still: true, deepFrame: 0, deepSprite: null,
  life: SNAKE_MAX_LIFE, maxLife: SNAKE_MAX_LIFE, invulnTimer: 0,
  class: 0,                                        // Class (rank): 0..3 -> 1..4 stars; sets maxLife
  controlMod: CONTROL_NORMAL, anim: ANIM_NORMAL,   // PlayerControlMod / PlayerAnimation
};

// ---- Player inventory / selection (Weapons / Equipment arrays, Banks0123.asm; Enums.asm) ----
// The REAL inventory: Snake starts with NOTHING (the infiltration starts empty) and entries
// exist only once picked up (ChkTakeItem, logic/items.asm). The ROM fills the first empty slot
// (GetWeapon3 / AddItemInventory), so inventory order = pickup order — a JS Map's insertion
// order matches for free. Ammo/units are plain integers where the ROM stores BCD via `daa`. Same
// values for normal play, but it leaks at the edges (keycard ID display, cheat caps) — open bug
// #68, awaiting a call on whether to decode BCD at the edges or store units as BCD.
const HAND_GUN = 1, SUB_MACHINE_GUN = 2, GRENADE_LAUNCHER = 3, ROCKET_LAUNCHER = 4, SUPRESSOR = 8;
const SELECTED_BOX = 0x19, SELECTED_OXYGEN = 0x0A, SELECTED_RATION = 0x16;   // constants/Enums.asm
const SELECTED_GOGGLES = 4;   // the infrared goggles (Enums.asm:87) — reveal the laser beams
const SELECTED_ANTENNA = 8;   // Enums.asm:91 — the radio antenna (AddItemInventory3 forces a pending call)
const SELECTED_BINOCULARS = 0x09;   // Enums.asm:92 — the recon telescope (BinocularMode)
// Keycards (constants/Enums.asm): SELECTED_CARDn = 0x0D + n (CARD1=0x0E .. CARD8=0x15). A door's lock
// value L (2..9, from IdDoorsLogic & 0x1F) requires card (L-1), i.e. item id 0x0C + L (ChkCard1..8).
const cardItemForLock = (lock) => 0x0C + lock;            // lock 5 -> 0x11 (CARD4), lock 6 -> 0x12 (CARD5)
const SELECTED_CARD1 = 0x0E, SELECTED_CARD4 = 0x11, SELECTED_CARD5 = 0x12;
const weapons = new Map();        // Weapons array: weapon id (1..7) -> ammo
const items = new Map();          // Equipment array: SELECTED id (pickup id - 8) -> units
let invSuppressor = false;        // InvSupressor — the suppressor is a flag, not a weapon slot
let selectedWeapon = 0;           // SelectedWeapon (0 = unarmed)
let weaponInUse = 0;              // WeaponInUse, for the last bomb, mine or missile: it still hits when nothing is selected any more
let selectedItem = 0;             // SelectedItem (0 = none)

const ownedWeaponIds = () => [...weapons.keys()];          // pickup order (CompactWeapons)
const ownedItemIds = () => [0, ...items.keys()];           // none + owned (CompactEquipment)
const selectWeapon = (id) => { if (!equipRemoved && weapons.has(id)) selectedWeapon = id; };  // SelectWeapon (EquipRemoved -> 0)
const selectItem = (id) => { if (!equipRemoved && items.has(id)) selectedItem = id; };
const cycleItem = () => {
  if (equipRemoved) return;                       // captured: nothing selectable
  const list = ownedItemIds();
  selectedItem = list[(list.indexOf(selectedItem) + 1) % list.length];
};

// Can Snake occupy (x,y) when moving in `dir`? Test the two direction probes.
// `allowOff` lets probe pixels outside the room count as open (used only when
// stepping toward a connected edge, so Snake can reach and cross a doorway —
// in-room solids still block, so a wall beside the doorway is honored).
function blocked(x, y, dir, allowOff = false, probes = PROBES) {
  if (blockedShape(x, y, dir, allowOff, probes)) return true;
  // ChkPlayerColl's room-78 second pass: shape 2 as well, blocking if EITHER shape collides.
  // Only for the player's own shape-0 probe — callers passing an explicit shape opt out. (#49)
  if (currentRoom === ROOM_SECOND_SHAPE && probes === PROBES)
    return blockedShape(x, y, dir, allowOff, PROBES_SHAPE2);
  return false;
}
// ---- ONE derived collision map (#137) ---------------------------------------------------------
// The ROM keeps a single collision map and MUTATES it: DrawWall (drawdoors.asm:311) stamps a
// wall's tile block in, RestoreSavedTiles (erasedoor.asm:399) writes the saved background back, and
// "does this pixel block?" is one lookup. The port used to layer four override predicates over an
// immutable room map — closedWallSolid, closedDoorBlocking, doorBlockRect, inOpenDoor — checked in
// a particular order, and every bug in this area was two of them disagreeing:
//   * the per-cell wall mask went into closedWallSolid while normalControl consulted
//     closedDoorBlocking FIRST -> room 59's lane stayed sealed while every static check passed;
//   * inOpenDoor blanket-opened a broken wall's whole rect -> Snake walked into the stubs the ROM
//     leaves standing above and below the hole.
// So do what the ROM does. `effSolid` is the room's solid map with the doors' current state stamped
// into it, and blocked() is a single lookup against it. `inOpenDoor` and `closedWallSolid` are gone.
//
// The closed doorways are in it too (DrawDoors writes DoorClosedTiles), so a door stops him like any other tile;
// that it OPENS is decided by where he stands (chkDoors), not by what he pushes against.
let effSolid = null;          // Uint8Array, or null before the first build
let effTiles = null;          // the tile numbers that go with it: a door that opened has tiles 1 (an exit), a closed one tiles 2
let effSolidSrc = null;       // the collision object it was derived from (staleness guard)
// Drop the derived map so the next read rebuilds it. Call this after mutating the ROOM's own solid
// array in place — the staleness guard below only notices when the collision OBJECT is swapped
// (which is the normal path: one object per room, replaced on entry). Mirroring the ROM's single
// mutable map buys one lookup per probe at the cost of this one rule.
function invalidateCollision() { effSolid = null; effSolidSrc = null; }
// Rebuild from the room map + every door's CURRENT state. Cheap (a copy plus a few tile rects), and
// called whenever that state can change: buildDoors, openDoor, and a door finishing its animation.
function rebuildCollision() {
  const c = assets.collision;
  if (!c || !c.solid) { effSolid = null; effSolidSrc = null; return; }
  effSolid = Uint8Array.from(c.solid);          // never mutate the room's own map (it is shared)
  effTiles = c.tiles ? Array.from(c.tiles) : null;
  effSolidSrc = c;
  const stamp = (r, v) => {
    for (let ty = r.y >> 3; ty <= (r.y + r.h - 1) >> 3; ty++)
      for (let tx = r.x >> 3; tx <= (r.x + r.w - 1) >> 3; tx++)
        if (tx >= 0 && ty >= 0 && tx < c.width && ty < c.height) {
          effSolid[ty * c.width + tx] = v;
          if (effTiles) effTiles[ty * c.width + tx] = v ? 2 : 1;         // DoorClosedTiles / DoorOpenTiles
        }
  };
  if (hindD && currentRoom === 50)              // ChkDrawHindD: his tiles are part of the room while he is there
    HIND_SOLID.forEach((row, ty) => { for (let k = 0; k < 16; k++) effSolid[ty * c.width + 8 + k] = +row[k]; });
  for (const d of activeDoors) {
    const wall = d.type >= 7 && d.type <= 19;
    if (wall) {
      // DrawWall: a CLOSED wall stamps its tile block, the free cells too (the edge of the wall of room 169). An OPEN (broken) one
      // stamps nothing — RestoreSavedTiles put the background back, and the background decides.
      if (d.open) continue;
      for (let ty = d.rect.y >> 3; ty <= (d.rect.y + d.rect.h - 1) >> 3; ty++)
        for (let tx = d.rect.x >> 3; tx <= (d.rect.x + d.rect.w - 1) >> 3; tx++) {
          if (tx < 0 || ty < 0 || tx >= c.width || ty >= c.height) continue;
          const v = wallCellSolid(d, tx * 8, ty * 8);
          if (v != null) effSolid[ty * c.width + tx] = v ? 1 : 0;
        }
    } else if (!d.open && d.type !== 6) {
      stamp(d.rect, 1);                      // DrawDoors: DoorClosedTiles
    } else if (d.open && !d.startedOpen && d.type !== 6) {
      // SetDoorOpen -> SetOpenDoorTiles (erasedoor.asm:428-524): a door opened DURING this visit clears
      // its block. One that was already open when the room was built is skipped by DrawDoors and has
      // no tiles touched, so the background decides: at the parked lorries only the 2-tile rear
      // opening is walkable, not the 4x4 block with the truck's side walls. (#138)
      stamp(d.rect, 0);
    }
  }
}
// Does the DERIVED map block this pixel? The single question the old four predicates were each
// answering a piece of. Use this rather than reasoning about doors — it is what movement reads.
// liveSolid(): the map itself, for everything else that looks tiles up (shots, dogs, a guard's sight). The ROM has one
// tile buffer, so an intact breakable wall stops a bullet and a broken one lets it through.
function liveSolid() {
  const c = assets.collision;
  if (!c || !c.solid) return null;
  if (effSolid === null || effSolidSrc !== c) rebuildCollision();
  return effSolid || c.solid;
}
function collisionSolidAt(px, py) {
  const c = assets.collision;
  if (!c || !c.solid) return true;
  if (effSolid === null || effSolidSrc !== c) rebuildCollision();
  const tx = px >> 3, ty = py >> 3;
  if (tx < 0 || ty < 0 || tx >= c.width || ty >= c.height) return true;
  return (effSolid || c.solid)[ty * c.width + tx] !== 0;
}
function blockedShape(x, y, dir, allowOff, probes) {
  const c = assets.collision;
  if (!c || !c.solid) return !allowOff;
  if (effSolid === null || effSolidSrc !== c) rebuildCollision();   // never read a stale map
  const map = effSolid || c.solid;
  for (const [oy, ox] of probes[dir]) {
    const px = Math.round(x + ox), py = Math.round(y + oy);
    const tx = px >> 3, ty = py >> 3;
    const off = tx < 0 || ty < 0 || tx >= c.width || ty >= c.height;
    if (off) { if (allowOff) continue; return true; }
    if (map[ty * c.width + tx] !== 0) return true;
  }
  return false;
}

const pointInRect = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

// Loud fallbacks for art the exporters have not produced yet (see 'Silent fallbacks' in CLAUDE.md).
let pellet4Warned = false;
function warnMissingPellet4() {
  if (pellet4Warned) return;
  pellet4Warned = true;
  try {
    console.warn(`[${APP_VERSION_FULL}] sgunner.json has no 'pellet4' cell — the Shotgunner blast's 4th frame ` +
      '(ShotGunShot4, 32x32) falls back to frame 3 (#142). Re-export the sprite sheet with MetalGearSpriteMover WebExporter.');
  } catch (e) {}
}
let gogglesDoorWarned = false;
function warnMissingGogglesDoor(name) {
  if (gogglesDoorWarned) return;
  gogglesDoorWarned = true;
  try {
    console.warn(`[${APP_VERSION_FULL}] door-gfx.json has no 'gogglesImg' for ${name} — doors/walls under the ` +
      'infrared goggles fall back to a CSS grayscale filter instead of RoomPalette10 (#141). Re-run the door export.');
  } catch (e) {}
}

const staleWallMaskWarned = new Set();
function warnStaleWallMask(type) {
  if (staleWallMaskWarned.has(type)) return;
  staleWallMaskWarned.add(type);
  try {
    console.warn(`[${APP_VERSION_FULL}] door-gfx.json has no "solid" mask for wall type ${type} — ` +
      'that asset is STALE. The whole wall block will block movement, which re-breaks the room-59 ' +
      'lane and the room-165 cell wall (#129/#130). Hard-refresh, or re-run ' +
      '`dotnet run --project Tools/RoomViewer -- --export-doors`.');
  } catch (e) {}
}
// Is this cell of a wall's tile block SOLID? Collision in the ROM is per TILE NUMBER
// (IdxColisTiles[tileset], one bit each) and these blocks deliberately mix solid tiles with
// walkable ones — 8 of the 13 wall types have at least one walkable cell, e.g. room 165's
// TilesWallPrison1 and room 59's TilesBasemWall59 are both 3 columns whose RIGHTMOST column
// (tiles 35h / 41h) is the lane the player stands in. rebuildCollision() stamps this into the
// derived map; closedDoorBlocking() uses it to tell "pushing the wall" from "standing in the lane".
function wallCellSolid(d, px, py) {
  const g = doorGfx[String(d.type)] || {}, mask = (g.byRoom && g.byRoom[currentRoom] || g).solid;
  // No mask -> fall back to whole-block-solid. That fallback is silent and looks EXACTLY like the
  // bug this replaced, so shout: door-gfx.json is cached separately from game.js, and a stale copy
  // re-breaks room 59 / room 165 on an otherwise current build.
  if (!mask) { warnStaleWallMask(d.type); return true; }
  const row = mask[(py >> 3) - (d.rect.y >> 3)];               // whole tiles: the block of room 172 starts at X 100
  return row ? row[(px >> 3) - (d.rect.x >> 3)] : undefined;    // undefined: not a part of the block
}

// Is Snake clear (no probe solid) at (x,y) in the active room, in every direction?
function freeAt(x, y) {
  return !['up', 'down', 'left', 'right'].some((d) => blocked(x, y, d));
}

// ---- Tile classification (room-tile-types) --------------------------------
// The room collision data carries a per-tile tile-number grid (`tiles`) alongside `solid`, so
// movement modes can recognise gameplay tiles. ROM tile constants (Banks0123.asm): ladder = 0x08;
// shallow water = 0x73-0x74 plus brick-in-water 0x6D; deep water = 0x75-0x76; shadow water
// 0x6F-0x72 is deep in the deep-water rooms, else shallow (RoomsWater = 70,73,74,77,78,105,106,
// 107,211,212; the deep ones are 105,106,211,212). Consumed by snake-ladders / snake-water.
const DEEP_WATER_ROOMS = new Set([105, 106, 211, 212]);
function tileAt(tx, ty) {
  const c = assets.collision;
  if (!c || !c.tiles || tx < 0 || ty < 0 || tx >= c.width || ty >= c.height) return -1;
  liveSolid();                                  // brings effTiles up to date
  return effTiles[ty * c.width + tx];
}
const isLadder = (tx, ty) => tileAt(tx, ty) === 0x08;
function isShallowWater(tx, ty) {
  const t = tileAt(tx, ty);
  if (t === 0x6D || t === 0x73 || t === 0x74) return true;
  if (t >= 0x6F && t <= 0x72) return !DEEP_WATER_ROOMS.has(currentRoom);   // shadow: shallow unless a deep room
  return false;
}
function isDeepWater(tx, ty) {
  const t = tileAt(tx, ty);
  if (t === 0x75 || t === 0x76) return true;
  if (t >= 0x6F && t <= 0x72) return DEEP_WATER_ROOMS.has(currentRoom);
  return false;
}
// RoomGfxSetIds (data/roomtileset.asm): each room's tileset id, nibble-packed two rooms per byte.
// GetNibbleRoom: even room = high nibble (byte>>4), odd room = low nibble (byte&0xF). Tileset 0 =
// Building — the only tileset whose tiles include the see-through handrails (ChkViewObstacles). (#101)
const ROOM_TILESET_IDS = [0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x22,0x22,0x20,0x02,0x22,0x52,0x22,0x11,0x11,0x11,0x11,0x11,0x11,0x11,0x11,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x22,0x22,0x21,0x11,0x11,0x11,0x11,0x11,0x10,0x00,0x00,0x01,0x11,0x11,0x12,0x60,0x10,0x41,0x11,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x44,0x34,0x44,0x11,0x10,0x04,0x44,0x44,0x44,0x11,0x10,0x33,0x30,0x00,0x00,0x00,0x00,0x00,0x00,0x33,0x33,0x33,0x33,0x33,0x37];
// InitRoom3-5 (Banks0123.asm:11900): a room change switches the screen off, loads tiles and sprites, draws the
// room and switches it on again. The game stands still meanwhile (InterruptTick skips the iteration, only
// UpdateSound runs). The code has no wait: the time is the Z80 at work, so it is MEASURED from a 50 Hz video of
// the original (548 room changes): 22 frames when LoadRoomTiles finds the tileset already loaded, else a fixed
// time per tileset (70/50/47/29/53/51/66 frames for 0-6). Times 60/50, rounded to whole iterations.
const ROOM_LOAD_SAME = 26, ROOM_LOAD_TILESET = [84, 60, 56, 34, 64, 62, 80];
let roomLoadTicks = 0;
function changeRoom(n) {
  const from = roomTileset(currentRoom);
  nextRoomTick = 1;                      // NextRoomLogic is the next iteration's work
  try { setRoom(n); } finally { nextRoomTick = 0; }
  roomLoadTicks = roomTileset(n) === from ? ROOM_LOAD_SAME : (ROOM_LOAD_TILESET[roomTileset(n)] || ROOM_LOAD_SAME);
}
const roomTileset = (n) => { const b = ROOM_TILESET_IDS[n >> 1] || 0; return (n & 1) ? (b & 0x0f) : (b >> 4); };

// Hard cut to the neighbor room and place Snake at the matching (mirrored) entry edge.
function transition(dir, neighborRoom) {
  // SetNextRoom (nextroom.asm:34-47): leaving the desert (room 103) WITHOUT the compass selected
  // and NOT heading south (DIR_DOWN) sends Snake straight back to 103 — "get lost in the desert".
  // (Room 103's left/right already self-loop to 103; this gates the up→208 exit to building 2.) (#32)
  if (currentRoom === 103 && selectedItem !== SELECTED_COMPASS && dir !== 'down') neighborRoom = 103;
  enterDir = DIR_TO_PD[dir] || 0;     // NextRoomDirect — for HideGuards (which guard to remove)
  changeRoom(neighborRoom);              // (buildGuard reads enterDir during setRoom)
  enterDir = 0;
  let x = snake.x, y = snake.y;
  if (dir === 'right') x = ENTRY_RIGHT_X;
  else if (dir === 'left')  x = ENTRY_LEFT_X;
  else if (dir === 'down')  y = ENTRY_DOWN_Y;
  else if (dir === 'up')    y = ENTRY_UP_Y;

  // SetRoomEntryXY sets the one coordinate and leaves the other, also when he then stands partly in a wall (room 52 to 35).
  snake.x = x; snake.y = y;
}

// ---- Doors -----------------------------------------------------------------
// PlayerDirection per facing (1=Up,2=Down,3=Left,4=Right); a door's render `type` equals the facing
// required to open it (ChkCard/ChkPunchDoor compare door type to PlayerDirection).
const DIR_TO_PD = { up: 1, down: 2, left: 3, right: 4 };

// ChkOpenDoor: may Snake open door `d` right now? Plain doors (lock 0) open on contact; keycard doors
// (lock 2..9) need the matching card selected AND Snake facing the door; lock 1 is the elevator pair
// (ChkElevatorDoor, logic/doors/opendoor.asm:51: type 5 — the floor room's door — opens pushing UP;
// its type-6 branch, pushing RIGHT, is dead code because those load open); other locks (punch/lorry/walls) aren't supported
// yet. No door opens while under the cardboard box (PlayerAnimation 7).
function canOpenDoor(d) {
  const lock = d.lock || 0;
  return doorLockAllows(d) && ((lock === 12 && currentRoom !== 73) || lock === 13 || lock === 14 || touchDoor(d));
}
function doorLockAllows(d) {
  if (snake.anim === ANIM_BOX) return false;
  // ChkDoors (enterdoor.asm:31-39): once Metal Gear is destroyed and the self-destruct is
  // running (MetalGear_KO), the CARD1 door 0x62 just before Metal Gear stays LOCKED — Snake
  // can't go back the way he came. Keyed on the door ID exactly like the ROM (cp 62h).
  if (destructionOn && d.id === 0x62) return false;
  const lock = d.lock || 0;
  if (lock === 0) return true;                                   // plain door
  if (lock === 1)                                                // ChkElevatorDoor
    return d.type === 5 ? snake.dir === 'up' : snake.dir === 'right';
  if (lock >= 2 && lock <= 9)                                    // keycard ChkCard1..8
    return selectedItem === cardItemForLock(lock) && d.type === DIR_TO_PD[snake.dir];
  if (lock === 12) {                          // ChkDesertDoorBuild2 (opendoor.asm:213-236)
    if (currentRoom === 73) return snake.dir === 'down';         // from inside: walk south
    if (doorBuild2Open) { doorBuild2Open = false; return true; } // the guards opened it
    return false;                             // (the uniform/desert-security event sets it)
  }
  if (lock === 13) {                          // ChkCompassDoor: Jennifer's radio event
    if (jeniOpenDoor) { jeniOpenDoor = false; return true; }
    return false;
  }
  if (lock === 14) {                          // ChkBigBossDoor: Metal Gear's destruction
    if (openBigBossDoor) { openBigBossDoor = false; return true; }   // (and the escape door)
    return false;
  }
  return false;       // punch locks (10/15) open from chkPunchOpenDoors; others unsupported
}
// One-shot door flags (cleared when consumed, like the ROM's xor a stores): the desert
// guards open building 2's entrance seeing the ENEMY UNIFORM (DoorBuild2LockedF), and
// Jennifer opens the compass room over the radio (JeniOpenDoorF).
let doorBuild2Open = false, jeniOpenDoor = false, openBigBossDoor = false;
// DoorOpenArray writes (0 = open): events that fling doors open PERMANENTLY by id —
// Metal Gear's death opens door 99 (+62h), Big Boss's death opens door 107 (+6Ah).
const openedDoorIds = new Set();
function forceOpenDoor(id) {
  openedDoorIds.add(id);                         // DoorOpenArray: for the next visits. In the room now, OpenBigBossDoor opens it (doorLockAllows).
}

// PunchWallDirs (logic/doors/opendoor.asm:380): the facing required to punch wall render
// type 7+ (index = type - 7); 1=Up 2=Down 3=Left 4=Right.
const PUNCH_WALL_DIRS = [2, 2, 3, 4, 3, 1, 2, 3, 4, 1, 4, 4, 1, 3];

// PlayBreakableSfx goes through SetSoundEntryChk — the "Chk" means an already-playing
// instance is NOT restarted. ChkPrisonWalls hits every punching frame, so without this the
// SFX would stack into a buzz; the ROM plays it once through per contact stretch.
let wallHitUntil = 0;
function playWallHit() {
  if (!audioCtx || !assets.wallHitBuf) return;
  if (audioCtx.currentTime < wallHitUntil) return;
  wallHitUntil = audioCtx.currentTime + assets.wallHitBuf.duration;
  playBuf(assets.wallHitBuf);
}

// ChkTouchDoor (logic/doors/opendoor.asm:402): the player is "at" a door when (PlayerY -
// openAreaY) < openNY and (PlayerX - openAreaX) < openNX (unsigned) — the per-type OPEN
// area from DoorOpenEnterDat (door-types.json, finally consumed at runtime).
function touchDoor(d) {
  const t = doorTypes[String(d.type)];
  if (!t) return pointInRect(d.rect, snake.x, snake.y);
  const dy = snake.y - (d.y + t.openOffY), dx = snake.x - (d.x + t.openOffX);
  return dy >= 0 && dy < t.openNY && dx >= 0 && dx < t.openNX;
}

// The punch-opened locks, checked every play frame like the ROM's ChkDoors (CommonLogic):
// lock 10 (ChkPunchDoor, opendoor.asm:143) opens on ONE punch facing the door (render type =
// direction); lock 15 (ChkPrisonWalls :286) needs the PunchWallDirs facing and decrements the
// wall's life per punching frame — SFX 0x0A per hit (PlayBreakableSfx) — opening at 0. Door
// ID 0x0C is Grey Fox's wall (PrisonWall2Life); everything else uses PrisonWall1Life. Both
// walls start at 0x28 (Banks0123.asm:11798).
function punchOpensDoor(d) {
  if (snake.controlMod !== CONTROL_PUNCH) return false;     // PlayerControlMod must be PUNCH (1)
  const lock = d.lock || 0;
  if (lock !== 10 && lock !== 11 && lock !== 15 && lock !== 16) return false;
  const need = lock === 10 || lock === 11 ? d.type : PUNCH_WALL_DIRS[d.type - 7];
  if (DIR_TO_PD[snake.dir] !== need || !touchDoor(d)) return false;
  if (lock === 10) return true;                          // ChkPunchDoor: ONE punch opens (-> freeze, #105)
  // ChkDoorLorry (only on the first iteration of the punch) / ChkPunchBaseWall: a punch only SOUNDS the wall;
  // these open by plastic bomb only (#103)
  if (lock === 11) { if (snake.punchTimer === PUNCH_TICKS) playWallHit(); return false; }
  if (lock === 16) { playWallHit(); return false; }
  if ((d.id === 0x0C ? --prisonWall2Life : --prisonWall1Life) <= 0) return true;
  playWallHit();                                         // SFX 0x0A: punching a breakable wall
  return false;
}

// Open SFX per render type (DoorOpenSfxs + InitOpenDoor, logic/doors/erasedoor.asm:65-88):
// types 1-4 play the door SFX 0x19, types 5/6 the ELEVATOR door SFX 0x1B, and every type
// >= 7 (the breakable/prison walls) plays "wall broken" 0x1E. Type 6 has no opening
// animation (EraseDoorDummy) and the walls erase by tile-restore — both open instantly.
// SetDoorOpen (erasedoor.asm): an opened door or broken wall is open for the rest of the game, seen from both rooms, except
// those with bits 7-6 of IdDoorsLogic = 01b (lifts, cells, the doors of rooms with a trap), which are closed in the next visit.
function keepDoorOpen(d) { if (!d.closes) openedDoorIds.add(d.id); }
function openDoor(d) {
  if (d.open || d.opening) return;       // don't replay on an opening/open door
  if (d.type >= 7) playBuf(assets.wallBrokenBuf);
  else if (d.type >= 5) playElevatorDoor();
  else playDoor();
  if (d.type === 6) { d.open = true; keepDoorOpen(d); rebuildCollision(); return; }
  d.opening = true;
  // Divergence: for type 12 the original's EraseDoorDummy never ends this mode, the game hangs (docs/faithfulness-divergences.md).
  d.openTotal = d.type >= 7 ? WALL_BREAK_TICKS : DOOR_OPEN_TICKS_BY_TYPE[d.type] || DOOR_OPEN_TICKS;
  d.openTimer = d.openTotal + DOOR_INIT_TICKS;
}
// GAME_MODE_OPEN_DOOR: the door he opens. (openTimer counts frames, an iteration is two.)
function updateDoors() {
  for (const d of activeDoors) {
    if (d.opening && (d.openTimer -= 2) <= 0) {        // openTimer counts frames
      d.opening = false; d.open = true; d.playerOpening = false; keepDoorOpen(d); d.erased = d.type < 6;          // black until the room is drawn again
      rebuildCollision();        // #137: it is passable now — restamp
    }
  }
}
// ChkDoors (logic/doors/enterdoor.asm), once per iteration after everything else has moved: the first closed door that
// may open here does, and the first open one he stands in takes him to its other side.
function chkDoors() {
  for (const d of activeDoors) {
    if (d.opening) continue;
    if (!d.open) {
      if (canOpenDoor(d) || bombOpensDoor(d) || punchOpensDoor(d)) { openDoor(d); d.playerOpening = d.opening; return; }   // -> GAME_MODE_OPEN_DOOR (#105)
      continue;
    }
    // ChkEnterDoor (enterdoor.asm:64-70): two "hidden" doors that are wired to room 204 in the
    // ROM data but explicitly NOT enterable (the disassembly's own "(?!)" doors) — 0x40 in room 6
    // and 0x6C in room 5. They start open, so Snake walks over them harmlessly; never teleport.
    if (d.id === 0x40 || d.id === 0x6C) continue;
    // ChkEnterDoor2 (enterdoor.asm:80-83): a broken wall INSIDE a room (the 0x20 logic bit; the
    // basement/building walls in rooms 58/60/63/100/108) opens a passage but does NOT teleport —
    // its destination is the same room. Let Snake walk through the opening without a room reload.
    if (d.type >= 7 && d.dest === currentRoom) continue;
    if (pointInRect(d.enterRect, snake.x, snake.y)) { pendingExit = null; enterDoor(d); return; }
  }
}
// PlayerInDoorDat (logic/nextroom.asm:463-481), copied verbatim: per door RENDER TYPE (1-19),
// how to center the player in the door — [offset Y, offset X, direction]. The offsets are
// 8-bit signed-by-wrap values (0xF8 = -8, 0xF6 = -10); direction 1=up 2=down 3=left 4=right.
const PLAYER_IN_DOOR_DAT = [
  [0x28, 0x0C, 2],
  [0xF8, 0x10, 1],
  [0x30, 0x10, 4],
  [0x30, 0xF6, 3],
  [0x28, 0x0C, 2],
  [0x00, 0x00, 0],
  [0x28, 0x10, 2],
  [0xF8, 0x10, 1],
  [0x30, 0x18, 4],
  [0x30, 0x10, 4],
  [0x30, 0xF6, 3],
  [0x28, 0x10, 2],
  [0xF8, 0x10, 1],
  [0x30, 0x18, 4],
  [0x30, 0xF8, 3],
  [0x30, 0xF6, 3],
  [0x30, 0xF6, 3],
  [0x30, 0xF6, 3],
  [0x30, 0x10, 2],
];
const PD_TO_DIR = [null, 'up', 'down', 'left', 'right'];   // PlayerDirection 1-4

// SetPlayerInDoor2..4 (logic/nextroom.asm:397-453): find the entered door ID in the destination
// room's DoorsList, then center the player on it — PlayerY/X = the door's draw YX plus the
// PlayerInDoorDat offsets for its render type (8-bit adds, so 0xF8 wraps to -8), and
// PlayerDirection comes from the same table entry. Exact and deterministic: no free-tile scan,
// no clamping — round trips land on identical pixels every time.
function enterDoor(d) {
  // The ROOF JUMP (ChkDoorDestination, nextroom.asm:106-118): room 117's edge door 0x91
  // (dest 204) is the fall — ChkParachute decides the brick-wall drift or the free fall.
  if (d.dest === 204 && currentRoom === 117) { startFall(3); return; }
  if (d.dest >= 240) { enterElevator(d.dest); return; }   // dest >= 0xF0 -> SetElevatorPosY path
  const enteredId = d.id;
  const cameFrom = currentRoom, fromElevator = currentRoom >= 240;
  const pose = playerSpriteKey();             // AnimatePlayer turns him in his first iteration inside
  changeRoom(d.dest);                         // rebuilds activeDoors for the destination
  if (fromElevator) snake.controlMod = CONTROL_NORMAL;    // SetPlayerInDoor: mode 0 on leaving an elevator
  // LocatePlayerEntry (nextroom.asm:307): IdDoorEnter 0x6B (door 107, the Big Boss room <-> escape
  // ladders) routes to SetLadderRoomEntry. Entering the ladder rooms (224-226) drops Snake into
  // ladder-walk mode (mode 6, X 0xD8, Y 0x9E, facing left) — NOT generic door centring; the reverse
  // (entering room 119) falls through to normal centring, matching SetLadderRoomEntry's Room==119 branch.
  if (LADDER_ROOMS.has(d.dest)) { enterLadderRoom(); return; }
  // SetPlayerInDoor2: between two rooms he keeps his control mode (a punch goes on in the next room). Only from the escape
  // ladders back to room 119 (SetLadderRoomEntry) and out of a lift he walks again.
  if (LADDER_ROOMS.has(cameFrom)) { snake.controlMod = CONTROL_NORMAL; snake.anim = ANIM_NORMAL; }
  const dest = activeDoors.find((x) => x.id === enteredId);
  if (!dest) {
    // Divergence: the ROM's door tables always pair up; missing data here is an export bug —
    // land in the room centre rather than off-screen.
    console.warn('No matching door id', enteredId, 'in room', d.dest, '— using room centre');
    snake.x = VIEW_W / 2; snake.y = VIEW_H / 2;
    return;
  }
  const [offY, offX, pd] = PLAYER_IN_DOOR_DAT[dest.type - 1] || [0, 0, 0];
  snake.y = (dest.y + offY) & 0xFF;
  snake.x = (dest.x + offX) & 0xFF;
  snake.entryPose = pose;
  if (PD_TO_DIR[pd]) snake.dir = PD_TO_DIR[pd];
}

// ---- Boot / title sequence (logic/konamilogo.asm + logic/mainmenu.asm) ----------------------
// GS_KonamiLogo: the Konami logo on WHITE, revealed one pixel line every TWO ROM iterations
// (DrawKonamiLogo — 49 lines), then a 0x20-iteration hold (WaitCounter). Then MenuLogoLogic:
// SFX 0x47, the METAL GEAR logo drawn at the MGLogoYpos steps one per iteration WITHOUT
// erasing (the ROM's smear trail), EraseLogoRests wipes and parks it (METAL (0x20,0x20),
// GEAR (0x88,0x28)), and after 12 more iterations txtPushSpace prints. ChkAnykeyStart
// (Banks0123.asm:10617): any key before the menu skips to the parked title (DrawMenuNow +
// SFX 0x4A); on the menu only Fire 1/Fire 2 (Space/M) starts the game.
const KONAMI_LINES = 49;                 // DrawKonamiLogo line counter (0x31)
const KONAMI_XY = { x: 0x28, y: 0x40 };  // the logo buffer/screen position (FillRect 2840h)
const MG_LOGO_YPOS = [0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xA0, 0xB0, 0xC0]; // MGLogoYpos

// The swoop intentionally accumulates on an offscreen surface — the ROM never erases between
// scroll steps, leaving the trail. (Created lazily; absent in the headless harness.)
function titleSurface() {
  if (titleCtx) return titleCtx;
  try {
    titleCanvas = document.createElement('canvas');
    titleCanvas.width = VIEW_W;
    titleCanvas.height = VIEW_H + HUD_H;
    titleCtx = titleCanvas.getContext('2d');
  } catch (e) { titleCtx = null; }
  return titleCtx;
}
function titleClear() {
  const t = titleSurface();
  if (t) { t.fillStyle = '#000'; t.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H); }
}
function drawSwoopStep(cnt) {            // LogoScroll: METAL at (0x20,Y), GEAR 0x10 lower
  const t = titleSurface();
  if (!t) return;
  const y = MG_LOGO_YPOS[cnt - 1];
  if (metalImg) t.drawImage(metalImg, 0x20, y);
  // SetMetalGearLogo puts GEAR at Y 70h of page 1, and DrawMG_Logo copies 32 lines from 68h to Y+8: 8 empty lines, and the last 8 are cut off.
  if (gearImg) t.drawImage(gearImg, 0, 0, 72, 24, 0x88, y + 16, 72, 24);
}
function drawLogoParked() { drawSwoopStep(1); }   // EraseLogoRests draws at MGLogoYpos[0]

// The title is light work, so an iteration takes one tick (measured in a video of the original: PLAY START blinks 4 frames
// on, 4 off). Only LogoScroll takes two: it waits for the VDP to copy the first word before it can copy the second.
function titleTick() {
  if (titlePhase === 'swoop' && (tickCounter & 1) !== 0) return;
  switch (titlePhase) {
    case 'konami-reveal':                         // one line per two iterations
      // GS_KonamiLogo (Banks0123.asm:10104-10105) ends with `xor a / jp NextSubstatusT`, seeding
      // WaitCounter = 0; GS_LoadIntroGfx then does `dec (hl) / ret nz`, which WRAPS 0 -> 0FFh, so the
      // hold is 256 iterations, not 0x20. (Was 32 — the logo flashed by, #45.)
      if (++titleCnt >= KONAMI_LINES * 2) { titlePhase = 'konami-hold'; titleCnt = KONAMI_HOLD; }
      return;
    case 'konami-hold':                           // WaitCounter 0x20
      if (--titleCnt <= 0) {
        titlePhase = 'swoop'; titleCnt = 13;      // LogoSfx, then MenuCnt = 0x0C
        titleClear();
      }
      return;
    case 'swoop':                                 // LogoScroll: dec, draw at [cnt-1]
      if (--titleCnt <= 0) titlePhase = 'wipe';
      else if (titleCnt === 12) playBuf(assets.logoMoveBuf);      // LogoSfx: SFX 0x47 "Metal Gear logo moving"
      else drawSwoopStep(titleCnt);
      return;
    case 'wipe':                                  // EraseLogoRests: clear + park
      titleClear();
      drawLogoParked();
      titlePhase = 'text-wait'; titleCnt = 12;
      return;
    case 'text-wait':                             // PrintPushSpace waits MenuCnt then prints
      if (--titleCnt <= 0) titlePhase = 'ready';
      return;
    case 'ready':                                 // GS_WaitMenu: idle, then the attract demo
      if (++titleIdle >= DEMO_IDLE) titlePhase = 'demo';
      return;
    case 'demo':                                  // GS_DemoPlay: InitDemoMode takes an iteration
      startDemo(); return;
    case 'playstart':                             // GS_PlayStart: blink 0x50, then the intro
      if (--titleCnt <= 0) { titlePhase = null; startIntro(); }
      return;
  }
}

// GoToMenu + DrawMenuNow: any key during the boot skips straight to the finished title.
function titleSkip() {
  titleClear();
  drawLogoParked();
  titlePhase = 'ready';
  stopSfx();                                      // GoToMenu (Banks0123.asm:10652): SFX 0x28 = stop SFXs (#84)
  playBuf(assets.logoStopBuf);                    // SFX 0x4A "Metal Gear logo end"
}
// GS_PlayStart (Banks0123.asm:10270): pressing Fire on the title first blinks
// "  PLAY START" over the PUSH SPACE KEY line for 0x50 iterations (WaitCounter bit 2 =
// the draw/erase phase), with keys inert (ChkAnykeyStart only runs while GameStatus < 3);
// then GS_StartGame clears the screen and the intro scene begins.
function titleStartGame() { titlePhase = 'playstart'; titleCnt = 0x52; }      // the next iteration is GS_PlayStart3, which sets the 50h

// ---- Attract / demo mode (GS_DemoPlay, logic/gamedemo.asm) ---------------------------------
// When the title idles (~256 ROM iterations — GS_WaitMenu's WaitCounter wraps 0->0xFF), the game
// plays itself: SetupDemoPlay loads a room + Snake spot and DemoControler replays a recorded
// [holdTime, control] byte stream. Control bits (ReadControls): 1 Up · 2 Down · 4 Left · 8 Right ·
// 0x10 Fire (Space) · 0x20 Fire2 (M / punch). The ROM cycles gameplay1 / radio-tutorial /
// gameplay2 / tutorial; we replay the two GAMEPLAY demos (the self-playing attract) and alternate
// between them — the radio-tutorial scenes are a documented gap. Demo data verbatim from
// data DemoGameplay1/2 (non-Japanese). Divergence: a keypress aborts back to the title (the ROM
// ignores input until the demo's 0xFF terminator); the demo also ends if Snake dies.
const DEMO_GAMEPLAY1 = [
  0x23,8, 4,0, 2,2, 0xA8,0, 0x0B,2, 0x0C,8, 5,1, 0x10,0, 0x0E,4, 6,1, 0x14,4, 0x42,0,
  0x28,8, 0x0A,0, 0x49,4, 9,2, 0x4E,0, 2,0x20, 0x0A,0, 3,0x20, 0x0A,0, 0x10,0x20, 6,2,
  0x49,4, 0x42,1, 0xFF,
];
const DEMO_GAMEPLAY2 = [
  0x1F,0, 0x3A,2, 0x0D,8, 0x10,4, 0x5E,2, 0x1A,4, 0x10,1, 0x16,4, 0x1C,1, 0x1E,0, 5,2,
  0x18,0x12, 0x12,4, 2,8, 4,8, 1,0x10, 9,8, 0xFF,
];
// The ROM cycle (DemoPlayId 1,2,3,0): gameplay1, radio-tutorial, gameplay2, radio-tutorial.
// SetDemoPlay1/2: gameplay 1 = room 5 at (0x10,0x70); gameplay 2 = room 31 at (0x70,0x28) w/ handgun.
// SetTutorialDemo: the radio screen at Big Boss's frequency, the 12-LED climb, then tutorial text 36.
const DEMO_SCENES = [
  { data: DEMO_GAMEPLAY1, room: 5,  x: 0x10, y: 0x70, weapon: 0 },
  { tutorial: true },
  { data: DEMO_GAMEPLAY2, room: 31, x: 0x70, y: 0x28, weapon: HAND_GUN },
  { tutorial: true },
];
const DEMO_IDLE = 256;        // GS_WaitMenu idle iterations before GS_DemoPlay
let demoActive = false, demoSceneIdx = 0, demoData = null, demoPtr = 0, demoHold = 0, demoPrevCtrl = 0;
let demoTutorialCnt = 0;     // iterations left of a radio demo
let demoRoom = 0;             // the room of the last iteration
let demoMusic = false;        // SetDemoPlay3 pins AreaMusic 2Ch for the attract gameplay demo (#45)
let titleIdle = 0;            // idle counter while the title sits in the 'ready' phase

function applyDemoControl(ctrl) {
  held.clear();
  if (ctrl & 1) { held.add('dir:up'); pushRecency('up'); }
  if (ctrl & 2) { held.add('dir:down'); pushRecency('down'); }
  if (ctrl & 4) { held.add('dir:left'); pushRecency('left'); }
  if (ctrl & 8) { held.add('dir:right'); pushRecency('right'); }
  if (ctrl & 0x10) held.add('fire');
  const newly = ctrl & ~demoPrevCtrl;        // ControlsTrigger: bits newly pressed this iteration
  if (newly & 0x10) fireQueued = true;       // Fire edge
  if (newly & 0x20) punchQueued = true;      // Fire2 / punch edge
  // direction edges also steer a flying missile (#64) and drive ladder mount/dismount (#52)
  const edgeDir = (newly & 1) ? 'up' : (newly & 2) ? 'down' : (newly & 4) ? 'left'
                : (newly & 8) ? 'right' : null;
  if (edgeDir) { missileDirTrigger = edgeDir; ladderDirTrigger = edgeDir; }
  demoPrevCtrl = ctrl;
}
function demoControlTick() {                  // DemoControler — one ROM iteration of replay
  if (--demoHold > 0) { applyDemoControl(demoData[demoPtr]); return; }
  const hold = demoData[demoPtr + 1];
  if (hold === 0xFF || hold === undefined) { endDemo(); return; }   // 0xFF -> EndDemoMode
  demoHold = hold; demoPtr += 2;
  applyDemoControl(demoData[demoPtr]);
}
function startDemo() {
  const s = DEMO_SCENES[demoSceneIdx % DEMO_SCENES.length];
  demoActive = true;
  clearGameVars();
  weapons.clear(); items.clear(); selectedItem = 0; selectedWeapon = 0;      // (freshGame may hold what a dev option gave)
  held.clear(); fireQueued = false; punchQueued = false; missileDirTrigger = null; ladderDirTrigger = null;
  if (s.tutorial) { startTutorialDemo(); return; }          // SetTutorialDemo (radio)
  demoData = s.data; demoPtr = 1; demoHold = demoData[0]; demoPrevCtrl = 0;
  selectedWeapon = s.weapon || 0; if (s.weapon) weapons.set(s.weapon, 0);     // SetDemoPlay2 writes no units: the gun is empty
  items.set(SELECTED_CIGARETTES, 1); selectedItem = SELECTED_CIGARETTES;      // InitGame
  gameState = 'play';
  setRoom(s.room); demoRoom = s.room;
  // SetDemoPlay3 (logic/gamedemo.asm:92-101): the attract GAMEPLAY demo sets AreaMusic = 2Ch
  // (Theme of Tara) unless the F5 music-off flag is set. (The demo ran silent — #45.)
  demoMusic = true;
  stopAreaMusic();
  startAreaMusic();
  snake.x = s.x; snake.y = s.y; snake.dir = 'down';
  snake.controlMod = CONTROL_NORMAL; snake.anim = ANIM_NORMAL; snake.invulnTimer = 0;
  snake.state = 'idle';
  applyDemoControl(demoData[demoPtr]);
}
// SetTutorialDemo / GameDemoLogic (tutorial path): the radio screen tuned to Big Boss, the 12-LED
// RadioSignalUp climb, then the unskippable tutorial text 36; ends back at the title afterwards.
function startTutorialDemo() {
  gameState = 'radio';
  radioFreq = 0x85;                  // FREQ_BIGBOSS
  snake.life = 0x10;
  // DemoTutorial: 0,0 four times and 80h,0 are 4 x 256 + 128 iterations without a key. They end it, not the text.
  demoTutorialCnt = 4 * 256 + 128;
  radioState = 2; radioLedCnt = 0; radioLedDelay = 0x10;   // RadioSignalUp + RadioLedDelay
  stopAreaMusic(); playRadioNoise();
}
function demoTutorialTick() {         // GameDemoLogic tutorial: LED climb -> text 36 -> TutorialDummy
  if (radioState === 2) {            // RadioSignalUp: light the 12 LEDs
    if (--radioLedDelay > 0) return;
    radioLedDelay = 2;
    if (++radioLedCnt === 12) { radioState = 4; stopRadioNoise(); setText(36, 2); }  // unskippable tutorial text
  }
}
// EndDemoMode, or Snake dead: ResetGameStat, back to the Konami logo. `abort`: a key was pressed, GoToMenu.
function endDemo(abort) {
  demoTutorialCnt = 0;
  demoMusic = false;          // release the SetDemoPlay3 music override (#45)
  demoActive = false;
  demoSceneIdx = (demoSceneIdx + 1) % DEMO_SCENES.length;   // SetupDemoPlay cycles the scene
  held.clear(); fireQueued = false; punchQueued = false; missileDirTrigger = null; ladderDirTrigger = null;
  stopAreaMusic(); stopAlert(); stopBossMusic(); stopRadioNoise();
  alertMode = false; redAlertFlag = false;
  textBox = null;                                          // aborted mid-tutorial: drop text 36 (#10)
  resetGameStat();
  if (abort) titleSkip();
}
// ResetGameStat (Banks0123.asm:10227): GameStatus 0, the Konami logo again.
function resetGameStat() {
  gameState = 'title'; titlePhase = 'konami-reveal'; titleCnt = -1; titleIdle = 0;   // GS_InitKonamiLogo takes an iteration
  roomLoadTicks = 0;
}

// ---- The intro scene (IntroSceneLogic, logic/introscene.asm; init Banks0123.asm:8422) -------
// Starting the game plays the ROM's scripted infiltration in room 121 (the shore below
// room 0): Snake dives in from the right (deep water at (0xC0,0xB8), 1px speed), surfaces,
// dives again toward the wall, surfaces facing the shore — then the CALL sign rings, the
// transceiver opens, the 12 LEDs climb and Big Boss delivers text 2 ("OPERATION INTRUDE
// N313"); the radio closes, Snake swims to the fence (2px), climbs it (the ladder
// animation, the ROM's scripted Y snaps through the solid fence band) and hops down the
// far side (BounceOffsets). Control then passes to the player; the death checkpoint is
// this landing spot (ChkSaveGameStatus).
let introStatus = 0, introCnt = 0, introRadio = false;
let introCheckpoint = null;                     // { x, y } — set when the intro completes
const INTRO_BOUNCE = [2, 1, 0, -2, -2, -2, -3, -5, -7, -5, -3, -2];

function startIntro() {
  clearGameVars(); currentRoom = 121;           // InitGame: PreviousRoom = 121 too
  setRoom(121);
  snake.x = 0xC0; snake.y = 0xB8;               // PlayerXdec/Ydec init (:8430-8433)
  snake.dir = 'left'; snake.anim = ANIM_DEEP_WATER; snake.state = 'idle'; stopWalkAnim(0);
  snake.deepSprite = 'deepwater-1';             // InitPlayerVars: SnakeSprId = 25h
  snake.controlMod = CONTROL_NORMAL;
  // GS_StartGame: ClearScreen + InitGame — the music starts ("set Theme of Tara music",
  // Banks0123.asm:10305) while the screen is still BLACK; the shore appears only after
  // the screen-off tileset/room load. Status -1 is that time: 113 frames in a 50 Hz video, so 0x44 iterations.
  introStatus = -1; introCnt = 0x44; introRadio = false;
  // InitGame (Banks0123.asm:11775-11780): a fresh start carries CIGARETTES, selected
  // (Equipment slot 0 + SelectedItem + CigarsTaken/units 1). Dev-hook boots bypass this
  // like they bypass the whole intro.
  items.set(SELECTED_CIGARETTES, 1); setItemAsTaken(SELECTED_CIGARETTES + 8);
  selectedItem = SELECTED_CIGARETTES;
  gameState = 'intro';
  startAreaMusic();               // the game start brings up the area music (Theme of Tara)
}

// A scripted swim step (IntroSceneControls: the fed direction through the normal
// collision-checked movement).
function introMove(dir, px) {
  snake.dir = dir;
  const nx = snake.x + DELTA[dir].dx * px, ny = snake.y + DELTA[dir].dy * px;
  if (!blocked(nx, ny, dir)) { snake.x = nx; snake.y = ny; }
  snake.state = 'walk';
}
// SetPlayerSpr_ -> AnimatePlayer, at the end of every scene except the two that wait at the shore and at the radio (IntroScene5, 6),
// which only run it when they go on. Swimming, waves and climbing use one frame number and one counter.
function introTick() {
  const was = introStatus;
  introScene();
  if (was < 0 || ([4, 5, 6].includes(was) && was === introStatus)) return;
  if (snake.anim === ANIM_DEEP_WATER) { stepDeepWater(); snake.walkPhase = snake.deepFrame ? 0 : 1; return; }        // the ladder goes on with this frame number
  if (snake.anim === ANIM_WATER) snake.bob = (tickCounter & 16) !== 0 ? 1 : 0;       // SetSprWater
  else if (snake.anim === ANIM_LADDER) {                                            // SetSprLadder2: `ret nz`, so he keeps the pose he came with until the first change
    const frame = snake.walkPhase; if (was === 9) snake.entryPose = snake.cameWith;
    stepWalkAnim(); if (snake.walkPhase !== frame) snake.entryPose = null;
  }
  keepPose();
}
function introScene() {
  // The first keypress (the title's Space) only STARTS the async audio unlock — the music
  // buffer may decode a moment into the swim, so the early states retry until it plays.
  if (introStatus <= 3) startAreaMusic();
  switch (introStatus) {
    case -1:                                    // GS_StartGame's black beat (music playing)
      if (--introCnt <= 0) { introStatus = 0; introCnt = 0x40; }
      return;
    case 0:                                     // IntroScene1: dive left
      if (--introCnt <= 0) { snake.anim = ANIM_WATER; snake.dir = 'up'; snake.state = 'idle';
                             introCnt = 0x30; introStatus = 1; return; }
      introMove('left', 1);
      return;
    case 1:                                     // IntroScene2: float, then submerge
      if (--introCnt <= 0) { snake.anim = ANIM_DEEP_WATER; snake.dir = 'left';
                             introCnt = 0x50; introStatus = 2; }
      return;
    case 2:                                     // IntroScene3: dive left
      if (--introCnt <= 0) { introCnt = 0x20; introStatus = 3; return; }
      introMove('left', 1);
      return;
    case 3:                                     // IntroScene4: dive north, then emerge facing right
      if (--introCnt <= 0) { snake.anim = ANIM_WATER; snake.dir = 'right'; snake.state = 'idle';
                             introCnt = 0x40; introStatus = 4; return; }
      introMove('up', 1);
      return;
    case 4:                                     // IntroScene5: the incoming call mid-wait
      // DrawCallTimer (logic/hud.asm:39-45): the CALL blink + ring SFX run off TickCounter
      // (introTick is already on the iteration boundary).
      callTickCounter = tickCounter >> 1;
      if (radioCallFlag === 1 && (callTickCounter & 15) === 0) playCallRing();
      if (--introCnt <= 0) {                    // 5b: answer — the radio screen opens
        stopCallRing();
        stopAreaMusic();                        // IntroScene5b: 0x59 + RestoreSoundData —
        radioCallFlag = 2;                      // the music pauses for the radio noise
        introRadio = true;
        radioState = 2; radioLedCnt = 0; radioLedDelay = 0x10;
        playRadioNoise();
        introStatus = 5;
        return;
      }
      if (introCnt === 0x20) {                  // IntroScene5: flag + an IMMEDIATE first ring
        radioCallFlag = 1;                      // (`jp SetSoundEntry__` with 0x22) — the
        playCallRing();                         // DrawCallTimer cadence adds the re-rings
        callTickCounter = 8;                    // ...and DrawCallTimer has been already: the sign shows from the next iteration
      }
      return;
    case 5:                                     // IntroScene6: RadioSignalUp (iteration-paced)
      if (--radioLedDelay <= 0) {
        radioLedDelay = 2;
        if (++radioLedCnt === 12) introStatus = 6;
      }
      return;
    case 6:                                     // IntroScene7: the briefing
      stopRadioNoise();                         // SFX 0x5C mutes the noise for the text
      introStatus = 7;
      setText(2);                               // THIS IS BIG BOSS... OPERATION INTRUDE N313
      return;
    case 7:                                     // IntroScene8: exit the radio
      introRadio = false;
      radioState = 1; radioLedCnt = 0;
      startAreaMusic();                         // ExitRadio: RestoreSoundData resumes the music
      introCnt = 0x28; introStatus = 8;
      return;
    case 8:                                     // IntroScene9: swim right (speed now 0x200)
      if (--introCnt <= 0) { introCnt = 0x30; introStatus = 9; return; }
      introMove('right', 2);
      return;
    case 9:                                     // IntroScene10: swim up to the fence
      if (--introCnt <= 0) {                    // 10b: snap to the fence base, start climbing
        snake.y = 0x88;
        snake.anim = ANIM_LADDER; snake.dir = 'up'; snake.state = 'idle';
        introCnt = 0x1C; introStatus = 10;
        return;
      }
      introMove('up', 2);
      return;
    case 10:                                    // IntroScene11: climb (PlayerMovSpeed 0x0100 = 1px)
      if (--introCnt <= 0) {                    // 11b: over the top
        snake.y = 0x66;
        snake.anim = ANIM_NORMAL; snake.dir = 'up'; snake.state = 'idle';
        introCnt = 0x0C; introStatus = 11;
        return;
      }
      snake.dir = 'up';
      // IntroScene10b (logic/introscene.asm:288-292) sets PlayerMovSpeed via `ld h,1` on HL, i.e.
      // 0x0100 = 1.0 px per iteration. The old 1.5 cited an 0x0188 that does not exist. (#83)
      snake.y -= 1;
      snake.state = 'walk';
      return;
    case 11:                                    // IntroScene12: the landing hop
      if (--introCnt <= 0) { introStatus = 12; return; }
      if (introCnt & 1) snake.y += INTRO_BOUNCE[introCnt];
      snake.state = 'idle'; snake.dir = 'up';
      return;
    case 12:                                    // IntroScene13 + ChkSaveGameStatus: control mode 0,
      introCheckpoint = { x: snake.x, y: snake.y };   // the landing spot is the death checkpoint
      punchQueued = false; fireQueued = false;  // drop any latches pressed during the script
      gameState = 'play';
      chkSaveGameStatus(currentRoom);           // IntroScene13 calls ChkSaveGameStatus: the landing
      takePendingCheckpoint();                  // pair (room 121, previousRoom 0) arms + stores it
      return;
  }
}

function drawTitle() {
  if (titlePhase === 'konami-reveal' || titlePhase === 'konami-hold') {
    ctx.fillStyle = '#fff';                       // InitKonamiLogo: white backdrop
    ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);
    const lines = titlePhase === 'konami-hold' ? KONAMI_LINES
                                               : Math.max(0, Math.min(KONAMI_LINES, titleCnt >> 1));
    if (konamiLogoImg && lines > 0)
      ctx.drawImage(konamiLogoImg, 0, 0, konamiLogoImg.width, lines,
                    KONAMI_XY.x, KONAMI_XY.y, konamiLogoImg.width, lines);
    return;
  }
  ctx.fillStyle = '#000';                         // LoadIntroGfx: black backdrop
  ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);
  if (titleCanvas) ctx.drawImage(titleCanvas, 0, 0);
  if (titlePhase === 'ready' || titlePhase === 'demo') {     // txtPushSpace (logic/mainmenu.asm:170)
    drawText(String.fromCharCode(0x3A), 0x4E, 0x60);   // the (C) glyph
    drawText('KONAMI 1987', 0x58, 0x60);
    drawText('PUSH SPACE KEY', 0x48, 0x88);
  } else if (titlePhase === 'playstart') {        // GS_PlayStart: txtPlayStart "  PLAY START"
    drawText(String.fromCharCode(0x3A), 0x4E, 0x60);   // at (0x48,0x88), replacing PUSH SPACE
    drawText('KONAMI 1987', 0x58, 0x60);               // KEY; visible while bit 2 is clear
    if (titleCnt >= 0x50) drawText('PUSH SPACE KEY', 0x48, 0x88);                   // nothing is drawn yet
    else if ((titleCnt & 4) === 0) drawText('PLAY START', 0x58, 0x88);
  }
}

// PrintGameOver (Banks0123.asm:10458): ClearScreen + GAME OVER / CONTINUE F5. The ROM coords are
// txtGameOver (0x58,0x58) and txtContinue (0x50,0x70) (data/hudstartendtexts.asm). "CONTINUE F5"
// is erased (ChkContinueKey) once F5 arms the continue. (#35)
function drawGameOver() {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);
  drawText('GAME  OVER', 0x58, 0x58);
  if (!continueArmed) drawText('CONTINUE  F5', 0x50, 0x70);
}

// ---- Laser beams (InitLaserRoom / ChkTouchLaser / DrawLaserBeams / DrawMovingLasers) --------
// Rooms 24/25/72 carry beam tables (LasersRoom*, data/laserconfig.asm). The beams are
// INVISIBLE unless the infrared goggles are the selected item (DrawLaserBeams,
// logic/drawlaserbeams.asm:8-14); crossing one — seen or unseen — raises the RED alert
// (SetAlertMode5 treats ID_LASER like cameras) and burns the room's beams away
// (TouchLaserAlarm + RemoveLaserBeans); none spawn during an alert (Banks0123.asm:5654).
// Axis semantics follow ChkTouchLaser's MATH (the asm comments are swapped): axis 0 = a
// column at X spanning Y+8..Y+8+len; axis 1 = a row at Y spanning X..X+len.

// InitLaserRoom (Banks0123.asm:5653): build the room's beams; none in alert mode.
function buildLasers(n) {
  const t = lasersData && lasersData[n];
  lasers = (!t || alertMode) ? [] : t.map((b) => ({ ...b }));
}

// ChkTouchLaser (logic/laserbeams.asm): ON beams only; the ROM's exact inequalities.
function chkTouchLasers() {
  for (const b of lasers) {
    if (!(b.on & 1)) continue;
    const half = b.len >> 1;
    const hit = b.axis === 0
      ? Math.abs(snake.x - b.x) < 4 && Math.abs(b.y + 8 + half - snake.y) < half
      : Math.abs(snake.y - b.y) < 4 && Math.abs(b.x + half - snake.x) < half;
    if (!hit) continue;
    alertMode = false;                 // SetAlertModeRespawn does not ask whether the alarm is on: new timer, new budget
    raiseAlarm(currentRoom, true, 0x5A);   // TouchLaserAlarm: `ld a,5Ah` -> RED alert music + reinforcements
    lasers = [];                       // RemoveLaserBeans dismisses all 16 places: the beams, and whoever came for an earlier alarm
    guards.length = 0; guard = null; bullets.length = 0;
    return;
  }
}

// DrawMovingLasers (Banks0123.asm:5785): room 72 ONLY, goggles selected ONLY — the cycle
// itself pauses when not watching. 0xC0 iterations per step through the five LasersOnOff
// patterns; LaserRoomCnt persists across rooms (reset at game init, :11527).
function movingLasersTick() {
  if (currentRoom !== 72 || selectedItem !== SELECTED_GOGGLES) return;
  // The logic of every one of the ten beams: the timer goes 10 up per iteration, so the pattern changes 1.6 times a second.
  if (placeNow < 0) { const n = lasers.length; try { for (placeNow = 0; placeNow < n; placeNow++) movingLasersTick(); } finally { placeNow = -1; } return; }
  if (placeNow >= lasers.length || ++laserRoomTimer < 0xC0) return;
  laserRoomTimer = 0;
  laserRoomCnt = (laserRoomCnt + 1) % 5;
  const seq = lasersData && lasersData.seq && lasersData.seq[laserRoomCnt];
  if (seq) lasers.forEach((b, i) => { b.on = seq[i] || 0; });
}

// DrawLaserBeams: only while the goggles are selected and no alert (the same gate the ROM
// uses). The beam is the ROM's exact VDP LINE — 1px in the laser red (palette 8 = 70h/0),
// drawn from the beam's (X, Y) for `len` pixels (DrawLineVert/DrawLineHoriz: N = len-1, no
// offset — the +8 in ChkTouchLaser is the COLLISION band only, where PlayerY is the foot
// origin).
function drawLasers() {
  if (selectedItem !== SELECTED_GOGGLES || alertMode) return;
  ctx.fillStyle = '#ff0000';
  for (const b of lasers) {
    if (!(b.on & 1)) continue;
    if (b.axis === 0) ctx.fillRect(b.x, b.y, 1, b.len);
    else ctx.fillRect(b.x, b.y, b.len, 1);
  }
}

// ---- Cameras (InitCamera / CameraLogic / LaserCameraLogic — logic/actors/camera.asm) --------
// Surveillance cameras (ID_CAMERA, rooms 14/21/27/28/31/36): patrol their ROM path points,
// look through ChkSeePlayer from the lens offset (CameraDrawOffsets), and on sighting Snake
// flash red for 0x20 iterations while the RED alert rises (SetAlertMode5); during an alert
// they freeze (CamameraMove -> RenderCamera). Laser cameras (ID_CAMERA_LASER, rooms
// 111/115/118/149): ceiling-mounted, patrol on X, and when Snake passes underneath
// (PlayerY >= camY, |playerX - camX| <= 4) they stop and fire a laser shot straight down
// (SFX 4); while he stays within 0x60 they shadow his X (CameraChkContinue), else resume.
const CAMERA_DIRS = ['up', 'down', 'left', 'right'];          // BASE_SPR_ID 0-3
const CAMERA_EYE = [[-0x0C, 0], [0x2B, 0], [0, -0x11], [0, 0x10]];   // CameraDrawOffsets (dy,dx)

function buildCameras(n) {
  let list = (camerasData && camerasData[n]) || [];
  // InitCameraLaser (camera.asm:7-14): in room 118, once Metal Gear is destroyed (MetalGear_KO)
  // the laser cameras are DismissActor0'd — they don't re-init on re-entry and never fire again.
  if (n === 118 && mgDestroyed) list = list.filter((c) => !c.laser);
  cameras = list.map((c, i) => ({
    x: c.x, y: c.y, dir: c.dir, laser: c.laser, path: c.path,
    idx: i,                                        // IDX_SAME_ID - 1 (checkpoint table index)
    walk: camWalker(c), moving: true, wait: 0,     // InitCamera: Moving=1
    status: 0, flashCnt: 0, laserWait: 0,          // 0=move/scan, 1=flash, 2=frozen
    koLatch: false,                                // KO_POINTER_H: paused at a checkpoint
    // A wall camera is DESTRUCTIBLE (#135). idxActorLife: ID_CAMERA 5, ID_CAMERA_LASER 2.
    // ActorShapeProject: camera row 2 (+-8), laser camera row 0 (offY -16, distY 16, distX 8);
    // ActorShapeExpl is row 1 for both (+-20). Damage rows (weapondamage.asm, index id-1):
    // hand gun/SMG 0, grenade 5, rocket 10, plastic bomb 5, mine FF(none), missile 5 — so ONE
    // explosive destroys a camera and bullets never do. The laser cameras take 0 from every
    // weapon: they are killed only with Metal Gear (destroyMetalGear), never by the player.
    life: c.laser ? 2 : 5,
    ...shotBoxes(c.laser ? ID_CAMERA_LASER : ID_CAMERA),
    dmgTable: c.laser ? { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 }
                      : { 1: 0, 2: 0, 3: 5, 4: 10, 5: 5, 6: 0, 7: 5 },
  }));
  laserShots = [];
}

// The laser cameras' checkpoint Xs (the data tucked after LaserCameraShot9,
// camera.asm:400-403, indexed by IDX_SAME_ID): the camera pauses momentarily when its
// patrol crosses these columns while the player is near.
const LASER_CAM_CHECKPOINTS = [[0x10, 0x58], [0xC0, 0xF0]];

function cameraTick() {
  for (let i = cameras.length - 1; i >= 0; i--) {
    const c = cameras[i];
    if (!here(c)) continue;
    // KillActor -> ExplosionAnim (Banks0123.asm:13307), the kill logic IdsKillLogic assigns to
    // ID_CAMERA / ID_LAND_MINE / ID_CAMERA_LASER: SFX 0x16, then the small-explosion sprites for
    // 0x10 iterations (frame 1 while ANIM_CNT < 5, frame 2 while < 0x0A, frame 3 after) and
    // DismissActor at 0x10 — the camera is REMOVED, ending its patrol and its alarm trigger. (#135)
    if (c.dying != null) {
      if (++c.dying >= 0x10) cameras.splice(i, 1);    // DismissActor (laser cameras never get here —
                                                      //   every weapon does 0 damage to them)
      continue;
    }
    if (c.life != null && c.life <= 0) {
      c.dying = 0;
      playBuf(assets.guardDeadBuf);                   // SFX 0x16 (enemy dead)
      continue;
    }
    if (c.laser) { laserCameraTick(c); continue; }    // LaserCameraLogic has NO alert freeze
    if (c.status === 1) {                             // CamAlertAnim: 0x20 iterations of red
      if (--c.flashCnt <= 0) c.status = 2;            // then frozen (RenderCamera)
    } else if (c.status === 0) {
      if (alertMode) c.status = 2;                    // CamameraMove -> RenderCamera: a picture until the room is left
      else if (c.touched && swBoxOk()) {              // ChkSeePlayer's TOUCH_INFO bit-7 branch: the near-wall blind spot does not
        // apply to contact. GuardSetAlarm (chkdiscover.asm:50): the "!" beside the camera, the ROOM's alert level and
        // respawn timer. SEE_PLAYER_F stays clear, so no red flashing: the alarm freezes it in the next iteration.
        raiseAlarm(currentRoom, false, null, c);
        camPatrol(c);
      } else {
        const eye = CAMERA_EYE[c.dir];
        const seer = { x: c.x + eye[1], y: c.y + eye[0], dir: CAMERA_DIRS[c.dir], touched: false };
        if (camSees(seer)) {
          c.status = 1; c.flashCnt = 0x20;                     // stop + colour animation
          raiseAlarm(currentRoom, true, 0x28);                 // camera forces RED + 0x28 reinforcements (ChkViewObstacles)
        } else camPatrol(c);
      }
    }
  }
  laserShotsTick();
}

// CamMoveWait: along its path at 1px, with a stop of R / 2 iterations (SetCamRndWait) at every point.
function camWalker(c) { const w = { x: c.x, y: c.y, path: c.path.map((p) => [p.x, p.y]), target: 0, speed: 1 }; headForPoint(w); return w; }
function camPatrol(c) {
  const w = c.walk;
  if (!c.moving) {
    if (--c.wait > 0) return;
    c.moving = true; headForPoint(w);
  } else if (reachedPoint(w)) {
    nextPathPoint(w);
    c.moving = false; c.wait = rndByte() >> 1 || 1;
  }
  if (c.moving) moveActor(w);
  c.x = w.x; c.y = w.y;
}

// ChkSeePlayer from the camera lens — same rules, but a camera's horizontal sight band is the
// narrower 4 (ChkViewHorizontal's ID_CAMERA branch) and a camera can't be touched.
function camSees(seer) {
  if (!losGates()) return false;
  return losDirectional(seer, LOS_BAND_LR_CAM);
}

// LaserCameraMove / LaserCameraShot (camera.asm:265-395).
function laserCameraTick(c) {
  const w = c.walk;
  const chkShot = () => {                             // LaserCamChkShot
    if (snake.y < c.y || snake.x - 4 >= c.x || snake.x + 4 < c.x) return false;
    c.status = 1; c.laserWait = 0x20; w.vx = 0;       // stop, and 20h iterations to the next one
    fireLaserShot(c);
    return true;
  };
  if (reachedPoint(w)) { [w.x, w.y] = w.path[w.target]; c.x = w.x; nextPathPoint(w); }     // ChkReachPoint: the laser cameras never wait at a point
  if (c.status === 0) chkShot();
  else if (c.laserWait > 0 && --c.laserWait > 0) { /* LaserCameraShot: it hangs where it fired */ }
  else if (chkShot()) { /* again */ }
  else if (Math.abs(snake.x - c.x) >= 0x60) { w.target = 0; headForPoint(w); c.status = 0; }   // InitCamera3: the path from the start
  else if (!c.koLatch && LASER_CAM_CHECKPOINTS[c.idx & 1].includes(c.x)) { c.koLatch = true; w.vx = 0; }   // KO_POINTER_H
  else if (snake.x === c.x) w.vx = 0;                 // CameraChkContinue: hold under the player
  else { w.vx = w.path[w.target][0] < c.x ? -1 : 1; c.koLatch = false; }   // on along its own path, not after Snake
  moveActor(w);
  c.x = w.x; c.y = w.y;
}

// InitLaserShot / LaserShotLogic (logic/actors/lasershot.asm): one 16px segment turns red per iteration, ten in all (three
// in room 111, whose lasers are shorter). Then, for ten more, one segment after the other goes dark and comes back. SFX 4.
function fireLaserShot(c) {
  const sh = { x: c.x, y: c.y, anim: 0 };
  if (!takeSlot(sh, ID_LASER_SHOT)) return;                    // ten sprites
  if (currentRoom === 111) sh.nspr = 3;                          // InitLaserShot gives seven of them back
  sh.max = currentRoom === 111 ? 3 : 10;
  laserShots.push(sh);
  playBuf(assets.laserBuf);
}
const laserSegments = (sh) => Array.from({ length: Math.min(sh.max, sh.anim) }, (_, i) => i).filter((i) => i !== sh.anim - 12);

function laserShotsTick() {
  for (const sh of laserShots) {
    if (here(sh) && ++sh.anim >= 22) sh.dead = true;                 // LaserIncrease 11 iterations, LaserDecrease 11
  }
  laserShots = laserShots.filter((sh) => !sh.dead);
}
// ChkLaserShot (logic/damagelaser.asm): |playerX - shotX| < 8, then the LaserLenghts span by ANIM_CNT
// (centre = shotY + half, half = table[anim-1] * 8; room 111 stops at 7).
function chkLaserShot(sh) {
  if (Math.abs(snake.x - sh.x) >= 8) return;
  const a = currentRoom === 111 && sh.anim >= 8 ? 7 : sh.anim;
  if (a === 0x0C || a === 0) return;                                 // `cp 0Ch / ret z`: one iteration without damage
  const half = (a > 0x0C ? 0x0C : LASER_LENGTHS[a - 1]) * 8;
  if (Math.abs(sh.y + half - snake.y) < half) damage(LASER_SHOT_DAMAGE);
}
// LaserLenghts (damagelaser.asm:72-83) is twelve bytes 1,1,2,3,4,5,6,7,8,9,0Ah,0Bh, indexed by
// (grown count - 1). Only indices 0..10 are reachable — index 11 needs a count of 12, which
// ChkLaserShot4 rejects first. The port stopped at 9, so a fully-grown beam reached 72px instead of
// the ROM's 80px. (#66)
const LASER_LENGTHS = [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0x0A, 0x0B];
const LASER_SHOT_DAMAGE = 0x10;   // ActorTouchDamage[ID_LASER_SHOT-1] (data/shapes.asm:39)

function drawCameras() {
  if (!cameraImg) return;
  for (const c of cameras) {
    if (!turn(c)) continue;
    // ExplosionAnim replaces the camera's sprite with the small explosion while it dies (#135).
    if (c.dying != null) {
      if (explosionSSheet) {
        const f = c.dying < 5 ? 0 : c.dying < 10 ? 1 : 2;   // cp 5 / cp 0Ah, then frame 3
        ctx.drawImage(explosionSSheet, f * 16, 0, 16, 16,
                      Math.floor(c.x - 8), Math.floor(c.y - 8), 16, 16);
      }
      continue;
    }
    // CamAlertAnim alternates the normal colour and red on bit 2 of the countdown.
    const red = c.status === 1 && (c.flashCnt & 4) !== 0;
    // RenderCamera (camera.asm:148/203): in alert mode a camera that is not flashing is redrawn as a
    // BACKGROUND tile at Y-8 and its sprites are hidden, so it does not get the sprite line.
    const tile = !c.laser && c.status === 2;
    ctx.drawImage(roomSheet(cameraImg), c.dir * 16, red ? 16 : 0, 16, 16,
                  Math.floor(c.x - 8), Math.floor(c.y - 8) - (tile ? SPRITE_LINE : 0), 16, 16);
  }
  ctx.fillStyle = '#ff0000';
  // SprLaser decodes to a 2px column through the sprite centre (rows of 0x01|0x80 — pixels
  // at cell x 7 and 8), one 16px-tall sprite per segment, centred on the camera's X.
  // The CameraLaser attr rows hang the segments at offY +8..+0x8F BELOW the shot actor —
  // the beam starts at the camera's BOTTOM EDGE, not its centre, and reaches at most
  // 0x8F+16 px down.
  for (const sh of laserShots) if (turn(sh))
    for (const i of laserSegments(sh)) ctx.fillRect(sh.x - 1, sh.y + 8 + (i === 9 ? 135 : i * 16), 2, 16);     // CameraLaser10: the last one is 8Fh down
}

// ---- The capture flow (GAME_MODE_CAPTURED — logic/common.asm:26 + logic/capturescene.asm) ---
// Once per game (EquipBagTaken), standing in room 8 at X 0xC0-0xD0 triggers the scripted
// scene: guard A appears beside Snake ("DON'T MOVE!", text 6, unskippable), guard B marches
// in fast and homes onto Snake's row ("YOU ARE CAPTURED", text 7), the music mutes, the
// screen fades to black (FadeOutLogic), and PutInPrison drops Snake in cell room 165 with
// his equipment flagged removed.

// The trigger (CommonLogic :26-47), checked in the play frame after the item pickups.
function chkCaptured() {
  if (equipBagTaken || currentRoom !== 8) return;
  if (snake.x < 0xC0 || snake.x >= 0xD0) return;
  gameState = 'capture';
  captureStatus = 0;
  captureTimer = 2;                                 // guard A's InitCaptureScene wait
  captureFade = 0;
  captureGuards = [];
}

// One scene iteration (CaptureSceneLogic + CaptureGuardsLogic merged, ROM-iteration paced).
function captureTick() {
  if ((tickCounter & 1) !== 0) return;
  const b = captureGuards[1];
  switch (captureStatus) {
    case 0:                                         // AddCaptureGuard: guard A beside Snake
      captureGuards.push({ x: 0xF0, y: snake.y, dir: 'left', walk: false, phase: 0 });
      captureStatus = 1;
      return;
    case 1:                                         // CaptureDelay then "DON'T MOVE!" + guard B
      if (--captureTimer > 0) return;
      setText(6, 2);                                // TEXT: DON'T MOVE! (SetTextUnskippable)
      captureGuards.push({                          // AddCaptureGuardB: below, or above past Y 0x98
        x: 0xF0, y: snake.y < 0x98 ? 0xB0 : 0x88, dir: 'left', walk: true, phase: 0,
      });
      captureStatus = 2;
      return;
    case 2:                                         // CaptureGuardBX: walk left fast to X 0xB8
      b.x -= 2;                                     // SetWalkSpeedFast
      animateCaptureGuard(b);
      if (b.x > 0xB8) return;
      b.x = 0xB8;
      b.dir = b.y === 0x88 ? 'down' : 'up';         // turn toward Snake's row
      captureStatus = 3;
      return;
    case 3:                                         // CaptureGuardBY: close onto Snake's (even) Y
      b.y += b.dir === 'down' ? 2 : -2;
      animateCaptureGuard(b);
      if (b.y !== (snake.y & 0xFE)) return;
      // SpriteId 0x0B = GuardRight (idxSprites, data/actorspriteattr.asm:148 — the
      // capturescene.asm comment says "left" but the table is authoritative): guard B
      // stops on Snake's LEFT (X 0xB8) and faces RIGHT, toward him.
      b.dir = 'right';
      b.walk = false;
      captureTimer = 2;
      captureStatus = 4;
      return;
    case 4:                                         // CaptureGuardBSpeak: "YOU ARE CAPTURED"
      if (--captureTimer > 0) return;
      setText(7, 2);
      captureTimer = 0x1E;
      captureStatus = 5;
      return;
    case 5:                                         // CaptureWaitText -> CaptureSetup
      if (--captureTimer > 0) return;
      // CaptureSetup (logic/capturescene.asm:38-49) queues MusicToSet = 5Ch — a music FADE, not a
      // stop — and leaves AlertMode alone; the alarm is cleared later, by PutInPrison. (The port
      // hard-stopped the alert track and the ring here. #86)
      fadeOutMusic();
      stopCallRing();                               // the ring is a separate SFX source, still cut
      captureTimer = 0x3C;
      captureStatus = 6;
      return;
    case 6:                                         // CaptureWait
      if (--captureTimer > 0) return;
      captureStatus = 7;
      return;
    case 7:                                         // CaptureFadeOut: 3-bit palette steps -> black.
      // FadeOutColors steps only when TickCounter & 3 == 0 (Banks0123.asm:11707-11709) —
      // one of every FOUR iterations, so the full fade takes ~28 iterations (~0.9s), not 7.
      if ((tickCounter & 7) !== 0) return;          // captureTick runs on even ticks: &7 = every 4th iteration
      if (++captureFade < 7) return;
      captureTimer = 0x10;
      captureStatus = 8;
      return;
    case 8:                                         // PutInPrison after the post-fade wait
      if (--captureTimer > 0) return;
      putInPrison();
      return;
  }
}
function animateCaptureGuard(g) {
  g.animTimer = (g.animTimer || 0) + 1;
  if (g.animTimer >= GUARD_CHASE_WALK_TICKS) { g.animTimer = 0; g.phase ^= 1; }   // fast walk
}

// PutInPrison (logic/capturescene.asm:87): equipment flagged removed (the ARRAYS keep their
// contents — the bag restores by clearing the flag), selections zeroed, alert killed, Snake
// at (0x80, 0x50) in cell room 165.
function putInPrison() {
  equipRemoved = true;
  selectedWeapon = 0;
  selectedItem = 0;
  alertMode = false; redAlertFlag = false; redAlertMusic = false; roomAlert = -1;
  stopAlert();
  captureGuards = [];
  captureFade = 0;
  changeRoom(165);
  snake.x = 0x80; snake.y = 0x50;
  snake.state = 'idle'; snake.controlMod = CONTROL_NORMAL;          // PutInPrison leaves PlayerDirection alone
  gameState = 'play';
}

// RecoverEquipment (logic/items.asm:295): the equipment bag (pickup 34, room 168) clears the
// flag, latches the scene off, and APPENDS THE TRANSMITTER — the bag is bugged: the alarm
// never ends while TransmiTaken is set (ChkAlarmEnd, Banks0123.asm:6636), until the player
// drops it from the equipment menu.
function recoverEquipment() {
  equipRemoved = false;
  equipBagTaken = true;
  items.set(SELECTED_TRANSMITTER, 1);               // AddTransmitter (1 unit)
  transmiTaken = true;
}

// Draw the scripted capture guards (guard sheet left/vertical frames) + the fade overlay.
function drawCaptureGuards() {
  if (!guardSheet || !guardAtlas) return;
  for (const g of captureGuards) {
    const key = g.walk ? (g.dir + (g.phase ? '-walk2' : '-walk1')) : (g.dir + '-idle');
    const f = guardAtlas.frames[key] || guardAtlas.frames['left-idle'];
    if (!f) continue;
    ctx.drawImage(activeGuardSheet || guardSheet, f.x, f.y, guardAtlas.frameWidth, guardAtlas.frameHeight,
                  Math.floor(g.x - guardAtlas.anchorX), Math.floor(g.y - guardAtlas.anchorY),
                  guardAtlas.frameWidth, guardAtlas.frameHeight);
  }
}
function drawCaptureFade() {
  if (captureFade <= 0) return;
  // FadeOutColors: red, green and blue of every colour one level (of 7) down, not below 0: max(c, k) - k.
  const k = Math.round(Math.min(7, captureFade) * 255 / 7);
  ctx.save();
  ctx.fillStyle = `rgb(${k},${k},${k})`;
  for (const op of ['lighten', 'difference']) { ctx.globalCompositeOperation = op; ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H); }
  ctx.restore();
}

// ---- Elevators (logic/nextroom.asm + logic/elevatorroom.asm + Banks0123.asm) ----------------
// A floor room reaches its elevator through a type-5 door (dest >= 0xF0); the elevator room's
// floor exits are invisible type-6 doors at X 0xE0 — paired by door ID (data/doors.asm; see
// docs/rom-data-formats.md "Elevators"). Riding: stand in the cabin, hold up/down.

// Entering an elevator room by door (SetDoorDestination -> SetElevatorPosY, logic/nextroom.asm:
// 152-193): the player parks at (0xD8, the entry floor's player Y) and the cabin at (0x70, the
// floor's elevator Y), from the elevator data for the room being left; movement limits load
// (GetElevatorRoomDat); then SetElevatorCtrl (:374): control mode 2, facing left.
function enterElevator(room) {
  const prev = currentRoom;
  changeRoom(room);
  const ed = elevatorsData ? elevatorsData[room] : null;
  const fl = ed ? ed.floors.find((f) => f.room === prev) : null;
  elevatorLimitUp = ed ? ed.up : 0x38;
  elevatorLimitDown = ed ? ed.down : 0xB8;
  elevatorY = fl ? fl.elevY : elevatorLimitDown;
  elevatorX = 0x70;
  snake.x = 0xD8;
  snake.y = fl ? fl.playerY : elevatorLimitDown - 4;
  snake.dir = 'left';
  snake.state = 'idle';
  snake.anim = ANIM_NORMAL;
  snake.controlMod = CONTROL_ELEVATOR;
}

// ElevatorCtrl (control mode 2, Banks0123.asm:8541): check the ride start, else walk
// horizontally only — left clamp at X 104 (ChkLimitXElevator :9448; the right side is
// intercepted by the type-6 floor doors at X 0xE0 — room 240 has no connections for the
// ROM's X>=244 ExitRoom, so the clamp at 243 stands in for that undefined exit).
function elevatorControl() {
  punchQueued = false; fireQueued = false;     // no punching/shooting in the elevator room
  chkCtrlElevator();
  if (gameState === 'elevator') { snake.state = 'idle'; return; }   // riding: stand still
  const dir = currentDir();
  if (dir !== 'left' && dir !== 'right') { snake.state = 'idle'; stopWalkAnim(); return; }
  snake.dir = dir;
  if (movePlayer(dir === 'right' ? SPEED : -SPEED, 0)) snake.x = Math.max(104, Math.min(243, snake.x));   // ChkPlayerColl (#150)
  snake.state = 'walk';
  stepWalkAnim();
}

// ChkCtrlElevator (Banks0123.asm:9082): standing inside the cabin (X < 0x78) and holding an
// allowed direction starts the ride toward that limit. Direction masks per room: 240-242 and
// >= 247 move both ways, 243-244 up only, 245-246 down only.
function chkCtrlElevator() {
  if (snake.x >= 0x78) return;
  let mask = 3;
  if (currentRoom >= 243 && currentRoom < 245) mask = 1;
  else if (currentRoom >= 245 && currentRoom < 247) mask = 2;
  const dir = currentDir();
  const up = dir === 'up' && (mask & 1) !== 0;
  const down = dir === 'down' && (mask & 2) !== 0;
  if (!up && !down) return;
  if (elevatorY === (up ? elevatorLimitUp : elevatorLimitDown)) return;   // already there
  elevatorDir = up ? 1 : 2;
  elevatorStatus = 0;
  gameState = 'elevator';                      // GAME_MODE_ELEVATOR (6)
}

// The moving elevator (GameMode 6 — ElevatorRoomLogic, logic/elevatorroom.asm), one step per
// ROM iteration: status 0 moves cabin + player 1px and checks the floor stops (Y 0x38/0x78/
// 0xB8; the express shafts skip stops while the direction stays held — the per-room quirks
// are ported verbatim) and the shaft ends (Y < 24 / >= 208); status 1 = floor reached
// (control returns, the held left/right becomes the facing); status 2 = exit into the next
// elevator room of the shaft.
function elevatorTick() {
  if ((tickCounter & 1) !== 0) return;         // ROM iteration boundary
  if (elevatorStatus === 1) {                  // floor reached
    gameState = 'play';
    // ElevatorRoomLogic (elevatorroom.asm:15-27): `and 0Ch / and 4 / ld a,3 / jr z / inc a` —
    // holding LEFT (bit 2 set) falls through to `inc a` and yields DIR_RIGHT(4); holding only
    // RIGHT takes the branch and yields DIR_LEFT(3). The facing is INVERTED, and with neither
    // held A stays 0 (no change). Left wins when both are held. (#85)
    if (held.has('dir:left')) snake.dir = 'right';
    else if (held.has('dir:right')) snake.dir = 'left';
    return;
  }
  if (elevatorStatus >= 2) { elevatorShaftExit(); return; }

  const up = elevatorDir === 1;
  elevatorY += up ? -1 : 1;
  snake.y += up ? -1 : 1;
  if (up ? elevatorY < 24 : elevatorY >= 208) { elevatorStatus = 2; return; }
  const heldDir = currentDir();
  if (up) {                                    // MoveElevator's up path
    if (currentRoom >= 248 && currentRoom <= 250 && heldDir === 'up') return;   // ChkDoNotStop
    if (elevatorY === 0x38) { elevatorStatus = 1; return; }
    if (currentRoom === 247 && heldDir === 'up') return;
    if (elevatorY === 0x78 || elevatorY === 0xB8) elevatorStatus = 1;
  } else {                                     // ElevatorDown
    if (currentRoom >= 247 && currentRoom <= 249 && heldDir === 'down') return; // ChkDoNotStop2
    if (elevatorY === 0xB8) { elevatorStatus = 1; return; }
    if (currentRoom === 250 && heldDir === 'up') return;          // ElevatorDown3 room 0xFA: `rra` tests the Up bit (#99)
    if (elevatorY === 0x78 || elevatorY === 0x38) elevatorStatus = 1;
  }
}

// Leaving the shaft (ElevatorNextRoom -> NextRoomLogic -> SetNextRoomElev, logic/nextroom.asm:
// 64-97): the connection in the ride direction is the next elevator room; arriving going UP
// parks the cabin at the bottom (0xD0), going DOWN at the top (0x18), player Y = cabin Y - 4,
// limits reloaded, and the ride continues. No cluster shaft spans rooms — if the neighbour
// isn't exported, stop in place instead of cutting to a missing room.
function elevatorShaftExit() {
  const c = connections[String(currentRoom)];
  const next = c ? c[elevatorDir === 1 ? 'up' : 'down'] : null;
  if (next == null || !rooms.has(next)) { elevatorStatus = 1; return; }
  changeRoom(next);
  const ed = elevatorsData ? elevatorsData[next] : null;
  elevatorLimitUp = ed ? ed.up : 0x38;
  elevatorLimitDown = ed ? ed.down : 0xB8;
  elevatorY = elevatorDir === 1 ? 0xD0 : 0x18;
  snake.y = elevatorY - 4;
  elevatorStatus = 0;
}

// Draw the cabin (SetElevatorSpr: 12 sprites anchored at ElevatorY/X) in elevator rooms.
function drawElevator() {
  if (!elevatorsData || !elevatorsData[currentRoom]) return;
  if (!elevatorImg || !elevatorMeta) return;
  ctx.drawImage(elevatorImg, elevatorX - elevatorMeta.anchorX, elevatorY - elevatorMeta.anchorY);
}

// ---- Incoming radio call (ChkIncomingCall, logic/incomingcall.asm) -------------------------
// The call life cycle, run from the play tick like PlayModeLogic (Banks0123.asm:12162) does.
// Verbatim port including the start-of-ring fall-through: when the pending countdown hits 0 the
// timer is set to 0x58 and the SAME iteration already decrements it, so the ring lasts 0x57.
//
// PACING — ROM iterations vs our 60Hz ticks: on the MSX, UpdateSound runs on EVERY 60Hz VDP
// interrupt, but the game logic (GameStatusLogic, which increments TickCounter) is SKIPPED
// while the previous iteration is still in progress (TickInProgress, Banks0123.asm:456-463).
// During gameplay an iteration spans two frames, so TickCounter-paced logic effectively runs
// at ~30Hz on real hardware while the SFX engine keeps true 60Hz time. This port ticks update()
// at a fixed 60Hz, so the call system advances on every OTHER tick (callTickCounter counts ROM
// iterations) — keeping the ROM's constants (32 pending, 0x58 ring, bit-3 blink, mod-16 SFX)
// at the cadence the player actually hears/sees: the 0.31s ring burst re-rings every ~0.53s
// with silence between ("ring… ring… ring…"), not a continuous beep.
//
// The ring SFX lives here rather than in the HUD draw: DrawCallTimer (logic/hud.asm:39-45)
// fires SFX 0x22 when TickCounter ≡ 0 (mod 16) — bit 3 clear (visible blink phase) and the low
// three bits zero — a pure function of the tick counter, moved off the render path so a frame
// that draws less often than it ticks misses no beat. Menus pause the tick, so the ring and
// cycle pause there exactly like the ROM (GameMode 2/3 never reaches PlayModeLogic).
function chkIncomingCall() {
  if ((tickCounter & 1) !== 0) return;            // ROM iteration boundary (every other 60Hz tick)
  callTickCounter = tickCounter >> 1;
  if (incomingCallTimer === 0) return;            // incoming call not in progress
  if (radioCallFlag === 2) return;                // stop incoming call
  if (radioCallFlag === 0) {                      // pending: delay before the call starts
    if (--incomingCallTimer !== 0) return;
    incomingCallTimer = 0x58;                     // set incoming call timer
    radioCallFlag = 1;                            // start incoming call (falls through)
  }
  if (--incomingCallTimer === 0) {                // ringing: decrement the call timer
    radioCallFlag = 2;                            // stop incoming call
    return;
  }
  if ((callTickCounter & 15) === 0) playCallRing();   // DrawCallTimer's SFX 0x22 cadence
}

// ---- Radio / transceiver (RadioLogic, GameMode 4 — Banks0123.asm:10675) ---------------------
// The five EquipRadioStatus states ported on the ROM-iteration pacing (see chkIncomingCall):
// DrawRadio (open), RadioIdle (tune / SEND / receive check), RadioSignalUp (12 LEDs),
// SetupRadioReply (the caller's text), RadioSignalOFF (reset to idle, auto-reply latched).

// The looping radio-noise ambience (SFX 0x50; SetSoundEntryChk 0x5C mutes it for texts).
function playRadioNoise() {
  stopRadioNoise();
  if (!audioCtx || !assets.radioNoiseBuf) return;
  radioNoiseSrc = audioCtx.createBufferSource();
  radioNoiseSrc.buffer = assets.radioNoiseBuf;
  radioNoiseSrc.loop = true;
  radioNoiseSrc.connect(audioOut());
  radioNoiseSrc.start();
}
function stopRadioNoise() {
  if (radioNoiseSrc) { try { radioNoiseSrc.stop(); } catch (e) {} radioNoiseSrc = null; }
}

// Open the transceiver (DrawRadio, Banks0123.asm:10695): STOPS the incoming call + ring
// (RadioCallFlag = 2 — answering silences the CALL sign), erases the radio variables
// (the RadioCmd..+0x10 block ldir, which re-arms auto-reply), noise ambience on.
function openRadio() {
  if (gameState !== 'play' || fkeysBlocked()) return;   // the ladder/elevator/204 room gate
  gameState = 'radio';
  stopCallRing();
  stopAreaMusic();                    // DrawRadio: 0x59 + RestoreSoundData (noise replaces music)
  radioCallFlag = 2;
  radioState = 1; radioCmd = 0; radioLedCnt = 0; radioLedDelay = 0;
  replyRequested = false; autoReplyDone = false; replyPerson = null;
  radioDirTrigger = null; radioUpTrigger = false;
  playRadioNoise();
  roomLoadTicks = SCREEN_LOAD_RADIO;
}
// ExitRadio → RenderScreen: back to play.
function closeRadio() {
  if (gameState === 'text') closeText(textBox);      // TextBoxLogic: F4 while someone speaks closes the window too
  stopRadioNoise();
  startAreaMusic();                   // ExitRadio: RestoreSoundData brings the music back
  gameState = 'play';
  renderScreen();
}

// One radio iteration: one tick (nothing else runs; measured: a lamp per 2 frames).
function radioTick() {
  if (demoActive) { demoTutorialTick(); return; }   // the attract radio-tutorial (scripted, no input)
  const up = radioUpTrigger; radioUpTrigger = false;
  const trig = radioDirTrigger; radioDirTrigger = null;
  switch (radioState) {
    case 1: {                                     // RadioIdle (Banks0123.asm:10742)
      // RadioIdle's first act: if RadioCmd != 0 (a SEND happened) re-fire SFX 0x50, the radio hum
      // — unless the ending is running. Without it a SEND that draws no reply left the radio
      // silent until you exited. (#77)
      if (radioCmd !== 0 && endingStatus === 0) playRadioNoise();
      if (up) {                                   // SetRadioSend: SEND + "your reply, please"
        radioCmd = 1;
        replyRequested = true;
        stopRadioNoise();                         // SFX 0x5C: mute radio noise
        setText(10);                              // THIS IS SOLID SNAKE... YOUR REPLY,PLEASE.
        return;
      }
      radioCmd = 0;
      chgRadioFreq(trig);
      chkRadioReceiv();
      return;
    }
    case 2: {                                     // RadioSignalUp: light the 12 LEDs
      if (--radioLedDelay > 0) return;
      radioLedDelay = 2;
      if (++radioLedCnt === 12) radioState = 3;
      return;
    }
    case 3:                                       // SetupRadioReply: show the caller's text
      radioState = 4;
      stopRadioNoise();
      setText(replyPerson ? replyPerson.textId : 0);
      return;
    case 4:                                       // RadioSignalOFF: reset, latch auto-reply
      replyRequested = false;
      radioLedCnt = 0;
      autoReplyDone = true;
      radioState = 1;
      radioCmd = 0;
      playRadioNoise();
      return;
  }
}

// ChgRadioFreq (Banks0123.asm:10906): left/right tune the BCD frequency ±1, clamped at
// 00/99. A TRIGGER moves immediately, clears the auto-reply latch (ChgRadioFreq2 — so
// retuning to the right frequency re-rings), and sets the hold delay to 8; a HELD direction
// repeats every 2 once the delay runs out (the hold path does NOT clear the latch).
function chgRadioFreq(trig) {
  let dir = null;
  if (trig === 'left' || trig === 'right') {
    // ChgRadioFreq2 (Banks0123.asm:10923-10929) clears AutoReplyDone AND the byte after it,
    // ReplyRequested (`ld (hl),0 / inc hl / ld (hl),0`) — so tuning away cancels a pending SEND
    // and the next contact needs its own SEND. (#76)
    autoReplyDone = false;
    replyRequested = false;
    controlHoldWait = 8;
    dir = trig;
  } else {
    const h = currentDir();
    if (h !== 'left' && h !== 'right') return;
    if (holdWait()) return;
    controlHoldWait = 2;
    dir = h;
  }
  const dec = (radioFreq >> 4) * 10 + (radioFreq & 15);      // BCD ± 1 with daa
  if (dir === 'right') { if (dec < 99) radioFreq = Math.floor((dec + 1) / 10) * 16 + (dec + 1) % 10; }
  else                 { if (dec > 0)  radioFreq = Math.floor((dec - 1) / 10) * 16 + (dec - 1) % 10; }
}

// ChkRadioReceiv (Banks0123.asm:10968): is someone on the selected frequency? Auto-reply
// entries answer at once (unless latched by AutoReplyDone); wait-call entries answer only
// after SEND (ReplyRequested). ChkRadioReply's gates — the antenna for MapZone >= 5,
// Schneider captured, Jennifer's rank/brother, the SwitchOffMSX / transmitter-bugged Big
// Boss overrides — reference systems outside this slice and pass for every exported room.
function chkRadioReceiv() {
  for (const p of radioPersons) {
    if (p.freq !== radioFreq) continue;
    if (!p.waitCall) {
      if (autoReplyDone) return;                  // latched until the frequency changes
    } else if (!replyRequested) continue;         // try another entry (ChkRadioReceiv3)
    const reply = radioReplyGate(p);
    if (reply == null) continue;                  // NoRadioReply: this contact won't answer now
    replyPerson = { freq: p.freq, textId: reply, waitCall: p.waitCall, autoTune: p.autoTune };
    radioState = 2;                               // radio signal up
    radioLedDelay = 0x10;                         // delay before the first LED
    return;
  }
}
// ChkRadioReply (Banks0123.asm): gate (and sometimes override) a contact's reply by game state.
// Big Boss (0x85 / building-2 0x13): after room 111 he orders "switch off your MSX" (text 136);
// else if Snake is bugged (the transmitter) he warns to check the equipment (text 50). Schneider
// (0x79 / 0x26) goes silent once captured. Jennifer (0x48) needs rank class >= 3. Returns the (maybe
// overridden) text id, or null for no reply. Divergences: the MapZone>=5 ANTENNA gate, Jennifer's
// dead-brother gate, and the Madnar/text-15 gate reference systems not modelled here (they pass).
// MapZone (SetRadioArea, Banks0123.asm:1060-1066): a per-room NIBBLE from idxMapZones
// (data/musicradioconfig.asm:58) — 126 bytes covering rooms 0..251, high nibble for an even room,
// low for an odd one, exactly like the tileset table. Four routines read it:
//   * ChkRadioCalls  (:1721)  — zone >= 5 needs the ANTENNA before a call may ring
//   * ChkRadioReply  (:11049) — zone >= 5 needs the antenna before anyone replies
//   * ChkReplyBigBoss4 (:11100) — zone == 4 (Building 1 basement) SUPPRESSES the bug warning (#78)
//   * SetAreaMusic5  (:1562)  — the carried transmitter does NOT re-raise the alert in zone 4 or
//                               zone >= 8 (the desert through building 3)
// (MapZone was previously unmodelled and every one of those gates simply passed.)
const MAP_ZONE_NIBBLES = [0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x11,0x11,0x11,0x11,0x11,0x11,0x22,0x22,0x22,0x22,0x22,0x22,0x33,0x33,0x33,0x33,0x33,0x33,0x33,0x44,0x44,0x44,0x44,0x44,0x00,0x00,0x00,0x55,0x55,0x55,0x55,0x56,0x66,0x66,0x66,0x66,0x77,0x77,0x78,0x88,0x88,0x88,0x88,0x55,0x55,0x55,0x99,0x9A,0xAA,0xAA,0xA3,0xAA,0x00,0x44,0x44,0x00,0x00,0x00,0x00,0x00,0x00,0x01,0x11,0x11,0x11,0x22,0x22,0x22,0x22,0x00,0x22,0x22,0x33,0x33,0x44,0x44,0x44,0x44,0x40,0x00,0x55,0x55,0x56,0x66,0x66,0x77,0x88,0x88,0x99,0xA1,0x88,0x60,0xA9,0x68,0x06,0x58,0x50,0x05,0x55,0x55,0x55,0x55,0x44,0x00,0xAA,0xA0,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00];
const mapZoneFor = (n) => {
  const b = MAP_ZONE_NIBBLES[n >> 1];
  return b == null ? 0 : ((n & 1) ? (b & 0x0F) : (b >> 4));
};
// AntennaTaken — the radio antenna in the inventory (SELECTED_ANTENNA, AddItemInventory3).
const antennaTaken = () => items.has(SELECTED_ANTENNA);
const FREQ_BIGBOSS = 0x85, FREQ_BIGBOSS_B2 = 0x13, FREQ_SCHNEIDER = 0x79, FREQ_SCHNEIDER_B2 = 0x26, FREQ_JENIFFER = 0x48;
// ChkRadioCalls (Banks0123.asm:1689-1743) decides whether the room's incoming call RINGS at all,
// and it looks only at the FIRST caller in the room's list (RadioPersonsDat): a captured Schneider
// never calls, and Jennifer needs Class 3 and a living brother. Without this the ring fired for
// contacts that could not answer — a phantom ring leading nowhere. (#43)
// Both of the ROM's other gates are modelled now: the MapZone >= 5 antenna requirement (#78,
// shipped in 0.9.0) and JennifBrotherDead (#134). This comment claimed neither existed long after
// the first one landed.
function incomingCallPossible(room) {
  const first = (radiocallsData && radiocallsData[room] && radiocallsData[room][0]) || null;
  if (!first) return true;
  const f = first.freq;
  if ((f === FREQ_SCHNEIDER || f === FREQ_SCHNEIDER_B2) && schneiderCaptured) return false;
  // `cp 3 / jr nz` — exactly Class 3. Class caps at 3 (IncClassLv `cp 3 / ret z`), so >= is the same.
  // ChkRadioCalls (Banks0123.asm:1705-1715): Jennifer needs Class 3 AND a LIVING brother — if he
  // is dead she never calls in again. (#134; the gate existed in the ROM read but had no flag.)
  if (f === FREQ_JENIFFER && (snake.class < 3 || jennifBrotherDead)) return false;
  // ChkRadioCalls3 (:1719-1726): from building 2 on (MapZone >= 5) you need the antenna to receive
  // incoming calls at all. Now modelled. (Was passing unconditionally.)
  if (mapZoneFor(room) >= 5 && !antennaTaken()) return false;
  return true;
}
function radioReplyGate(p) {
  const f = p.freq;
  // ChkRadioReply (:11048-11055): MapZone >= 5 -> nobody answers without the antenna.
  if (mapZoneFor(currentRoom) >= 5 && !antennaTaken()) return null;
  if (f === FREQ_BIGBOSS || f === FREQ_BIGBOSS_B2) {
    if (switchOffMsx) return 136;                 // ChkReplyBigBoss2: "Stop operation. Switch off your MSX"
    // ChkReplyBigBoss4 (:11095-11106): the bug warning is suppressed in MapZone 4, the Building 1
    // basement — `ld a,(MapZone) / cp 4 / jp z, ChkReplySchneider`. (#78)
    if (transmiTaken && mapZoneFor(currentRoom) !== 4) return 50;
    return p.textId;
  }
  if (f === FREQ_SCHNEIDER || f === FREQ_SCHNEIDER_B2) return schneiderCaptured ? null : p.textId;
  // ChkReplyJeniffer (Banks0123.asm:11135-11148): the same two conditions on the reply side —
  // "Jeniffer will not answer anymore if her brother is dead".
  if (f === FREQ_JENIFFER) return (snake.class >= 3 && !jennifBrotherDead) ? p.textId : null;
  return p.textId;
}

// ---- Global alarm (AlertMode), ported from logic/setalert.asm + chkdiscover.asm + checkweaponalert.asm
// + Banks0123.asm ChkAlarmEnd. The alarm is game-wide, not per-guard: raised by being seen
// (GuardSetAlarm) or by noise (an unsuppressed shot in a non-secure room, ChkAlertTrigger). A red alert
// (RedAlertRooms bit) arms reinforcements; the alarm ends via ChkAlarmEnd/StopAlert (alert room
// cleared/left, or an elevator) restoring patrol. Reinforcements are distinct actors, spawned by
// respawnTick() at the room's RespawnInfo locations — see #128. (The note that used to sit here,
// excusing a single reused guard, outlived the code that made it true. #133.)
const RED_ALERT_ROOMS = [1, 0x1C, 3, 0, 0xA3, 0x10, 0x58, 0, 4, 1, 0x9F, 0, 0, 8, 0, 1];  // chkdiscover.asm (128 bits)
const ROOM_SHOT_SECURE = new Set([                                                        // checkweaponalert.asm
  5, 6, 9, 10, 20, 29, 37, 50, 64, 65, 66, 67, 68, 71, 83, 102, 103, 110, 119, 120, 150, 193, 208, 209,
  54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 93, 94, 95, 96, 97, 98, 99, 100, 101, 111, 112, 113, 114, 115,
  116, 118, 123, 124, 125, 220, 221]);
const SLEEPY_AWAKE_TICKS = 0xC0;      // GuardSleeping: AwakeTime re-seeded when he wakes (192)
const SLEEPY_FIRST_AWAKE = [5, 0x40]; // InitGuard: AwakeTime on room entry, short/long picked by R bit 0
const SLEEPY_SLEEP_TICKS = 256;       // GuardSleeping: SleepingTime (ld (SleepingTime),0 -> 256)
const ZZZ_FRAMES = [0, 1, 2, 1];      // AnimZzzFrames cycle (the Zzz rising)
const ZZZ_ANIM_TICKS = 16;            // iterations per Zzz frame (AnimZzzSign mask 0x0F, SnoringSymbolLogic)
const ELEVATOR_ROOM = 240;            // ChkAlarmEnd: room >= 0xF0 (elevator) ends the alarm

// GuardSetAlarm bit read: room < 128 → RedAlertRooms bit (MSB-first within the byte); else low alert.
const redAlertBit = (room) => room < 128 && ((RED_ALERT_ROOMS[room >> 3] >> (7 - (room & 7))) & 1) === 1;

let alertMode = false;        // AlertMode — the game-wide alarm flag
let redAlertFlag = false;     // RedAlertFlag — high alert for the trigger room (RedAlertRooms): red sign + reinforcements
let redAlertMusic = false;    // SetAlertMode5: the distinct Red Alert TRACK — only a camera/laser trigger (#59)
let roomAlert = -1;           // RoomAlert — the room where the alarm was triggered

// Raise the global alarm (GuardSetAlarm → SetAlert → SetAlertMode). No-op if already up. Sets the
// alert level from RedAlertRooms, records the trigger room, plays the alert music, and pulls the
// current room's guard into the chase. Reinforcements (NumRespawnGuards, the RespawnInfo type and
// its two spawn points) are live in respawnTick() — this comment claimed they were "deferred" long
// after #128 implemented them.
function raiseAlarm(room, forceRed, respawnSeed, seer) {
  if (alertMode) return;
  alertMode = true;
  // RedAlertFlag (red SIGN + reinforcements) is set by a RedAlertRooms bit OR a camera/laser. The
  // distinct Red Alert MUSIC (SetAlertMode5, setalert.asm:52-64), though, plays ONLY for a camera/
  // laser trigger — a plain guard sighting in a red-alert room still plays the normal Alert track. (#59)
  redAlertFlag = !!forceRed || devForceRed || redAlertBit(room);
  redAlertMusic = !!forceRed || devForceRed || cameras.includes(seer);   // SetAlertMode: ID_CAMERA -> red alert music
  if (seer) setAlertSign(seer, redAlertFlag);        // GuardSetAlarm: the guard that saw or heard Snake
  roomAlert = room;
  numRespawnGuards = (room === 216) ? 0 : highestCardOwned() + 3;   // SetAlertMode2/3/4 (card-based)
  // AlertRespawnTimer seed (SetAlertModeRespawn). Each trigger SOURCE supplies its own ROM seed:
  // gunfire noise / laser = 0x5A, camera = 0x28, desert = 0x1E, elevator ceremony = 0x3C. A plain
  // guard SIGHTING passes none and uses GuardSetAlarm6: 0x1E in a red-alert room, else 0 (no
  // reinforcements). Previously every red alert was flattened to 0x28 and noise to 0 — issue #28.
  alertRespawnTimer = (respawnSeed != null) ? respawnSeed : (redAlertFlag ? 0x1E : 0);
  playAlert();                                        // SetAlertMode: alert music (0x32)
  // NOTE: do NOT alert a specific guard here. The seer is alerted at its own detection site, and every
  // other guard transitions via the `alertMode` branch in updateGuardOne. (Previously this alerted the
  // GLOBAL `guard` = guards[0], so when a NON-first guard spotted Snake the wrong guard reacted while the
  // seer kept patrolling — looking like it "jumped back" to an earlier spot. #110)
}

// ChkAlertTrigger: an unsuppressed shot raises the alarm unless the room is secure or the alarm is
// already up. (No isolated-room/binocular state here; IsolatedRoom is treated as none.)
function chkAlertTrigger() {
  // ChkAlertTrigger (checkweaponalert.asm): no alarm if IsolatedRoom==1 OR the room is in the
  // RoomShotSecure table (or the alarm is already up).
  if (alertMode || roomIsolated(currentRoom) || ROOM_SHOT_SECURE.has(currentRoom)) return;
  raiseAlarm(currentRoom, false, 0x5A);   // ChkAlertTrigger: `ld a,5Ah` -> reinforcements even in a normal room
}

// ChkAlarmEnd / StopAlert: clear the alarm when the alert room is cleared/left, or on entering an
// elevator — returning guards to patrol and stopping the music.
function chkAlarmEnd() {
  if (transmiTaken) return;     // ChkAlarmEnd :6636: the alarm NEVER ends while bugged
  if (!alertMode) return;
  if (currentRoom >= ELEVATOR_ROOM) { stopAlarm(); return; }   // elevator ends the alarm
  // ChkAlarmEnd: while reinforcements are armed (red/camera/roof alerts), the alarm PERSISTS — in
  // any room — until their kill budget (NumRespawnGuards) is spent; only then does respawning shut
  // off and the room/empty check below take over. A normal alert has no budget (timer 0) and ends
  // as soon as the trigger room is left or cleared.
  if (alertRespawnTimer > 0) {
    if (numRespawnGuards > 0) return;                          // budget remains -> the alarm holds
    alertRespawnTimer = 0; roomAlert = currentRoom;            // budget spent -> disable respawn, re-home
    return;
  }
  if (currentRoom !== roomAlert) { stopAlarm(); return; }      // left the trigger room (ChkAlarmEnd2)
  // ChkAlarmEnd2's room tests, in the ROM's order: room 216 counts ID_GUARD_REDALERT; any other
  // room from 188 on ends the alarm outright (TransformAlertGuard also refuses to re-ID there, so
  // there is nothing of the respawn type left to count).
  if (currentRoom !== 216 && currentRoom >= 188) { stopAlarm(); return; }
  // ChkAlarmEnd2 ends the alarm when CountEnemyType of the room's RespawnInfo id reaches 0 — i.e.
  // when no enemy of the room's alert/reinforcement type remains, NOT when every actor is dead.
  // TransformAlertGuard (Banks0123.asm:6726) re-IDs a patrolling guard to that respawn type the
  // INSTANT it alerts, so CountEnemyType then includes every alerted guard — not only the spawned
  // reinforcements (#110, #22). A room with no respawn entry has no respawn type, so fall back to "all guards cleared".
  // The id of a room without reinforcements is 0 in RespawnInfo, and that is what an empty place holds: there the alarm goes
  // on until all 16 places are empty (`cp 10h`), bullets and explosions too.
  const info = respawnData && respawnData[roomAlert];
  const remaining = currentRoom === 216 ? countRespawnType(ID_GUARD_REDALERT) : info ? countRespawnType(info.id) : roomActorLists().flat().length;
  if (remaining === 0) { stopAlarm(); return; }                // alert room cleared of its alert enemies
}

// RoomsNoAlert (Banks0123.asm:1756): rooms where the transmitter doesn't re-raise the alert.
const NO_ALERT_ROOMS = new Set([6, 9, 10, 20, 102, 103, 120, 173, 174, 175, 208, 209, 135, 199, 133, 129, 143]);

// StopAlert: clear all alarm state, stop the alert music, and drop the current guard back to patrol.
function stopAlarm() {
  alertMode = false; redAlertFlag = false; redAlertMusic = false; roomAlert = -1;
  alertRespawnTimer = 0; numRespawnGuards = 0;                 // disarm the reinforcements + budget
  if (gameState === 'binoculars') return;                      // SetAreaMusic2 returns at once: the alarm music goes on
  stopAlert();                                                 // stop the alert music
  startAreaMusic();                                            // the area music returns
  // The guards are not touched: whoever was transformed stays an alarm guard until the room is left.
}


// ---- Guard -----------------------------------------------------------------
// Build the active room's guards from actors.json (or none). State machine:
// 'patrol' (walks the path) -> 'alert' (saw Snake: stops, faces him). Orthogonal to state,
// a punch sets `stunnedCnt` > 0: the guard freezes (just bounces) until it counts back to 0,
// then resumes; `punchesCnt` accumulates and the 3rd punch kills him (guard -> null).
// Build the guard object for room n (or null), without touching the alarm — used by both the room
// change and a reinforcement respawn.
function makeGuard(g) {
  const m = {
    x: g.x, y: g.y, speed: g.speed || (SPEED / 2),  // patrol = ½ Snake (DirectionSpeeds ±1)
    // shooter faces the room interior; a sentinel starts on the first entry of its look list (SetSentinelLookDir)
    dir: g.shooter ? ((g.y & 0x80) ? 'up' : 'down') : g.lorryShooter ? 'down' : g.switch ? 'right'
       : (g.sentinel && g.dirs && g.dirs.length) ? ROM_DIR_NAMES[g.dirs[0]] : (g.dir || 'left'),
    isSwitch: !!g.switch, swStatus: 0, swWait: 0,          // room-16 GuardSwitchLogic state
    silState: 0, silWait: (rndByte() & 0x0F) + 1,                               // room-150 GuardSilencerLogic state
    vx: 0, vy: 0, anim: 0, spr: 0, waking: false,
    waitTimer: 0, lookPhase: 0, lookSaved: null,   // ChkWaitPathPoint stop + GuardPatrolTurn/Wait look-around (#39)
    path: (g.path && g.path.length ? g.path : [[g.x, g.y]]),
    target: 1, state: 'patrol', animTimer: 0, walkPhase: 0, stepping: true,
    // ACTOR.LIFE / ActorTouchDamage seeded per actor ID from the ROM tables (SetupActor; issue #48).
    // The id also decides who drops items, who can be punched and who counts for the reinforcement limit.
    id: g.id || ID_GUARD_SLOW,
    life: actorLife(g.id || ID_GUARD_SLOW),
    touchDmg: actorTouchDmg(g.id || ID_GUARD_SLOW),
    touched: false,                            // TOUCH_INFO bit 7 (set by chkTouchGuard each frame)
    stunnedCnt: 0, punchesCnt: 0,
    status: 'walk', counter: 0, moving: false, walkAwayDir: 'left',   // alert AI (guardalert.asm)
    // Sleepy guard (ChkSleepyGuard): cycles awake<->asleep on timers. Rooms 26/85/138 (InitGuard
    // sleepy-by-room) start AWAKE then doze (sleepAwake); room 140's ID_SLEEPING_SIGN guard starts asleep.
    sleepy: !!g.sleeping, asleep: !!g.sleeping && !g.sleepAwake,
    // SetSleepyFlag/InitGuard2 (Banks0123.asm:6828-6840): `ld a,r / and 1` -> 0 = 5, 1 = 40h. Only the
    // FIRST awake span; GuardSleeping seeds 0C0h for every later one.
    awakeTimer: g.sleepAwake ? SLEEPY_FIRST_AWAKE[rndByte() & 1] : SLEEPY_AWAKE_TICKS, sleepTimer: SLEEPY_SLEEP_TICKS, zzzFrame: -1, zzzTimer: rndByte() & 0x0F,     // ANIM_CNT = R; the first change shows frame 1 again
   
    alertSpawn: !!g.alert,                     // ID_GUARD_ALERT/REDALERT: born chasing
    redalert: g.id === ID_GUARD_REDALERT,      // ID_GUARD_REDALERT: keeps its distance + double-shoots
    silencer: !!g.silencer,                    // the room-150 suppressor counter
    // Sentinel (SentinelLogic): a STATIONARY guard cycling its look direction through a
    // per-actor list every SENTINEL_WAIT iterations; the alarm transforms it into a
    // normal chaser (TransformAlertGuard).
    sentinel: !!g.sentinel,
    sentinelDirs: g.dirs || null, sentinelIdx: 0, sentinelWait: sentinelRndWait(),
    // Lorry guard (rooms 5/7, guardlorry.asm) + lorry shooter (room 104, lorryshooter.asm). Both
    // start HIDDEN inside the lorry: the shooter on a random think timer, the guard on the 0x64
    // emerge timer (InitGuardLorry2's LORRY_TIMER).
    lorry: !!g.lorry, lorryIdx: g.lorryIdx != null ? g.lorryIdx : -1,
    lorryShooter: !!g.lorryShooter, lorryStat: 0,
    lorryWait: g.lorry ? (demoActive ? 0x64 : rndByte() | 0x80) : 1 + (rndByte() & 0x0F),
    lorryHidden: !!g.lorryShooter || !!g.lorry, lorrySpeedY: 0, lorryHomeY: g.y,
    // Ambush shooter (shooter.asm; rooms 88/90/91/206): strafe-and-pop-out, fires vertical bullets,
    // transforms into a chaser after 3 cycles / when the player closes in.
    shooter: !!g.shooter, shStat: 0, shWait: 1, shTransform: 3, shNextDir: null, shStartX: g.x,
  };
  // The ROM's GetPathPoint (Banks0123.asm:6956) sets the guard's FIRST destination to path point
  // 0 — it heads toward the first listed point, not the second. Starting at index 1 sent guards the
  // wrong way for one leg (e.g. the demo's room-1 guard doubled back, arriving late at the punch).
  m.target = 0;
  m.silHoriz = !!m.silencer && (m.y & 0x80) === 0;
  if (m.isSwitch) { m.moving = true; setDirSlow(m, 'right'); }
  else if (m.path.length > 1 && !m.lorry) headForPoint(m);
  m.moving = m.moving || m.silencer;
  // The sprite of the Init routines: InitGuardLorry 2, SetGuardSprId_ (room 150), the first frame of his direction, or standing
  if (m.lorry) m.spr = 2;
  else if (m.silencer) guardLook(m, m.silHoriz ? 'down' : m.x & 0x80 ? 'left' : 'right');
  else if (m.sentinel || m.shooter) guardLook(m);
  else if (m.lorryShooter) guardLook(m, 'down');
  else animateGuard(m);
  return m;
}

// Build the room's guards: a DEMO entry (room 0) stays a single guard; otherwise EVERY
// guard in the ROM's room actor list spawns (data/actorsinrooms.asm via actors.json) with
// his real patrol path — the EnemyList holds them all, like the ROM.
// The room's guard DEFINITIONS — pure (no globals touched, no enterAlert side effect). Shared by
// buildGuardRaw (play) and the binoculars peek (binocSnapshot). Returns null for room 3 (its
// elevator-ceremony pair are owned by elevRelief and are not normal patrols).
// SetDirToPoint (Banks0123.asm:6965-7005) — the ROM's "which way do I face to reach this point".
// It compares each axis independently and ORs the two results:
//   b = 0 if Y >= destY (up or level), 1 if Y < destY (down)
//   c = 0 if X == destX, 2 if X > destX (left), 3 if X < destX (right)
//   Direction = b | c
// Those values are 0-BASED here, not the DIR_UP=1..DIR_RIGHT=4 enum — ChangeGuardSprDir
// (logic/actors/guard.asm:7-17) does `SpriteId = Direction*2`, and idxSprites runs
// 0 GuardWalkUp1 / 2 GuardWalkDown1 / 4 GuardWalkLeft1 / 6 GuardWalkRight1. (The "1=Up, 2=Down..."
// comment on that store is inherited from the enum and does not describe this routine.)
// Because c is 2 or 3 whenever X differs, the X result dominates — and the OR yields a quirk:
// down+left = 1|2 = 3 = RIGHT. Reproduced deliberately. (#123)
const ROM_DIR_NAMES = ['up', 'down', 'left', 'right'];
function setDirToPoint(x, y, destX, destY) {
  const b = y < destY ? 1 : 0;
  const c = x === destX ? 0 : (x > destX ? 2 : 3);
  return ROM_DIR_NAMES[b | c];
}
// The ROM actor id of an exported guard (actorsinrooms.asm; export-actors.mjs keeps it as flags and a speed).
function guardIdOf(r) {
  if (r.silencer) return ID_GUARD_SILENCER;
  if (r.alert) return r.redalert ? ID_GUARD_REDALERT : ID_GUARD_ALERT;
  if (r.sentinel) return ID_SENTINEL;
  if (r.lorry) return ID_GUARD_EXIT_LORRY;
  if (r.lorryShooter) return ID_LORRY_SHOOTER;
  if (r.shooter) return ID_SHOOTER;
  if (r.switch) return ID_GUARD_SWITCH;
  return r.speed === 0.75 ? ID_GUARD_FAST : r.speed === 0.625 ? ID_GUARD_MEDIUM : ID_GUARD_SLOW;
}
function guardDefsFor(n) {
  const demo = guardsData[String(n)];
  if (demo) return [demo];
  if (n === 3) return null;
  const defs = [];
  if (actorsData && actorsData[n]) {
    for (const r of actorsData[n].guards) {
      const path = r.path ? r.path.map(([y, x]) => [x, y]) : null;   // ROM points are (Y, X)
      let dir = 'left';
      if (path && path.length > 0) {
        // GetPathPoint -> SetDirToPoint (Banks0123.asm:6956): the guard's INITIAL facing is set
        // from its spawn position toward path point 0 (the first destination) — NOT from p0->p1.
        // (A guard facing the wrong way on entry caused instant false alerts — issue #18.)
        let fromX = r.x, fromY = r.y, toX = path[0][0], toY = path[0][1];
        if (toX === fromX && toY === fromY && path.length > 1) {      // spawn == p0: use the next leg
          fromX = path[0][0]; fromY = path[0][1]; toX = path[1][0]; toY = path[1][1];
        }
        if (toX !== fromX || toY !== fromY) dir = setDirToPoint(fromX, fromY, toX, toY);
      }
      defs.push({
        x: r.x, y: r.y, dir,
        id: guardIdOf(r),
        // Guard variants: slow/silencer 0.5, medium 0.75, fast/alert 1.0 (per type);
        // ALERT/REDALERT types spawn already chasing; SILENCER guards feed the room-150
        // suppressor drop (DismissActor8); SENTINELS stand still cycling look dirs.
        // InitGuardLorry: everyone but the first in room 7 gets IdxGuardSpeed 8.
        speed: r.lorry && n === 7 && defs.length ? 0.75 * SPEED : r.speed != null ? r.speed * SPEED : (r.fast ? SPEED : SPEED / 2),
        path, alert: !!r.alert, silencer: !!r.silencer,
        sentinel: !!r.sentinel, dirs: r.dirs, sleeping: !!r.sleeping, sleepAwake: !!r.sleepAwake, switch: !!r.switch,
        lorry: !!r.lorry, lorryIdx: r.lorryIdx, lorryShooter: !!r.lorryShooter, shooter: !!r.shooter,
      });
    }
  }
  return defs;
}
function buildGuardRaw(n) {
  const defs = guardDefsFor(n);
  if (defs === null) { guards.length = 0; guard = null; return; }   // room 3: no normal patrols
  guards = defs.map(makeGuard);
  // InitGuardLorry -> ResetSpanwGuard (guardlorry.asm): building a lorry guard (room 5's one,
  // room 7's first two) resets its Guard1/2/3ExitedLorry flag to 0 — it starts inside again.
  for (const g of guards) if (g.lorry) setGuardExitedLorry(g.lorryIdx, false);
  for (const g of guards) if (g.alertSpawn) enterAlert(g);   // ID_GUARD_ALERT/REDALERT
  guard = guards[0] || null;
}

// ---- Alert reinforcements (ChkRespawnEnemy, Banks0123.asm:6559-6627) ----------------------
// While the alarm is up AND AlertRespawnTimer is armed (the RED alert and a CAMERA sighting
// arm it — the camera sets 0x28: "the surveillance centre alerts other guards"), the room's
// RespawnInfo entry spawns reinforcements: every elapsed timer a new alerted guard appears
// at one of the room's two packed spawn spots (TickCounter bit 0 picks), capped at 3 of the
// red-alert type (4 otherwise), never from room 188 on. The next timer is 0x14 + rnd&0xF.
let respawnData = null;          // respawn.json: room -> { id, locs: [[x,y],[x,y]] }
let alertRespawnTimer = 0;       // AlertRespawnTimer (0 = respawning disarmed)
// NumRespawnGuards (setalert.asm SetAlertMode2/3/4): the reinforcement KILL budget for this alert —
// the count of reinforcement-eligible enemies that must be killed before the alarm can end. Set at
// the alarm: 0 in room 216 (the 4th desert lorry — no respawn), else the highest keycard owned + 3.
let numRespawnGuards = 0;
function highestCardOwned() {     // SetAlertMode2: scan Card8..Card1 for the highest one taken
  for (let c = 8; c >= 1; c--) if (items.has(SELECTED_CARD1 + c - 1)) return c;
  return 0;
}
// RespawnInfo actor ids (constants/Enums.asm, via the InitActor dispatch): 10 = ID_GUARD_ALERT,
// 11 = ID_GUARD_REDALERT, 22 = ID_JETPACK. These are the only three the table uses.
const ID_GUARD_ALERT_R = 10, ID_GUARD_REDALERT_R = 11, ID_JETPACK_R = 22;
function countRespawnType(id) {
  return id === ID_JETPACK_R ? jetpacks.filter((j) => j.mode === 'fly' && j.dying == null).length   // only id 16h, not 14h / 15h
                             : guards.filter((g) => g.id === id).length;
}
function respawnTick() {
  if ((tickCounter & 1) !== 0) return;             // ROM iteration boundary
  if (!alertMode || alertRespawnTimer <= 0) return;
  if (--alertRespawnTimer > 0) return;
  alertRespawnTimer = 0x14 + ((rndByte() ^ romTicks()) & 0x0F);
  if (currentRoom >= 188) return;                  // "From this room on, there is no respawning"
  const info = respawnData && respawnData[currentRoom];
  if (!info) return;
  // ChkRespawnEnemy's cap is keyed on the RESPAWN ENEMY ID from RespawnInfo — `B = 3` for
  // ID_GUARD_REDALERT (11) and ID_JETPACK (22), `inc b` -> 4 for anything else — and it counts
  // `CountEnemyType(A)`: only actors OF THAT TYPE.
  // The port used to take the cap from redAlertFlag (the ROOM's RedAlertRooms bit, a different
  // thing — wrong in 29 of the 96 respawn rooms) and count `guards.length`, i.e. every guard
  // including ones still on patrol. Patrolling guards therefore ate the cap and far fewer
  // reinforcements arrived than the ROM sends.
  // TransformAlertGuard (Banks0123.asm:6726) re-IDs a guard to the respawn type the instant it
  // alerts, so the count includes them.
  const id = info.id;
  const cap = (id === ID_GUARD_REDALERT_R || id === ID_JETPACK_R) ? 3 : 4;
  // CountEnemyType (Banks0123.asm:7411) compares the FULL id byte, and KillActor sets bit 7 on a
  // killed actor's ID — so an actor that is mid-death-explosion is NOT counted and its slot frees
  // immediately, not 0x10 iterations later. (#136 added that explosion window for jetpacks.)
  const live = countRespawnType(id);
  if (live >= cap) return;
  const [x, y] = info.locs[tickCounter & 2 ? 1 : 0];
  if (id === ID_JETPACK_R) {
    // InitJetpack (logic/actors/jetpack.asm:143-153): the reinforcement in these seven rooms is a
    // FLYING jetpack trooper — Moving 1, facing left, COLLISION_CFG 2 (shots only, no body touch).
    const j = makeJetpack(x, y, 'fly', ID_JETPACK, { wait: 0x2D, dir: 'left' });
    if (!takeSlot(j, id)) return;
    jetpackMove(j); jetpacks.push(j);
    setRespawnTime();                              // the roof of building 2: a new timer and 10 more each time
  } else {
    const g = makeGuard({ x, y, dir: 'down', speed: SPEED, path: [[x, y]], id });   // life 2 (ALERT) or 4 (REDALERT)
    if (!takeSlot(g, id)) return;
    guards.push(g);
    enterAlert(g);                                 // reinforcements arrive chasing (red = stand-off)
    guard = guards[0] || null;
  }
  playBuf(assets.spawnBuf);                        // SFX 0x25
}

// Room-change build: clear in-flight bullets and build the guard. The alarm is NOT cleared here (it is
// game-wide; chkAlarmEnd ends it). If the alarm will persist in this room, the guard starts alerted —
// faithful to entering an alarmed room (guards aren't patrolling).
// HideGuards (logic/actors/hideguards.asm): in nine rooms, the guard sitting at the edge Snake
// enters through is REMOVED so the player doesn't materialise on an enemy. Keyed on the entry
// direction (enterDir) and/or the previous room; each entry returns the guard coord to cull
// ({axis, val, eq} — eq:false removes the guards that DON'T match, per ChkCoordN). From the ROM's
// per-room HideGuardRoom1/13/15/17/18/19/22/35/39 conditions.
const HIDE_GUARDS = {
  1:  (d) => ({ axis: 'y', val: d === 1 ? 0xB0 : 0x18, eq: true }),
  13: (d, p) => p === 137 ? { axis: 'x', val: 0x88, eq: true } : null,
  15: (d) => d === 4 ? { axis: 'x', val: 0x10, eq: true } : null,
  17: (d) => ({ axis: 'y', val: 0x30, eq: d !== 1 }),
  18: (d) => ({ axis: 'y', val: 0x13, eq: d !== 1 }),
  19: (d, p) => p === 141 ? { axis: 'y', val: 0x78, eq: true } : (d === 1 ? { axis: 'y', val: 0xA8, eq: true } : null),
  22: (d, p) => ({ axis: 'x', val: p === 20 ? 0x20 : 0xF0, eq: true }),
  35: (d, p) => p === 156 ? { axis: 'y', val: 0x28, eq: true } : (p === 0x21 ? { axis: 'x', val: 0x18, eq: true } : null),
  39: (d, p) => ({ axis: 'y', val: p === 242 ? 72 : 176, eq: true }),
};
function hideGuardsOnEntry(n) {
  const f = HIDE_GUARDS[n];
  if (!f) return;
  const spec = f(enterDir, previousRoom);
  if (!spec) return;
  guards = guards.filter((g) => {
    const c = spec.axis === 'x' ? g.x : g.y;
    return !(spec.eq ? c === spec.val : c !== spec.val);   // drop the matching guard(s)
  });
  guard = guards[0] || null;
}
function buildGuard(n) {
  bullets.length = 0;                     // room change clears any in-flight bullets
  // SetSprPal: recolour the guard sheet to this room's sprite palette (SpritesetRooms -> SprsetPal).
  const sheet = JETGUARD_SET_ROOMS.has(n) && guardJetSheet || guardSheet;
  activeGuardSheet = guardPalettes ? sheetFor(sheet, guardPalettes.rooms[n] || guardPalettes.fallback) : sheet;
  buildGuardRaw(n);
  hideGuardsOnEntry(n);                   // HideGuards: cull the entry-edge guard
}

// The guard is a ~16px-wide actor on the floor like Snake, so it reuses Snake's collision
// footprint. A chasing guard is blocked by solid tiles exactly as Snake is (open doorways pass).
const GUARD_PROBES = PROBES;

// ChkViewObstacles: walk the tiles from the seer toward Snake along the facing axis; an obstacle
// (a solid tile that isn't a see-through railing — only in the building/water tilesets) blocks LOS.
function losClear(g, s, dir) {
  const c = assets.collision;
  const seethrough = roomTileset(currentRoom) === 0;   // handrails see-through only in the Building tileset (#101)
  const gx = g.x >> 3, gy = g.y >> 3;
  const solid = liveSolid();
  const blockedTile = (i) => solid[i] !== 0 && !(seethrough && LOS_SEETHROUGH.has(c.tiles[i]));
  // ChkViewObstacles: as many tiles as whole times 8 pixels lie between them, at least 1, from the one he stands on.
  const sideways = dir === 'left' || dir === 'right';
  const step = dir === 'left' ? -1 : dir === 'right' ? 1 : dir === 'up' ? -c.width : c.width;
  let i = gy * c.width + gx, n = Math.abs(sideways ? Math.floor(g.x) - s.x : Math.floor(g.y) - s.y) >> 3 || 1;
  for (; n > 0; n--, i += step) if (blockedTile(i)) return false;
  return true;
}

// ChkSeePlayer pre-checks: Snake in deep water (the water-shadow frames) is never seen; Snake under
// the cardboard box is seen only while the box is MOVING (a still box hides him).
function losGates() {
  const s = snake;
  if (s.anim === ANIM_DEEP_WATER && s.deepSprite) return false;         // SnakeSprId 37 / 38
  if (s.anim === ANIM_BOX && (s.state !== 'walk' || s.stopped)) return false;      // PlayerSpeedY/X 0: also against a wall
  return true;
}
// ChkLook<dir> + ChkView<axis> + ChkViewObstacles: Snake must be on the FACING side and inside the
// perpendicular sight band, with a clear line of sight. The facing test mirrors the ROM's signed
// compare — up/left include the exactly-level case (ret c), down/right exclude it (ret nc).
function losDirectional(seer, lrBand) {
  const s = snake, dir = seer.dir;
  if (dir === 'up')        { if (s.y > seer.y  || Math.abs(s.x - seer.x) >= LOS_BAND_UD) return false; }
  else if (dir === 'down') { if (s.y <= seer.y || Math.abs(s.x - seer.x) >= LOS_BAND_UD) return false; }
  else if (dir === 'left') { if (s.x > seer.x  || Math.abs(s.y - seer.y) >= lrBand)      return false; }
  else                     { if (s.x <= seer.x || Math.abs(s.y - seer.y) >= lrBand)      return false; }
  return losClear(seer, s, dir);
}
// Faithful to chkdiscover.asm ChkSeePlayer: the gates, then ChkSeePlayer2 (a TOUCH discovers Snake
// regardless of facing), then the directional LOS (guard horizontal band = 6).
function guardSeesSnake(g = guard) {
  if (!losGates()) return false;
  if (g.touched) return true;                                    // ChkSeePlayer2: touch discovers
  return losDirectional(g, LOS_BAND_LR);
}

// ListenShotsChkTouch (chkdiscover.asm): the touch/noise discovery used by SLEEPING guards
// (GuardSleeping) and SENTINELS — independent of facing/LOS. Discovered if the guard is being
// touched, OR a player shot is currently EXPLODING (the ROM's status==1; our explosion frame is
// status 2) UNLESS the noise is a silenced handgun/SMG (the suppressor gate; loud weapons always
// carry). Plain unsuppressed gun-fire noise is handled separately by chkAlertTrigger on the shot.
const shotStatus = [0, 0, 0, 0, 0, 0];                         // PLAYER_SHOT.status of the six places, also after the shot is gone
const shotRomStatus = (s) => (s.type === GRENADE_LAUNCHER && s.status === 2 ? 1 : s.status || 0);
function listenShotsChkTouch(g) {
  if (g.touched) return true;                                  // ChkSeePlayer2 / touch
  if ((selectedWeapon === HAND_GUN || selectedWeapon === SUB_MACHINE_GUN) && invSuppressor) return false;
  // Status 1: a grenade all the time that it explodes (it has only two states), the others in the one iteration in which
  // the wall or the fuse sets them off. What explodes on an enemy or a mine is at 2 before anybody listens.
  // ROM quirk: the register that looks for an empty place (0) is also used for the status, so after a shot in flight an empty
  // place counts too, with the status that the shot in it had last.
  let a = 0;
  for (let slot = 0; slot < 6; slot++) {
    const s = playerShots.find((x) => (x.slot || 0) === slot);
    if (s) shotStatus[slot] = shotRomStatus(s);
    if ((s ? s.type || HAND_GUN : 0) === a) continue;
    a = (shotStatus[slot] - 1) & 0xFF;
    if (a === 0) return true;
  }
  return false;
}

// EnemiesLogic: while StunnedCnt > 0 the enemy is frozen and only does the little bounce
// (StunnedBounce), skipping all patrol/detection; at 0 it resumes normal logic.
function stunnedBounce(g) {
  if (g.stunnedCnt === 0x3F || g.stunnedCnt === 0x3D) g.y -= 4;
  else if (g.stunnedCnt === 0x3B || g.stunnedCnt === 0x39) g.y += 4;
}

// Guard1/2/3ExitedLorry (set by the lorry-ride guard logic, guardlorry.asm rooms 5/7): a lorry
// soldier is "out" (1) or "in" (0). Set by lorryGuardLogic (SetGuardExitsLorry on emerging,
// GuardEnterLorry2 on returning) and reset by buildGuardRaw (InitGuardLorry's ResetSpanwGuard). (#146)
let guardExitedLorry = [false, false, false];
// InitGuardAlert2/3 + ChkDismissGuard: when a guard in a lorry-interior room (127/131/132) would
// become an alert guard and its lorry soldier has already exited, it is dismissed (deduped) instead
// of spawning — but ONLY when the alarm isn't already up (InitGuardAlert checks AlertMode first).
function lorryGuardExitDismiss() {
  if (alertMode) return false;
  if (currentRoom === 127) return guardExitedLorry[0];
  if (currentRoom === 131) return guardExitedLorry[1];
  if (currentRoom === 132) return guardExitedLorry[2];
  return false;
}

// Enter the alert state once: play the alert music and flash the "!" icon briefly (the icon is
// a momentary discovery cue in the ROM, not a persistent badge).
// GuardSetAlarm4-7 (chkdiscover.asm:360-420): the "!" is a 16x16 BACKGROUND tile drawn once, beside the
// guard's head: X+8 (the ROM's own "(!?)": always to the right) and Y-24, both rounded down to 8, with
// Y >= BFh (wrapped) forced to 0. It stays there while he moves.
// There is only ONE sign (XY_AlertIcon / AlertIconTimer), drawn by the guard that RAISES the alarm:
// GuardSetAlarm returns at once if AlertMode is already set. Being a tile on a room-wide timer, it stays
// even if that guard is killed. Alarms from cameras, lasers and gunfire draw none.
let alertSign = null;         // { x, y, red, timer }
function setAlertSign(g, red) {
  const y = (Math.floor(g.y) - 24) & 0xF8;
  alertSign = { x: (Math.floor(g.x) + 8) & 0xF8, y: y >= 0xBF ? 0 : y, red, timer: ALERT_ICON_TICKS };
}
function chkEraseAlertSign() {                       // ChkEraseAlertSign (:12749), once per iteration
  if (alertSign && (tickCounter & 1) === 0 && --alertSign.timer <= 0) alertSign = null;
}
// TransformAlertGuard (Banks0123.asm:6726): the alarm turns a guard who is already in the room into the type that
// RespawnInfo gives for this room, ordinary or red. He keeps his life points, stands still for one iteration and then
// decides at once. TransformAlertGuard2 is the same with a given id (shooters: ALERT; silencer guards keep theirs).
// InitGuardAlert, and with it SetRespawnTime, is only for guards who START as alarm guards: see enterAlert.
function transformAlertGuard(g, id) {
  const info = respawnData && currentRoom < 188 && respawnData[currentRoom];
  if (id == null && info && info.id !== ID_JETPACK_R) id = info.id;
  if (id != null) g.id = id;
  g.redalert = g.id === ID_GUARD_REDALERT;
  g.state = 'alert'; g.status = 'walk'; g.counter = 1;
  g.x = Math.floor(g.x) & ~1; g.y = Math.floor(g.y) & ~1;
  g.dir = dirToPlayer(g).far; g.asleep = false;
  g.vx = 0; g.vy = 0; g.moving = true; animateGuard(g);
  playAlert();
}
function guardSetAlarm(g) { raiseAlarm(currentRoom, false, null, g); transformAlertGuard(g); }     // GuardSetAlarm
function enterAlert(g) {
  if (lorryGuardExitDismiss()) {                 // ChkDismissGuard: this lorry soldier already left
    const i = guards.indexOf(g);
    if (i >= 0) guards.splice(i, 1);
    guard = guards[0] || null;
    return;
  }
  g.state = 'alert';
  // InitGuardAlert: face the player (GetDirToPlayer), commit Counter=0x14, then start in the
  // status-4 wait-check-alert beat (GuardWaitChkAlert) before the full chase.
  setDirFast(g, dirToPlayer(g).far); animateGuard(g);
  g.walkAwayDir = g.dir;
  g.status = 'waitalert';
  g.alertWait = 1;                // InitGuardAlert sets WalkAwayDir=1 (the status-4 countdown)
  g.counter = 0x14;
  g.moving = true;
  setRespawnTime();              // SetRespawnTime: per-room reinforcement-schedule override
  playAlert();
}

// SetRespawnTime (guardalert.asm): when an alert guard initialises, a few rooms override the
// reinforcement schedule that SetAlertMode set at the alarm. The ROM stores a WORD into
// AlertRespawnTimer whose high byte is NumRespawnGuards: room 216 -> 0 (no respawn); rooms 187 /
// 154 / 88-92 (roof building 2) -> a fresh random timer (0x10..0x1F) and a budget of 10. Every
// other room keeps the card-based budget. (Re-run on each alert-guard init, as in the ROM.)
function setRespawnTime() {
  const r = currentRoom;
  if (r === 216) { alertRespawnTimer = 0; numRespawnGuards = 0; return; }
  if (r === 187 || r === 154 || (r >= 88 && r <= 92)) {
    alertRespawnTimer = 0x10 + (rndByte() & 0x0F);
    numRespawnGuards = 0x0A;
  }
}

let devForceAlert = false;   // ?alert dev hook: force the guard into alert for a screenshot
let devForceRed = false;     // ?red dev hook: force any raised alarm to be a RED alert (reinforcements)
let devShowCollision = false;// ?collision dev hook: tint solid tiles to inspect the collision footprint
// EnemiesLogic: run every guard's logic tick; the `guard` alias tracks guards[0] for the
// single-guard call sites and the suites.
function updateGuard() {
  for (const g of [...guards]) {
    if (!here(g)) continue;
    const stunned = g.stunnedCnt > 0;               // EnemiesLogic: only the bounce then, no ChkActorExitRoom
    updateGuardOne(g);
    if (!stunned && g.state === 'alert' && leftRoom(g) && guards.includes(g)) guards.splice(guards.indexOf(g), 1);   // only chasers get there
  }
  guard = guards[0] || null;
}

function updateGuardOne(guard) {
  if (!guard) return;   // no guard in this room (no in-place respawn — reinforcements are a future system)
  if (guard.stunnedCnt > 0) { guard.stunnedCnt--; stunnedBounce(guard); return; }
  // RunEnemyLogic (Banks0123.asm:12660): LIFE 0 kills the actor at the top of its logic.
  // EnemiesLogic skips the logic entirely while stunned (the line above), so a guard shot to 0 life
  // mid-stun dies only when the stun expires.
  guard.anim = (guard.anim + 1) & 0xff;                                // ANIM_CNT
  if (guard.life === 0) { killGuard(guard); return; }
  if (guard.punched) { if (chkKillPunching(guard)) killGuard(guard); else moveStep(guard); return; }

  // Room-16 switch guard (GuardSwitchLogic): its own patrol/alarm/power-the-floor/guard-the-switch
  // state machine — it doesn't use the generic chase.
  if (guard.isSwitch) { switchGuardLogic(guard); return; }

  // Room-104 lorry shooter (LorryShooterLogic): its own hide/show/pop-out shooting machine.
  if (guard.lorryShooter) { lorryShooterLogic(guard); return; }

  // GuardLogic looks for Snake before anything else, also while he is asleep: an alarm turns him into a chaser.
  // Lorry guards (rooms 5/7, GuardLorryLogic): the emerge/patrol/return cycle — until it's OUT and
  // the alarm transforms it into a chaser (then it falls through to the generic alert branch).
  if (guard.lorry && guard.state !== 'alert') { lorryGuardLogic(guard); return; }

  // Ambush shooters (rooms 88/90/91/206, ShooterLogic): strafe/shoot/return — runs even with the
  // alarm up, until it self-transforms into a chaser (then the generic alert branch takes over).
  if (guard.shooter && guard.state !== 'alert') { shooterLogic(guard); return; }

  // Room-150 suppressor guards (GuardSilencerLogic): the bespoke move-then-shoot cross-fire +
  // ChkChasePlayer transform-to-alert when Snake enters their lane.
  // They have no eye for Snake elsewhere, nor for the alarm.
  if (guard.silencer && guard.state !== 'alert') { silencerLogic(guard); return; }

  if (devForceAlert && guard.state !== 'alert') raiseAlarm(currentRoom);

  // SentinelLogic with SleepyGuardFlag (InitSentinel: room 140): these sentinels do not look, they only hear and feel. The
  // others hear nothing, and those of room 69 (desert) neither look nor hear: DesertSecurityLogic does it for them. Who hears it while the alarm is on already, starts to chase one iteration later.
  if (guard.sentinel && currentRoom === 140 && guard.state !== 'alert' && listenShotsChkTouch(guard)) {
    if (!alertMode) guardSetAlarm(guard);
    return;
  }

  // An alarm raised anywhere pulls this guard into the chase; LOS discovery raises the global alarm AND
  // alerts THIS guard (the seer), so the guard that actually spotted Snake is the one that reacts. (#110)
  // TransformAlertGuard ends his logic for this iteration.
  if (alertMode && guard.state !== 'alert') { transformAlertGuard(guard); return; }
  if (guard.state !== 'alert' && !guard.asleep && !(guard.sentinel && (currentRoom === 140 || currentRoom === 69)) && guardSeesSnake(guard)) { guardSetAlarm(guard); return; }

  if (guard.state === 'alert') {
    guardAlertLogic(guard);                 // GuardAlertLogic state machine (chase / shoot / avoid)
    return;
  }

  // Sentinel (SentinelLogic): stands still cycling its LOOK DIRECTION through its list
  // every SENTINEL_WAIT iterations — the LOS checks above already use guard.dir, so only
  // the facing rotates. The alarm path transforms it into a normal chaser (handled above).
  if (guard.sentinel) {
    guard.stepping = false;
    if (guard.asleep) animateZzz(guard);
    if (--guard.sentinelWait <= 0) {
      guard.sentinelWait = sentinelRndWait();
      const dirs = guard.sentinelDirs && guard.sentinelDirs.length ? guard.sentinelDirs : [0, 3, 1, 2];
      guard.sentinelIdx = (guard.sentinelIdx + 1) % dirs.length;
      guard.dir = ROM_DIR_NAMES[dirs[guard.sentinelIdx]]; guardLook(guard);   // 0-based: SpriteId = 8 (GuardUp) + direction
    }
    return;
  }

  guardPatrolLogic(guard);
}

// ---- The patrol (GuardLogic, logic/actors/guard.asm). lookPhase is GuardStatus 0-2, `asleep` 3, `waking` 4. ----
function guardPatrolLogic(g) {
  g.stepping = false;
  if (g.asleep) {                                          // GuardSleeping, and SnoringSymbolLogic
    animateZzz(g);
    if (listenShotsChkTouch(g)) guardSetAlarm(g);
    else if (--g.sleepTimer <= 0) { g.asleep = false; g.awakeTimer = SLEEPY_AWAKE_TICKS; g.waking = true; }
    return;
  }
  if (g.waking) { g.waking = false; setText(34, 2); }      // GuardWakeUp: TEXT 34 "OVERSLEPT"; he walks on at once
  else if (g.lookPhase === 1) {                            // GuardPatrolTurn: turn 90 degrees one way or the other
    if (--g.waitTimer > 0) return;
    g.lookSaved = g.dir;
    g.dir = ROM_DIR_NAMES[(ROM_DIR_NAMES.indexOf(g.dir) ^ 2) | ((rndByte() >> 2) & 1)];
    guardLook(g); g.waitTimer = GUARD_LOOK_TICKS; g.lookPhase = 2;
    return;
  } else if (g.lookPhase === 2) {                          // GuardPatrolWait: the old direction again
    if (--g.waitTimer > 0) return;
    g.dir = g.lookSaved || g.dir; g.lookPhase = 0;
  } else {                                                 // GuardPatrolLogic2
    if (g.sleepy && --g.awakeTimer <= 0) {                 // ChkSleepyGuard: TEXT 33 "I'M SLEEPY"
      g.asleep = true; g.spr = 2; g.sleepTimer = SLEEPY_SLEEP_TICKS; g.zzzFrame = -1; g.zzzTimer = rndByte() & 0x0F; animateZzz(g);
      setText(33, 2);
      return;
    }
    if ((g.anim & 7) === 0) g.spr ^= 1;                    // Anim2FramesActor
    if (g.path.length > 1 && reachedPoint(g)) {
      nextPathPoint(g);
      if (!(g.lorry && g.target === 1) && (rndByte() & 1)) {  // ChkWaitGuardLorry: not on the way to his second point
                                      // ChkWaitPathPoint: stop here
        g.lookPhase = 1; g.waitTimer = GUARD_LOOK_TICKS;
        g.spr = (rndByte() & 6) + ROM_DIR_NAMES.indexOf(g.dir);   // any of ten poses; he still SEES along Direction
        return;
      }
    }
    g.spr = dirIndex(g.dir) * 2 | (g.spr & 1);             // ChangeGuardSprDir
  }
  moveActor(g);
  g.stepping = g.vx !== 0 || g.vy !== 0;
}
// SetWalkSpeed: 1 pixel per iteration (SetWalkSpeedFast, 2, is setDirFast).
function setDirSlow(g, dir) { g.dir = dir; g.vx = DELTA[dir].dx; g.vy = DELTA[dir].dy; }
const moveActor = (g) => { g.x += g.vx; g.y += g.vy; };
// SetDirToPoint (Banks0123.asm:6965): the direction, and the speed on each axis.
function headForPoint(g) {
  const [x, y] = g.path[g.target], sign = (from, to) => Math.sign(to - Math.floor(from));
  g.dir = setDirToPoint(Math.floor(g.x), Math.floor(g.y), x, y);
  g.vx = sign(g.x, x) * g.speed; g.vy = sign(g.y, y) * g.speed;
}
// ChkReachPoint (guard.asm:75): left/up when the integer position reaches the point, right/down only when it is PAST it.
function reachedPoint(g) {
  const [x, y] = g.path[g.target], gx = Math.floor(g.x) & 255, gy = Math.floor(g.y) & 255;
  return g.dir === 'right' ? x < gx : g.dir === 'left' ? x >= gx : g.dir === 'down' ? y < gy : y >= gy;
}
// UpdateActorPath: put him on the point and turn to the next one.
function nextPathPoint(g) {
  [g.x, g.y] = g.path[g.target];
  g.target = (g.target + 1) % g.path.length;
  headForPoint(g);
}

// ---- Alert AI, ported from guardalert.asm (GuardAlertLogic state machine) -------------------
// The guard does NOT home in every frame. It picks a direction toward Snake and commits to it
// for `counter` frames, then re-aims; on each re-aim it has a ~75% chance to STOP and shoot,
// waiting a beat before resuming (GuardWalk -> GuardShot -> GuardWaitShot). When the direct path
// is blocked it freezes that goal direction and detours on the perpendicular until it reopens
// (GuardAvoidObstacle). Normal guards chase right onto Snake — the stand-off/walk-away is a
// red-alert-only behaviour (ChkNearPlayer), out of scope here.

// SetSentinelLookDir (Banks0123.asm:7227): SENTINEL_WAIT = R, a 7-bit random count; 0 wraps to 256.
const sentinelRndWait = () => rndByte() || 256;
// AnimZzzSign: advance the floating "Zzz" frame on the ROM cadence.
function animateZzz(g) {                                    // SnoringSymbolLogic
  if (++g.zzzTimer >= ZZZ_ANIM_TICKS) { g.zzzTimer = 0; g.zzzFrame = (g.zzzFrame + 1) % ZZZ_FRAMES.length; }
}

const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };
// `ld a,r`: the refresh register, 7 bits. Every random choice of the original comes from it, so use it with the
// ROM's own masks (and its `xor` with ANIM_CNT or TickCounter) instead of a number of our own.
function rndByte() { return Math.floor(Math.random() * 128); }
let nextRoomTick = 0;                                    // 1 while ChkExitRoom's next room is set up: that is the next iteration's work
const romTicks = () => (tickCounter >> 1) + nextRoomTick;                 // TickCounter: one per iteration
// SetGuardRndCounter: rnd&0xF + base — base 0x0A for the faster RED-ALERT guard, else 0x14.
const guardWalkCounter = (g) => ((rndByte() ^ g.anim) & 0x0F) + (g.redalert ? 0x0A : 0x14);
// ChkTileCollision, shape 0, where he stands now (not a step ahead, as for Snake). CoordToBuffTile works on bytes:
// past the left or right edge he looks at the other side of the same row; above and below the map the buffer is empty.
// `probes` picks the shape (B).
function tileCollision(x, y, dir, probes) {
  const c = assets.collision, map = liveSolid();
  x = Math.floor(x); y = Math.floor(y);
  return !!map && probes[dir].some(([oy, ox]) => {
    const tx = ((x + ox) & 0xff) >> 3, ty = ((y + oy) & 0xff) >> 3;
    return ty >= c.height || map[ty * c.width + tx] !== 0;      // the buffer goes on with tile 0, a solid one
  });
}
const chaserBlocked = (x, y, dir) => tileCollision(x, y, dir, GUARD_PROBES);
const guardCanGo = (g, dir) => !chaserBlocked(g.x, g.y, dir);
// SetWalkSpeedFast: the new direction, at 2 pixels per iteration.
function setDirFast(g, dir) {
  g.dir = dir; g.vx = DELTA[dir].dx * GUARD_CHASE_SPEED; g.vy = DELTA[dir].dy * GUARD_CHASE_SPEED;
}

function dirToPlayer(g) {                                              // GetDirToPlayer: far axis + near axis
  const dx = snake.x - g.x, dy = snake.y - g.y;
  const horiz = dx < 0 ? 'left' : 'right', vert = dy < 0 ? 'up' : 'down';
  return Math.abs(dx) < Math.abs(dy) ? { far: vert, near: horiz } : { far: horiz, near: vert };
}
// ChkNearPlayer: ONLY a RED-ALERT guard keeps its distance — true when Snake is within 0x30 on
// BOTH axes (max(|dx|,|dy|) < 0x30). A normal alert guard chases right onto Snake.
function guardNearPlayer(g) {
  return !!g.redalert && Math.max(Math.abs(snake.x - g.x), Math.abs(snake.y - g.y)) < 0x30;
}

// ChkGuardWater (guardalert.asm): reads the two tiles under the guard's feet — at (X-4, Y) and the
// next column. Tile 1 is an EXIT (door / lorry / chasm); the guard turns 180° instead of walking
// out of the room (MoveAwayExit). On the water tiles of the rooms from 70 he shows only his upper half (BASE_SPR_ID 49h).
function chkGuardWater(g) {
  const tx = (g.x - 4) >> 3, ty = g.y >> 3;
  const l = tileAt(tx, ty), r = tileAt(tx + 1, ty), waves = (t) => t >= 0x6F && t < 0x77;
  if (l === 1 || r === 1) { moveAwayExit(g); return; }
  if (currentRoom >= 70) g.water = l === 0x6D || (waves(l) && waves(r));
}
// MoveAwayExit: back to chase status, turn 180°, and commit to that heading for a short spell
// (ACTOR.Wait = 0x0A; the port aliases it onto the chase counter — documented interpretation).
function moveAwayExit(g) {
  g.status = 'walk';
  setDirFast(g, OPPOSITE[g.dir]); animateGuard(g);
  g.counter = 0x0A;                                        // ACTOR.Wait is ALERT_GUARD.Counter (offset 12h)
}

// Status 0 — chase: keep the current heading for `counter` frames, then (or on hitting a wall) re-aim.
function guardWalk(g) {
  animateGuard(g);
  if (guardCanGo(g, g.dir) && --g.counter > 0) return;   // keep walking the same way
  if (guardNearPlayer(g)) { guardSetWalkAway(g); return; }   // GuardWalk2 -> ChkNearPlayer (red alert)
  guardChasePlayer(g);
}

// GuardChasePlayer2: commit to `dir`, then ~1/4 keep walking / ~3/4 stop and shoot. Shared by the
// chase (toward Snake) and the walk-away (opposite of Snake), exactly as the ROM reuses it.
function guardChasePlayer2(g, dir) {
  setDirFast(g, dir); animateGuard(g);
  const b = 0x0F + ((rndByte() ^ g.anim) & 7);                       // ROM shoot roll: 0x0F..0x16
  if ((b & 3) === 0) g.counter = guardWalkCounter(g);     // ~1/4: keep walking; Status stays (also 3, GuardWalkAwayShot)
  else guardShoot(g, b);                                  // ~3/4: stop and shoot for `b` frames
}

// Re-aim toward Snake; if that direction is clear, maybe shoot, else detour around the obstacle.
function guardChasePlayer(g) {
  const { far, near } = dirToPlayer(g);
  if (guardCanGo(g, far)) { guardChasePlayer2(g, far); return; }
  g.status = 'avoid';                                     // primary blocked: detour on the other axis
  g.walkAwayDir = far;                                    // remember the goal direction
  setDirFast(g, near); animateGuard(g); g.counter = guardWalkCounter(g);
}

// SetGuardWalkAway: a red-alert guard keeps his distance. GetOppositePlayer returns the opposite of the NEAR axis in A
// and of the far axis in B, so he first tries to step aside, and only then to go straight back.
function guardSetWalkAway(g) {
  const { far, near } = dirToPlayer(g);
  const away = OPPOSITE[near];
  if (guardCanGo(g, away)) { guardChasePlayer2(g, away); return; }
  g.status = 'walkaway'; g.walkAwayDir = away; setDirFast(g, OPPOSITE[far]); animateGuard(g);
  g.counter = guardWalkCounter(g);
}

function guardShoot(g, waitFrames) {
  g.counter = waitFrames;
  g.status = 'waitshot';
  g.moving = false;
  fireGuardBullet(g);
}

// Status 1 — wait after a shot: face Snake, hold, then resume the chase. A RED-ALERT guard fires
// AGAIN the moment it resumes (GuardWaitShot's AddEnemyShot tail).
function guardWaitShot(g) {
  guardLook(g, dirToPlayer(g).far);                      // GuardLookDirection2: only the SPRITE; Direction stays
  if (--g.counter > 0) return;
  g.counter = guardWalkCounter(g);
  g.status = 'walk';
  g.moving = true;
  if (g.redalert) fireGuardBullet(g);                    // GuardWaitShot: REDALERT shoots again
}

// Status 2 — avoid obstacle: follow the wall until the frozen goal direction reopens.
function guardAvoidObstacle(g) {
  animateGuard(g);
  if (guardCanGo(g, g.walkAwayDir)) { guardResumeChase(g, g.walkAwayDir); return; }
  if (guardCanGo(g, g.dir)) return;                      // keep sliding along the wall
  const back = OPPOSITE[g.walkAwayDir];
  guardResumeChase(g, guardCanGo(g, back) ? back : OPPOSITE[g.dir]);   // dead end: turn around
}

// Status 3 — GuardWalkAwayShot: keep retreating for `counter` frames, then shoot; if still too
// near, walk away again; if the retreat is walled, chase instead.
function guardWalkAwayShot(g) {
  animateGuard(g);
  if (!guardCanGo(g, g.dir)) { guardChasePlayer(g); return; }   // can't retreat: chase the player
  if (--g.counter > 0) return;                                   // keep walking away
  if (guardNearPlayer(g)) { guardSetWalkAway(g); return; }       // still near: keep the distance
  guardShoot(g, 0x14);                                           // far enough: shoot
}

function guardResumeChase(g, dir) {                       // ContinueThisWay
  g.status = 'walk';
  setDirFast(g, dir); animateGuard(g);
  g.counter = guardWalkCounter(g);
}

// Status 4 — GuardWaitChkAlert: a freshly-alerted guard heads toward Snake for a beat (moving in
// the init direction), then starts the full chase and, if the alarm isn't up yet, triggers it.
function guardWaitChkAlert(g) {
  if (--g.alertWait > 0) return;
  g.status = 'walk';
  if (!alertMode) { const red = redAlertFlag; raiseAlarm(currentRoom, false, alertRespawnTimer); redAlertFlag = red; }   // SetAlertMode: the timer stays
}

// GuardAlertLogic, then MoveActor: he moves by his speed, whatever is in front of him. A wall only makes him choose again.
function guardAlertLogic(g) {
  chkGuardWater(g);                        // ChkGuardWater: turn away from door/lorry/chasm exits
  if (g.status === 'waitshot') guardWaitShot(g);
  else if (g.status === 'avoid') guardAvoidObstacle(g);
  else if (g.status === 'walkaway') guardWalkAwayShot(g);
  else if (g.status === 'waitalert') guardWaitChkAlert(g);
  else guardWalk(g);
  if (g.moving) moveActor(g);
  g.stepping = g.moving;
}

// ---- The ROM's aimed-shot math (CalcShot2 + CalcQuadrantDegree + CalShootSpeed,
// Banks0123.asm:7610-7760; tables from data/maths.asm) -------------------------------
// The aim angle is NOT exact: source->target distance is QUANTIZED to 32x32-PIXEL
// BLOCKS per axis (0-7 each) and looked up in QuadrantDegrees — so there is a coarse
// set of reachable angles, and standing at the right offsets (the crate corners in
// room 50, classically) puts Snake genuinely outside all of them. A level target
// (dyBlock 0) still gets degree 8 = a slight downward slant — the ROM's famous drift.
const QUADRANT_DEGREES = [
  32,  8,  4,  3,  2,  2,  1,  1,
  56, 32, 21, 15, 12,  9,  8,  7,
  59, 43, 32, 25, 20, 16, 14, 12,
  61, 49, 39, 32, 26, 22, 19, 17,
  61, 52, 44, 37, 32, 28, 24, 21,
  62, 54, 47, 41, 36, 32, 28, 25,
  62, 56, 50, 44, 40, 35, 32, 29,
  62, 57, 52, 47, 42, 38, 35, 32,
];
const SIN_TABLE = [
  0, 6, 12, 18, 25, 31, 38, 44, 50, 56, 62, 68, 74, 80, 86, 92,
  98, 104, 109, 115, 121, 126, 132, 137, 142, 147, 153, 158, 162, 167, 172, 177,
  181, 185, 190, 194, 198, 202, 206, 209, 213, 216, 220, 223, 226, 229, 231, 234,
  237, 239, 241, 243, 245, 247, 248, 250, 251, 252, 253, 254, 254, 255, 255, 255,
];
// Returns the PER-ITERATION (30Hz) velocity: axisSpeed = shotSpeed * sin(degree) * 8
// >> 8, as 8.8 fixed -> shotSpeed*sin/8192 px/iteration; cos uses index 0x3F-degree.
// CalcShot2 scales the linear speed by difficulty: ShotSpeed = (Dificulty << 3) + param. Metal Gear
// MSX never raises Dificulty above 0 in normal play and the port models no difficulty system, so
// this is 0 today — expressed as the ROM's formula rather than the baked literal so the hook is
// obvious if difficulty is ever added. (#60 — latent by design, NOT a behaviour change.)
const DIFFICULTY = 0;                                   // Dificulty (Variables.asm)
const shotSpeedFor = (param) => (DIFFICULTY << 3) + param;
function calcShot(srcX, srcY, shotSpeed) {
  shotSpeed = shotSpeedFor(shotSpeed);
  const rdy = Math.floor(snake.y) - Math.floor(srcY);        // the high bytes of the 8.8 positions
  const rdx = Math.floor(snake.x) - Math.floor(srcX);
  const sy = rdy < 0 ? -1 : 1, sx = rdx < 0 ? -1 : 1;        // ShotDirectionV / H
  const deg = QUADRANT_DEGREES[((Math.abs(rdy) >> 5) & 7) * 8 + ((Math.abs(rdx) >> 5) & 7)];
  const speed = (sin) => Math.floor(shotSpeed * sin / 32) / 256;     // CalShootSpeed: 8.8, cut off
  return { vy: sy * speed(SIN_TABLE[deg]), vx: sx * speed(SIN_TABLE[0x3F - deg]) };
}

// Spawn a bullet from the guard's torso aimed at Snake (InitShotToPlayer: CalcShot2
// with ShotSpeed 0x90), capped at the ROM pool. The velocity is the quantized-angle
// ROM aim, halved to our 60Hz ticks.
// `tiles`: which dispatch class the bullet is. ID_GUARD_BULLET (0x2F, alert guards) and
// ID_BULLET_VERT (0x3B, shooters/suppressors/BIG BOSS) run BulletLogic = tile-checked;
// ID_BULLET_HORIZ (0x3A), ID_BULLET (0x3D, jetpacks/Hind D/lorry shooters) and ID_TANK_BULLET (0x3E) run
// DummyLogic2 = they fly THROUGH walls.
// (Named fireGuardBullet — a same-named player fireBullet was silently SHADOWING this
// since the weapons slice, killing every aimed guard shot. Found via the Hind D port.)
function fireGuardBullet(g, tiles = true) {
  const x = Math.floor(g.x), y = (Math.floor(g.y) - 16) & 0xFF, v = calcShot(x, y, 0x90);                         // from the torso
  if (addBullet({ x, y, vx: v.vx / 2, vy: v.vy / 2, tiles, srcId: tiles ? ID_GUARD_BULLET : ID_BULLET })) playShot();
}

// Advance bullets; remove any that leave the room. A bullet touching Snake damages him (if he
// is vulnerable) and keeps flying, as in the ROM (no enemy bullet is dismissed on touch).
// Tile-checked bullets (b.tiles — the 0x2F/0x3B classes) run BulletLogic
// (collisions.asm:180): railing tiles pass, and a hit only removes the bullet when the
// tile TWO ROWS DOWN is also solid (the anti-railing double probe). The 0x3A/0x3C/
// 0x3D/0x3E classes (sgunner/MGK/aimed/tank) have no tile check at all (DummyLogic2).
function updateBullets() {
  if ((tickCounter & 1) !== 0) return;        // MoveActor: once per ROM iteration (vx/vy are per tick, hence x2)
  const c = assets.collision;
  const wall = (x, y, down) => {              // BulletLogic2: a solid tile that is no railing
    const row = ((y & 0xFF) >> 3) + down;     // a guard at the top shoots from Y 254
    const i = row * c.width + (x >> 3), t = c.tiles[i];
    if (row >= c.height) return true;         // below the map: tile 0, a solid one
    return t !== RAILING_LEFT && t !== RAILING_RIGHT && !!liveSolid()[i];
  };
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    if (!here(b)) continue;
    if (b.sgAge != null) {                    // ShotGunnerShot (shotgunner.asm:209-234): it expands as it flies, and
      b.sgAge += 2;                           // ChkTileCollision (DIR_DOWN, size 2, or 1 from Wait 21 on) removes it, before the move
      if (tileCollision(b.x, b.y, 'down', b.sgAge >= 42 ? PROBES_SHAPE1 : PROBES_SHAPE2)) { bullets.splice(i, 1); continue; }
    }
    if (b.tiles && c && wall(b.x, b.y, 0) && wall(b.x, b.y, 2)) { bullets.splice(i, 1); continue; }   // BulletLogic, before the move
    b.x += b.vx * 2; b.y += b.vy * 2;
    // ChkActorExitRoom. Nothing in the ROM dismisses an enemy bullet when it hits: it flies on THROUGH Snake.
    if (b.x < 7 || b.x >= 255 || b.y < 0 || b.y >= 193) bullets.splice(i, 1);
  }
}

// ---- Machine Gun Kid (MachGunKidLogic, logic/actors/machinegunkid.asm) ----------------------
// Room 20's boss: he slides along the top corridor (X 0x20-0xE0 at ±4/iteration, Y fixed
// 0x34) above the three pillar columns, raining 8-damage bullet bursts down the lanes
// (speedY 5, X fan ±0.5/iteration) while Snake takes cover. MachGunStatus bit 0 = dead
// (permanent), bit 1 = the intro speech shown once (text 79, unskippable). Boss music =
// "Mercenary" (SetBossMusic, tank.asm:30), restored to area silence on death/exit.
let mgkDead = false, mgkSpeechDone = false;   // MachGunStatus bits
let boss = null;
let mgkSheet = null, mgkMeta = null;
let bossMusicSrc = null;
const MGK_LIFE = 0x14;                        // idxActorLife[ID_MACH_GUN_KID-1] = 20
const MGK_BULLET_DMG = 8;                     // ActorTouchDamage[ID_SHOT_M_GUN_KID-1]
const MGK_EXPL_SHAPE = boxOf(ACTOR_SHAPE_EXPL, ID_MACH_GUN_KID);

function buildBoss(n) {
  stopBossMusic();
  if (n === 20 && !mgkDead) {                 // ActorsRoom020: ID_MACH_GUN_KID at (0xE0, 0x34)
    boss = { kind: 'mgk', x: 0xE0, y: 0x34, status: 0, timer: 2, wait: 0, burst: 0, vx: 0,
             sprite: 'fire', anim: 0, life: MGK_LIFE };
  } else if (n === 57 && !sgDead) {           // ActorsRoom057: ID_SHOT_GUNNER at (0x90, 0x38)
    boss = { kind: 'sg', x: 0x90, y: 0x38, status: 0, timer: 2, wait: 0, vx: 0, dir: 'left',
             sprite: 'stand', anim: 0, life: SG_LIFE, inv: true };
  } else boss = null;
}

function startBossMusic() {
  if (binocPeeking) return;                     // building a room for the telescope only
  stopAreaMusic();                              // SetBossMusic replaces the area music
  if (!audioCtx || !assets.mercenaryBuf || bossMusicSrc) return;
  bossMusicSrc = audioCtx.createBufferSource();
  bossMusicSrc.buffer = assets.mercenaryBuf;
  applyMusicLoop(bossMusicSrc, assets.mercenaryBuf);   // intro once, then loop the body — issue #16
  bossMusicSrc.connect(audioOut());
  bossMusicSrc.start();
}
function stopBossMusic() {
  if (binocPeeking) return;
  if (!bossMusicSrc) return;
  try { bossMusicSrc.stop(); } catch (e) {}
  bossMusicSrc = null;
  startAreaMusic();                             // the area music returns after the boss
}

// One boss iteration, dispatched by kind.
function bossTick() {
  const b = boss;
  if (!b || !here(b)) return;
  if (b.life <= 0) {                          // KillActor -> DismissActor7/8: the dead latch
    if (b.kind === 'mgk') mgkDead = true; else sgDead = true;
    playBuf(assets.guardDeadBuf);             // enemy-dead SFX 0x16
    stopBossMusic(); areaAlarmReset();
    boss = null;
    return;
  }
  b.shownX = b.x;                             // see drawBoss
  if (b.kind === 'sg') sgTick(b); else mgkTick(b);
  b.x += b.vx;                                // MoveActor: after the logic, in the same iteration
}
function mgkTick(b) {
  b.anim++;
  switch (b.status) {
    case 0:                                   // MachGunKidIntro
      if (--b.timer > 0) return;
      if (!mgkSpeechDone) { mgkSpeechDone = true; setText(79, 2); }   // "I'm Machine Gun..."
      startBossMusic();
      mgChoseDir(b);
      return;
    case 1: {                                 // MG_ThinkMovement
      if (--b.wait <= 0) {
        b.vx = ((rndByte() ^ b.anim) & 1) ? -4 : 4;  // ld a,r — random direction
        b.sprite = 'walk'; b.wait = 8; b.status = 2;
        return;
      }
      const dxp = snake.x - b.x + 8;          // MG_ChkSameWall: hiding in his column?
      if (dxp >= 0 && dxp < 0x11) return;     // yes: keep waiting
      b.vx = snake.x < b.x ? -4 : 4;          // no: move toward the player
      b.sprite = 'walk'; b.wait = 8; b.status = 2;
      return;
    }
    case 2:                                   // MG_MoveToShot: walk 8 iterations, then stop
      if (--b.wait > 0) return;
      b.sprite = 'fire'; b.wait = 0x28; b.status = 3; b.vx = 0;
      return;
    case 3: {                                 // MG_Shooting
      if (Math.abs(snake.x - b.x) > 0x30) { mgChoseDir(b); return; }  // out of his arc
      if (--b.wait <= 0) { mgChoseDir(b); return; }
      if ((b.wait & 3) !== 0) { b.sprite = 'fire'; return; }          // every 4th iteration
      b.sprite = 'recoil';
      b.burst = (b.burst + 1) & 7;
      let d = b.burst;
      if (d >= 5) d = 8 - d;                  // the 0..4..0 fan cycle
      // ID_SHOT_M_GUN_KID: speedX = (d*0x40 - 0x80)/256 px/iteration, speedY = 5 —
      // halved to our per-tick bullet units (the guard-bullet convention).
      // AddEnemyShot2: from 16px above his feet.
      if (addBullet({ x: b.x, y: b.y - 16, vx: (d - 2) * 0.125, vy: 2.5, dmg: MGK_BULLET_DMG, srcId: ID_SHOT_M_GUN_KID }))
        playBuf(assets.bulletShotBuf);        // SFX 5 "Bullet shot"
      return;
    }
    case 4:                                   // MG_MoveToHide
      if (--b.wait > 0) return;
      b.status = 1; b.vx = 0; b.wait = 0x2D; b.sprite = 'fire';
      return;
  }
}

// ---- Shotgunner (ShotGunnerLogic, logic/actors/shotgunner.asm) ------------------------------
// Room 57's boss (the basement on the prison-escape route): INVULNERABLE somersault rolls
// (±4/iteration until a wall or the 0x0B timer), then a standing window (0x2D iterations)
// firing an aimed expanding shotgun blast every 16th iteration (CalcShot2 speed 0x90 —
// the guard-bullet rate — SFX 0x0F, 8 damage) — unless Snake hides in the crate corner
// (PlayerY >= 166 AND PlayerX >= 170). ShotGunnerStat bit 0 = dead (permanent), bit 1 =
// the intro speech (text 61, unskippable, once).
let sgDead = false, sgSpeechDone = false;     // ShotGunnerStat bits
let sgSheet = null, sgMeta = null;
const SG_LIFE = 0x14;                         // idxActorLife[ID_SHOT_GUNNER-1] = 20
const SG_SHOT_DMG = 8;                        // ActorTouchDamage[ID_SGUNNER_SHOT-1]

function sgTick(b) {
  b.anim++;
  switch (b.status) {
    case 0:                                   // ShotGunnerIntro
      // InitShotGunner: Moving = 1 with the speed already set, so he slides 4px per iteration through the intro.
      if (b.vx === 0) b.vx = snake.x < b.x ? -4 : 4;
      if (--b.timer > 0) return;
      if (!sgSpeechDone) { sgSpeechDone = true; setText(61, 2); }   // "I'M SHOOT GUNNER!..."
      startBossMusic();
      b.wait = 0x0B; b.status = 1;            // InitShotGunner2 chose the direction
      return;
    case 1: {                                 // ShotGunnerRoll: invulnerable, no touch
      b.sprite = 'roll' + ([1, 2, 3, 2][(b.anim >> 1) & 3]);        // SGunnerRollSpr cycle
      if (blocked(b.x, b.y, b.vx < 0 ? 'left' : 'right') || --b.wait <= 0) {   // ChkTileCollision where he is / timer
        b.vx = 0; b.sprite = 'stand'; b.wait = 0x2D; b.status = 2; b.inv = false;
      }
      return;
    }
    case 2: {                                 // SGunnerShotLogic: stand and shoot
      if (--b.wait <= 0) { sgStartRoll(b); return; }                // SGunnerThinkDir
      if (snake.y >= 166 && snake.x >= 170) return;                 // safe behind the boxes
      if ((b.anim & 0x0F) !== 0) return;                            // shoot every 16th iteration
      // InitShotGunnerShot (shotgunner.asm:188-199) calls the SAME `CalcShot2` with `a = 90h` as
      // InitGuardShot — so the blast takes the ROM's quantized-angle aim (CalcQuadrantDegree's
      // 64 quadrants + SinTable), not a Euclidean-normalised vector, and its speed is the
      // 0x90 shot-speed param, not a tuned constant. Halved for our 60Hz ticks, exactly like
      // fireGuardBullet. (Was `dx/len * 2.5` — a hand-tuned magnitude on a smoothly-aimed
      // vector: both the speed and the aim were wrong. #133.)
      const v = calcShot(b.x, b.y - 16, 0x90);
      if (addBullet({ x: b.x, y: b.y - 16, vx: v.vx / 2, vy: v.vy / 2, dmg: SG_SHOT_DMG, sgAge: 0, srcId: ID_SGUNNER_SHOT }))
        playBuf(assets.shotgunBuf);                                 // SFX 0x0F
      return;
    }
  }
}

// SGunnerThinkDir: roll toward the player at ±4. It falls through into SetSGunnerRollSpr and MoveActor, so the roll
// is 11 steps = 44px.
function sgStartRoll(b) {
  b.vx = snake.x < b.x ? -4 : 4;
  b.dir = b.vx < 0 ? 'left' : 'right';
  b.wait = 0x0B;
  b.status = 1;
  b.sprite = 'roll' + ([1, 2, 3, 2][(b.anim >> 1) & 3]);
  b.inv = true;                               // COLLISION_CFG 0: shots pass through, no touch
}

// MG_ChoseDir: bounce off the X limits (0x20 / 0xE0), else head toward the player.
function mgChoseDir(b) {
  if (b.x >= 0xE0) b.vx = -4;
  else if (b.x <= 0x20) b.vx = 4;
  else b.vx = snake.x < b.x ? -4 : 4;
  b.sprite = 'walk'; b.wait = 8; b.status = 4; // MOVING -> hide status
}

function drawBoss() {
  const b = boss;
  if (!b || !turn(b)) return;
  const sheet = b.kind === 'sg' ? sgSheet : mgkSheet;
  const m = b.kind === 'sg' ? sgMeta : mgkMeta;
  if (!sheet || !m) return;
  const key = b.sprite === 'walk' ? ((b.anim & 4) ? 'walk2' : 'walk1') : b.sprite;
  const f = m.frames[key];
  if (!f) return;
  // UpdateEnemySprStr takes the sprite positions BEFORE the iteration's logic and MoveActor, and a text
  // window freezes them: a boss who steps in the iteration that opens his speech is seen 4px back.
  const x = gameState === 'text' && b.shownX != null ? b.shownX : b.x;
  ctx.drawImage(sheet, f.x, f.y, f.w || m.frameWidth, f.h || m.frameHeight,
                Math.floor(x - m.anchorX), Math.floor(b.y - (f.anchorY || m.anchorY)),   // rolls: SprOffsets10
                f.w || m.frameWidth, f.h || m.frameHeight);
}

// KillActor (Banks0123.asm:13192): play the enemy-dead SFX (0x16, decoded guard-dead.wav) and
// dismiss the actor (the guard's kill logic, KillEnemy, just removes him). In-flight guard
// bullets are independent actors (BulletLogic) and keep flying — they are NOT cleared by a
// kill. The alarm is NOT stopped here either — it is game-wide and ends only via chkAlarmEnd
// (the alert room being cleared counts). (NumRespawnGuards needs the multi-actor system.)
// ---- Room-16 switch guard (GuardSwitchLogic, logic/actors/guardswitch.asm) -----------------
// Patrols X 0x50..0xD0 (pausing to look north at 0x50/0x98/0xD0); on sighting Snake — or on any
// alarm — runs left to the switch (X<0x25), powers the electric floor (ID_POWER_SWITCH at
// 0x24/0x70 + SFX click), then steps right and guards it, firing through-wall ID_BULLET shots.
function swGoToSwitch(g) { g.swStatus = 2; g.dir = 'left'; g.vx = -3; g.vy = 0; g.moving = true; g.face = null; }
function swAlarm(g) {
  if (alertMode) return;
  raiseAlarm(currentRoom, false, 0);
  // GuardSwAlarm: `ld h,0` = always the normal sign. DrawAlertSign throws its own return address away (`pop hl`), so the
  // rest of GuardSwAlarm (status 6: stand still for 0Fh iterations) never runs: he goes to the switch in the next iteration.
  setAlertSign(g, false);
}
// GuardSwChkBox: the cardboard box hides Snake from the switch guard only while STILL — a MOVING box
// still alarms (matches GuardSwChkBox testing PlayerSpeedX/Y).
function swBoxOk() { return !(snake.anim === ANIM_BOX && snake.state !== 'walk'); }
// GuardSwChkSeeY: the lower-half tripwire — the switch guard does NOT use a directional LOS; Snake at
// PlayerY >= 0x80 is "inline" and triggers the alarm regardless of the guard's facing/X (box-aware). (#94)
function swChkSeeY() { return snake.y >= 0x80 && swBoxOk(); }
// GuardSwChkPlayer (look-north): at the right limit (0xD0), Snake far-right (PlayerX >= 0xC0) is seen;
// otherwise at 0x98/0x50 Snake within ~8px of the guard's X is seen; else the Y tripwire applies. (#94)
function swChkPlayer(g) {
  if (g.x >= 0xD0) return snake.x >= 0xC0 ? swBoxOk() : swChkSeeY();
  if (Math.abs(snake.x - g.x) <= 8) return swBoxOk();   // GuardSwChkSee: |PlayerX - GuardX + 8| < 0x11
  return swChkSeeY();
}
function switchGuardLogic(g) {
  switch (g.swStatus) {
    case 0:                                             // GuardSwPatrol
      if (alertMode) { swGoToSwitch(g); break; }
      g.face = null;
      if (swChkSeeY()) swAlarm(g);                      // GuardSwChkSeeY: lower-half tripwire (#94)
      if (g.x === 0x50) setDirSlow(g, 'right');
      else if (g.x === 0x98 || g.x === 0xD0) { g.swStatus = 1; g.moving = false; g.swWait = 0x1E; g.face = 'up'; }   // GuardSwPatrol2
      break;
    case 1:                                             // GuardSwLookNorth
      if (alertMode) { swGoToSwitch(g); break; }
      if (--g.swWait > 0) { if (swChkPlayer(g)) swAlarm(g); break; }   // GuardSwChkPlayer while looking (#94)
      g.swStatus = 0; g.moving = true; g.face = null;   // only the right limit (0xD0) turns left; elsewhere he goes on (#95)
      if (g.x === 0xD0) setDirSlow(g, 'left');
      break;
    case 2:                                             // GuardSwGoToSw
      if (g.x >= 0x25) break;
      g.swStatus = 3; g.moving = false; g.swWait = 0x0A; g.face = 'up';
      playBuf(assets.clickBuf);                         // SFX 0x15
      startPowerSwitch(0x24, 0x70);                     // AddEnemy ID_POWER_SWITCH: the floor goes LIVE
      break;
    case 3:                                             // GuardSwWait
      if (--g.swWait <= 0) { g.swStatus = 4; g.moving = true; g.swWait = 0x10; g.face = null; setDirSlow(g, 'right'); }
      break;
    case 4:                                             // GuardSwRight: step off the switch
      if (--g.swWait <= 0) { g.swStatus = 5; g.moving = false; g.swWait = 1; g.face = 'right'; }
      break;
    case 5:                                             // GuardSwShot
      if (snake.y < 0x80) break;                        // `ld a,(PlayerY); rla; ret nc`: fire only when PlayerY>=0x80 (#69)
      g.face = dirToPlayer(g).far;
      if (--g.swWait <= 0) { g.swWait = 0x10; fireGuardBullet(g, false); }   // ID_BULLET (through walls)
      break;
  }
  endStep(g);
}
// MoveActor, and the walk frames of AnimateGuard.
function endStep(g) {
  moveStep(g);
  if (g.face) guardLook(g, g.face); else if (g.stepping) animateGuard(g);
}
function moveStep(g) {
  // A patrolling guard has no `moving`: he stands still only while he looks around or sleeps.
  if (g.moving || (g.state === 'patrol' && !g.lookPhase && !g.asleep && !g.sentinel && !g.shooter && !g.isSwitch && !g.lorry && !g.lorryShooter && !g.silencer)) moveActor(g);
  g.stepping = g.moving && (g.vx !== 0 || g.vy !== 0);
}

// ---- Room-150 suppressor guards (GuardSilencerLogic, logic/actors/guardsupressor.asm) --------
// Four guards: the upper two slide LEFT/RIGHT and fire VERTICAL bullets; the lower two slide
// UP/DOWN and fire HORIZONTAL — a cross-fire. Idle -> move -> shoot -> turn -> walk back, on a
// random cadence. ChkChasePlayer: Snake entering the guard's lane (within 0x21 on the
// perpendicular axis) transforms the guard into a normal alert chaser.
function silencerLogic(g) {
  const horiz = g.silHoriz;                             // DirMovement: bit 7 of the Y he starts at. Upper move L/R, lower U/D
  if (horiz ? Math.abs(snake.y - g.y) < 0x21 : Math.abs(snake.x - g.x) < 0x21) { transformAlertGuard(g, ID_GUARD_SILENCER); return; }
  const r = rndByte() ^ g.anim, stop = () => { g.vx = 0; g.vy = 0; g.face = horiz ? 'down' : g.x & 0x80 ? 'left' : 'right'; };
  if (--g.silWait <= 0) switch (g.silState) {
    case 0:                                             // GuardSilencIdle: a direction in the axis
      g.silState = 1; g.silWait = 0x0E; g.face = null;
      setDirFast(g, ROM_DIR_NAMES[(r & 1) + (horiz ? 2 : 0)]);
      break;
    case 1:                                             // GuardSilencMovShot: move, then fire across
      g.silState = 2; g.silWait = (r & 7) + 1;
      stop();
      fireAxisBullet(g, horiz ? 'up' : 'left');         // ID_BULLET_VERT / HORIZ: the half of the room decides which way
      break;
    case 2:                                             // GuardSilencTurn: wait, then reverse
      g.silState = 3; g.silWait = 0x0E; g.face = null;
      setDirFast(g, OPPOSITE[g.dir]);
      break;
    case 3:                                             // GuardSilencWalk: walk back
      g.silState = 0; g.silWait = (r & 0x0F) + 1;
      stop();
      break;
  }
  endStep(g);
}

// LorryShooterLogic (lorryshooter.asm; room 104 desert ambush): a guard hidden in a parked lorry
// that, on a random timer, either shoots an aimed bullet FROM INSIDE (staying hidden), SHOWS itself
// for a beat and shoots, or WALKS OUT (down), shoots, waits, and walks back IN. The aimed shot is
// ID_BULLET (CalcShot2 toward the player) — our fireGuardBullet. Hidden = no draw, no collisions.
function lorryShooterLogic(g) {
  const rndWait = () => ((rndByte() ^ g.anim) & 0x0F) + 1;   // LorrySetRndWait
  if (g.lorryStat === 2 || g.lorryStat === 4) animateGuard(g);
  if (g.lorryWait === 0) g.lorryWait = 256;
  if (--g.lorryWait <= 0) switch (g.lorryStat) {
    case 0: {                                           // LorryShooterThink
      const r = (rndByte() ^ g.anim) & 3;               // GetRandom3 (0..3)
      if (r < 1) { fireGuardBullet(g, false); break; }  // shot from INSIDE (Wait stays 0 -> a long lull)
      g.lorryHidden = false;                            // LorShooterSetCol
      if (r === 1) { guardLook(g); g.lorryStat = 1; g.lorryWait = 0x1E; fireGuardBullet(g, false); break; }
      g.lorryStat = 2; g.vy = 2; g.moving = true; g.lorryWait = 0x0A;   // exit the lorry
      break;
    }
    case 1:                                             // LorryShooterWait (after showing)
      g.lorryStat = 0; g.lorryHidden = true; g.lorryWait = rndWait();
      break;
    case 2:                                             // LorryShooterWalkOut: walk down, then shoot
      g.lorryStat = 3; g.vy = 0; g.lorryWait = 0x19; g.dir = dirToPlayer(g).far; guardLook(g); fireGuardBullet(g, false);
      break;
    case 3:                                             // LorryShooterWaitOut
      g.lorryStat = 4; g.vy = -2; g.dir = 'up'; g.lorryWait = 0x0A;
      break;
    case 4:                                             // LorryShooterWalkIn: walk up, then hide
      g.lorryStat = 0; g.vy = 0; g.dir = 'down'; g.lorryHidden = true; g.lorryWait = rndWait();
      break;
  }
  if (g.moving) moveActor(g);
}

// GuardLorryLogic (guardlorry.asm; rooms 5/7): a guard parked inside a lorry that, on the emerge
// timer, walks DOWN out (setting Guard1/2/3ExitedLorry), patrols its path ONCE, then walks back UP
// in (clearing the flag) and re-arms. While OUT (patrolling) the alarm transforms it into a chaser
// (GuardLorryWalk -> TransformAlertGuard). lorryStat: 0 in-lorry, 1 emerging, 2 patrolling, 3 entering.
function lorryGuardLogic(g) {
  switch (g.lorryStat) {
    case 0:                                             // in the lorry, waiting (status 0)
      g.lorryHidden = true; g.stepping = false;
      if (--g.lorryWait > 0) return;
      setGuardExitedLorry(g.lorryIdx, true);            // SetGuardExitsLorry
      g.lorryStat = 1; g.lorryWait = 8; g.lorryHidden = false; g.dir = 'down';
      g.vx = 0; g.vy = 2;
      break;
    case 1:                                             // GuardExitingLorry: walk down out
      if (--g.lorryWait <= 0) {
        g.lorryStat = 2; g.target = 0; g.lorryPoint = 0; g.lorryVisited = -1;   // idxPathPoint2, PathPointsCnt
        g.lookPhase = 0; headForPoint(g);               // GetPathPoint_: first destination is point 0
      }
      break;
    case 2: {                                           // GuardLorryWalk: GuardLogic, until he has been everywhere once
      if (!alertMode && guardSeesSnake(g)) raiseAlarm(currentRoom, false, null, g);
      if (alertMode) { transformAlertGuard(g); return; }          // out + alarm -> TransformAlertGuard
      guardPatrolLogic(g);
      if (g.target === g.lorryPoint) return;
      g.lorryPoint = g.target;
      if (++g.lorryVisited < g.path.length) return;
      // GuardLorryWalkEnd: from the point he has just reached; this step already goes up
      [g.x, g.y] = g.path[(g.target + g.path.length - 1) % g.path.length];
      g.lookPhase = 0; g.spr = 0; g.dir = 'up'; g.vx = 0; g.vy = -2;
      g.lorryStat = 3; g.lorryWait = 8;
      break;
    }
    case 3:                                             // GuardEnterLorry: walk up into the lorry
      if (--g.lorryWait > 0) break;
      setGuardExitedLorry(g.lorryIdx, false);           // GuardEnterLorry2: back inside
      g.lorryStat = 0; g.lorryHidden = true; g.lorryWait = rndByte() | 0x80; g.dir = 'down'; g.vy = 0;   // 64h only in the demo
      return;
  }
  moveActor(g);
  g.stepping = true;
}
function setGuardExitedLorry(idx, val) {                  // Guard1/2/3ExitedLorry (idx 0/1/2)
  if (idx >= 0 && idx < 3) guardExitedLorry[idx] = val;
}

// ShooterLogic (shooter.asm; rooms 88/90/91/206): an ambush guard that strafes sideways, stops to
// fire VERTICAL bullets (ID_BULLET_VERT, our fireAxisBullet), then walks back to its start —
// transforming into a normal alert chaser after 3 cycles (TransformTimer) or when the player closes
// in vertically (|PlayerY - Y| < 0x11). The strafe is the fast 2px walk; it looks up/down by half.
const shRandWait = (g) => ((rndByte() ^ g.anim) & 0x3F) + 1;    // SetRandomWait
// InitShooter: where he stands and which way he steps out depends on the room and on where Snake comes in.
function initShooter(g) {
  const low = snake.y >= 0x80;                           // `ld a,(PlayerY); rla`
  g.shNextDir = null;                                    // NextDirection 0: left or right at random
  if (currentRoom === 206) { if (low) g.y = 0x38; }
  else if (currentRoom === 90) { if (!low) g.y = 0x90; }
  else if (currentRoom === 91) g.shNextDir = g.x === 0x78 ? 'right' : 'left';
  else { if (!low) g.y = 0xA8; g.shNextDir = g.x === 0x98 ? 'left' : 'right'; }
  g.dir = (g.y & 0x80) ? 'up' : 'down'; guardLook(g); g.shStartX = g.x; g.shWait = shRandWait(g);
}
function shooterLogic(g) {
  if (Math.abs(snake.y - g.y) < 0x11) { transformAlertGuard(g, ID_GUARD_ALERT); return; }   // player vertically close -> chase
  const look = () => { g.face = (g.y & 0x80) ? 'up' : 'down'; };
  switch (g.shStat) {
    case 0:                                              // ShooterWait
      if (--g.shWait > 0) break;
      if (--g.shTransform <= 0) { transformAlertGuard(g, ID_GUARD_ALERT); return; }          // after 3 cycles -> alert guard
      g.shStat = 1; g.moving = true; g.shWait = 0x0A; g.face = null;
      setDirFast(g, g.shNextDir || (((rndByte() ^ g.anim) & 1) ? 'right' : 'left'));
      break;
    case 1:                                              // ShooterWalk: strafe sideways
      if (--g.shWait > 0) break;
      g.shStat = 2; g.moving = false; g.shWait = shRandWait(g); look();
      break;
    case 2:                                              // ShooterShot: fire vertical bullets, then return
      if (--g.shWait <= 0) { g.shStat = 3; g.moving = true; g.face = null; setDirFast(g, OPPOSITE[g.dir]); }   // ShooterTurnBack
      else if ((g.anim & 0x0F) === 0) fireAxisBullet(g, 'up');           // shoot every 0x10 iterations
      break;
    case 3:                                              // ShooterHide: walk back to the start X
      if (g.x !== g.shStartX) break;
      g.shStat = 0; g.moving = false; look(); g.shWait = shRandWait(g);
      break;
  }
  endStep(g);
}

function killGuard(g = guard) {
  playBuf(assets.guardDeadBuf);
  // DecRespawnGuards: alarm guards (also the ones the alarm transformed) and shooters count, patrolling guards do not.
  if ((g.id === ID_GUARD_ALERT || g.id === ID_GUARD_REDALERT || g.id === ID_SHOOTER) && numRespawnGuards > 0) numRespawnGuards--;
  const i = guards.indexOf(g);
  if (i >= 0) guards.splice(i, 1);
  guard = guards[0] || null;
  // DismissActor8 (Banks0123.asm:13028-13039): the LAST of room 150's four SILENCER
  // guards drops the SUPPRESSOR at (0x62, 0x24) — SpawnItem into slot 0.
  if (g.silencer && !guards.some((x) => x.silencer)) {
    roomItems[0] = { id: 8, x: 0x62, y: 0x24 };           // SUPRESSOR pickup
    areaAlarmReset();                                     // RemoveActorDrop -> SetAreaMusic
    playBuf(assets.spawnBuf);                             // SFX 0x25 (SpawnItem)
  }
}

// A punch lands on the guard if he sits in Snake's directional punch area (ChkArea), and
// he isn't still inside the post-punch re-hit lockout. Each hit freezes (stuns) him; the
// third kills him. Faithful to ChkPunchEnemy + ChkKillPunching.
function chkPunchEnemy(g, id) {
  if (!PUNCHABLE.has(id)) return false;
  const area = PUNCH_AREA[snake.dir];
  if (apart(g.y, area.yoff, snake.y) >= PUNCH_RADIUS || apart(g.x, area.xoff, snake.x) >= PUNCH_RADIUS) return false;
  if (g.stunnedCnt >= GUARD_REPUNCH_LOCK) return false;                  // can't punch too fast
  g.stunnedCnt = 0; g.punched = true;                                    // TOUCH_INFO bit 6: he feels it in the next iteration
  playPunch();                                                           // SFX 8 "punch guard" (#55)
  return true;
}
// ChkKillPunching (RunEnemyLogic): true = that was the third punch.
function chkKillPunching(g) {
  g.punched = false;
  if (++g.punchesCnt >= GUARD_PUNCHES_TO_KILL) { chkDropItem(g); return true; }
  g.stunnedCnt = GUARD_STUN_TICKS;                                       // freeze; recovers at 0
  return false;
}

// Start the ROM's Alert music (looping) on detection; falls back to a two-tone sting if
// the decoded track isn't available. Latched so it isn't retriggered every frame.
function playAlert() {
  if (alertPlaying) return;
  alertPlaying = true;
  stopAreaMusic();                    // the alert track replaces the area music (SetAreaMusic)
  if (!audioCtx) return;
  // SetAlertMode5: only a camera/laser trigger plays the distinct "Red Alert" track; everything
  // else (incl. a guard sighting in a red-alert room) plays the normal "Alert" track. (#59)
  const buf = (redAlertMusic && assets.redAlertBuf) ? assets.redAlertBuf : assets.alertBuf;
  if (buf) {
    alertSource = audioCtx.createBufferSource();
    alertSource.buffer = buf;
    applyMusicLoop(alertSource, buf);   // intro once, then loop the body — issue #16
    alertSource.connect(audioOut());
    alertSource.start();
    return;
  }
  const t0 = audioCtx.currentTime;            // fallback sting
  for (const [i, freq] of [[0, 988], [0.14, 740], [0.28, 988]]) {
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'square'; osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.18, t0 + i);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + i + 0.12);
    osc.connect(gain); gain.connect(audioOut());
    osc.start(t0 + i); osc.stop(t0 + i + 0.13);
  }
}
function stopAlert() {
  alertPlaying = false;
  if (alertSource) { try { alertSource.stop(); } catch (e) {} alertSource = null; }
}

// Area music (SetAreaMusic6, RoomsMusic high nibble — data/musicradioconfig.asm):
// 0 = Theme of Tara, 1 = Sneaking Mission (the basements), 2 = TX-55 Metal Gear
// (room 118 and the final ladders 224-226), 4 = Beyond Big Boss (rooms 88-92 and 186-
// 187) — and while DestructionTimerOn the ROM forces Beyond Big Boss EVERYWHERE.
// The alert/boss tracks REPLACE the area track like the ROM's music switches, and the
// radio pauses it (resumed from the top here — a small divergence; the ROM driver
// resumes from the saved position).
// The FULL RoomsMusic byte table, verbatim from data/musicradioconfig.asm (non-Japanese branch).
// High nibble = music id (0 Tara / 1 Sneaking / 2 TX-55 / 4 Beyond Big Boss); bit 3 = incoming
// call (also in radio.json); bits 2-0 = IsolatedRoom (==1 -> shooting raises no alarm + binoculars
// disabled). Generated/verified by Tools/audit/audit-sound.mjs.
const ROOMS_MUSIC = [
  8,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,8,0,0,
  0,0,0,0,0,8,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,8,16,16,16,16,16,16,16,16,16,16,
  0,0,0,0,0,8,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,64,64,64,64,64,16,16,16,
  16,16,16,24,16,16,0,0,8,0,0,0,8,0,0,24,
  16,16,16,24,24,0,32,24,0,0,17,16,16,24,1,1,
  1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
  1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
  1,1,1,1,17,25,17,17,17,17,17,17,17,1,1,1,
  1,1,9,1,1,1,1,1,1,1,65,65,17,17,17,17,
  9,9,17,1,17,17,1,1,17,1,1,17,1,1,1,17,
  0,0,0,0,0,1,1,1,1,1,1,1,16,16,0,0,
  33,33,33,0,0,0,0,0,0,0,0,0,0,0,0,0,
  1,1,1,1,1,1,1,1,1,1,1,
];
// IsolatedRoom (ChkIsolatedRoom, Banks0123.asm:1038): RoomsMusic[room] & 7 == 1 -> shooting does
// not trigger the alarm (and binoculars are disabled). Used by chkAlertTrigger alongside RoomShotSecure.
const roomIsolated = (n) => ((ROOMS_MUSIC[n] || 0) & 7) === 1;
let areaMusicSrc = null, areaMusicBuf = null;
// The ROM plays each theme's one-time intro once, then loops an internal body marker — it never
// replays the intro (issue #16). Web Audio's whole-buffer loop replayed the intro every cycle ("the
// song restarts"). music-loops.json gives the body [start,end] per track; loop just that span so the
// intro plays once. Tracks with no entry fall back to looping the whole buffer (unchanged).
const MUSIC_LOOP_KEYS = new Map();   // buffer -> music-loops.json key, populated lazily once assets load
function musicLoopKeyFor(buf) {
  if (!MUSIC_LOOP_KEYS.size) {
    MUSIC_LOOP_KEYS.set(assets.taraBuf, 'tara');
    MUSIC_LOOP_KEYS.set(assets.sneakingBuf, 'sneaking');
    MUSIC_LOOP_KEYS.set(assets.tx55Buf, 'tx55');
    MUSIC_LOOP_KEYS.set(assets.escapeBuf, 'escape');
    MUSIC_LOOP_KEYS.set(assets.mercenaryBuf, 'mercenary');
    MUSIC_LOOP_KEYS.set(assets.foxhunterBuf, 'foxhunter');
    MUSIC_LOOP_KEYS.set(assets.alertBuf, 'alert');
    MUSIC_LOOP_KEYS.set(assets.redAlertBuf, 'red-alert');
  }
  return MUSIC_LOOP_KEYS.get(buf) || null;
}
function applyMusicLoop(src, buf) {
  src.loop = true;
  const L = musicLoops && musicLoops[musicLoopKeyFor(buf)];
  if (L && L.end > L.start && L.end <= src.buffer.duration + 0.05) {
    src.loopStart = L.start;
    src.loopEnd = Math.min(L.end, src.buffer.duration);
  }
}
function areaTrackFor(n) {
  if (destructionOn) return assets.escapeBuf || assets.taraBuf;   // the countdown override
  // InitLorryShooter forces the Alert track (0x32) in the lorry-ambush room without raising AlertMode.
  if (n === currentRoom && guards.some((g) => g.lorryShooter)) return assets.alertBuf || assets.taraBuf;
  const nib = (ROOMS_MUSIC[n] || 0) >> 4;                          // RoomsMusic high nibble (SetAreaMusic6)
  return (nib === 1 ? assets.sneakingBuf : nib === 2 ? assets.tx55Buf
        : nib === 4 ? assets.escapeBuf : assets.taraBuf) || assets.taraBuf;
}
function startAreaMusic() {
  if (!audioCtx || !assets.taraBuf || areaMusicSrc) return;
  if (alertPlaying || bossMusicSrc) return;        // those tracks replace the area music
  areaMusicBuf = demoMusic ? assets.taraBuf : areaTrackFor(currentRoom);   // SetDemoPlay3 forces 2Ch (#45)
  if (!areaMusicBuf) return;
  areaMusicSrc = audioCtx.createBufferSource();
  areaMusicSrc.buffer = areaMusicBuf;
  applyMusicLoop(areaMusicSrc, areaMusicBuf);     // loop the body span (intro plays once) — issue #16
  areaMusicSrc.connect(audioOut());
  areaMusicSrc.start();
}
// SFX 5Ch = "mute music": the ROM queues it in MusicToSet so the driver FADES the current track
// out rather than cutting it (CaptureSetup, logic/capturescene.asm:45-46). Web Audio has no driver
// fade, so ramp the master area-music gain down and stop at the end — audibly the same. (#86)
function fadeOutMusic(seconds = 1.0) {
  if (!areaMusicSrc || !audioCtx) { stopAreaMusic(); stopAlert(); return; }
  const src = areaMusicSrc, buf = areaMusicBuf;
  areaMusicSrc = null; areaMusicBuf = null;          // release the slot so a new track can start
  try {
    const g = audioCtx.createGain();
    src.disconnect(); src.connect(g); g.connect(audioOut());
    g.gain.setValueAtTime(1, audioCtx.currentTime);
    g.gain.linearRampToValueAtTime(0, audioCtx.currentTime + seconds);
    setTimeout(() => { try { src.stop(); } catch (e) {} }, seconds * 1000 + 50);
  } catch (e) { try { src.stop(); } catch (e2) {} }
  stopAlert();                                       // the alert TRACK fades with it
  return buf;
}
function stopAreaMusic() {
  if (areaMusicSrc) { try { areaMusicSrc.stop(); } catch (e) {} areaMusicSrc = null; areaMusicBuf = null; }
}
// Re-tune on room changes / the countdown arming: restart only when the track differs.
function updateAreaMusic() {
  if (!areaMusicSrc) return;
  if (demoMusic) return;                          // the attract demo pins Theme of Tara (#45)
  if (areaMusicBuf !== areaTrackFor(currentRoom)) { stopAreaMusic(); startAreaMusic(); }
}

// ---- Snake damage, death + restart -----------------------------------------

// Apply n damage unless Snake is in his post-hit i-frames (DamageDelayTimer). Life clamps at 0
// (DecrementLife_B); reaching 0 triggers the dead state (SetDead), else a hit blip + the i-frame
// blink (drawn in draw()) give feedback (the ROM has no blink — added here for legibility).
function damage(n, srcId) {
  if (snake.invulnTimer > 0) return;
  // ChkUsingArmor (logic/touchenemy.asm:181-187): the vest halves damage ONLY for enemy bullets
  // (ARMOR_HALVES: ID_SGUNNER_SHOT, ID_GUARD_BULLET, ID_BULLET_HORIZ..ID_TANK_BULLET). Body contact,
  // mines, explosions, and the boomerang (0x3F) are full damage even with armor on. (Issue #27.)
  if (selectedItem === SELECTED_ARMOR && ARMOR_HALVES.has(srcId)) n >>= 1;
  snake.life = Math.max(0, snake.life - n);
  snake.invulnTimer = INVULN_TICKS;
  if (snake.life === 0) { enterDead(); return; }
  playHit();
}

// ChkTouchEnemies → ChkTouchEnemy → TouchPlayer (logic/touchenemy.asm): each frame, clear the
// touched flag, then test Snake against the guard's ROM touch box. A STUNNED guard registers no
// touch at all (no flag, no damage — touchenemy.asm:103). A touch sets TOUCH_INFO bit 7 (read by
// the discovery paths: ChkSeePlayer2 for awake guards, ListenShotsChkTouch for sleeping ones) and
// damages Snake by ActorTouchDamage — damage() already models the DamageDelayTimer i-frames and
// the damage SFX. No alert-state gate: patrol, alert, and sleeping guards all hurt on contact.
const MIDBOSS_ID = { tank: ID_TANK, dozer: ID_BULLDOZER, arnold: ID_ARNOLD, ft: ID_FIRE_TROOPER };
// Every actor with bit 0 of COLLISION_CFG set, with his ID, in the order of EnemyList.
function touchables() {
  const out = [], add = (o, id) => out.push([o, id]);
  for (const g of [...guards, ...elevGuards]) { g.touched = false; if (!g.lorryHidden) add(g, g.id || ID_GUARD_SLOW); }
  for (const c of cameras) { c.touched = false; if (!c.laser && c.dying == null && c.status !== 2) add(c, ID_CAMERA); }
  for (const m of mines) if (!(m.exploding > 0)) add(m, ID_LAND_MINE);
  for (const b of barrels) add(b, ID_ROLLING_BARREL);
  for (const d of dogs) add(d, d.basement ? ID_DOG_BASEMENT : ID_DOG);
  for (const s of scorpions) add(s, ID_SCORPION);
  for (const b of bullets) add(b, b.srcId || ID_GUARD_BULLET);
  for (const b of boomerangs) add(b, ID_BOOMERANG);
  for (const l of laserShots) add(l, ID_LASER_SHOT);
  for (const p of prisoners) add(p, ID_PRISONER1);
  for (const s of tankShells) add(s, s.explode != null ? 0x41 : s.timer != null ? ID_TANK_SHELL_AIR : ID_TANK_SHELL_BOSS);
  for (const p of pitfalls) add(p, ID_PITFALL);
  for (const b of midBosses) if (b.dying == null) add(b, MIDBOSS_ID[b.kind]);
  for (const f of ftFlames) if (!f.hidden) add(f, ID_FLAME);
  for (const b of roofBridges) add(b, ID_BRIDGE);
  if (powerSwitch) add(powerSwitch, ID_POWER_SWITCH);
  if (duck) add(duck, ID_COWARD_DUCK);
  if (bigBoss) add(bigBoss, ID_BIG_BOSS);
  if (fakeMadnar) add(fakeMadnar, ID_FAKE_MADNAR);
  if (boss && !boss.inv) add(boss, boss.kind === 'sg' ? ID_SHOTGUNNER : ID_MACH_GUN_KID);     // InitShotGunner: his rolls disable it
  return out.sort((a, b) => (a[0].slot || 0) - (b[0].slot || 0));
}
// The positions are 8.8 fixed point: ChkArea compares the high bytes.
// In bytes: a tank at Y 21 has its box at 21 - 24 = 253, out of reach of a Snake at the top of the room.
const apart = (o, off, p) => Math.abs(((Math.floor(o) + off) & 0xFF) - Math.floor(p));
const inBox = (o, s) => apart(o.y, s.offY, snake.y) < s.distY && apart(o.x, s.offX, snake.x) < s.distX;
function chkTouchEnemies() {
  chkTouchLasers();                                            // ID_LASER
  for (const [o, id] of touchables()) {
    o.touched = false; o.punched = false;                      // `and 1Fh`: the marks of the previous iteration
    if (id === ID_PITFALL) {                                   // ChkPitfall / ChkTriggerPitfall
      const half = o.state === 'closed' ? 40 : o.size >> 1;
      const mid = (v) => o.state === 'open' ? ((v - 31) & ~1) + half : v;     // RENDER_DX/DY (made even when open) + half the hole
      if (Math.abs(snake.y - mid(o.y)) >= half || Math.abs(snake.x - mid(o.x)) >= half) continue;
      if (o.state === 'closed') { o.touched = true; continue; }
      snake.life = 0; enterDead(); return;                     // DecrementLife_B: no delay, no damage sound
    }
    if (id === ID_LASER_SHOT) { chkLaserShot(o); if (gameState === 'dead') return; continue; }
    if (punchNow && chkPunchEnemy(o, id)) continue;
    if (!inBox(o, touchShape(id))) continue;
    if (o.stunnedCnt > 0) continue;                            // a stunned guard registers no touch at all
    o.touched = true;                                          // TOUCH_INFO bit 7
    if (id === ID_BRIDGE) continue;                            // SetOnBridge
    if (id === ID_LAND_MINE) o.life = 0;
    if (id === ID_SCORPION) { if (!poisoned) { poisoned = true; playHit(); } continue; }     // the sting: no direct damage
    if (id === ID_PRISONER1 || id === ID_FAKE_MADNAR) continue;                              // TouchPlayer: harmless
    damage(o.dmg != null ? o.dmg : actorTouchDmg(id), id);
    if (gameState === 'dead') return;                          // SetDead has cleared the lists
  }
}

// SetDead: lock control, clear bullets, stop the alert, play the death tune, start the timer.
function enterDead() {
  snake.lastPose = playerSpriteKey();
  gameState = 'dead';
  snake.controlMod = CONTROL_DEAD; snake.anim = ANIM_DEAD;   // control mode 3 / death animation
  deadTimer = DEAD_TICKS + 1;        // this iteration still takes two ticks, the ones after it (DeadLogic) are light
  // SetDead empties SprShootsAtt, but LoadSnakeSprs fills it again from the shot structures before the next picture: the shots
  // and everything else in the room stay where they are, without moving on.
  stopAlert();
  stopAreaMusic();                    // SetDead: the death tune replaces the music
  // SetDead (logic/hud.asm:128-151) queues music 0x44 on the ONE music channel, so it replaces
  // WHATEVER is playing — boss music included. stopBossMusic() would restart the area track, so
  // drop the boss source directly; restart()/setRoom rebuilds the boss and its music.
  if (bossMusicSrc) { try { bossMusicSrc.stop(); } catch (e) {} bossMusicSrc = null; }
  snake.invulnTimer = 0;              // SetDead: DamageDelayTimer = 0
  playDead();
}

// GS_GameOver (Banks0123.asm:10410): once the dead animation (DeadTimer) ends, the PLAYING flag
// clears and the GAME OVER / CONTINUE F5 screen shows while the death music plays. F5 arms a
// continue (RestoreGameFlag); when the music finishes the game continues from the last checkpoint
// or RebootGames to the title. The "music finished" wait is GAME_OVER_TICKS — registered divergence, #35
function enterGameOver() {
  gameState = 'gameover';
  gameOverTimer = GAME_OVER_TICKS;
  continueArmed = false;
}
// RebootGame -> ResetGameStat: no continue -> stop the music and return to the title (a fresh start).
function rebootToTitle() {
  stopAreaMusic(); stopAlert(); stopBossMusic(); stopRadioNoise();
  alertMode = false; redAlertFlag = false;
  resetGameStat();
}

// DeadLogic end / RestoreGameStat: continue from the last checkpoint. The ROM reverts the whole
// progress (room, position, doors, equipment, ammo, rank) to the last SaveStatRooms snapshot — so
// items/doors/rank gained since the checkpoint are LOST — then respawns there with a fresh body.
function restart() {
  deadTimer = 0;
  bullets.length = 0;
  playerShots.length = 0;
  if (checkpointSnapshot) {                  // RestoreGameStat: roll back to the checkpoint
    stopAlarm();                             // StopAlert comes before SetAreaMusic2, which may arm the reinforcements again
    restoreProgress(checkpointSnapshot);     // sets gameState='play', setRoom, position, control mode
    // RestoreGameStat (checkpoints.asm:44-50) restores the buffered GameDataAreas — including the
    // checkpoint-time Life — and only zeroes DamageDelayTimer. NO refill: Snake resumes at the
    // (possibly damaged) life he had when he crossed into the checkpoint room. (#36)
    snake.invulnTimer = 0;                   // zero DamageDelayTimer (restoreProgress kept snake.life)
    stopWalkAnim(); snake.punchTimer = 0;
    escaped = false;
    startAreaMusic();
    return;
  }
  // No checkpoint yet (the intro was bypassed via ?room/#auto, or a dev spawn): the legacy respawn
  // at the intro landing / start room, keeping the current inventory.
  gameState = 'play';
  if (introCheckpoint) { snake.x = introCheckpoint.x; snake.y = introCheckpoint.y; snake.dir = 'up'; }
  else { snake.x = SPAWN_X; snake.y = SPAWN_Y; snake.dir = 'down'; }
  snake.state = 'idle';
  stopWalkAnim(); snake.punchTimer = 0;
  snake.maxLife = RANK_MAX_LIFE[snake.class];
  snake.life = snake.maxLife; snake.invulnTimer = 0;
  snake.controlMod = CONTROL_NORMAL; snake.anim = ANIM_NORMAL;   // back to walk (mode 0)
  escaped = false;
  poisoned = false;
  stopAlarm();
  setRoom(introCheckpoint ? 121 : manifest.start);   // rebuilds the guard/patrol, clears the alert
  startAreaMusic();
}

// Guard shot SFX 5 = Sfx_BulletShot (sounddata.asm:49, confirmed by InitMGunKidShot's
// `ld a,5` — decoded bullet-shot.wav); the old synth blip stays as the fallback.
function playShot() {
  if (!audioCtx) return;
  if (assets.bulletShotBuf) { playBuf(assets.bulletShotBuf); return; }
  const t0 = audioCtx.currentTime;
  const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
  osc.type = 'square'; osc.frequency.setValueAtTime(420, t0);
  osc.frequency.exponentialRampToValueAtTime(140, t0 + 0.08);
  gain.gain.setValueAtTime(0.12, t0);
  gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);
  osc.connect(gain); gain.connect(audioOut());
  osc.start(t0); osc.stop(t0 + 0.1);
}

// Damage SFX 0x10 (PlayDamageSfx, decoded damage.wav); a short synth blip if unavailable.
function playHit() {
  if (!audioCtx) return;
  if (assets.damageBuf) { playBuf(assets.damageBuf); return; }
  const t0 = audioCtx.currentTime;
  const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
  osc.type = 'square'; osc.frequency.setValueAtTime(180, t0);
  osc.frequency.exponentialRampToValueAtTime(70, t0 + 0.12);
  gain.gain.setValueAtTime(0.18, t0);
  gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.13);
  osc.connect(gain); gain.connect(audioOut());
  osc.start(t0); osc.stop(t0 + 0.14);
}

// Pickup SFX 0x24 (decoded pickup.wav); a short two-note synth chime if it isn't available.
function playPickup() {
  if (!audioCtx) return;
  if (assets.pickupBuf) { playBuf(assets.pickupBuf); return; }
  const t0 = audioCtx.currentTime;
  for (const [i, freq] of [[0, 660], [0.07, 990]]) {
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'square'; osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.1, t0 + i);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + i + 0.06);
    osc.connect(gain); gain.connect(audioOut());
    osc.start(t0 + i); osc.stop(t0 + i + 0.07);
  }
}

// Enemy-drop spawn SFX 0x25 (decoded spawn.wav); falls back to the pickup chime.
function playSpawn() {
  if (assets.spawnBuf) { playBuf(assets.spawnBuf); return; }
  playPickup();
}

// Empty-gun "click" when firing with no ammo (ChkHandGunShot SFX 0x15, decoded click.wav);
// a short synth tick if unavailable.
function playClick() {
  if (!audioCtx) return;
  if (assets.clickBuf) { playBuf(assets.clickBuf); return; }
  const t0 = audioCtx.currentTime;
  const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
  osc.type = 'square'; osc.frequency.setValueAtTime(1200, t0);
  gain.gain.setValueAtTime(0.06, t0);
  gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.03);
  osc.connect(gain); gain.connect(audioOut());
  osc.start(t0); osc.stop(t0 + 0.04);
}

// Death tune (decoded dead.wav, played once); a short descending sting if it isn't available.
function playDead() {
  if (!audioCtx) return;
  if (assets.deadBuf) { playBuf(assets.deadBuf); return; }
  const t0 = audioCtx.currentTime;
  for (const [i, freq] of [[0, 440], [0.18, 330], [0.36, 220]]) {
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'triangle'; osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.2, t0 + i);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + i + 0.16);
    osc.connect(gain); gain.connect(audioOut());
    osc.start(t0 + i); osc.stop(t0 + i + 0.17);
  }
}

// Draw the guard from its decoded spritesheet (guard.png/guard.json). A stunned guard is
// drawn upright in his frozen pose (the bounce comes from his shifted Y); a dead guard is
// already gone (guard === null). The "!" alert icon sits above an alerted guard.
function drawGuard() {
  for (const g of guards) if (turn(g)) drawGuardOne(g);
}
// Recolour guard.png for a room's sprite palette (ROM SetSprPal): the sheet is baked with ONE
// palette, but the ROM colours the guard via the room's SprsetPal — slot 2 (uniform) and 0x0D
// (face). guard-palettes.json gives the per-room target RGBs; swap the baked uniform/face pixels
// (the outline 0x0F is not set by any SprsetPal, so it stays). Cached per distinct palette.
const GUARD_SRC_UNIFORM = [40, 120, 40];    // WebExporter ExportGuard baked uniform (slot 2)
const GUARD_SRC_FACE = [216, 176, 104];     // baked face/hands (slot 0x0D)
// Every ActorSprColors3 actor uses these two slots; the exporter bakes the same source colours in all their sheets.
const roomSheet = (sheet) => guardPalettes ? sheetFor(sheet, guardPalettes.rooms[currentRoom]) : sheet;
function sheetFor(sheet, pal) {
  if (!sheet || !pal || (!pal.u && !pal.f)) return sheet;
  let cache = recolouredSheets.get(sheet);
  if (!cache) recolouredSheets.set(sheet, cache = new Map());
  const key = (pal.u || []).join(',') + '|' + (pal.f || []).join(',');
  if (cache.has(key)) return cache.get(key);
  const cv = document.createElement('canvas');
  cv.width = sheet.width; cv.height = sheet.height;
  const c = cv.getContext('2d');
  c.drawImage(sheet, 0, 0);
  const img = c.getImageData(0, 0, cv.width, cv.height), d = img.data;
  const u = pal.u || GUARD_SRC_UNIFORM, f = pal.f || GUARD_SRC_FACE;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    if (d[i] === GUARD_SRC_UNIFORM[0] && d[i + 1] === GUARD_SRC_UNIFORM[1] && d[i + 2] === GUARD_SRC_UNIFORM[2]) {
      d[i] = u[0]; d[i + 1] = u[1]; d[i + 2] = u[2];
    } else if (d[i] === GUARD_SRC_FACE[0] && d[i + 1] === GUARD_SRC_FACE[1] && d[i + 2] === GUARD_SRC_FACE[2]) {
      d[i] = f[0]; d[i + 1] = f[1]; d[i + 2] = f[2];
    }
  }
  c.putImageData(img, 0, 0);
  cache.set(key, cv);
  return cv;
}
// ACTOR.SpriteId, idxSprites 0-7: up, down, left, right, each with two walking frames; 8-11: standing.
const dirIndex = (d) => ROM_DIR_NAMES.indexOf(d);
function animateGuard(g, dir = g.dir) { g.wading = g.water; g.spr = dirIndex(dir) * 2 + ((g.anim >> 2) & 1); }      // AnimateGuard: bit 2 of ANIM_CNT
function guardLook(g, dir = g.dir) { g.wading = g.water; g.spr = 8 + dirIndex(dir); }                              // GuardLookDirection
function guardPose(g) {
  if (g.spr != null) return g.spr < 8 ? [ROM_DIR_NAMES[g.spr >> 1], 'walk' + (1 + (g.spr & 1))] : [ROM_DIR_NAMES[g.spr - 8], 'idle'];
  const moving = !g.asleep && g.stunnedCnt === 0 && g.stepping;
  const dir = g.asleep && !g.sentinel ? 'down' : g.face || g.dir;   // GuardSleeping's SpriteId 2; a sentinel keeps his
  return [dir, moving ? (g.walkPhase ? 'walk2' : 'walk1') : 'idle'];
}
function drawGuardOne(g) {
  if (g.lorryHidden) return;                  // hidden inside the lorry: no sprite
  const a = guardAtlas;
  const sheet = activeGuardSheet || guardSheet;
  if (!a || !sheet) { drawGuardFallback(g); return; }

  // ROM walk is a 2-frame Anim2FramesActor toggle: GuardWalk1 (walk1) <-> GuardWalk2 (walk2)
  // (ChangeGuardSprDir keeps SpriteId inside the walk pair). A stopped guard shows the dedicated
  // standing frame Guard<Dir> — phase-1 legs — set by GuardPatrolTurn (guard.asm:154,
  // SpriteId = Direction + 8); exported as '<dir>-idle'. Both patrol and alert (chase) animate
  // the walk; a frozen/stunned guard stands. A sleeping guard holds a static down pose
  // (GuardSleeping) with an animated "Zzz" sign.
  const [dir, state] = guardPose(g);
  const f = a.frames[dir + '-' + state] || a.frames[dir + '-idle'];
  if (!f) { drawGuardFallback(g); return; }
  const fw = a.frameWidth, waist = a.anchorY - 11;       // SprOffsets1: the head pair at Y - 1Bh, the legs at Y - 0Bh
  if (g.wading) {                                        // GuardWaterUp1...: the head pair twice, at Y - 10h / 0Fh (pictures.mjs --hunt --rooms 74)
    const h = a.frames[dir + '-walk1'] || f;             // one picture for both steps
    if (drawHalf !== 1) ctx.drawImage(sheet, h.x, h.y, fw, waist, Math.floor(g.x - a.anchorX), Math.floor(g.y - a.anchorY) + (g.spr < 8 && !(g.spr & 1) ? 11 : 12), fw, waist);
    return;
  }
  const top = drawHalf === 1 ? waist : 0, fh = (drawHalf === 0 ? waist : a.frameHeight) - top;

  ctx.drawImage(sheet, f.x, f.y + top, fw, fh,
                Math.floor(g.x - a.anchorX), Math.floor(g.y - a.anchorY) + top, fw, fh);
  if (drawHalf === 1) return;
  // Animated "Zzz" sign above the sleeping guard's head (ChkSleepyGuard's sign actor; SprZzz frames
  // cycled by AnimZzzSign — frame 0 fills the cell, 1/2 shrink as they drift up-and-right). The ROM
  // puts the sign actor at guard X, Y - 23h, and its sprite at SprOffsets19 (-8, -16) from there; the
  // guard's own sprite is at SprOffsets1 (-27, -8). So the sign's corner is (-8, -16) from the guard
  // sprite's corner: Y -23h - 8 + 27, X -16 + 8. (#15, #149)
  if (g.asleep && !alertMode && zzzImg && zzzMeta) {           // SnoringSymbolLogic: gone as soon as there is an alarm
    const zf = ZZZ_FRAMES[Math.max(0, g.zzzFrame)] % zzzMeta.frames, zw = zzzMeta.frameWidth, zh = zzzMeta.frameHeight;
    ctx.drawImage(zzzImg, zf * zw, 0, zw, zh,
                  Math.floor(g.x - a.anchorX) - 8, Math.floor(g.y - a.anchorY) - 16, zw, zh);
  }
}

// ?collision debug: tint every solid tile so the collision footprint is visible vs. the room art.
function drawCollisionOverlay() {
  const c = assets.collision;
  if (!c) return;
  ctx.fillStyle = 'rgba(255,0,0,.35)';
  for (let ty = 0; ty < c.height; ty++)
    for (let tx = 0; tx < c.width; tx++)
      if (c.solid[ty * c.width + tx]) ctx.fillRect(tx * 8, ty * 8, 8, 8);
}

function drawAlertSign() {
  if (!alertSign) return;
  const { x, y, red } = alertSign;
  const icon = red ? (alertIconRed || alertIcon) : alertIcon;   // red sign for a red alert
  if (icon) { ctx.drawImage(icon, x, y); return; }                       // decoded "!", see setAlertSign
  ctx.fillStyle = red ? '#ff0000' : '#ff3030';
  ctx.fillRect(x + 7, y + 2, 3, 7);
  ctx.fillRect(x + 7, y + 11, 3, 3);
}

// Fallback figure if the guard spritesheet is missing.
function drawGuardFallback(g) {
  const x = Math.round(g.x), y = Math.round(g.y);
  const top = y - 18 + (g.walkPhase ? 1 : 0);
  ctx.fillStyle = '#2f5a2f'; ctx.fillRect(x - 6, top + 4, 12, 10);
  ctx.fillStyle = '#caa07a'; ctx.fillRect(x - 4, top, 8, 6);
}

// ---- The full arsenal (ChkWeaponShot, logic/weaponuse.asm + logic/weapon/*.asm) -------------
// Every weapon fires into the shared 6-slot pool. Per-tick movement keeps the bullets'
// established literal-pixel convention (geometry exact, flight time 2x the 30Hz ROM);
// stationary fuses/explosions run at x2 tick counts so their REAL durations match the ROM.
const LAND_MINE = 6, MISSILE = 7;        // Enums.asm weapon ids (PLASTIC_BOMB declared above)
// The byte BEFORE each damage table (data/weapondamage.asm) is NOT a spawn cap — GetEmptyShotDat
// (weaponuse.asm:52-73) always scans all 6 slots with a hardcoded `ld b,6`. GetWeaponDamages
// (Banks0123.asm:1081-1094) fetches this byte for exactly one purpose: the djnz bound in
// ChkPlayerShots (damagetoenemy.asm:27-42), i.e. HOW MANY SLOTS ARE SCANNED FOR HITS. A grenade in
// slot 4 still flies and draws; it just can't damage anything.
// ROM quirk kept: the count comes from WeaponInUse, which is written alongside SelectedWeapon
// (Banks0123.asm:11493, logic/items.asm:260) — the weapon you have SELECTED, not the type of the
// shot being tested. (Was applied as a per-type spawn cap, capping grenades at 2 and mines at 3 on
// screen — issue #61.)
const WEAPON_SHOT_SLOTS = [0, 6, 6, 2, 1, 1, 3, 1];
const WEAPON_DMG = [0, 2, 2, 5, 0x0A, 5, 5, 5];   // damage vs guards (weapondamage.asm)
// ActorShapeExpl=1 -> ImpactAreasInfo row 1 (0,14h,0,14h): grenade/bomb/mine hits use a
// +-20px box; bullets/rocket/missile keep the projectile shape (GUARD_SHAPE).
const EXPL_SHAPE = boxOf(ACTOR_SHAPE_EXPL, ID_GUARD_SLOW);
// Per-enemy weapon damage (idxWeaponPow, data/weapondamage.asm): each weapon's table is
// indexed by ACTOR ID. Actors carrying their own dmgTable row override the guard-class
// WEAPON_DMG default — e.g. the Hind D is damaged ONLY by the grenade launcher.
function weaponDamage(t, type) {
  return (t.dmgTable && t.dmgTable[type] != null) ? t.dmgTable[type] : WEAPON_DMG[type];
}
// SMG_BulletSpeeds (logic/weapon/smg.asm:139, 8.8 fixed-point): the 8-step burst fan —
// straight, +-1.5, +-3 px drift across the facing axis.
// Decoding the table (4 dirs x 8 ranges x [speedY word, speedX word], 8.8 fixed): up/down carry
// the X drift {0,-1.5,-3,-1.5,0,+1.5,+3,+1.5}, while left/right carry the Y drift in the NEGATED
// order {0,+1.5,+3,+1.5,0,-1.5,-3,-1.5} — consistent rotational handedness. Applying the up/down
// order to every direction mirrored horizontal bursts. (#62)
const SMG_DRIFT = [0, -1.5, -3, -1.5, 0, 1.5, 3, 1.5];
const smgDrift = (burst, dir) =>
  (dir === 'left' || dir === 'right' ? -1 : 1) * SMG_DRIFT[burst - 1];
// GrenadeYOffsets (grenade.asm:131): the visual parabola indexed by the remaining timer.
const GRENADE_ARC = [16, 8, 0, -4, -8, -12, -16, -20, -24, -28, -32, -36, -38, -40,
                     -38, -36, -32, -28, -24, -20, -16, -12, -8, -4, 0];
// PBombDirOffset (plasticbomb.asm:80): bomb placement offset from the player, per facing.
const PBOMB_OFFSET = { up: [0, -0x10], down: [0, 8], left: [-0x0C, 0], right: [0x0C, 0] };
let smgTimer = 0, smgBurst = 0;   // SubMachGunTimer / BurstCnt
let shotsSheet = null, shotsMeta = null;   // shots.png / shots.json

const activeShotsOf = (t) => playerShots.filter((s) => (s.type || HAND_GUN) === t).length;
// GetEmptyShotDat (weaponuse.asm:52-73): the 6 shot structures are FIXED SLOTS and spawning takes
// the FIRST empty one. Our playerShots array compacts on removal, so each shot carries the slot it
// holds; only allocation and the slot-0 queries below depend on it. Returns -1 when the pool is full.
// ReserveShotSpr: the shots share 6 sprites (NumSprShot of the weapon). The last of the six is GrenaTargetAtt: once the
// grenade launcher has been in Snake's hands in this room it holds the target (or 0E1h, hidden: not free either).
const NUM_SPR_SHOT = [0, 1, 1, 2, 4, 4, 2, 4];
let targetSprite = false;
function allocShotSlot(id) {
  let left = targetSprite ? 5 : 6;
  for (const p of playerShots) left -= NUM_SPR_SHOT[p.type || HAND_GUN];
  if (NUM_SPR_SHOT[id] > left) return -1;
  for (let s = 0; s < PLAYER_SHOT_MAX; s++)
    if (!playerShots.some((p) => p.slot === s)) return s;
  return -1;
}
// Rocket / plastic bomb / missile hard-wire themselves to slot 0 and refuse to fire unless it is
// free — `ld a,(PlayerShotsList) / and a / ret nz` (rocket.asm:23, plasticbomb.asm:22, missile.asm:23).
// So a lingering handgun bullet or grenade in slot 0 blocks them. (Was gated on "no shot of my own
// type exists" — issue #63.)
const shotSlot0Free = () => !playerShots.some((p) => p.slot === 0);

// ChkWeaponShot (weaponuse.asm:8): the per-frame fire dispatch. No weapons in elevators
// (rooms >= 224), water, or the box; fireQueued = ControlsTrigger, held 'fire' = ControlsHold.
function chkWeaponShot() {
  const trig = fireQueued; fireQueued = false;
  if (!selectedWeapon) return;
  if (currentRoom >= 224 || currentRoom === 204) return;     // lifts and ladders, and hanging from the parachute
  if (snake.anim === ANIM_WATER || snake.anim === ANIM_DEEP_WATER || snake.anim === ANIM_BOX) return;
  switch (selectedWeapon) {
    case HAND_GUN:         if (trig) fireBullet(HAND_GUN, 0); break;
    case SUB_MACHINE_GUN:  chkSmgShot(); break;
    case GRENADE_LAUNCHER: if (trig) fireGrenade(); break;
    case ROCKET_LAUNCHER:  if (trig) fireRocket(); break;
    case PLASTIC_BOMB:     if (trig) placeBomb(); break;
    case LAND_MINE:        if (trig) placeMine(); break;
    case MISSILE:          if (trig) fireMissile(); break;
  }
}

// Common ammo/pool gate. Returns the SLOT the new shot occupies, or -1 if it can't fire — the pool
// is the shared 6 slots (GetEmptyShotDat), with no per-weapon spawn cap (#61).
function takeAmmo(id, consumable) {
  const ammo = weapons.get(id) || 0;
  if (ammo <= 0) { if (id <= SUB_MACHINE_GUN) playClick(); return -1; }  // click only for guns
  const slot = allocShotSlot(id);
  if (slot < 0) return -1;
  weapons.set(id, ammo - 1);                          // DecItemUnits
  if (consumable && ammo - 1 <= 0) { snake.heldPose = playerSpriteKey(); weapons.delete(id); selectedWeapon = 0; weaponInUse = id; }   // use type 1: out of the inventory, and no weapon selected
  return slot;
}

// ChkHandGunShot / chkSMGShot's shared bullet (range 0x10, kills by contact, suppressor SFX).
function fireBullet(id, drift) {
  const slot = takeAmmo(id, false);
  if (slot < 0) return;
  const d = DELTA[snake.dir];
  const vertical = snake.dir === 'up' || snake.dir === 'down';
  newShot({
    type: id, status: 0, dir: snake.dir, slot,
    x: snake.x, y: snake.y - PLAYER_SHOT_GUN_Y,
    yAlt: snake.y,                       // "Player shots use two Ys (Y and Y - 14)"
    vx: vertical ? drift : d.dx * PLAYER_SHOT_SPEED,
    vy: vertical ? d.dy * PLAYER_SHOT_SPEED : drift,
    range: PLAYER_SHOT_RANGE,
  });
  playBuf(invSuppressor ? assets.silencerBuf
                        : (id === SUB_MACHINE_GUN ? assets.smgBuf : assets.handgunBuf));
  if (gameState === 'play' && !invSuppressor) chkAlertTrigger();
}

// ChkSMGShot (smg.asm:25): fire HELD -> a bullet every 2 iterations, the burst counter
// cycling 1..8 through the SMG_BulletSpeeds fan; releasing fire resets both counters.
function chkSmgShot() {
  if (!held.has('fire')) { smgTimer = 0; smgBurst = 0; return; }
  if ((tickCounter & 1) !== 0) return;        // ChkSMGShot runs per ROM iteration
  if (++smgTimer < 2) return;
  smgTimer = 0;
  smgBurst = (smgBurst % 8) + 1;
  fireBullet(SUB_MACHINE_GUN, smgDrift(smgBurst, snake.dir));
}

// ChkGrenadeShot (grenade.asm:8): a lobbed grenade — the REAL position (yAlt) moves at +-3
// on the facing axis; the DRAWN Y adds the GrenadeYOffsets parabola; flies over tiles.
function fireGrenade() {
  const slot = takeAmmo(GRENADE_LAUNCHER, false);
  if (slot < 0) return;
  const d = DELTA[snake.dir];
  newShot({
    type: GRENADE_LAUNCHER, status: 0, timer: 0x18, slot,
    x: snake.x, y: snake.y - 16, yAlt: snake.y - 16,
    vx: d.dx * 3, vy: d.dy * 3,
  });
  playBuf(assets.grenadeThrowBuf);                    // SFX 0x12
}

// ChkFireRocket (rocket.asm:8): one at a time, +-5 straight, kills by contact in flight.
function fireRocket() {
  if (!shotSlot0Free()) return;                       // ld a,(PlayerShotsList) / and a / ret nz
  const slot = takeAmmo(ROCKET_LAUNCHER, false);
  if (slot < 0) return;
  const d = DELTA[snake.dir];
  newShot({
    type: ROCKET_LAUNCHER, status: 0, dir: snake.dir, slot,
    x: snake.x, y: snake.y - 16, yAlt: snake.y,
    vx: d.dx * 5, vy: d.dy * 5,
  });
  playBuf(assets.rocketBuf);                          // SFX 0x13
}

// ChkPBombShot (plasticbomb.asm:7): placed one step ahead, fused 0x30 iterations.
function placeBomb() {
  if (!shotSlot0Free()) return;                       // slot 0 only (plasticbomb.asm:22)
  const slot = takeAmmo(PLASTIC_BOMB, true);
  if (slot < 0) return;
  const o = PBOMB_OFFSET[snake.dir];
  newShot({
    type: PLASTIC_BOMB, status: 0, timer: 0x30, slot, // the ROM's 0x30-iteration fuse
    x: snake.x + o[0], y: snake.y + o[1], vx: 0, vy: 0,
  });
  playBuf(assets.bombSetBuf);                         // SFX 0x17
}

// ChkLMineShot (mine.asm:7): armed at Snake's spot, passive, kills by contact (max 3).
function placeMine() {
  const slot = takeAmmo(LAND_MINE, true);
  if (slot < 0) return;
  newShot({ type: LAND_MINE, status: 0, slot, x: snake.x, y: snake.y, vx: 0, vy: 0 });
  playBuf(assets.bombSetBuf);                         // SFX 0x17 (shared set sound)
}

// ChkMissileShot (missile.asm:8): one remote missile; the direction keys steer it
// (ControlMissile) and Snake FREEZES while it flies (NormalCtrl returns on shot ID 7).
function fireMissile() {
  if (!shotSlot0Free()) return;                       // slot 0 only (missile.asm:23)
  const slot = takeAmmo(MISSILE, true);
  if (slot < 0) return;
  const d = DELTA[snake.dir];
  newShot({
    type: MISSILE, status: 0, dir: snake.dir, slot,
    x: snake.x, y: snake.y - 0x10, yAlt: snake.y,
    vx: d.dx * 4, vy: d.dy * 4,
  });
  playBuf(assets.missileBuf);                         // SFX 0x14
}

// A target (guard/prisoner/boss) inside the shot's impact shape, or null (ChkEneHitByShot's
// |actorY+offY−shotY| < distY then the X test, both strict). `explosion` picks the
// ActorShapeExpl shapes (guards/prisoners shape 1 = ±20; MGK shape 0x1B = ±20/±16) vs the
// projectile shape 0 box.
// ChkPlayerShots (damagetoenemy.asm:7-42) only scans the FIRST N shot slots for hits, where N is
// the header byte of the weapon in use — and bails out entirely when no weapon is in use
// (`ld a,(WeaponInUse) / and a / ret z`). A shot parked in a higher slot still flies and draws, it
// just can't damage anything. (#61)
function shotCanDamage(b) {
  if (b.slot == null) return true;                 // room actors / synthetic shots aren't pooled
  return b.slot < (WEAPON_SHOT_SLOTS[selectedWeapon || weaponInUse] || 0);
}
function shotTargetsAll(b, explosion) {
  const out = [];
  if (!shotCanDamage(b)) return out;
  for (const t of [...guards, ...elevGuards, ...prisoners, boss, ...scorpions, powerSwitch, ...cameras, ...jetpacks, ...dogs,
                   duck, ...midBosses, ...ftFlames, hindD, bigBoss, fakeMadnar, ...barrels, mgAlive ? metalGear : null]) {
    if (!t) continue;
    if (t.hidden) continue;                    // a flame that was pulled in: COLLISION_CFG 0
    if (t.dying != null) continue;             // already exploding — KillActor cleared COLLISION_CFG
    if (t === boss && boss.inv) continue;     // the Shotgunner's rolls disable collisions
    if (cameras.includes(t) && (t.laser || t.status === 2)) continue;   // InitCameraLaser / RenderCamera: COLLISION_CFG 0
    if (t.shotsOff || t.lorryHidden) continue; // COLLISION_CFG bit1 off (Arnold's bounce / hidden lorry shooter)
    // explosions use the actor's ActorShapeExpl box when it has its own (e.g. the Hind
    // D's shape 5); bullets use ActorShapeProject (shotShape).
    const shape = explosion ? (t.explShape ||
                               (t === boss && boss.kind === 'mgk' ? MGK_EXPL_SHAPE : EXPL_SHAPE))
                            : (t.shotShape || GUARD_SHAPE);
    if (apart(t.y, shape.offY, b.y) < shape.distY && apart(t.x, shape.offX, b.x) < shape.distX) out.push(t);
  }
  return out;
}
// ChkHitEnemies (logic/damagetoenemy.asm:57-77) runs ChkEneHitByShot for EVERY one of the 16
// EnemyList slots, so a single shot can hit multiple overlapping actors. A bullet is removed
// after its hit (small ActorShapeProject box → effectively one), but the grenade/plastic-bomb
// blast box is large and damages ALL enemies inside it — see explodeShot (#30).
// ChkHitEnemies does not stop at the first enemy: everybody the shot touches in this iteration is hurt, and only then
// the shot is gone. Returns whether it hit anything (an actor that takes no damage counts: the shot stops there).
function hurtTargets(b, type, explosion) {
  // ChkEneHitByShot wipes the mark of the shot before it, hit or no hit: Arnold is not pushed back when another bullet is
  // still on its way in a later place.
  if (shotCanDamage(b)) for (const a of midBosses) if (!a.shotsOff) a.hitBy = 0;
  const hit = shotTargetsAll(b, explosion);
  for (const t of hit) { t.life = Math.max(0, t.life - weaponDamage(t, type)); t.hitBy = type; }
  return hit.length > 0;
}

// The explode transition. ONLY the grenade and the plastic bomb open the ROM's
// one-iteration blast window (GrenadeExplode/PBombTimer set KILL_BY_CONTACT=1 around the
// status change); the contact-triggered explosions (RocketExplode / MineExplode /
// MissileExplode) CLEAR it — their damage was the contact hit itself, no double hit.
function explodeShot(b, medium) {
  b.status = 2;
  b.medium = medium;
  b.timer = 0x0F;                                      // explosion frames (ROM 0xF iterations)
  playBuf(b.type === PLASTIC_BOMB || b.type === LAND_MINE ? assets.bombExplosionBuf  // SFX 0x1C
                                                          : assets.explosionBuf);    // SFX 0x1A
  if (gameState === 'play') chkAlertTrigger();         // explosions are loud
  // hitEnemies: the blast damages EVERY enemy whose body overlaps the box (the grenade and the bomb, #30).
  if (b.type === GRENADE_LAUNCHER) b.blast = true;
}

// ChkBasementWall / ChkDoorLorry (logic/doors/opendoor.asm:165, :332), from ChkDoors: an EXPLODING plastic bomb whose position
// sits in the open area opens it. They look at the first shot place only (PlayerShotsList).
function bombOpensDoor(d) {
  const lock = d.lock || 0, t = doorTypes[String(d.type)];
  if ((lock !== 16 && lock !== 11) || !t || snake.anim === ANIM_BOX) return false;
  const b = playerShots.find((s) => !s.slot && s.type === PLASTIC_BOMB && s.status === 2);
  if (!b) return false;
  const dy = fl8(b.y) - (d.y + t.openOffY), dx = fl8(b.x) - (d.x + t.openOffX);
  return dy >= 0 && dy < t.openNY && dx >= 0 && dx < t.openNX;
}
const fl8 = (v) => Math.floor(v) & 0xff;

// PlayerShotsLogic (weaponuse.asm:169) — per-type shot ticks in the shared pool.
function updatePlayerShots() { movePlayerShots(); hitEnemies(); }      // for the tests; playIteration moves the enemies in between
// ChkPlayerShots (damagetoenemy.asm): the shots with KILL_BY_CONTACT, after all actors have moved.
function hitEnemies() {
  for (const b of [...playerShots].sort((p, q) => (p.slot || 0) - (q.slot || 0))) {
    const i = playerShots.indexOf(b), type = b.type || HAND_GUN;
    if (type === PLASTIC_BOMB) {               // KILL_BY_CONTACT from the end of the fuse up to and including PBombExplode: it hits twice
      if (!b.blast) continue;
      hurtTargets(b, type, true);
      if (b.status === 1) chkMetalGearBomb(b); // `dec a / jr nz,NoDamage`: only the first of the two counts for Metal Gear
    } else if (type === GRENADE_LAUNCHER) {
      if (b.blast) { b.blast = false; hurtTargets(b, type, true); }        // one iteration only
    } else if (b.status === 2) continue;
    else if (hurtTargets(b, type, type === LAND_MINE)) {
      if (type <= SUB_MACHINE_GUN) playerShots.splice(i, 1);               // RemoveShot
      else b.status = 1;                       // rocket, missile, mine: they explode in the next iteration
    }
  }
}
// SetShotSpr: his figure only follows him here. A shot that ends against a wall is seen for two more iterations where it was before.
// A new shot is in the list before its first step: one that hits a wall in that step is never shown any further.
function newShot(b) { showShot(b); playerShots.push(b); }
function showShot(b) { b.shownX = b.x; b.shownY = b.y; }
function movePlayerShots() {
  for (const s of playerShots) if (s.slot != null) shotStatus[s.slot] = shotRomStatus(s);      // stays behind for listenShotsChkTouch
  const c = assets.collision;
  const solidAt = (x, y) => {
    const tx = (x & 0xFF) >> 3, ty = (y & 0xFF) >> 3;
    if (c && ty >= c.height) return true;              // RoomTileBuffer is 0 below the 24 rows, and tile 0 is solid
    return !!(c && liveSolid()[ty * c.width + tx]);
  };
  const offscreen = (b) => b.x < 9 || b.x >= 248 || b.y < 0 || b.y >= 184;  // ChkShotBoundaries
  // ChkShotCollision/A (weaponuse.asm:338-356) for the rocket/missile: probe the shape-2
  // LEADING-EDGE points in the travel direction (BoxColliderDat size 2), and detonate only
  // when BOTH rows — the sprite Y AND the ground Y_Alt — collide (RocketMove falls through
  // unless the first check hits, then requires the second). A point-test OR'ed across the
  // rows made a missile fired sideways from under a wall explode instantly (the wall
  // overhead collided at the sprite row; user-reported — not the original behaviour).
  const SHOT_PROBES = {                     // size/shape 2: [oy, ox] pairs per direction
    up:    [[-5, -4], [-5, 3]],
    down:  [[4, -4], [4, 3]],
    left:  [[-4, -5], [3, -5]],
    right: [[-4, 4], [3, 4]],
  };
  const shotHits = (b, y) =>
    (SHOT_PROBES[b.dir] || []).some(([oy, ox]) => solidAt(b.x + ox, y + oy));

  for (let i = playerShots.length - 1; i >= 0; i--) {
    const b = playerShots[i];
    const type = b.type || HAND_GUN;

    // The explosion animation (Small/MedExplosionLogic): frames at timer >= 0xA / >= 5 / else.
    if (b.status === 2) {
      b.blast = false;
      if (--b.timer <= 0) playerShots.splice(i, 1);
      showShot(b);
      continue;
    }
    if (b.status === 1) { explodeShot(b, type !== LAND_MINE); continue; }   // RocketExplode / MissileExplode / PBombExplode / MineExplode

    switch (type) {
      case HAND_GUN:
      case SUB_MACHINE_GUN: {                          // PlayerBulletLogic: the same BOTH-rows
        b.x += b.vx; b.y += b.vy;                      // directional probe as the rocket
        if (b.yAlt != null) b.yAlt += b.vy;            // (ChkShotCollision + ChkShotCollisionA)
        const wall = b.yAlt != null ? (shotHits(b, b.y) && shotHits(b, b.yAlt))
                                    : solidAt(b.x, b.y);   // synthetic probes: point test
        if (--b.range <= 0 || offscreen(b) || wall) playerShots.splice(i, 1);
        showShot(b);
        break;
      }
      case GRENADE_LAUNCHER: {                         // MoveGrenade: the visual parabola
        if (--b.timer <= 0) { explodeShot(b, false); break; }   // GrenadeExplode
        b.x += b.vx; b.yAlt += b.vy;
        b.y = b.yAlt + GRENADE_ARC[Math.min(b.timer, GRENADE_ARC.length - 1)];
        if (offscreen(b)) playerShots.splice(i, 1);    // no tile collision, no contact kill
        showShot(b);
        break;
      }
      case ROCKET_LAUNCHER:
      case MISSILE: {                                  // RocketMove / ControlMissile
        if (type === MISSILE && missileDirTrigger) steerMissile(missileDirTrigger);     // in the iteration of the launch too
        b.x += b.vx; b.y += b.vy; b.yAlt += b.vy;
        // The wall ends the flight, but the missile still hits what is there in this iteration (hitEnemies): that is how it
        // reaches the power switch in the wall of rooms 37 and 110. (#26)
        if (shotHits(b, b.y) && shotHits(b, b.yAlt)) { b.status = 1; break; }
        if (offscreen(b)) { playerShots.splice(i, 1); break; }
        showShot(b);
        break;
      }
      case PLASTIC_BOMB: {                             // PBombTimer -> PBombExplode
        if (--b.timer <= 0) { b.status = 1; b.blast = true; }
        break;
      }
      // LAND_MINE: MineDummy, armed until contact (any actor, a prisoner too)
    }
  }
}

// ControlMissile (missile.asm:112): a direction TRIGGER re-aims the flying missile.
function steerMissile(dir) {
  const m = playerShots.find((s) => s.type === MISSILE && s.status === 0);
  if (!m) return;
  m.dir = dir;
  const d = DELTA[dir];
  m.vx = d.dx * 4; m.vy = d.dy * 4;                    // MissileIniSpeed +-4
}

// SetGrenaTargetSpr (Banks0123.asm:9937): with the GRENADE LAUNCHER selected, a white
// crosshair (SprGrenade's "target point" sprite, pattern 0x18) marks the landing spot at
// the TargetXYOffsets per facing. Hidden in cardboard-box mode, in rooms >= 224 (the
// ladder/elevator set — and room 204's parachute wall), and when Snake stands too close
// to the throw's room edge (the per-facing bound checks).
const GRENADE_TARGET = {        // [offX, offY, visible?] (TargetXYOffsets, signed bytes)
  up:    [-7, -84, (s) => s.y >= 0x38],
  down:  [-7,  54, (s) => s.y < 0x80],
  left:  [-78, -16, (s) => s.x >= 0x50],
  right: [ 60, -16, (s) => s.x < 0xC0],
};
function drawGrenadeTarget() {
  if (selectedWeapon !== GRENADE_LAUNCHER) return;
  if (currentRoom === 204 || currentRoom >= 224) return;
  if (snake.anim === ANIM_BOX) return;
  const t = GRENADE_TARGET[snake.dir];
  if (!t || !t[2](snake)) return;
  const f = shotsMeta && shotsMeta.frames.target;
  if (f && shotsSheet)
    ctx.drawImage(shotsSheet, f.x, f.y, f.w, f.h,
                  Math.floor(snake.x + t[0]), Math.floor(snake.y + t[1]), f.w, f.h);
}

// Draw the shots from shots.png (bullets stay the small dot, like the ROM's tiny pattern).
function drawPlayerShots() {
  for (const b of [...playerShots].sort((p, q) => (q.slot || 0) - (p.slot || 0))) {        // the first shot is on top
    const type = b.type || HAND_GUN;
    const x = Math.floor(b.shownX ?? b.x), y = Math.floor(b.shownY ?? b.y);
    if (type <= SUB_MACHINE_GUN) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x - 1, y - 1, 2, 2);
      continue;
    }
    let key;
    // GrenadeExplode & co. do not call SetShotSpr: for that one iteration (timer still 0xF) the shot
    // itself stays on screen, so frame 1 shows for 5 iterations.
    if (b.status === 2 && b.timer < 0x0F) {            // explosion frames (timer >= 0xA / 5)
      const f = b.timer >= 0x0A ? 1 : (b.timer >= 5 ? 2 : 3);
      key = (b.medium ? 'mexp-' : 'sexp-') + f;
    } else if (type === GRENADE_LAUNCHER) key = 'grenade';
    else if (type === ROCKET_LAUNCHER) key = 'rocket-' + b.dir;
    else if (type === PLASTIC_BOMB) key = 'bomb';
    else if (type === LAND_MINE) key = 'mine';
    else key = 'missile-' + b.dir;
    const f = shotsMeta && shotsMeta.frames[key];
    if (f && shotsSheet) {
      // Every 16 pixels are a sprite with an 8-bit X: what sticks out on the left is seen on the right.
      for (let i = 0; i < f.w; i += 16) { const w = Math.min(16, f.w - i); ctx.drawImage(flash15(shotsSheet), f.x + i, f.y, w, f.h, (x - (f.w >> 1) + i) & 255, y - (f.h >> 1), w, f.h); }
    } else {
      ctx.fillStyle = '#f8d030';
      ctx.fillRect(x - 2, y - 2, 4, 4);
    }
  }
}

// Draw each guard bullet from the decoded sprite (centered on its position), or a small
// fallback dot if guard-bullet.png isn't available. Shotgun blasts (sgAge) draw their
// expanding pellet frame four times, spreading apart (the ROM's 4-copy attr rows —
// ShotGunShot1-3 — at growing offsets; the spread distance is not yet the real idxSprOffsets: #142).
function drawBullets() {
  for (const b of bullets) {
    if (!turn(b)) continue;
    const x = Math.floor(b.x), y = Math.floor(b.y);        // the sprite takes the integer part of the 8.8 position
    if (x < 8) continue;                                   // sprite X = X - 8 wraps to 255: off the right edge
    if (b.sgAge != null && sgSheet && sgMeta) {
      // ShotGunShot1-3 (data/actorspriteattr.asm) start with 95h = the shared SprOffsets5 row,
      // whose four entries are ALL (-8,-8): the four sprites stack on one spot (colour layers),
      // so the blast is ONE 16x16 frame centred on the actor — it does not spread. (#142: the old
      // `min(8, age>>2)` fan had no ROM counterpart.) ShotGunnerShot swaps frames at Wait 7/14/21
      // iterations (= 14/28/42 ticks here). Frame 4 (ShotGunShot4, a 32x32 four-pattern block at
      // (-16,-16)..(0,0)) is not in sgunner.png yet, so it still shows frame 3 — tracked on #142.
      // Frame 4 (Wait >= 21 iterations = sgAge >= 42 ticks): ShotGunShot4 places four DIFFERENT
      // 16x16 patterns at (-16,-16), (-16,0), (0,-16), (0,0) — one 32x32 block whose top-left is
      // (X-16, Y-16). Used once sgunner.json carries a 32x32 `pellet4` cell (WebExporter, #142);
      // until then frame 3 stands in, and warnMissingPellet4 says so once.
      const f4 = b.sgAge >= 42 && sgMeta.frames.pellet4;
      if (f4) { ctx.drawImage(sgSheet, f4.x, f4.y, f4.w, f4.h, x - 16, y - 16, f4.w, f4.h); continue; }
      if (b.sgAge >= 42) warnMissingPellet4();
      const f = sgMeta.frames['pellet' + (b.sgAge < 14 ? 1 : (b.sgAge < 28 ? 2 : 3))];
      ctx.drawImage(sgSheet, f.x, f.y, f.w, f.h, x - 8, y - 8, f.w, f.h);
      continue;
    }
    if (guardBulletImg) {
      ctx.drawImage(guardBulletImg, x - (guardBulletImg.width >> 1), y - (guardBulletImg.height >> 1));
    } else {
      ctx.fillStyle = '#f8f0a8';
      ctx.fillRect(x - 1, y - 1, 2, 2);
    }
  }
}

let lagTicks = 0;                       // frames the original skips because an iteration takes too long
function update() {
  if (roomLoadTicks > 0) { roomLoadTicks--; return; }   // loading: not even TickCounter runs
  // InterruptTick (Banks0123.asm:456): a frame that arrives while the last iteration still runs is skipped, TickCounter
  // included. The Z80 cannot do the Fire Trooper and his eight flames in one frame: every iteration in his room takes
  // 3 frames instead of 2, from the end of his speech until he is gone (measured in a video of the original).
  if (lagTicks > 0) { lagTicks--; return; }
  tickCounter = (tickCounter + 1) & 0xff;   // TickCounter — bit 0 drives the red damage flash
  if (gameState === 'text' ? mgBlast != null : (tickCounter & 1) === 0) destructShown = destructTimer;      // TextBoxPatch: a text leaves the screen as it was
  // ControlsTrigger lasts one iteration: a button pressed while the game stands still does nothing afterwards.
  if (gameState !== 'play') { fireQueued = false; punchQueued = false; missileDirTrigger = null; ladderDirTrigger = null; }
  if (demoActive && demoTutorialCnt > 0 && --demoTutorialCnt === 0) { endDemo(); return; }      // DemoControler: 0FFh
  if (gameState === 'title') { titleTick(); return; }      // the boot sequence (GameStatus 0/1)
  if (gameState === 'menu') { menuTick(); return; }   // equipment menu open (GameMode 2/3): play paused
  if (gameState === 'text') { updateTextBox(); return; }   // GAME_MODE_TEXT_BOX: play is paused
  if (gameState === 'radio') { radioTick(); return; } // GameMode 4: the transceiver runs instead of play
  if (gameState === 'binoculars') { binocularsTick(); return; }  // GameMode 8: the recon telescope
  if (gameState === 'elevator') { elevatorTick(); return; }  // GameMode 6: the moving elevator
  // GAME_MODE_OPEN_DOOR (enterdoor.asm:53): while a door the player walked/punched into erases, the
  // whole game is paused (it is not GS_Playing) — only the door animates — until SetDoorOpen. (#105)
  if (gameState === 'opendoor') {
    if ((tickCounter & 1) === 0) {
      callTickCounter = tickCounter >> 1;
      if (radioCallFlag === 1 && (callTickCounter & 15) === 0) playCallRing();
    }
    // GS_DemoPlay (Banks0123.asm:10212) runs DemoControler every iteration, whatever the GameMode: the recorded
    // controls go on while the door opens.
    if (demoActive && (tickCounter & 1) === 0) { demoControlTick(); if (!demoActive) return; }
    if ((tickCounter & 1) === 0) updateDoors();
    if (!activeDoors.some((d) => d.opening && d.playerOpening)) gameState = 'play';   // SetDoorOpen -> resume
    return;
  }
  if (gameState === 'capture') {                             // CaptureSceneLogic, then EnemiesLogic: the others go on
    captureTick();
    if (gameState !== 'play' && (tickCounter & 1) === 0) enemiesLogic();      // not when he is in the cell
    return;
  }    // GameMode 0xB: the capture scene
  if (gameState === 'madnarlate') { madnarLateTick(); return; }
  if (gameState === 'lorry') { lorryTick(); return; }        // GameMode 5: the moving lorry
  if (gameState === 'ending') { endingTick(); return; }      // EndingLogic: the escape cinematic
  // GS_GameOver: its own GameStatus (PlayModeLogic does NOT run — no incoming-call cycle here). Wait
  // the F5 window, then continue from the checkpoint (RestoreGameFlag) or RebootGame to the title. (#35)
  if (gameState === 'gameover') {
    if (--gameOverTimer <= 0) { if (continueArmed) restart(); else rebootToTitle(); }
    return;
  }
  // CONTROL_INTRO: the scripted infiltration. IntroSceneLogic runs in ROM ITERATIONS (the
  // ~30Hz game-logic rate — see chkIncomingCall's pacing note), and its counts and speeds
  // (0x100 dive / 0x200 swim / 0x188 climb, the 0x40-style waits) are literal per-iteration
  // values — so the tick is gated to every other 60Hz frame, not halved per-tick.
  if (gameState === 'intro') { if ((tickCounter & 1) === 0) introTick(); return; }
  if ((tickCounter & 1) === 0 && midBosses.some((b) => b.kind === 'ft' && b.dying == null)) lagTicks = 1;
  if (gameState === 'dead') {
    // DemoControler: the recorded keys go on, one iteration per tick here. The first tick still belongs to the iteration in which he died.
    if (demoActive && deadTimer <= DEAD_TICKS) { demoControlTick(); if (!demoActive) return; }
    if (--deadTimer <= 0) { if (demoActive) { endDemo(); return; } enterGameOver(); }   // DeadLogicEnd: PlayingFlag 0 -> GS_GameOver, or the demo ends
    if ((tickCounter & 1) === 0) chkIncomingCall();
    return;
  }
  // The game runs at 30 iterations a second: InterruptTick does the work of one iteration in two frames. So all of
  // PlayModeLogic runs on the first frame of the two, and the second frame only draws (see inBetween).
  if ((tickCounter & 1) !== 0) return;
  playIteration();
}

// PlayModeLogic (Banks0123.asm:12148), in its own order.
function playIteration() {
  snake.entryPose = null;
  markPositions();
  chkAlarmEnd();
  if (snake.invulnTimer > 0) snake.invulnTimer--;      // DamageDelayTimer
  chkIncomingCall();
  // Attract demo (GS_DemoPlay): the recorded controls. The demo may end here (0FFh) -> back to the title.
  if (demoActive) {
    // DemoControler also ran in the iteration of GAME_MODE_NEXT_ROOM, which we do not have.
    if (demoRoom !== currentRoom) { demoRoom = currentRoom; demoControlTick(); if (!demoActive) return; fireQueued = false; punchQueued = false; }
    demoControlTick(); if (!demoActive) return;
  }
  destructTick();       // DecNukeTimer (the self-destruct countdown)
  if (gameState !== 'play') return;
  flushRoomEntryInit(); // SetupEnemyRoom, now that Snake sits at the room's entry point (#113)
  pendingExit = null; punchNow = false;
  if (selectedWeapon === GRENADE_LAUNCHER && currentRoom !== 204) targetSprite = true;      // SetGrenaTargetSpr
  const room = currentRoom;
  // PlayerControlLogic: dispatch on the player's control mode (Banks0123.asm; CONTROL_* Enums.asm).
  if (mgBlast != null) punchQueued = false;                 // Metal Gear is exploding: no player control
  else switch (snake.controlMod) {
    case CONTROL_PUNCH:        punchControl(); break;     // PunchLogic
    case CONTROL_ELEVATOR:     elevatorControl(); break;  // ElevatorCtrl (elevator room)
    case CONTROL_PARACHUTE:    parachuteControl(); break; // ParachuteLogic (room 204)
    case CONTROL_AIRFLOW:      airFlowControl(); break;   // AirFlowLogic (room 53)
    case CONTROL_LADDER_WALK:  laddersWalk();  break;     // LaddersWalk
    case CONTROL_LADDER_CLIMB: laddersClimb(); break;     // LaddersClimb
    default:                   normalControl(); break;    // NormalCtrl
  }
  ladderDirTrigger = null; punchQueued = false;      // ControlsTrigger lasts one iteration. (#52/#64)
  if (currentRoom !== room || (gameState !== 'play' && gameState !== 'dead')) { fireQueued = false; takePendingCheckpoint(); return; }
  chkWeaponShot();      // ChkWeaponShot (fires/places the selected weapon)
  movePlayerShots();    // PlayerShotsLogic
  missileDirTrigger = null;
  enemiesLogic();
  // CommonLogic (logic/common.asm)
  if (gameState === 'dead') return;
  hitEnemies();         // ChkPlayerShots
  chkTouchEnemies();
  chkOnBridge();        // ChkOnBridge: the fall
  if (currentRoom !== room) return;
  chkElectricFloor();
  chkGasRooms();        // the gas drains without the mask
  if (gameState === 'dead') return;                    // that killed him
  chkDoors();
  if (currentRoom !== room) return;
  // A door opened by walking/punching into it pauses the world while it erases (GAME_MODE_OPEN_DOOR). (#105)
  if (gameState === 'play' && activeDoors.some((d) => d.opening && d.playerOpening)) gameState = 'opendoor';
  chkTakeItems();
  if (gameState === 'play') chkCaptured();        // the capture trigger follows the item checks
  // Poison: every 40h iterations. The caller's `ld b,1` is lost: DecrementLife_4 starts with `ld b,4`.
  if (poisoned && (tickCounter & 0x7F) === 0) {
    snake.life = Math.max(0, snake.life - 4);
    if (snake.life === 0) { enterDead(); return; }
  }
  // GAME_MODE_NEXT_ROOM: the other room is there in the next iteration.
  if (pendingExit && gameState === 'play') { const [dir, to] = pendingExit; pendingExit = null; transition(dir, to); }
  takePendingCheckpoint();   // snapshot once the entry position has settled (StoreGameStat)
}
// EnemiesLogic (Banks0123.asm:12612): the 16 places of EnemyList in order. Whoever gets a later place than the actor that
// added him, acts in the same iteration already; whoever gets an earlier one, in the next.
// DrawAlertSign ends with one `pop hl` too many. After GuardElevSetAlert, which was jumped to, that is the way back to
// EnemiesLogicLoop: the enemies in the later places miss this iteration.
let skipPlaces = false;
function enemiesLogic() {
  chkEraseAlertSign();
  respawnTick();        // ChkRespawnEnemy (alert reinforcements)
  try {
    skipPlaces = false;
    for (placeNow = 0; placeNow < 16 && !skipPlaces; placeNow++) runPlace();
  } finally { placeNow = -1; }
}
function runPlace() {
  for (const e of extraActors) {
    if (e.slot !== placeNow) continue;
    if (REMOVED_LATER.has(e.id)) e.gone = true;
    // SnoringSymbolLogic: the sign goes in its own turn, when the alarm is on or the place before it is empty.
    if (e.id === 0x40 && (alertMode || !roomActorLists().some((l) => l.some((a) => a.slot === placeNow - 1)))) e.left = true;
  }
  updateGuard();        // the guards; before elevReliefTick, whose guards become normal ones in their own place
  bridgeTick();         // BridgeLogic
  mineTick();
  mgBlastTick();        // Metal Gear's destruction (room 118)
  scorpionTick();       // ScorpionLogic (the desert rooms)
  shellSpawnerTick();   // SpawnTankShell (the desert barrage)
  desertSecurityTick(); // DesertSecurityLogic (room 69 uniform door)
  elevReliefTick();     // SpawnGuardElev (room 3 relieve ceremony)
  gasCloudTick();       // GasLogic (ambience)
  barrelTick();         // RollingBarrelLogic
  powerSwitchTick();    // the destructible switch gates the electric floor
  jetpackTick();        // the jetpack guards (descend/takeoff/hover/snipe)
  dogTick();            // DogLogic (room 207)
  duckTick();           // CowardDuckLogic (room 193)
  boomerangTick();      // BoomerangLogic
  midBossTick();        // Tank / Bulldozer / Arnolds / Fire Trooper
  hindDTick();          // Hind D (room 50)
  bigBossTick();        // Big Boss (room 119)
  fakeMadnarTick();     // the room-189 trap
  cameraTick();         // CameraLogic / LaserCameraLogic + the live laser shots
  movingLasersTick();   // DrawMovingLasers (room 72's cycling patterns)
  bossTick();           // MachGunKidLogic (room 20)
  pitfallTick();        // PitfallLogic + ChkSayHelpMe (room 166's traps)
  updatePrisoner();     // PrisonerLogic
  updateBullets();
}

// The original draws an iteration once, for two frames; here Snake and the guards are drawn half-way on the first of
// them, so they glide. Only the drawing does this: their position is the ROM's.
let pendingExit = null;             // ChkExitRoom: [direction, room], carried out at the end of the iteration
let marks = [];
function markPositions() { marks = [snake, ...guards].map((o) => ({ o, x0: o.x, y0: o.y, x1: null, y1: null })); }
function inBetween(drawIt) {
  if (gameState !== 'play' || (tickCounter & 1) !== 0) { drawIt(); return; }
  const back = [];
  for (const m of marks) {
    if (m.x1 === null) { m.x1 = m.o.x; m.y1 = m.o.y; }
    const { o, x0, y0, x1, y1 } = m;
    if (o.x !== x1 || o.y !== y1 || Math.abs(x1 - x0) > 4 || Math.abs(y1 - y0) > 4) continue;
    if (x0 !== x1 || y0 !== y1) { back.push(m); o.x = (x0 + x1) / 2; o.y = (y0 + y1) / 2; }
  }
  try { drawIt(); } finally { for (const m of back) { m.o.x = m.x1; m.o.y = m.y1; } }
}

// PunchLogic (control mode 1): hold the punch frame, then return to walk. Presses are ignored
// mid-punch. (Behaviour unchanged from the previous inline punch-lockout branch.)
function punchControl() {
  const pressed = punchQueued; punchQueued = false;                 // firing goes on as usual: ChkWeaponShot does not look at the control mode
  if (--snake.punchTimer <= 0) {
    // SetSprWalk in the same iteration: StopPlayerFlag still says whether he walked before the punch, and then the walk goes on
    snake.controlMod = CONTROL_NORMAL; snake.anim = ANIM_NORMAL; snake.state = snake.still ? 'idle' : 'walk';
    if (snake.still) stopWalkAnim(); else stepWalkAnim();
  }
  else if (pressed) punchNow = true;   // ChkTouchEnemy reads the button and the pose itself: a new press tests the reach again
}

// ChkWater (NormalCtrl): in a water room, the tile under Snake sets shallow (anim 2) / deep
// (anim 4); otherwise normal. The ROM reads the two straddled tiles (GetTilePlayer H at X-4, L at
// X+4). Movement stays under normal control — only the animation changes. (Deep-water oxygen
// drain and the box-floats case are deferred to later changes.)
function chkWater() {
  if (!ROOMS_WATER.has(currentRoom)) {
    if (snake.anim === ANIM_WATER || snake.anim === ANIM_DEEP_WATER) snake.anim = ANIM_NORMAL;
    return;
  }
  const ty = snake.y >> 3, hx = (snake.x - 4) >> 3, lx = (snake.x + 4) >> 3;
  // ChkWaterTiles (Banks0123.asm:9162): classify the H tile (X-4) across the 0x6F-0x76 water ranges
  // FIRST — whatever it is (shallow OR deep) wins outright; the L tile (X+4) is consulted only when H
  // is non-water; bricks (0x6D) are checked LAST, shallow only when NEITHER tile is 0x6F-0x76. (#107)
  const waterKind = (tx) => {                       // 0x6F-0x76 only (brick handled below)
    const t = tileAt(tx, ty);
    if (t === 0x75 || t === 0x76) return 'deep';
    if (t === 0x73 || t === 0x74) return 'shallow';
    if (t >= 0x6F && t <= 0x72) return DEEP_WATER_ROOMS.has(currentRoom) ? 'deep' : 'shallow';  // shadow split
    return null;
  };
  const kind = waterKind(hx) || waterKind(lx)
    || (tileAt(hx, ty) === 0x6D || tileAt(lx, ty) === 0x6D ? 'shallow' : null);   // ChkWaterTiles3 bricks
  const before = snake.anim;
  if (kind === 'deep') snake.anim = ANIM_DEEP_WATER;
  else if (kind === 'shallow') snake.anim = ANIM_WATER;
  else if (snake.anim === ANIM_WATER || snake.anim === ANIM_DEEP_WATER) snake.anim = ANIM_NORMAL;
  if (snake.anim !== before) { stopWalkAnim(snake.anim === ANIM_NORMAL ? WALK_LEAD : 0); snake.deepFrame = 0; }     // SetInWaterMode2: both counters start again

  // Deep water without the oxygen tank drains life (SetInWaterMode3 -> DecrementLife_C): lose
  // DEEP_WATER_DRAIN every DEEP_WATER_DELAY frames, gated by the shared damage-delay (invuln)
  // timer — which also makes Snake blink (drawn red while hurting).
  deepWaterDraining = snake.anim === ANIM_DEEP_WATER && !hasScubaTank();
  if (deepWaterDraining && snake.invulnTimer === 0) {
    snake.invulnTimer = DEEP_WATER_DELAY;
    snake.life = Math.max(0, snake.life - DEEP_WATER_DRAIN);
    if (snake.life === 0) enterDead();
  }
}

// Dev-hook placement for a water room: spawn Snake on an open water tile (the normal entry would
// be via a connecting room; this just drops you in the water so ?room=<water> is demonstrable).
function enterWaterRoom() {
  const c = assets.collision;
  for (let ty = 0; ty < c.height; ty++)
    for (let tx = 0; tx < c.width; tx++) {
      if (!(isShallowWater(tx, ty) || isDeepWater(tx, ty))) continue;
      const x = tx * 8 + 4, y = ty * 8 + 4;
      if (freeAt(x, y)) { snake.x = x; snake.y = y; return; }
    }
}

// NormalCtrl (control mode 0): a queued punch starts a punch (-> mode 1); otherwise Snake
// walks/collides/opens+enters doors/traverses rooms — identical to the previous inline walk path.
function normalControl() {
  // NormalCtrl (Banks0123.asm:8468-8470): while the remote missile flies (shot ID 7 in the
  // pool), player controls are IGNORED — the direction keys steer the missile instead
  // (ControlMissile); Snake stands frozen until it explodes.
  // The test is on the shot's ID, so it also holds during the explosion.
  if (playerShots.some((s) => s.type === MISSILE)) {
    // ControlMissile (missile.asm:112-132) reads ControlsTrigger — the missile re-aims only on a
    // FRESH direction press, not on the held direction (movePlayerShots). (#64)
    punchQueued = false;                            // `ret z` before AnimatePlayer: the sprite stays as it is
    return;
  }
  chkWater();   // set the water animation from the tile under Snake (NormalCtrl calls ChkWater)
  if (gameState === 'dead') return;                 // he has drowned: `cp CONTROL_DEAD / jp z,AnimatePlayer`
  const wind = chkRoofAirFlow();
  if (wind && snake.controlMod === CONTROL_AIRFLOW) { if (snake.still) stopWalkAnim(); else stepWalkAnim(); return; }
  // Cardboard box (NormalCtrl): on land (not in water), show the box when it is the selected item,
  // else normal walk. Water keeps its animation (set by chkWater); punch overrides below; death is
  // handled separately. Box movement is identical to walking — it is only a sprite/flag.
  // The box is set or taken off at the end of the iteration, so chkPunch still sees the pose of the iteration before.
  const showBox = () => {
    if (snake.anim !== ANIM_WATER && snake.anim !== ANIM_DEEP_WATER) snake.anim = (selectedItem === SELECTED_BOX) ? ANIM_BOX : ANIM_NORMAL;
  };
  if (punchQueued) {
    punchQueued = false;           // ControlsTrigger is per-frame: the press is consumed either way
    // chkPunch (Banks0123.asm:8939): can't punch in water, deep water, or inside the box
    // (PlayerAnimation 2/4/7 -> `ret z`). (#106)
    if (snake.anim !== ANIM_WATER && snake.anim !== ANIM_DEEP_WATER && snake.anim !== ANIM_BOX) {
      snake.state = 'punch';
      snake.controlMod = CONTROL_PUNCH;
      snake.anim = ANIM_PUNCH;       // punch overrides the box/walk animation (chkPunch sets it)
      snake.punchTimer = PUNCH_TICKS;
      // chkPunch itself plays NO sound — an air punch is SILENT. The only punch sounds are
      // SFX 9 "punch wall" from ChkPunchColl (below) and SFX 8 "punch guard" from
      // ChkPunchEnemy4, played inside tryPunchGuard when a swing actually connects. (#55)
      // ChkPunchColl (Banks0123.asm:9017-9051) offsets the shape-0 probe by **2 pixels in the
      // facing direction** before calling ChkTileCollision_ — up `ld bc,-200h`, down `ld b,2`,
      // left `ld d,-2`, right `ld d,2` (8.8 fixed, so 2 whole pixels). Probing at Snake's own
      // position instead meant the test almost never fired: walking into a wall stops him one step
      // SHORT of it, so the un-offset probe reports clear and the wall thud never played.
      // (User-reported regression once #55 made the swing itself silent.)
      const pd = DELTA[snake.dir];
      if (blocked(snake.x + pd.dx * 2, snake.y + pd.dy * 2, snake.dir, true))
        playBuf(assets.punchWallBuf);            // SFX 9 "punch wall" (#108)
      punchNow = true;                 // ChkTouchEnemies looks at the button and at the punching pose
      return;
    }
  }

  const dir = currentDir(); snake.still = !dir;       // StopPlayerFlag
  if (dir) {
    snake.dir = dir;
    // UpdatePlayerSpd: no Y speed while he braces against the wind
    snake.stopped = !movePlayer(DELTA[dir].dx * SPEED, wind ? 0 : DELTA[dir].dy * SPEED);
    if (!snake.stopped) chkExitRoom();
    // Walk animation advances whether or not a wall blocks the step.
    snake.state = 'walk';
  } else snake.state = 'idle';
  showBox();
  if (snake.anim === ANIM_WATER) snake.bob = (tickCounter & 16) !== 0 ? 1 : 0;      // SetSprWater: on bit 3 of TickCounter the pose 17 further, which stands one line higher
  // AnimatePlayer: only SetSprWalk touches the walk counters; in shallow water and in the box they stay as they are
  if (snake.anim === ANIM_NORMAL) { if (dir) stepWalkAnim(); else stopWalkAnim(); }
  if (snake.anim === ANIM_BOX) snake.boxLifted = !!dir && (tickCounter & 16) !== 0;      // SetSprBox: 42, or 42/44 on TickCounter bit 3 while moving
  if (snake.anim === ANIM_DEEP_WATER) stepDeepWater();
  else keepPose();
}
function keepPose() { snake.cameWith = playerSpriteKey(); snake.deepSprite = null; }       // SnakeSprId, for when he dives
// ChkPlayerColl: he takes the whole step or none of it.
function movePlayer(dx, dy) {
  if (blocked(snake.x + dx, snake.y + dy, snake.dir)) return false;
  snake.x += dx; snake.y += dy;
  return true;
}
// ChkExitRoom: X first, then Y.
function chkExitRoom() {
  for (const dir of ['left', 'right', 'up', 'down']) {
    if (!crossesEdge(dir, snake.x, snake.y)) continue;
    const to = neighbor(dir);
    if (to != null) pendingExit = [dir, to];
    else {                              // no room there: only a gap in the data can bring him here
      snake.x = Math.max(EXIT_LEFT_X, Math.min(EXIT_RIGHT_X - 1, snake.x));
      snake.y = Math.max(EXIT_UP_Y, Math.min(EXIT_DOWN_Y - 1, snake.y));
    }
    return;
  }
}

// ---- Escape ladders (LaddersWalk / LaddersClimb, Banks0123.asm) ------------
// Put Snake into ladder-walk at the floor on entering a ladder room (SetLadderRoomEntry).
function enterLadderRoom() {
  snake.controlMod = CONTROL_LADDER_WALK;
  snake.anim = ANIM_NORMAL;
  snake.x = LADDER_ENTRY_X; snake.y = LADDER_WALK_FLOOR_Y; snake.dir = 'left';
  snake.state = 'idle'; stopWalkAnim();
}

// LaddersWalk (mode 6): move left/right on the floor; Up on a ladder tile starts a climb.
function laddersWalk() {
  const dir = currentDir();
  if (dir === 'left' || dir === 'right') {
    snake.dir = dir;
    if (movePlayer(DELTA[dir].dx * SPEED, 0)) chkExitRoom();
    snake.state = 'walk';
    stepWalkAnim();
  } else {
    snake.state = 'idle'; stopWalkAnim();
  }
  chkStartClimb();
  if (snake.controlMod !== CONTROL_LADDER_CLIMB) snake.anim = ANIM_NORMAL;
}

// ChkStartClimb: on a ladder tile (0x08) with Up pressed, mount the ladder. The ROM tests the
// tile at PlayerX-4 (`GetTilePlayer` does `sub 4`; the "ladder left tile") — testing the centre
// tile instead only let you mount from the ladder's left edge. The ROM snaps Y to 0x99 and keeps
// PlayerX (no X snap).
function chkStartClimb() {
  const tx = (snake.x - 4) >> 3, ty = snake.y >> 3;
  // ChkStartClimb (Banks0123.asm:9338): `ld a,(ControlsTrigger) / rra / ret nc` — a FRESH Up press
  // mounts the ladder, not a held Up. (#52)
  if (!isLadder(tx, ty) || ladderDirTrigger !== 'up') return;
  ladderDirTrigger = null;
  snake.y = LADDER_CLIMB_FLOOR_Y;       // ROM snaps PlayerY to 0x99 on mount (X unchanged)
  snake.controlMod = CONTROL_LADDER_CLIMB;
  snake.anim = ANIM_LADDER;
  snake.dir = 'up';
}

// LaddersClimb (mode 7): vertical-only at half walk speed; exit at floor; room/escape limits.
function laddersClimb() {
  const dir = currentDir();
  if (dir === 'up' || dir === 'down') {
    snake.dir = dir;
    movePlayer(0, DELTA[dir].dy * LADDER_CLIMB_SPEED);
    snake.state = 'walk';
    stepWalkAnim();
  } else {
    snake.state = 'idle';
    snake.animTimer = WALK_LEAD;     // SetSprLadder: only the counter resets, the climbing frame stays
  }
  chkExitLadders();
  if (snake.controlMod !== CONTROL_LADDER_CLIMB) return;   // stepped off onto the floor
  snake.anim = ANIM_LADDER;
  chkLadderLimits();
}

// ChkExitLadders (room 224 only): when back at the climb floor, Left/Right steps off. (Climbing
// up immediately drops below the floor, so this only fires at the floor — compare raw Y, the
// clamp pins it exactly to the floor.)
function chkExitLadders() {
  if (currentRoom !== 224 || snake.y < LADDER_CLIMB_FLOOR_Y) return;
  // ChkExitLadders (Banks0123.asm:9378): `and 1100b` on ControlsTrigger — a FRESH Left/Right
  // press steps off at the floor, not a held one. (#52)
  const d = ladderDirTrigger;
  if (d !== 'left' && d !== 'right') return;
  ladderDirTrigger = null;
  snake.dir = d;
  snake.y = LADDER_WALK_FLOOR_Y;
  snake.controlMod = CONTROL_LADDER_WALK;
  snake.anim = ANIM_NORMAL;
}

// ChkLadderLimits / ChkNextLadderRoom: clamp room 224's bottom; cross to the next/prev ladder
// room past the top/bottom; the top of room 226 is the escape (SetLeavedOuterH). Uses raw Y
// (the ROM compares the integer Y; rounding a fractional climb step would mis-clamp).
function chkLadderLimits() {
  const y = snake.y;
  if (currentRoom === 226 && y < ESCAPE_TOP_Y) { escapeEnding(); return; }
  if (currentRoom === 224 && y >= LADDER_CLIMB_FLOOR_Y) { snake.y = LADDER_CLIMB_FLOOR_Y; return; }
  if (y < LADDER_TOP_Y) ladderToRoom('up');
  else if (y >= LADDER_BOTTOM_Y) ladderToRoom('down');
}

// Cross to the vertically-adjacent ladder room (224<->225<->226), keeping the climb going.
function ladderToRoom(dir) {
  const next = neighbor(dir);
  if (next == null) { snake.y = dir === 'up' ? LADDER_TOP_Y : LADDER_BOTTOM_Y - 1; return; }
  changeRoom(next);
  snake.y = dir === 'up' ? LADDER_BOTTOM_Y - 2 : LADDER_TOP_Y + 2;   // enter at the opposite edge
  snake.controlMod = CONTROL_LADDER_CLIMB;
  snake.anim = ANIM_LADDER;
  snapToLadderColumn();
}

// Keep Snake on the ladder column after a room change (the shaft may sit at a different X).
function snapToLadderColumn() {
  const ty = snake.y >> 3, tx = snake.x >> 3;
  if (isLadder(tx, ty)) { snake.x = tx * 8 + 4; return; }
  for (let d = 1; d < 32; d++) {
    if (isLadder(tx + d, ty)) { snake.x = (tx + d) * 8 + 4; return; }
    if (isLadder(tx - d, ty)) { snake.x = (tx - d) * 8 + 4; return; }
  }
}

// SetLeavedOuterH: reaching the top of room 226 escapes Outer Heaven (flag + banner; the full
// ending scene is out of scope). Freeze control.
// SetLeavedOuterH -> EndingSetup (logic/ending.asm): reaching the top of room 226 ends the game.
// The ROM cinematic. "Room 251" is not a room: EndingSetup clears the screen and only loads that id's
// tileset and palette, so the black backdrop IS the original picture (#145). Sequence:
//   run + the final countdown -> Outer Heaven explodes -> Snake's radio report (text 155) ->
//   auto-tune to the news 120.77 -> KNK news (text 31) -> ending music + STAFF (text 45) ->
//   fade -> Big Boss's threat (text 15) -> back to the title.
function escapeEnding() {
  escaped = true;
  gameState = 'ending';
  endingStatus = 0; endingCnt = 0; endingTimer = 200;   // DestructTimer 0x200 (the ending run)
  endingRadio = false;
  radioFreq = 0x13; radioLedCnt = 0; radioCmd = 0;       // FREQ_BIGBOSS_BUILDING2
  snake.x = 0x80; snake.y = 0x80; snake.dir = 'down'; snake.state = 'walk';   // runs towards the camera
  endBlastFrame = -1; endBlastFlash = false;
  stopAreaMusic(); stopAlert(); stopBossMusic();
}
const bcdInc = (b) => { let lo = (b & 15) + 1, hi = b >> 4; if (lo > 9) { lo = 0; hi++; } return ((hi > 9 ? 0 : hi) << 4) | lo; };
function endExplode() { playBuf(assets.endingExplosionBuf || assets.bombExplosionBuf); }   // EndingExplosion SFX 0x56 (fallback 0x1C)
function playEndingMusic() {                            // SetSoundEntry 0x41 (Return of Fox Hunter)
  stopAreaMusic();
  if (!audioCtx || !assets.foxhunterBuf) return;
  areaMusicSrc = audioCtx.createBufferSource();
  areaMusicSrc.buffer = assets.foxhunterBuf; applyMusicLoop(areaMusicSrc, assets.foxhunterBuf);
  areaMusicSrc.connect(audioOut()); areaMusicSrc.start();
  areaMusicBuf = assets.foxhunterBuf;
}
function endEnding() {
  escaped = false; endingRadio = false; captureFade = 0;
  stopAreaMusic();
  resetGameStat();                                         // RebootGame
}
// EndingLogic (logic/ending.asm). GS_Ending runs from the 60Hz interrupt, and InterruptTick only skips a
// frame when the previous iteration overran; with one sprite and no actors this one fits, so an iteration
// is ONE tick here (gameplay's is two). Derived, not measured — but it agrees with the data: the blast
// SFX starts at EndingCnt = E8h (232) and lasts 3.86 s = 232 frames, ending exactly with the counter.
// The text states fire setText and advance the status; while the text plays gameState is 'text' and
// resumes here on close.
function endingTick() {
  switch (endingStatus) {
    case 0:                                             // EndingEscaping: run + the countdown
      endingSnakeRun();
      if (endingTimer === 0) { endingStatus = 1; endingCnt = 0; } else endingTimer--;   // EndingTimerEnd, after an iteration at 0: 0 wraps -> 256
      return;
    case 1:                                             // explosion 1, behind Snake, who keeps running
      endingSnakeRun();
      if (endingExplosionTick()) { endingStatus = 2; endingCnt = 0x80; endBlastFrame = -1; }   // FillRect erases it
      return;
    case 2:                                             // Snake stares back (SnakeSprId 0 = up)
      if (--endingCnt <= 0) { endingStatus = 3; endingCnt = 0; }
      return;
    case 3:                                             // explosion 2. EndingLogic4 then waits for the SFX,
      if (endingExplosionTick()) {                      // which has just ended (see above): draw the radio
        endingStatus = 4; endingCnt = 0x41;             // one iteration sees that the sound is over
      }
      return;
    case 4:                                             // EndingLogic5: 40h with the radio up, then SEND + Snake's report
      endingRadio = true; radioLedCnt = 0;
      if (--endingCnt > 0) return;
      radioCmd = 1;
      setText(155, 2); endingStatus = 5;                // "METAL GEAR'S DESTRUCTION IS A SUCCESS..."
      return;
    case 5:                                             // EndingLogic7: auto-tune to the news 120.77
      radioCmd = 0;
      if ((tickCounter & 3) !== 0) return;
      radioFreq = bcdInc(radioFreq);
      if (radioFreq === 0x77) { endingStatus = 6; radioLedCnt = 0; radioLedDelay = 0x10; }   // FREQ_NEWS
      return;
    case 6:                                             // RadioSignalUp: the 12 LEDs
      if (--radioLedDelay > 0) return;
      radioLedDelay = 2;
      if (++radioLedCnt === 12) { setText(31, 2); endingStatus = 7; }   // "THIS IS RADIO KNK..."
      return;
    case 7:                                             // ending music + the STAFF roll
      playEndingMusic();
      setText(45, 2); endingStatus = 8;
      return;
    case 8:                                             // staff closed: fade out
      endingRadio = false; stopAreaMusic(); captureFade = 0; endingStatus = 9;
      return;
    case 9:                                             // FadeOutLogic (3-bit steps, TickCounter&3)
      if ((tickCounter & 3) === 0 && ++captureFade >= 7) { endingStatus = 10; endingCnt = 0x70; }
      return;
    case 10:                                            // wait, then Big Boss's threat
      if (--endingCnt <= 0) { setText(15, 2); endingStatus = 11; }      // "I'LL NEVER DIE..."
      return;
    case 11:                                            // threat closed: back to the title
      endEnding();
      return;
  }
}
// EndingTextBox: when a text closes, the next thing happens in the same iteration. Only the tuning starts after it.
function endingTextClosed() { if (endingStatus === 5) radioCmd = 0; else endingTick(); }
// EndingSnakeRun (ending.asm:401-404): PlayerXdec -= 8 on the 16-bit 8.8 fixed-point X = 0.03125 px per
// iteration — a near-still creep (Snake runs in place), NOT the old 0.5 px/tick (which was 16x too fast).
function endingSnakeRun() { snake.x -= 8 / 256; }
// EndingExplosion (ending.asm:440). EndingCnt counts down from 256: SFX at E8h, ExploxionTiles1/2/3 at
// E0h/D0h/C0h, and from there every 8th count sets RoomPalette15 (bit 4 set) or RoomPalette13 (clear).
// The tiles stay in VRAM, so the last frame drawn persists. Returns true when the counter reaches 0.
function endingExplosionTick() {
  endingCnt = (endingCnt - 1) & 0xFF;
  const c = endingCnt;
  if (c === 0) return true;
  if (c === 0xE8) endExplode();
  else if (c === 0xE0) endBlastFrame = 0;
  else if (c === 0xD0) endBlastFrame = 1;
  else if (c === 0xC0) endBlastFrame = 2;
  else if (c < 0xC0 && (c & 7) === 0) endBlastFlash = (c & 0x10) !== 0;
  return false;
}

// ---- Rendering -------------------------------------------------------------
// PlayerAnimation -> sprite key (the ROM's SetSpr* selection). NORMAL/PUNCH use the existing
// walk/idle/punch frames; the ladder(5)/water(2,4)/box(7) cases are reserved for later changes,
// which set `snake.anim` and add the corresponding atlas frames.
function playerSpriteKey() {
  if (snake.entryPose) return snake.entryPose;
  if (snake.heldPose && snake.anim === ANIM_NORMAL && snake.state !== 'punch') return snake.heldPose;      // AnimatePlayer has not run since
  switch (snake.anim) {
    case ANIM_LADDER:     return snake.walkPhase === 0 ? 'ladder-2' : 'ladder-1';   // SetSprLadder3: PlayerFrameNum & 1 (phase 0 = frame 1)
        // climb frames
    case ANIM_PARACHUTE:  return 'parachute-fall';   // SetSprParachute: player sprite 36 (no gun)
    case ANIM_WATER:      return (selectedWeapon !== 0 ? 'armed-water-' : 'water-') + snake.dir;       // SetSprWater: any weapon, the bomb and the mine too
    case ANIM_DEEP_WATER: return snake.deepSprite || snake.cameWith || 'deepwater-1';  // SetSprDeepWater: every 4 iterations, moving or not
    case ANIM_BOX:        return snake.boxLifted ? 'box-2' : 'box-1';
    default: {                            // ANIM_NORMAL / ANIM_PUNCH
      if (snake.state === 'punch') return snake.dir + '-punch';               // punch sprite is unarmed (SetSprPunch)
      // SetSprWalk4: armed frames whenever a weapon is held (SelectedWeapon != 0), except the plastic
      // bomb (5) / land mine (6). The armed pose is the same for every gun.
      const pre = (selectedWeapon !== 0 && selectedWeapon !== 5 && selectedWeapon !== 6) ? 'armed-' : '';
      if (snake.state === 'walk')  return pre + snake.dir + ['-walk1', '-walk2', '-idle'][snake.walkPhase];
      return pre + snake.dir + '-idle';
    }
  }
}

// Snake's death animation (SetSprDead, Banks0123.asm:9886), driven by DeadTimer counting down from 80h:
//   >= 70h  the spin: `and 0Ch` / rra / rra+c = ((t >> 2) & 3) * 3, sprites 0/3/6/9 = up/down/left/right idle
//   >= 40h  sprite 41, leaned back
//   <  40h  sprite 43, dead on the floor (#143)
function deadFrameKey() {
  if (deadTimer >= DEAD_TICKS) return snake.lastPose || snake.dir + '-idle';      // SetDead: AnimatePlayer turns him from the next iteration on
  if (deadTimer >= 0x70) return ['up-idle', 'down-idle', 'left-idle', 'right-idle'][(deadTimer >> 2) & 3];
  if (deadTimer >= 0x40) return 'die-lean';
  return 'die-dead';
}

// ---- Equipment menus (DrawWeaponMenu / DrawEquipMenu, GameMode 2/3) ------------------------------
// The owned entries for the open menu: weapon IDs (weapon menu) or item IDs (item menu; the "none"
// sentinel is omitted — the menu lists real items, like the ROM).
function menuList() {
  // The drawn entries: the open-time snapshot (zeroed slots stay as gaps), plus the suppressor
  // in the weapon menu when owned (DrawWeaponMenu5's dedicated slot — not cursor-navigable).
  // Captured (EquipRemoved): nothing at all, suppressor included.
  if (menuMode === 'weapon' && invSuppressor && !equipRemoved) return [...menuEntries, SUPRESSOR];
  return menuEntries;
}
// Open a menu (ReadFKeys F1=weapon / F2=item): pause play, compact the owned entries into the
// grid slots (CompactWeapons/CompactEquipment), seed the cursor on the current selection
// (GetWeaponCursor/GetMenuCursor; slot 1 if none).
// The F-keys are only read in GameMode 0 with the room gate (Playing, Banks0123.asm:
// 12112-12119): "It is not possible to pause the game, use the radio or select an
// item/weapon in the ladders rooms or while falling in parachute" — rooms >= 224
// (which includes EVERY elevator room 240-250) and room 204 block them all.
const fkeysBlocked = () => currentRoom >= 224 || currentRoom === 204;

function openMenu(mode) {
  if (gameState !== 'play' || fkeysBlocked()) return;
  menuMode = mode; gameState = 'menu';
  // Captured (EquipRemoved): the menus render EMPTY and any move selects 0 — the inventory
  // arrays keep their contents for the bag recovery (DrawWeaponMenu/DrawEquipMenu,
  // Banks0123.asm:1974/2171; MenuWeaponMove :11469).
  const owned = mode === 'weapon' ? ownedWeaponIds() : [...items.keys()];
  menuEntries = equipRemoved ? [] : owned;               // the cursor below does look at the kept arrays
  // GetMenuCursor (Banks0123.asm:11571-11604): with something selected the cursor lands on it;
  // with NOTHING selected (`and a / jr z, GetMenuCursor4`) it walks the slots and stops at the
  // first EMPTY one, falling back to slot 1 if every slot is full. (Was always slot 1 — #89.)
  const sel = mode === 'weapon' ? selectedWeapon : selectedItem;
  const i = owned.indexOf(sel);
  if (i >= 0) selectIdx = i + 1;
  else {
    const slots = mode === 'weapon' ? 7 : 25;              // the menu grids the ROM walks
    let empty = 0;
    for (let k = 0; k < slots; k++) if (!owned[k]) { empty = k + 1; break; }
    selectIdx = empty || 1;
  }
  menuDirTrigger = null; menuFireTrigger = false;
  roomLoadTicks = SCREEN_LOAD_MENU;
}
// RenderScreen (Banks0123.asm:11503): back from the weapon menu, the equipment menu or the radio. It empties
// PlayerShotsList, so whatever Snake fired, planted or buried is gone, and puts the moving lasers of room 72 at their first
// pattern. The room is drawn again with the screen off; that time is measured, like ROOM_LOAD_SAME.
const SCREEN_LOAD_MENU = 7, SCREEN_LOAD_RADIO = 14, SCREEN_LOAD_ROOM = 25;   // 6, 12 and 21 frames of 50 Hz
function renderScreen() {
  playerShots.length = 0; shotStatus.fill(0);
  laserRoomCnt = 0; targetSprite = false;           // SprShootsAtt is emptied too
  redrawPitfalls();
  for (const d of activeDoors) d.erased = false;
  roomLoadTicks = SCREEN_LOAD_ROOM;
}
// Closing keeps the highlighted entry — it was already selected on the last cursor move.
function closeMenu() {
  if (gameState !== 'menu') return;
  const wasItem = menuMode === 'item';
  menuMode = null;
  // ExitEquipMenu (menuequipment.asm:299): closing the EQUIPMENT (item) menu with the binoculars
  // selected enters binoculars mode — unless this is an isolated room (ChkIsolatedRoom: disabled).
  if (wasItem && selectedItem === SELECTED_BINOCULARS && !roomIsolated(currentRoom)) { enterBinoculars(); return; }
  gameState = 'play';
  renderScreen();
}
// Faithful menu slot geometry (DrawWeaponMenu Banks0123.asm:1968 / DrawEquipMenu :2165, plus the cursor
// tables data/weaponcursorxy.asm + data/itemcursorxy.asm). Native SCREEN-5 pixels; the owned entries are
// compacted (CompactWeapons/CompactEquipment) so entry i fills slot i in iteration order.
//   Weapons: left column X=24 (4 slots), right column X=136 (3 slots), then the suppressor slot (96,168);
//     rows step +24 from Y=40 (0x1828). Name at iconX+32; ammo (Render3Numbers) at iconX+80, iconY+8.
//   Items:   3 columns X=24 / 104 / 184 holding 9 / 9 / 7; rows step +16 from Y=40. Name at iconX+16;
//     the ration count (item 0x16) at iconX+40, iconY+8. The arrow sits at iconX-8, iconY+4.
function menuSlotPos(mode, i) {
  let ix, iy, nameDX;
  if (mode === 'weapon') {
    if (i < 4)      { ix = 24;  iy = 40 + i * 24; }
    else if (i < 7) { ix = 136; iy = 40 + (i - 4) * 24; }
    else            { ix = 96;  iy = 168; }                 // 8th slot = suppressor (DrawWeaponMenu5)
    nameDX = 32;
  } else {
    if (i < 9)       { ix = 24;  iy = 40 + i * 16; }
    else if (i < 18) { ix = 104; iy = 40 + (i - 9) * 16; }
    else             { ix = 184; iy = 40 + (i - 18) * 16; }
    nameDX = 16;
  }
  return { ix, iy, nameX: ix + nameDX, arrowX: ix - 8, arrowY: iy + 4,
           ammoX: ix + (mode === 'weapon' ? 80 : 40), ammoY: iy + 8 };
}
const OPTION_XY = { x: 104, y: 144 };   // txtWeaponSelect's 2nd XY (dw 9068h): the OPTION label

// The ROM cursor is font glyph 0x3C (DrawArrow: "right arrow char" -> DrawChar 0x3C).
function drawArrow(x, y) { drawText(String.fromCharCode(0x3C), x, y); }

// Per-tick menu logic (MenuWeapon/MenuEquip with the screen already drawn): the ROM reads
// ControlsTrigger (new press -> move now) and ControlsHold (held -> repeat after ControlHoldWait
// = 8 frames). Fire is ChkUseItem in the EQUIPMENT menu only — CtrlMenuWeapon never tests the
// Fire bit, so it does nothing on the weapon screen.
function menuTick() {
  const fire = menuFireTrigger; menuFireTrigger = false;
  const trig = menuDirTrigger; menuDirTrigger = null;
  if (fire && menuMode === 'item') { chkUseItem(); return; }   // MenuEquipLogic: bit 4 -> ChkUseItem
  if (trig) { controlHoldWait = 8; menuMove(trig); return; }      // trigger: move immediately
  const dir = currentDir();                                    // ControlsHold direction
  if (!dir) return;
  if (holdWait()) return;                                      // delay for repeating the direction
  controlHoldWait = 8;
  menuMove(dir);
}

// Move the cursor over the ROM's fixed grid with its exact edge clamps — no wrapping.
// Weapons (CtrlMenuWeaponUp/Down/Left + right branch, Banks0123.asm:11400-11456): two columns
// of 4+3, SelectIdx 1-7. Items (MenuEquipUp/Down/Left + right branch, logic/menuequipment.asm:
// 67-147): three columns of 9+9+7, SelectIdx 1-25 (slots 17-18 can't move right — the 3rd
// column only holds 7). A clamped press does nothing: no move, no SFX, no re-select.
function menuMove(dir) {
  const idx = selectIdx;
  let next = null;
  if (menuMode === 'weapon') {
    if (dir === 'up')         { if (idx !== 1 && idx !== 5) next = idx - 1; }
    else if (dir === 'down')  { if (idx !== 4 && idx !== 7) next = idx + 1; }
    else if (dir === 'left')  { if (idx >= 5) next = idx - 4; }
    else if (dir === 'right') { if (idx < 4) next = idx + 4; }
  } else {
    if (dir === 'up')         { if (idx !== 1 && idx !== 10 && idx !== 19) next = idx - 1; }
    else if (dir === 'down')  { if (idx !== 9 && idx !== 18 && idx !== 25) next = idx + 1; }
    else if (dir === 'left')  { if (idx >= 10) next = idx - 9; }
    else if (dir === 'right') { if (idx < 17) next = idx + 9; }
  }
  if (next === null) return;
  playCursor();                         // SFX 0x20 (MenuWeaponMove / MenuEquipMove)
  selectIdx = next;
  menuSelect();
}

// Moving IS selecting (MenuWeaponMove -> SelectWeapon sets SelectedWeapon + WeaponInUse;
// MenuEquipMove -> SetSelectedItem). An empty grid slot holds ID 0 -> holstered / no item,
// exactly like the ROM reading a zeroed Weapons/Equipment record. There is no confirm press.
function menuSelect() {
  const id = menuEntries[selectIdx - 1] || 0;
  if (menuMode === 'weapon') selectedWeapon = id;
  else selectedItem = id;
}

// ChkUseItem (logic/menuequipment.asm:208-290): Fire in the EQUIPMENT menu uses the selected
// item. Deep water (PlayerAnimation 4) skips ONLY the ration branch — the ROM falls through to
// the other item checks. A matched branch ends at UseItemSfx (SFX 0x21); anything else (cards,
// binoculars, nothing selected) returns silently.
const SELECTED_TRANSMITTER = 0x17, SELECTED_ANTIDOTE = 0x0D, SELECTED_CIGARETTES = 6;  // Enums.asm
function chkUseItem() {
  if (!selectedItem) return;                                   // no item selected
  // ChkUseItem (menuequipment.asm:215-221): in DEEP WATER it jumps to ChkDropTransmitter with A
  // still = PlayerAnimation (4), which never matches any item id — so NO item is usable in deep
  // water, not just rations. (The ROM's "Can't use rations in deep water" comment understates its
  // own register bug; faithfully, transmitter/antidote/cigarettes are blocked too.) (#41)
  if (snake.anim === ANIM_DEEP_WATER) return;
  if (selectedItem === SELECTED_RATION) {
    useConsume(SELECTED_RATION);
    snake.life = snake.maxLife;                                // fill the energy (Life = MaxLife)
    playUseItem();
    return;
  }
  if (selectedItem === SELECTED_TRANSMITTER) {
    // Drop the transmitter/bug: consumed + TransmiTaken cleared — the alarm can finally
    // end again (the bag recovery planted it; ChkUseItem's transmitter branch).
    useConsume(SELECTED_TRANSMITTER);
    transmiTaken = false;
    playUseItem();
    return;
  }
  if (selectedItem === SELECTED_ANTIDOTE) {
    // ChkUseAntidote clears Poisoned and does NOT consume the antidote (no DecItemUnits
    // in the ROM).
    poisoned = false;
    playUseItem();
    return;
  }
  if (selectedItem === SELECTED_CIGARETTES && destructionOn) {
    // ChkUseCigarettes: during the countdown they buy 2000 units — and are CONSUMED.
    useConsume(SELECTED_CIGARETTES);
    destructTimer += 2000;
    playUseItem();
    return;
  }
  // Every other selected item: the ROM's silent return.
}

// ---- Binoculars (BinocularMode / BinocularLogic / DrawBinocRoom, Banks0123.asm:12256-12604) ----
// The recon telescope. Selecting the binoculars and closing the equipment menu (ExitEquipMenu,
// menuequipment.asm:299) enters a mode that peeks into ADJACENT rooms: the d-pad shows the room in
// that direction for TIMER_BINOC iterations, then returns to the player's room. Disabled in
// isolated rooms (ChkIsolatedRoom). Deliberate divergences (no faithful equivalent in this port):
//   - Exit returns to PLAY, not the equipment menu — the port's "moving is selecting / close = play"
//     menu model would otherwise re-enter binoculars immediately on the menu close.
//   - The ROM saves/restores EnemyList/power/radio/alert because DrawBinocRoom overwrites the shared
//     room RAM; this port renders from a transient snapshot and never mutates play state, so there
//     is nothing to back up.
// The crosshair sprite art (LoadSprTarget/SprTarget) IS an exported asset — assets/target.png +
// target.json, written by MetalGearSpriteMover --export-target (see drawBinocReticle).
const TIMER_BINOC = 0x80;          // TimerBinocular: iterations an adjacent room is shown (128)
let binoc = null;                  // null = not active; else { home, mode:'idle'|'show', timer, lookDir, snap }
let binocDirTrigger = null;        // ControlsTrigger edge: a direction pressed this frame (idle only)

let binocPeeking = false;          // true while binocSnapshot runs the actor builders for another room

// Every actor collection SetupEnemyRoom fills, as one swappable bundle.
const getRoomActors = () => ({ guards, guard, activeGuardSheet, bullets: [...bullets], pitfalls, helpmeActive,
  helpmeTimer, scorpions, mines, elevGuards, elevSpawner, barrels, powerSwitch, powerSwitchOn, powerSwitchOff,
  roofBridges, jetpacks, dogs, dogSpawner, boomerangs, duck, midBosses, ftFlames, tankShells, hindD, mgAlive,
  bigBoss, fakeMadnar, prisoners, cameras, laserShots, boss });
function setRoomActors(a) {
  ({ guards, guard, activeGuardSheet, pitfalls, helpmeActive, helpmeTimer, scorpions, mines, elevGuards,
     elevSpawner, barrels, powerSwitch, powerSwitchOn, powerSwitchOff, roofBridges, jetpacks, dogs, dogSpawner,
     boomerangs, duck, midBosses, ftFlames, tankShells, hindD, mgAlive, bigBoss, fakeMadnar, prisoners, cameras,
     laserShots, boss } = a);
  bullets.length = 0; bullets.push(...a.bullets);
}
// DrawBinocRoom -> SetupEnemyRoom: build ALL of room n's actors, then put the live room back.
// MoveBinoculars2 stores the look direction in NextRoomDirect, so HideGuards culls the entry-edge
// guard exactly as if Snake had walked that way (room 1 seen from room 5 shows 2 of its 3 guards).
function binocActors(n, lookDir) {
  const live = getRoomActors(), liveDir = enterDir;
  binocPeeking = true;
  try {
    enterDir = DIR_TO_PD[lookDir] || 0;
    buildGuard(n); buildPrisoner(n); buildCameras(n); buildBoss(n); buildPitfalls(n); buildScorpions(n);
    buildMines(n); buildElevRelief(n); buildBarrels(n); buildPowerSwitch(n); buildBridges(n); buildJetpacks(n);
    buildDogs(n); buildDuck(n); buildMidBosses(n); buildHindD(n); buildBigBoss(n); buildFakeMadnar(n);
    mgAlive = n === 118 && !mgDestroyed;          // buildMetalGear without stamping the live collision map
    return getRoomActors();
  } finally { setRoomActors(live); enterDir = liveDir; binocPeeking = false; }
}

// Snapshot a room's drawable contents WITHOUT touching play state: build helpers assign globals, so
// capture-and-restore around them.
function binocSnapshot(n, lookDir) {
  const r = rooms.get(n);
  const saveDoors = activeDoors;
  buildDoors(n);                   // assigns activeDoors
  const doors = activeDoors;
  activeDoors = saveDoors;
  const itemSlots = [null, null, null];   // buildRoomItems inline (avoid its spawnedItemLatch side effect)
  const src = [...(itemsData[String(n)] || [])].filter((it) => !isItemTaken(it.id));
  for (let i = 0; i < Math.min(3, src.length); i++) itemSlots[i] = { id: src[i].id, y: src[i].y, x: src[i].x };
  // SetRoomPal: a dark room peeked from outside is black (the binoculars are selected, not the flashlight).
  const img = r ? ((DARK_ROOMS.has(n) && r.dark) || r.img) : null;
  return { room: n, img, doors, items: itemSlots, actors: binocActors(n, lookDir) };
}
function enterBinoculars() {        // ExitEquipMenu -> GAME_MODE_BINOCULARS (BinoculStatus 0, BinocularDir 1)
  gameState = 'binoculars';
  held.clear();
  binocDirTrigger = null;
  binoc = { home: currentRoom, mode: 'idle', timer: 0, lookDir: null, snap: null, next: [currentRoom] };
}
// DrawBinocRoom sets the shown room up like any other. Snake's own enemies come back from EnemyListCopy, but the rest does not:
//  - SetupEnemyRoom begins with ChkAlarmEnd, now with an empty EnemyList, so an alarm without reinforcements ends;
//  - AddRoomItems and AddDoorsData do Snake's room again: a dropped item is gone, a ration he took is back, a door closes.
function binocDraw(n, lookDir) {
  if (alertMode && !transmiTaken) {
    if (alertRespawnTimer === 0) stopAlarm();
    else if (numRespawnGuards <= 0) { alertRespawnTimer = 0; roomAlert = n; }
  }
  alertSign = null;
  if (n === currentRoom) { const latch = spawnedItemLatch; buildRoomItems(n); spawnedItemLatch = latch; buildDoors(n); }
  shooterAlarm(n);                                 // InitShooter and InitDesertSecurity work here too
  if (n === 69 && alertMode) stopAlarm();
  binoc.snap = binocSnapshot(n, lookDir);
  roomLoadTicks = ROOM_LOAD_SAME;                  // the room is drawn with the screen off, as at a room change
}
// ExitBinocularMode (Banks0123.asm:12402-12436) ends in SwitchGameMode with C = "Game mode to
// restore (always 3 = equipment menu)" — F3 drops you back into the EQUIPMENT MENU, not into play.
// Closing that menu with the binoculars still selected re-enters binocular mode (ExitEquipMenu,
// menuequipment.asm:299), so the telescope STAYS ACTIVE until you select a different item (or an
// empty slot = none). That loop is the mechanic, not an accident: it is how the ROM keeps you in
// the scope. (This port used to return straight to play, which quietly removed it — user-reported.)
function exitBinoculars() {
  binoc = null; binocDirTrigger = null;
  gameState = 'play';                              // satisfy openMenu's guard...
  openMenu('item');                                // ...then GameMode 3, the equipment menu
  // SwitchGameMode (:12425-12429) refuses to change mode in the elevator rooms (`cp 0F0h / ret nc`);
  // openMenu's own fkeysBlocked() guard covers the same rooms, leaving us in play. Sane either way.
}

// BinocularMode input (Banks0123.asm:12256): the d-pad peeks a neighbour (ControlsTrigger edge, idle
// only); F3 (Escape/E/Q here) exits — but ONLY when idle (BinoculStatus==1, showing the player's own
// room). While a neighbour is shown the player is locked in until the timer returns the view home.
function binocOnKey(key) {
  const d = DIR_KEYS[key];
  if (d) { if (binoc && binoc.mode === 'idle' && !binoc.next) binocDirTrigger = d; }
  else if (key === 'Escape' || key === 'e' || key === 'E' || key === 'q' || key === 'Q') {
    if (binoc && binoc.mode === 'idle' && !binoc.next) exitBinoculars();   // ExitBinocularMode (the ROM's F3)
  }
}

// BinocularLogic: idle shows the player's room and polls the d-pad; a press toward a valid neighbour
// shows it for TIMER_BINOC, then returns. A dead-end direction does nothing (GetNextRoomNum FF).
function binocularsTick() {
  if (!binoc) { gameState = 'play'; return; }
  if (binoc.next) { const [n, d] = binoc.next; binoc.next = null; binocDraw(n, d); return; }   // BinoculStatus 0: the iteration after the choice
  if (binoc.mode === 'idle') {
    const d = binocDirTrigger; binocDirTrigger = null;
    if (!d) return;
    const nb = neighbor(d);        // GetNextRoomNum — relative to the player's room (currentRoom == home)
    if (nb == null) return;        // no room that way: abort the move (stay)
    binoc.mode = 'show'; binoc.lookDir = d; binoc.timer = TIMER_BINOC;
    binoc.next = [nb, d];
  } else if (--binoc.timer <= 0) {   // BinocularShowRoom: timer elapsed -> back to the player's room
    binoc.mode = 'idle'; binoc.lookDir = null;
    binoc.next = [binoc.home];
  }
}

// DrawBinocRoom: render the shown room (image + items + doors + enemies) through the existing draw
// helpers (globals swapped to the snapshot for the duration — draw() is synchronous), then overlay
// the crosshair, "TELESCOPE MODE", and the direction arrow.
function drawBinoculars() {
  if (!binoc) return;
  // DrawBinocRoom ClearPage0: clear the whole 212-line screen, HUD strip included (else the normal
  // HUD chrome — life bar, weapon/item boxes — bleeds through under the scope view).
  ctx.clearRect(0, 0, VIEW_W, VIEW_H + HUD_H);
  ctx.fillStyle = '#000'; ctx.fillRect(0, VIEW_H, VIEW_W, HUD_H);   // backdrop behind the bottom-strip banner/arrow
  const s = binoc.snap;
  if (!s) return;                                  // not drawn yet: the first iteration only shows black
  if (s.img) ctx.drawImage(s.img, 0, 0, VIEW_W, VIEW_H);
  const sd = activeDoors, si = roomItems, sa = getRoomActors(), sr = currentRoom;
  const show = binoc.mode === 'show';
  activeDoors = s.doors; roomItems = s.items; setRoomActors(s.actors); currentRoom = s.room;
  if (show) drawMetalGear();                       // same layer order as draw()
  drawRoomItems();
  if (show) drawPitfalls();
  drawDoors();
  // DrawBinocRoom (Banks0123.asm:12572-12580): after SetupEnemyRoom, if BinocularDir == 1 (the
  // PLAYER'S OWN room) every enemy sprite attribute is overwritten with 0xE0 — the off-screen Y —
  // so the idle view shows NO actors; they draw only while peeking a neighbour. The room image,
  // items and doors are NOT wiped (RenderRoom/AddRoomItems/DrawDoors run before the erase), so
  // only the actor passes are gated here. (Was: home-room guards visible in the idle view — issue #87.)
  if (show) {
    drawPowerSwitchFloor(); drawMines(); drawHindDBody();
    asSprites(drawCameras, drawBridges, drawBoss, drawScorpions, drawElevRelief, drawBarrels, drawJetpacks,
              drawDogs, drawDuck, drawMidBosses, drawHindD, drawBigBoss, drawFakeMadnar, drawGuard, drawPrisoner);
  }
  activeDoors = sd; roomItems = si; setRoomActors(sa); currentRoom = sr;
  asSprites(drawBinocReticle);                     // BinocularSprAtt: 4 sprites
  // txtTelescope 0C420h -> X=0x20 (32), Y=0xC4 (196): the banner sits in the bottom strip, not the
  // room view (PrintTextXY; word is 0xYYXX, calibrated against txtLife 0xC110 -> (16,193)).
  drawText('TELESCOPE MODE', 32, 196);
  if (binoc.mode === 'show' && binoc.lookDir) drawBinocArrow(binoc.lookDir);   // ArrowsChars
}
// Centre target reticle — the ROM's LoadSprTarget crosshair (SprTarget, gfx/targetspr.asm,
// Banks0123.asm:3226): UnpackGfx expands it into the sprite pattern table at 0F880h = patterns
// 10h/14h/18h/1Ch, four 16x16 hardware sprites laid out 2x2 by BinocularSprAtt
// (logic/menuequipment.asm:355-360) at (112,80)-(143,111), every colour byte flood-filled 0Eh =
// WHITE (menuequipment.asm:343-347). Exported byte-exact to assets/target.png by
// `dotnet run --project Tools/MetalGearSpriteMover -- --export-target`; target.json carries the
// ROM screen origin so nothing about the geometry is hand-written here.
// (Was a green circle — issue #14; then hand-drawn, then an inline decoded
// bitmap — issue #118, now a proper exported asset.)
// Fallback origin if target.json is missing: the BinocularSprAtt top-left sprite (X 70h, Y 50h).
const BINOC_RETICLE_XY = { x: 0x70, y: 0x50 };
function drawBinocReticle() {
  if (!targetImg) return;
  const x = targetMeta ? targetMeta.originX : BINOC_RETICLE_XY.x;
  const y = targetMeta ? targetMeta.originY : BINOC_RETICLE_XY.y;
  ctx.drawImage(targetImg, x, y);
}
// ArrowsChars (Banks0123.asm:12586-12603): the peek-direction indicator is a single FONT glyph
// (up 9Ah / down 9Bh / left 99h / right 3Ch) drawn with DrawChar in the standard text colour.
// COORDINATE ORDER: `ld de, 0C0C4h` is an IMMEDIATE, so D = 0C0h and E = 0C4h directly — no
// endianness. DrawChar hands `de` straight to VDP_Copy_Byte, which takes D = X, E = Y (see
// DrawItemHUD's own `ld de,0E0C2h ; DX,DY`). So this is X=192, Y=196 — the same line as the
// txtTelescope banner at (32,196). A `dw` word is the other way round only because
// PrintTextGetXY reads it low-byte-first into D; applying that rule to this immediate shipped a
// transposed (196,192) in #115.
const BINOC_ARROW_GLYPH = { up: 0x9A, down: 0x9B, left: 0x99, right: 0x3C };
function drawBinocArrow(dir) {
  const g = BINOC_ARROW_GLYPH[dir];
  if (g == null) return;
  drawText(String.fromCharCode(g), 192, 196);
}

// The equipment-screen consume path of DecItemUnits (Banks0123.asm:1824, type C=2): count -1;
// at zero the item is removed from the inventory (RemoveItem), its menu slot is erased WITHOUT
// recompacting (CompactEquipment only runs on the next open), and SelectedItem is cleared.
function useConsume(id) {
  const left = (items.get(id) || 0) - 1;
  if (left > 0) { items.set(id, left); return; }
  items.delete(id);
  const slot = menuEntries.indexOf(id);
  if (slot >= 0) menuEntries[slot] = 0;    // the FillRect-erased slot stays a gap while open
  selectedItem = 0;                        // SelectedItem = 0 + DrawItemHUD (HUD box empties)
}
// Full-screen menu (DrawWeaponMenu / DrawEquipMenu): black screen, centred title near the top, the owned
// entries as a vertical list of icon + name (+ 3-digit ammo for weapons), the OPTION label on the weapon
// screen, the arrow cursor on the selection, and the gameplay HUD kept at the bottom (the ROM calls
// RenderHUD here). Coordinates come straight from the ROM routines (see menuSlotPos). Names: names.json.
function drawMenu() {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);
  const isWeapon = menuMode === 'weapon';
  const list = menuList();
  const nameMap = (names && names[isWeapon ? 'weapons' : 'items']) || {};

  // Title (PrintTextXY): "WEAPON  SELECT" @ (72,16) / "EQUIPMENT  SELECT" @ (64,16); the 0/0 between
  // words are blank cells (drawText still advances over the missing glyphs).
  if (isWeapon) drawText('WEAPON  SELECT', 72, 16);
  else          drawText('EQUIPMENT  SELECT', 64, 16);

  // The suppressor always renders in its dedicated slot (DrawWeaponMenu5), regardless of how
  // few weapons precede it in the compacted list.
  const slotOf = (id, i) => (isWeapon && id === SUPRESSOR) ? 7 : i;
  for (let i = 0; i < list.length; i++) {
    const id = list[i];
    if (!id) continue;                     // emptied slot (last unit consumed) — a gap until next open
    const p = menuSlotPos(menuMode, slotOf(id, i));
    // WeaponGfxXY: from the plastic bomb on the icons are 16x16 (SX odd) and stand 8 px further, in the middle of the 32.
    drawHudIcon(isWeapon ? 'w' : 'i', id, p.ix + (isWeapon && id >= 5 ? 8 : 0), p.iy);
    drawText(nameMap[id] || '', p.nameX, p.iy);                // name to the right (same DY as the icon)
    if (isWeapon && id !== SUPRESSOR) {                        // 3-digit ammo (suppressor shows none)
      drawText(ammo3(weapons.get(id) || 0), p.ammoX, p.ammoY); // real inventory ammo
    } else if (!isWeapon && id === SELECTED_RATION) {          // ration units (DrawEquipMenu)
      drawText(ammo3(items.get(id) || 0), p.ammoX, p.ammoY);
    }
  }
  if (isWeapon) drawText('OPTION', OPTION_XY.x, OPTION_XY.y);  // always-present menu entry

  // Arrow cursor on the SelectIdx grid slot (CalcCursorXYWeapon/CalcCursorXYEquip) — possibly an
  // empty slot; the cursor never reaches the suppressor slot or OPTION (SelectIdx caps at 7/25).
  const cp = menuSlotPos(menuMode, selectIdx - 1);
  drawArrow(cp.arrowX, cp.arrowY);

  renderHud();   // the ROM keeps the HUD (RenderHUD) on screen in the menus
}

// ---- Radio screen render (DrawRadio + the per-frame radio draws) ---------------------------
// Layout from the ROM: RadioTilesMap at (48,24), Snake portrait at (200,40) (DrawRadio,
// Banks0123.asm:10706/10710), TRANSCEIVER/RECV + the static red "120." from txtTransceiv
// (data/menuradiotexts.asm: title (80,8), RECV (56,64), digit chars at (120,33)/(120,41)),
// SEND at (56,56) (txtSend), the live frequency digits at (152,33) (DrawRadioFreq), the LED
// panel at (64,32) (DrawRadioLeds: 12 cells column-major upper-first; the OFF lamps are baked
// into the bg), and the talking portrait frames at (208,48) while Snake's text 10 prints
// (DrawSnakeFrame: SnakePicture1 when (iter & 0x1C)==0, SnakePicture2 when bit 2, else 0).
const RED_DIGIT_TILES = [   // RedDigitTiles (Banks0123.asm:11231): digit -> [top, bottom] chars
  [0xA4, 0xA5], [0xA6, 0xA7], [0xA8, 0xA9], [0xAA, 0xAB], [0xAC, 0xA7],
  [0xAD, 0xAB], [0xAD, 0xA5], [0xAE, 0xA7], [0xAF, 0xA5], [0xAF, 0xAB],
];
// freq-digits.png is the gfxFreqDigits strip, chars 0xA3 ('.') through 0xAF.
function drawRedGlyph(ch, x, y) {
  if (freqDigitsImg) ctx.drawImage(freqDigitsImg, (ch - 0xA3) * 8, 0, 8, 8, x, y, 8, 8);
}
function drawRedDigit(v, x, y) {
  const [t, b] = RED_DIGIT_TILES[v & 15] || RED_DIGIT_TILES[0];
  drawRedGlyph(t, x, y);
  drawRedGlyph(b, x, y + 8);
}
function drawRadioScreen() {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);    // ClearPage0
  if (radioBgImg) ctx.drawImage(radioBgImg, 48, 24);
  if (snakePortraitImg) ctx.drawImage(snakePortraitImg, 200, 40);
  if (textBox && (textBox.id === 10 || textBox.id === 155)) {            // Snake is talking
    const f = textBox.talk || 0;
    if (snakeTalkImgs[f]) ctx.drawImage(snakeTalkImgs[f], 208, 48);
  }
  drawText('TRANSCEIVER', 80, 8);
  if (radioCmd === 1) drawText('SEND', 56, 56);
  else drawText('RECV', 56, 64);
  // Static "120." (txtTransceiv digit rows) + the live BCD frequency (DrawRadioFreq).
  ctx.fillStyle = '#000'; ctx.fillRect(120, 33, 48, 16);        // the characters are drawn with their black background
  drawRedGlyph(0xA6, 120, 33); drawRedGlyph(0xA8, 128, 33); drawRedGlyph(0xA4, 136, 33);
  drawRedGlyph(0xA7, 120, 41); drawRedGlyph(0xA9, 128, 41); drawRedGlyph(0xA5, 136, 41);
  drawRedGlyph(0xA3, 144, 41);
  drawRedDigit(radioFreq >> 4, 152, 33);
  drawRedDigit(radioFreq & 15, 160, 33);
  // DrawRadioLeds (Banks0123.asm:11271): the panel fills in PAIRS — each 8x8 tile holds two
  // LED bars side by side; RadioLedCnt/2 full "ON ON" tiles, then one half-lit "ON OFF"
  // tile when the count is odd; each tile is drawn on BOTH display rows (y 32 and 40).
  for (let col = 0; col < 6; col++) {
    const img = col < (radioLedCnt >> 1) ? ledOnImg
              : (col === (radioLedCnt >> 1) && (radioLedCnt & 1)) ? ledHalfImg : null;
    if (!img) continue;
    ctx.drawImage(img, 64 + col * 8, 32);
    ctx.drawImage(img, 64 + col * 8, 40);
  }
  renderHud();
  drawTextWindow();
}

function drawSnake() {
  // Snake's frame. While the post-hit i-frame timer is non-zero, the sprite flashes red on alternate
  // ITERATIONS (2 ticks each) — SetSnakeSprCol (Banks0123.asm:5489): TickCounter bit 0 == 0 -> SnakeAttrDamage
  // (the red "damage-" frame), else normal colours. Gated only on the timer, so it covers every damage
  // source (guard contact, bullets, deep-water drain). The ROM never hides the sprite — no blink.
  const a = assets.atlas;
  const dead = gameState === 'dead';
  const key = dead ? deadFrameKey() : playerSpriteKey();
  const flash = !dead && snake.invulnTimer > 0 && (tickCounter & 2) === 0;   // red on even iterations
  const drawKey = flash ? ('damage-' + key) : key;
  const f = a.frames[drawKey] || a.frames[key] || a.frames[snake.dir + '-idle'];
  if (f) {
    const fw = a.frameWidth, fh = a.frameHeight;
    const dx = Math.floor(snake.x - a.anchorX);
    const bob = snake.bob && /^(armed-)?water-/.test(key) ? 1 : 0;           // SnakeAttrWater 0F6h, SnakeAttrWaterW 0F5h
    const dy = Math.floor(snake.y - a.anchorY) - bob;
    ctx.drawImage(flash15(assets.sheet), f.x, f.y, fw, fh, dx, dy, fw, fh);
  }
}

// Runs draw passes whose graphics are VDP sprites in the ROM, on the display line the VDP gives them.
function asSprites(...passes) {
  ctx.save();
  ctx.translate(0, SPRITE_LINE);
  for (const p of passes) p();
  ctx.restore();
}

// The actors of the room from the back to the front: of two sprites the one with the lower number is on top, and an actor
// keeps the sprites AddEnemy gave him. Every drawing function draws only the actor whose turn it is.
let drawOnly = null, drawHalf = null;             // drawHalf: only the upper (0) or the lower (1) two sprites of a guard
const turn = (o) => drawOnly === null || drawOnly === o;
const ACTOR_PASSES = [drawMineBlasts, drawCameras, drawBridges, drawBoss, drawScorpions, drawElevRelief, drawMgBlast, drawBarrels, drawJetpacks, drawDogs, drawDuck,
  drawMidBosses, drawHindD, drawBigBoss, drawFakeMadnar, drawGuard, drawPrisoner, drawBullets, drawGasClouds];
function drawActors() {
  const layer = (o) => (o.layers && o.layers.length ? o.layers[0] : 22);
  const parts = [];
  for (const o of roomActorLists().flat().reverse()) {
    const l = o.layers || [], split = l.length === 4 && l[2] !== l[1] + 1 && (guards.includes(o) || elevGuards.includes(o));     // he got what was left
    parts.push({ o, half: split ? 0 : null, layer: layer(o) }); if (split) parts.push({ o, half: 1, layer: l[2] });
  }
  for (const p of parts.sort((a, b) => b.layer - a.layer)) { drawOnly = p.o; drawHalf = p.half; for (const pass of ACTOR_PASSES) pass(); }
  drawOnly = drawHalf = null;
}
// All sprites on their own layer. While a text window is open GameLogic goes straight to GameModeLogic (TextBoxPatch), so the
// figures stay as they were drawn before the iteration that opened it; only while Metal Gear blows up they go on.
let figures = null, figuresCtx = null;
let figuresRoom = -1;                             // the room on that layer, -1: nothing yet
function drawFigures() {
  if (!figures) {
    figures = document.createElement('canvas'); figures.width = VIEW_W; figures.height = VIEW_H + HUD_H;
    figuresCtx = figures.getContext('2d');
  }
  if (!(gameState === 'text' && figuresRoom === currentRoom && mgBlast == null)) {
    const screen = ctx; ctx = figuresCtx;
    ctx.clearRect(0, 0, VIEW_W, VIEW_H + HUD_H);
    asSprites(
      drawElevator,                               // the cabin, in elevator rooms
      drawActors,
      drawCaptureGuards,                          // the scripted capture-scene guards
      drawGrenadeTarget,                          // sprite 9: the grenade-launcher aim crosshair
      drawPlayerShots,                            // sprites 4-8
      drawSnake);                                 // sprites 0-3: in front of everything
    ctx = screen; figuresRoom = currentRoom;
  }
  ctx.drawImage(figures, 0, 0);
}
function draw() {
  if (roomLoadTicks > 0) {                        // DisableScreen (InitRoom3): the whole screen is off, HUD too
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);
    return;
  }
  if (gameState === 'title') { drawTitle(); return; }
  if (gameState === 'gameover') { drawGameOver(); return; }
  if (gameState === 'menu') { drawMenu(); return; }
  if (gameState === 'binoculars') { drawBinoculars(); return; }   // DrawBinocRoom (the telescope view)
  if (gameState === 'intro' && introStatus < 0) {   // GS_StartGame's ClearScreen: black,
    ctx.fillStyle = '#000';                         // no HUD, the music already playing
    ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);
    return;
  }
  // The escape ending (EndingLogic): the radio segments draw the radio UI, the rest a black
  // backdrop with Snake + the explosion flash + the countdown; texts return to 'ending'.
  const inEnding = gameState === 'ending' || (gameState === 'text' && textReturnState === 'ending');
  if (inEnding) { if (endingRadio) drawRadioScreen(); else drawEnding(); return; }
  if (gameState === 'radio' || introRadio || (gameState === 'text' && textReturnState === 'radio')) {
    drawRadioScreen();                            // the text window prints OVER the radio UI
    return;                                       // (introRadio: the intro's scripted call, text 2)
  }
  ctx.clearRect(0, 0, VIEW_W, VIEW_H);
  // SetRoomPal's draw-time palette picks (re-applied on menu close, so this matches the
  // ROM): a DARK room (123-125/220-221) renders BLACK (RoomPalette11) unless the
  // FLASHLIGHT is selected — checked BEFORE the goggles (ChkFlashLight falls through to
  // ChkGogglesPal only when lit); the goggles grey the room (RoomPalette10) anywhere else.
  let roomImg = assets.room;
  if (DARK_ROOMS.has(currentRoom) && selectedItem !== SELECTED_FLASHLIGHT && assets.roomDark)
    roomImg = assets.roomDark;
  else if (selectedItem === SELECTED_GOGGLES && assets.roomGoggles)
    roomImg = assets.roomGoggles;
  const shakeY = lorryShakeY();                   // the moving lorry's screen wobble
  ctx.save();
  if (shakeY) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H); ctx.translate(0, -shakeY); }      // SetVertScroll: a higher scroll register moves everything up
  if (roomImg) ctx.drawImage(roomImg, 0, 0, VIEW_W, VIEW_H);

  if (devShowCollision) drawCollisionOverlay();   // ?collision: tint solid tiles
  drawMetalGear();                                // ChkDrawMetalGear: the block at (0x60,0x20)
  drawRoomItems();
  drawPitfalls();                                 // the holes sit under everything
  drawDoors();
  drawLasers();                                   // beams under the sprites, goggles only
  drawPowerSwitchFloor();                         // the live electric tiles' pulse
  drawDestroyedPowerSwitch();                     // ChkDrawDestroyPS: the wrecked switch
  drawMines();                                    // buried mines (revealed by the detector)
  drawHindDBody();                                // Hind D (room 50): the helicopter itself is tiles
  drawAlertSign();                                // GuardSetAlarm's "!" tile
  drawTextWindow();                               // GAME_MODE_TEXT_BOX: bitmap, so every sprite stands in FRONT of it
  renderHud();                                    // bitmap too: a figure at the bottom of the room stands in front of the bar
  drawFigures();

  ctx.restore();
  drawCaptureFade();  // FadeOutLogic's black-out covers the whole frame, HUD included
}

// The escape ending (EndingLogic) — black backdrop with Snake running, the explosion flash, the
// final countdown, and (status 10-11) Big Boss's threat text. Radio segments go through
// drawRadioScreen instead. Black is the ROM's own backdrop here (EndingSetup: ClearScreen). (#145)
function drawEnding() {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, VIEW_W, VIEW_H + HUD_H);
  drawEndingExplosion();                                       // EndingExplosion: the real ExploxionTiles frames + the palette flash
  if (endingStatus <= 3 && assets.atlas && assets.sheet) {
    // EndingSnakeRun (statuses 0-1): SnakeSprId 4/5 = SprSnakeDown1/2 on TickCounter bit 3 — Snake runs
    // TOWARDS the camera with the blast behind. Statuses 2-3: SnakeSprId 0 = SprSnakeUp, looking back at it.
    const a = assets.atlas;
    const key = endingStatus <= 1 ? ((tickCounter & 8) ? 'down-walk2' : 'down-walk1') : 'up-idle';
    const f = a.frames[key];
    if (f) asSprites(() => ctx.drawImage(assets.sheet, f.x, f.y, a.frameWidth, a.frameHeight,
      Math.round(snake.x - a.anchorX), Math.round(snake.y - a.anchorY), a.frameWidth, a.frameHeight));
  }
  if (endingStatus === 0) {                                    // DrawDestrucTimer (the final count)
    drawDestructTimer(endingTimer);
  }
  drawTextWindow();                                           // Big Boss's threat (text 15) etc.
}
// Draws what endingExplosionTick last put on screen, with the RoomPalette13 or 15 atlas. Tiles +
// palettes from RoomViewer --export-ending.
function drawEndingExplosion() {
  if (!endExplodeMeta || !endExplodeImg) return;
  if (endBlastFrame < 0) return;
  const img = (endBlastFlash && endExplodeFlashImg) ? endExplodeFlashImg : endExplodeImg;
  const fr = endExplodeMeta.frames[endBlastFrame]; if (!fr) return;
  const ts = endExplodeMeta.tile || 8, atlas = endExplodeMeta.atlas || {};
  for (let r = 0; r < fr.rows; r++)
    for (let c = 0; c < fr.cols; c++) {
      const id = fr.map[r * fr.cols + c];
      if (!id) continue;                                       // 0 = empty cell
      const a = atlas[id]; if (!a) continue;
      ctx.drawImage(img, a[0], a[1], ts, ts, fr.x + c * ts, fr.y + r * ts, ts, ts);
    }
}

// The HUD (RenderHUD, logic/hud.asm), faithful to the ROM's layout: a bottom strip (screen Y 192-211,
// the MSX2 frame is 212 lines) holding LIFE + CLASS on the left, the CALL sign slot in the middle,
// and the WEAPON (icon + ammo) and ITEM boxes on the right, drawn at the ROM's exact screen
// coordinates. Text uses the game font (font.png / gfxFont). The destruction timer that shares the
// CALL slot is out of scope.
function renderHud() {
  ctx.fillStyle = '#000'; ctx.fillRect(0, VIEW_H, VIEW_W, HUD_H);   // bottom HUD backdrop
  drawCallSign();   // DrawCallTimer runs inside RenderHUD (logic/hud.asm:11)

  // LIFE (DrawLife): "LIFE" at (16,193); white-outline box (49,193,50x8); red fill = Life over the
  // 0x30 (48) scale at (50,194), 6 tall; empty when Life <= 1. Fill colour 88h -> palette index 8 = red.
  drawText('LIFE', 16, 193);
  drawHudBox(49, 193, 50, 8);   // DrawRect NX=50 NY=8: the outline covers rows 193-200
  if (snake.life > 1) {
    ctx.fillStyle = '#ff0000';  // the 6-row fill (194-199) exactly fills the interior
    ctx.fillRect(50, 194, Math.max(0, Math.min(LIFE_BAR_SCALE, snake.life)), 6);
  }

  // CLASS (DrawClass): "CLASS" at (8,201) + (Class+1) rank stars at (52,201), 8px apart. The star is
  // the ROM's own glyph (gfxSymbChars[0] = font glyph 11, drawn yellow — tile 0x3B via DrawChar/0x4B).
  drawText('CLASS', 8, 201);
  for (let i = 0; i <= snake.class; i++) drawStar(52 + i * 8, 201);

  // WEAPON (DrawWeaponHUD): box (159,193,58x18) + weapon icon (160,194) + 3-digit ammo (192,200).
  drawHudBox(159, 193, 58, 18);
  // DrawWeaponHUD (Banks0123.asm:2110-2120): the icon lands at `ld de,0A0C2h` = (160,194) for a
  // 32x16 weapon; a 16x16 one (ids 5-7) adds +8 to X to centre it in the same box -> 168. (#81)
  drawHudIcon('w', selectedWeapon, selectedWeapon >= 5 ? 168 : 160, 194);
  if (weapons.has(selectedWeapon)) drawText(ammo3(weapons.get(selectedWeapon)), 192, 200);
  // ITEM (DrawItemHUD): box (222,193,27x18) + item icon (224,194).
  drawHudBox(222, 193, 27, 18);
  drawHudIcon('i', selectedItem, 224, 194);
  drawCardNumber();
}
// DrawItemHUD's tail (Banks0123.asm:2296-2311): for a KEYCARD (SELECTED_CARD1 <= item <
// SELECTED_RATION) it draws the card's "identification number" — the item's stored amount — as a
// single character at `ld de,0F0C8h`. That is an IMMEDIATE, so D = 0F0h = X = 240 and E = 0C8h =
// Y = 200 (DrawChar hands `de` to VDP_Copy_Byte, which is D=X/E=Y). (#44)
// The stored amount is BCD in the ROM (31h..38h for cards 1-8) and a raw integer here, so take the
// low nibble — that is the digit the ROM's DrawChar receives. The wider BCD gap stays open as #68.
function drawCardNumber() {
  if (selectedItem < SELECTED_CARD1 || selectedItem >= SELECTED_RATION) return;
  const amount = items.get(selectedItem);
  if (!amount) return;
  drawText(String(amount & 0x0F), 240, 200);
}

// The blinking CALL sign (DrawCallTimer, logic/hud.asm:25-55): drawn only while a call rings
// (RadioCallFlag == 1), erased in the weapon/equipment menus (GameMode 2/3 — our drawMenu calls
// renderHud too, hence the gameState check), and blinking with TickCounter bit 3 (visible the 8
// iterations it is clear — callTickCounter counts ROM iterations, see chkIncomingCall's pacing
// note). txtCALL (data/hudstartendtexts.asm:74) prints chars 0x9C-0x9E at (120,193) and
// 0x9F-0xA1 at (120,201) — the exported call-sign.png is that 24x16 graphic in one image.
// The ring SFX that DrawCallTimer also fires lives in chkIncomingCall (same TickCounter timing).
function drawCallSign() {
  // The destruction countdown owns the slot once armed (DrawCallTimer -> DrawDestrucTimer).
  if (destructionOn) { drawDestructTimer(destructShown ?? destructTimer); return; }
  if (radioCallFlag !== 1 || gameState === 'menu') return;
  if ((callTickCounter & 8) !== 0) return;   // blink: visible only while bit 3 is clear
  if (callSignImg) ctx.drawImage(callSignImg, 120, 193);
  else drawText('CALL', 120, 193);   // fallback if the export is missing
}

// White HUD box outline (DrawRect, colour 0Eh). The ROM's DrawRect(X,Y,NX,NY) outlines a
// region covering EXACTLY NX x NY pixels (rows Y..Y+NY-1); a canvas strokeRect with
// lineWidth 1 needs w-1/h-1 for the same footprint — passing NX/NY directly painted the
// bottom/right border one pixel outside (user-reported: a black line inside the LIFE bar
// box, and the box bottom touching the CLASS row).
function drawHudBox(x, y, w, h) {
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

// Blit a weapon/item icon (hud-icons.png, keyed "w<id>"/"i<id>") at (x,y). No-op if none/missing.
function drawHudIcon(kind, id, x, y) {
  if (!id || !hudIcons || !hudIconsAtlas || !hudIconsAtlas.icons) return;
  const ic = hudIconsAtlas.icons[kind + id];
  if (ic) ctx.drawImage(flash15(hudIcons), ic.x, ic.y, ic.w, hudIconsAtlas.frameHeight, x, y, ic.w, hudIconsAtlas.frameHeight);
}

// Format an ammo/amount the way Render3Numbers does (logic/hud.asm:291): three character cells, but the
// hundreds digit is BLANK when zero while the tens and units are always drawn (so 0 -> " 00", 7 -> " 07",
// 150 -> "150"). The blank keeps the tens/units in a fixed column. drawText skips the leading space.
function ammo3(n) {
  n = Math.max(0, Math.min(999, n | 0));
  const h = Math.floor(n / 100);
  return (h ? String(h) : ' ') + String(n % 100).padStart(2, '0');
}

// Draw a string with the game font (font.png / gfxFont; DrawChar): glyph index = charCode - first,
// one 8x8 glyph per character (8px advance). Characters outside the table are skipped.
// The apostrophe (0x97) and dakuten (0x98) advance only 4px (TW_PrintChar5,
// Banks0123.asm:8026-8033) — the next letter merges into the glyph cell; our transparent
// glyph blits compose exactly like the ROM's TIMP copy.
function drawText(str, x, y) {
  if (!fontImg || !fontMeta) return;
  const { charW, charH, first, count } = fontMeta;
  let dx = x;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const gi = code - first;
    if (gi >= 0 && gi < count)
      ctx.drawImage(fontImg, gi * charW, 0, charW, charH, dx, y, charW, charH);
    dx += (code === 0x97 || code === 0x98) ? 4 : charW;
  }
}

// Draw the ROM rank star glyph (the yellow star appended to font.png at fontMeta.starX) at (x,y).
function drawStar(x, y) {
  if (!fontImg || !fontMeta || fontMeta.starX == null) return;
  ctx.drawImage(fontImg, fontMeta.starX, 0, fontMeta.charW, fontMeta.charH, x, y, fontMeta.charW, fontMeta.charH);
}

// Draw the active room's doors using the decoded door graphics. West/East doors are
// sheared into the recessed-wall parallelogram (reproducing the per-column shift in
// drawdoors.asm). While opening, the door is wiped away directionally — revealing the
// room behind it — matching erasedoor.asm (north L->R, south R->L, west/east diagonal,
// the west/east diagonals clipped in the sheared frame, #140). An open door draws nothing.
// The lines EraseDoor* has drawn so far, in black, whatever is behind the door. k = how many (EraseDoorDat, erasedoor.asm).
const doorLines = (d) => (d.opening ? Math.max(0, ((d.openTotal || DOOR_OPEN_TICKS) - d.openTimer) >> 1) : 99);
function blackDoorLines(d) {
  const { x, y, type } = d, k = doorLines(d); if (k <= 0) return;
  ctx.fillStyle = '#000';
  if (type === 1) ctx.fillRect(x, y, Math.min(k, 24), 32);                                      // from the left
  else if (type === 2) { const n = Math.min(k, 32); ctx.fillRect(x + 32 - n, y, n, 8); }        // from the right
  else if (type === 3) { const n = Math.min(k, 35); for (let i = 0; i < 8; i++) ctx.fillRect(x + i, y + 4 * i + 36 - n, 1, n); }       // from below
  else if (type === 4) { const n = Math.min(k, 35); for (let i = 0; i < 8; i++) ctx.fillRect(x + i, y + 28 - 4 * i, 1, n); }           // from above
  else if (type === 5) { const n = Math.min(k, 12); ctx.fillRect(x + 12 - n, y, 2 * n, 32); }   // from the centre
}
function drawDoors() {
  // Doors and prison walls are drawn from the room's tile slots, which ChkGogglesPal's grey
  // palette covers. With the goggles selected each door draws its RoomPalette10 variant
  // (door-gfx.json 'gogglesImg', exported like the rooms' .goggles.png). Only when that asset is
  // missing does a CSS grayscale filter stand in — and it warns once (#141).
  const infrared = selectedItem === SELECTED_GOGGLES;
  const gogglesFallback = infrared && activeDoors.some((d) => !d.open && d.img && !d.gogglesImg);
  if (gogglesFallback) { warnMissingGogglesDoor(activeDoors.find((d) => !d.gogglesImg).imgName || 'a door');
                         ctx.save(); ctx.filter = 'grayscale(1)'; }
  for (const d of activeDoors) {
    if (d.opening || d.erased) blackDoorLines(d);
    if ((d.open && !(d.erased && d.type === 3)) || !d.img) continue;
    // SetRoomPal: a dark room is black unless the flashlight is selected (ChkFlashLight runs instead of
    // ChkGogglesPal there, so the goggles do not help); elsewhere the goggles select RoomPalette10. (#141)
    const unlit = DARK_ROOMS.has(d.room) && selectedItem !== SELECTED_FLASHLIGHT;
    const dImg = flash15(electricDoor((unlit && d.darkImg) || (infrared && d.gogglesImg) || d.img, d.img));
    const s = d.srect, w = s.w, h = dImg.height || s.h;
    // One line per iteration (logic/doors/erasedoor.asm): k = the lines that are gone.
    let k = d.opening ? Math.max(0, ((d.openTotal || DOOR_OPEN_TICKS) - d.openTimer) >> 1) : 0;
    if (d.type === 3) k = d.open ? 31 : Math.max(0, k - 4);     // EraseDoorWest counts from 35 down to 1: four lines below the door, and never the top one
    if (d.shear) {
      // West and east doors: every column stands 4 pixels lower (west) or higher (east) than the one before, in whole
      // pixels. EraseDoorWest takes the bottom row of every column first, EraseDoorEast (Y + 28 - 4i) the top row.
      const n = h - k, top = d.type === 4 ? k : 0; if (n <= 0) continue;
      for (let i = 0; i < w; i++) ctx.drawImage(dImg, i, top, 1, n, s.x + i, s.y + (d.shear > 0 ? 4 * i : 4 * (w - 1 - i)) + top, 1, n);
    } else if (d.type === 5) {                     // EraseDoorElevator: from the centre to both sides
      const n = w / 2 - k; if (n <= 0) continue;
      ctx.drawImage(dImg, 0, 0, n, h, s.x, s.y, n, h); ctx.drawImage(dImg, w - n, 0, n, h, s.x + w - n, s.y, n, h);
    } else if (d.type <= 2) {                      // EraseDoorNorth: from the left; EraseDoorSouth: from the right
      const n = w - k; if (n <= 0) continue; const x = d.type === 1 ? k : 0;
      ctx.drawImage(dImg, x, 0, n, h, s.x + x, s.y, n, h);
    } else ctx.drawImage(dImg, s.x, s.y);
  }
  if (gogglesFallback) ctx.restore();
}

// ---- Dev perf HUD (?perf) --------------------------------------------------
// Diagnostic for issue #2 (long-session slowdown that resets on a room change). Opt-in via ?perf,
// like the other dev hooks. Reads the four signals that tell the hypotheses apart:
//   - fps drops but upd/drw stay low + ticks/frame rises  -> the loop is compensating (browser
//     RAF throttling / real-time still correct), not a per-frame-cost leak.
//   - upd or drw ms climbs over a long stay in one room    -> per-frame work is growing; the
//     g/b/s counts below say whether it's guards/bullets/shots.
//   - heap climbs steadily                                 -> a memory leak (GC pressure slowdown).
let devPerf = false;
const perf = { frames: 0, fps: 0, updMs: 0, drwMs: 0, ticks: 0, lastSample: 0 };
function perfSample(now, updMs, drwMs, ticks) {
  perf.frames++;
  perf.updMs = perf.updMs * 0.9 + updMs * 0.1;   // EWMA so the readout doesn't jitter
  perf.drwMs = perf.drwMs * 0.9 + drwMs * 0.1;
  perf.ticks = ticks;
  if (!perf.lastSample) perf.lastSample = now;
  if (now - perf.lastSample >= 500) {            // recompute fps twice a second
    perf.fps = perf.frames * 1000 / (now - perf.lastSample);
    perf.frames = 0; perf.lastSample = now;
  }
}
// ---- Dev URL options: ONE registry, used by ?help, the console banner and the parser ---------
// Kept as data so the three can never drift apart (the previous list lived only in scattered
// comments at the bottom of main(), so nothing told you what existed).
const DEV_OPTIONS = [
  ['?room=N',    'Jump straight into room N (0-235). Snake is placed on open floor; ladder and water rooms enter their own mode. Skips the title.'],
  ['?showroom',  'Show the current room number on screen (top-right). Toggle any time with F2 — no URL needed.'],
  ['?arsenal',   'Grant every weapon with ammo, the suppressor, 3 rations, all 8 keycards and the key items. Needed before the 1-7 weapon keys do anything (see below).'],
  ['?goggles',   'Grant + select the infrared goggles (for the laser rooms).'],
  ['?alert',     'Force the guard alert on.'],
  ['?red',       'Force a RED alert (arms reinforcements).'],
  ['?sleep',     'Make the current room’s guard start asleep.'],
  ['?capture',   'Drop Snake inside room 8’s capture trigger zone.'],
  ['?mgko',      'Destroy Metal Gear on spawn (use with ?room=118): opens door 99 and starts the self-destruct countdown, skipping the 16-bomb puzzle.'],
  ['?collision', 'Tint solid tiles, to see the collision map.'],
  ['?perf',      'Performance HUD: fps, ticks/frame, update/draw ms, actor counts, heap (for the slowdown bug #2).'],
  ['?help',      'Show this list in the page.'],
  ['#auto',      'Skip the title and boot straight into play.'],
];
const DEV_KEYS = [
  ['Arrows',      'Move'],
  ['Space / M',   'Fire (hold for SMG autofire)'],
  ['N / Shift',   'Punch'],
  ['1 - 7',       'Select weapon — handgun, SMG, grenade, rocket, mine, plastic bomb, missile. Like the ROM’s F1-F7 SelectWeapon, a weapon you do NOT own is ignored: without ?arsenal only the handgun responds.'],
  ['0',           'Holster (no weapon)'],
  ['Q / E',       'Open the weapon / item menu'],
  ['I',           'Cycle the selected item'],
  ['R',           'Radio (the ROM’s F4)'],
  ['P',           'Pause — while paused, typed letters/digits go to the password buffer'],
  ['F2',          'Toggle the room-number display'],
  ['F4 / F5',     'While paused: the saved games. F5 on the GAME OVER screen: continue'],
  ['B',           'File a bug report with the last ~20s of gameplay'],
];
// ?help renders the registry into the page as a plain overlay (no canvas drawing, so it is
// readable at any scale and selectable/copyable).
function showDevHelp() {
  if (typeof document === 'undefined' || !document.body) return;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const row = ([k, d]) => `<tr><td style="padding:2px 12px 2px 0;color:#9ef0a0;white-space:nowrap;vertical-align:top"><code>${esc(k)}</code></td><td style="padding:2px 0;color:#d8d8d8">${esc(d)}</td></tr>`;
  const box = document.createElement('div');
  box.id = 'dev-help';
  box.setAttribute('style',
    'position:fixed;inset:0;z-index:9999;overflow:auto;background:rgba(8,10,14,.95);' +
    'color:#d8d8d8;font:13px/1.5 ui-monospace,Consolas,monospace;padding:24px');
  box.innerHTML =
    `<div style="max-width:900px;margin:0 auto">` +
    `<h2 style="color:#9ef0a0;margin:0 0 4px">Metal Gear JS — dev options</h2>` +
    `<p style="margin:0 0 18px;color:#8a8a8a">${esc(APP_VERSION_FULL)} — press Esc or click to close</p>` +
    `<h3 style="color:#9ef0a0;margin:0 0 6px">URL options</h3>` +
    `<p style="margin:0 0 8px;color:#8a8a8a">Combine with <code>&amp;</code>, e.g. ` +
    `<code>?room=37&amp;arsenal&amp;showroom</code></p>` +
    `<table style="border-collapse:collapse;margin-bottom:22px">${DEV_OPTIONS.map(row).join('')}</table>` +
    `<h3 style="color:#9ef0a0;margin:0 0 6px">Keys</h3>` +
    `<table style="border-collapse:collapse">${DEV_KEYS.map(row).join('')}</table>` +
    `</div>`;
  const close = () => box.remove();
  box.addEventListener('click', close);
  window.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); window.removeEventListener('keydown', onEsc); }
  });
  document.body.appendChild(box);
}
// The room-number readout (?showroom / F2). Drawn top-right so it clears the HUD's life bar.
let devShowRoom = false;
function drawRoomHud() {
  if (!devShowRoom) return;
  const label = 'ROOM ' + currentRoom;
  ctx.save();
  ctx.font = '8px monospace';
  ctx.textBaseline = 'top';
  const w = Math.ceil(ctx.measureText(label).width) + 6;
  ctx.fillStyle = 'rgba(0,0,0,.65)';
  ctx.fillRect(VIEW_W - w - 2, 2, w, 11);
  ctx.fillStyle = '#9ef0a0';
  ctx.fillText(label, VIEW_W - w + 1, 4);
  ctx.restore();
}
function drawPerfHud() {
  const m = (typeof performance !== 'undefined' && performance.memory)
    ? (performance.memory.usedJSHeapSize / 1048576).toFixed(0) + 'M' : 'n/a';
  const lines = [
    'fps ' + perf.fps.toFixed(0) + '  tk/f ' + perf.ticks,
    'upd ' + perf.updMs.toFixed(2) + ' drw ' + perf.drwMs.toFixed(2),
    'g' + guards.length + ' b' + bullets.length + ' s' + playerShots.length + ' r' + currentRoom,
    'heap ' + m,
  ];
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,.65)';
  ctx.fillRect(0, 0, 92, 4 + lines.length * 9);
  ctx.fillStyle = '#9ef0a0';
  ctx.font = '8px monospace';
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, 2, 2 + i * 9));
  ctx.restore();
}

// ---- Fixed-timestep loop ---------------------------------------------------
let running = false, paused = false, last = 0, acc = 0;
function loop(now) {
  if (!running || paused) return;
  if (!last) last = now;
  acc += now - last;
  last = now;
  if (acc > 250) acc = 250;          // clamp after tab-out so we don't spiral
  let ticks = 0;
  const t0 = devPerf ? performance.now() : 0;
  while (acc >= TICK_MS) { update(); acc -= TICK_MS; ticks++; }
  const t1 = devPerf ? performance.now() : 0;
  inBetween(draw);
  drawRoomHud();                                   // ?showroom / F2
  if (devPerf) { perfSample(now, t1 - t0, performance.now() - t1, ticks); drawPerfHud(); }
  requestAnimationFrame(loop);
}

// Freeze the sim (keeps the last frame on screen) so the guard can be inspected.
// SetPauseMode: SFX 0x4D takes over all three channels, and RestoreSoundData brings the music back where it was. So the
// whole audio context is stopped, and the pause sound plays through a context of its own.
let pauseMuted = false, pauseCtx = null;
function pauseSound(on) {
  pauseMuted = on;
  if (!audioCtx) return;
  if (!on) { audioCtx.resume().catch(() => {}); return; }
  audioCtx.suspend().catch(() => {});
  if (!assets.pauseBuf) return;
  pauseCtx = pauseCtx || new (window.AudioContext || window.webkitAudioContext)();
  const src = pauseCtx.createBufferSource();
  src.buffer = assets.pauseBuf;
  src.connect(pauseCtx.destination);
  src.start();
}
function togglePause() {
  if (!running) return;              // nothing to pause before the game starts
  if (bugFormOpen || savesOpen) return;   // the bug-report form owns the pause flag while it's up — don't desync it
  // The ROM's F1 pause shares the Playing F-key gate: no pausing in the ladder/elevator
  // rooms or room 204 (Banks0123.asm:12112-12119). Unpausing always works.
  if (!paused && gameState === 'play' && fkeysBlocked()) return;
  paused = !paused;
  if (!paused) chkPasswords();        // ExitPauseMode: check a password/SAVE/LOAD typed while paused
  if (pauseBtn) pauseBtn.textContent = paused ? '▶ Resume' : '⏸ Pause';
  pauseSound(paused);
  if (paused) redrawStatic();
  else { last = 0; acc = 0; requestAnimationFrame(loop); }
}
// Redraw the held frame plus PAUSE (used while paused, since loop() is stopped). PrintPause (Banks0123.asm:10379): a
// black box of 28h x 8 at (6Ch,58h) with txtPause (word 586Ch = YYXX) on it, in the bitmap over the room.
function redrawStatic() { draw(); if (paused) drawPause(); }
function drawPause() {
  ctx.fillStyle = '#000';
  ctx.fillRect(0x6C, 0x58, 0x28, 8);
  drawText('PAUSE', 0x6C, 0x58);
}

// ---- Boot (the loop starts immediately; the first gesture unlocks audio) ----
function startLoop() {
  if (running) return;
  running = true;
  last = 0; acc = 0;
  requestAnimationFrame(loop);
}
// Browser autoplay policy: audio needs a user gesture. Until the first keypress the boot
// runs silent — which matches the ROM anyway (InitKonamiLogo mutes the sound, 0x5C); the
// title SFX simply join in from the first gesture onward.
async function unlockAudio() {
  if (audioCtx) return;
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    // Master bus: everything (via audioOut) feeds this, which fans out to the speakers AND a
    // MediaStream tap so the bug-report recorder can capture game audio (captureStream is video-
    // only). Created here, with the context, so the bus exists before any sound plays.
    audioBus = audioCtx.createGain();
    audioBus.connect(audioCtx.destination);
    try { captureDest = audioCtx.createMediaStreamDestination(); audioBus.connect(captureDest); } catch (e) {}
    bugRefreshAudio();           // restart the rolling recorders so new segments include audio
    await loadSounds();
  } catch (e) {
    console.warn('Audio init failed:', e);
  }
}

async function main() {
  try {
    await loadAssets();
  } catch (e) {
    errEl.textContent =
      'Could not load assets from web/assets/.\n' + e.message +
      '\n\nRun the export tools first, then serve this folder over http ' +
      '(e.g. `node serve.js` or `python -m http.server` in web/), ' +
      'since browsers block fetch() for file:// URLs.';
    return;
  }
  // Dev hook: ?room=N jumps to a room (for inspecting doors); snake placed on open floor. A ladder
  // room (224-226) enters ladder-walk mode instead (the ladder door is end-game / unreachable).
  const rn = new URLSearchParams(location.search).get('room');
  // ?capture: drop Snake inside room 8's capture zone (X 0xC0-0xD0). The zone isn't
  // reachable on foot in the exported cluster (room 8's right side is entered from
  // unexported rooms), so this hook exercises the scene until that cluster expansion.
  if (new URLSearchParams(location.search).has('capture')) {
    devCapture = true;
    setRoom(8);
    // The real approach: the bottom corridor (y >= 0x80) is the only strip reaching room
    // 12's edge, so the ROM capture happens walking it leftward past the tank — place
    // Snake there, inside the trigger zone.
    snake.x = 0xC8;
    snake.y = 0xA0;
    if (!freeAt(snake.x, snake.y))
      for (let y = 0x80; y < VIEW_H - 8; y += 4) if (freeAt(snake.x, y)) { snake.y = y; break; }
    snake.dir = 'left';
    gameState = 'play';
  } else if (rn != null && rooms.has(+rn)) {
    setRoom(+rn);
    if (LADDER_ROOMS.has(+rn)) {
      enterLadderRoom();
    } else if (ROOMS_WATER.has(+rn)) {
      enterWaterRoom();
    } else {
      for (let y = 16; y < VIEW_H - 16 && !freeAt(snake.x, snake.y); y += 4)
        for (let x = 16; x < VIEW_W - 16; x += 4) if (freeAt(x, y)) { snake.x = x; snake.y = y; break; }
    }
  }

  // Boot into the title sequence (GS_KonamiLogo) — unless a dev hook jumps into play.
  // Editing the #hash on an open page is only a fragment navigation (no reload, main()
  // never re-runs) — reload so typing #auto into the address bar takes effect.
  window.addEventListener('hashchange', () => location.reload());
  const devSkipTitle = rn != null || devCapture || location.hash === '#auto';
  if (!devSkipTitle) {
    // The boot WAITS for one gesture: the browser autoplay policy blocks audio until a
    // user interaction, and the swoop SFX is due ~3s into the auto-running boot — a
    // mid-boot first keypress reached it too late (user-reported: the swoop was missing
    // or broken). The gesture unlocks the AudioContext AND decodes every buffer before
    // the Konami reveal starts, so the whole boot plays with sound ready.
    gameState = 'title'; titlePhase = 'gate'; titleCnt = 0;
    if (gate) {
      // The game's own metallic logo (gfxMetalGearLogo blocks: metal.png + gear.png) instead of the
      // plain green prompt — more inviting. Cosmetic only; the gesture still unlocks audio and the
      // ROM Konami scroll plays next.
      gate.innerHTML =
        '<div class="mg-logo">' +
          '<img class="mg-metal" src="assets/metal.png" alt="METAL">' +
          '<img class="mg-gear" src="assets/gear.png" alt="GEAR">' +
        '</div>' +
        '<div class="mg-start">Press any key &middot; Tap to start</div>';
      gate.classList.remove('hidden');
    }
    const begin = async () => {
      window.removeEventListener('keydown', begin);
      canvas.removeEventListener('click', begin);
      if (gate) gate.removeEventListener('click', begin);
      await unlockAudio();
      if (gate) gate.classList.add('hidden');
      titlePhase = 'konami-reveal'; titleCnt = -1;
    };
    window.addEventListener('keydown', begin);
    canvas.addEventListener('click', begin);
    if (gate) gate.addEventListener('click', begin);   // the overlay sits over the canvas — catch taps/clicks on it too
  } else {
    if (gate) gate.classList.add('hidden');
    // Dev flows start instantly; audio joins in from the first gesture as before.
    window.addEventListener('keydown', () => unlockAudio(), { once: true });
    canvas.addEventListener('click', () => unlockAudio(), { once: true });
  }
  wireSaves();
  startLoop();
  showVersion();       // stamp the page footer + console with the running build
  initBugReporter();   // dev/QA: start the rolling 20s gameplay recorder for the B bug-report key
  // Dev hooks: ?alert forces the guard alert (for capture).
  if (new URLSearchParams(location.search).has('alert')) devForceAlert = true;
  if (new URLSearchParams(location.search).has('red')) devForceRed = true;   // force red alert (reinforcements)
  if (new URLSearchParams(location.search).has('collision')) devShowCollision = true;   // tint solid tiles
  if (new URLSearchParams(location.search).has('perf')) devPerf = true;   // ?perf: perf HUD for the slowdown bug (#2)
  if (new URLSearchParams(location.search).has('showroom')) devShowRoom = true;   // ?showroom: room number on screen (F2 toggles)
  if (new URLSearchParams(location.search).has('help')) showDevHelp();            // ?help: the DEV_OPTIONS/DEV_KEYS overlay
  // ?sleep: make the current room's guard start asleep (no cluster room carries the ROM sleeping flag
  // yet, so this dev hook lets the sleep/wake behaviour be exercised).
  if (new URLSearchParams(location.search).has('sleep') && guard) { guard.sleepy = true; guard.asleep = true; }
  // ?goggles: grant + select the infrared goggles (for the laser rooms — their real pickup
  // room isn't exported; in the cluster the demo goggles sit in room 2).
  if (new URLSearchParams(location.search).has('goggles')) { items.set(SELECTED_GOGGLES, 1); selectedItem = SELECTED_GOGGLES; }
  // ?arsenal: grant every weapon with ammo, the suppressor, 3 rations, and ALL EIGHT
  // keycards — for boss/dev testing without the collection walk (e.g. ?capture&arsenal:
  // the capture strips it all, the equipment bag in room 168 recovers it; or
  // ?room=22&arsenal to open room 22's CARD3 door into Machine Gun Kid's room 20).
  if (new URLSearchParams(location.search).has('arsenal')) {
    for (let w = 1; w <= 7; w++) weapons.set(w, 30);
    invSuppressor = true;
    selectedWeapon = 1;
    items.set(SELECTED_RATION, 3);
    for (let c = 0; c < 8; c++) items.set(SELECTED_CARD1 + c, 1);   // CARD1..CARD8
    items.set(SELECTED_GAS_MASK, 1);     // owned, NOT selected (the gas/dark checks key
    items.set(SELECTED_FLASHLIGHT, 1);   // on the SELECTION, like the ROM)
    items.set(SELECTED_ANTIDOTE, 1);     // the desert (real pickup: room 138)
    items.set(SELECTED_BOMB_SUIT, 1);    // the roof air-flow gate (room 53)
    items.set(SELECTED_PARACHUTE, 1);    // the roof fall (room 117 -> 204)
    items.set(SELECTED_CIGARETTES, 2);   // dev boots bypass the intro grant — needed for the countdown test
    items.set(SELECTED_BINOCULARS, 1);   // owned, NOT selected — for testing binoculars/telescope mode
  }
  // ?mgko: destroy Metal Gear on spawn into room 118 (door 99 open + the self-destruct countdown
  // running) — a dev shortcut to test Big Boss / countdown / escape / ending WITHOUT the 16-bomb leg
  // puzzle. Use with ?room=118 (&arsenal). Silent: no EMERGENCY text.
  if (new URLSearchParams(location.search).has('mgko') && currentRoom === 118) destroyMetalGear(true);
  freshGame = serializeProgress();       // with what the dev options gave
}

freshGame = serializeProgress();
main();
