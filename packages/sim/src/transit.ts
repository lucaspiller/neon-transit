import { MinHeap } from './heap.ts';
import type { RoadNetwork } from './network.ts';
import {
  BOARD_PENALTY,
  BUS_CLIMB_SLOWDOWN,
  BUS_MIN_CLIMB_SHARE,
  BUS_TOP_SPEED,
  DWELL_BASE,
  COVERAGE_GOOD_HEADWAY,
  MAX_STOP_WALK,
  SECONDS_PER_CREDIT,
  WAIT_WEIGHT,
  WALK_SPEED,
  WALK_WEIGHT,
} from './tuning.ts';
import type { Zones } from './zones.ts';

/** A bus stop: a point on one kerb of a street edge, served by buses driving that way. */
export interface StopState {
  readonly id: number;
  /** Street edge it stands on, and how far along it from `from` to `to`, 0 to 1. */
  readonly edge: number;
  readonly t: number;
  /** The kerb, as core's stopSide: 1 right of from → to (directed edge 2e), -1 left (2e+1). */
  readonly side: 1 | -1;
}

/**
 * A bus line. Its route is a round trip: it calls at its stops in order,
 * then runs from the last back to the first, never turning back mid-street.
 */
export interface LineState {
  readonly id: number;
  readonly colour: number;
  /** Stop ids in the order drawn. */
  readonly stops: readonly number[];
  /** Credits per boarding. */
  readonly fare: number;
  readonly path: LinePath;
}

/** Where a line's buses drive: a cycle of directed edges and the stop visits along it. */
export interface LinePath {
  /** Directed edges in order; the last runs into the first. */
  readonly edges: Int32Array;
  /** Per visit: the stop id, the index into `edges` it's on, and metres along that edge. */
  readonly visitStop: Int32Array;
  readonly visitSeg: Int32Array;
  readonly visitAlong: Float64Array;
}

/** Bus state, one typed array per field, indexed by bus slot (slots are compacted on removal). */
export const BUS_FIELDS = {
  /** Never reused; what matches a bus across outputs and what riders hold. */
  id: Int32Array,
  /** Line id. */
  line: Int32Array,
  /** Index into its line's path edges, and metres along that edge. */
  seg: Int32Array,
  along: Float64Array,
  /** The visit it's driving to, or standing at while `dwell` > 0. */
  visit: Int32Array,
  /** Ticks left standing at the stop. */
  dwell: Int32Array,
  /** Ticks left at a signal. */
  hold: Int32Array,
  /** Ticks waited to get onto a full segment. */
  wait: Int32Array,
  /** BusFlag bits. */
  flags: Uint8Array,
  /** Passengers on board. */
  load: Int32Array,
} as const;

export const BusFlag = {
  /** Has waited at the signal at the end of the current segment. */
  signalServed: 1,
  /** Has stopped at `visit` and is pulling away. */
  served: 2,
} as const;

type BusFieldName = keyof typeof BUS_FIELDS;
export type BusArrays = { -readonly [K in BusFieldName]: InstanceType<(typeof BUS_FIELDS)[K]> };
export interface Buses extends BusArrays {
  count: number;
}
export const BUS_FIELD_NAMES = Object.keys(BUS_FIELDS) as BusFieldName[];

export function allocateBuses(capacity: number): Buses {
  const arrays = {} as Record<BusFieldName, unknown>;
  for (const name of BUS_FIELD_NAMES) {
    arrays[name] = new BUS_FIELDS[name](capacity);
  }
  return { count: 0, ...(arrays as BusArrays) };
}

/** A copy with room for `capacity` buses (at least the count). */
export function copyBuses(source: Buses, capacity = source.count): Buses {
  const target = allocateBuses(Math.max(capacity, source.count));
  target.count = source.count;
  for (const name of BUS_FIELD_NAMES) {
    target[name].set(source[name].subarray(0, source.count));
  }
  return target;
}

