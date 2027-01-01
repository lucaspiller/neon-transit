import type { City } from '@neon-transit/core';
import {
  ROAD_TYPE,
  roadType,
  streetWidth,
  STREET_WIDTH,
  StreetFlag,
  StreetKind,
  cityRoadProblems,
  cityRoads,
  fromRoadLab,
  heightAt,
  lotsNear,
  corners,
  lotRing,
  middle,
} from '@neon-transit/core';
import { maxGrade } from '@neon-transit/roadlab/elevation.ts';
import type { Problem } from '@neon-transit/roadlab/geometry.ts';
import { roomBeside } from '@neon-transit/roadlab/spacing.ts';
import { inside } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import type { DepotLots, Refused } from './depot-lots.ts';
import { depotLots, depotOpenLots } from './depot-lots.ts';
import type { DepotSite, ShedRect } from './depots.ts';
import { depotCapacity, depotCost, depotMinimum } from './depots.ts';
import { BUS_BODY, DEPOT_SHED_MARGIN, TRAM_BODY } from './tuning.ts';
import type { VehicleMode } from './commands.ts';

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
  /** Lots the edit takes out of use for the depot (see removeLots): the callers do that to the snapshot. */
  readonly takenLots: readonly number[];
}

/** What a depot at a point would take and hold, and where its road would go, metres. */
export interface DepotSpot {
  readonly site: DepotSite;
  /** Every lot it takes, the one nearest the point first. */
  readonly lots: readonly number[];
  /** The lots' price together. */
  readonly cost: number;
  /** The shed it would hold, and how many vehicles fit in it. */
  readonly shed: ShedRect;
  readonly capacity: number;
  readonly junction: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
}

/** What a depot at a point would take: the edited city, or why the street can't have it. */
export type DepotJunctionResult =
  | (Omit<DepotSpot, 'junction' | 'end'> & {
      readonly city: City;
      readonly junction: DepotJunction;
    })
  | Refused;

/** The street kind of a depot's road. */
export const DEPOT_ROAD_KIND = StreetKind.street;
/** Metres a depot's road runs inside its lots, from their street side to its end: the forecourt before the shed's door. */
export const DEPOT_ROAD_INSET = 8;
/** Metres a depot's road runs on past the shed's door, so it, and its tram track, carry on inside. */
export const DEPOT_ROAD_INSIDE = 10;
/** Least length of a depot's road, junction to the shed's door: Road Lab trims 10 m at the junction, and a bus needs some road left. */
export const DEPOT_ROAD_MIN = 22;
/** Metres of street a T junction with the depot's road takes up each side of it, at most (Road Lab trims 10 m). */
export const DEPOT_JUNCTION_TRIM = 11;
/** Road Lab wants at least this much street between the ends' junctions. */
const STREET_BETWEEN = 3.5;
/** A lot may come this far (metres) onto a road's pavement before it counts as in the way. */
const KERB_SLACK = 0.5;

/** The road's centre line, metres, with the way into the lots (a unit vector), the shed it leads to and what that holds. */
interface Plan {
  readonly edge: number;
  /** Metres from the edge's `from` node to the junction, and the edge's length. */
  readonly along: number;
  readonly length: number;
  readonly jx: number;
  readonly jy: number;
  readonly nx: number;
  readonly ny: number;
  /** Metres from the junction to the road's end, DEPOT_ROAD_INSIDE inside the shed's door. */
  readonly reach: number;
  readonly shed: ShedRect;
  readonly capacity: number;
}

const HALF_WIDTH = STREET_WIDTH[DEPOT_ROAD_KIND] / 2;

/**
 * Where a depot at a point would put its road and what it would take, or why it can't: the
 * cheap checks of depotJunction (no road layout), for the game to show under the cursor.
 * The depot takes whole lots along one street (see depotLots). The junction is the point on
 * their street nearest the middle of their frontage, kept DEPOT_JUNCTION_TRIM from nodes; the
 * road runs straight in, square to the street, DEPOT_ROAD_INSET metres inside the lots, to the
 * door of the shed that fills the rest of them, and DEPOT_ROAD_INSIDE on into it. A spot that passes here can still be refused by
 * depotJunction, once Road Lab lays the new city out.
 */
