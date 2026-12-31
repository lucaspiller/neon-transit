import { lotRing, middle } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { DepotSite } from './depots.ts';
import { depotCost, depotEligible, depotSite } from './depots.ts';
import { DEPOT_TARGET_WIDTH } from './tuning.ts';

/** Why a depot can't go somewhere, short enough for the player to read. */
export interface Refused {
  readonly reason: string;
}

/** The lots a depot at a point would take, along one street edge. */
export interface DepotLots {
  /** The lot nearest the point. */
  readonly site: DepotSite;
  /** Every lot taken, the nearest first. */
  readonly lots: readonly number[];
  /** What they cost together. */
  readonly cost: number;
  /** The street edge they front, as its end nodes' positions give: from (ax, ay) along the unit vector (sx, sy). */
  readonly ax: number;
  readonly ay: number;
  readonly sx: number;
  readonly sy: number;
  /** Unit vector from the street into the lots. */
  readonly nx: number;
  readonly ny: number;
  /** Metres along the street, from its `from` node, where the lots' frontage starts and ends. */
  readonly from: number;
  readonly to: number;
}

/** Lots whose fronts are further apart than this, metres, aren't neighbours. */
const NEIGHBOUR_GAP = 1.5;

/** Metres the lots may reach past the street's ends before they count as on a corner. */
const CORNER_SLACK = 2;

/** A lot in the row along a street: its reach along it, where its middle is, and whether it reaches round a corner. */
interface Row {
  readonly lot: number;
  readonly from: number;
  readonly to: number;
  readonly x: number;
  readonly y: number;
  readonly corner: boolean;
}

/** A street edge as its end nodes give it: from (ax, ay) along the unit vector (sx, sy), `length` metres. */
interface Street {
  readonly ax: number;
  readonly ay: number;
  readonly sx: number;
  readonly sy: number;
  readonly length: number;
}

function streetOf(city: City, edge: number): Street {
  const { nodes, edges } = city;
  const a = edges.from[edge] ?? 0;
  const b = edges.to[edge] ?? 0;
  const ax = nodes.x[a] ?? 0;
  const ay = nodes.y[a] ?? 0;
  const length = Math.hypot((nodes.x[b] ?? 0) - ax, (nodes.y[b] ?? 0) - ay) || 1;
  return {
    ax,
    ay,
    sx: ((nodes.x[b] ?? 0) - ax) / length,
    sy: ((nodes.y[b] ?? 0) - ay) / length,
    length,
  };
}

/** Which side of the street a point is: 1 left of its direction, -1 right. */
function sideOf(street: Street, x: number, y: number): 1 | -1 {
  return (x - street.ax) * -street.sy + (y - street.ay) * street.sx >= 0 ? 1 : -1;
}

/** The lots fronting `street` (edge `edge`) on one side, in order along it. */
function rowOf(
  city: City,
  edge: number,
  street: Street,
  side: 1 | -1,
  lots: readonly number[],
): Row[] {
  const { ax, ay, sx, sy, length } = street;
  const row: Row[] = [];
  for (const lot of lots) {
    if (city.lots.frontEdge[lot] !== edge) {
      continue;
    }
    const [x, y] = middle(city, lot);
    if (sideOf(street, x, y) !== side) {
      continue;
    }
    let from = Infinity;
    let to = -Infinity;
    for (const p of lotRing(city, lot)) {
      const u = (p.x - ax) * sx + (p.y - ay) * sy;
      from = Math.min(from, u);
      to = Math.max(to, u);
    }
    row.push({ lot, from, to, x, y, corner: from < -CORNER_SLACK || to > length + CORNER_SLACK });
  }
  return row.sort((p, q) => p.from - q.from);
}

const fronting = new WeakMap<Int32Array, Map<number, number[]>>();

/** The lots fronting a street edge, kept for the city's frontEdge. */
function lotsOn(city: City, edge: number): number[] {
  const { frontEdge } = city.lots;
  let byEdge = fronting.get(frontEdge);
  if (byEdge === undefined) {
    byEdge = new Map();
    for (let lot = 0; lot < frontEdge.length; lot++) {
      const e = frontEdge[lot] ?? -1;
      byEdge.set(e, [...(byEdge.get(e) ?? []), lot]);
    }
    fronting.set(frontEdge, byEdge);
  }
  return byEdge.get(edge) ?? [];
}

/** What the player is told when a depot can't go somewhere, whatever the reason (the reasons are for tests and debugging). */
export const DEPOT_NO_ROOM = 'Not enough space';

