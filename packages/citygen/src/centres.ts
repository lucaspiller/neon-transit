import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { RngState } from '@neon-transit/core';
import { CentreStyle, nextFloat, nextInt, nextRange } from '@neon-transit/core';
import type { Fields } from './fields.ts';
import type { Noise2 } from './noise.ts';
import { fbm } from './noise.ts';

export interface Centre {
  x: number;
  y: number;
  /** 0 for the old core, up to 1 for the youngest. */
  age: number;
  style: number;
  /** How far its density reaches, in metres. */
  radius: number;
  weight: number;
}

/** The old core near water on gentle ground, then 2 to 5 later centres. */
export function placeCentres(rng: RngState, f: Fields): Centre[] {
  const size = f.size;
  const meanSlope = (x: number, y: number, r: number): number => {
    let sum = 0;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      sum += f.slope(x + PortableMath.cos(a) * r, y + PortableMath.sin(a) * r);
    }
    return (sum + f.slope(x, y)) / 9;
  };

  let core: Centre | undefined;
  let bestScore = -Infinity;
  for (let k = 0; k < 400; k++) {
    const x = nextRange(rng, 0.25, 0.75) * size;
    const y = nextRange(rng, 0.25, 0.75) * size;
    const wd = f.waterDistance(x, y);
    if (wd < 90) {
      continue;
    }
    const slope = meanSlope(x, y, 120);
    if (slope > 0.09) {
      continue;
    }
    // Old towns sit by the water, on gentle ground, not far from the middle.
    const score =
      -Math.min(Math.abs(wd - 220), 900) / 300 -
      (Math.hypot(x - size / 2, y - size / 2) / size) * 2.5 -
      slope * 10 +
      nextFloat(rng) * 0.8;
    if (score > bestScore) {
      bestScore = score;
      core = {
        x,
        y,
        age: 0,
        style: CentreStyle.medieval,
        radius: 0,
        weight: 1,
      };
    }
  }
  core ??= { x: size / 2, y: size / 2, age: 0, style: CentreStyle.medieval, radius: 0, weight: 1 };
  core.radius = nextRange(rng, 750, 1000);
  const centres = [core];

  const wanted = 3 + nextInt(rng, 4);
  let spacing = 750;
  for (let attempt = 0; attempt < 600 && centres.length < wanted + 1; attempt++) {
    if (attempt === 300) {
      spacing = 600;
    }
    const x = nextRange(rng, 280, size - 280);
    const y = nextRange(rng, 280, size - 280);
    if (f.waterDistance(x, y) < 70 || meanSlope(x, y, 100) > 0.16) {
      continue;
    }
    const nearest = Math.min(...centres.map((c) => Math.hypot(c.x - x, c.y - y)));
    if (nearest < spacing || nearest > 1500) {
      continue;
    }
    const hilly = meanSlope(x, y, 250) > 0.07;
    centres.push({
      x,
      y,
      age: 0,
      style: hilly ? CentreStyle.hillside : CentreStyle.quarter,
      radius: nextRange(rng, 450, 650),
      weight: nextRange(rng, 0.6, 0.85),
    });
  }
  centres.forEach((c, i) => {
    c.age = i === 0 ? 0 : i / (centres.length - 1);
  });
  return centres;
}

/**
 * How built-up the city wants to be at a point, 0 to 1: high in the centres,
 * fading out between them, zero on water and cliffs.
 */
/** How fast density fades from a centre, per (distance / radius) squared. */
const FALLOFF = 0.8;

export function createDensity(
  centres: readonly Centre[],
  f: Fields,
  noise: Noise2,
): (x: number, y: number) => number {
  return (x, y) => {
    if (f.water(x, y)) {
      return 0;
    }
    let d = 0;
    for (const c of centres) {
      const r = Math.hypot(x - c.x, y - c.y) / c.radius;
      d = Math.max(d, c.weight * PortableMath.exp(-r * r * FALLOFF));
    }
    const wobble = fbm(noise, x / 600 + 13, y / 600 - 7, 3) * 0.18;
    const steep = Math.max(0, f.slope(x, y) - 0.12) * 4;
    return Math.min(Math.max(d + wobble + 0.08 - steep, 0), 1);
  };
}
