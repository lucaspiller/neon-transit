import { insertSorted, seconds, stopBuildOut, stopStretch } from './transit-shared.ts';
import type { StopView } from './transit-shared.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import { reservedTrack, tramFreeSpeed } from './tram-track.ts';
import type {
  LineState,
  SavedTransitInputs,
  StopState,
  TransitInputs,
  TransitLineInput,
} from './transit.ts';
import { BusMode, PLANNED_DWELL, busFreeSpeed, legSeconds, stopNode } from './transit.ts';
import type { KerbStretch } from './parking.ts';
import { MAX_STOP_WAIT, WORN_RIDE_PENALTY } from './tuning.ts';
import type { BusNetwork } from './bus-network.ts';

/** Passengers: walking to a stop, waiting, and the inputs the router needs. */
export class TransitRiders {
  private readonly w: BusNetwork;

  constructor(w: BusNetwork) {
    this.w = w;
  }

  /** The route table's stop index for a stop id, or -1. */
  tableIndex(stopId: number): number {
    const ids = this.w.host.routes.transit.stopIds;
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
    const host = this.w.host;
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
    return true;
  }

  /**
   * The pavement state (see walk-routes.ts) someone walking to their stop
   * goes on to at node `at`, coming off `state` (-1 from the node itself);
   * -1 at the stop or when there's no way. Changes nothing.
   */
  peekTowardStop(c: number, at: number, state: number): number {
    const host = this.w.host;
    const s = this.tableIndex(host.citizens.stop[c] ?? -1);
    const T = host.routes.transit;
    if (s < 0 || at === T.stopNode[s]) {
      return -1;
    }
    const N = host.network.nodeCount;
    return T.nextToStop[s]?.[state < 0 ? at : N + state] ?? -1;
  }

