import { gameMinutes, StreetKind } from '@neon-transit/core';
import { Mode, Phase } from './citizens.ts';
import type { Command } from './commands.ts';
import { firstDrive } from './router.ts';
import type { Simulation } from './simulation.ts';

/** How a trip went in the end. */
export const TripWay = {
  walk: 0,
  drive: 1,
  /** Boarded a bus at least once. */
  bus: 2,
  /** Chose the bus, then walked all the way (walking on from the stop, giving up there, or the bus way gone). */
  busWalked: 3,
} as const;
export type TripWay = (typeof TripWay)[keyof typeof TripWay];

/** One trip, as `TripLog` saw it. */
export interface TripRecord {
  readonly citizen: number;
  /** Tick it set off. */
  readonly start: number;
  /** Straight line, lot to lot, metres. */
  readonly distance: number;
  readonly originZone: number;
  readonly destZone: number;
  /** An Activity: what it's for. */
  readonly purpose: number;
  /** Whether the route table had a bus way for it when it set off. */
  readonly served: boolean;
  way: TripWay;
  /** Buses boarded: 2 or more is a change. */
  rides: number;
}

/**
 * Watches a simulation tick by tick and keeps every trip that sets off:
 * how far it goes and how it went (walk, car, bus, or chose the bus and
 * walked). Call `step` instead of `sim.step`. For tests and `yarn ridership`.
 */
export class TripLog {
  readonly sim: Simulation;
  readonly trips: TripRecord[] = [];
  private readonly current: Int32Array;
  private readonly started: Int32Array;
  /** Per citizen, the bus they were last seen on this trip. */
  private readonly bus: Int32Array;

  constructor(sim: Simulation) {
    this.sim = sim;
    const ctz = sim.people;
    this.current = new Int32Array(ctz.count).fill(-1);
    this.started = Int32Array.from(ctz.tripStart);
    this.bus = new Int32Array(ctz.count).fill(-1);
  }

  step(): void {
    const sim = this.sim;
    sim.step();
    const ctz = sim.people;
    const zones = sim.zones;
    const table = sim.routeTable;
    const Z = zones.count;
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c] ?? Phase.at;
      if (phase === Phase.at) {
        this.current[c] = -1;
        continue;
      }
      const start = ctz.tripStart[c] ?? 0;
      if (this.current[c] === -1 || start !== this.started[c]) {
        this.started[c] = start;
        const from = ctz.lot[c] ?? 0;
        const to = ctz.dest[c] ?? 0;
        const oz = zones.lotZone[from] ?? 0;
        const dz = zones.lotZone[to] ?? 0;
        this.current[c] = this.trips.length;
        this.bus[c] = -1;
        this.trips.push({
          citizen: c,
          start,
          distance: Math.hypot(
            (zones.lotX[from] ?? 0) - (zones.lotX[to] ?? 0),
            (zones.lotY[from] ?? 0) - (zones.lotY[to] ?? 0),
          ),
          originZone: oz,
          destZone: dz,
          purpose: ctz.purpose[c] ?? 0,
          served: (table.transit.boardStop[oz * Z + dz] ?? -1) >= 0,
          way: TripWay.walk,
          rides: 0,
        });
      }
      const trip = this.trips[this.current[c] ?? 0];
      if (trip === undefined) {
        continue;
      }
      if (phase === Phase.ride && ctz.bus[c] !== this.bus[c]) {
        this.bus[c] = ctz.bus[c] ?? -1;
        trip.rides++;
      }
      if (trip.way === TripWay.bus) {
        continue;
      }
      const mode = ctz.mode[c] ?? Mode.walk;
      trip.way =
        phase === Phase.ride
          ? TripWay.bus
          : mode === Mode.drive
            ? TripWay.drive
            : mode === Mode.bus || trip.way === TripWay.busWalked
              ? TripWay.busWalked
              : TripWay.walk;
    }
  }

  runUntil(tick: number, each?: () => void): void {
    while (this.sim.tick < tick) {
      this.step();
      each?.();
    }
  }
}

/** Options for `corridorLine`. */
export interface CorridorLineOptions {
  /** Metres between stops along the way. */
  readonly spacing?: number;
  /** Game minutes between buses. */
  readonly headway?: number;
  readonly buses?: number;
}

/**
 * The commands for a bus line both ways along the drive the route table
 * gives from zone `from` to zone `to`: a stop every `spacing` metres on the
 * kerb going each way, a depot at the first, buses, and a headway. The
 * stops are 0 to n - 1 out and n to 2n - 1 back, in calling order.
 */