/** Statistics of the bus network, totals since the game began. */
export interface TransitStats {
  boardings: number;
  /** Trips that went by bus, counted when they set off. */
  busTrips: number;
  /** People who gave up waiting at a stop and walked. */
  stranded: number;
  fareIncome: number;
  runningCosts: number;
  /** Stops and buses bought, less buses sold. */
  capitalSpent: number;
}

/** The player's network and money: everything G3 adds to a snapshot. */
export interface TransitSnapshot {
  readonly stops: readonly StopState[];
  readonly lines: readonly LineState[];
  readonly buses: Buses;
  readonly nextStopId: number;
  readonly nextLineId: number;
  readonly nextBusId: number;
  readonly money: number;
  /** Always false for now: kept in saves for the credit limit that comes later. */
  readonly locked: boolean;
  readonly stats: TransitStats;
}

export function emptyTransit(money: number): TransitSnapshot {
  return {
    stops: [],
    lines: [],
    buses: allocateBuses(0),
    nextStopId: 0,
    nextLineId: 0,
    nextBusId: 0,
    money,
    locked: false,
    stats: {
      boardings: 0,
      busTrips: 0,
      stranded: 0,
      fareIncome: 0,
      runningCosts: 0,
      capitalSpent: 0,
    },
  };
}

// --- Driving ---

/** Free-flow bus speed on a directed edge, m/s: capped, and slower uphill; 0 where cars can't go. */
export function busFreeSpeed(network: RoadNetwork, closed: Uint8Array, d: number): number {
  const car = network.carSpeed[d] ?? 0;
  if (car === 0 || closed[d >> 1] === 1) {
    return 0;
  }
  return Math.min(car, BUS_TOP_SPEED) * climbShare(network, d);
}

/** Share of its speed a bus keeps on a directed edge's climb. */
export function climbShare(network: RoadNetwork, d: number): number {
  const slope = network.slope[d] ?? 0;
  return slope <= 0 ? 1 : Math.max(BUS_MIN_CLIMB_SHARE, 1 - BUS_CLIMB_SLOWDOWN * slope);
}

/** Metres along a directed edge where a stop stands. */
export function stopAlong(network: RoadNetwork, stop: StopState, directed: number): number {
  const length = network.lengthOf(directed);
  return (directed & 1) === 0 ? stop.t * length : (1 - stop.t) * length;
}

/** Street node a stop's passengers walk to and from: the nearer end of its edge. */
export function stopNode(network: RoadNetwork, stop: StopState): number {
  const d = 2 * stop.edge;
  return stop.t < 0.5 ? (network.tail[d] ?? 0) : (network.head[d] ?? 0);
}

/**
 * Plans where a line's buses drive: the quickest round trip through its
 * stops in order at free-flow bus speeds, each called at from its own kerb.
 * Buses never take a street straight back the way they came except at a
 * dead end; they go round the block. Undefined when the stops can't be
 * joined by road.
 */
export function planLinePath(
  network: RoadNetwork,
  closed: Uint8Array,
  stops: readonly StopState[],
): LinePath | undefined {
  const K = stops.length;
  if (K < 2) {
    return undefined;
  }
  const time = (d: number): number => {
    const speed = busFreeSpeed(network, closed, d);
    return speed > 0 ? network.lengthOf(d) / speed : Infinity;
  };
  const dirOf = (k: number): number => {
    const stop = stops[k];
    return stop === undefined ? 0 : stop.side === 1 ? 2 * stop.edge : 2 * stop.edge + 1;
  };
  const alongOf = (k: number): number => {
    const stop = stops[k];
    return stop === undefined ? 0 : stopAlong(network, stop, dirOf(k));
  };
  const edges: number[] = [dirOf(0)];
  const visitSeg = new Int32Array(K);
  const visitAlong = new Float64Array(K);
  visitAlong[0] = alongOf(0);
  for (let k = 0; k < K; k++) {
    const k2 = (k + 1) % K;
    const dA = dirOf(k);
    const dB = dirOf(k2);
    if (time(dA) === Infinity || time(dB) === Infinity) {
      return undefined;
    }
    if (!(dA === dB && alongOf(k2) > alongOf(k) + 0.5)) {
      const between = edgesBetween(network, dA, dB, time);
      if (between === undefined) {
        return undefined;
      }
      edges.push(...between, dB);
    }
    if (k2 !== 0) {
      visitSeg[k2] = edges.length - 1;
      visitAlong[k2] = alongOf(k2);
    }
  }
  // The cycle ends on the first visit's edge: fold it into index 0.
  const last = edges.length - 1;
  if (last > 0 && edges[last] === edges[0]) {
    edges.pop();
    for (let k = 1; k < K; k++) {
      if (visitSeg[k] === last) {
        visitSeg[k] = 0;
      }
    }
  }
  return {
    edges: Int32Array.from(edges),
    visitStop: Int32Array.from(stops, (s) => s.id),
    visitSeg,
    visitAlong,
  };
}

