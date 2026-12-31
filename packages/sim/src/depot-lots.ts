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

/** A lot in the row along a street: its reach along it, and where its middle is. */
interface Row {
  readonly lot: number;
  readonly from: number;
  readonly to: number;
  readonly x: number;
  readonly y: number;
}

/**
 * The lots a depot at a point would take: the eligible lot nearest it (depotSite), then whole
 * neighbours on the same side of the same street edge, nearest the point first, until their
 * frontage adds up to DEPOT_TARGET_WIDTH. A neighbour that is taken, isn't eligible or isn't
 * touching is passed over for the one on the other side; with none left, refused. Lots that
 * reach past the street's ends (a corner) are refused too.
 */
export function depotLots(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number> = new Set(),
): DepotLots | Refused {
  const site = depotSite(city, x, y, taken);
  if (site === undefined) {
    return { reason: 'No lot for a depot here' };
  }
  const { nodes, edges, lots } = city;
  const edge = site.edge;
  const a = edges.from[edge] ?? 0;
  const b = edges.to[edge] ?? 0;
  const ax = nodes.x[a] ?? 0;
  const ay = nodes.y[a] ?? 0;
  const length = Math.hypot((nodes.x[b] ?? 0) - ax, (nodes.y[b] ?? 0) - ay) || 1;
  const sx = ((nodes.x[b] ?? 0) - ax) / length;
  const sy = ((nodes.y[b] ?? 0) - ay) / length;
  const across = (px: number, py: number): number => (px - ax) * -sy + (py - ay) * sx;
  const side = across(site.x, site.y) >= 0 ? 1 : -1;
  const row: Row[] = [];
  for (let lot = 0; lot < lots.frontEdge.length; lot++) {
    if (lots.frontEdge[lot] !== edge) {
      continue;
    }
    const [cx, cy] = middle(city, lot);
    if (lot !== site.lot && across(cx, cy) * side <= 0) {
      continue;
    }
    let from = Infinity;
    let to = -Infinity;
    for (const p of lotRing(city, lot)) {
      const u = (p.x - ax) * sx + (p.y - ay) * sy;
      from = Math.min(from, u);
      to = Math.max(to, u);
    }
    row.push({ lot, from, to, x: cx, y: cy });
  }
  row.sort((p, q) => p.from - q.from);
  let low = row.findIndex((r) => r.lot === site.lot);
  let high = low;
  const first = row[low];
  if (first === undefined) {
    return { reason: 'No lot for a depot here' };
  }
  let from = first.from;
  let to = first.to;
  let cost = site.cost;
  while (to - from < DEPOT_TARGET_WIDTH) {
    const before = row[low - 1];
    const after = row[high + 1];
    const usable = (r: Row | undefined, touching: boolean): r is Row =>
      r !== undefined && touching && !taken.has(r.lot) && depotEligible(city, r.lot);
    const options = [
      usable(before, before !== undefined && before.to >= from - NEIGHBOUR_GAP)
        ? before
        : undefined,
      usable(after, after !== undefined && after.from <= to + NEIGHBOUR_GAP) ? after : undefined,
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
    cost += depotCost(lots.accessibility[next.lot] ?? 0);
  }
  // Lots reaching past the street's ends are on a corner: their frontage isn't along this street alone.
  if (from < -CORNER_SLACK || to > length + CORNER_SLACK) {
    return { reason: "A depot can't take a corner lot" };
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
