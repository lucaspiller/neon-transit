import type {
  AdPlan,
  AdSite,
  AssetBuild,
  BuildingInput,
  Detail,
  Polygon,
  SignLot,
  SignPlan,
  Vec2,
} from '@neon-transit/assets';
import {
  atDetail,
  backEdge,
  bakeOcclusion,
  neonOfQuarter,
  coolOf,
  planAds,
  planSigns,
} from '@neon-transit/assets';
import { house, midrise, polygon, shed, tenement, terminal, tower } from '@neon-transit/assets';
import type { City, LandUse } from '@neon-transit/core';
import {
  BlockKind,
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

export const ARCHETYPES = ['house', 'tenement', 'midrise', 'tower', 'shed', 'terminal'] as const;
export type Archetype = (typeof ARCHETYPES)[number];

const GENERATE: Readonly<Record<Archetype, (input: BuildingInput) => AssetBuild>> = {
  house,
  tenement,
  midrise,
  tower,
  shed,
  terminal,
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
  // The whole lot: the generator sets the hall on the airside edge and fills the front with forecourt.
  terminal: Infinity,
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

/** Side of a quarter, metres: about 3 blocks, the scale at which a neighbourhood keeps a character. */
const QUARTER = 260;

/** A seed for the quarter of the city (x, y) is in, shared by the buildings there. */
export function quarterSeed(city: City, x: number, y: number): number {
  const qx = Math.floor(x / QUARTER);
  const qy = Math.floor(y / QUARTER);
  let h = Math.imul(city.seed ^ 0x51ed270b, 0x9e3779b1) ^ Math.imul(qx + 1013, 0x85ebca6b);
  h = Math.imul(h ^ Math.imul(qy + 7919, 0xc2b2ae35), 0x27d4eb2f);
  return ((h ^ (h >>> 15)) >>> 0) % 1_000_000;
}

/** A place signs gather toward: a square, a market or a big junction. */
interface DecisionPoint {
  readonly x: number;
  readonly y: number;
  /** Metres from the centre that count as on it. */
  readonly radius: number;
  readonly weight: number;
}

/** Metres past a decision point's edge over which its pull fades out. */
const DECISION_REACH = 110;
/** Closer than this to its edge, a lot is as near as can be. */
const DECISION_NEAR = 20;

/**
 * Squares and markets (their middle and size) and the junctions where a
 * boulevard or avenue meets a third street: where a street decides to go on
 * and where a landmark sign gets seen from furthest.
 */
function decisionPoints(city: City): DecisionPoint[] {
  const points: DecisionPoint[] = [];
  const { polygons, kind } = city.blocks;
  for (let i = 0; i < kind.length; i++) {
    if (kind[i] !== BlockKind.square && kind[i] !== BlockKind.market) {
      continue;
    }
    const [begin, end] = polygonRange(polygons, i);
    const ring: Vec2[] = [];
    for (let k = begin; k < end; k++) {
      ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
    }
    const [x, y] = polygon.centroid(ring);
    points.push({
      x,
      y,
      radius: Math.sqrt(Math.abs(polygon.signedArea(ring)) / Math.PI),
      weight: 1,
    });
  }
  const nodeCount = city.nodes.x.length;
  const degree = new Uint8Array(nodeCount);
  const biggest = new Uint8Array(nodeCount);
  for (let e = 0; e < city.edges.from.length; e++) {
    const k = city.edges.kind[e] ?? 0;
    for (const n of [city.edges.from[e] ?? 0, city.edges.to[e] ?? 0]) {
      degree[n] = (degree[n] ?? 0) + 1;
      biggest[n] = Math.max(biggest[n] ?? 0, k);
    }
  }
  for (let n = 0; n < nodeCount; n++) {
    if ((degree[n] ?? 0) >= 3 && (biggest[n] ?? 0) >= 2) {
      points.push({
        x: city.nodes.x[n] ?? 0,
        y: city.nodes.y[n] ?? 0,
        radius: 8,
        weight: (biggest[n] ?? 0) >= 3 ? 0.85 : 0.55,
      });
    }
  }
  return points;
}

/**
 * 0 to 1: how near (x, y) is to a decision point and how squarely the lot's front
 * (its outward normal `nx`, `ny`) looks at it, the pull of the strongest. A lot
 * beside a square with its back to it counts for little: a landmark sign there
 * would be seen by nobody looking at the square. Without a normal, nearness alone
 * (for the ad plan, whose posters are on side walls).
 */
function focusAt(
  points: readonly DecisionPoint[],
  x: number,
  y: number,
  nx?: number,
  ny?: number,
): number {
  let best = 0;
  for (const p of points) {
    const away = Math.hypot(p.x - x, p.y - y);
    const d = away - p.radius;
    if (d >= DECISION_REACH) {
      continue;
    }
    const k = d <= DECISION_NEAR ? 1 : 1 - (d - DECISION_NEAR) / (DECISION_REACH - DECISION_NEAR);
    const dot =
      away < 1 || nx === undefined || ny === undefined
        ? 1
        : (nx * (p.x - x) + ny * (p.y - y)) / away;
    best = Math.max(best, p.weight * k * (0.2 + 0.8 * Math.max(0, dot)));
  }
  return best;
}

/**
 * The archetype a lot will get, as `fitLot` chooses it, and the outward normal
 * of its front, for the sign plan.
 */
function planFrontage(
  city: City,
  lot: number,
  use: LandUse,
): { archetype: Archetype; nx: number; ny: number } {
  const ring = polygon.ccw(polygon.simplify(lotRing(city, lot), 1));
  const front = frontEdge(city, ring, lot);
  const [nx, ny] = polygon.edgeNormal(ring, front);
  const airport =
    city.blocks.kind[city.lots.block[lot] ?? -1] === BlockKind.airport &&
    (city.lots.uses.retail[lot] ?? 0) > 0;
  return {
    archetype: airport
      ? 'terminal'
      : chooseArchetype(
          use,
          city.lots.density[lot] ?? 0,
          polygon.signedArea(ring),
          polygon.edgeLength(ring, front),
        ),
    nx,
    ny,
  };
}

const signPlans = new WeakMap<City, readonly (SignPlan | undefined)[]>();

/**
 * Every lot's sign plan, made once per city from all its lots at once, so a
 * block's signs have a rhythm (one blade, a few warm fronts, a shuttered one)
 * and a street's character comes from the lots around it. See signage.ts.
 */
export function signPlanOf(city: City, lot: number): SignPlan | undefined {
  let plans = signPlans.get(city);
  if (plans === undefined) {
    const count = city.lots.density.length;
    const lots: (SignLot | undefined)[] = [];
    const points = decisionPoints(city);
    for (let i = 0; i < count; i++) {
      const use = dominantUse(city.lots, i);
      if (use === undefined || city.blocks.kind[city.lots.block[i] ?? -1] === BlockKind.park) {
        lots.push(undefined);
        continue;
      }
      const [x, y] = polygon.centroid(lotRing(city, i));
      const frontage = planFrontage(city, i, use);
      lots.push({
        block: city.lots.block[i] ?? 0,
        x,
        y,
        retail: use === 'retail' || (city.lots.uses.retail[i] ?? 0) > 0,
        use,
        retailCapacity: city.lots.uses.retail[i] ?? 0,
        leisureCapacity: city.lots.uses.leisure[i] ?? 0,
        density: city.lots.density[i] ?? 0,
        accessibility: city.lots.accessibility[i] ?? 0,
        focus: focusAt(points, x, y, frontage.nx, frontage.ny),
        archetype: frontage.archetype,
        cool: coolOf(neonOfQuarter(quarterSeed(city, x, y))) !== undefined,
      });
    }
    plans = planSigns(lots, city.seed);
    signPlans.set(city, plans);
  }
  return plans[lot];
}

/** The plan as a field of a building's input, or nothing. */
function signsOf(city: City, lot: number): { signs?: SignPlan } {
  const signs = signPlanOf(city, lot);
  return signs === undefined ? {} : { signs };
}

const adPlans = new WeakMap<City, readonly (AdPlan | undefined)[]>();

/** A wall must be at least this long, metres, to carry a poster: as the generators require. */
const POSTER_WALL = { tenement: 7, midrise: 9 } as const;
/** A front this long or more, metres, carries a rooftop board. */
const BOARD_FRONT = 9;

/**
 * Every lot's ad plan, made once per city from all its lots at once, so that no two
 * ads within a few hundred metres show the same artwork, and ads gather on high
 * streets, nightlife and squares and are rare among homes. See ads.ts.
 */
export function adPlanOf(city: City, lot: number): AdPlan | undefined {
  let plans = adPlans.get(city);
  if (plans === undefined) {
    const count = city.lots.density.length;
    const sites: (AdSite | undefined)[] = [];
    const points = decisionPoints(city);
    for (let i = 0; i < count; i++) {
      const shape = fitShape(city, i, false);
      const sign = signPlanOf(city, i);
      if (
        shape === undefined ||
        sign === undefined ||
        (shape.archetype !== 'tenement' && shape.archetype !== 'midrise')
      ) {
        sites.push(undefined);
        continue;
      }
      const { footprint, front } = shape.input;
      const wall = POSTER_WALL[shape.archetype];
      const back = shape.archetype === 'tenement' ? backEdge(footprint, front) : -1;
      // A lot with a focal sign (hotel letters, cinema, club door...) is the
      // street's one big thing: no poster or board competes with it.
      const focal = sign.focal !== undefined;
      const poster =
        !focal &&
        (shape.input.open ?? []).some(
          (e) => e !== front && e !== back && polygon.edgeLength(footprint, e) >= wall,
        );
      const billboard =
        !focal &&
        shape.archetype === 'midrise' &&
        polygon.edgeLength(footprint, front) >= BOARD_FRONT;
      sites.push({
        x: shape.x,
        y: shape.y,
        poster,
        billboard,
        character: sign.character,
        focus: focusAt(points, shape.x, shape.y),
        access: city.lots.accessibility[i] ?? 0,
        neon: neonOfQuarter(shape.input.quarter ?? 0),
      });
    }
    plans = planAds(sites, city.seed);
    adPlans.set(city, plans);
  }
  return plans[lot];
}

/** The ad plan as a field of a building's input: always one, empty when the lot gets no ad. */
function adsOf(city: City, lot: number): { ads: AdPlan } {
  return { ads: adPlanOf(city, lot) ?? {} };
}

/** Smallest footprint, m², worth a building. */
const MIN_FOOTPRINT = 20;

/**
 * Fits a lot, or undefined for an empty one, a sliver or one in a park: a
 * park's lots are its leisure for the simulation, and the park itself is
 * drawn over the whole block (see park-sites.ts).
 */
export function fitLot(city: City, lot: number): FittedLot | undefined {
  return fitShape(city, lot, true);
}

/** `fitLot` without its sign and ad plans: the same footprint, for much less. */
export function fitBareLot(city: City, lot: number): FittedLot | undefined {
  return fitShape(city, lot, false);
}

/** `fitLot`, with its sign and ad plans or without (the ad plan itself is made from the bare shapes). */
function fitShape(city: City, lot: number, planned: boolean): FittedLot | undefined {
  const use = dominantUse(city.lots, lot);
  if (use === undefined || city.blocks.kind[city.lots.block[lot] ?? -1] === BlockKind.park) {
    return undefined;
  }
  let ring = polygon.ccw(polygon.simplify(lotRing(city, lot), 1));
  let front = frontEdge(city, ring, lot);
  const area = polygon.signedArea(ring);
  const density = city.lots.density[lot] ?? 0;
  // The airport's terminal: the one airport lot with shops.
  const airport = city.blocks.kind[city.lots.block[lot] ?? -1] === BlockKind.airport;
  const archetype =
    airport && (city.lots.uses.retail[lot] ?? 0) > 0
      ? 'terminal'
      : chooseArchetype(use, density, area, polygon.edgeLength(ring, front));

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
      open: openEdges(city, lot, ring, front),
      quarter: quarterSeed(city, cx, cy),
      ...(planned ? { ...signsOf(city, lot), ...adsOf(city, lot) } : {}),
    },
  };
}

