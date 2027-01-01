import type { LandUse } from '@neon-transit/core';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Polygon, Vec2 } from '../kit/polygon.ts';
import {
  alongEdge,
  bounds,
  ccw,
  contains,
  edgeLength,
  edgeNormal,
  inset,
  shortestEdge,
  signedArea,
  simplify,
} from '../kit/polygon.ts';
import { atDetail, shows } from '../kit/detail.ts';
import { cap, walls } from '../kit/shapes.ts';
import { usePair } from '../palette.ts';
import { Random } from '../random.ts';
import { QUARTER_NEON } from '../quarter-neon.ts';
import type { AdPlan } from '../ads.ts';
import type { SignPlan } from '../signage.ts';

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
  /**
   * Walls other than the front with open ground in front of them (a side
   * street, a square), so seen from the street: where a poster goes.
   */
  readonly open?: readonly number[];
  /**
   * A seed shared by the buildings of one quarter of the city, so a
   * neighbourhood keeps a character (its facades, roofs, how many have
   * solar panels) while each building still varies. Each lot is its own
   * quarter when unset.
   */
  readonly quarter?: number;
  /**
   * What its shopfronts and signs do, planned with its block's neighbours
   * (see signage.ts). A building on its own (a contact sheet) gets a plan
   * from its seed when unset.
   */
  readonly signs?: SignPlan;
  /**
   * Its wall poster and rooftop board, planned with the whole city's so that no
   * two ads nearby show the same artwork (see ads.ts); none when the plan gave it
   * none. A building on its own (a contact sheet) rolls its own when unset.
   */
  readonly ads?: AdPlan;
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
  grid: {
    bay: number;
    floor: number;
    ground: number;
    winW: number;
    winH: number;
    lit: number;
    /** The wall's dressing: brick courses, render (see facade-dress.ts). Plain when absent. */
    style?: number;
  },
  input: Pick<BuildingInput, 'use' | 'secondUse'>,
  seed: number,
): Paint {
  return {
    color,
    facade: [grid.bay, grid.floor, grid.ground, seed],
    // A dressed wall is a home's: more of its windows are lit in the evening.
    windows: [
      grid.winW,
      grid.winH,
      (grid.style ?? 0) > 0 ? 0.14 + grid.lit : grid.lit,
      usePair(input.use, input.secondUse, grid.style),
    ],
  };
}

/** The same paint with no windows: party walls, ground floors, parapets. */
export function blank(paint: Paint): Paint {
  // A dressed wall keeps its brick or render where it has no windows.
  const style = paint.windows?.[3] ?? 0;
  if (style >= 64 && paint.facade !== undefined) {
    return { color: paint.color, facade: paint.facade, windows: [0, 0, 0, style] };
  }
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

/**
 * A parapet: a low wall round the roof edge with a cap, plus the roof surface.
 * `open` edges get no parapet: where a taller part of the same building
 * stands against the roof.
 */
export function flatRoof(
  b: AssetBuilder,
  polygon: Polygon,
  z: number,
  wall: Paint,
  roof: Paint,
  parapet = 0.9,
  open: readonly number[] = [],
): void {
  const n = polygon.length;
  const edges = Array.from({ length: n }, (_, i) => i).filter((i) => !open.includes(i));
  // Past where its 25 cm thickness shows, a parapet is the wall going on up.
  // Lower than shows, it isn't there at all.
  if (!shows(0.25)) {
    if (shows(parapet)) {
      b.add('stone', walls(polygon, z, z + parapet, wall, { edges }));
    }
    b.add('roof', cap(polygon, z + (shows(parapet) ? parapet : 0), roof));
    return;
  }
  const inner = inset(polygon, 0.25);
  b.add('stone', walls(polygon, z, z + parapet, wall, { edges }));
  b.add('stone', walls(inner, z, z + parapet, wall, { inward: true, edges }));
  // The cap joins outer and inner rings; a lighter coping, which outlines the roof from above.
  const capPaint: Paint = {
    color: [wall.color[0] * 1.35, wall.color[1] * 1.35, wall.color[2] * 1.35],
  };
  for (const i of edges) {
    const a = polygon[i] ?? [0, 0];
    const c = polygon[(i + 1) % n] ?? [0, 0];
    const ia = inner[i] ?? [0, 0];
    const ic = inner[(i + 1) % n] ?? [0, 0];
    b.add('stone', cap([a, c, ic, ia], z + parapet, capPaint));
  }
  // Without a parapet on some edge, the roof runs out to the wall there.
  b.add('roof', cap(open.length > 0 ? polygon : inner, z + 0.05, roof));
}

/**
 * The footprint cut in 2 across its front, `t` along the front edge, by a
 * line square to it: for a building with a taller wing. Each part comes with
 * the index of its cut edge and of its share of the front. Undefined where
 * either part would be a sliver.
 */
export function splitAcross(
  polygon: Polygon,
  front: number,
  t: number,
):
  | readonly [
      { polygon: Polygon; cut: number; front: number },
      { polygon: Polygon; cut: number; front: number },
    ]
  | undefined {
  const shape = ccw(polygon);
  const [px, py] = alongEdge(shape, front, t);
  const [nx, ny] = edgeNormal(shape, front);
  // Along the front edge: which side of the cut each point is on.
  const ux = ny;
  const uy = -nx;
  const parts = [1, -1].map((sign) => {
    const out: Vec2[] = [];
    const side = ([x, y]: Vec2): number => ((x - px) * ux + (y - py) * uy) * sign;
    for (let i = 0; i < shape.length; i++) {
      const p = shape[i] ?? [0, 0];
      const q = shape[(i + 1) % shape.length] ?? p;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) {
        out.push(p);
      }
      if (sp >= 0 !== sq >= 0) {
        const k = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]);
      }
    }
    return simplify(out, 1);
  });
  // The first part holds the front's start (u runs from its end back to its start).
  const result = parts.map((part, k) => {
    // The cut edge: both ends on the line. The front: the edge whose middle is nearest the front's.
    let cut = -1;
    let near = 0;
    let nearest = Infinity;
    const [fx, fy] = alongEdge(shape, front, k === 0 ? t / 2 : (1 + t) / 2);
    for (let i = 0; i < part.length; i++) {
      const a = part[i] ?? [0, 0];
      const c = part[(i + 1) % part.length] ?? a;
      const da = Math.abs((a[0] - px) * ux + (a[1] - py) * uy);
      const dc = Math.abs((c[0] - px) * ux + (c[1] - py) * uy);
      if (da < 0.05 && dc < 0.05) {
        cut = i;
      }
      const [mx, my] = alongEdge(part, i, 0.5);
      const d = Math.hypot(mx - fx, my - fy);
      if (d < nearest) {
        nearest = d;
        near = i;
      }
    }
    return { polygon: part, cut, front: near };
  });
  const [a, c] = result;
  const usable = (r: (typeof result)[number] | undefined): boolean =>
    r !== undefined &&
    r.cut >= 0 &&
    r.polygon.length >= 3 &&
    signedArea(r.polygon) > 40 &&
    shortestEdge(r.polygon) >= 1;
  if (a === undefined || c === undefined || !usable(a) || !usable(c)) {
    return undefined;
  }
  return [a, c];
}

/** A random source for a quarter's character, the same for every building in it. */
export function quarterRandom(input: BuildingInput, salt: number): Random {
  return new Random((input.quarter ?? input.seed * 13 + 5) * 31 + salt);
}

/** The quarter's 3 sign colours (hex), the same for every building in it. */
export function quarterNeon(input: BuildingInput): readonly number[] {
  return quarterRandom(input, 307).pick(QUARTER_NEON);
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
