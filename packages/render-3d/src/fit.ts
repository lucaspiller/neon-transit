import type { AssetBuild, BuildingInput, Detail, Polygon, Vec2 } from '@neon-transit/assets';
import { atDetail } from '@neon-transit/assets';
import { house, midrise, polygon, shed, tenement, tower } from '@neon-transit/assets';
import type { City, LandUse } from '@neon-transit/core';
import {
  dominantUse,
  frontSetback,
  HOUSE_DENSITY,
  LAND_USES,
  polygonRange,
} from '@neon-transit/core';

/**
 * Fitting buildings to citygen's lots: which archetype a lot gets, and the
 * generator input for it. Lots arrive in city metres; generators want a
 * footprint near the origin with the street side marked, so a lot is moved
 * to its centroid and placed back afterwards.
 */

export const ARCHETYPES = ['house', 'tenement', 'midrise', 'tower', 'shed'] as const;
export type Archetype = (typeof ARCHETYPES)[number];

const GENERATE: Readonly<Record<Archetype, (input: BuildingInput) => AssetBuild>> = {
  house,
  tenement,
  midrise,
  tower,
  shed,
};

/**
 * Largest footprint each archetype builds, m². A bigger lot keeps its street
 * front and the building shrinks back from it, leaving a yard behind.
 */
const MAX_AREA: Readonly<Record<Archetype, number>> = {
  house: 160,
  tenement: 420,
  midrise: 900,
  tower: 1100,
  shed: 4000,
};

/** A lot ready for a generator. */
export interface FittedLot {
  readonly lot: number;
  readonly archetype: Archetype;
  readonly input: BuildingInput;
  /** Where the footprint's origin sits in the city, metres. */
  readonly x: number;
  readonly y: number;
}

/** The lot's ring as [x, y] pairs, counter-clockwise as citygen stores it. */
export function lotRing(city: City, lot: number): Vec2[] {
  const { polygons } = city.lots;
  const [begin, end] = polygonRange(polygons, lot);
  const ring: Vec2[] = [];
  for (let k = begin; k < end; k++) {
    ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
  }
  return ring;
}

/** The archetype for a lot from its main use, density and size. */
export function chooseArchetype(
  use: LandUse,
  density: number,
  area: number,
  frontage: number,
): Archetype {
  if (use === 'industry') {
    return 'shed';
  }
  if (use === 'office') {
    return density > 0.85 && area > 500 && frontage > 18 ? 'tower' : 'midrise';
  }
  if (density < HOUSE_DENSITY) {
    return 'house';
  }
  // Narrow plots in dense areas are the old terraces; wide ones got rebuilt.
  return frontage < 16 || area < 300 ? 'tenement' : 'midrise';
}

/** The polygon edge closest to the lot's street: the one its front faces. */
export function frontEdge(city: City, ring: Polygon, lot: number): number {
  const e = city.lots.frontEdge[lot] ?? -1;
  if (e < 0) {
    return longestEdge(ring);
  }
  const a = city.edges.from[e] ?? 0;
  const b = city.edges.to[e] ?? 0;
  const ax = city.nodes.x[a] ?? 0;
  const ay = city.nodes.y[a] ?? 0;
  const bx = city.nodes.x[b] ?? 0;
  const by = city.nodes.y[b] ?? 0;
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [mx, my] = polygon.alongEdge(ring, i, 0.5);
    const d = segmentDistance(mx, my, ax, ay, bx, by);
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  return best;
}

function longestEdge(ring: Polygon): number {
  let best = 0;
  for (let i = 1; i < ring.length; i++) {
    if (polygon.edgeLength(ring, i) > polygon.edgeLength(ring, best)) {
      best = i;
    }
  }
  return best;
}

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** The second-biggest use on a lot, or the first when there's only one. */
function secondUse(city: City, lot: number, first: LandUse): LandUse {
  let best: LandUse = first;
  let bestValue = 0;
  for (const use of LAND_USES) {
    const value = city.lots.uses[use][lot] ?? 0;
    if (use !== first && value > bestValue) {
      bestValue = value;
      best = use;
    }
  }
  return best;
}

