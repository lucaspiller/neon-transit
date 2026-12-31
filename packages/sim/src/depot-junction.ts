import type { City } from '@neon-transit/core';
import {
  STREET_WIDTH,
  StreetFlag,
  StreetKind,
  cityRoadProblems,
  cityRoads,
  fromRoadLab,
  heightAt,
  polygonCount,
  polygonRange,
} from '@neon-transit/core';
import type { Problem } from '@neon-transit/roadlab/geometry.ts';
import { inside } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import type { DepotSite } from './depots.ts';
import { depotSite } from './depots.ts';
import { DEPOT_SHED_DEPTH } from './tuning.ts';

/** A street split for a depot's road (see depotJunction). */
export interface DepotJunction {
  /** The street edge split: it keeps its index and runs from its old `from` node to the junction. */
  readonly split: number;
  /** Share along the old edge, from its `from` node, where the junction is (0..1). */
  readonly t: number;
  /** New node ids: the junction on the street and the access road's end inside the lot. */
  readonly junction: number;
  readonly end: number;
  /** New edge ids: the rest of the split street (junction → old `to`), and the access road (junction → end). */
  readonly rest: number;
  readonly road: number;
}

/** Where a depot's road would go: the junction on the street and the end of the road inside the lot, metres. */
export interface DepotSpot {
  readonly site: DepotSite;
  readonly junction: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
}

/** What a depot at a point would take: the edited city, or why the street can't have it. */
export type DepotJunctionResult =
  | {
      readonly city: City;
      readonly junction: DepotJunction;
      readonly site: DepotSite;
    }
  | Refused;

/** Why a depot can't go somewhere, short enough for the player to read. */
export interface Refused {
  readonly reason: string;
}

/** The street kind of a depot's road. */
export const DEPOT_ROAD_KIND = StreetKind.street;
/** Metres a depot's road runs inside its lot, from the lot's street side to its end. */
export const DEPOT_ROAD_INSET = 10;
/** Least length of a depot's road, junction to end: Road Lab trims 10 m at the junction, and a bus needs some road left. */
export const DEPOT_ROAD_MIN = 22;
/** Metres of street a T junction with the depot's road takes up each side of it, at most (Road Lab trims 10 m). */
export const DEPOT_JUNCTION_TRIM = 11;
/** Road Lab wants at least this much street between the ends' junctions. */
const STREET_BETWEEN = 3.5;
/** Road Lab wants this much between the pavements of roads that don't meet. */
const PAVEMENT_GAP = 5;
/** A lot may come this far (metres) onto a road's pavement before it counts as in the way. */
const KERB_SLACK = 0.5;

/** The road's centre line, metres, with the way into the lot (a unit vector) and the lot's reach along it. */
interface Plan {
  readonly edge: number;
  /** Metres from the edge's `from` node to the junction, and the edge's length. */
  readonly along: number;
  readonly length: number;
  readonly jx: number;
  readonly jy: number;
  readonly nx: number;
  readonly ny: number;
  /** Metres from the junction to the road's end. */
  readonly reach: number;
}

const HALF_WIDTH = STREET_WIDTH[DEPOT_ROAD_KIND] / 2;

/**
 * Where a depot at a point would put its road, or why it can't: the cheap checks of
 * depotJunction (no road layout), for the game to show under the cursor. The junction
 * is the point on the lot's street nearest the middle of the lot's street side, kept
 * DEPOT_JUNCTION_TRIM from nodes; the road runs straight in, square to the street,
 * DEPOT_ROAD_INSET metres inside the lot. A spot that passes here can still be refused
 * by depotJunction, once Road Lab lays the new city out.
 */
export function depotSpot(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number> = new Set(),
): DepotSpot | Refused {
  const found = planDepot(city, x, y, taken);
  if ('reason' in found) {
    return found;
  }
  const { site, plan } = found;
  return {
    site,
    junction: { x: plan.jx, y: plan.jy },
    end: { x: plan.jx + plan.nx * plan.reach, y: plan.jy + plan.ny * plan.reach },
  };
}

/**
 * The city with a depot's road at the lot nearest a point: the lot's front street is
 * split where the road leaves it (see DepotJunction), and the road, a short dead end
 * flagged StreetFlag.depot, runs into the lot. A new city: the old one isn't touched.
 * Refused, with a short reason for the player, where the lot can't hold the road,
 * another lot or street is in the way, or Road Lab's rules break near the new junction.
 * Lays the whole city out again: about a quarter of a second on a full city.
 */
export function depotJunction(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number> = new Set(),
): DepotJunctionResult {
  const found = planDepot(city, x, y, taken);
  if ('reason' in found) {
    return found;
  }
  const { site, plan } = found;
  const { city: next, junction } = splitStreet(city, site.lot, plan);
  const reason = refuse(city, next, junction, site.lot);
  return reason === undefined ? { city: next, junction, site } : { reason };
}

