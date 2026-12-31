import type { Traffic } from './traffic.ts';
import type { Meet } from './transit-shared.ts';
import { seconds } from './transit-shared.ts';
import { PortableMath, SEA_LEVEL, heightAt } from '@neon-transit/core';
import type { VehicleMode } from './commands.ts';
import { laneRight, reservedTrack, roadTypes, tramTime } from './tram-track.ts';
import type { BusTrip, DepotState, LineState } from './transit.ts';
import { BusFlag, BusMode, busTime } from './transit.ts';
import { depotDistances } from './depots.ts';
import {
  BUS_CAPACITY,
  BUS_CAR_EQUIVALENT,
  CAR_DRIVE,
  DUE_CONDITION,
  TRAM_BODY,
  TRAM_CAPACITY,
  TRAM_CAR_EQUIVALENT,
  YARD_MOUTH,
  YARD_SECONDS,
} from './tuning.ts';
import type { BusNetwork } from './bus-network.ts';

/** Depots and their yards, and the trams that meet at their mouths. */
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

  /** The middle of a depot's front street, on the centre line. */
  gate(depot: DepotState): [number, number] {
    const net = this.w.host.network;
    const a = net.tail[2 * depot.edge] ?? 0;
    const b = net.head[2 * depot.edge] ?? 0;
    return [(net.x(a) + net.x(b)) / 2, (net.y(a) + net.y(b)) / 2];
  }

  /**
   * Cars in every lane of the street i's yard opens onto, and trams on their
   * own track, stop short of the yard's mouth while it crosses (see
   * Traffic.keepAt). While it only waits to set off, a car already in the
   * mouth drives on out of it: else they would wait on each other.
   */
  keepYardClear(i: number, traffic: Traffic): void {
    const d = this.w.fleet.edgeOf(i);
    if (d < 0) {
      return;
    }
    const lanes = this.w.host.network.lanes;
    const along = this.w.buses.along[i] ?? 0;
    const body = this.w.running.body(i);
    const reach = Math.max(body.front, body.back) + YARD_MOUTH;
    const mouth = { front: reach, back: reach };
    const firm = Math.abs(this.w.buses.yard[i] ?? 0) < seconds(YARD_SECONDS);
    for (const [arm, at] of [
      [d, along],
      [d ^ 1, lanes.laneLength(d) - along],
    ] as const) {
      for (let rank = 0; rank < lanes.lanes(arm); rank++) {
        traffic.keepAt(arm, rank, at, mouth, firm);
      }
      // One waiting at the kerb to turn in already stands on the street: trams either way stop short of
      // where it will sweep across, else one could stop at the kerb on the other track in its way.
      if (firm || (this.w.buses.yard[i] ?? 0) < 0) {
        traffic.keepTrack(arm, at, mouth);
      }
    }
  }

  /**
   * Whether a car stands or drives on what is left of vehicle i's way across
   * its yard, or another of its depot's vehicles is still crossing it: one at
   * a time, so two trams setting off together don't sweep their back cars
   * through each other as they turn opposite ways.
   */
  yardBlocked(i: number): boolean {
    const b = this.w.buses;
    const depot = this.w.depots.find((d) => d.id === b.depot[i]);
    if (depot === undefined) {
      return false;
    }
    if (this.yardTaken(i, true) || this.readyInMouth(i)) {
      return true;
    }
    const shed = this.shed(depot);
    const place = this.w.outputs.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
    // The whole stretch from the shed to its place on the street, whichever way it's going,
    // and on the street the length of its body behind that place.
    const back = this.w.running.body(i).back;
    return (
      this.w.host.carsNear(shed.x, shed.y, place.x, place.y, 2.5) ||
      this.w.host.carsNear(
        place.x,
        place.y,
        place.x - PortableMath.cos(place.heading) * back,
        place.y - PortableMath.sin(place.heading) * back,
        2.5,
      )
    );
  }

  /**
   * Whether vehicle i's way across its yard is taken, however long it has
   * waited: by another of its depot's vehicles part way across, or, on its
   * way `out`, by a tram on the street in the yard's mouth (one coming in
   * already stands on the street, and trams behind it wait on it).
   */
  yardTaken(i: number, out: boolean): boolean {
    const b = this.w.buses;
    for (let j = 0; j < b.count; j++) {
      if (j !== i && b.depot[j] === b.depot[i] && this.inYard(j)) {
        return true;
      }
    }
    return out && this.tramAtMouth(i);
  }

  /**
   * Whether a tram out on the street is passing the mouth of vehicle i's
   * yard, either way along it, its body within reach of where i comes out
   * or close enough that it couldn't stop short: on its own track it can't
   * stop for one once it's part way past. One waiting at the kerb to turn
   * in stands on the street too.
   */
  tramAtMouth(i: number): boolean {
    const b = this.w.buses;
    const d = this.w.fleet.edgeOf(i);
    if (d < 0) {
      return false;
    }
    const length = this.w.host.network.lanes.laneLength(d);
    const at = b.along[i] ?? 0;
    const reach = Math.max(this.w.running.body(i).front, this.w.running.body(i).back) + YARD_MOUTH;
    const waitingIn = (b.yard[i] ?? 0) < 0;
    const depot = this.w.depots.find((x) => x.id === b.depot[i]);
    const shed = depot === undefined ? undefined : this.shed(depot);
    for (let j = 0; j < b.count; j++) {
      const yard = b.yard[j] ?? 0;
      // In the yard on the way out isn't on the street; nor is one part way in.
      if (j === i || !this.isTram(j) || yard > 0 || (yard < 0 && yard !== -seconds(YARD_SECONDS))) {
        continue;
      }
      // Of two waiting at the kerb to turn in, the one nearer the shed goes first: it doesn't cross the
      // other's track, which the far one would sweep across its nose.
      if (
        waitingIn &&
        yard < 0 &&
        shed !== undefined &&
        this.toShed(j, shed) > this.toShed(i, shed)
      ) {
        continue;
      }
      const e = this.w.fleet.edgeOf(j);
      if (e !== d && e !== (d ^ 1)) {
        continue;
      }
      // Along its own way: from as far back as the stretch kept clear once i sets off (see keepYardClear),
      // which it would be inside of already and so drive on through.
      const mouth = e === d ? at : length - at;
      const nose = b.along[j] ?? 0;
      if (nose > mouth - 2 * reach - CAR_DRIVE.gap && nose - TRAM_BODY.back < mouth + reach) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether another bus or tram stands in the mouth of vehicle i's yard, done
   * at its stop and free to go: once i set off it would have to stop dead
   * there (see Traffic.keptInside), and with a line's buses coming out one
   * after another it could stand there for minutes. It drives out first.
   */
  readyInMouth(i: number): boolean {
    const b = this.w.buses;
    const d = this.w.fleet.edgeOf(i);
    if (d < 0) {
      return false;
    }
    const length = this.w.host.network.lanes.laneLength(d);
    const at = b.along[i] ?? 0;
    const reach = Math.max(this.w.running.body(i).front, this.w.running.body(i).back) + YARD_MOUTH;
    for (let j = 0; j < b.count; j++) {
      if (
        j === i ||
        (b.yard[j] ?? 0) !== 0 ||
        (b.dwell[j] ?? 0) > 0 ||
        (b.hold[j] ?? 0) > 0 ||
        b.mode[j] === BusMode.depot
      ) {
        continue;
      }
      const e = this.w.fleet.edgeOf(j);
      if (e !== d && e !== (d ^ 1)) {
        continue;
      }
      const mouth = e === d ? at : length - at;
      const nose = (b.along[j] ?? 0) + this.w.running.body(j).front;
      if (nose > mouth - reach - CAR_DRIVE.gap && nose <= mouth + reach) {
        return true;
      }
    }
    return false;
  }

  /** Straight-line metres from vehicle i's place on the street to a shed. */
  toShed(i: number, shed: { x: number; y: number }): number {
    const b = this.w.buses;
    const p = this.w.outputs.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
    return Math.hypot(p.x - shed.x, p.y - shed.y);
  }

  /**
   * Whether vehicle j is part way across its yard, or out of it with its back
   * still trailing across (as placeCars draws it). Not one waiting in the shed
   * or at the kerb to set off.
   */
  inYard(j: number): boolean {
    const b = this.w.buses;
    const yard = b.yard[j] ?? 0;
    if (yard !== 0) {
      return Math.abs(yard) < seconds(YARD_SECONDS);
    }
    const trip = b.mode[j] === BusMode.out ? this.w.trips.get(b.id[j] ?? -1) : undefined;
    if (trip === undefined) {
      return false;
    }
    const join = this.w.host.network.lanes.alongOf(trip.edges[0] ?? 0, 0.5);
    const { seg, along } = this.w.outputs.backFrom(j, this.w.running.body(j).back);
    return seg === 0 && along < join;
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

  /** Track lanes in front of a tram depot, either way, with how far along each its gate is. */
  gateLanes(depot: DepotState): number[] {
    return [...this.w.tram.on(2 * depot.edge), ...this.w.tram.on(2 * depot.edge + 1)];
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
   * from the gate (buses join there) and the one quickest to drive in from
   * (buses leave from it), with those times.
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
        from: depotDistances(net, depot.edge, time, false),
        to: depotDistances(net, depot.edge, time, true),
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
    const net = this.w.host.network;
    const { path } = line;
    const gates = this.gateLanes(depot);
    const fromGates = gates.map((lane) => ({
      lane,
      along: net.lanes.alongOf(this.w.tram.directed[lane] ?? 0, 0.5),
    }));
    for (let k = 0; k < path.visitStop.length; k++) {
      const seg = path.visitSeg[k] ?? 0;
      const lane = this.trackLane(path.edges, path.track, seg);
      if (lane < 0) {
        continue;
      }
      const out = this.tramWay(fromGates, [lane])?.seconds ?? Infinity;
      const back =
        this.tramWay([{ lane, along: path.visitAlong[k] ?? 0 }], gates)?.seconds ?? Infinity;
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
