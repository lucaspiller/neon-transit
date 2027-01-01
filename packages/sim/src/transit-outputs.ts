import { TRAM_BOGIE_INSET } from './transit-shared.ts';
import type {
  BusOutput,
  DepotView,
  FleetOutput,
  LineLedgerView,
  LineView,
  StopView,
  TransitView,
  VehiclePlace,
} from './transit-shared.ts';
import type { StreetKind } from '@neon-transit/core';
import { PAVEMENT_CENTRE, PortableMath, stopDirected } from '@neon-transit/core';
import type { BusTrip, LineState } from './transit.ts';
import { BusMode, PLANNED_DWELL, busLanes, legSeconds, pathStarts } from './transit.ts';
import { targetHeadway } from './depots.ts';
import {
  BRAKE_ACCEL,
  BUS_BODY,
  DUE_CONDITION,
  LINE_COLOURS,
  TRAM_CARS,
  TRAM_CAR_LENGTH,
  STOPPED_SPEED,
  TRAM_CAR_SPACING,
} from './tuning.ts';
import type { BusNetwork } from './bus-network.ts';

/** What the renderers and panels read of the network: lines, stops, buses and where they are drawn. */
export class TransitOutputs {
  private readonly w: BusNetwork;

  constructor(w: BusNetwork) {
    this.w = w;
  }