export function corridorLine(
  sim: Simulation,
  from: number,
  to: number,
  options: CorridorLineOptions = {},
): Command[] {
  const spacing = options.spacing ?? 350;
  const net = sim.network;
  const table = sim.routeTable;
  const target = sim.zones.node[to] ?? 0;
  let node = sim.zones.node[from] ?? 0;
  const spots: { x: number; y: number; d: number }[] = [];
  let length = 0;
  let next = 0;
  const D = 2 * net.edgeCount;
  let d = -1;
  for (let i = 0; i < 1000 && node !== target; i++) {
    d = d < 0 ? firstDrive(table, net, to, node) : (table.nextAfter[to * D + d] ?? -1);
    if (d < 0) {
      break;
    }
    const l = net.lengthOf(d);
    if (length + l / 2 >= next && l > 30) {
      const a = net.tail[d] ?? 0;
      const b = net.head[d] ?? 0;
      spots.push({ x: (net.x(a) + net.x(b)) / 2, y: (net.y(a) + net.y(b)) / 2, d });
      next = length + l / 2 + spacing;
    }
    length += l;
    node = net.head[d] ?? 0;
  }
  // Side 1 is the kerb of a street's from → to direction.
  const out = (d: number): 1 | -1 => ((d & 1) === 0 ? 1 : -1);
  const commands: Command[] = spots.map(({ x, y, d }) => ({
    type: 'placeStop',
    x,
    y,
    side: out(d),
  }));
  for (const { x, y, d } of [...spots].reverse()) {
    commands.push({ type: 'placeStop', x, y, side: out(d) === 1 ? -1 : 1 });
  }
  const first = spots[0] ?? { x: 0, y: 0 };
  commands.push(
    { type: 'placeDepot', x: first.x, y: first.y },
    { type: 'buyBuses', depot: 0, count: options.buses ?? 40 },
    { type: 'createLine', stops: Array.from({ length: 2 * spots.length }, (_, i) => i) },
    { type: 'setLineHeadway', line: 0, headway: gameMinutes(options.headway ?? 10) },
  );
  return commands;
}

/**
 * The zones at the west and east ends of a map, about halfway down it: on
 * the corridor map, the avenue's ends. Where a line "along the map" runs.
 */
export function mapEnds(sim: Simulation): { west: number; east: number } {
  const zones = sim.zones;
  const net = sim.network;
  let midY = 0;
  for (let z = 0; z < zones.count; z++) {
    midY += net.y(zones.node[z] ?? 0) / zones.count;
  }
  let west = 0;
  let east = 0;
  const score = (z: number, sign: number): number => {
    const n = zones.node[z] ?? 0;
    return sign * net.x(n) + 0.5 * Math.abs(net.y(n) - midY);
  };
  for (let z = 1; z < zones.count; z++) {
    if (score(z, 1) < score(west, 1)) {
      west = z;
    }
    if (score(z, -1) < score(east, -1)) {
      east = z;
    }
  }
  return { west, east };
}

/**
 * The busiest pair of zones people commute between that are `min` to `max`
 * metres apart (zone node to zone node), with how many commute there.
 */
export function busiestCommute(
  sim: Simulation,
  min = 1500,
  max = 3000,
): { from: number; to: number; commuters: number } {
  const zones = sim.zones;
  const net = sim.network;
  const ctz = sim.people;
  const Z = zones.count;
  const counts = new Map<number, number>();
  for (let c = 0; c < ctz.count; c++) {
    const work = ctz.work[c] ?? -1;
    if (work < 0) {
      continue;
    }
    const oz = zones.lotZone[ctz.home[c] ?? 0] ?? 0;
    const dz = zones.lotZone[work] ?? 0;
    const a = zones.node[oz] ?? 0;
    const b = zones.node[dz] ?? 0;
    const d = Math.hypot(net.x(a) - net.x(b), net.y(a) - net.y(b));
    if (d >= min && d <= max) {
      counts.set(oz * Z + dz, (counts.get(oz * Z + dz) ?? 0) + 1);
    }
  }
  let best = { from: 0, to: 0, commuters: 0 };
  for (const [pair, n] of counts) {
    if (n > best.commuters) {
      best = { from: Math.floor(pair / Z), to: pair % Z, commuters: n };
    }
  }
  return best;
}

/** Options for `corridorTram`. */
export interface CorridorTramOptions {
  /** Game minutes between trams. */
  readonly headway?: number;
  readonly trams?: number;
  /** Metres between stops along the boulevard. */
  readonly spacing?: number;
  /** Stops, depots and lines placed before it: its own ids follow on. */
  readonly after?: { readonly stops: number; readonly depots: number; readonly lines: number };
}