/** The lot nearest a point and the road it would take, or why not. */
function planDepot(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number>,
): { site: DepotSite; plan: Plan } | Refused {
  const site = depotSite(city, x, y, taken);
  if (site === undefined) {
    return { reason: 'No lot for a depot here' };
  }
  const plan = planRoad(city, site);
  return 'reason' in plan ? plan : { site, plan };
}

/** The road for a site: where it leaves the street and how far it runs, or why there's no room. */
function planRoad(city: City, site: DepotSite): Plan | Refused {
  const { edges, nodes } = city;
  const edge = site.edge;
  const a = edges.from[edge] ?? 0;
  const b = edges.to[edge] ?? 0;
  const ax = nodes.x[a] ?? 0;
  const ay = nodes.y[a] ?? 0;
  const length = Math.hypot((nodes.x[b] ?? 0) - ax, (nodes.y[b] ?? 0) - ay);
  // Room for the junction: what's left of the street between the junctions at its ends.
  const rows = cityRoads(city).layout.streets[edge]?.rows ?? [];
  const first = rows[0]?.s ?? 0;
  const last = rows.at(-1)?.s ?? length;
  const lowest = first + DEPOT_JUNCTION_TRIM + STREET_BETWEEN;
  const highest = last - DEPOT_JUNCTION_TRIM - STREET_BETWEEN;
  if (highest < lowest) {
    return { reason: 'Street too short for a junction' };
  }
  const sx = ((nodes.x[b] ?? 0) - ax) / length;
  const sy = ((nodes.y[b] ?? 0) - ay) / length;
  const ring = lotRing(city, site.lot);
  // The middle of the lot's side nearest the street: where the road should meet it.
  let mx = site.x;
  let my = site.y;
  let near = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [p, q] = corners(ring, i);
    const cx = (p.x + q.x) / 2;
    const cy = (p.y + q.y) / 2;
    const d = Math.abs((cx - ax) * -sy + (cy - ay) * sx);
    if (d < near) {
      near = d;
      mx = cx;
      my = cy;
    }
  }
  const along = Math.min(Math.max((mx - ax) * sx + (my - ay) * sy, lowest), highest);
  const jx = ax + sx * along;
  const jy = ay + sy * along;
  // Square to the street, towards the lot.
  const side = (site.x - jx) * -sy + (site.y - jy) * sx >= 0 ? 1 : -1;
  const nx = -sy * side;
  const ny = sx * side;
  const span = crossing(ring, jx, jy, nx, ny);
  if (span === undefined) {
    return { reason: "Lot too narrow for the depot's road" };
  }
  const reach = Math.max(span.enter + DEPOT_ROAD_INSET, DEPOT_ROAD_MIN);
  if (span.exit - reach < DEPOT_SHED_DEPTH) {
    return { reason: "Lot too shallow for the depot's road" };
  }
  const plan: Plan = { edge, along, length, jx, jy, nx, ny, reach };
  const reason = crowded(city, plan, site.lot);
  return reason === undefined ? plan : { reason };
}

/** Why the road can't go where the plan puts it, judged by distances alone; undefined when it can. */
function crowded(city: City, plan: Plan, lot: number): string | undefined {
  const { nodes, edges } = city;
  const footprints = [roadStrip(plan), mouth(plan)];
  const ring = lotRing(city, lot);
  // The road's far end, a pavement wide, must be inside the lot.
  const ex = plan.jx + plan.nx * plan.reach;
  const ey = plan.jy + plan.ny * plan.reach;
  for (const s of [-1, 1]) {
    const corner = { x: ex - plan.ny * HALF_WIDTH * s, y: ey + plan.nx * HALF_WIDTH * s };
    if (!inside(corner, ring) && boundaryDistance(ring, corner) > KERB_SLACK) {
      return "Lot too narrow for the depot's road";
    }
  }
  const lots = city.lots.polygons;
  for (let other = 0; other < polygonCount(lots); other++) {
    const ring = lotRing(city, other);
    if (other !== lot && footprints.some((f) => penetration(ring, f) > KERB_SLACK)) {
      return 'Another lot is in the way';
    }
  }
  // Streets at the split street's ends are the full layout's to judge: their junctions are trimmed back.
  const ends = [edges.from[plan.edge], edges.to[plan.edge]];
  for (let e = 0; e < edges.from.length; e++) {
    const a = edges.from[e] ?? 0;
    const b = edges.to[e] ?? 0;
    if (e === plan.edge || ends.includes(a) || ends.includes(b)) {
      continue;
    }
    const room = HALF_WIDTH + STREET_WIDTH[(edges.kind[e] ?? 0) as StreetKind] / 2 + PAVEMENT_GAP;
    const d = segmentDistance(
      plan.jx,
      plan.jy,
      ex,
      ey,
      nodes.x[a] ?? 0,
      nodes.y[a] ?? 0,
      nodes.x[b] ?? 0,
      nodes.y[b] ?? 0,
    );
    if (d < room) {
      return 'Another street is in the way';
    }
  }
  return undefined;
}

