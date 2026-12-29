import type { City, Hasher, StreetKind } from '@neon-transit/core';
import {
  SECONDS_PER_TICK,
  STREET_WIDTH,
  stopDirected,
  TICKS_PER_HOUR,
  TICKS_PER_SECOND,
} from '@neon-transit/core';
import type { Citizens } from './citizens.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import type { Command } from './commands.ts';
import type { RoadNetwork } from './network.ts';
import type { RouteTable } from './router.ts';
import type {
  Buses,
  LinePath,
  LineState,
  StopState,
  TransitInputs,
  TransitLineInput,
  TransitSnapshot,
  TransitStats,
} from './transit.ts';
import {
  BUS_FIELD_NAMES,
  BusFlag,
  busFreeSpeed,
  climbShare,
  copyBuses,
  legSeconds,
  busLanes,
  pathStarts,
  planLinePath,
  PLANNED_DWELL,
  stopAlong,
  stopNode,
} from './transit.ts';
import {
  BUS_CAPACITY,
  BUS_CAR_EQUIVALENT,
  BUS_COST,
  BUS_HOURLY_COST,
  BUS_RESALE,
  BUS_HOLD_MAX,
  BUS_HOLD_SHARE,
  BUS_TOP_SPEED,
  DEFAULT_FARE,
  DWELL_BASE,
  DWELL_PER_PASSENGER,
  FLEET_LIMIT,
  LINE_COLOURS,
  MAX_FARE,
  MAX_STOP_WAIT,
  SIGNAL_DELAY,
  STOP_COST,
  STOP_SNAP,
  STUCK_PUSH,
} from './tuning.ts';
import type { Zones } from './zones.ts';

/** What the bus network needs from the simulation it lives in. */
export interface TransitHost {
  readonly city: City;
  readonly network: RoadNetwork;
  readonly zones: Zones;
  readonly citizens: Citizens;
  /** Per directed edge: vehicles on it, in cars. Buses add BUS_CAR_EQUIVALENT. */
  readonly load: Int32Array;
  readonly closed: Uint8Array;
  readonly tick: number;
  readonly routes: RouteTable;
  /** Current car speed on a directed edge for its load, m/s. */
  carSpeedOn(d: number): number;
  /**
   * Where a vehicle is drawn `along` metres into d's lane, come off `from`
   * (see StreetLanes.place): offsets are metres right of travel.
   */
  place(
    from: number,
    leave: number,
    d: number,
    enter: number,
    exit: number,
    along: number,
  ): VehiclePlace;
  /** Wake a citizen at a tick (they're also woken early only if rescheduled). */
  schedule(c: number, tick: number): void;
  /** Send a citizen walking from a street node to their destination. */
  walkOn(c: number, node: number): void;
}

export interface VehiclePlace {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
}

/** A stop as the views draw it. */
export interface StopView {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly edge: number;
  readonly t: number;
  /** The kerb: 1 right of the edge's from → to, -1 left (see stopSide). */
  readonly side: 1 | -1;
  /** The directed edge buses calling here drive: 2·edge on the right kerb, 2·edge+1 on the left. */
  readonly dir: number;
  /** Where the stop stands on the pavement, metres; x, y is on the centre line. */
  readonly kerbX: number;
  readonly kerbY: number;
}

/** A line as the views draw it. */
export interface LineView {
  readonly id: number;
  /** 0xRRGGBB. */
  readonly colour: number;
  readonly stops: readonly number[];
  readonly fare: number;
  readonly buses: number;
  /** Seconds between buses at the last route rebuild; Infinity with none. */
  readonly headway: number;
  /** Seconds for one bus to go round, at the last route rebuild. */
  readonly roundTrip: number;
  /** The street centre line the buses drive, as x, y, z triples, closed back to the start. */
  readonly points: Float32Array;
  /** Directed edges in order (2e runs from → to); the last runs into the first. */
  readonly edges: Int32Array;
  /**
   * Per edge of `edges`, metres right of the centre line the buses drive
   * entering and leaving it (core's laneAt for in between): the kerb lane,
   * the inner one before a left turn on a 2-lane street.
   */
  readonly lanes: Float32Array;
}

/** The player's network as plain data; `version` changes whenever any of it does. */
export interface TransitView {
  readonly version: number;
  readonly stops: readonly StopView[];
  readonly lines: readonly LineView[];
  /** The colour the next line made will get, for drawing it before it exists. */
  readonly nextLineColour: number;
}

export interface Economy {
  readonly money: number;
  /** Always false: kept for the credit limit that comes later (none for now). */
  readonly locked: boolean;
  readonly stats: Readonly<TransitStats>;
}

const seconds = (s: number): number => Math.max(1, Math.round(s * TICKS_PER_SECOND));
/** Stops on one street closer than this are refused. */
const MIN_STOP_GAP = 25;
/** Metres past the carriageway's edge a stop stands: the same pavement line people wait on. */
const KERB_OFFSET = 1;

/**
 * The player's stops, lines and buses, the passengers on them and the
 * money. Lives inside a Simulation, which owns the citizens and the roads.
 */