/**
 * Whether a bus may turn from directed edge `from` onto `to` at their
 * shared node: anything but straight back up the same street, unless the
 * node is a dead end where there's no other way on.
 */
export function canTurn(
  network: RoadNetwork,
  from: number,
  to: number,
  time: (d: number) => number,
): boolean {
  if (to !== (from ^ 1)) {
    return true;
  }
  const node = network.head[from] ?? 0;
  for (let i = network.outStart[node] ?? 0; i < (network.outStart[node + 1] ?? 0); i++) {
    const e = network.outEdges[i] ?? 0;
    if (e !== to && time(e) < Infinity) {
      return false;
    }
  }
  return true;
}

/**
 * The quickest run of directed edges from the end of `from` to the start of
 * `to` (neither included), turning only as canTurn allows. Searched over
 * edges, not nodes, so "no U-turn" can depend on how a node was reached.
 */
function edgesBetween(
  network: RoadNetwork,
  from: number,
  to: number,
  time: (d: number) => number,
): number[] | undefined {
  const E = 2 * network.edgeCount;
  // Seconds to the end of each edge; `from` itself costs nothing.
  const dist = new Float64Array(E).fill(Infinity);
  const prev = new Int32Array(E).fill(-1);
  const heap = new MinHeap(256);
  dist[from] = 0;
  heap.push(0, from);
  // Keys come off the heap in order, so the first edge that can turn onto `to` is the quickest.
  let last = -1;
  while (heap.length > 0 && last < 0) {
    const d = heap.peekKey();
    const e = heap.pop();
    if (d > (dist[e] ?? Infinity)) {
      continue;
    }
    const node = network.head[e] ?? 0;
    for (let i = network.outStart[node] ?? 0; i < (network.outStart[node + 1] ?? 0); i++) {
      const f = network.outEdges[i] ?? 0;
      const c = time(f);
      if (c === Infinity || !canTurn(network, e, f, time)) {
        continue;
      }
      if (f === to) {
        last = e;
        break;
      }
      if (d + c < (dist[f] ?? Infinity)) {
        dist[f] = d + c;
        prev[f] = e;
        heap.push(d + c, f);
      }
    }
  }
  if (last < 0) {
    return undefined;
  }
  const out: number[] = [];
  for (let e = last; e !== from; e = prev[e] ?? -1) {
    if (e < 0) {
      return undefined;
    }
    out.push(e);
  }
  return out.reverse();
}

/** Metres from the start of the path to the start of each edge, and the whole length at the end. */
export function pathStarts(network: RoadNetwork, path: LinePath): Float64Array {
  const starts = new Float64Array(path.edges.length + 1);
  for (let i = 0; i < path.edges.length; i++) {
    starts[i + 1] = (starts[i] ?? 0) + network.lengthOf(path.edges[i] ?? 0);
  }
  return starts;
}

/**
 * Seconds from each visit to the next along the path, with `time` giving
 * seconds per whole directed edge.
 */
