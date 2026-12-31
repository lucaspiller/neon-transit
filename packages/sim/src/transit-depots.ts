import type { Meet } from './transit-shared.ts';
import { SEA_LEVEL, heightAt } from '@neon-transit/core';
import type { VehicleMode } from './commands.ts';
import { laneRight, reservedTrack, roadTypes, tramTime } from './tram-track.ts';
import type { BusTrip, DepotState, LineState } from './transit.ts';
import { BusFlag, BusMode, busTime } from './transit.ts';
import { depotDistances } from './depots.ts';
import {
  BUS_CAPACITY,
  BUS_CAR_EQUIVALENT,
  DUE_CONDITION,
  TRAM_CAPACITY,
  TRAM_CAR_EQUIVALENT,
} from './tuning.ts';
import type { BusNetwork } from './bus-network.ts';

/** Depots: their vehicles, their access roads, and where lines meet them. */
export class TransitDepots {
  private readonly w: BusNetwork;

  constructor(w: BusNetwork) {
    this.w = w;
  }

  depotById(id: number): DepotState | undefined {
    return this.w.depots.find((d) => d.id === id);
  }

  /** Buses a depot owns, wherever they are. */
  ownedBy(depot: number): number {
    let n = 0;
    for (let i = 0; i < this.w.buses.count; i++) {
      if (this.w.buses.depot[i] === depot) {
        n++;
      }
    }
    return n;
  }

  /** Parked buses at a depot fit to go out, best first. */
  sparesAt(depot: number): number[] {
    const b = this.w.buses;
    const out: number[] = [];
    for (let i = 0; i < b.count; i++) {
      if (
        b.depot[i] === depot &&
        b.mode[i] === BusMode.depot &&
        (b.condition[i] ?? 0) >= DUE_CONDITION &&
        ((b.flags[i] ?? 0) & BusFlag.held) === 0
      ) {
        out.push(i);
      }
    }
    return out.sort((a, z) => (b.condition[z] ?? 0) - (b.condition[a] ?? 0) || a - z);
  }

  /** Where a depot's access road meets its street, and where it ends at the shed's door. */
  ends(depot: DepotState): { junction: [number, number]; door: [number, number] } {
    const net = this.w.host.network;
    const a = net.tail[2 * depot.road] ?? 0;
    const b = net.head[2 * depot.road] ?? 0;
    return { junction: [net.x(a), net.y(a)], door: [net.x(b), net.y(b)] };
  }

  /** The directed edge a depot's vehicles leave by: the access road, from the shed's door out to the street. */
  outOf(depot: DepotState): number {
    return 2 * depot.road + 1;
  }

  /** The directed edge a depot's vehicles come back by: the access road, from the street in to the shed's door. */
  into(depot: DepotState): number {
    return 2 * depot.road;
  }

  /**
   * Whether vehicle i is still inside its depot's shed, set to go out: its trip starts on the
   * access road and it hasn't come out onto it yet (see TransitRunning.leaveShed).
   */
  waitingToGo(i: number): boolean {
    const b = this.w.buses;
    if (b.mode[i] !== BusMode.out || (b.seg[i] ?? 0) !== 0 || (b.along[i] ?? 0) !== 0) {
      return false;
    }
    const depot = this.depotById(b.depot[i] ?? -1);
    const first = this.w.trips.get(b.id[i] ?? -1)?.edges[0];
    return depot !== undefined && first === this.outOf(depot) && b.laneOn[i] !== first + 1;
  }

  /**
   * Whether vehicle i has driven to the end of its depot's access road and is creeping into
   * the shed, till all of it is in (see TransitRunning.enterShed).
   */
  docking(i: number): boolean {
    const b = this.w.buses;
    if (b.mode[i] !== BusMode.back) {
      return false;
    }
    const trip = this.w.trips.get(b.id[i] ?? -1);
    const seg = b.seg[i] ?? 0;
    const depot = this.depotById(b.depot[i] ?? -1);
    return (
      trip !== undefined &&
      depot !== undefined &&
      seg === trip.edges.length - 1 &&
      trip.edges[seg] === this.into(depot) &&
      (b.along[i] ?? 0) >= this.dockAlong(i, depot)
    );
  }

