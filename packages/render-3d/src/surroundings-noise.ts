/**
 * Seeded 2D noise for the landscape round the city: smooth gradient noise, summed into
 * fractal terrain (`fbm`) and sharp mountain crests (`ridged`). Pure and fast; nothing here
 * has to agree with the city generator's noise, it only has to be the same every run.
 */

/** A hash of a lattice point and a seed, 0 to 1. */
export function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);

/** Gradient noise, about -1 to 1 (a little less at the extremes). */
export function noise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const corner = (cx: number, cy: number): number => {
    const a = hash2(ix + cx, iy + cy, seed) * Math.PI * 2;
    return Math.cos(a) * (fx - cx) + Math.sin(a) * (fy - cy);
  };
  const u = fade(fx);
  const v = fade(fy);
  const south = corner(0, 0) * (1 - u) + corner(1, 0) * u;
  const north = corner(0, 1) * (1 - u) + corner(1, 1) * u;
  return (south * (1 - v) + north * v) * 1.4;
}

const TURN_COS = Math.cos(0.6);
const TURN_SIN = Math.sin(0.6);

/** Noise summed over `octaves`, each twice as fine and half as strong, turned so no grid shows. About -1 to 1. */
export function fbm(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let [px, py] = [x, y];
  for (let o = 0; o < octaves; o++) {
    sum += noise2(px, py, seed + o * 31) * amp;
    norm += amp;
    amp *= 0.5;
    [px, py] = [(px * TURN_COS - py * TURN_SIN) * 2, (px * TURN_SIN + py * TURN_COS) * 2];
  }
  return sum / norm;
}

/** Sharp crests: 0 to 1, high along the lines where the noise crosses zero, with finer crests on the flanks. */
export function ridged(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let weight = 1;
  let [px, py] = [x, y];
  for (let o = 0; o < octaves; o++) {
    let r = 1 - Math.abs(noise2(px, py, seed + o * 17));
    r *= r;
    sum += r * amp * weight;
    norm += amp;
    // Finer crests grow on the high ground of the coarser ones.
    weight = Math.min(1, r * 1.6);
    amp *= 0.5;
    [px, py] = [(px * TURN_COS - py * TURN_SIN) * 2.1, (px * TURN_SIN + py * TURN_COS) * 2.1];
  }
  return sum / norm;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