/** The new city, and the split that made it. */
function splitStreet(city: City, lot: number, plan: Plan): { city: City; junction: DepotJunction } {
  const { nodes, edges, lots } = city;
  const n = nodes.x.length;
  const m = edges.from.length;
  const e = plan.edge;
  const a = edges.from[e] ?? 0;
  const b = edges.to[e] ?? 0;
  const t = plan.along / plan.length;
  const ex = plan.jx + plan.nx * plan.reach;
  const ey = plan.jy + plan.ny * plan.reach;
  const zJunction = (nodes.z[a] ?? 0) * (1 - t) + (nodes.z[b] ?? 0) * t;
  const zEnd = zJunction + heightAt(city, ex, ey) - heightAt(city, plan.jx, plan.jy);

  const x = new Float64Array(n + 2);
  const y = new Float64Array(n + 2);
  const z = new Float64Array(n + 2);
  x.set(nodes.x);
  y.set(nodes.y);
  z.set(nodes.z);
  x.set([plan.jx, ex], n);
  y.set([plan.jy, ey], n);
  z.set([zJunction, zEnd], n);

  const from = new Int32Array(m + 2);
  const to = new Int32Array(m + 2);
  const kind = new Uint8Array(m + 2);
  const flags = new Uint8Array(m + 2);
  from.set(edges.from);
  to.set(edges.to);
  kind.set(edges.kind);
  flags.set(edges.flags);
  to[e] = n;
  from.set([n, n], m);
  to.set([b, n + 1], m);
  kind.set([edges.kind[e] ?? 0, DEPOT_ROAD_KIND], m);
  flags.set([edges.flags[e] ?? 0, StreetFlag.depot], m);

  // Lots on the far side of the junction now front the rest of the street.
  const frontEdge = Int32Array.from(lots.frontEdge);
  const ax = nodes.x[a] ?? 0;
  const ay = nodes.y[a] ?? 0;
  const sx = ((nodes.x[b] ?? 0) - ax) / plan.length;
  const sy = ((nodes.y[b] ?? 0) - ay) / plan.length;
  for (let l = 0; l < frontEdge.length; l++) {
    if (l === lot || frontEdge[l] !== e) {
      continue;
    }
    const [cx, cy] = centre(city, l);
    if ((cx - ax) * sx + (cy - ay) * sy > plan.along) {
      frontEdge[l] = m;
    }
  }

  return {
    city: {
      ...city,
      nodes: { x, y, z },
      edges: { from, to, kind, flags },
      lots: { ...lots, frontEdge },
    },
    junction: { split: e, t, junction: n, end: n + 1, rest: m, road: m + 1 },
  };
}

/**
 * Why the edited city is no good, or undefined when it's fine: Road Lab's rules are broken
 * at the new junction or road (or more than before at the streets it split), or a lot other than
 * the depot's reaches onto the road's pavement or the new junction's.
 */
function refuse(city: City, next: City, junction: DepotJunction, lot: number): string | undefined {
  const { edges } = next;
  const ends = [edges.from[junction.split] ?? -1, edges.to[junction.rest] ?? -1];
  const concerns = (p: Problem): boolean =>
    p.nodes.some((v) => v === junction.junction || v === junction.end || ends.includes(v)) ||
    p.roads.some((r) => r === junction.split || r === junction.rest || r === junction.road);
  let found: readonly Problem[];
  try {
    found = cityRoadProblems(next).filter(concerns);
  } catch {
    return "The streets can't take a depot here";
  }
  // Problems the street already had don't count against the depot.
  if (found.length > 0 && found.length > cityRoadProblems(city).filter(concerns).length) {
    if (found.some((p) => p.clearance === true)) {
      return 'Too close to a junction';
    }
    return found.every((p) => p.nodes.length === 0)
      ? 'Too close to another street'
      : "The streets can't take a depot here";
  }
  const { layout } = cityRoads(next);
  const road = layout.streets[junction.road]?.pavement ?? [];
  const meeting = layout.junctions
    .filter((j) => j.node === junction.junction)
    .map((j) => j.pavement);
  const surfaces = [road, ...meeting].map((pavement) => pavement.map((q) => fromRoadLab(q)));
  const lots = next.lots.polygons;
  for (let l = 0; l < polygonCount(lots); l++) {
    const ring = lotRing(next, l);
    if (l !== lot && surfaces.some((pavement) => penetration(ring, pavement) > KERB_SLACK)) {
      return 'Another lot is in the way';
    }
  }
  return undefined;
}