export function depotSpot(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number> = new Set(),
  mode: VehicleMode = 'bus',
): DepotSpot | Refused {
  const found = planDepot(city, x, y, taken, mode);
  if ('reason' in found) {
    return found;
  }
  const { chosen, plan } = found;
  return {
    site: chosen.site,
    lots: chosen.lots,
    cost: chosen.cost,
    shed: plan.shed,
    capacity: plan.capacity,
    junction: { x: plan.jx, y: plan.jy },
    end: { x: plan.jx + plan.nx * plan.reach, y: plan.jy + plan.ny * plan.reach },
  };
}

/**
 * The city with a depot's road at the lots nearest a point: their street is split where the
 * road leaves it (see DepotJunction), and the road, a short dead end flagged StreetFlag.depot,
 * runs into the lots. A new city: the old one isn't touched. Refused, with a short reason for
 * the player, where the lots can't hold the road and a shed big enough for `mode`'s vehicles,
 * another lot or street is in the way, or Road Lab's rules break near the new junction.
 * Lays the whole city out again: about a quarter of a second on a full city. The last answer
 * is kept, so a depot prepared for (see prepareEdit) is not worked out twice.
 */
export function depotJunction(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number> = new Set(),
  mode: VehicleMode = 'bus',
): DepotJunctionResult {
  const key = `${String(x)},${String(y)},${mode},${[...taken].sort((a, b) => a - b).join()}`;
  if (lastJunction?.city === city && lastJunction.key === key) {
    return lastJunction.result;
  }
  const result = junctionFor(city, x, y, taken, mode);
  lastJunction = { city, key, result };
  return result;
}

let lastJunction: { city: City; key: string; result: DepotJunctionResult } | undefined;

function junctionFor(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number>,
  mode: VehicleMode,
): DepotJunctionResult {
  const found = planDepot(city, x, y, taken, mode);
  if ('reason' in found) {
    return found;
  }
  const { chosen, plan } = found;
  const { city: next, junction } = splitStreet(city, chosen.lots, plan);
  const reason = refuse(city, next, junction, chosen.lots);
  return reason === undefined
    ? {
        city: next,
        junction,
        site: chosen.site,
        lots: chosen.lots,
        cost: chosen.cost,
        shed: plan.shed,
        capacity: plan.capacity,
      }
    : { reason };
}

/**
 * The lots the Depot tool lights up: every lot where a click on its middle passes depotSpot.
 * A lit lot can still be refused by depotJunction's Road Lab check, but rarely.
 */
export function depotOpenSpots(
  city: City,
  taken: ReadonlySet<number> = new Set(),
  mode: VehicleMode = 'bus',
): number[] {
  return depotOpenLots(city, taken).filter((lot) => {
    const [x, y] = middle(city, lot);
    const site = {
      lot,
      x,
      y,
      cost: depotCost(city.lots.accessibility[lot] ?? 0),
      edge: city.lots.frontEdge[lot] ?? 0,
    };
    return !('reason' in planDepot(city, x, y, taken, mode, site));
  });
}

/** The lots nearest a point (or from a given first lot) and the road and shed they would take, or why not. */
function planDepot(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number>,
  mode: VehicleMode,
  site?: DepotSite,
): { chosen: DepotLots; plan: Plan } | Refused {
  const chosen =
    site === undefined ? depotLots(city, x, y, taken) : depotLots(city, x, y, taken, site);
  if ('reason' in chosen) {
    return chosen;
  }
  const plan = planRoad(city, chosen, mode);
  return 'reason' in plan ? plan : { chosen, plan };
}

