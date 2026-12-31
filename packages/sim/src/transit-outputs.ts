import { TRAM_BOGIE_INSET, seconds } from './transit-shared.ts';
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
import type { LineState } from './transit.ts';
import { BusMode, PLANNED_DWELL, busLanes, legSeconds, pathStarts } from './transit.ts';
import { targetHeadway } from './depots.ts';
import {
  BUS_BODY,
  DUE_CONDITION,
  LINE_COLOURS,
  TRAM_CARS,
  TRAM_CAR_LENGTH,
  TRAM_CAR_SPACING,
  YARD_SECONDS,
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
          seconds: this.w.yards.meet(l, d.id)?.outSeconds ?? Infinity,
        })),
        points,
        edges: Int32Array.from(edges),
        lanes: (this.w.paths.get(l.id)?.lanes ?? busLanes(net, l.path)).slice(),
      };
    });
    const depots = this.w.depots.map((d): DepotView => {
      const centre = this.w.yards.shed(d);
      const [gateX, gateY] = this.w.yards.gate(d);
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
        ...centre,
        edge: d.edge,
        gateX,
        gateY,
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
    const legs = legSeconds(this.w.host.network, line.path, this.w.yards.freeTime(line.mode));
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
      fleetTram: Uint8Array.from({ length: n }, (_, i) => (this.w.yards.isTram(i) ? 1 : 0)),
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

  /** Positions and loads of the buses on the roads, for the views; parked ones aren't listed. */
  busOutput(): BusOutput {
    const b = this.w.buses;
    const slots: number[] = [];
    for (let i = 0; i < b.count; i++) {
      if (b.mode[i] !== BusMode.depot) {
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
      busCapacity: Uint16Array.from(slots, (i) => this.w.yards.capacityOf(i)),
      busTram: Uint8Array.from(slots, (i) => (this.w.yards.isTram(i) ? 1 : 0)),
      tramCars: new Float32Array(n * TRAM_CARS * 4),
      busDwelling: new Uint8Array(n),
      busCondition: Float32Array.from(slots, (i) => b.condition[i] ?? 1),
      busMode: Uint8Array.from(slots, (i) => b.mode[i] ?? 0),
      busDepot: Int32Array.from(slots, (i) => b.depot[i] ?? -1),
    };
    const sheds = new Map<number, { x: number; y: number; z: number }>();
    if (slots.some((i) => (b.yard[i] ?? 0) !== 0)) {
      for (const d of this.w.depots) {
        sheds.set(d.id, this.w.yards.shed(d));
      }
    }
    slots.forEach((i, k) => {
      const place = this.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
      out.busX[k] = place.x;
      out.busY[k] = place.y;
      out.busZ[k] = place.z;
      out.busHeading[k] = place.heading;
      const yard = b.yard[i] ?? 0;
      const shed = yard === 0 ? undefined : sheds.get(b.depot[i] ?? -1);
      if (shed !== undefined) {
        // Across the yard: 0 in the shed, 1 at the kerb, eased at both ends.
        const t = Math.abs(yard) / seconds(YARD_SECONDS);
        const f = yard > 0 ? 1 - t : t;
        const e = f * f * (3 - 2 * f);
        out.busX[k] = shed.x + (place.x - shed.x) * e;
        out.busY[k] = shed.y + (place.y - shed.y) * e;
        out.busZ[k] = shed.z + (place.z - shed.z) * e;
        const dx = place.x - shed.x;
        const dy = place.y - shed.y;
        const across = yard > 0 ? PortableMath.atan2(dy, dx) : PortableMath.atan2(-dy, -dx);
        // Turning into (or out of) the lane over the last stretch by the kerb, not all at once.
        const g = Math.min(Math.max((e - 0.6) / 0.4, 0), 1);
        const turn = PortableMath.atan2(
          PortableMath.sin(place.heading - across),
          PortableMath.cos(place.heading - across),
        );
        out.busHeading[k] = across + turn * g * g * (3 - 2 * g);
      }
      out.busDwelling[k] = (b.dwell[i] ?? 0) > 0 ? 1 : 0;
      if (out.busTram[k] === 1) {
        this.placeCars(i, k, out);
      }
    });
    return out;
  }

  /** Where vehicle i is drawn `along` metres into segment `seg` of its line or trip. */
  placeOn(i: number, seg: number, along: number): VehiclePlace {
    const b = this.w.buses;
    if (
      !this.w.yards.isTram(i) &&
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
    if (b.mode[i] === BusMode.line) {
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
        this.w.yards.isTram(i) ? 0 : BUS_BODY.front / 2,
        this.w.yards.isTram(i) && from >= 0 && from !== d
          ? this.w.trackWork.tramConnector(from, leave, d, enter)
          : undefined,
      );
    }
    // Buses out and back keep to the kerb lane; trams to their track.
    const trip = this.w.trips.get(b.id[i] ?? -1);
    const edges = trip?.edges ?? new Int32Array(1);
    const d = edges[seg] ?? 0;
    const prev = seg > 0 ? (edges[seg - 1] ?? -1) : -1;
    const right = this.w.yards.tripRight(trip, seg);
    const leave = prev >= 0 ? this.w.yards.tripRight(trip, seg - 1) : 0;
    return this.w.host.place(
      prev,
      leave,
      d,
      right,
      right,
      along,
      this.w.yards.isTram(i) ? 0 : BUS_BODY.front / 2,
      this.w.yards.isTram(i) && prev >= 0 && prev !== d
        ? this.w.trackWork.tramConnector(prev, leave, d, right)
        : undefined,
    );
  }

  /**
   * A point `back` metres behind tram i's nose, along the way it came: back
   * through the junction and onto the segment before when it has to.
   */
  behind(i: number, back: number): VehiclePlace {
    const { seg, along } = this.backFrom(i, back);
    return this.placeOn(i, seg, along);
  }

  /** Segment and metres into it `back` metres behind vehicle i along its way; before its first segment, `along` goes below 0. */
  backFrom(i: number, back: number): { seg: number; along: number } {
    const b = this.w.buses;
    const net = this.w.host.network;
    let seg = b.seg[i] ?? 0;
    let along = (b.along[i] ?? 0) - back;
    const onLine = b.mode[i] === BusMode.line;
    const line = onLine ? this.w.passengers.lineById(b.line[i] ?? -1) : undefined;
    const trip = onLine ? undefined : this.w.trips.get(b.id[i] ?? -1);
    const edges = line?.path.edges ?? trip?.edges ?? new Int32Array(1);
    const lanes = onLine ? this.w.paths.get(b.line[i] ?? -1)?.lanes : undefined;
    const P = edges.length;
    for (let guard = 0; guard < 8; guard++) {
      const prev = onLine ? (seg + P - 1) % P : seg - 1;
      if (prev < 0 || (onLine && P < 2)) {
        break;
      }
      const into = this.w.trackWork.through(
        i,
        edges[prev] ?? 0,
        lanes?.[2 * prev + 1] ?? this.w.yards.tripRight(trip, prev),
        edges[seg] ?? 0,
        lanes?.[2 * seg] ?? this.w.yards.tripRight(trip, seg),
      ).length;
      if (along >= -into) {
        break;
      }
      along += into + net.lanes.laneLength(edges[prev] ?? 0);
      seg = prev;
    }
    return { seg, along };
  }

  /**
   * Each car of tram i (out slot k): its middle, between its two bogies, so
   * the cars bend at the joints and keep over the rails round a corner. The cars follow the way the tram goes: along
   * the track, and across its yard on the straight between the shed and the
   * gate, so a tram part way out of its depot (or in) trails back into the
   * yard rather than swinging out over the lanes.
   */
  placeCars(i: number, k: number, out: BusOutput): void {
    const b = this.w.buses;
    const head = { x: out.busX[k] ?? 0, y: out.busY[k] ?? 0, z: out.busZ[k] ?? 0 };
    const yard = b.yard[i] ?? 0;
    const depot = this.w.depots.find((d) => d.id === b.depot[i]);
    const trip = b.mode[i] === BusMode.out ? this.w.trips.get(b.id[i] ?? -1) : undefined;
    const shed = depot === undefined ? undefined : this.w.yards.shed(depot);
    /** `metres` from point `p` towards point `q`, and on past it in a straight line. */
    const towards = (
      p: { x: number; y: number; z: number },
      q: { x: number; y: number; z: number },
      metres: number,
    ): { x: number; y: number; z: number } => {
      const span = Math.max(Math.hypot(q.x - p.x, q.y - p.y), 1e-6);
      const f = metres / span;
      return {
        x: p.x + (q.x - p.x) * f,
        y: p.y + (q.y - p.y) * f,
        z: p.z + (q.z - p.z) * Math.min(f, 1),
      };
    };
    let at: (metres: number) => { x: number; y: number; z: number };
    if (shed !== undefined && yard > 0) {
      // Pulling out: the nose part way from the shed to the gate, the rest behind it towards (and in) the shed.
      const gate = this.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
      at = (metres) => towards(head, shed, metres);
      if (Math.hypot(head.x - shed.x, head.y - shed.y) < 1e-3) {
        // Still in the shed: lined up the way it will go.
        at = (metres) => towards(head, gate, -metres);
      }
    } else if (shed !== undefined && yard < 0) {
      // Pulling in: the nose across the yard, the rest behind it back to the gate and along the street.
      const gate = this.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
      const crossed = Math.hypot(head.x - gate.x, head.y - gate.y);
      at = (metres) =>
        metres <= crossed ? towards(head, gate, metres) : this.behind(i, metres - crossed);
    } else if (shed !== undefined && trip !== undefined && depot !== undefined) {
      // Out of the yard and off to its line: what hasn't reached the street yet is still crossing the yard.
      const join = this.w.host.network.lanes.alongOf(trip.edges[0] ?? 0, 0.5);
      const gate = this.placeOn(i, 0, join);
      at = (metres) => {
        const { seg, along } = this.backFrom(i, metres);
        return seg === 0 && along < join
          ? towards(gate, shed, join - along)
          : this.placeOn(i, seg, along);
      };
    } else {
      at = (metres) => (metres <= 0 ? head : this.behind(i, metres));
    }
    for (let c = 0; c < TRAM_CARS; c++) {
      // On its bogies, both on the rails: its middle between them, its ends overhanging.
      const front = at(c * TRAM_CAR_SPACING + TRAM_BOGIE_INSET);
      const rear = at(c * TRAM_CAR_SPACING + TRAM_CAR_LENGTH - TRAM_BOGIE_INSET);
      const o = 4 * (k * TRAM_CARS + c);
      out.tramCars[o] = (front.x + rear.x) / 2;
      out.tramCars[o + 1] = (front.y + rear.y) / 2;
      out.tramCars[o + 2] = (front.z + rear.z) / 2;
      out.tramCars[o + 3] = PortableMath.atan2(front.y - rear.y, front.x - rear.x);
    }
  }
}