/** The road's footprint: a rectangle round its centre line. */
function roadStrip(plan: Plan): Point[] {
  const px = -plan.ny * HALF_WIDTH;
  const py = plan.nx * HALF_WIDTH;
  const ex = plan.jx + plan.nx * plan.reach;
  const ey = plan.jy + plan.ny * plan.reach;
  return [
    { x: plan.jx - px, y: plan.jy - py },
    { x: ex - px, y: ey - py },
    { x: ex + px, y: ey + py },
    { x: plan.jx + px, y: plan.jy + py },
  ];
}

/** The junction's pavement as Road Lab trims it, about: DEPOT_JUNCTION_TRIM along the street each side, as far in. */
function mouth(plan: Plan): Point[] {
  const w = DEPOT_JUNCTION_TRIM - 1;
  const px = -plan.ny * w;
  const py = plan.nx * w;
  const ox = plan.nx * w;
  const oy = plan.ny * w;
  return [
    { x: plan.jx - px, y: plan.jy - py },
    { x: plan.jx - px + ox, y: plan.jy - py + oy },
    { x: plan.jx + px + ox, y: plan.jy + py + oy },
    { x: plan.jx + px, y: plan.jy + py },
  ];
}

/** The ring's i-th side, as its two corners. */
function corners(ring: readonly Point[], i: number): [Point, Point] {
  const origin = { x: 0, y: 0 };
  return [ring[i] ?? origin, ring[(i + 1) % ring.length] ?? origin];
}

/** A lot's outline as points. */
function lotRing(city: City, lot: number): Point[] {
  const { polygons } = city.lots;
  const [from, to] = polygonRange(polygons, lot);
  const ring: Point[] = [];
  for (let v = from; v < to; v++) {
    ring.push({ x: polygons.x[v] ?? 0, y: polygons.y[v] ?? 0 });
  }
  return ring;
}

function centre(city: City, lot: number): [number, number] {
  const ring = lotRing(city, lot);
  const n = Math.max(ring.length, 1);
  return [ring.reduce((s, p) => s + p.x, 0) / n, ring.reduce((s, p) => s + p.y, 0) / n];
}

/** Where the line from (x, y) along a unit vector enters and leaves a convex ring, metres along it. */
function crossing(
  ring: readonly Point[],
  x: number,
  y: number,
  dx: number,
  dy: number,
): { enter: number; exit: number } | undefined {
  let enter = -Infinity;
  let exit = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [p, q] = corners(ring, i);
    // The ring runs counter-clockwise, so its inside is left of each side.
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const start = ex * (y - p.y) - ey * (x - p.x);
    const rate = ex * dy - ey * dx;
    if (Math.abs(rate) < 1e-9) {
      if (start < 0) {
        return undefined;
      }
    } else if (rate > 0) {
      enter = Math.max(enter, -start / rate);
    } else {
      exit = Math.min(exit, -start / rate);
    }
  }
  return enter < exit && exit > 0 ? { enter: Math.max(enter, 0), exit } : undefined;
}

/** How far two polygons reach into each other: the deepest vertex of either inside the other. 0 when apart. */
function penetration(a: readonly Point[], b: readonly Point[]): number {
  let depth = 0;
  for (const [ring, other] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const p of ring) {
      if (inside(p, other as Point[])) {
        depth = Math.max(depth, boundaryDistance(other, p));
      }
    }
  }
  return depth;
}

function boundaryDistance(ring: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [u, v] = corners(ring, i);
    best = Math.min(best, segmentDistance(p.x, p.y, p.x, p.y, u.x, u.y, v.x, v.y));
  }
  return best;
}

/** Shortest distance between segments (ax, ay)-(bx, by) and (cx, cy)-(dx, dy); 0 when they cross. */
function segmentDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  if (
    o(ax, ay, bx, by, cx, cy) * o(ax, ay, bx, by, dx, dy) < 0 &&
    o(cx, cy, dx, dy, ax, ay) * o(cx, cy, dx, dy, bx, by) < 0
  ) {
    return 0;
  }
  const toSegment = (
    px: number,
    py: number,
    sx: number,
    sy: number,
    tx: number,
    ty: number,
  ): number => {
    const vx = tx - sx;
    const vy = ty - sy;
    const sq = vx * vx + vy * vy;
    const u = sq === 0 ? 0 : Math.min(1, Math.max(0, ((px - sx) * vx + (py - sy) * vy) / sq));
    return Math.hypot(px - (sx + u * vx), py - (sy + u * vy));
  };
  return Math.min(
    toSegment(ax, ay, cx, cy, dx, dy),
    toSegment(bx, by, cx, cy, dx, dy),
    toSegment(cx, cy, ax, ay, bx, by),
    toSegment(dx, dy, ax, ay, bx, by),
  );
}