/** The road for some lots: where it leaves the street and how far it runs, and the shed at its end; or why there's no room. */
function planRoad(city: City, chosen: DepotLots, mode: VehicleMode): Plan | Refused {
  const { edges, nodes } = city;
  const { site, lots, ax, ay, sx, sy, nx, ny } = chosen;
  const edge = site.edge;
  const b = edges.to[edge] ?? 0;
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
  // Half way along the frontage, as near as the street's ends allow.
  const along = Math.min(Math.max((chosen.from + chosen.to) / 2, lowest), highest);
  const jx = ax + sx * along;
  const jy = ay + sy * along;
  const rings = lots.map((lot) => lotRing(city, lot));
  const span = rings.map((ring) => crossing(ring, jx, jy, nx, ny)).find((s) => s !== undefined);
  if (span === undefined) {
    return { reason: "Lots too narrow for the depot's road" };
  }
  const door = Math.max(span.enter + DEPOT_ROAD_INSET, DEPOT_ROAD_MIN);
  // The shed fills the lots behind the road's end: as deep as the shallowest of them, centred on the road.
  let back = Infinity;
  for (const ring of rings) {
    back = Math.min(back, Math.max(...ring.map((p) => (p.x - jx) * nx + (p.y - jy) * ny)));
  }
  let half = Math.min(along - chosen.from, chosen.to - along) - DEPOT_SHED_MARGIN;
  let depth = back - DEPOT_SHED_MARGIN - door;
  // Lots that aren't squares to the street can leave a corner out: shrink till the shed's inside them.
  let fits = false;
  for (let i = 0; i < 16 && half > 0 && depth > 0 && !fits; i++) {
    const corners = [
      [-half, door],
      [half, door],
      [-half, door + depth],
      [half, door + depth],
    ].map(([u = 0, v = 0]) => ({ x: jx + sx * u + nx * v, y: jy + sy * u + ny * v }));
    fits = corners.every((p) =>
      rings.some((ring) => inside(p, ring) || boundaryDistance(ring, p) <= KERB_SLACK),
    );
    if (!fits) {
      half *= 0.92;
      depth *= 0.95;
    }
  }
  const width = fits ? half * 2 : 0;
  depth = fits ? depth : 0;
  const capacity = depotCapacity(mode, width, depth);
  const need = depotMinimum(mode);
  if (capacity < need) {
    const vehicles = mode === 'tram' ? 'a tram' : 'a bus';
    return {
      reason:
        depth < (mode === 'tram' ? TRAM_BODY.back : BUS_BODY.front + BUS_BODY.back)
          ? `Lots too shallow for ${vehicles} depot`
          : `Lots too small for ${vehicles} depot`,
    };
  }
  const shed: ShedRect = {
    x: jx + nx * (door + depth / 2),
    y: jy + ny * (door + depth / 2),
    dx: nx,
    dy: ny,
    width,
    depth,
  };
  const reach = door + DEPOT_ROAD_INSIDE;
  // Road Lab's grade limit, on the ground the road would climb from the street to the shed.
  const rise = heightAt(city, jx + nx * reach, jy + ny * reach) - heightAt(city, jx, jy);
  if (Math.abs(rise) > maxGrade('street') * reach) {
    return { reason: "Too steep for the depot's road" };
  }
  const plan: Plan = { edge, along, length, jx, jy, nx, ny, reach, shed, capacity };
  const reason = crowded(city, plan, lots);
  return reason === undefined ? plan : { reason };
}

