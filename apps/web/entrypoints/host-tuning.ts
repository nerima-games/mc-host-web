import { DeltaTimeSecs } from '@nerima-games/mc-kernel'

/**
 * plan.md §3.4's measured clamp, applied by the DELTA'S PRODUCER.
 *
 * `@nerima-games/mc-kernel` contract is explicit that this is not part of the
 * `DeltaTimeSecs` brand and is not applied by mc-compose: "It is a simulation
 * invariant belonging to whoever produces the delta". The host produces it, so
 * the host clamps it — and without the clamp a backgrounded tab returns for its
 * first frame with a delta of several seconds, which every integrator in the
 * roster would step straight through a wall.
 */
export const FIRST_FRAME_SECS = 0.016
const MIN_FRAME_SECS = 0.001
const MAX_FRAME_SECS = 0.05

export const clampDelta = (raw: number): DeltaTimeSecs =>
  DeltaTimeSecs(Math.min(Math.max(MIN_FRAME_SECS, raw), MAX_FRAME_SECS))

/** How often the FPS readout is recomputed. Long enough to be a rate, short enough to watch. */

/**
 * How fast the player walks, jumps and turns.
 *
 * These are host-side browser tuning values. mc-sim owns the simulation
 * contract and accepts this physics configuration; keeping the values here
 * makes this product composition's tuning explicit.
 */
export const WALK_SPEED_M_PER_S = 4.3
/**
 * Jump take-off speed, m/s.
 *
 * Was 8.4 (`0.42 blocks/tick x 20 ticks/s`, vanilla Java's own tick-rate
 * conversion) until it was measured against gravity and found to send an
 * ordinary jump 3.5+ blocks into the air — real enough to trigger this
 * package's `ceil(fallDistance - 3)` fall-damage rule on every single jump.
 *
 * That is not a fall-damage bug; it is this constant. `@nerima-games/mc-physics`'s
 * `GRAVITY_Y = -9.82` is independently CITED to the reference implementation's
 * own source (`docs/public-api.md`'s constants table: `packages/game/
 * application/game-state-support.ts:10`, wired at `game-state-service.ts:104`),
 * and that doc quotes the reference's own integrator
 * (`physics-world-service.ts:39-54`) verbatim: a continuous, per-second,
 * semi-implicit-Euler stepper — `velocity.y += gravityY * deltaTime` — not
 * Minecraft Java's discrete 20-tick/`0.08 blocks/tick^2` model. The old 8.4 was
 * derived FROM that discrete tick model and never re-validated against the
 * continuous one actually running here, which is why combining a
 * correctly-cited gravity with an uncited jump speed produced an apex three
 * times too high. `8.4` has no citation anywhere in this repo's history, in
 * mc-sim's, or in mc-physics's — grepped across all three for `JUMP_SPEED`,
 * `jumpVelocity`, `0.42` and the reference paths above.
 *
 * `5.0` is chosen to reproduce the vanilla-standard ~1.25-block jump height
 * under the verified -9.82 gravity: simulated directly against
 * `@nerima-games/mc-physics`'s own `integrateBody` (not the idealized
 * no-drag parabola formula) across delta times from 60fps down to the
 * MAX_DELTA_SECS=0.05 floor, apex lands at 1.15-1.23 blocks — comfortably
 * clear of the safe-fall threshold with margin for terrain and frame-timing
 * variance, and not a number invented from scratch: it is what recovers the
 * genre's well-known jump feel once gravity is taken as given. It is still
 * PROVISIONAL: no file in this org's accessible repos cites the reference
 * implementation's own jump-velocity constant the way GRAVITY_Y is cited, so
 * this value should be superseded the moment that citation surfaces.
 */
export const JUMP_SPEED_M_PER_S = 5.0
/**
 * Sprint horizontal speed, m/s.
 *
 * `@nerima-games/mc-physics` already prices sprint in its own
 * `MovementConfig`/`applyMovementInput` (`sprintMultiplier`, gated on
 * `forward > 0`, the same gate this file applies below) — but
 * `@nerima-games/mc-sim`'s stage never calls that function; its stage
 * hand-rolls movement straight off `SimPhysicsConfig.walkSpeed`
 * (`mc-sim/dist/stages/registration.js`: `vx = ... * config.walkSpeed`), and
 * that config has no sprint field at all. So sprint has to be applied here,
 * at the host, the same way an active Speed status effect already is (see
 * `getPlayerMovementSpeedMultiplier` below): by substituting the effective
 * walkSpeed sent into `SimPhysicsConfig` for the frame.
 *
 * The value is not invented. `@nerima-games/mc-physics`'s own
 * `test/resolve.test.ts` names its `REFERENCE_TOP_SPEED` as "the fastest the
 * reference's player ever moves horizontally: a sprint (5.612) times the
 * sprint-jump multiplier (1.2)", citing
 * `packages/entity/application/movement-service.ts:25-32` in the reference
 * implementation. 5.612 is the plain-sprint half of that product; the extra
 * 1.2x sprint-jump boost is a separate mechanic this change does not add.
 */
export const SPRINT_SPEED_M_PER_S = 5.612
/**
 * How tall an obstacle the player climbs by walking into it, no jump needed.
 *
 * mc-physics resolves X/Z/Y sequentially, so ANY vertical overlap between the
 * player's box and a block's collision box blocks horizontal movement on that
 * axis, however thin the box is — a 1/16-tall plate reads as just as much of
 * a wall as a full cube unless the host arms step-up (`tryStepUp`,
 * resolve-support.ts). That mechanism defaults to off (stepHeight 0); mc-
 * physics's own test suite names both the mechanism and this exact value as
 * the authority: `resolve.test.ts`'s "with no step height injected, the same
 * slab is a wall" states outright that the value is mc-sim's — i.e. the
 * host's — to arm, the same way WALK_SPEED_M_PER_S above is, and 0.6 is what
 * that suite uses throughout as the vanilla-accurate reference. A full block
 * is still 1.0 tall, well past this, so ordinary one-block terrain steps
 * still require a jump, unchanged.
 */
export const PLAYER_STEP_HEIGHT_M = 0.6