  /** Metres along the access road at which vehicle i's nose is at its end, the shed's door. */
  dockAlong(i: number, depot: DepotState): number {
    return this.w.host.crossings.gate(this.into(depot), this.w.running.body(i));
  }

  /** Where buses park: the depot lot's centre, on the ground there. */
  shed(depot: DepotState): { x: number; y: number; z: number } {
    const lots = this.w.host.city.lots.polygons;
    let x = 0;
    let y = 0;
    const a = lots.start[depot.lot] ?? 0;
    const e = lots.start[depot.lot + 1] ?? 0;
    for (let k = a; k < e; k++) {
      x += lots.x[k] ?? 0;
      y += lots.y[k] ?? 0;
    }
    const corners = Math.max(e - a, 1);
    x /= corners;
    y /= corners;
    return { x, y, z: Math.max(heightAt(this.w.host.city, x, y), SEA_LEVEL) };
  }

  freeTime(mode: VehicleMode = 'bus'): (d: number) => number {
    return mode === 'tram'
      ? tramTime(this.w.host.network, this.w.host.closed)
      : busTime(this.w.host.network, this.w.host.closed);
  }

  /** Whether vehicle i is a tram: one kept at a tram depot. */
  isTram(i: number): boolean {
    return this.depotById(this.w.buses.depot[i] ?? -1)?.mode === 'tram';
  }

  /** Road space vehicle i takes on directed edge d, in cars. */
  roadShare(i: number, d: number): number {
    if (!this.isTram(i)) {
      return BUS_CAR_EQUIVALENT;
    }
    return reservedTrack(this.w.host.network, d) ? 0 : TRAM_CAR_EQUIVALENT;
  }

  capacityOf(i: number): number {
    return this.isTram(i) ? TRAM_CAPACITY : BUS_CAPACITY;
  }

  /** The track lane index of segment `seg` of a tram path or trip; -1 off track. */
  trackLane(edges: Int32Array, track: Int16Array | undefined, seg: number): number {
    if (track === undefined) {
      return -1;
    }
    return this.w.tram.find((edges[seg] ?? 0) >> 1, track[seg] ?? 0);
  }

  /** The track lane tram i is on now; -1 parked or off track. */
  laneNow(i: number): number {
    const b = this.w.buses;
    const seg = b.seg[i] ?? 0;
    if (b.mode[i] === BusMode.line) {
      const path = this.w.passengers.lineById(b.line[i] ?? -1)?.path;
      return path === undefined ? -1 : this.trackLane(path.edges, path.track, seg);
    }
    const trip = this.w.trips.get(b.id[i] ?? -1);
    return trip === undefined ? -1 : this.trackLane(trip.edges, trip.track, seg);
  }

  /** The track lanes a tram leaves its depot on: the access road's, out to the street. */
  outLanes(depot: DepotState): number[] {
    return [...this.w.tram.on(this.outOf(depot))];
  }

  /** The track lanes a tram comes back to its depot on: the access road's, in from the street. */
  inLanes(depot: DepotState): number[] {
    return [...this.w.tram.on(this.into(depot))];
  }

  /** Metres right of travel a trip drives segment `seg` at: its track lane, or the kerb. */
  tripRight(trip: BusTrip | undefined, seg: number): number {
    const d = trip?.edges[seg] ?? 0;
    if (trip?.track === undefined) {
      return this.w.host.network.lanes.kerb(d);
    }
    return laneRight(roadTypes(this.w.host.network)(d >> 1), trip.track[seg] ?? 0);
  }