/** Why the road can't go where the plan puts it, judged by distances alone; undefined when it can. */
function crowded(city: City, plan: Plan, depot: readonly number[]): string | undefined {
  const { nodes, edges } = city;
  const footprints = [roadStrip(plan), mouth(plan)];
  const rings = depot.map((lot) => lotRing(city, lot));
  // The road's far end, a pavement wide, must be inside the lots.
  const ex = plan.jx + plan.nx * plan.reach;
  const ey = plan.jy + plan.ny * plan.reach;
  for (const s of [-1, 1]) {
    const corner = { x: ex - plan.ny * HALF_WIDTH * s, y: ey + plan.nx * HALF_WIDTH * s };
    if (
      !rings.some((ring) => inside(corner, ring) || boundaryDistance(ring, corner) <= KERB_SLACK)
    ) {
      return "Lots too narrow for the depot's road";
    }
  }
  for (const other of lotsNear(city, footprints.flat(), KERB_SLACK)) {
    const ring = lotRing(city, other);
    if (!depot.includes(other) && footprints.some((f) => penetration(ring, f) > KERB_SLACK)) {
      return 'Another lot is in the way';
    }
  }
  // The road from u0 to u1 metres along it, against a street from (px, py) to (qx, qy).
  const apart = (u0: number, u1: number, px: number, py: number, qx: number, qy: number) =>
    u1 <= u0
      ? Infinity
      : segmentDistance(
          plan.jx + plan.nx * u0,
          plan.jy + plan.ny * u0,
          plan.jx + plan.nx * u1,
          plan.jy + plan.ny * u1,
          px,
          py,
          qx,
          qy,
        );
  const ends = [edges.from[plan.edge], edges.to[plan.edge]];
  for (let e = 0; e < edges.from.length; e++) {
    if (e === plan.edge) {
      continue;
    }
    const kind = edges.kind[e] ?? 0;
    const flags = edges.flags[e] ?? 0;
    const gap = Math.max(roomBeside(ROAD_TYPE[DEPOT_ROAD_KIND]), roomBeside(roadType(kind, flags)));
    const room = HALF_WIDTH + streetWidth(kind, flags) / 2 + gap;
    // From the split street's end when the street meets it there.
    const flip = ends.includes(edges.to[e]);
    const a = (flip ? edges.to[e] : edges.from[e]) ?? 0;
    const b = (flip ? edges.from[e] : edges.to[e]) ?? 0;
    const [ax, ay, bx, by] = [nodes.x[a] ?? 0, nodes.y[a] ?? 0, nodes.x[b] ?? 0, nodes.y[b] ?? 0];
    // Far apart along either axis: no need to measure.
    if (
      Math.min(ax, bx) > Math.max(plan.jx, ex) + room ||
      Math.max(ax, bx) < Math.min(plan.jx, ex) - room ||
      Math.min(ay, by) > Math.max(plan.jy, ey) + room ||
      Math.max(ay, by) < Math.min(plan.jy, ey) - room
    ) {
      continue;
    }
    let d = apart(0, plan.reach, ax, ay, bx, by);
    if (ends.includes(a)) {
      // Road Lab lets two roads come within their room of each other within that room of
      // junctions next to each other: here the depot's and the split street's end.
      const length = Math.hypot(bx - ax, by - ay);
      const k = Math.min(room / length, 1);
      const cx = ax + (bx - ax) * k;
      const cy = ay + (by - ay) * k;
      d = Math.min(apart(room, plan.reach, ax, ay, bx, by), apart(0, room, cx, cy, bx, by));
    }
    if (d < room) {
      return 'Another street is in the way';
    }
  }
  return undefined;
}

/** The new city, and the split that made it. */
function splitStreet(
  city: City,
  depot: readonly number[],
  plan: Plan,
): { city: City; junction: DepotJunction } {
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
    if (depot.includes(l) || frontEdge[l] !== e) {
      continue;
    }
    const [cx, cy] = middle(city, l);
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
    junction: { split: e, t, junction: n, end: n + 1, rest: m, road: m + 1, takenLots: depot },
  };
}

/**
 * Why the edited city is no good, or undefined when it's fine: Road Lab's rules are broken
 * at the new junction or road (or more than before at the streets it split), or a lot other than
 * the depot's reaches onto the road's pavement or the new junction's.
 */
function refuse(
  city: City,
  next: City,
  junction: DepotJunction,
  depot: readonly number[],
): string | undefined {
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
  for (const l of lotsNear(next, surfaces.flat(), KERB_SLACK)) {
    const ring = lotRing(next, l);
    if (
      !depot.includes(l) &&
      surfaces.some((pavement) => penetration(ring, pavement) > KERB_SLACK)
    ) {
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
