import { tuning } from '@neon-transit/sim';

/**
 * A vehicle's body on its springs, drawn only: it noses down braking, squats
 * pulling away, leans out of a turn and floats a little over crests and dips.
 *
 * The lean it aims for comes from how the sim drives it, measured in sim time
 * (so it's the same at any game speed) and scaled back to real-world
 * accelerations (the sim plays them MOVEMENT_SPEED² faster). The springs run in
 * real time, per drawn frame, so the body eases into a lean and out of it.
 *
 * State lives in a flat Float32Array, SWAY_STRIDE floats per vehicle at
 * offset `o`, so cars keep one array for all and a bus one each.
 */

/** How one kind of vehicle rides. Angles in radians, heights in metres. */
export interface SwayStyle {
  /** Nose up per g of acceleration (down braking). */
  readonly pitchPerG: number;
  /** Lean out of a turn per g across it. */
  readonly rollPerG: number;
  /** The most it leans either way. */
  readonly maxLean: number;
  /** The tilt springs: radians a second, and how damped (1 settles without overshoot). */
  readonly omega: number;
  readonly zeta: number;
  /** The height spring, and the furthest the body may be above or below the road. */
  readonly heaveOmega: number;
  readonly heaveZeta: number;
  readonly maxHeave: number;
}

/** A car: stiff, a degree or two. */
export const CAR_SWAY: SwayStyle = {
  pitchPerG: 0.08,
  rollPerG: 0.12,
  maxLean: 0.05,
  omega: 9,
  zeta: 0.55,
  heaveOmega: 11,
  heaveZeta: 0.6,
  maxHeave: 0.1,
};

/** A bus: softer and slower, leaning further in a turn. */
export const BUS_SWAY: SwayStyle = {
  pitchPerG: 0.1,
  rollPerG: 0.15,
  maxLean: 0.07,
  omega: 6,
  zeta: 0.5,
  heaveOmega: 7.5,
  heaveZeta: 0.55,
  maxHeave: 0.12,
};

/**
 * Floats per vehicle: pitch, its rate, roll, its rate, heave, its rate, pitch
 * and roll aimed for, last speed (sim), last climb of the road (drawn).
 */
export const SWAY_STRIDE = 10;

const PITCH = 0;
const ROLL = 2;
const HEAVE = 4;
const PITCH_AIM = 6;
const ROLL_AIM = 7;
const SPEED = 8;
const RISE = 9;

const G = 9.81;
/** From the sim's accelerations back to real-world ones. */
const SPED = tuning.MOVEMENT_SPEED * tuning.MOVEMENT_SPEED;
/** Longest spring step, seconds: a longer frame is taken in steps this long. */
const MAX_STEP = 1 / 30;

/** Puts vehicle `o` at rest, level on the road; `rise` is how fast the road under it climbs now. */
export function swayRest(s: Float32Array, o: number, rise = 0): void {
  s.fill(0, o, o + SWAY_STRIDE);
  s[o + SPEED] = Number.NaN;
  s[o + RISE] = rise;
}

/**
 * Levels vehicle `o` and stills its springs, keeping what it measured: for one
 * drawn again after a while without sway, so it eases into its lean.
 */
export function swayWake(s: Float32Array, o: number, rise: number): void {
  s.fill(0, o, o + 6);
  s[o + RISE] = rise;
}

/**
 * Takes a sim output: the vehicle moved `metres` and turned `turn` radians
 * (left positive) over `seconds` of sim time. Sets the lean it aims for from
 * its change in speed and how hard it turns.
 */
export function swayMeasure(
  style: SwayStyle,
  s: Float32Array,
  o: number,
  metres: number,
  turn: number,
  seconds: number,
): void {
  if (!(seconds > 0)) {
    return;
  }
  const speed = metres / seconds;
  const before = s[o + SPEED] ?? Number.NaN;
  s[o + SPEED] = speed;
  if (Number.isNaN(before)) {
    return;
  }
  const ahead = (speed - before) / seconds / SPED / G;
  const across = (speed * turn) / seconds / SPED / G;
  s[o + PITCH_AIM] = clamp(style.pitchPerG * ahead, style.maxLean);
  s[o + ROLL_AIM] = clamp(style.rollPerG * across, style.maxLean);
}

/**
 * Moves vehicle `o`'s springs on `dt` real seconds. `rise` is how fast the road
 * under it climbs, metres a second as drawn: the body follows it, lagging only
 * where that changes (a crest, a dip, a step).
 */
export function swayStep(
  style: SwayStyle,
  s: Float32Array,
  o: number,
  dt: number,
  rise: number,
): void {
  // A change in the road's climb leaves the body going the way it was: it jolts the other way.
  const before = s[o + RISE] ?? 0;
  s[o + RISE] = rise;
  s[o + HEAVE + 1] = (s[o + HEAVE + 1] ?? 0) - (rise - before);
  let left = Math.min(dt, 0.25);
  while (left > 1e-6) {
    const h = Math.min(left, MAX_STEP);
    left -= h;
    spring(s, o + PITCH, s[o + PITCH_AIM] ?? 0, style.omega, style.zeta, h);
    spring(s, o + ROLL, s[o + ROLL_AIM] ?? 0, style.omega, style.zeta, h);
    spring(s, o + HEAVE, 0, style.heaveOmega, style.heaveZeta, h);
  }
  const heave = s[o + HEAVE] ?? 0;
  if (Math.abs(heave) > style.maxHeave) {
    s[o + HEAVE] = clamp(heave, style.maxHeave);
    s[o + HEAVE + 1] = 0;
  }
}

/** Nose up, radians, over the grade. */
export function swayPitch(s: Float32Array, o: number): number {
  return s[o + PITCH] ?? 0;
}

/** Lean, radians, right side down. */
export function swayRoll(s: Float32Array, o: number): number {
  return s[o + ROLL] ?? 0;
}

/** Metres above the road. */
export function swayHeave(s: Float32Array, o: number): number {
  return s[o + HEAVE] ?? 0;
}

/** One semi-implicit Euler step of a damped spring at s[i] (value) and s[i + 1] (rate), towards `aim`. */
function spring(
  s: Float32Array,
  i: number,
  aim: number,
  omega: number,
  zeta: number,
  h: number,
): void {
  const x = s[i] ?? 0;
  const v = s[i + 1] ?? 0;
  const next = v + (omega * omega * (aim - x) - 2 * zeta * omega * v) * h;
  s[i + 1] = next;
  s[i] = x + next * h;
}

function clamp(x: number, limit: number): number {
  return Math.min(Math.max(x, -limit), limit);
}