export function legSeconds(
  network: RoadNetwork,
  path: LinePath,
  time: (d: number) => number,
): Float64Array {
  const K = path.visitStop.length;
  const P = path.edges.length;
  const legs = new Float64Array(K);
  for (let k = 0; k < K; k++) {
    const k2 = (k + 1) % K;
    const fs = path.visitSeg[k] ?? 0;
    const fa = path.visitAlong[k] ?? 0;
    const ts = path.visitSeg[k2] ?? 0;
    const ta = path.visitAlong[k2] ?? 0;
    const part = (seg: number, metres: number): number => {
      const d = path.edges[seg] ?? 0;
      return (time(d) * metres) / network.lengthOf(d);
    };
    if (fs === ts && ta > fa) {
      legs[k] = part(fs, ta - fa);
      continue;
    }
    let total = part(fs, network.lengthOf(path.edges[fs] ?? 0) - fa);
    for (let s = (fs + 1) % P; s !== ts; s = (s + 1) % P) {
      total += time(path.edges[s] ?? 0);
    }
    legs[k] = total + part(ts, ta);
  }
  return legs;
}

// --- Routes ---

/** A line as the router sees it, captured when the route table is built. */
export interface TransitLineInput {
  readonly id: number;
  /** Stop index (into TransitInputs.stopIds) per visit. */
  readonly visits: Int32Array;
  /** Seconds from each visit to the next, dwell included. */
  readonly legs: Float64Array;
  /** Seconds between buses; Infinity with none. */
  readonly headway: number;
  readonly fare: number;
}

export interface TransitInputs {
  readonly stopIds: Int32Array;
  readonly stopNode: Int32Array;
  readonly lines: readonly TransitLineInput[];
}

export const NO_TRANSIT: TransitInputs = {
  stopIds: new Int32Array(0),
  stopNode: new Int32Array(0),
  lines: [],
};

/**
 * Walk → bus (→ change → bus) → walk between zones, frequency based: the
 * wait is half the headway. Stop-level choices are stored per destination
 * zone, so a passenger looks the next step up wherever they are.
 */
export interface TransitTable {
  readonly stops: number;
  readonly stopIds: Int32Array;
  readonly stopNode: Int32Array;
  /** Generalised seconds, origin zone × zones + destination, zone node to zone node; Infinity when there's no bus way. */
  readonly bus: Float32Array;
  /** Same layout: the stop index to walk to, or -1. */
  readonly boardStop: Int32Array;
  /** Destination zone × stops + stop: the best line to board there and the stop index to ride to (-1 for none). */
  readonly rideLine: Int32Array;
  readonly rideAlight: Int32Array;
  /** Same layout, generalised seconds: riding on from the stop, and walking from it. */
  readonly rideCost: Float32Array;
  readonly walkCost: Float32Array;
  /** Next directed edge toward each stop's node: stop × nodes + node. */
  readonly nextToStop: Int32Array;
}

/** Weighted seconds to board a line: the expected wait, the fare and the hassle. */
export function boardCost(line: TransitLineInput): number {
  return WAIT_WEIGHT * (line.headway / 2) + line.fare * SECONDS_PER_CREDIT + BOARD_PENALTY;
}

/**
 * Builds the bus part of the route table. `egress` holds walking seconds
 * from each stop's node to each zone's node (destination × stops + stop).
 */