  /**
   * Next pavement state for someone walking to their stop, at node `at`
   * coming off `state` (-1 from the node itself); -1 once they're there
   * (they start waiting), or -2 when the stop is gone (they walk to their
   * destination instead).
   */
  nextTowardStop(c: number, at: number, state: number): number {
    const host = this.w.host;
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
    const next = this.peekTowardStop(c, at, state);
    if (next < 0) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toStop;
      return -2;
    }
    return next;
  }

  /** Starts waiting at a stop for the line the route table says to board; false if riding on doesn't beat walking. */
  waitAt(c: number, stopId: number, from = this.w.host.tick): boolean {
    const host = this.w.host;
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
    ctz.legStart[c] = from;
    this.enqueue(c, stopId);
    host.schedule(c, from + seconds(MAX_STOP_WAIT));
    return true;
  }

  /** Woken at a stop: waited too long, so walk. */
  giveUpWaiting(c: number): void {
    const ctz = this.w.host.citizens;
    const stopId = ctz.stop[c] ?? -1;
    const queue = this.w.queues.get(stopId);
    if (queue !== undefined) {
      this.setList(
        this.w.queues,
        stopId,
        queue.filter((x) => x !== c),
      );
    }
    this.w.statsNow.stranded++;
    const counted = this.w.gaveUp.get(stopId) ?? { stop: stopId, today: 0, yesterday: 0 };
    counted.today++;
    this.w.gaveUp.set(stopId, counted);
    this.w.host.walkOn(c, ctz.node[c] ?? 0);
  }

  serves(line: number, stopId: number): boolean {
    return this.lineById(line)?.path.visitStop.includes(stopId) ?? false;
  }

  /** After the network changes: waiting passengers whose line no longer calls walk; riders bound for a dropped stop get off at the next one. */
  revalidate(): void {
    const ctz = this.w.host.citizens;
    for (const [stopId, queue] of [...this.w.queues]) {
      const keep: number[] = [];
      for (const c of queue) {
        if (this.serves(ctz.line[c] ?? -1, stopId)) {
          keep.push(c);
        } else {
          this.w.host.walkOn(c, ctz.node[c] ?? 0);
        }
      }
      this.setList(this.w.queues, stopId, keep);
    }
    const b = this.w.buses;
    for (let i = 0; i < b.count; i++) {
      const path = this.lineById(b.line[i] ?? -1)?.path;
      if (path === undefined || b.mode[i] !== BusMode.line) {
        continue;
      }
      const nextStop = path.visitStop[b.visit[i] ?? 0] ?? -1;
      for (const c of this.w.riders.get(b.id[i] ?? -1) ?? []) {
        if (!path.visitStop.includes(ctz.alight[c] ?? -1)) {
          ctz.alight[c] = nextStop;
        }
      }
    }
  }

  enqueue(c: number, stopId: number): void {
    const ctz = this.w.host.citizens;
    insertSorted(
      this.listFor(this.w.queues, stopId),
      c,
      (a, z) => (ctz.legStart[a] ?? 0) - (ctz.legStart[z] ?? 0),
    );
  }

  listFor(map: Map<number, number[]>, key: number): number[] {
    let list = map.get(key);
    if (list === undefined) {
      list = [];
      map.set(key, list);
    }
    return list;
  }

  setList(map: Map<number, number[]>, key: number, list: number[]): void {
    if (list.length === 0) {
      map.delete(key);
    } else {
      map.set(key, list);
    }
  }

  lineById(id: number): LineState | undefined {
    return this.w.lines.find((l) => l.id === id);
  }

  /**
   * The kerb each stop keeps clear of parking: where its bus stands, or its
   * tram if a tram line calls there, and STOP_BAY_MARGIN past either end.
   */
  kerbStretches(): KerbStretch[] {
    const tramStops = this.tramStops();
    return this.w.stops.map((stop) => this.stretchOf(stop, tramStops));
  }

  tramStops(): Set<number> {
    return new Set(this.w.lines.filter((l) => l.mode === 'tram').flatMap((l) => l.stops));
  }

  stretchOf(stop: StopState, tramStops: Set<number>): KerbStretch {
    return stopStretch(this.w.host.network, stop, tramStops.has(stop.id));
  }

  buildOutOf(stop: StopState, tramStops: Set<number>): StopView['buildOut'] {
    return stopBuildOut(this.w.host.network, stop, tramStops.has(stop.id), this.w.track);
  }

  stopById(id: number): StopState | undefined {
    return this.w.stops.find((s) => s.id === id);
  }

  /** Where a stop stands on its street's centre line. */
  stopPosition(stopId: number): [number, number] {
    const stop = this.w.stops.find((s) => s.id === stopId);
    if (stop === undefined) {
      return [0, 0];
    }
    const at = this.w.host.network.lanes.centre(stop.edge, stop.t);
    return [at.x, at.y];
  }

  /** The network as the router sees it, with ride times from the current drive times. */
  inputs(driveTime: Float32Array): TransitInputs {
    const net = this.w.host.network;
    const closed = this.w.host.closed;
    const index = new Map(this.w.stops.map((s, i) => [s.id, i]));
    const lines: TransitLineInput[] = [];
    const headways = new Map<number, { headway: number; roundTrip: number }>();
    const legsBy = new Map<number, Float64Array>();
    for (const line of this.w.lines) {
      const tram = line.mode === 'tram';
      const legs = legSeconds(net, line.path, (d) => {
        const free = tram ? tramFreeSpeed(net, closed, d) : busFreeSpeed(net, closed, d);
        const own = free > 0 ? net.lengthOf(d) / free : Infinity;
        // On its own track a tram keeps clear of the traffic.
        return tram && reservedTrack(net, d) ? own : Math.max(own, driveTime[d] ?? Infinity);
      });
      let roundTrip = 0;
      for (let k = 0; k < legs.length; k++) {
        legs[k] = (legs[k] ?? 0) + PLANNED_DWELL;
        roundTrip += legs[k] ?? 0;
      }
      headways.set(line.id, { headway: Infinity, roundTrip });
      legsBy.set(line.id, legs);
    }
    // Headways from the round trips just measured: the target, or wider when the depot can't supply enough buses.
    this.w.headways = headways;
    for (const line of this.w.lines) {
      const timing = headways.get(line.id) ?? { headway: Infinity, roundTrip: Infinity };
      const { needs, target } = this.w.fleet.demand(line);
      let has = 0;
      let condition = 0;
      let on = 0;
      for (let i = 0; i < this.w.buses.count; i++) {
        if (this.w.buses.line[i] === line.id) {
          has += this.w.fleet.serving(i) ? 1 : 0;
          if (this.w.buses.mode[i] === BusMode.line) {
            condition += this.w.buses.condition[i] ?? 1;
            on++;
          }
        }
      }
      const supply = Math.min(needs, has + this.w.garages.sparesAt(line.depot).length);
      const headway =
        supply > 0 && Number.isFinite(timing.roundTrip)
          ? Math.max(timing.roundTrip / supply, target)
          : Infinity;
      headways.set(line.id, { headway, roundTrip: timing.roundTrip });
      // Worn buses ride rougher: legs feel longer.
      const rough = 1 + WORN_RIDE_PENALTY * (1 - (on > 0 ? condition / on : 1));
      const legs = (legsBy.get(line.id) ?? new Float64Array(0)).map((leg) => leg * rough);
      lines.push({
        id: line.id,
        visits: Int32Array.from(line.path.visitStop, (id) => index.get(id) ?? 0),
        legs,
        headway,
        fare: line.fare,
      });
    }
    this.w.view = undefined;
    return {
      stopIds: Int32Array.from(this.w.stops, (s) => s.id),
      stopNode: Int32Array.from(this.w.stops, (s) => stopNode(net, s)),
      stopX: Float64Array.from(this.w.stops, (s) => net.lanes.centre(s.edge, s.t).x),
      stopY: Float64Array.from(this.w.stops, (s) => net.lanes.centre(s.edge, s.t).y),
      lines,
    };
  }

  /** `inputs`, the ones the route table in use was built from, for a save. */
  save(inputs: TransitInputs): SavedTransitInputs {
    const { lines } = inputs;
    return {
      stopIds: Int32Array.from(inputs.stopIds),
      stopNode: Int32Array.from(inputs.stopNode),
      stopX: Float64Array.from(inputs.stopX),
      stopY: Float64Array.from(inputs.stopY),
      lineIds: Int32Array.from(lines, (l) => l.id),
      visits: lines.map((l) => Int32Array.from(l.visits)),
      legs: lines.map((l) => Float64Array.from(l.legs)),
      headways: Float64Array.from(lines, (l) => l.headway),
      roundTrips: Float64Array.from(lines, (l) => this.w.headways.get(l.id)?.roundTrip ?? Infinity),
      fares: Float64Array.from(lines, (l) => l.fare),
    };
  }

  /** A save's inputs back, with the lines' headways and round trips as they were when it was made. */
  restore(saved: SavedTransitInputs): TransitInputs {
    const lines: TransitLineInput[] = [];
    this.w.headways = new Map();
    saved.lineIds.forEach((id, i) => {
      const headway = saved.headways[i] ?? Infinity;
      this.w.headways.set(id, { headway, roundTrip: saved.roundTrips[i] ?? Infinity });
      lines.push({
        id,
        visits: saved.visits[i] ?? new Int32Array(0),
        legs: saved.legs[i] ?? new Float64Array(0),
        headway,
        fare: saved.fares[i] ?? 0,
      });
    });
    return {
      stopIds: saved.stopIds,
      stopNode: saved.stopNode,
      stopX: saved.stopX,
      stopY: saved.stopY,
      lines,
    };
  }
}