/** A wall shorter than this doesn't count as open: too narrow for a poster or to notice. */
const OPEN_WALL = 7;
/** Metres out from a wall that must be clear of other buildings' lots for it to be open. */
const OPEN_PROBES = [3, 9, 16] as const;
/** Side of a cell of the lot grid, metres. */
const GRID_CELL = 32;

/** Built lots by grid cell, per city: which lots' boxes touch each cell. */
interface LotGrid {
  readonly cols: number;
  readonly cells: readonly (readonly number[])[];
  readonly rings: readonly (Vec2[] | undefined)[];
}

const grids = new WeakMap<City, LotGrid>();

function lotGrid(city: City): LotGrid {
  const cached = grids.get(city);
  if (cached !== undefined) {
    return cached;
  }
  const cols = Math.max(1, Math.ceil(city.size / GRID_CELL));
  const cells: number[][] = Array.from({ length: cols * cols }, () => []);
  const rings: (Vec2[] | undefined)[] = [];
  const cell = (v: number): number => Math.min(cols - 1, Math.max(0, Math.floor(v / GRID_CELL)));
  const count = city.lots.density.length;
  for (let lot = 0; lot < count; lot++) {
    if (dominantUse(city.lots, lot) === undefined) {
      rings.push(undefined);
      continue;
    }
    const ring = lotRing(city, lot);
    rings.push(ring);
    const xs = ring.map(([x]) => x);
    const ys = ring.map(([, y]) => y);
    for (let j = cell(Math.min(...ys)); j <= cell(Math.max(...ys)); j++) {
      for (let i = cell(Math.min(...xs)); i <= cell(Math.max(...xs)); i++) {
        cells[j * cols + i]?.push(lot);
      }
    }
  }
  const grid = { cols, cells, rings };
  grids.set(city, grid);
  return grid;
}