export function buildTransitTable(
  network: RoadNetwork,
  zones: Zones,
  inputs: TransitInputs,
  egress: Float32Array,
): TransitTable {
  const Z = zones.count;
  const S = inputs.stopIds.length;
  const N = network.nodeCount;
  const bus = new Float32Array(Z * Z).fill(Infinity);
  const boardStop = new Int32Array(Z * Z).fill(-1);
  const rideLine = new Int32Array(Z * S).fill(-1);
  const rideAlight = new Int32Array(Z * S).fill(-1);
  const rideCost = new Float32Array(Z * S).fill(Infinity);
  const walkCost = new Float32Array(Z * S);
  const nextToStop = new Int32Array(S * N).fill(-1);
  const table = {
    stops: S,
    stopIds: inputs.stopIds,
    stopNode: inputs.stopNode,
    bus,
    boardStop,
    rideLine,
    rideAlight,
    rideCost,
    walkCost,
    nextToStop,
  };
  for (let i = 0; i < Z * S; i++) {
    const seconds = egress[i] ?? Infinity;
    walkCost[i] = seconds <= MAX_STOP_WALK ? WALK_WEIGHT * seconds : Infinity;
  }
  if (S === 0) {
    return table;
  }

  // Ride edges into each stop: board at `from`, ride to `to`; CSR by `to`.
  const rides: { from: number; to: number; line: number; cost: number }[] = [];
  for (const line of inputs.lines) {
    if (line.headway === Infinity) {
      continue;
    }
    const K = line.visits.length;
    const board = boardCost(line);
    for (let k = 0; k < K; k++) {
      let ride = 0;
      for (let step = 1; step < K; step++) {
        const m = (k + step) % K;
        ride += line.legs[(m - 1 + K) % K] ?? 0;
        const from = line.visits[k] ?? 0;
        const to = line.visits[m] ?? 0;
        if (from !== to) {
          rides.push({ from, to, line: line.id, cost: board + ride });
        }
      }
    }
  }
  // Deterministic order: by target, then as built.
  const inStart = new Int32Array(S + 1);
  for (const r of rides) {
    inStart[r.to + 1] = (inStart[r.to + 1] ?? 0) + 1;
  }
  for (let s = 0; s < S; s++) {
    inStart[s + 1] = (inStart[s + 1] ?? 0) + (inStart[s] ?? 0);
  }
  const fill = inStart.slice(0, S);
  const inRide = new Int32Array(rides.length);
  rides.forEach((r, i) => {
    inRide[fill[r.to] ?? 0] = i;
    fill[r.to] = (fill[r.to] ?? 0) + 1;
  });

  // Walking from each zone's node to each stop: one tree per stop.
  const access = new Float64Array(S * Z);
  const dist = new Float64Array(N);
  const heap = new MinHeap(N);
  for (let s = 0; s < S; s++) {
    walkTowards(network, inputs.stopNode[s] ?? 0, dist, nextToStop, s * N, heap);
    for (let z = 0; z < Z; z++) {
      access[s * Z + z] = WALK_WEIGHT * (dist[zones.node[z] ?? 0] ?? Infinity);
    }
  }
  // Per origin zone: the stops in walking reach.
  const near: Int32Array[] = [];
  for (let z = 0; z < Z; z++) {
    const list: number[] = [];
    for (let s = 0; s < S; s++) {
      if ((access[s * Z + z] ?? Infinity) <= WALK_WEIGHT * MAX_STOP_WALK) {
        list.push(s);
      }
    }
    near.push(Int32Array.from(list));
  }

  // Per destination zone: cost on from every stop (Dijkstra over stops, backwards).
  const T = new Float64Array(S);
  const stopHeap = new MinHeap(S);
  for (let dz = 0; dz < Z; dz++) {
    const row = dz * S;
    stopHeap.clear();
    for (let s = 0; s < S; s++) {
      T[s] = walkCost[row + s] ?? Infinity;
      if (T[s] !== Infinity) {
        stopHeap.push(T[s] ?? Infinity, s);
      }
    }
    while (stopHeap.length > 0) {
      const key = stopHeap.peekKey();
      const s = stopHeap.pop();
      if (key > (T[s] ?? Infinity)) {
        continue;
      }
      for (let i = inStart[s] ?? 0; i < (inStart[s + 1] ?? 0); i++) {
        const r = rides[inRide[i] ?? 0];
        if (r === undefined) {
          continue;
        }
        const c = r.cost + key;
        if (c < (rideCost[row + r.from] ?? Infinity)) {
          rideCost[row + r.from] = c;
          rideLine[row + r.from] = r.line;
          rideAlight[row + r.from] = s;
          if (c < (T[r.from] ?? Infinity)) {
            T[r.from] = c;
            stopHeap.push(c, r.from);
          }
        }
      }
    }
  }

  for (let oz = 0; oz < Z; oz++) {
    const stops = near[oz] ?? new Int32Array(0);
    for (let dz = 0; dz < Z; dz++) {
      if (oz === dz) {
        continue;
      }
      let best = Infinity;
      let bestStop = -1;
      for (const s of stops) {
        const c = (access[s * Z + oz] ?? Infinity) + (rideCost[dz * S + s] ?? Infinity);
        if (c < best) {
          best = c;
          bestStop = s;
        }
      }
      bus[oz * Z + dz] = best;
      boardStop[oz * Z + dz] = bestStop;
    }
  }
  return table;
}

