/**
 * Seeded hashes and slow noise for street life's placement: integer in, same
 * number out, on any thread, so a thing's roll depends on its own place alone.
 */

export function mix(h: number, salt: number): number {
  let v = (h ^ Math.imul(salt + 1, 0x165667b1)) >>> 0;
  v = Math.imul(v ^ (v >>> 16), 0x7feb352d);
  v = Math.imul(v ^ (v >>> 15), 0x846ca68b);
  return (v ^ (v >>> 16)) >>> 0;
}

/** A hash of a seed and two integers. */
export function hash3(seed: number, i: number, j: number): number {
  let h = Math.imul(seed ^ 0x2c1b3c6d, 0x9e3779b1);
  h ^= Math.imul(i | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= Math.imul(j | 0, 0x27d4eb2f);
  return mix(h, 0);
}

/** A hash as a number in 0..1. */
export function unit(h: number): number {
  return h / 4294967296;
}

/** 0 to 1, eased: 0 at t <= 0, 1 at t >= 1. */
export function smooth(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/** Smooth value noise in 0..1 on a unit lattice. */
export function valueNoise(seed: number, x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = unit(hash3(seed, i, j));
  const b = unit(hash3(seed, i + 1, j));
  const c = unit(hash3(seed, i, j + 1));
  const d = unit(hash3(seed, i + 1, j + 1));
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Side of a busy or quiet quarter, metres. */
const QUARTER = 120;

/**
 * How lively the street is at (x, y), 0 to 1: a slow field of busy quarters
 * and quiet ones, so furniture and terraces gather and thin out.
 */
export function liveliness(seed: number, x: number, y: number): number {
  const wide = valueNoise(seed ^ 0x3c6ef372, x / QUARTER, y / QUARTER);
  const fine = valueNoise(seed ^ 0xa54ff53a, x / (QUARTER / 3), y / (QUARTER / 3));
  return smooth((wide * 0.75 + fine * 0.25 - 0.3) / 0.4);
}
