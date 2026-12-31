import type { City } from '@neon-transit/core';
import { heightAt, roadTerrain } from '@neon-transit/core';
import { groundAt } from '@neon-transit/roadlab/terrain.ts';
import { fbm, mix, ridged, smoothstep } from './surroundings-noise.ts';
import { carveRivers, findRivers } from './surroundings-rivers.ts';

/**
 * The land round the city, as a function of where you stand. Inside the city's square it is
 * the city's own heightmap; outside, it starts as that map's edge carried outwards and gives
 * way, over a kilometre or two, to country of its own: rolling meadow, then hills, then
 * mountains on the horizon.
 *
 * - The seam: at the edge the height is exactly the ground the city's mesh is drawn from (its
 *   terrain with the water pushed down, as Road Lab has it: `edge`), and the correction that
 *   makes it so dies away with distance, so there is no step and no stripes running straight
 *   out from the edge.
 * - The sea: where the city's edge is under water the water goes on. Its shore is smoothed
 *   with distance, so it turns into bays and headlands, and it keeps the mountains back
 *   from the coast. Water has no far shore: it runs to the horizon.
 * - Rivers that leave the city carry on a few kilometres (surroundings-rivers.ts).
 *
 * Heights are metres in city space, below SEA_LEVEL under water.
 */

/** Taking the sea's shore from the edge's own, how it is smoothed: metres, and per metre out. */
const SHORE_BLUR = 4;
const SHORE_BLUR_PER_METRE = 0.35;
/** Samples a blur takes (a Vogel disc) and the golden angle that spreads them. */
const BLUR_SAMPLES = 32;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/**
 * The city's own coast outranks the landscape's: the stretch of the border within this many
 * metres either side of a point's nearest border point decides whether the land there is sea or
 * land (see `held`).
 */
const HOLD_SIGMA = 120;
/** Land held in front of a dry border gives way to the landscape's own coast over these distances, metres. */
const HOLD_LAND_FROM = 400;
const HOLD_LAND_TO = 1500;
/** How far the sea's bed takes to dive from the border's depth to the floor, metres. */
const DIVE = 150;
/**
 * Where the city's coast meets its border, the landscape's coast carries on in the coast's own
 * direction (measured this deep inside the border), and turns away from it over CARRY_TURN
 * metres, the way the shore's slope fades to nothing.
 */
const COAST_DEPTHS = [120, 60, 30, 15, 8];
const CARRY_TURN = 1200;
/** Steepest a carried coast may run, sideways metres per metre out. */
const CARRY_SLOPE = 2.5;
/** How wide, along the border, a carried coast pulls the shore with it: metres, plus this much per metre it has moved. */
const CARRY_WIDTH = 200;
const CARRY_WIDEN = 1.2;
/** Samples along a border when looking for where the coast crosses it, metres apart. */
const BORDER_STEP = 6;
/** Where the sea's floor settles, metres: far below the water, never seen. */
const SEA_FLOOR = -40;

export interface Landscape {
  readonly size: number;
  /** How far (x, y) is outside the city's square, 0 inside. */
  outside(x: number, y: number): number;
  /** The land's height: the city's own inside the square, below SEA_LEVEL under water. */
  height(x: number, y: number): number;
  /**
   * The ground of the city's mesh before the earthworks, at the nearest point of the square:
   * the terrain with the water pushed down. What `height` is on and carries out of the border.
   */
  edge(x: number, y: number): number;
  /** How much of the sea is round (x, y), a few kilometres wide: 0 to 1. */
  coast(x: number, y: number, d?: number): number;
  /** The mountains' share at (x, y): 0 on the plain, 1 under the highest crest. */
  mountains(x: number, y: number): number;
}

type Cityish = Pick<City, 'size' | 'terrain' | 'seed'>;