/** Dijkstra backwards over walking times: next[offset + v] is the edge v takes toward the target. */
function walkTowards(
  network: RoadNetwork,
  target: number,
  dist: Float64Array,
  next: Int32Array,
  offset: number,
  heap: MinHeap,
): void {
  dist.fill(Infinity);
  dist[target] = 0;
  heap.clear();
  heap.push(0, target);
  while (heap.length > 0) {
    const d = heap.peekKey();
    const u = heap.pop();
    if (d > (dist[u] ?? Infinity)) {
      continue;
    }
    for (let i = network.inStart[u] ?? 0; i < (network.inStart[u + 1] ?? 0); i++) {
      const e = network.inEdges[i] ?? 0;
      const v = network.tail[e] ?? 0;
      const nd = d + (network.walkTime[e] ?? Infinity);
      if (nd < (dist[v] ?? Infinity)) {
        dist[v] = nd;
        next[offset + v] = e;
        heap.push(nd, v);
      }
    }
  }
}

/** Seconds a bus spends at each stop in the router's eyes. */
export const PLANNED_DWELL = DWELL_BASE * 3;

/**
 * How well each zone-grid cell (row by row from the south) is served, 0 to
 * 1: the best stop in walking reach of its centre, by how near it is times
 * how often a bus calls (fully at COVERAGE_GOOD_HEADWAY or better). A stop no
 * running line calls at serves nothing. As the crow flies, so a little kind
 * across rivers.
 */
export function coverageGrid(
  cols: number,
  cellSize: number,
  stops: readonly { readonly id: number; readonly x: number; readonly y: number }[],
  lines: readonly { readonly stops: readonly number[]; readonly headway: number }[],
  out: Float32Array = new Float32Array(cols * cols),
): Float32Array {
  out.fill(0);
  const service = new Map<number, number>();
  for (const line of lines) {
    const value = Number.isFinite(line.headway)
      ? Math.min(1, COVERAGE_GOOD_HEADWAY / Math.max(line.headway, 1))
      : 0;
    for (const id of line.stops) {
      service.set(id, Math.max(service.get(id) ?? 0, value));
    }
  }
  const reach = MAX_STOP_WALK * WALK_SPEED;
  for (const stop of stops) {
    const served = service.get(stop.id) ?? 0;
    if (served <= 0) {
      continue;
    }
    // Only the cells whose centres could be in reach.
    const i0 = Math.max(0, Math.floor((stop.x - reach) / cellSize));
    const i1 = Math.min(cols - 1, Math.floor((stop.x + reach) / cellSize));
    const j0 = Math.max(0, Math.floor((stop.y - reach) / cellSize));
    const j1 = Math.min(cols - 1, Math.floor((stop.y + reach) / cellSize));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot((i + 0.5) * cellSize - stop.x, (j + 0.5) * cellSize - stop.y);
        const value = Math.max(0, 1 - d / reach) * served;
        const c = j * cols + i;
        if (value > (out[c] ?? 0)) {
          out[c] = value;
        }
      }
    }
  }
  return out;
}