/** A per-lot seed from the city seed and the lot index. */
export function lotSeed(city: City, lot: number): number {
  let h = Math.imul(city.seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(lot + 1, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x27d4eb2f);
  return ((h ^ (h >>> 13)) >>> 0) % 1_000_000;
}

/** Smallest footprint, m², worth a building. */
const MIN_FOOTPRINT = 20;

/** Fits a lot, or undefined for an empty one or a sliver. */
export function fitLot(city: City, lot: number): FittedLot | undefined {
  const use = dominantUse(city.lots, lot);
  if (use === undefined) {
    return undefined;
  }
  let ring = polygon.ccw(polygon.simplify(lotRing(city, lot), 1));
  let front = frontEdge(city, ring, lot);
  const area = polygon.signedArea(ring);
  const density = city.lots.density[lot] ?? 0;
  const archetype = chooseArchetype(use, density, area, polygon.edgeLength(ring, front));

  // Back from the street where the lot's kind of building stands back.
  const [ax, ay] = ring[front] ?? [0, 0];
  const [ox, oy] = polygon.edgeNormal(ring, front);
  const depth = Math.max(...ring.map(([x, y]) => (ax - x) * ox + (ay - y) * oy));
  const back = frontSetback(city.lots, lot, city.seed, depth);
  if (back > 0) {
    const [fx, fy] = polygon.alongEdge(ring, front, 0.5);
    // Cut from the lot itself, not the simplified ring, whose corners can
    // stand out past the lot's: the cut would leave them in a footprint.
    const lot0 = polygon.ccw(lotRing(city, lot));
    ring = polygon.simplify(behind(lot0, ax - ox * back, ay - oy * back, -ox, -oy), 1);
    front = nearestEdge(ring, fx - ox * back, fy - oy * back);
  }
  // Too big for the archetype: shrink toward the middle of the front edge.
  const cap = MAX_AREA[archetype];
  const kept = polygon.signedArea(ring);
  if (kept > cap) {
    const k = Math.sqrt(cap / kept);
    const [fx, fy] = polygon.alongEdge(ring, front, 0.5);
    ring = ring.map(([x, y]): Vec2 => [fx + (x - fx) * k, fy + (y - fy) * k]);
  }
  // A little air between neighbours and off the kerb.
  ring = polygon.inset(ring, archetype === 'house' ? 0.8 : 0.3);
  // Shrinking can leave short edges again; clean up and find the front anew.
  const [mx, my] = polygon.alongEdge(ring, front, 0.5);
  ring = polygon.simplify(ring, 1);
  front = nearestEdge(ring, mx, my);
  // Slivers can fold over when cleaned up; nothing worth building is that small.
  if (polygon.signedArea(ring) < MIN_FOOTPRINT) {
    return undefined;
  }

  const [cx, cy] = polygon.centroid(ring);
  const footprint = ring.map(([x, y]): Vec2 => [x - cx, y - cy]);
  const first = use === 'retail' ? 'homes' : use;
  return {
    lot,
    archetype,
    x: cx,
    y: cy,
    input: {
      footprint,
      front,
      density,
      use: first,
      secondUse: use === 'retail' ? 'retail' : secondUse(city, lot, use),
      retail: use === 'retail' || (city.lots.uses.retail[lot] ?? 0) > 0,
      seed: lotSeed(city, lot),
    },
  };
}

/** The part of a ring on the side of the line through (x, y) that (nx, ny) points to. */
function behind(ring: Polygon, x: number, y: number, nx: number, ny: number): Vec2[] {
  const out: Vec2[] = [];
  const side = ([px, py]: Vec2): number => (px - x) * nx + (py - y) * ny;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i] ?? [0, 0];
    const q = ring[(i + 1) % ring.length] ?? p;
    const sp = side(p);
    const sq = side(q);
    if (sp >= 0) {
      out.push(p);
    }
    if (sp >= 0 !== sq >= 0) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/** The edge whose midpoint is nearest (x, y). */
function nearestEdge(ring: Polygon, x: number, y: number): number {
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ex, ey] = polygon.alongEdge(ring, i, 0.5);
    const distance = Math.hypot(ex - x, ey - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

/** Builds a fitted lot's asset in its own space (origin at x, y), at a level of detail. */
export function buildLot(fitted: FittedLot, detail: Detail = 'medium'): AssetBuild {
  return atDetail(detail, () => GENERATE[fitted.archetype](fitted.input));
}