/**
 * The lots a depot at a point would take: the eligible lot nearest it (depotSite, unless given), then whole
 * neighbours on the same side of the same street edge, nearest the point first, until their
 * frontage adds up to DEPOT_TARGET_WIDTH. A neighbour that is taken, isn't eligible, reaches
 * round a corner or isn't touching is passed over for the one on the other side; with none
 * left, refused. A first lot on a corner is refused too.
 */
export function depotLots(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number> = new Set(),
  site: DepotSite | undefined = depotSite(city, x, y, taken),
): DepotLots | Refused {
  if (site === undefined) {
    return { reason: 'No lot for a depot here' };
  }
  const edge = site.edge;
  const street = streetOf(city, edge);
  const { ax, ay, sx, sy } = street;
  const side = sideOf(street, site.x, site.y);
  const row = rowOf(city, edge, street, side, lotsOn(city, edge));
  let low = row.findIndex((r) => r.lot === site.lot);
  let high = low;
  const first = row[low];
  if (first === undefined) {
    return { reason: 'No lot for a depot here' };
  }
  if (first.corner) {
    return { reason: "A depot can't take a corner lot" };
  }
  let from = first.from;
  let to = first.to;
  let cost = site.cost;
  while (to - from < DEPOT_TARGET_WIDTH) {
    const before = row[low - 1];
    const after = row[high + 1];
    const options = [
      usable(city, before, taken) && before.to >= from - NEIGHBOUR_GAP ? before : undefined,
      usable(city, after, taken) && after.from <= to + NEIGHBOUR_GAP ? after : undefined,
    ].filter((r): r is Row => r !== undefined);
    options.sort((p, q) => Math.hypot(p.x - x, p.y - y) - Math.hypot(q.x - x, q.y - y));
    const next = options[0];
    if (next === undefined) {
      return { reason: `Needs ${String(DEPOT_TARGET_WIDTH)} m of free lots along a street` };
    }
    if (next === before) {
      low--;
      from = Math.min(from, next.from);
    } else {
      high++;
      to = Math.max(to, next.to);
    }
    cost += depotCost(city.lots.accessibility[next.lot] ?? 0);
  }
  return {
    site,
    lots: [
      site.lot,
      ...row.slice(low, high + 1).flatMap((r) => (r.lot === site.lot ? [] : [r.lot])),
    ],
    cost,
    ax,
    ay,
    sx,
    sy,
    nx: -sy * side,
    ny: sx * side,
    from,
    to,
  };
}

/** A lot in a row a depot may join: there, free, eligible and not round a corner. */
function usable(city: City, r: Row | undefined, taken: ReadonlySet<number>): r is Row {
  return r !== undefined && !r.corner && !taken.has(r.lot) && depotEligible(city, r.lot);
}

/**
 * Every lot a depot could start from: free, eligible lots not round a corner, in a run of such
 * lots touching along one side of a street that adds up to DEPOT_TARGET_WIDTH. What the Depot
 * tool lights up; a spot here can still be refused once its road and shed are planned
 * (depotSpot), for being too shallow or having something in the road's way.
 */
export function depotOpenLots(city: City, taken: ReadonlySet<number> = new Set()): number[] {
  const byEdge = new Map<number, number[]>();
  for (let lot = 0; lot < city.lots.frontEdge.length; lot++) {
    const edge = city.lots.frontEdge[lot] ?? -1;
    if (edge >= 0 && !taken.has(lot) && depotEligible(city, lot)) {
      byEdge.set(edge, [...(byEdge.get(edge) ?? []), lot]);
    }
  }
  const open: number[] = [];
  for (const [edge, lots] of byEdge) {
    const street = streetOf(city, edge);
    for (const side of [1, -1] as const) {
      let run: Row[] = [];
      const close = (): void => {
        const span = (run.at(-1)?.to ?? 0) - (run[0]?.from ?? 0);
        if (span >= DEPOT_TARGET_WIDTH) {
          open.push(...run.map((r) => r.lot));
        }
        run = [];
      };
      for (const r of rowOf(city, edge, street, side, lots)) {
        if (r.corner) {
          close();
          continue;
        }
        const last = run.at(-1);
        if (last !== undefined && r.from > last.to + NEIGHBOUR_GAP) {
          close();
        }
        run.push(r);
      }
      close();
    }
  }
  return open.sort((a, b) => a - b);
}