export class BusNetwork {
  private readonly host: TransitHost;
  private stops: StopState[];
  private lines: LineState[];
  private buses: Buses;
  private nextStopId: number;
  private nextLineId: number;
  private nextBusId: number;
  private moneyNow: number;
  /** No credit limit for now, so never locked; a save made while locked loads unlocked. */
  private readonly lockedNow = false;
  private readonly statsNow: TransitStats;
  /** Waiting citizens per stop id, by (start of wait, citizen). Rebuilt from citizens on load. */
  private readonly queues = new Map<number, number[]>();
  /** Riders per bus id, by citizen. Rebuilt from citizens on load. */
  private readonly riders = new Map<number, number[]>();
  /** Per line: metres to the start of each path edge, and its lanes (busLanes). */
  private readonly paths = new Map<number, { starts: Float64Array; lanes: Float32Array }>();
  private headways = new Map<number, { headway: number; roundTrip: number }>();
  private notices: string[] = [];
  private version = 1;
  private view: TransitView | undefined;

  constructor(host: TransitHost, snapshot: TransitSnapshot) {
    this.host = host;
    this.stops = snapshot.stops.map((s) => ({ ...s }));
    this.lines = snapshot.lines.map((l) => ({ ...l, stops: [...l.stops] }));
    this.buses = copyBuses(snapshot.buses, Math.max(8, snapshot.buses.count));
    this.nextStopId = snapshot.nextStopId;
    this.nextLineId = snapshot.nextLineId;
    this.nextBusId = snapshot.nextBusId;
    this.moneyNow = snapshot.money;
    this.statsNow = { ...snapshot.stats };
    // Calls in metres into each lane: a save from before Road Lab's lanes had them along the street.
    this.lines = this.lines.map((line) => {
      const { path } = line;
      const visitAlong = Float64Array.from(path.visitStop, (id, k) => {
        const stop = this.stopById(id);
        const d = path.edges[path.visitSeg[k] ?? 0] ?? 0;
        return stop === undefined ? (path.visitAlong[k] ?? 0) : stopAlong(host.network, stop, d);
      });
      return { ...line, path: { ...path, visitAlong } };
    });
    for (const line of this.lines) {
      this.paths.set(line.id, this.pathInfo(line.path));
    }
    const ctz = host.citizens;
    for (let c = 0; c < ctz.count; c++) {
      if (ctz.phase[c] === Phase.wait) {
        this.enqueue(c, ctz.stop[c] ?? -1);
      } else if (ctz.phase[c] === Phase.ride) {
        insertSorted(this.listFor(this.riders, ctz.bus[c] ?? -1), c, () => 0);
      }
    }
    // Buses are on the roads: count them into the load.
    const b = this.buses;
    for (let i = 0; i < b.count; i++) {
      const path = this.lineById(b.line[i] ?? -1)?.path;
      const d = path?.edges[b.seg[i] ?? 0];
      if (d !== undefined) {
        host.load[d] = (host.load[d] ?? 0) + BUS_CAR_EQUIVALENT;
      }
    }
    // A line from a version 4 save went there and back past both kerbs: plan it as a round trip.
    for (const line of [...this.lines]) {
      if (!this.callsFromKerbs(line) && !this.reroute(line, line.stops)) {
        this.removeLine(line.id);
      }
    }
  }

  /** Whether a line's path calls at each of its stops once, in order, driving past its kerb. */
  private callsFromKerbs(line: LineState): boolean {
    const { visitStop, visitSeg, edges } = line.path;
    return (
      visitStop.length === line.stops.length &&
      line.stops.every((id, k) => {
        const stop = this.stopById(id);
        return (
          stop !== undefined &&
          visitStop[k] === id &&
          edges[visitSeg[k] ?? 0] === stopDirected(stop.edge, stop.side)
        );
      })
    );
  }

  private pathInfo(path: LinePath): { starts: Float64Array; lanes: Float32Array } {
    const net = this.host.network;
    const lanes = busLanes(net, path);
    return { starts: pathStarts(net, path, lanes), lanes };
  }

  get money(): number {
    return this.moneyNow;
  }

  get busCount(): number {
    return this.buses.count;
  }

  get stats(): Readonly<TransitStats> {
    return this.statsNow;
  }

  economy(): Economy {
    return { money: this.moneyNow, locked: this.lockedNow, stats: { ...this.statsNow } };
  }

  /** Notices since the last call, for the player: refused commands and the like. */
  drainNotices(): string[] {
    const out = this.notices;
    this.notices = [];
    return out;
  }

  // --- Commands ---

  /** Applies a command; returns whether the network changed (the route table must be rebuilt). */
  apply(command: Command): boolean {
    switch (command.type) {
      case 'closeStreet':
        this.replanAll();
        return true;
      case 'placeStop':
        return this.placeStop(command.x, command.y, command.side);
      case 'removeStop':
        return this.removeStop(command.stop);
      case 'createLine':
        return this.createLine(command.stops);
      case 'editLine':
        return this.editLine(command.line, command.stops);
      case 'removeLine':
        return this.removeLine(command.line);
      case 'setLineBuses':
        return this.setLineBuses(command.line, command.count);
      case 'setLineFare':
        return this.setLineFare(command.line, command.fare);
    }
  }

