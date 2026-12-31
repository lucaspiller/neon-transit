import type { City } from '@neon-transit/core';
import { heightAt, SEA_LEVEL } from '@neon-transit/core';
import { fbm, mix, smoothstep } from './surroundings-noise.ts';

/**
 * Rivers that leave the city's square carry on outside it: the city's own rivers are carved
 * into its heightmap and simply run off its edge, so the land beyond has to take them up, or
 * every river would end in a hillside at the city limit. They are found where the edge of the
 * heightmap is under water for a short run (a longer one is the sea), traced straight out the
 * way the river was heading and bent a little, and carved the way citygen carves them: a flat
 * bed under SEA_LEVEL, flat banks, valley sides rising to the land. They fade out a few
 * kilometres on, far past anything seen close.
 */

/** A wet run on the edge up to this long is a river; longer is the sea, metres. */
const RIVER_MOST = 420;
/** How far a river is carried out, and how much of that it fades over, metres. */
const REACH = 5200;
const FADE = 1800;
/** Segments of the traced centre line. */
const SEGMENTS = 52;
/** citygen's: grade through the waterline, bank height, and how far the valley sides reach. */
const RAMP = 0.15;
const SHORE = 1.5;
const VALLEY = 480;

export interface River {
  /** Centre line from the city's edge out, flat [x, y, ...]. */
  readonly line: readonly number[];
  readonly halfWidth: number;
  /** Bounding box of the line, widened by the valley: x0, y0, x1, y1. */
  readonly box: readonly [number, number, number, number];
}

type Edge = (x: number, y: number) => number;

/** The rivers of a city's four edges. */
export function findRivers(city: Pick<City, 'size' | 'terrain' | 'seed'>): River[] {
  const size = city.size;
  const edge: Edge = (x, y) => heightAt(city, x, y);
  const step = 8;
  const rivers: River[] = [];
  // Each side: the point at `t` along it, and the way out.
  const sides: readonly {
    at(t: number, inward?: number): [number, number];
    out: readonly [number, number];
  }[] = [
    { at: (t, i = 0) => [t, i], out: [0, -1] },
    { at: (t, i = 0) => [t, size - i], out: [0, 1] },
    { at: (t, i = 0) => [i, t], out: [-1, 0] },
    { at: (t, i = 0) => [size - i, t], out: [1, 0] },
  ];
  const runs = (side: (typeof sides)[number], inward: number): [number, number][] => {
    const found: [number, number][] = [];
    let from = -1;
    for (let t = 0; t <= size; t += step) {
      const [x, y] = side.at(t, inward);
      const wet = edge(x, y) < SEA_LEVEL;
      if (wet && from < 0) {
        from = t;
      } else if (!wet && from >= 0) {
        found.push([from, t - step]);
        from = -1;
      }
    }
    if (from >= 0) {
      found.push([from, size]);
    }
    return found;
  };
  sides.forEach((side, k) => {
    for (const [t0, t1] of runs(side, 0)) {
      // A run that touches a corner may be the sea's; a long one is.
      if (t1 - t0 > RIVER_MOST || t0 <= 0 || t1 >= size) {
        continue;
      }
      const centre = (t0 + t1) / 2;
      const [cx, cy] = side.at(centre);
      // The river a little way in: where it was heading.
      const lead = 260;
      const inside = runs(side, lead).find(([a, b]) => b >= centre - 320 && a <= centre + 320);
      const [ox, oy] = side.out;
      let dx = ox;
      let dy = oy;
      if (inside !== undefined) {
        const [ix, iy] = side.at((inside[0] + inside[1]) / 2, lead);
        const len = Math.hypot(cx - ix, cy - iy) || 1;
        dx = (cx - ix) / len;
        dy = (cy - iy) / len;
        // Never along the edge: more than 50 degrees off straight out, it goes straight out.
        if (dx * ox + dy * oy < 0.64) {
          dx = ox;
          dy = oy;
        }
      }
      const line: number[] = [];
      let along = 0;
      let [px, py] = [cx, cy];
      const seed = city.seed + k * 7 + Math.round(centre);
      const stepLen = REACH / SEGMENTS;
      let heading = Math.atan2(dy, dx);
      for (let s = 0; s <= SEGMENTS; s++) {
        line.push(px, py);
        // Wander: the heading drifts on slow noise, so the river bends in long loops.
        heading += fbm(along / 900 + 3, seed * 0.01, seed, 2) * 0.22;
        px += Math.cos(heading) * stepLen;
        py += Math.sin(heading) * stepLen;
        along += stepLen;
      }
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < line.length; i += 2) {
        x0 = Math.min(x0, line[i] ?? 0);
        x1 = Math.max(x1, line[i] ?? 0);
        y0 = Math.min(y0, line[i + 1] ?? 0);
        y1 = Math.max(y1, line[i + 1] ?? 0);
      }
      const halfWidth = Math.max(14, (t1 - t0) / 2 + 4);
      const reach = halfWidth + VALLEY;
      rivers.push({ line, halfWidth, box: [x0 - reach, y0 - reach, x1 + reach, y1 + reach] });
    }
  });
  return rivers;
}

/** Carves `height` (land at x, y) by the rivers: unchanged away from them. */
export function carveRivers(
  rivers: readonly River[],
  x: number,
  y: number,
  height: number,
): number {
  let h = height;
  for (const river of rivers) {
    const [x0, y0, x1, y1] = river.box;
    if (x < x0 || x > x1 || y < y0 || y > y1) {
      continue;
    }
    const { line, halfWidth } = river;
    let best = Infinity;
    let along = 0;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const ax = line[i] ?? 0;
      const ay = line[i + 1] ?? 0;
      const bx = line[i + 2] ?? 0;
      const by = line[i + 3] ?? 0;
      const ex = bx - ax;
      const ey = by - ay;
      const len2 = ex * ex + ey * ey;
      const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey) / len2));
      const dist = Math.hypot(x - ax - ex * t, y - ay - ey * t);
      if (dist < best) {
        best = dist;
        along = ((i / 2 + t) * REACH) / SEGMENTS;
      }
    }
    const reach = halfWidth + VALLEY;
    if (best >= reach) {
      continue;
    }
    // The river thins out and the land closes over it the further it runs.
    const strength = 1 - smoothstep(REACH - FADE, REACH, along);
    let carved: number;
    if (best < halfWidth) {
      carved = Math.max((best - halfWidth) * RAMP, SEA_LEVEL - 3);
    } else {
      const t = smoothstep(halfWidth, reach, best);
      carved = Math.min(
        h,
        SHORE + (h - SHORE) * t * t * (0.6 + 0.4 * t),
        (best - halfWidth) * RAMP,
      );
    }
    h = mix(h, carved, strength);
  }
  return h;
}
