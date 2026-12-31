import { LANE_CHANGE, stopDirected } from '@neon-transit/core';
import { MinHeap } from './heap.ts';
import type { RoadNetwork } from './network.ts';
import {
  BOARD_PENALTY,
  BUS_CLIMB_SLOWDOWN,
  BUS_MIN_CLIMB_SHARE,
  BUS_TOP_SPEED,
  DWELL_BASE,
  DEFAULT_PROFILE,
  COVERAGE_GOOD_HEADWAY,
  MAX_CHANGE_DISTANCE,
  MAX_STOP_WALK,
  SECONDS_PER_CREDIT,
  WAIT_WEIGHT,
  WALK_SPEED,
  WALK_WEIGHT,
} from './tuning.ts';
import type { VehicleMode } from './commands.ts';
import type { ShedRect } from './depots.ts';
import type { TrackState } from './tram-track.ts';
import type { WalkTrees } from './walk-routes.ts';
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
  /** Home depot id: where its buses come from. -1 with none (no new buses go out). */
  readonly depot: number;
  /** Base headway, real seconds between buses, before the service profile stretches it. */
  readonly headway: number;
  /** This line's own headway per period (ServicePeriod order, 0 for none), or null to follow the profile. */
  readonly periods: readonly [number, number, number, number] | null;
  /** The tick the home depot may next send a bus out. */
  readonly nextDispatch: number;
  /** 'tram' for a tram line, run on laid track from a tram depot; a bus line otherwise. */
  readonly mode?: VehicleMode;
}

/**
 * A bus depot: a lot taken over as a garage. Its vehicles come and go along `road`, the access
 * road from the street to the shed's door (see depot-junction.ts).
 */
export interface DepotState {
  readonly id: number;
  /** The lot it was placed at: the one nearest the cursor. */
  readonly lot: number;
  /** Every lot it takes, `lot` first. */
  readonly lots: readonly number[];
  /** Its shed, worked out when it was placed. */
  readonly shed: ShedRect;
  /** The access road's street edge: directed 2 * road runs into the depot, 2 * road + 1 out of it. */
  readonly road: number;
  /** Vehicles it can hold, out or in: what fits in its shed. */
  readonly spaces: number;
  /** 'tram' for a tram depot, whose vehicles are trams; a bus depot otherwise. */
  readonly mode?: VehicleMode;
}

/** Where a bus is in its day. */
export const BusMode = {
  /** Parked at its depot: a spare, being serviced. Not on the road. */
  depot: 0,
  /** Driving from its depot to join its line, along its trip. */
  out: 1,
  /** Going round its line. */
  line: 2,
  /** Driving back to its depot, along its trip. */
  back: 3,
} as const;
export type BusMode = (typeof BusMode)[keyof typeof BusMode];

/**
 * A bus off its line: the directed edges it drives (the first from where it
 * set off). Driving back, it parks `endAlong` metres into the last edge, at
 * the depot's gate; driving out, it joins its line on entering the last
 * edge, which is the line's path edge `seg`.
 */
export interface BusTrip {
  readonly bus: number;
  readonly edges: Int32Array;
  readonly endAlong: number;
  /** Out: the line path segment it joins at. Back: -1. */
  readonly seg: number;
  /** A tram's: per edge, the Road Lab lane of the track it runs on. */
  readonly track?: Int16Array;
}

/** Periods of the service day, in the order profile factors and line periods list them. */
export const ServicePeriod = { peak: 0, day: 1, evening: 2, night: 3 } as const;
export type ServicePeriod = (typeof ServicePeriod)[keyof typeof ServicePeriod];
export const SERVICE_PERIOD_NAMES = ['peak', 'day', 'evening', 'night'] as const;

/** Where a line's buses drive: a cycle of directed edges and the stop visits along it. */
export interface LinePath {
  /** Directed edges in order; the last runs into the first. */
  readonly edges: Int32Array;
  /** Per visit: the stop id, the index into `edges` it's on, and metres along that edge. */
  readonly visitStop: Int32Array;
  readonly visitSeg: Int32Array;
  readonly visitAlong: Float64Array;
  /** A tram line's: per edge, the Road Lab lane of the track it runs on (see tram-track.ts). */
  readonly track?: Int16Array;
}

