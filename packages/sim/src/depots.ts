import type { City } from '@neon-transit/core';
import {
  BlockKind,
  StreetFlag,
  StreetKind,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
} from '@neon-transit/core';
import { MinHeap } from './heap.ts';
import type { RoadNetwork } from './network.ts';
import type { VehicleMode } from './commands.ts';
import type { LineState } from './transit.ts';
import {
  BUS_BODY,
  DEPOT_ACCESS_COST,
  DEPOT_BASE_COST,
  DEPOT_BUS_LANE_WIDTH,
  DEPOT_MIN_AREA,
  DEPOT_MIN_BUSES,
  DEPOT_MIN_TRAMS,
  DEPOT_SNAP,
  DEPOT_TRAM_TRACK_WIDTH,
  MAX_HEADWAY,
  MIN_HEADWAY,
  SERVICE_HOURS,
  TRAM_BODY,
} from './tuning.ts';

/** What a depot click at a point would get: the lot, its price, or why not. */
export interface DepotSite {
  readonly lot: number;
  /** The lot's centre. */
  readonly x: number;
  readonly y: number;
  readonly cost: number;
  /** The street it fronts. */
  readonly edge: number;
}

/**
 * A depot's shed: a rectangle from its door, at the end of the access road, back into its
 * lots. Worked out once when the depot is placed, so the drawings and the capacity agree.
 */
export interface ShedRect {
  /** The middle of the shed, metres. */
  readonly x: number;
  readonly y: number;
  /** Unit vector from the door into the shed (square to the street). */
  readonly dx: number;
  readonly dy: number;
  /** Metres across the shed, and from its door to its back wall. */
  readonly width: number;
  readonly depth: number;
}

/**
 * Vehicles a shed holds: the lanes (or tracks) that fit across it, each as many deep as fit
 * end to end. A bus lane is DEPOT_BUS_LANE_WIDTH wide and a bus BUS_BODY long; a tram track
 * is DEPOT_TRAM_TRACK_WIDTH wide and a tram TRAM_BODY long.
 */
export function depotCapacity(mode: VehicleMode, width: number, depth: number): number {
  const tram = mode === 'tram';
  const lanes = Math.floor(width / (tram ? DEPOT_TRAM_TRACK_WIDTH : DEPOT_BUS_LANE_WIDTH));
  const length = tram ? TRAM_BODY.back : BUS_BODY.front + BUS_BODY.back;
  return lanes * Math.floor(depth / length);
}

/** Fewest vehicles a depot for `mode` must hold. */
export function depotMinimum(mode: VehicleMode): number {
  return mode === 'tram' ? DEPOT_MIN_TRAMS : DEPOT_MIN_BUSES;
}

/**
 * The eligible lot for a depot nearest a point: its centre within
 * DEPOT_SNAP, in a built block or the airport, at least DEPOT_MIN_AREA,
 * fronting a street buses can drive that isn't one of the old core's lanes,
 * and not already a depot. Undefined when there's none. Pure, so the game
 * page can show the site and price under the cursor before a click.
 */
export function depotSite(
  city: City,
  x: number,
  y: number,
  taken: ReadonlySet<number> = new Set(),
): DepotSite | undefined {
  const { lots } = city;
  const { start, x: px, y: py } = lots.polygons;
  let best: DepotSite | undefined;
  let bestD = DEPOT_SNAP;
  const count = start.length - 1;
  for (let lot = 0; lot < count; lot++) {
    const a = start[lot] ?? 0;
    const b = start[lot + 1] ?? 0;
    let cx = 0;
    let cy = 0;
    for (let i = a; i < b; i++) {
      cx += px[i] ?? 0;
      cy += py[i] ?? 0;
    }
    cx /= Math.max(b - a, 1);
    cy /= Math.max(b - a, 1);
    const d = Math.hypot(cx - x, cy - y);
    if (d >= bestD || taken.has(lot) || !depotEligible(city, lot)) {
      continue;
    }
    bestD = d;
    best = {
      lot,
      x: cx,
      y: cy,
      cost: depotCost(lots.accessibility[lot] ?? 0),
      edge: lots.frontEdge[lot] ?? 0,
    };
  }
  return best;
}