/**
 * The footprint's walls other than the front with open ground in front of
 * them: a side street, a square, a gap. No other building's lot within a few
 * metres, so a wall there is seen (and a poster on it).
 */
function openEdges(city: City, lot: number, ring: Polygon, front: number): number[] {
  const grid = lotGrid(city);
  const built = (x: number, y: number): boolean => {
    const i = Math.floor(x / GRID_CELL);
    const j = Math.floor(y / GRID_CELL);
    if (i < 0 || j < 0 || i >= grid.cols || j >= grid.cols) {
      return false;
    }
    return (grid.cells[j * grid.cols + i] ?? []).some((other) => {
      const r = grid.rings[other];
      return other !== lot && r !== undefined && polygon.contains(r, x, y);
    });
  };
  const out: number[] = [];
  for (let e = 0; e < ring.length; e++) {
    if (e === front || polygon.edgeLength(ring, e) < OPEN_WALL) {
      continue;
    }
    const [nx, ny] = polygon.edgeNormal(ring, e);
    const clear = [0.25, 0.5, 0.75].every((t) => {
      const [x, y] = polygon.alongEdge(ring, e, t);
      return OPEN_PROBES.every((d) => !built(x + nx * d, y + ny * d));
    });
    if (clear) {
      out.push(e);
    }
  }
  return out;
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
  const build = atDetail(detail, () => GENERATE[fitted.archetype](fitted.input));
  // From 1200 m the bands are a few pixels and lost in the haze: not worth the time at load.
  return detail === 'lowest' ? build : bakeOcclusion(build);
}
