import type { LandUse } from '@neon-transit/core';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Polygon, Vec2 } from '../kit/polygon.ts';
import { bounds, ccw, contains, edgeLength, inset, shortestEdge } from '../kit/polygon.ts';
import { atDetail, shows } from '../kit/detail.ts';
import { cap, walls } from '../kit/shapes.ts';
import { usePair } from '../palette.ts';
import { Random } from '../random.ts';

/**
 * What a fitted building generator gets: the lot it stands on and what's in
 * it. V2 fills this from citygen's lots; contact sheets use `sampleLot`.
 */
export interface BuildingInput {
  /** Footprint, counter-clockwise, metres, roughly centred on the origin. */
  readonly footprint: Polygon;
  /** The edge that faces the street. */
  readonly front: number;
  /** 0 (village) to 1 (old core tower block), as citygen's lot density. */
  readonly density: number;
  /** Most windows show this use's colour, a few the second. */
  readonly use: LandUse;
  readonly secondUse: LandUse;
  /** Shops on the ground floor. */
  readonly retail: boolean;
  readonly seed: number;
}

/**
 * A believable lot for contact sheets: a quadrilateral (sometimes with a
 * bent back) `frontage` wide along y = -depth/2, edge 0 at the front.
 */
export function sampleLot(random: Random, frontage: number, depth: number): Polygon {
  const j = (k: number): number => random.range(-k, k);
  const hw = frontage / 2;
  const hd = depth / 2;
  const skew = j(frontage * 0.12);
  const points: Vec2[] = [
    [-hw + j(0.4), -hd + j(0.6)],
    [hw + j(0.4), -hd + j(0.6)],
    [hw + skew + j(frontage * 0.1), hd + j(depth * 0.1)],
  ];
  if (random.chance(0.35)) {
    points.push([skew * 0.5 + j(frontage * 0.15), hd + random.range(0.5, depth * 0.15)]);
  }
  points.push([-hw + skew + j(frontage * 0.1), hd + j(depth * 0.1)]);
  return ccw(points);
}

/** The facade paint: wall colour and the window grid. */
export function facadePaint(
  color: Vec3,
  grid: { bay: number; floor: number; ground: number; winW: number; winH: number; lit: number },
  input: Pick<BuildingInput, 'use' | 'secondUse'>,
  seed: number,
): Paint {
  return {
    color,
    facade: [grid.bay, grid.floor, grid.ground, seed],
    windows: [grid.winW, grid.winH, grid.lit, usePair(input.use, input.secondUse)],
  };
}

/** The same paint with no windows: party walls, ground floors, parapets. */
export function blank(paint: Paint): Paint {
  return { color: paint.color };
}

/** Edges other than the front and back: where neighbours would stand. */
export function sideEdges(polygon: Polygon, front: number): number[] {
  const n = polygon.length;
  const back = backEdge(polygon, front);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i !== front && i !== back) {
      out.push(i);
    }
  }
  return out;
}

/** The longest edge that isn't next to the front: the rear wall. */
export function backEdge(polygon: Polygon, front: number): number {
  const n = polygon.length;
  let best = (front + 2) % n;
  let bestLength = -1;
  for (let i = 0; i < n; i++) {
    const adjacent = i === front || i === (front + 1) % n || (i + 1) % n === front;
    if (!adjacent && edgeLength(polygon, i) > bestLength) {
      best = i;
      bestLength = edgeLength(polygon, i);
    }
  }
  return best;
}

/** The biggest inset that keeps every edge longer than `minEdge`, up to `want`. */
export function safeInset(polygon: Polygon, want: number, minEdge = 1): number {
  let d = want;
  for (let k = 0; k < 8 && d > 0.05; k++) {
    const inner = inset(polygon, d);
    if (shortestEdge(inner) >= minEdge && signedAreaPositive(inner)) {
      return d;
    }
    d *= 0.7;
  }
  return 0;
}

function signedAreaPositive(polygon: Polygon): boolean {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i] ?? [0, 0];
    const b = polygon[(i + 1) % polygon.length] ?? [0, 0];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum > 0;
}

/** A parapet: a low wall round the roof edge with a cap, plus the roof surface. */
export function flatRoof(
  b: AssetBuilder,
  polygon: Polygon,
  z: number,
  wall: Paint,
  roof: Paint,
  parapet = 0.9,
): void {
  // Past where its 25 cm thickness shows, a parapet is the wall going on up.
  // Lower than shows, it isn't there at all.
  if (!shows(0.25)) {
    if (shows(parapet)) {
      b.add('stone', walls(polygon, z, z + parapet, wall));
    }
    b.add('roof', cap(polygon, z + (shows(parapet) ? parapet : 0), roof));
    return;
  }
  const inner = inset(polygon, 0.25);
  b.add('stone', walls(polygon, z, z + parapet, wall));
  b.add('stone', walls(inner, z, z + parapet, wall, { inward: true }));
  // The cap joins outer and inner rings.
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const a = polygon[i] ?? [0, 0];
    const c = polygon[(i + 1) % n] ?? [0, 0];
    const ia = inner[i] ?? [0, 0];
    const ic = inner[(i + 1) % n] ?? [0, 0];
    const top = z + parapet;
    const capPaint: Paint = {
      color: [wall.color[0] * 1.2, wall.color[1] * 1.2, wall.color[2] * 1.2],
    };
    const mesh = cap([a, c, ic, ia], top, capPaint);
    b.add('stone', mesh);
  }
  b.add('roof', cap(inner, z + 0.05, roof));
}

/**
 * Spots for roof props inside a polygon, kept apart from each other and the
 * edge. Each spot is [x, y, radius]; `sizes` gives the radius of each prop
 * wanted, biggest first, and props that don't fit are dropped.
 */
export function scatter(
  random: Random,
  polygon: Polygon,
  sizes: readonly number[],
  margin = 0.8,
): [number, number, number][] {
  const box = bounds(polygon);
  const placed: [number, number, number][] = [];
  for (const r of sizes) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const x = random.range(box.minX + r, box.maxX - r);
      const y = random.range(box.minY + r, box.maxY - r);
      const inside = [
        [x, y],
        [x + r + margin, y],
        [x - r - margin, y],
        [x, y + r + margin],
        [x, y - r - margin],
      ].every(([px, py]) => contains(polygon, px ?? 0, py ?? 0));
      const clear = placed.every(([px, py, pr]) => Math.hypot(px - x, py - y) > pr + r + 0.3);
      if (inside && clear) {
        placed.push([x, y, r]);
        break;
      }
    }
  }
  return placed;
}

/** A fitted generator's entry point plus a lot sampler for contact sheets. */
export function fittedGenerator(
  sample: (random: Random, seed: number) => BuildingInput,
  fit: (input: BuildingInput) => AssetBuild,
): (seed: number, options?: { readonly detail?: string }) => AssetBuild {
  // Sampled outside the detail level, so both levels get the same lot.
  return (seed, options) => {
    const input = sample(new Random(seed * 7919 + 13), seed);
    return atDetail(options?.detail, () => fit(input));
  };
}

export { AssetBuilder, place };