/**
 * The commands for a tram line on the corridor map: both ways along the
 * boulevard on its own track, turning at each end round the block with the
 * south street, a stop every `spacing` metres each way, and a tram depot
 * beside the first.
 */
export function corridorTram(sim: Simulation, options: CorridorTramOptions = {}): Command[] {
  const net = sim.network;
  const edges = sim.city.edges;
  const after = options.after ?? { stops: 0, depots: 0, lines: 0 };
  const node = (x: number, y: number): number => {
    for (let n = 0; n < net.nodeCount; n++) {
      if (Math.abs(net.x(n) - x) < 1 && Math.abs(net.y(n) - y) < 1) {
        return n;
      }
    }
    throw new Error(`no node at ${String(x)}, ${String(y)}`);
  };
  // One leg of the loop: the street from a to b, and which way along it that is.
  interface Leg {
    road: number;
    forward: boolean;
  }
  const leg = (ax: number, ay: number, bx: number, by: number): Leg => {
    const a = node(ax, ay);
    const b = node(bx, by);
    for (let e = 0; e < edges.from.length; e++) {
      if (edges.from[e] === a && edges.to[e] === b) {
        return { road: e, forward: true };
      }
      if (edges.from[e] === b && edges.to[e] === a) {
        return { road: e, forward: false };
      }
    }
    throw new Error(`no street from ${String(ax)}, ${String(ay)} to ${String(bx)}, ${String(by)}`);
  };
  const cols = Array.from({ length: 17 }, (_, i) => 100 + 150 * i);
  const [south, boulevard] = [400, 550];
  const west = cols[0] ?? 0;
  const west2 = cols[1] ?? 0;
  const east = cols[16] ?? 0;
  const east2 = cols[15] ?? 0;
  const legs: Leg[] = [];
  // East along the boulevard from the second cross street, round the east block, back west, round the west block.
  for (let c = 1; c < 16; c++) {
    legs.push(leg(cols[c] ?? 0, boulevard, cols[c + 1] ?? 0, boulevard));
  }
  legs.push(
    leg(east, boulevard, east, south),
    leg(east, south, east2, south),
    leg(east2, south, east2, boulevard),
  );
  for (let c = 15; c > 0; c--) {
    legs.push(leg(cols[c] ?? 0, boulevard, cols[c - 1] ?? 0, boulevard));
  }
  legs.push(
    leg(west, boulevard, west, south),
    leg(west, south, west2, south),
    leg(west2, south, west2, boulevard),
  );
  // Road Lab's lanes from the right-hand kerb: forward ones in the right half. On a boulevard the
  // tram slots are the middle two; on a street, the one lane each way.
  const lane = ({ road, forward }: Leg): number => {
    const blvd = edges.kind[road] === StreetKind.boulevard;
    return blvd ? (forward ? 3 : 2) : forward ? 1 : 0;
  };
  const commands: Command[] = [];
  for (const [i, a] of legs.entries()) {
    const b = legs[(i + 1) % legs.length] ?? a;
    commands.push({
      type: 'linkTrack',
      from: { road: a.road, lane: lane(a), t: a.forward ? 1 : 0 },
      to: { road: b.road, lane: lane(b), t: b.forward ? 0 : 1 },
    });
  }
  // Stops along the boulevard, mid-block, east then west: on the blocks trams run both ways.
  const spacing = options.spacing ?? 350;
  const blocks = Math.max(1, Math.round(spacing / 150));
  const xs: number[] = [];
  for (let c = 1; c < 15; c += blocks) {
    xs.push(((cols[c] ?? 0) + (cols[c + 1] ?? 0)) / 2);
  }
  const outbound = (x: number): Leg => leg(x - 75, boulevard, x + 75, boulevard);
  for (const x of xs) {
    commands.push({ type: 'placeStop', x, y: boulevard, side: outbound(x).forward ? 1 : -1 });
  }
  for (const x of [...xs].reverse()) {
    commands.push({ type: 'placeStop', x, y: boulevard, side: outbound(x).forward ? -1 : 1 });
  }
  const first = xs[0] ?? 0;
  commands.push(
    { type: 'placeDepot', x: first, y: boulevard + 32, mode: 'tram' },
    { type: 'buyBuses', depot: after.depots, count: options.trams ?? 20 },
    {
      type: 'createLine',
      stops: Array.from({ length: 2 * xs.length }, (_, i) => after.stops + i),
      mode: 'tram',
    },
    { type: 'setLineHeadway', line: after.lines, headway: gameMinutes(options.headway ?? 10) },
  );
  return commands;
}