  private placeStop(x: number, y: number, side: 1 | -1): boolean {
    const net = this.host.network;
    let best = -1;
    let bestD = Infinity;
    let bestT = 0;
    for (let e = 0; e < net.edgeCount; e++) {
      if ((net.carSpeed[2 * e] ?? 0) === 0) {
        continue;
      }
      const a = net.tail[2 * e] ?? 0;
      const b = net.head[2 * e] ?? 0;
      const ax = net.x(a);
      const ay = net.y(a);
      const dx = net.x(b) - ax;
      const dy = net.y(b) - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / l2, 0), 1) : 0;
      const d = Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
      if (d < bestD) {
        bestD = d;
        best = e;
        bestT = t;
      }
    }
    if (best < 0 || bestD > STOP_SNAP) {
      return this.refuse('No street there for a stop');
    }
    const length = net.length[best] ?? 1;
    // Keep clear of the junctions where the edge is long enough to.
    const margin = Math.min(0.4, 10 / length);
    const t = Math.min(Math.max(bestT, margin), 1 - margin);
    for (const s of this.stops) {
      // The other kerb is free: a stop each way at the same spot is how a line comes back.
      if (s.edge === best && s.side === side && Math.abs(s.t - t) * length < MIN_STOP_GAP) {
        return this.refuse('Too close to another stop');
      }
    }
    if (!this.spend(STOP_COST)) {
      return false;
    }
    this.stops.push({ id: this.nextStopId++, edge: best, t, side });
    this.changed();
    return true;
  }

  private removeStop(id: number): boolean {
    if (!this.stops.some((s) => s.id === id)) {
      return this.refuse(`No stop ${String(id)}`);
    }
    this.stops = this.stops.filter((s) => s.id !== id);
    for (const line of [...this.lines]) {
      if (!line.stops.includes(id)) {
        continue;
      }
      const rest = withoutRepeats(line.stops.filter((s) => s !== id));
      if (rest.length < 2 || !this.reroute(line, rest)) {
        this.removeLine(line.id);
      }
    }
    this.revalidate();
    this.changed();
    return true;
  }

  private createLine(stopIds: readonly number[]): boolean {
    const path = this.plan(stopIds);
    if (path === undefined) {
      return false;
    }
    const id = this.nextLineId++;
    const colour = LINE_COLOURS[id % LINE_COLOURS.length] ?? 0xffffff;
    const line: LineState = {
      id,
      colour,
      stops: withoutRepeats(stopIds),
      fare: DEFAULT_FARE,
      path,
    };
    this.lines.push(line);
    this.paths.set(id, this.pathInfo(path));
    this.changed();
    return true;
  }

  private editLine(id: number, stopIds: readonly number[]): boolean {
    const line = this.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    if (!this.reroute(line, stopIds)) {
      return false;
    }
    this.revalidate();
    this.changed();
    return true;
  }

  /** New stops for a line: its buses start again spread along the new path. */
  private reroute(line: LineState, stopIds: readonly number[]): boolean {
    const path = this.plan(stopIds);
    if (path === undefined) {
      return false;
    }
    const count = this.busesOn(line.id).length;
    this.dropBuses(line.id, count, false);
    const updated: LineState = { ...line, stops: withoutRepeats(stopIds), path };
    this.lines = this.lines.map((l) => (l.id === line.id ? updated : l));
    this.paths.set(line.id, this.pathInfo(path));
    this.addBuses(updated, count, false);
    return true;
  }

  private removeLine(id: number): boolean {
    if (this.lineById(id) === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    this.dropBuses(id, this.busesOn(id).length, true);
    this.lines = this.lines.filter((l) => l.id !== id);
    this.paths.delete(id);
    this.revalidate();
    this.changed();
    return true;
  }

  private setLineBuses(id: number, wanted: number): boolean {
    const line = this.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    const count = Math.max(0, Math.floor(wanted));
    const have = this.busesOn(id).length;
    if (count > have) {
      const room = FLEET_LIMIT - this.buses.count;
      if (room <= 0) {
        return this.refuse(`The depot holds ${String(FLEET_LIMIT)} buses`);
      }
      this.addBuses(line, Math.min(count - have, room), true);
    } else if (count < have) {
      this.dropBuses(id, have - count, true);
    } else {
      return false;
    }
    this.changed();
    return true;
  }

  private setLineFare(id: number, fare: number): boolean {
    const line = this.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    const clamped = Math.min(Math.max(Math.round(fare * 2) / 2, 0), MAX_FARE);
    this.lines = this.lines.map((l) => (l.id === id ? { ...l, fare: clamped } : l));
    this.changed();
    return true;
  }

  /** Plans a path through stop ids, refusing with a notice when it can't. */
  private plan(stopIds: readonly number[]): LinePath | undefined {
    const ids = withoutRepeats(stopIds);
    const stops: StopState[] = [];
    for (const id of ids) {
      const stop = this.stops.find((s) => s.id === id);
      if (stop === undefined) {
        this.refuse(`No stop ${String(id)}`);
        return undefined;
      }
      stops.push(stop);
    }
    if (stops.length < 2) {
      this.refuse('A line needs 2 stops');
      return undefined;
    }
    const path = planLinePath(this.host.network, this.host.closed, stops);
    if (path === undefined) {
      this.refuse("Those stops can't be joined by road");
    }
    return path;
  }

  /** After streets close or open: lines take the best way round, or keep theirs if there's none. */
  private replanAll(): void {
    for (const line of [...this.lines]) {
      const stops = line.stops
        .map((id) => this.stops.find((s) => s.id === id))
        .filter((s): s is StopState => s !== undefined);
      const path = planLinePath(this.host.network, this.host.closed, stops);
      if (path !== undefined && !samePath(path, line.path)) {
        this.reroute(line, line.stops);
      }
    }
    this.changed();
  }

  private refuse(message: string): false {
    this.notices.push(message);
    return false;
  }

  /** No credit limit yet: money may go as negative as building takes it. */
  private spend(cost: number): boolean {
    this.moneyNow -= cost;
    this.statsNow.capitalSpent += cost;
    return true;
  }

  private changed(): void {
    this.version++;
    this.view = undefined;
  }

  // --- Buses ---

  private busesOn(line: number): number[] {
    const slots: number[] = [];
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.line[i] === line) {
        slots.push(i);
      }
    }
    return slots;
  }

  /** New buses go to the stops furthest from the line's other buses, so they start spread out. */
  private addBuses(line: LineState, count: number, buy: boolean): void {
    const net = this.host.network;
    const { path } = line;
    const starts = this.paths.get(line.id)?.starts ?? pathStarts(net, path);
    const total = starts[path.edges.length] ?? 1;
    const K = path.visitStop.length;
    // On the loop: a bus on the connector into the first edge is near its end.
    const taken = this.busesOn(line.id).map((i) => {
      const pos = (starts[this.buses.seg[i] ?? 0] ?? 0) + (this.buses.along[i] ?? 0);
      return pos < 0 ? pos + total : pos;
    });
    for (let n = 0; n < count; n++) {
      if (buy && !this.spend(BUS_COST)) {
        return;
      }
      let bestVisit = 0;
      let bestGap = -1;
      for (let k = 0; k < K; k++) {
        const pos = (starts[path.visitSeg[k] ?? 0] ?? 0) + (path.visitAlong[k] ?? 0);
        let gap = Infinity;
        for (const other of taken) {
          const d = Math.abs(pos - other);
          gap = Math.min(gap, d, total - d);
        }
        if (gap > bestGap + 1e-6) {
          bestGap = gap;
          bestVisit = k;
        }
      }
      const seg = path.visitSeg[bestVisit] ?? 0;
      const along = path.visitAlong[bestVisit] ?? 0;
      taken.push((starts[seg] ?? 0) + along);
      const i = this.growBuses();
      const b = this.buses;
      b.id[i] = this.nextBusId++;
      b.line[i] = line.id;
      b.seg[i] = seg;
      b.along[i] = along;
      b.visit[i] = bestVisit;
      b.dwell[i] = 0;
      b.hold[i] = 0;
      b.wait[i] = 0;
      b.flags[i] = 0;
      b.load[i] = 0;
      const d = path.edges[seg] ?? 0;
      this.host.load[d] = (this.host.load[d] ?? 0) + BUS_CAR_EQUIVALENT;
    }
  }

  /** Takes the line's newest buses off the road; their riders step off and walk on. */
  private dropBuses(line: number, count: number, sell: boolean): void {
    const slots = this.busesOn(line).sort(
      (a, b) => (this.buses.id[b] ?? 0) - (this.buses.id[a] ?? 0),
    );
    const gone = new Set(slots.slice(0, count));
    if (gone.size === 0) {
      return;
    }
    const path = this.lineById(line)?.path;
    const net = this.host.network;
    for (const i of gone) {
      const id = this.buses.id[i] ?? -1;
      const d = path?.edges[this.buses.seg[i] ?? 0] ?? 0;
      this.host.load[d] = (this.host.load[d] ?? 0) - BUS_CAR_EQUIVALENT;
      const near =
        (this.buses.along[i] ?? 0) < net.lanes.laneLength(d) / 2
          ? (net.tail[d] ?? 0)
          : (net.head[d] ?? 0);
      for (const c of this.riders.get(id) ?? []) {
        this.host.walkOn(c, near);
      }
      this.riders.delete(id);
      if (sell) {
        this.moneyNow += BUS_COST * BUS_RESALE;
        this.statsNow.capitalSpent -= BUS_COST * BUS_RESALE;
      }
    }
    // Compact, keeping order.
    const b = this.buses;
    let w = 0;
    for (let r = 0; r < b.count; r++) {
      if (gone.has(r)) {
        continue;
      }
      if (w !== r) {
        for (const name of BUS_FIELD_NAMES) {
          b[name][w] = b[name][r] ?? 0;
        }
      }
      w++;
    }
    b.count = w;
  }

  private growBuses(): number {
    if (this.buses.count === this.buses.id.length) {
      this.buses = copyBuses(this.buses, Math.max(8, this.buses.count * 2));
    }
    return this.buses.count++;
  }

  /** Steps every bus one tick, and charges their running costs. */
  step(): void {
    const b = this.buses;
    for (let i = 0; i < b.count; i++) {
      this.stepBus(i);
    }
    if (b.count > 0) {
      const cost = (b.count * BUS_HOURLY_COST) / TICKS_PER_HOUR;
      this.moneyNow -= cost;
      this.statsNow.runningCosts += cost;
    }
  }

  private stepBus(i: number): void {
    const b = this.buses;
    const host = this.host;
    const net = host.network;
    const line = this.lineById(b.line[i] ?? -1);
    if (line === undefined) {
      return;
    }
    const { path } = line;
    const dwell = b.dwell[i] ?? 0;
    if (dwell > 0) {
      b.dwell[i] = dwell - 1;
      return;
    }
    const hold = b.hold[i] ?? 0;
    if (hold > 0) {
      b.hold[i] = hold - 1;
      return;
    }
    const P = path.edges.length;
    const seg = b.seg[i] ?? 0;
    const d = path.edges[seg] ?? 0;
    const length = net.lanes.laneLength(d);
    let along = b.along[i] ?? 0;
    const v = b.visit[i] ?? 0;
    const due = (b.flags[i] ?? 0) & BusFlag.served ? false : (path.visitSeg[v] ?? -1) === seg;
    if (due && along >= (path.visitAlong[v] ?? 0)) {
      this.atStop(i, line);
      return;
    }
    if (along < length) {
      const speed = Math.min(host.carSpeedOn(d), BUS_TOP_SPEED) * climbShare(net, d);
      along += speed * SECONDS_PER_TICK;
      const stopAt = path.visitAlong[v] ?? 0;
      if (due && along >= stopAt) {
        b.along[i] = stopAt;
        this.atStop(i, line);
        return;
      }
      if (along < length) {
        b.along[i] = along;
        return;
      }
      b.along[i] = length;
      const at = net.head[d] ?? 0;
      const flags = b.flags[i] ?? 0;
      if (net.signal[at] === 1 && (flags & BusFlag.signalServed) === 0) {
        b.flags[i] = flags | BusFlag.signalServed;
        b.hold[i] = Math.round(SIGNAL_DELAY * TICKS_PER_SECOND);
        return;
      }
    }
    const nextSeg = (seg + 1) % P;
    const next = path.edges[nextSeg] ?? 0;
    if ((host.load[next] ?? 0) >= (net.capacity[next] ?? 0) && next !== d) {
      const waited = (b.wait[i] ?? 0) + 1;
      b.wait[i] = waited;
      if (waited % seconds(STUCK_PUSH) !== 0) {
        return;
      }
    }
    host.load[d] = (host.load[d] ?? 0) - BUS_CAR_EQUIVALENT;
    host.load[next] = (host.load[next] ?? 0) + BUS_CAR_EQUIVALENT;
    b.seg[i] = nextSeg;
    // Through the junction first: the connector's metres count down to the next lane's start.
    const lanes = this.paths.get(line.id)?.lanes;
    b.along[i] = -net.lanes.connector(
      d,
      lanes?.[2 * seg + 1] ?? net.lanes.kerb(d),
      next,
      lanes?.[2 * nextSeg] ?? net.lanes.kerb(next),
    ).length;
    b.wait[i] = 0;
    // A new segment: the signal at its end is ahead, and the stop just served is behind.
    b.flags[i] = (b.flags[i] ?? 0) & ~(BusFlag.signalServed | BusFlag.served);
  }

  /** At a stop: riders for it get off, waiting passengers for the line get on, then the doors take time. */
  private atStop(i: number, line: LineState): void {
    const b = this.buses;
    const host = this.host;
    const ctz = host.citizens;
    const { path } = line;
    const K = path.visitStop.length;
    const v = b.visit[i] ?? 0;
    const stopId = path.visitStop[v] ?? -1;
    const busId = b.id[i] ?? -1;
    let moved = 0;
    const onBoard = this.riders.get(busId) ?? [];
    const staying: number[] = [];
    for (const c of onBoard) {
      if (ctz.alight[c] === stopId) {
        moved++;
        this.alight(c, stopId);
      } else {
        staying.push(c);
      }
    }
    const queue = this.queues.get(stopId) ?? [];
    const left: number[] = [];
    for (const c of queue) {
      if (ctz.line[c] === line.id && staying.length < BUS_CAPACITY) {
        moved++;
        ctz.phase[c] = Phase.ride;
        ctz.bus[c] = busId;
        ctz.wake[c] = -1;
        insertSorted(staying, c, () => 0);
        this.moneyNow += line.fare;
        this.statsNow.fareIncome += line.fare;
        this.statsNow.boardings++;
      } else {
        left.push(c);
      }
    }
    this.setList(this.queues, stopId, left);
    this.setList(this.riders, busId, staying);
    b.load[i] = staying.length;
    const doors = moved > 0 ? DWELL_BASE + DWELL_PER_PASSENGER * moved : 0;
    const dwell = Math.max(doors, this.holdFor(i, line));
    b.dwell[i] = dwell > 0 ? seconds(dwell) : 0;
    b.visit[i] = (v + 1) % K;
    // `served` holds the next visit off until the bus leaves this segment,
    // unless it's further along this same one.
    const sameSegAhead =
      path.visitSeg[(v + 1) % K] === path.visitSeg[v] &&
      (path.visitAlong[(v + 1) % K] ?? 0) > (path.visitAlong[v] ?? 0);
    const flags = b.flags[i] ?? 0;
    b.flags[i] = sameSegAhead ? flags & ~BusFlag.served : flags | BusFlag.served;
  }

  /**
   * Seconds bus i should hold at a stop to even out its line: enough to drop
   * back towards an even spacing behind the bus ahead, at a typical bus
   * speed, capped. From positions only, so a reloaded save holds the same.
   */
  private holdFor(i: number, line: LineState): number {
    const b = this.buses;
    const starts = this.paths.get(line.id)?.starts;
    if (starts === undefined) {
      return 0;
    }
    const total = starts[line.path.edges.length] ?? 0;
    const at = (j: number): number => (starts[b.seg[j] ?? 0] ?? 0) + (b.along[j] ?? 0);
    const here = at(i);
    let ahead = Infinity;
    let count = 0;
    for (let j = 0; j < b.count; j++) {
      if (b.line[j] !== line.id) {
        continue;
      }
      count++;
      if (j !== i) {
        const gap = (((at(j) - here) % total) + total) % total;
        // A bus level with this one counts as ahead only if it came first.
        ahead = Math.min(ahead, gap > 0 || j < i ? gap : total);
      }
    }
    if (count < 2 || total <= 0) {
      return 0;
    }
    const short = BUS_HOLD_SHARE * (total / count) - ahead;
    return short > 0 ? Math.min(short / (0.6 * BUS_TOP_SPEED), BUS_HOLD_MAX) : 0;
  }

  /** Off the bus at a stop: change to another line if the route table says so, else walk on. */
  private alight(c: number, stopId: number): void {
    const host = this.host;
    const ctz = host.citizens;
    const node = this.stopNodeOf(stopId);
    ctz.bus[c] = -1;
    ctz.node[c] = node;
    if (!this.waitAt(c, stopId)) {
      host.walkOn(c, node);
    }
  }

  // --- Passengers ---

  /** The route table's stop index for a stop id, or -1. */
  private tableIndex(stopId: number): number {
    const ids = this.host.routes.transit.stopIds;
    for (let s = 0; s < ids.length; s++) {
      if (ids[s] === stopId) {
        return s;
      }
    }
    return -1;
  }

  /**
   * A citizen at a street node choosing the bus: walk to the stop the route
   * table picked. Returns false when there's no bus way (any more).
   */
  startWalkToStop(c: number): boolean {
    const host = this.host;
    const ctz = host.citizens;
    const T = host.routes.transit;
    const oz = host.zones.lotZone[ctz.lot[c] ?? 0] ?? 0;
    const dz = host.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    const s = T.boardStop[oz * host.zones.count + dz] ?? -1;
    if (s < 0) {
      return false;
    }
    ctz.stop[c] = T.stopIds[s] ?? -1;
    ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.toStop;
    this.statsNow.busTrips++;
    return true;
  }

  /**
   * Next edge for someone walking to their stop from a node, -1 once
   * they're there (they start waiting), or -2 when the stop is gone (they
   * walk to their destination instead).
   */
  nextTowardStop(c: number, at: number): number {
    const host = this.host;
    const ctz = host.citizens;
    const stopId = ctz.stop[c] ?? -1;
    const s = this.tableIndex(stopId);
    if (s < 0) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toStop;
      return -2;
    }
    const T = host.routes.transit;
    if (at === T.stopNode[s]) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toStop;
      ctz.node[c] = at;
      return this.waitAt(c, stopId) ? -1 : -2;
    }
    const next = T.nextToStop[s * host.network.nodeCount + at] ?? -1;
    if (next < 0) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toStop;
      return -2;
    }
    return next;
  }

  /** Starts waiting at a stop for the line the route table says to board; false if riding on doesn't beat walking. */
  private waitAt(c: number, stopId: number): boolean {
    const host = this.host;
    const ctz = host.citizens;
    const T = host.routes.transit;
    const s = this.tableIndex(stopId);
    if (s < 0) {
      return false;
    }
    const dz = host.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    const row = dz * T.stops + s;
    const line = T.rideLine[row] ?? -1;
    const alight = T.rideAlight[row] ?? -1;
    if (
      line < 0 ||
      alight < 0 ||
      (T.rideCost[row] ?? Infinity) >= (T.walkCost[row] ?? Infinity) ||
      !this.serves(line, stopId)
    ) {
      return false;
    }
    ctz.phase[c] = Phase.wait;
    ctz.edge[c] = -1;
    ctz.stop[c] = stopId;
    ctz.line[c] = line;
    ctz.alight[c] = T.stopIds[alight] ?? -1;
    ctz.legStart[c] = host.tick;
    this.enqueue(c, stopId);
    host.schedule(c, host.tick + seconds(MAX_STOP_WAIT));
    return true;
  }

  /** Woken at a stop: waited too long, so walk. */
  giveUpWaiting(c: number): void {
    const ctz = this.host.citizens;
    const stopId = ctz.stop[c] ?? -1;
    const queue = this.queues.get(stopId);
    if (queue !== undefined) {
      this.setList(
        this.queues,
        stopId,
        queue.filter((x) => x !== c),
      );
    }
    this.statsNow.stranded++;
    this.host.walkOn(c, ctz.node[c] ?? 0);
  }

  private serves(line: number, stopId: number): boolean {
    return this.lineById(line)?.path.visitStop.includes(stopId) ?? false;
  }

  /** After the network changes: waiting passengers whose line no longer calls walk; riders bound for a dropped stop get off at the next one. */
  private revalidate(): void {
    const ctz = this.host.citizens;
    for (const [stopId, queue] of [...this.queues]) {
      const keep: number[] = [];
      for (const c of queue) {
        if (this.serves(ctz.line[c] ?? -1, stopId)) {
          keep.push(c);
        } else {
          this.host.walkOn(c, ctz.node[c] ?? 0);
        }
      }
      this.setList(this.queues, stopId, keep);
    }
    const b = this.buses;
    for (let i = 0; i < b.count; i++) {
      const path = this.lineById(b.line[i] ?? -1)?.path;
      if (path === undefined) {
        continue;
      }
      const nextStop = path.visitStop[b.visit[i] ?? 0] ?? -1;
      for (const c of this.riders.get(b.id[i] ?? -1) ?? []) {
        if (!path.visitStop.includes(ctz.alight[c] ?? -1)) {
          ctz.alight[c] = nextStop;
        }
      }
    }
  }

  private enqueue(c: number, stopId: number): void {
    const ctz = this.host.citizens;
    insertSorted(
      this.listFor(this.queues, stopId),
      c,
      (a, z) => (ctz.legStart[a] ?? 0) - (ctz.legStart[z] ?? 0),
    );
  }

  private listFor(map: Map<number, number[]>, key: number): number[] {
    let list = map.get(key);
    if (list === undefined) {
      list = [];
      map.set(key, list);
    }
    return list;
  }

  private setList(map: Map<number, number[]>, key: number, list: number[]): void {
    if (list.length === 0) {
      map.delete(key);
    } else {
      map.set(key, list);
    }
  }

  private lineById(id: number): LineState | undefined {
    return this.lines.find((l) => l.id === id);
  }

  private stopNodeOf(stopId: number): number {
    const stop = this.stops.find((s) => s.id === stopId);
    return stop === undefined ? 0 : stopNode(this.host.network, stop);
  }

  stopById(id: number): StopState | undefined {
    return this.stops.find((s) => s.id === id);
  }

  /** Where a stop stands on its street's centre line. */
  stopPosition(stopId: number): [number, number] {
    const stop = this.stops.find((s) => s.id === stopId);
    if (stop === undefined) {
      return [0, 0];
    }
    const at = this.host.network.lanes.centre(stop.edge, stop.t);
    return [at.x, at.y];
  }

  // --- Routes ---

  /** The network as the router sees it, with ride times from the current drive times. */
  inputs(driveTime: Float32Array): TransitInputs {
    const net = this.host.network;
    const closed = this.host.closed;
    const index = new Map(this.stops.map((s, i) => [s.id, i]));
    const lines: TransitLineInput[] = [];
    const headways = new Map<number, { headway: number; roundTrip: number }>();
    for (const line of this.lines) {
      const legs = legSeconds(net, line.path, (d) => {
        const free = busFreeSpeed(net, closed, d);
        const own = free > 0 ? net.lengthOf(d) / free : Infinity;
        return Math.max(own, driveTime[d] ?? Infinity);
      });
      let roundTrip = 0;
      for (let k = 0; k < legs.length; k++) {
        legs[k] = (legs[k] ?? 0) + PLANNED_DWELL;
        roundTrip += legs[k] ?? 0;
      }
      const count = this.busesOn(line.id).length;
      const headway = count > 0 && Number.isFinite(roundTrip) ? roundTrip / count : Infinity;
      headways.set(line.id, { headway, roundTrip });
      lines.push({
        id: line.id,
        visits: Int32Array.from(line.path.visitStop, (id) => index.get(id) ?? 0),
        legs,
        headway,
        fare: line.fare,
      });
    }
    this.headways = headways;
    this.view = undefined;
    return {
      stopIds: Int32Array.from(this.stops, (s) => s.id),
      stopNode: Int32Array.from(this.stops, (s) => stopNode(net, s)),
      lines,
    };
  }

  // --- Output ---

  /** The network as plain data for the views; the same object until something changes. */
  transitView(): TransitView {
    if (this.view !== undefined) {
      return this.view;
    }
    const net = this.host.network;
    const z = this.host.city.nodes.z;
    const stops = this.stops.map((s): StopView => {
      const { x, y, dx, dy } = net.lanes.centre(s.edge, s.t);
      const a = net.tail[2 * s.edge] ?? 0;
      const b = net.head[2 * s.edge] ?? 0;
      const za = z[a] ?? 0;
      const out =
        s.side *
        (STREET_WIDTH[(this.host.city.edges.kind[s.edge] ?? 0) as StreetKind] / 2 + KERB_OFFSET);
      return {
        id: s.id,
        x,
        y,
        z: za + ((z[b] ?? 0) - za) * s.t,
        edge: s.edge,
        t: s.t,
        side: s.side,
        dir: stopDirected(s.edge, s.side),
        // Right of from → to is (dy, -dx) with y pointing north.
        kerbX: x + dy * out,
        kerbY: y - dx * out,
      };
    });
    const lines = this.lines.map((l): LineView => {
      const edges = l.path.edges;
      const points = new Float32Array((edges.length + 1) * 3);
      for (let i = 0; i <= edges.length; i++) {
        const node =
          i < edges.length ? (net.tail[edges[i] ?? 0] ?? 0) : (net.tail[edges[0] ?? 0] ?? 0);
        points[3 * i] = net.x(node);
        points[3 * i + 1] = net.y(node);
        points[3 * i + 2] = z[node] ?? 0;
      }
      const timing = this.headways.get(l.id);
      return {
        id: l.id,
        colour: l.colour,
        stops: [...l.stops],
        fare: l.fare,
        buses: this.busesOn(l.id).length,
        headway: timing?.headway ?? Infinity,
        roundTrip: timing?.roundTrip ?? Infinity,
        points,
        edges: Int32Array.from(edges),
        lanes: (this.paths.get(l.id)?.lanes ?? busLanes(net, l.path)).slice(),
      };
    });
    this.view = {
      version: this.version,
      stops,
      lines,
      nextLineColour: LINE_COLOURS[this.nextLineId % LINE_COLOURS.length] ?? 0xffffff,
    };
    return this.view;
  }

  /** People waiting at each stop, in transitView().stops order. */
  waiting(out?: Uint16Array): Uint16Array {
    const counts = out?.length === this.stops.length ? out : new Uint16Array(this.stops.length);
    this.stops.forEach((s, i) => {
      counts[i] = Math.min(this.queues.get(s.id)?.length ?? 0, 0xffff);
    });
    return counts;
  }

  /** Bus positions and loads for the views. */
  busOutput(): BusOutput {
    const b = this.buses;
    const n = b.count;
    const out: BusOutput = {
      busCount: n,
      busId: b.id.slice(0, n),
      busX: new Float32Array(n),
      busY: new Float32Array(n),
      busZ: new Float32Array(n),
      busHeading: new Float32Array(n),
      busLine: b.line.slice(0, n),
      busLoad: Uint16Array.from(b.load.subarray(0, n)),
      busCapacity: new Uint16Array(n).fill(BUS_CAPACITY),
      busDwelling: new Uint8Array(n),
    };
    for (let i = 0; i < n; i++) {
      const line = b.line[i] ?? -1;
      const path = this.lineById(line)?.path;
      const seg = b.seg[i] ?? 0;
      const d = path?.edges[seg] ?? 0;
      const along = b.along[i] ?? 0;
      const lanes = this.paths.get(line)?.lanes;
      const P = path?.edges.length ?? 1;
      const prev = (seg + P - 1) % P;
      const place = this.host.place(
        path?.edges[prev] ?? -1,
        lanes?.[2 * prev + 1] ?? 0,
        d,
        lanes?.[2 * seg] ?? 0,
        lanes?.[2 * seg + 1] ?? 0,
        along,
      );
      out.busX[i] = place.x;
      out.busY[i] = place.y;
      out.busZ[i] = place.z;
      out.busHeading[i] = place.heading;
      out.busDwelling[i] = (b.dwell[i] ?? 0) > 0 ? 1 : 0;
    }
    return out;
  }

  // --- Saving ---

  snapshot(): TransitSnapshot {
    return {
      stops: this.stops.map((s) => ({ ...s })),
      lines: this.lines.map((l) => ({ ...l, stops: [...l.stops] })),
      buses: copyBuses(this.buses),
      nextStopId: this.nextStopId,
      nextLineId: this.nextLineId,
      nextBusId: this.nextBusId,
      money: this.moneyNow,
      locked: this.lockedNow,
      stats: { ...this.statsNow },
    };
  }

  hash(h: Hasher): void {
    h.number(this.stops.length);
    for (const s of this.stops) {
      h.number(s.id).number(s.edge).number(s.t).number(s.side);
    }
    h.number(this.lines.length);
    for (const l of this.lines) {
      h.number(l.id).number(l.colour).number(l.fare).number(l.stops.length);
      for (const s of l.stops) {
        h.number(s);
      }
      h.bytes(l.path.edges).bytes(l.path.visitStop).bytes(l.path.visitSeg).bytes(l.path.visitAlong);
    }
    h.number(this.buses.count);
    for (const name of BUS_FIELD_NAMES) {
      h.bytes(this.buses[name].subarray(0, this.buses.count));
    }
    h.number(this.nextStopId).number(this.nextLineId).number(this.nextBusId);
    h.number(this.moneyNow).number(0); // the locked flag, always 0 until there is a credit limit
    for (const value of Object.values(this.statsNow) as number[]) {
      h.number(value);
    }
  }
}