export function depotCost(accessibility: number): number {
  const raw = DEPOT_BASE_COST + DEPOT_ACCESS_COST * Math.min(Math.max(accessibility, 0), 1);
  return Math.round(raw / 500) * 500;
}

export function depotEligible(city: City, lot: number): boolean {
  const { lots, blocks, edges } = city;
  const kind = blocks.kind[lots.block[lot] ?? 0];
  if (kind !== BlockKind.built && kind !== BlockKind.airport) {
    return false;
  }
  const edge = lots.frontEdge[lot] ?? -1;
  if (edge < 0 || edges.kind[edge] === StreetKind.lane) {
    return false;
  }
  if (((edges.flags[edge] ?? 0) & (StreetFlag.path | StreetFlag.bridge)) !== 0) {
    return false;
  }
  return lotArea(city, lot) >= DEPOT_MIN_AREA;
}

export function lotArea(city: City, lot: number): number {
  const { start, x, y } = city.lots.polygons;
  const a = start[lot] ?? 0;
  const b = start[lot + 1] ?? 0;
  let sum = 0;
  for (let i = a; i < b; i++) {
    const j = i + 1 < b ? i + 1 : a;
    sum += (x[i] ?? 0) * (y[j] ?? 0) - (x[j] ?? 0) * (y[i] ?? 0);
  }
  return Math.abs(sum) / 2;
}

/** The service period (ServicePeriod numbering) at a tick. */
export function servicePeriod(tick: number): number {
  const hour = (tick % TICKS_PER_DAY) / TICKS_PER_HOUR;
  for (const [from, to, period] of SERVICE_HOURS) {
    if (hour >= from && hour < to) {
      return period;
    }
  }
  return 1;
}

/** Real seconds between a line's buses in a period, or 0 for no service then. */
export function targetHeadway(
  line: Pick<LineState, 'headway' | 'periods'>,
  profile: readonly number[],
  period: number,
): number {
  if (line.periods !== null) {
    const own = line.periods[period] ?? 0;
    return own > 0 ? clampHeadway(own) : 0;
  }
  const factor = profile[period] ?? 1;
  return factor > 0 ? clampHeadway(line.headway * factor) : 0;
}

export function clampHeadway(seconds: number): number {
  return Math.min(Math.max(Math.round(seconds), MIN_HEADWAY), MAX_HEADWAY * 3);
}

/**
 * Seconds of bus driving from a depot's door to every street node
 * (`toDepot` false) or from every node to it (true), over nodes at the
 * given time per directed edge, along its access road `road` first. Turn
 * rules are left out: it's for choosing where a line meets its depot, and
 * the trips themselves are planned with them.
 */
export function depotDistances(
  network: RoadNetwork,
  road: number,
  time: (d: number) => number,
  toDepot: boolean,
): Float64Array {
  const dist = new Float64Array(network.nodeCount).fill(Infinity);
  const heap = new MinHeap(256);
  // Out of the door along 2 * road + 1, or in along 2 * road: either way it meets the street at the road's `from` node.
  const t = time(toDepot ? 2 * road : 2 * road + 1);
  const junction = network.tail[2 * road] ?? 0;
  if (t < Infinity) {
    dist[junction] = t;
    heap.push(t, junction);
  }
  while (heap.length > 0) {
    const k = heap.peekKey();
    const n = heap.pop();
    if (k > (dist[n] ?? Infinity)) {
      continue;
    }
    const startList = toDepot ? network.inStart : network.outStart;
    const list = toDepot ? network.inEdges : network.outEdges;
    for (let i = startList[n] ?? 0; i < (startList[n + 1] ?? 0); i++) {
      const d = list[i] ?? 0;
      const c = time(d);
      if (c === Infinity) {
        continue;
      }
      const m = toDepot ? (network.tail[d] ?? 0) : (network.head[d] ?? 0);
      if (k + c < (dist[m] ?? Infinity)) {
        dist[m] = k + c;
        heap.push(k + c, m);
      }
    }
  }
  return dist;
}