export function createLandscape(city: Cityish): Landscape {
  const size = city.size;
  const seed = city.seed & 0xffff;
  const clamp = (v: number): number => Math.min(size, Math.max(0, v));
  const outside = (x: number, y: number): number =>
    Math.hypot(Math.max(-x, 0, x - size), Math.max(-y, 0, y - size));
  // The ground the city's mesh is drawn from: its terrain with the water pushed down (Road Lab's
  // river bed), so the land starts from what the city shows, not the heightmap under it.
  const drawnTerrain = roadTerrain(city.terrain, size);
  const edge = (x: number, y: number): number =>
    groundAt(drawnTerrain, { x: clamp(x), y: -clamp(y) });
  const rivers = findRivers(city);

  /** The border's four sides: the point `depth` metres inside, `t` metres along. */
  const sidePoint = (side: number, t: number, depth: number): [number, number] =>
    side === 0
      ? [depth, t]
      : side === 1
        ? [size - depth, t]
        : side === 2
          ? [t, depth]
          : [t, size - depth];
  /** Where the border's height changes sign near `t0` (within `reach`), nearest first; undefined if nowhere. */
  const crossingsOf = (side: number, depth: number, from: number, to: number): number[] => {
    const out: number[] = [];
    let prev: number | undefined;
    let prevT = from;
    for (let t = Math.max(0, from); t <= Math.min(size, to) + 1e-6; t += BORDER_STEP) {
      const [x, y] = sidePoint(side, t, depth);
      const h = heightAt(city, x, y);
      if (prev !== undefined && prev < 0 !== h < 0) {
        out.push(prevT + (BORDER_STEP * prev) / (prev - h));
      }
      prev = h;
      prevT = t;
    }
    return out;
  };
  /** How far a carried coast has moved sideways by `d` metres out, per unit slope. */
  const turned = (d: number): number => {
    const x = Math.min(1, d / CARRY_TURN);
    return d - CARRY_TURN * (x ** 3 - x ** 4 / 2);
  };
  /**
   * The steepest slope a coast leaving the border `room` metres from its end can run without
   * passing the corner's diagonal, where the next side's own shore takes over.
   */
  const steepest = (room: number): number => {
    let cap = CARRY_SLOPE;
    for (let d = 25; d <= CARRY_TURN * 1.5; d += 25) {
      cap = Math.min(cap, (room + d) / Math.max(turned(d), 1e-6));
    }
    return cap;
  };
  /** Per side, each place the city's coast crosses the border and how it runs on: [t, slope]. */
  const carries: (readonly (readonly [number, number])[])[] = [0, 1, 2, 3].map((side) =>
    crossingsOf(side, 0, 0, size).map((t) => {
      // How the coast runs: from where it is this deep inside, the deepest it can be found.
      for (const depth of COAST_DEPTHS) {
        const reach = depth * CARRY_SLOPE + 40;
        const inner = crossingsOf(side, depth, t - reach, t + reach).sort(
          (a, b) => Math.abs(a - t) - Math.abs(b - t),
        )[0];
        if (inner !== undefined) {
          const slope = (t - inner) / depth;
          const cap = steepest(slope < 0 ? t : size - t);
          return [t, Math.max(-cap, Math.min(cap, slope))] as const;
        }
      }
      return [t, 0] as const;
    }),
  );
  /**
   * The point of the border (x, y) takes its shore from, sheared so the city's coast carries on
   * straight out of the border, curving away over the first kilometre. `at` is where the shore is
   * judged (it may be bent), (x, y) the query itself, which says which side and how far out.
   */
  const carried = (at: readonly [number, number], x: number, y: number): [number, number] => {
    const dx = Math.max(-x, 0, x - size);
    const dy = Math.max(-y, 0, y - size);
    const d = Math.max(dx, dy);
    if (d === 0) {
      return [at[0], at[1]];
    }
    const side = dx >= dy ? (x < 0 ? 0 : 1) : y < 0 ? 2 : 3;
    const list = carries[side] ?? [];
    if (list.length === 0) {
      return [at[0], at[1]];
    }
    const g = turned(d);
    const t = side < 2 ? at[1] : at[0];
    const shift = (u: number): number => {
      let sum = 0;
      for (const [tc, m] of list) {
        const w = CARRY_WIDTH + CARRY_WIDEN * Math.abs(m) * g;
        sum += m * g * Math.exp(-0.5 * ((u - tc) / w) ** 2);
      }
      return sum;
    };
    let u = t;
    for (let k = 0; k < 5; k++) {
      u = t - shift(u);
    }
    return side < 2 ? [at[0], u] : [u, at[1]];
  };

  /** How wet the city's edge is at the point nearest (x, y): 1 under water, 0 dry. */
  const wet = (x: number, y: number): number =>
    smoothstep(1, -1, heightAt(city, clamp(x), clamp(y)));
  const blurred = (x: number, y: number, sigma: number): number => {
    let sum = 0;
    for (let k = 0; k < BLUR_SAMPLES; k++) {
      const r = Math.sqrt((k + 0.5) / BLUR_SAMPLES) * sigma;
      const a = k * GOLDEN;
      sum += wet(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    return sum / BLUR_SAMPLES;
  };
  /** The point the shore is judged at: bent by slow noise, so coasts wind. */
  const bent = (x: number, y: number, d: number): [number, number] => {
    const k = smoothstep(0, 1400, d) * 520;
    return [
      x + fbm(x / 2300 + 11, y / 2300, seed + 40, 3) * k,
      y + fbm(x / 2300 - 5, y / 2300 + 23, seed + 41, 3) * k,
    ];
  };

  /**
   * How far the city's own coast holds the landscape's: the sea (1) in front of a border that is
   * water for a good stretch, land (-1) in front of one that is dry, 0 where the border is mixed
   * or far out in front of dry land, where the landscape's winding coast has its way.
   */
  const held = (x: number, y: number, d: number): number => {
    const share = blurred(x, y, HOLD_SIGMA);
    const sea = smoothstep(0.6, 0.85, share);
    const land =
      (1 - smoothstep(0.15, 0.4, share)) * (1 - smoothstep(HOLD_LAND_FROM, HOLD_LAND_TO, d));
    return sea - land;
  };
  /** A coast share (1 sea) with the city's own coast held over it. */
  const pinned = (shore: number, x: number, y: number, d: number): number => {
    const h = held(x, y, d);
    return h > 0 ? mix(shore, 1, h) : mix(shore, 0, -h);
  };

  const baseAt = (x: number, y: number): number => 26 + 20 * fbm(x / 900, y / 900, seed + 1, 4);

  const mountainShare = (x: number, y: number, d: number, coast: number): number => {
    const range = smoothstep(2600, 6600, d);
    if (range === 0) {
      return 0;
    }
    // Some directions stay low: gaps in the range.
    const gaps = smoothstep(-0.3, 0.25, fbm(x / 5200 + 5, y / 5200 + 9, seed + 4, 2)) * 0.85 + 0.15;
    return range * gaps * (1 - 0.92 * smoothstep(0.05, 0.6, coast));
  };

  const landAt = (x: number, y: number, d: number, coast: number): number => {
    const hillAmp = 120 * smoothstep(60, 1500, d) * (1 - 0.75 * smoothstep(0.05, 0.6, coast));
    const hills =
      hillAmp *
      (0.2 + 0.8 * ridged(x / 1250 + 7, y / 1250 + 3, seed + 3, 3)) *
      (0.65 + 0.35 * fbm(x / 600, y / 600 - 9, seed + 2, 2));
    const m = mountainShare(x, y, d, coast);
    const crest = ridged(x / 2900, y / 2900 - 13, seed + 5, 5);
    const mountains = m * 1300 * (0.12 + 0.88 * crest ** 1.35);
    return baseAt(x, y) + hills + mountains;
  };

  const coastAt = (x: number, y: number, d = outside(x, y)): number => {
    if (d < 1) {
      return wet(x, y);
    }
    const [bx, by] = carried(bent(x, y, d), x, y);
    return pinned(blurred(bx, by, 1500), bx, by, d);
  };

  return {
    size,
    outside,
    coast: coastAt,
    edge,
    mountains: (x, y) => {
      const d = outside(x, y);
      return mountainShare(x, y, d, coastAt(x, y, d));
    },
    height(x, y) {
      const d = outside(x, y);
      if (d === 0) {
        return edge(x, y);
      }
      const [cx, cy] = carried([x, y], x, y);
      const qx = clamp(cx);
      const qy = clamp(cy);
      const e = edge(qx, qy);
      const [bx, by] = carried(bent(x, y, d), x, y);
      const shore = pinned(blurred(bx, by, SHORE_BLUR + SHORE_BLUR_PER_METRE * d), bx, by, d);
      // The wide look at the sea, for keeping hills and mountains off the coast.
      const wide = d < 100 ? shore : pinned(blurred(bx, by, 1500), bx, by, d);
      // The edge's own height, carried out and fading into the country's.
      const carry = (e - baseAt(qx, qy)) * (1 - smoothstep(0, 1500, d));
      const land = carveRivers(rivers, x, y, landAt(x, y, d, wide) + carry);
      const sea = mix(Math.min(e, -1), SEA_FLOOR, smoothstep(0, DIVE, d));
      // A wide, gentle beach: wider than the mesh's cells at that distance, so the waterline is
      // where the interpolated heights cross the water, not which side of it each vertex fell.
      return mix(land, sea, Math.min(1, Math.max(0, (shore - 0.2) / 0.6)));
    },
  };
}