/** Bus arrays in SimOutput: one entry per bus, `busId` stable across outputs. */
export interface BusOutput {
  readonly busCount: number;
  readonly busId: Int32Array;
  /** City space, kerb side like cars; z from node heights along the edge. */
  readonly busX: Float32Array;
  readonly busY: Float32Array;
  readonly busZ: Float32Array;
  /** Radians, atan2 of the travel direction. */
  readonly busHeading: Float32Array;
  /** Line id. */
  readonly busLine: Int32Array;
  readonly busLoad: Uint16Array;
  readonly busCapacity: Uint16Array;
  /** 1 while standing at a stop with the doors open. */
  readonly busDwelling: Uint8Array;
}

/** Keeps a list sorted by `compare`, then by value. */
function insertSorted(
  list: number[],
  value: number,
  compare: (a: number, b: number) => number,
): void {
  let at = list.length;
  while (at > 0) {
    const prev = list[at - 1] ?? 0;
    const order = compare(prev, value) || prev - value;
    if (order <= 0) {
      break;
    }
    at--;
  }
  list.splice(at, 0, value);
}

/** Drops a stop repeated straight after itself (and a last stop equal to the first: lines come back round anyway). */
function withoutRepeats(stops: readonly number[]): number[] {
  const out: number[] = [];
  for (const s of stops) {
    if (out[out.length - 1] !== s) {
      out.push(s);
    }
  }
  if (out.length > 2 && out[0] === out[out.length - 1]) {
    out.pop();
  }
  return out;
}

function samePath(a: LinePath, b: LinePath): boolean {
  return a.edges.length === b.edges.length && a.edges.every((e, i) => e === b.edges[i]);
}