/** Bus state, one typed array per field, indexed by bus slot (slots are compacted on removal). */
export const BUS_FIELDS = {
  /** Never reused; what matches a bus across outputs and what riders hold. */
  id: Int32Array,
  /** Line id; -1 in the depot. */
  line: Int32Array,
  /** The depot that owns it. */
  depot: Int32Array,
  /** A BusMode. */
  mode: Uint8Array,
  /** 1 fresh from servicing, wearing down towards 0 with distance. */
  condition: Float32Array,
  /** On its line: index into the line's path edges; out or back: into its trip's. Then metres along that edge. */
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
  /** In traffic (see traffic.ts): m/s, lane rank, the rank it's moving to and how far over, the rank it came off the last street by. */
  speed: Float32Array,
  lane: Int8Array,
  laneTo: Int8Array,
  shift: Float32Array,
  fromLane: Int8Array,
  /** The directed edge + 1 those lane fields are for; anything else (a fresh bus, a jump) and traffic places it anew. */
  laneOn: Int32Array,
  /** People who got on since midnight, and since it was bought. */
  boardedToday: Int32Array,
  boarded: Int32Array,
} as const;

export const BusFlag = {
  /** Has waited at the signal at the end of the current segment. */
  signalServed: 1,
  /** Has stopped at `visit` and is pulling away. */
  served: 2,
  /** Not needed on its line: goes in at the line's stop nearest the depot. */
  release: 4,
  /** Worn past URGENT_CONDITION: goes in from the next stop. */
  urgent: 8,
  /** Parked after coming in worn: counts as serviced once back to full. */
  servicing: 16,
  /** Sent in by the player: not a spare until serviced back to full. */
  held: 32,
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
    // A field added since the save was made starts at 0.
    const from = source[name] as BusArrays[typeof name] | undefined;
    if (from !== undefined) {
      target[name].set(from.subarray(0, source.count));
    }
  }
  return target;
}

/** Statistics of the bus network, totals since the game began. */
export interface TransitStats {
  boardings: number;
  /** Trips that went by bus, counted at their first boarding. */
  busTrips: number;
  /** People who gave up waiting at a stop and walked. */
  stranded: number;
  fareIncome: number;
  runningCosts: number;
  /** Stops, depots and buses bought, less buses sold. */
  capitalSpent: number;
  /** Bus-seconds driven between a depot and a line, empty. */
  emptySeconds: number;
  /** Buses that came in worn and were serviced back to full. */
  serviced: number;
}

/** A line's takings and costs over some span. Costs are its buses' running costs out on the road. */
export interface LineDay {
  boardings: number;
  fares: number;
  costs: number;
}

/** A line's books: since midnight, the whole of yesterday, and since it opened. */
export interface LineLedger {
  readonly line: number;
  today: LineDay;
  yesterday: LineDay;
  readonly total: LineDay;
}

/** People who gave up waiting at a stop, since midnight and yesterday. */
export interface StopGaveUp {
  readonly stop: number;
  today: number;
  yesterday: number;
}