  /** The network as plain data for the views; the same object until something changes. */
  transitView(): TransitView {
    if (this.w.view !== undefined) {
      return this.w.view;
    }
    const net = this.w.host.network;
    const z = this.w.host.city.nodes.z;
    const tramStops = this.w.passengers.tramStops();
    const stops = this.w.stops.map((s): StopView => {
      const { x, y, dx, dy } = net.lanes.centre(s.edge, s.t);
      const a = net.tail[2 * s.edge] ?? 0;
      const b = net.head[2 * s.edge] ?? 0;
      const za = z[a] ?? 0;
      const out =
        s.side * PAVEMENT_CENTRE[(this.w.host.city.edges.kind[s.edge] ?? 0) as StreetKind];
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
        buildOut: this.w.passengers.buildOutOf(s, tramStops),
      };
    });
    const lines = this.w.lines.map((l): LineView => {
      const edges = l.path.edges;
      const points = new Float32Array((edges.length + 1) * 3);
      for (let i = 0; i <= edges.length; i++) {
        const node =
          i < edges.length ? (net.tail[edges[i] ?? 0] ?? 0) : (net.tail[edges[0] ?? 0] ?? 0);
        points[3 * i] = net.x(node);
        points[3 * i + 1] = net.y(node);
        points[3 * i + 2] = z[node] ?? 0;
      }
      const timing = this.w.headways.get(l.id);
      let has = 0;
      let condition = 0;
      let on = 0;
      for (let i = 0; i < this.w.buses.count; i++) {
        if (this.w.buses.line[i] === l.id) {
          has += this.w.fleet.serving(i) ? 1 : 0;
          if (this.w.buses.mode[i] === BusMode.line) {
            condition += this.w.buses.condition[i] ?? 1;
            on++;
          }
        }
      }
      return {
        id: l.id,
        mode: l.mode ?? 'bus',
        colour: l.colour,
        stops: [...l.stops],
        fare: l.fare,
        buses: has,
        needs: this.w.needs.get(l.id) ?? this.w.fleet.demand(l).needs,
        depot: l.depot,
        baseHeadway: l.headway,
        periods: l.periods === null ? null : [...l.periods],
        targetHeadway: targetHeadway(l, this.w.profile, this.w.period),
        condition: on > 0 ? condition / on : 1,
        headway: timing?.headway ?? Infinity,
        roundTrip: timing?.roundTrip ?? Infinity,
        peakNeeds: this.peakNeeds(l),
        length: (this.w.paths.get(l.id)?.starts ?? pathStarts(net, l.path))[edges.length] ?? 0,
        visits: this.visitTimes(l),
        depotTimes: this.w.depots.map((d) => ({
          depot: d.id,
          seconds: this.w.garages.meet(l, d.id)?.outSeconds ?? Infinity,
        })),
        points,
        edges: Int32Array.from(edges),
        lanes: (this.w.paths.get(l.id)?.lanes ?? busLanes(net, l.path)).slice(),
      };
    });
    const depots = this.w.depots.map((d): DepotView => {
      const centre = this.w.garages.shed(d);
      const { junction, door } = this.w.garages.ends(d);
      let buses = 0;
      let inDepot = 0;
      let spares = 0;
      for (let i = 0; i < this.w.buses.count; i++) {
        if (this.w.buses.depot[i] !== d.id) {
          continue;
        }
        buses++;
        if (this.w.buses.mode[i] === BusMode.depot) {
          inDepot++;
          spares += (this.w.buses.condition[i] ?? 0) >= DUE_CONDITION ? 1 : 0;
        }
      }
      return {
        id: d.id,
        mode: d.mode ?? 'bus',
        lot: d.lot,
        lots: d.lots,
        shed: d.shed,
        ...centre,
        road: d.road,
        gateX: junction[0],
        gateY: junction[1],
        endX: door[0],
        endY: door[1],
        spaces: d.spaces,
        buses,
        inDepot,
        spares,
        lines: this.w.lines.filter((l) => l.depot === d.id).map((l) => l.id),
      };
    });
    this.w.view = {
      version: this.w.version,
      stops,
      lines,
      depots,
      track: this.w.track,
      profile: [...this.w.profile],
      period: this.w.period,
      nextLineColour: LINE_COLOURS[this.w.nextLineId % LINE_COLOURS.length] ?? 0xffffff,
    };
    return this.w.view;
  }

  /** The most buses the line needs in any period, as the profile or its own headways stand. */
  peakNeeds(line: LineState): number {
    const roundTrip = this.w.fleet.roundTripOf(line);
    let most = 0;
    for (let p = 0; p < 4; p++) {
      const target = targetHeadway(line, this.w.profile, p);
      if (target > 0 && Number.isFinite(roundTrip)) {
        most = Math.max(most, Math.ceil(roundTrip / target));
      }
    }
    return most;
  }

  /** Each call round the loop, and seconds after the first that a bus gets there, at free flow with planned dwells. */
  visitTimes(line: LineState): { stop: number; offset: number }[] {
    const legs = legSeconds(this.w.host.network, line.path, this.w.garages.freeTime(line.mode));
    let offset = 0;
    return Array.from(line.path.visitStop, (stop, k) => {
      const here = { stop, offset };
      offset += (legs[k] ?? 0) + PLANNED_DWELL;
      return here;
    });
  }

  /** People who gave up waiting since midnight, per stop in transitView().stops order. */
  stopGaveUp(): Uint16Array {
    return Uint16Array.from(this.w.stops, (s) =>
      Math.min(this.w.gaveUp.get(s.id)?.today ?? 0, 0xffff),
    );
  }

  /** Each line's books, in transitView().lines order. */
  lineLedgers(): LineLedgerView[] {
    return this.w.lines.map((l) => {
      const books = this.w.running.ledger(l.id);
      let gaveUp = 0;
      for (const stop of new Set(l.path.visitStop)) {
        gaveUp += this.w.gaveUp.get(stop)?.today ?? 0;
      }
      return {
        line: l.id,
        today: { ...books.today },
        yesterday: { ...books.yesterday },
        total: { ...books.total },
        gaveUp,
      };
    });
  }

  /** Every bus, parked or out, for the depot and bus panels. */
  fleetOutput(): FleetOutput {
    const b = this.w.buses;
    const n = b.count;
    const next = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      if (b.mode[i] === BusMode.line) {
        const line = this.w.passengers.lineById(b.line[i] ?? -1);
        next[i] = line?.path.visitStop[b.visit[i] ?? 0] ?? -1;
      }
    }
    return {
      fleetId: b.id.slice(0, n),
      fleetDepot: b.depot.slice(0, n),
      fleetLine: b.line.slice(0, n),
      fleetMode: b.mode.slice(0, n),
      fleetCondition: b.condition.slice(0, n),
      fleetLoad: b.load.slice(0, n),
      fleetFlags: b.flags.slice(0, n),
      fleetNext: next,
      fleetBoardedToday: b.boardedToday.slice(0, n),
      fleetBoarded: b.boarded.slice(0, n),
      fleetTram: Uint8Array.from({ length: n }, (_, i) => (this.w.garages.isTram(i) ? 1 : 0)),
    };
  }

  /** Who is on a bus: the stop each gets off at and the tick they got on. */
  ridersOn(busId: number): { citizen: number; alight: number; boardedTick: number }[] {
    const ctz = this.w.host.citizens;
    return (this.w.riders.get(busId) ?? []).map((c) => ({
      citizen: c,
      alight: ctz.alight[c] ?? -1,
      boardedTick: ctz.legStart[c] ?? 0,
    }));
  }

  waiting(out?: Uint16Array): Uint16Array {
    const counts = out?.length === this.w.stops.length ? out : new Uint16Array(this.w.stops.length);
    this.w.stops.forEach((s, i) => {
      counts[i] = Math.min(this.w.queues.get(s.id)?.length ?? 0, 0xffff);
    });
    return counts;
  }

  /** Positions and loads of the buses on the roads, for the views; parked ones, and ones still in the shed, aren't listed. */
  busOutput(): BusOutput {
    const b = this.w.buses;
    const slots: number[] = [];
    for (let i = 0; i < b.count; i++) {
      if (b.mode[i] !== BusMode.depot && !this.w.garages.waitingToGo(i)) {
        slots.push(i);
      }
    }
    const n = slots.length;
    const out: BusOutput = {
      busCount: n,
      busId: Int32Array.from(slots, (i) => b.id[i] ?? 0),
      busX: new Float32Array(n),
      busY: new Float32Array(n),
      busZ: new Float32Array(n),
      busHeading: new Float32Array(n),
      busLine: Int32Array.from(slots, (i) => b.line[i] ?? -1),
      busLoad: Uint16Array.from(slots, (i) => b.load[i] ?? 0),
      busCapacity: Uint16Array.from(slots, (i) => this.w.garages.capacityOf(i)),
      busTram: Uint8Array.from(slots, (i) => (this.w.garages.isTram(i) ? 1 : 0)),
      tramCars: new Float32Array(n * TRAM_CARS * 4),
      tramInShed: new Uint8Array(n),
      busDwelling: new Uint8Array(n),
      busBraking: new Uint8Array(n),
      busCondition: Float32Array.from(slots, (i) => b.condition[i] ?? 1),
      busMode: Uint8Array.from(slots, (i) => b.mode[i] ?? 0),
      busDepot: Int32Array.from(slots, (i) => b.depot[i] ?? -1),
    };
    slots.forEach((i, k) => {
      const place = this.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
      out.busX[k] = place.x;
      out.busY[k] = place.y;
      out.busZ[k] = place.z;
      out.busHeading[k] = place.heading;
      out.busDwelling[k] = (b.dwell[i] ?? 0) > 0 ? 1 : 0;
      out.busBraking[k] = this.braking(i) ? 1 : 0;
      if (out.busTram[k] === 1) {
        this.placeCars(i, k, out);
      }
    });
    return out;
  }

  /** Whether vehicle i shows its brake lights: braking hard in traffic, or standing (at a stop, a signal, a queue). */
  private braking(i: number): boolean {
    const traffic = this.w.traffic;
    const slot = this.w.slotOf.get(this.w.buses.id[i] ?? -1) ?? -1;
    if (slot >= 0 && traffic !== undefined && (traffic.owner[slot] ?? 0) === -1 - i) {
      return (
        (traffic.outAccel[slot] ?? 0) < -BRAKE_ACCEL ||
        (traffic.outSpeed[slot] ?? 0) < STOPPED_SPEED
      );
    }
    return (this.w.buses.speed[i] ?? 0) < STOPPED_SPEED;
  }

  /**
   * Where vehicle i is drawn `along` metres into segment `seg` of its line or trip; of `via`
   * instead when given (a tram's tail: see BusNetwork.tails).
   */
  placeOn(i: number, seg: number, along: number, via?: BusTrip): VehiclePlace {
    const b = this.w.buses;
    if (
      via === undefined &&
      !this.w.garages.isTram(i) &&
      seg === b.seg[i] &&
      b.laneOn[i] === (this.w.running.wayOf(i)?.edges[seg] ?? -2) + 1
    ) {
      // A bus in traffic: the lane it's in, as cars are drawn.
      const way = this.w.running.wayOf(i);
      const edges = way?.edges ?? new Int32Array(1);
      const P = edges.length;
      const prevSeg = seg > 0 ? seg - 1 : b.mode[i] === BusMode.line ? P - 1 : -1;
      return this.w.host.placeRanked(
        prevSeg >= 0 ? (edges[prevSeg] ?? -1) : -1,
        b.fromLane[i] ?? 0,
        edges[seg] ?? 0,
        b.lane[i] ?? -1,
        b.laneTo[i] ?? -1,
        b.shift[i] ?? 0,
        b.speed[i] ?? 0,
        along,
        BUS_BODY.front,
      );
    }
    if (via === undefined && b.mode[i] === BusMode.line) {
      const line = b.line[i] ?? -1;
      const edges = this.w.passengers.lineById(line)?.path.edges ?? new Int32Array(1);
      const lanes = this.w.paths.get(line)?.lanes;
      const P = edges.length;
      const prev = (seg + P - 1) % P;
      const from = edges[prev] ?? -1;
      const leave = lanes?.[2 * prev + 1] ?? 0;
      const d = edges[seg] ?? 0;
      const enter = lanes?.[2 * seg] ?? 0;
      return this.w.host.place(
        from,
        leave,
        d,
        enter,
        lanes?.[2 * seg + 1] ?? 0,
        along,
        this.w.garages.isTram(i) ? 0 : BUS_BODY.front / 2,
        this.w.garages.isTram(i) && from >= 0 && from !== d
          ? this.w.trackWork.tramConnector(from, leave, d, enter)
          : undefined,
      );
    }
    // Buses out and back keep to the kerb lane; trams to their track.
    const trip = via ?? this.w.trips.get(b.id[i] ?? -1);
    const edges = trip?.edges ?? new Int32Array(1);
    const d = edges[seg] ?? 0;
    const prev = seg > 0 ? (edges[seg - 1] ?? -1) : -1;
    const right = this.w.garages.tripRight(trip, seg);
    const leave = prev >= 0 ? this.w.garages.tripRight(trip, seg - 1) : 0;
    return this.w.host.place(
      prev,
      leave,
      d,
      right,
      right,
      along,
      this.w.garages.isTram(i) ? 0 : BUS_BODY.front / 2,
      this.w.garages.isTram(i) && prev >= 0 && prev !== d
        ? this.w.trackWork.tramConnector(prev, leave, d, right)
        : undefined,
    );
  }

  /**
   * A point `back` metres behind tram i's nose, along the way it came: back
   * through the junction and onto the segment before when it has to, and
   * onto the trip it joined its line from while it's still on that.
   */
  behind(i: number, back: number): VehiclePlace {
    const { seg, along, via } = this.backFrom(i, back);
    return this.placeOn(i, seg, along, via);
  }

  /**
   * Segment and metres into it `back` metres behind vehicle i along its way; before its first
   * segment, `along` goes below 0. `via` is set when that's on the trip a tram joined its line
   * from (see BusNetwork.tails): `seg` is then that trip's.
   */
  backFrom(i: number, back: number): { seg: number; along: number; via?: BusTrip } {
    const b = this.w.buses;
    const net = this.w.host.network;
    let seg = b.seg[i] ?? 0;
    let along = (b.along[i] ?? 0) - back;
    let onLine = b.mode[i] === BusMode.line;
    const line = onLine ? this.w.passengers.lineById(b.line[i] ?? -1) : undefined;
    const tail = onLine ? this.tailOf(i) : undefined;
    let trip = onLine ? undefined : this.w.trips.get(b.id[i] ?? -1);
    let edges = line?.path.edges ?? trip?.edges ?? new Int32Array(1);
    let lanes = onLine ? this.w.paths.get(b.line[i] ?? -1)?.lanes : undefined;
    let via: BusTrip | undefined;
    for (let guard = 0; guard < 8; guard++) {
      if (onLine && tail?.seg === seg) {
        // The segment it joined the line on is its trip's last: on back from there along the trip.
        onLine = false;
        trip = tail;
        via = tail;
        edges = tail.edges;
        lanes = undefined;
        seg = edges.length - 1;
      }
      const P = edges.length;
      const prev = onLine ? (seg + P - 1) % P : seg - 1;
      if (prev < 0 || (onLine && P < 2)) {
        break;
      }
      const into = this.w.trackWork.through(
        i,
        edges[prev] ?? 0,
        lanes?.[2 * prev + 1] ?? this.w.garages.tripRight(trip, prev),
        edges[seg] ?? 0,
        lanes?.[2 * seg] ?? this.w.garages.tripRight(trip, seg),
      ).length;
      if (along >= -into) {
        break;
      }
      along += into + net.lanes.laneLength(edges[prev] ?? 0);
      seg = prev;
    }
    return via === undefined ? { seg, along } : { seg, along, via };
  }

  /** The trip tram i joined its line from, while that still holds (see BusNetwork.tails). */
  tailOf(i: number): BusTrip | undefined {
    const b = this.w.buses;
    const tail = this.w.tails.get(b.id[i] ?? -1);
    if (tail === undefined || b.mode[i] !== BusMode.line) {
      return undefined;
    }
    const path = this.w.passengers.lineById(b.line[i] ?? -1)?.path;
    // A line edited since has segments numbered anew.
    return path?.edges[tail.seg] === tail.edges[tail.edges.length - 1] ? tail : undefined;
  }

  /** Forgets each tram's tail once all of it is on its line (or it's off it). */
  dropTails(): void {
    if (this.w.tails.size === 0) {
      return;
    }
    const b = this.w.buses;
    const kept = new Set<number>();
    for (let i = 0; i < b.count; i++) {
      if (
        this.tailOf(i) !== undefined &&
        this.backFrom(i, this.w.running.body(i).back).via !== undefined
      ) {
        kept.add(b.id[i] ?? -1);
      }
    }
    for (const id of [...this.w.tails.keys()]) {
      if (!kept.has(id)) {
        this.w.tails.delete(id);
      }
    }
  }

  /**
   * Each car of tram i (out slot k): its middle, between its two bogies, so
   * the cars bend at the joints and keep over the rails round a corner. A tram
   * leaving its depot has its back cars still in the shed, behind the start of
   * the access road, and one coming in has them in the shed past its end. A car
   * is flagged (tramInShed) only once all of it is inside; those aren't drawn.
   */
  placeCars(i: number, k: number, out: BusOutput): void {
    const b = this.w.buses;
    const head = { x: out.busX[k] ?? 0, y: out.busY[k] ?? 0, z: out.busZ[k] ?? 0 };
    const depot = this.w.garages.depotById(b.depot[i] ?? -1);
    const trip = b.mode[i] === BusMode.line ? undefined : this.w.trips.get(b.id[i] ?? -1);
    const length =
      depot === undefined || trip === undefined
        ? 0
        : this.w.host.network.lanes.laneLength(this.w.garages.into(depot));
    const leaving =
      depot !== undefined &&
      b.mode[i] === BusMode.out &&
      trip?.edges[0] === this.w.garages.outOf(depot);
    const entering =
      depot !== undefined &&
      b.mode[i] === BusMode.back &&
      trip?.edges[trip.edges.length - 1] === this.w.garages.into(depot);
    const at = (metres: number): { x: number; y: number; z: number } =>
      metres <= 0 ? head : this.behind(i, metres);
    for (let c = 0; c < TRAM_CARS; c++) {
      // On its bogies, both on the rails: its middle between them, its ends overhanging.
      const front = at(c * TRAM_CAR_SPACING + TRAM_BOGIE_INSET);
      const rear = at(c * TRAM_CAR_SPACING + TRAM_CAR_LENGTH - TRAM_BOGIE_INSET);
      const o = 4 * (k * TRAM_CARS + c);
      out.tramCars[o] = (front.x + rear.x) / 2;
      out.tramCars[o + 1] = (front.y + rear.y) / 2;
      out.tramCars[o + 2] = (front.z + rear.z) / 2;
      out.tramCars[o + 3] = PortableMath.atan2(front.y - rear.y, front.x - rear.x);
      // The car's ends, metres from the tram's nose, against the ends of the access road: it is
      // in the shed only once the whole of it is behind the door.
      const frontEnd = c * TRAM_CAR_SPACING;
      const rearEnd = frontEnd + TRAM_CAR_LENGTH;
      const inShed =
        (leaving && (b.seg[i] ?? 0) === 0 && (b.along[i] ?? 0) - frontEnd < 0) ||
        (entering &&
          (b.seg[i] ?? 0) === trip.edges.length - 1 &&
          (b.along[i] ?? 0) - rearEnd > length);
      if (inShed) {
        out.tramInShed[k] = (out.tramInShed[k] ?? 0) | (1 << c);
      }
    }
  }
}