  /**
   * The quickest way for a tram from any of `from` (lane, metres along it)
   * onto any lane of `to`: its edges and track, from the first lane on.
   */
  tramWay(
    from: readonly { lane: number; along: number }[],
    to: readonly number[],
  ):
    | { edges: Int32Array; track: Int16Array; seconds: number; along: number; to: number }
    | undefined {
    const net = this.w.host.network;
    const time = this.freeTime('tram');
    let best:
      | { edges: Int32Array; track: Int16Array; seconds: number; along: number; to: number }
      | undefined;
    for (const { lane, along } of from) {
      if (lane < 0) {
        continue;
      }
      const way = this.w.tram.wayTo(lane, along, to, net, time);
      if (way !== undefined && (best === undefined || way.seconds < best.seconds)) {
        const run = this.w.tram.run(way.lanes);
        best = {
          edges: Int32Array.from(run.edges),
          track: Int16Array.from(run.lanes),
          seconds: way.seconds,
          along,
          to: way.lanes[way.lanes.length - 1] ?? -1,
        };
      }
    }
    return best;
  }

  /**
   * Where a line meets a depot: the visit whose segment is quickest to reach
   * from the end of the access road (buses join there) and the one quickest
   * to drive in from (buses leave from it), with those times.
   */
  meet(line: LineState, depotId: number): Meet | undefined {
    const key = `${String(line.id)}:${String(depotId)}`;
    const known = this.w.meets.get(key);
    if (known !== undefined) {
      return known;
    }
    const depot = this.depotById(depotId);
    if (depot === undefined) {
      return undefined;
    }
    if (depot.mode === 'tram' || line.mode === 'tram') {
      const meet = this.tramMeet(line, depot);
      this.w.meets.set(key, meet);
      return meet;
    }
    const net = this.w.host.network;
    let reach = this.w.reach.get(depotId);
    if (reach === undefined) {
      const time = this.freeTime();
      reach = {
        from: depotDistances(net, depot.road, time, false),
        to: depotDistances(net, depot.road, time, true),
      };
      this.w.reach.set(depotId, reach);
    }
    const { path } = line;
    const meet: Meet = { joinVisit: 0, leaveVisit: 0, outSeconds: Infinity, backSeconds: Infinity };
    for (let k = 0; k < path.visitStop.length; k++) {
      const d = path.edges[path.visitSeg[k] ?? 0] ?? 0;
      const out = reach.from[net.tail[d] ?? 0] ?? Infinity;
      const back = reach.to[net.head[d] ?? 0] ?? Infinity;
      if (out < meet.outSeconds) {
        meet.joinVisit = k;
        meet.outSeconds = out;
      }
      if (back < meet.backSeconds) {
        meet.leaveVisit = k;
        meet.backSeconds = back;
      }
    }
    this.w.meets.set(key, meet);
    return meet;
  }

  /** Where a tram line meets a tram depot, by track: like meet, lane by lane. */
  tramMeet(line: LineState, depot: DepotState): Meet {
    const meet: Meet = { joinVisit: 0, leaveVisit: 0, outSeconds: Infinity, backSeconds: Infinity };
    if (line.mode !== 'tram' || depot.mode !== 'tram') {
      return meet;
    }
    const { path } = line;
    const outLanes = this.outLanes(depot).map((lane) => ({ lane, along: 0 }));
    const inLanes = this.inLanes(depot);
    for (let k = 0; k < path.visitStop.length; k++) {
      const seg = path.visitSeg[k] ?? 0;
      const lane = this.trackLane(path.edges, path.track, seg);
      if (lane < 0) {
        continue;
      }
      const out = this.tramWay(outLanes, [lane])?.seconds ?? Infinity;
      const back =
        this.tramWay([{ lane, along: path.visitAlong[k] ?? 0 }], inLanes)?.seconds ?? Infinity;
      if (out < meet.outSeconds) {
        meet.joinVisit = k;
        meet.outSeconds = out;
      }
      if (back < meet.backSeconds) {
        meet.leaveVisit = k;
        meet.backSeconds = back;
      }
    }
    return meet;
  }

  forgetMeets(line: number): void {
    const prefix = `${String(line)}:`;
    for (const key of [...this.w.meets.keys()]) {
      if (key.startsWith(prefix)) {
        this.w.meets.delete(key);
      }
    }
  }
}