/** The player's network and money: everything G3 adds to a snapshot. */
export interface TransitSnapshot {
  readonly stops: readonly StopState[];
  readonly lines: readonly LineState[];
  readonly depots: readonly DepotState[];
  readonly buses: Buses;
  /** Trips of buses driving out to or back from their lines. */
  readonly trips: readonly BusTrip[];
  /** Tram track laid; missing in saves from before trams. */
  readonly track?: TrackState;
  /** Per period (ServicePeriod order): the factor base headways are stretched by, 0 for no service. */
  readonly profile: readonly [number, number, number, number];
  /** Per line, by line id order; missing in saves made before they were kept. */
  readonly ledgers?: readonly LineLedger[];
  readonly gaveUp?: readonly StopGaveUp[];
  readonly nextStopId: number;
  readonly nextLineId: number;
  readonly nextDepotId: number;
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
    depots: [],
    buses: allocateBuses(0),
    trips: [],
    profile: [...DEFAULT_PROFILE],
    nextStopId: 0,
    nextLineId: 0,
    nextDepotId: 0,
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
      emptySeconds: 0,
      serviced: 0,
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

/** Metres into a directed edge's lane (see lanes.ts) where a stop stands. */
export function stopAlong(network: RoadNetwork, stop: RouteStop, directed: number): number {
  return network.lanes.alongOf(directed, stop.t);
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
  const time = busTime(network, closed);
  const dirOf = (k: number): number => {
    const stop = stops[k];
    return stop === undefined ? 0 : stopDirected(stop.edge, stop.side);
  };
  const edges: number[] = [dirOf(0)];
  const visitSeg = new Int32Array(K);
  const visitAlong = new Float64Array(K);
  for (let k = 0; k < K; k++) {
    const a = stops[k];
    const b = stops[(k + 1) % K];
    const leg = a === undefined || b === undefined ? undefined : routeLeg(network, time, a, b);
    if (leg === undefined) {
      return undefined;
    }
    edges.push(...leg);
    if (k + 1 < K && b !== undefined) {
      visitSeg[k + 1] = edges.length - 1;
      visitAlong[k + 1] = stopAlong(network, b, dirOf(k + 1));
    }
  }
  visitAlong[0] = stops[0] === undefined ? 0 : stopAlong(network, stops[0], dirOf(0));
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
export function edgesBetween(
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

/** A stop as the planner needs it: where on which street, and which kerb. */
export interface RouteStop {
  readonly edge: number;
  readonly t: number;
  readonly side: 1 | -1;
}

/** Directed edges and their lanes, as LineView has them (2 lanes per edge). */
export interface PlannedRoute {
  readonly edges: Int32Array;
  readonly lanes: Float32Array;
}

/** A line being drawn, planned as the buses would drive it once it's made. */
export interface DraftRoute {
  /** From the first stop through the placed ones, ending on the last one's street. */
  readonly route: PlannedRoute;
  /** From there to the stop under the cursor; undefined without one. */
  readonly pending: PlannedRoute | undefined;
  /** From the last stop (the cursor's when there is one) back to the first, closing the loop. */
  readonly closing: PlannedRoute | undefined;
}

/**
 * Plans the leg between two stops: the directed edges after a's street up
 * to and including b's, by the same rules as planLinePath (no U-turns but
 * at dead ends). Empty when b is further along a's kerb; undefined when
 * there's no way. `time` is seconds per directed edge (busTime).
 */
export function routeLeg(
  network: RoadNetwork,
  time: (d: number) => number,
  a: RouteStop,
  b: RouteStop,
): Int32Array | undefined {
  const dA = stopDirected(a.edge, a.side);
  const dB = stopDirected(b.edge, b.side);
  if (time(dA) === Infinity || time(dB) === Infinity) {
    return undefined;
  }
  if (dA === dB && stopAlong(network, b, dB) > stopAlong(network, a, dA) + 0.5) {
    return new Int32Array(0);
  }
  const between = edgesBetween(network, dA, dB, time);
  return between === undefined ? undefined : Int32Array.from([...between, dB]);
}

/** Seconds per directed edge for buses at free flow: Infinity where they can't go. */
export function busTime(network: RoadNetwork, closed: Uint8Array): (d: number) => number {
  return (d) => {
    const speed = busFreeSpeed(network, closed, d);
    return speed > 0 ? network.lengthOf(d) / speed : Infinity;
  };
}

/**
 * The route of a line being drawn, from legs (routeLeg) the caller may
 * cache: `legs[k]` runs from stop k to k + 1 of `stops`, which ends with
 * the stop under the cursor when `hovering`. Lanes come from busLanes over
 * the whole loop, so a turn between pieces gets its lane. Undefined while
 * any leg has no way. `_kinds` is unused: the lanes come from the
 * network's Road Lab layout.
 */
export function draftRoute(
  network: RoadNetwork,
  _kinds: ArrayLike<number>,
  stops: readonly RouteStop[],
  legs: readonly (Int32Array | undefined)[],
  closingLeg: Int32Array | undefined,
  hovering: boolean,
): DraftRoute | undefined {
  const first = stops[0];
  if (first === undefined || legs.some((l) => l === undefined)) {
    return undefined;
  }
  const edges: number[] = [stopDirected(first.edge, first.side)];
  const visitSeg: number[] = [0];
  const visitAlong: number[] = [0];
  for (let k = 0; k < legs.length; k++) {
    edges.push(...(legs[k] ?? []));
    const stop = stops[k + 1];
    const d = edges[edges.length - 1] ?? 0;
    visitSeg.push(edges.length - 1);
    visitAlong.push(stop === undefined ? 0 : stopAlong(network, stop, d));
  }
  const openEnd = edges.length;
  const routeEnd = hovering ? (visitSeg[visitSeg.length - 2] ?? 0) + 1 : openEnd;
  // The closing leg ends on the first stop's street, already edges[0].
  const closing = closingLeg === undefined ? [] : Array.from(closingLeg.subarray(0, -1));
  edges.push(...closing);
  const lanes = busLanes(network, {
    edges: Int32Array.from(edges),
    visitStop: Int32Array.from(visitSeg, (_, k) => k),
    visitSeg: Int32Array.from(visitSeg),
    visitAlong: Float64Array.from(visitAlong),
  });
  const piece = (from: number, to: number): PlannedRoute => ({
    edges: Int32Array.from(edges.slice(from, to)),
    lanes: lanes.slice(2 * from, 2 * to),
  });
  return {
    route: piece(0, routeEnd),
    pending: hovering ? piece(routeEnd, openEnd) : undefined,
    closing: closingLeg === undefined ? undefined : piece(openEnd, edges.length),
  };
}

/**
 * Where a line's buses drive across each street, 2 values per path edge:
 * metres right of the centre line entering it and leaving it (see core's
 * laneAt for in between), on Road Lab's lanes. Buses keep to the kerb lane,
 * where the stops are, and leave a street by the lane link nearest the
 * kerb onto the next (the inside lane before a left turn on a street with
 * more lanes), unless they call at a stop in that last stretch; they are
 * back at the kerb on the next street.
 */
export function busLanes(network: RoadNetwork, path: LinePath): Float32Array {
  const lanes = network.lanes;
  const P = path.edges.length;
  const out = new Float32Array(2 * P);
  // Path edges with a stop call in their lane-change stretch.
  const callsLate = new Uint8Array(P);
  for (let k = 0; k < path.visitSeg.length; k++) {
    const seg = path.visitSeg[k] ?? 0;
    const length = lanes.laneLength(path.edges[seg] ?? 0);
    if ((path.visitAlong[k] ?? 0) > length - LANE_CHANGE) {
      callsLate[seg] = 1;
    }
  }
  for (let i = 0; i < P; i++) {
    const d = path.edges[i] ?? 0;
    const next = path.edges[(i + 1) % P] ?? 0;
    const kerb = lanes.kerb(d);
    out[2 * i] = kerb;
    out[2 * i + 1] = kerb;
    if (callsLate[i] === 1) {
      continue;
    }
    const links = lanes.links(d, next);
    let rank = -1;
    for (let k = 0; k < links.length; k += 2) {
      rank = Math.max(rank, links[k] ?? 0);
    }
    if (rank < 0 && next === (d ^ 1)) {
      // Straight back at a dead end: from the inside lane.
      rank = 0;
    }
    if (rank >= 0) {
      out[2 * i + 1] = lanes.right(d, rank);
    }
  }
  return out;
}

/**
 * Metres along a line's path from the start of its first lane to the start
 * of each edge's lane, connectors through the junctions included, and the
 * whole loop at the end. A bus is `starts[seg] + along` in.
 */
export function pathStarts(
  network: RoadNetwork,
  path: LinePath,
  lanes: ArrayLike<number> = busLanes(network, path),
): Float64Array {
  const P = path.edges.length;
  const starts = new Float64Array(P + 1);
  for (let i = 0; i < P; i++) {
    const d = path.edges[i] ?? 0;
    const j = (i + 1) % P;
    const connector = network.lanes.connector(
      d,
      lanes[2 * i + 1] ?? 0,
      path.edges[j] ?? 0,
      lanes[2 * j] ?? 0,
    );
    starts[i + 1] = (starts[i] ?? 0) + network.lanes.laneLength(d) + connector.length;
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
    // The share of an edge's time for metres of its lane.
    const part = (seg: number, metres: number): number => {
      const d = path.edges[seg] ?? 0;
      const lane = network.lanes.laneLength(d);
      return lane > 0 ? (time(d) * metres) / lane : 0;
    };
    if (fs === ts && ta > fa) {
      legs[k] = part(fs, ta - fa);
      continue;
    }
    let total = part(fs, network.lanes.laneLength(path.edges[fs] ?? 0) - fa);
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
  /** Where each stop stands, metres: what decides which stops are near enough to change between. */
  readonly stopX: Float64Array;
  readonly stopY: Float64Array;
  readonly lines: readonly TransitLineInput[];
}

/**
 * TransitInputs as a save keeps them, with each line's round trip, so a loaded game routes and
 * runs its lines exactly as before: the live buses have moved on since they were taken. Per-line
 * numbers are typed arrays, so a line with no service keeps its Infinity headway.
 */
export interface SavedTransitInputs {
  readonly stopIds: Int32Array;
  readonly stopNode: Int32Array;
  readonly stopX: Float64Array;
  readonly stopY: Float64Array;
  readonly lineIds: Int32Array;
  readonly visits: readonly Int32Array[];
  readonly legs: readonly Float64Array[];
  readonly headways: Float64Array;
  readonly roundTrips: Float64Array;
  readonly fares: Float64Array;
}

export const NO_TRANSIT: TransitInputs = {
  stopIds: new Int32Array(0),
  stopNode: new Int32Array(0),
  stopX: new Float64Array(0),
  stopY: new Float64Array(0),
  lines: [],
};

/**
 * Walk → bus (→ change → bus) → walk between zones, frequency based: the
 * wait is half the headway. A change is at the stop got off at, or a walk
 * to another stop within MAX_CHANGE_DISTANCE. Stop-level choices are
 * stored per destination zone, so a passenger looks the next step up
 * wherever they are.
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
  /**
   * Same layout: off a bus at the stop, the stop index to walk to and board
   * its rideLine at (-1 for none), and the generalised seconds of that walk
   * and riding on from there.
   */
  readonly changeStop: Int32Array;
  readonly changeCost: Float32Array;
  /** Per stop, the walking tree toward its node (see walk-routes.ts). */
  readonly nextToStop: readonly Int32Array[];
  /** The lines it was built from, for splitting a journey's cost into its parts (see journeyBreakdown). */
  readonly lines: readonly TransitLineInput[];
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
  walking: WalkTrees,
  zones: Zones,
  inputs: TransitInputs,
  egress: Float32Array,
): TransitTable {
  const Z = zones.count;
  const S = inputs.stopIds.length;
  const bus = new Float32Array(Z * Z).fill(Infinity);
  const boardStop = new Int32Array(Z * Z).fill(-1);
  const rideLine = new Int32Array(Z * S).fill(-1);
  const rideAlight = new Int32Array(Z * S).fill(-1);
  const rideCost = new Float32Array(Z * S).fill(Infinity);
  const walkCost = new Float32Array(Z * S);
  const changeStop = new Int32Array(Z * S).fill(-1);
  const changeCost = new Float32Array(Z * S).fill(Infinity);
  const nextToStop: Int32Array[] = [];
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
    changeStop,
    changeCost,
    nextToStop,
    lines: inputs.lines,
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

  // Walking from each zone's node to each stop: one tree per stop. The
  // same trees price the changes: walks from a stop near this one (in a
  // straight line) to it, before boarding here. CSR by the stop walked to.
  const access = new Float64Array(S * Z);
  const changeStart = new Int32Array(S + 1);
  const changeFrom: number[] = [];
  const changeWalk: number[] = [];
  for (let s = 0; s < S; s++) {
    const tree = walking.tree(inputs.stopNode[s] ?? 0);
    nextToStop.push(tree.next);
    for (let z = 0; z < Z; z++) {
      access[s * Z + z] = WALK_WEIGHT * (tree.dist[zones.node[z] ?? 0] ?? Infinity);
    }
    const x = inputs.stopX[s] ?? 0;
    const y = inputs.stopY[s] ?? 0;
    for (let s2 = 0; s2 < S; s2++) {
      if (
        s2 === s ||
        Math.hypot((inputs.stopX[s2] ?? 0) - x, (inputs.stopY[s2] ?? 0) - y) > MAX_CHANGE_DISTANCE
      ) {
        continue;
      }
      const seconds = tree.dist[inputs.stopNode[s2] ?? 0] ?? Infinity;
      if (seconds <= MAX_STOP_WALK) {
        changeFrom.push(s2);
        changeWalk.push(WALK_WEIGHT * seconds);
      }
    }
    changeStart[s + 1] = changeFrom.length;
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
        if (c >= (rideCost[row + r.from] ?? Infinity)) {
          continue;
        }
        rideCost[row + r.from] = c;
        rideLine[row + r.from] = r.line;
        rideAlight[row + r.from] = s;
        if (c < (T[r.from] ?? Infinity)) {
          T[r.from] = c;
          stopHeap.push(c, r.from);
        }
        // Got off at a nearby stop: walk here and board. Never 2 walks in
        // a row, as this always ends in boarding.
        for (let j = changeStart[r.from] ?? 0; j < (changeStart[r.from + 1] ?? 0); j++) {
          const s2 = changeFrom[j] ?? 0;
          const cc = (changeWalk[j] ?? Infinity) + c;
          if (cc < (changeCost[row + s2] ?? Infinity)) {
            changeCost[row + s2] = cc;
            changeStop[row + s2] = r.from;
            if (cc < (T[s2] ?? Infinity)) {
              T[s2] = cc;
              stopHeap.push(cc, s2);
            }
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
