import type { Traffic } from './traffic.ts';
import { insertSorted, seconds } from './transit-shared.ts';
import { Held, MAX_AHEAD, NO_LANE, PICK_LANE, SHORT_STREET, VehicleKind } from './traffic.ts';
import { SECONDS_PER_TICK, TICKS_PER_DAY, TICKS_PER_HOUR } from '@neon-transit/core';
import type { Body, Crossings } from './crossings.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import { reservedTrack } from './tram-track.ts';
import type { BusTrip, LineDay, LineLedger, LineState } from './transit.ts';
import { BusFlag, BusMode, climbShare, stopNode } from './transit.ts';
import {
  BUS_BODY,
  BUS_DOORS,
  BUS_HOLD_MAX,
  BUS_HOLD_SHARE,
  BUS_HOURLY_COST,
  BUS_TOP_SPEED,
  CREEP_SPEED,
  DOOR_OPEN,
  DUE_CONDITION,
  DUE_DETOUR,
  DWELL_BASE,
  DWELL_PER_PASSENGER,
  PARKED_COST_SHARE,
  SERVICE_PER_HOUR,
  TRAM_BODY,
  TRAM_CARS,
  TRAM_HOURLY_COST,
  TRAM_TOP_SPEED,
  URGENT_CONDITION,
  WALK_SPEED,
  WEAR_FULL_LOAD,
  WEAR_PER_KM,
  SHED_SPEED,
  WORN_SPEED_SHARE,
} from './tuning.ts';
import type { BusNetwork } from './bus-network.ts';

/** Buses and trams in traffic: each tick of driving, stopping at stops and letting people on and off. */
export class TransitRunning {
  private readonly w: BusNetwork;

  constructor(w: BusNetwork) {
    this.w = w;
  }

  /** Puts every bus and tram on a street into traffic (see traffic.ts). */
  addTraffic(traffic: Traffic): void {
    this.w.traffic = traffic;
    this.w.slotOf.clear();
    const b = this.w.buses;
    const net = this.w.host.network;
    const lanes = net.lanes;
    const spec = traffic.spec;
    for (let i = 0; i < b.count; i++) {
      if (b.mode[i] === BusMode.depot || this.w.garages.waitingToGo(i)) {
        continue;
      }
      const way = this.wayOf(i);
      if (way === undefined || way.edges.length === 0) {
        continue;
      }
      const { edges, trip, line } = way;
      const P = edges.length;
      const onLine = b.mode[i] === BusMode.line;
      const seg = b.seg[i] ?? 0;
      const d = edges[seg] ?? 0;
      const nextSeg = onLine ? (seg + 1) % P : seg + 1;
      const nextEdge = nextSeg < P ? (edges[nextSeg] ?? -1) : -1;
      // The same edge again (a line round one street) is no junction: it just starts the street over.
      const next = nextEdge === d ? -1 : nextEdge;
      const prevSeg = seg > 0 ? seg - 1 : onLine ? P - 1 : -1;
      const prev = prevSeg >= 0 ? (edges[prevSeg] ?? -1) : -1;
      const tram = this.w.garages.isTram(i);
      const body = this.body(i);
      // One creeping into its shed stands at the end of the road, keeping those behind it back.
      const docking = this.w.garages.docking(i);
      const along = docking ? this.w.host.crossings.gate(d, body) : (b.along[i] ?? 0);
      const path = line?.path;
      const v = b.visit[i] ?? 0;
      const due =
        onLine &&
        path !== undefined &&
        ((b.flags[i] ?? 0) & BusFlag.served) === 0 &&
        (path.visitSeg[v] ?? -1) === seg;
      // As stepBus has them: no further than the junction's stop line.
      const gate = this.w.host.crossings.gate(d, body);
      let stop = due ? Math.min(path.visitAlong[v] ?? Infinity, gate) : Infinity;
      if (trip !== undefined && b.mode[i] === BusMode.back && seg === P - 1) {
        stop = Math.min(stop, trip.endAlong, gate);
      }
      if (next < 0) {
        stop = Math.min(stop, gate);
      }
      if ((b.dwell[i] ?? 0) > 0 || (b.hold[i] ?? 0) > 0) {
        stop = along;
      }
      const placed = b.laneOn[i] === d + 1;
      const condition = b.condition[i] ?? 1;
      spec.owner = -1 - i;
      spec.dest = -1;
      spec.kind = tram ? VehicleKind.tram : VehicleKind.bus;
      spec.edge = d;
      spec.along = along;
      spec.speed = placed && !docking ? (b.speed[i] ?? 0) : 0;
      spec.body = body;
      spec.top =
        (tram ? TRAM_TOP_SPEED : BUS_TOP_SPEED) *
        climbShare(net, d) *
        (WORN_SPEED_SHARE + (1 - WORN_SPEED_SHARE) * condition);
      spec.from = prev;
      spec.next = next;
      // The way on past it, through any streets too short to move over on.
      let count = 0;
      for (let k = nextSeg + 1; next >= 0 && count < MAX_AHEAD; k++) {
        const at = onLine ? k % P : k;
        if (at >= P || (onLine && at === seg)) {
          break;
        }
        const after = edges[at] ?? -1;
        spec.after[count++] = after;
        if (lanes.laneLength(after) >= SHORT_STREET) {
          break;
        }
      }
      spec.afterCount = tram ? 0 : count;
      spec.nextMask = 0;
      spec.stop = stop;
      spec.waited = (b.wait[i] ?? 0) * SECONDS_PER_TICK;
      spec.reroute = false;
      if (tram) {
        // On its track: set lanes, and the connectors between them.
        const pathLanes = onLine ? this.w.paths.get(b.line[i] ?? -1)?.lanes : undefined;
        const right = (k: number, out: number): number =>
          pathLanes?.[2 * k + out] ?? this.w.garages.tripRight(trip, k);
        const lane = this.trackRank(d, right(seg, 0));
        spec.lane = lane;
        spec.laneTo = lane;
        spec.shift = 0;
        spec.fromLane = prev >= 0 ? this.trackRank(prev, right(prevSeg, 1)) : NO_LANE;
        spec.nextLane = next >= 0 ? this.trackRank(next, right(nextSeg, 0)) : NO_LANE;
        spec.path =
          next >= 0
            ? this.w.trackWork.tramConnector(d, right(seg, 1), next, right(nextSeg, 0))
            : null;
        spec.fromPath =
          prev >= 0
            ? this.w.trackWork.tramConnector(prev, right(prevSeg, 1), d, right(seg, 0))
            : null;
        spec.connector = spec.path?.length ?? 0;
        spec.fromConnector = spec.fromPath?.length ?? 0;
        spec.mask = 0;
        spec.keepRight = false;
        spec.fixed = true;
      } else {
        spec.lane = placed ? (b.lane[i] ?? -1) : -1;
        spec.laneTo = placed ? (b.laneTo[i] ?? -1) : -1;
        spec.shift = placed ? (b.shift[i] ?? 0) : 0;
        spec.fromLane = b.fromLane[i] ?? 0;
        spec.nextLane = PICK_LANE;
        spec.connector = 0;
        spec.fromConnector = 0;
        spec.path = null;
        spec.fromPath = null;
        // Into the kerb lane for a stop on this street, if the way on goes from there.
        const kerb = 1 << Math.max(0, lanes.lanes(d) - 1);
        spec.mask = due && next >= 0 && (traffic.leaves(d, next) & kerb) !== 0 ? kerb : 0;
        spec.keepRight = true;
        spec.fixed = false;
      }
      this.w.slotOf.set(b.id[i] ?? -1, traffic.add());
    }
  }

  /** The rank of a tram's track on d, NO_LANE where it has its own (out of the traffic). */
  trackRank(d: number, right: number): number {
    const net = this.w.host.network;
    if (reservedTrack(net, d)) {
      return NO_LANE;
    }
    const rank = net.lanes.rankOf(d, right);
    return rank >= 0 ? rank : NO_LANE;
  }

  /** What bus i drives along: its line's path or its trip's edges; undefined when it has neither. */
  wayOf(
    i: number,
  ): { edges: Int32Array; trip: BusTrip | undefined; line: LineState | undefined } | undefined {
    const b = this.w.buses;
    const line = this.w.passengers.lineById(b.line[i] ?? -1);
    if (b.mode[i] === BusMode.line) {
      return line === undefined ? undefined : { edges: line.path.edges, trip: undefined, line };
    }
    const trip = this.w.trips.get(b.id[i] ?? -1);
    if (trip === undefined || (b.mode[i] === BusMode.out && line === undefined)) {
      return undefined;
    }
    return { edges: trip.edges, trip, line };
  }

  /** Steps every bus one tick, sends and takes back buses, and charges running costs. */
  step(): void {
    this.w.fleet.dispatch();
    const b = this.w.buses;
    for (let i = 0; i < b.count; i++) {
      this.stepBus(i);
    }
    this.w.outputs.dropTails();
    if (b.count > 0) {
      let cost = 0;
      for (let i = 0; i < b.count; i++) {
        const hourly =
          (this.w.garages.isTram(i) ? TRAM_HOURLY_COST : BUS_HOURLY_COST) / TICKS_PER_HOUR;
        if (b.mode[i] === BusMode.depot) {
          cost += hourly * PARKED_COST_SHARE;
          continue;
        }
        cost += hourly;
        // Each vehicle out on the road charges its line.
        const line = b.line[i] ?? -1;
        if (line >= 0 && this.w.passengers.lineById(line) !== undefined) {
          const books = this.ledger(line);
          books.today.costs += hourly;
          books.total.costs += hourly;
        }
      }
      this.w.moneyNow -= cost;
      this.w.statsNow.runningCosts += cost;
    }
    if ((this.w.host.tick + 1) % TICKS_PER_DAY === 0) {
      this.newDay();
    }
  }

  /** Midnight: today's counts become yesterday's. */
  newDay(): void {
    for (const books of this.w.ledgers.values()) {
      books.yesterday = books.today;
      books.today = { boardings: 0, fares: 0, costs: 0 };
    }
    for (const counted of this.w.gaveUp.values()) {
      counted.yesterday = counted.today;
      counted.today = 0;
    }
    this.w.buses.boardedToday.fill(0);
  }

  ledger(line: number): LineLedger {
    let books = this.w.ledgers.get(line);
    if (books === undefined) {
      const zero = (): LineDay => ({ boardings: 0, fares: 0, costs: 0 });
      books = { line, today: zero(), yesterday: zero(), total: zero() };
      this.w.ledgers.set(line, books);
    }
    return books;
  }

  /** Condition back while parked; counts the bus serviced once it's full again after coming in worn. */
  service(i: number): void {
    const b = this.w.buses;
    const condition = (b.condition[i] ?? 0) + SERVICE_PER_HOUR / TICKS_PER_HOUR;
    if (condition < 1) {
      b.condition[i] = condition;
      return;
    }
    b.condition[i] = 1;
    b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.held;
    if (((b.flags[i] ?? 0) & BusFlag.servicing) !== 0) {
      b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.servicing;
      this.w.statsNow.serviced++;
    }
  }

  /** Wear for `metres` driven on d: more uphill and fuller. Past URGENT_CONDITION the bus heads in. */
  wear(i: number, metres: number, d: number): void {
    const b = this.w.buses;
    const fill = (b.load[i] ?? 0) / this.w.garages.capacityOf(i);
    const loss =
      (((WEAR_PER_KM * metres) / 1000) * (1 + WEAR_FULL_LOAD * fill)) /
      climbShare(this.w.host.network, d);
    const condition = Math.max((b.condition[i] ?? 0) - loss, 0);
    b.condition[i] = condition;
    if (condition < URGENT_CONDITION && b.mode[i] === BusMode.line) {
      b.flags[i] = (b.flags[i] ?? 0) | BusFlag.urgent;
    }
  }

  /** Adds each bus driving through a junction to the crossings it passes over (see Crossings). */
  countCrossings(crossings: Crossings): void {
    const b = this.w.buses;
    for (let i = 0; i < b.count; i++) {
      if (b.mode[i] === BusMode.depot || (b.along[i] ?? 0) >= 0) {
        continue;
      }
      const edges =
        b.mode[i] === BusMode.line
          ? this.w.passengers.lineById(b.line[i] ?? -1)?.path.edges
          : this.w.trips.get(b.id[i] ?? -1)?.edges;
      const seg = b.seg[i] ?? 0;
      if (edges === undefined || edges.length === 0) {
        continue;
      }
      const line = b.mode[i] === BusMode.line;
      const prevSeg = seg > 0 ? seg - 1 : line ? edges.length - 1 : -1;
      const prev = prevSeg >= 0 ? (edges[prevSeg] ?? -1) : -1;
      const d = edges[seg] ?? 0;
      const body = this.body(i);
      const along = b.along[i] ?? 0;
      if (prev < 0 || prev === d || !crossings.near(prev, d, along, body)) {
        continue;
      }
      const trip = line ? undefined : this.w.trips.get(b.id[i] ?? -1);
      const lanes = line ? this.w.paths.get(b.line[i] ?? -1)?.lanes : undefined;
      const connector = this.w.trackWork.through(
        i,
        prev,
        lanes?.[2 * prevSeg + 1] ?? this.w.garages.tripRight(trip, prevSeg),
        d,
        lanes?.[2 * seg] ?? this.w.garages.tripRight(trip, seg),
      ).length;
      crossings.occupy(prev, d, along, connector, body);
    }
  }

  /** How far bus i reaches ahead of and behind where it is placed (see Crossings). */
  body(i: number): Body {
    return this.w.garages.isTram(i) ? TRAM_BODY : BUS_BODY;
  }

  stepBus(i: number): void {
    const b = this.w.buses;
    const host = this.w.host;
    const mode = b.mode[i];
    if (mode === BusMode.depot) {
      this.service(i);
      return;
    }
    if (this.w.garages.waitingToGo(i)) {
      this.leaveShed(i);
      return;
    }
    if (this.w.garages.docking(i)) {
      this.enterShed(i);
      return;
    }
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
    const line = this.w.passengers.lineById(b.line[i] ?? -1);
    let edges: Int32Array;
    let trip: BusTrip | undefined;
    if (mode === BusMode.line) {
      if (line === undefined) {
        this.w.fleet.goBack(i);
        return;
      }
      edges = line.path.edges;
    } else {
      trip = this.w.trips.get(b.id[i] ?? -1);
      if (trip === undefined || (mode === BusMode.out && line === undefined)) {
        this.w.fleet.park(i);
        return;
      }
      edges = trip.edges;
      this.w.statsNow.emptySeconds += SECONDS_PER_TICK;
    }
    const path = line?.path;
    const P = edges.length;
    const seg = b.seg[i] ?? 0;
    const d = edges[seg] ?? 0;
    const body = this.body(i);
    const along = b.along[i] ?? 0;
    const v = b.visit[i] ?? 0;
    const due =
      mode !== BusMode.line || path === undefined || ((b.flags[i] ?? 0) & BusFlag.served) !== 0
        ? false
        : (path.visitSeg[v] ?? -1) === seg;
    // A stop, or the way in, no further than the junction's stop line: traffic goes through from there.
    const gate = host.crossings.gate(d, body);
    const stopAt = due ? Math.min(path?.visitAlong[v] ?? 0, gate) : Infinity;
    if (line !== undefined && along >= stopAt) {
      this.atStop(i, line);
      return;
    }
    // Traffic moved it (see addTraffic); a bus out this tick only joins it next.
    const slot = this.w.slotOf.get(b.id[i] ?? -1) ?? -1;
    const traffic = this.w.traffic;
    if (slot < 0 || traffic === undefined || (traffic.owner[slot] ?? 0) !== -1 - i) {
      return;
    }
    const nextSeg = mode === BusMode.line ? (seg + 1) % P : seg + 1;
    const to = traffic.outEdge[slot] ?? d;
    const x1 = traffic.outAlong[slot] ?? along;
    const speed = traffic.outSpeed[slot] ?? 0;
    this.wear(i, speed * SECONDS_PER_TICK, d);
    b.speed[i] = speed;
    b.lane[i] = traffic.outLane[slot] ?? -1;
    b.laneTo[i] = traffic.outLaneTo[slot] ?? -1;
    b.shift[i] = traffic.outShift[slot] ?? 0;
    b.wait[i] =
      speed < CREEP_SPEED && traffic.outHeld[slot] !== Held.signal ? (b.wait[i] ?? 0) + 1 : 0;
    if (to !== d) {
      // Through a junction, onto the next segment.
      this.w.fleet.moveLoad(d, to, i);
      b.seg[i] = nextSeg;
      b.along[i] = x1;
      b.fromLane[i] = traffic.outFromLane[slot] ?? 0;
      b.laneOn[i] = to + 1;
      // The stop just served is behind.
      b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.served;
      if (mode === BusMode.out && nextSeg === P - 1) {
        this.w.fleet.join(i);
      }
      return;
    }
    b.along[i] = x1;
    b.laneOn[i] = d + 1;
    if (line !== undefined && x1 >= stopAt - 1e-6) {
      this.atStop(i, line);
      return;
    }
    if (this.w.garages.docking(i)) {
      // At the door of its shed: creeps in from the next tick.
      return;
    }
    if (x1 < gate - 1e-6) {
      return;
    }
    if (nextSeg >= P) {
      // A trip ran out without parking or joining: settle it now.
      if (mode === BusMode.out) {
        this.w.fleet.join(i);
      } else {
        this.w.fleet.park(i);
      }
      return;
    }
    if (edges[nextSeg] === d) {
      // Round the same street again.
      this.w.fleet.moveLoad(d, d, i);
      b.seg[i] = nextSeg;
      b.along[i] = 0;
      b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.served;
      if (mode === BusMode.out && nextSeg === P - 1) {
        this.w.fleet.join(i);
      }
    }
  }

  /**
   * Vehicle i, inside its depot's shed with a trip out, comes onto the start of the access road
   * once nothing is in the way there (the same room a car pulling out wants), nose first: a tram's
   * back cars follow out of the shed as it moves.
   */
  leaveShed(i: number): void {
    const b = this.w.buses;
    const traffic = this.w.traffic;
    const trip = this.w.trips.get(b.id[i] ?? -1);
    const d = trip?.edges[0] ?? 0;
    this.w.statsNow.emptySeconds += SECONDS_PER_TICK;
    const tram = this.w.garages.isTram(i);
    const rank = tram
      ? this.trackRank(d, this.w.garages.tripRight(trip, 0))
      : this.w.host.network.lanes.lanes(d) - 1;
    const lane = Math.max(rank, 0);
    if (traffic?.pullOut(d, lane, this.body(i)) !== true) {
      b.wait[i] = (b.wait[i] ?? 0) + 1;
      return;
    }
    b.laneOn[i] = d + 1;
    // Nose at the road's end, so all of it starts inside the shed and drives out (a tram's place
    // is its nose already; a bus's is its middle).
    b.along[i] = -this.body(i).front;
    b.lane[i] = lane;
    b.laneTo[i] = lane;
    b.shift[i] = 0;
    b.fromLane[i] = 0;
    b.speed[i] = 0;
    b.wait[i] = 0;
  }

  /**
   * Vehicle i, at the end of its depot's access road, creeps on into the shed, and is parked once
   * all of it is in.
   */
  enterShed(i: number): void {
    const b = this.w.buses;
    const depot = this.w.garages.depotById(b.depot[i] ?? -1);
    this.w.statsNow.emptySeconds += SECONDS_PER_TICK;
    if (depot === undefined) {
      this.w.fleet.park(i);
      return;
    }
    const along = (b.along[i] ?? 0) + SHED_SPEED * SECONDS_PER_TICK;
    b.along[i] = along;
    b.speed[i] = SHED_SPEED;
    const length = this.w.host.network.lanes.laneLength(this.w.garages.into(depot));
    if (along - this.body(i).back >= length) {
      this.w.fleet.park(i);
    }
  }

  /**
   * Whether a bus at visit v of its line goes in from here: urgent always;
   * released at the stop nearest its depot; due there too when the drive
   * in is short and a spare (or a bus the line can spare) covers it.
   */
  goesIn(i: number, line: LineState, v: number): boolean {
    const b = this.w.buses;
    const flags = b.flags[i] ?? 0;
    if ((flags & BusFlag.urgent) !== 0) {
      return true;
    }
    const meet = this.w.garages.meet(line, b.depot[i] ?? -1);
    if (meet === undefined) {
      return (flags & BusFlag.release) !== 0;
    }
    if (v !== meet.leaveVisit) {
      return false;
    }
    if ((flags & BusFlag.release) !== 0) {
      return true;
    }
    if ((b.condition[i] ?? 1) >= DUE_CONDITION || meet.backSeconds >= DUE_DETOUR) {
      return false;
    }
    if (this.w.garages.sparesAt(line.depot).length > 0) {
      return true;
    }
    let has = 0;
    for (let j = 0; j < b.count; j++) {
      if (b.line[j] === line.id && this.w.fleet.serving(j)) {
        has++;
      }
    }
    return has > (this.w.needs.get(line.id) ?? 0);
  }

  /** At a stop: riders for it get off, waiting passengers for the line get on, then the doors take time. */
  atStop(i: number, line: LineState): void {
    const b = this.w.buses;
    const host = this.w.host;
    const ctz = host.citizens;
    const { path } = line;
    const K = path.visitStop.length;
    const v = b.visit[i] ?? 0;
    const stopId = path.visitStop[v] ?? -1;
    const busId = b.id[i] ?? -1;
    let moved = 0;
    const onBoard = this.w.riders.get(busId) ?? [];
    const staying: number[] = [];
    // One through each door every DWELL_PER_PASSENGER, those getting off first.
    const doorCount = this.w.garages.isTram(i) ? TRAM_CARS : BUS_DOORS;
    const turn = (k: number): number =>
      host.tick + seconds(DOOR_OPEN + DWELL_PER_PASSENGER * Math.floor(k / doorCount));
    const through = (moved: number): number =>
      DWELL_BASE + DWELL_PER_PASSENGER * Math.ceil(moved / doorCount);
    for (const c of onBoard) {
      if (ctz.alight[c] === stopId) {
        this.alight(c, stopId, turn(moved));
        moved++;
      } else {
        staying.push(c);
      }
    }
    if (this.goesIn(i, line, v)) {
      // Everyone off here: they wait on for the line (or walk), and the bus heads in.
      for (const c of staying) {
        this.alight(c, stopId, turn(moved));
        moved++;
      }
      this.w.riders.delete(busId);
      b.load[i] = 0;
      b.dwell[i] = moved > 0 ? seconds(through(moved)) : 0;
      this.w.fleet.goBack(i);
      return;
    }
    const queue = this.w.queues.get(stopId) ?? [];
    const capacity = this.w.garages.capacityOf(i);
    const left: number[] = [];
    // Waiting starts at the street's end nearest the stop: someone who got there only just now
    // is still on their way down to it, and too far off to get on.
    const stop = this.w.passengers.stopById(stopId);
    const walkOver =
      stop === undefined
        ? 0
        : seconds(
            (Math.min(stop.t, 1 - stop.t) * host.network.lengthOf(2 * stop.edge)) / WALK_SPEED,
          );
    for (const c of queue) {
      if (
        ctz.line[c] === line.id &&
        staying.length < capacity &&
        (ctz.legStart[c] ?? 0) + walkOver <= host.tick
      ) {
        ctz.phase[c] = Phase.ride;
        ctz.bus[c] = busId;
        // When they're through the door (they're drawn walking up to it till then).
        ctz.wake[c] = turn(moved);
        moved++;
        insertSorted(staying, c, () => 0);
        ctz.legStart[c] = this.w.host.tick;
        this.w.moneyNow += line.fare;
        this.w.statsNow.fareIncome += line.fare;
        this.w.statsNow.boardings++;
        if (((ctz.flags[c] ?? 0) & CitizenFlag.rode) === 0) {
          ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.rode;
          this.w.statsNow.busTrips++;
        }
        const books = this.ledger(line.id);
        books.today.boardings++;
        books.today.fares += line.fare;
        books.total.boardings++;
        books.total.fares += line.fare;
        b.boardedToday[i] = (b.boardedToday[i] ?? 0) + 1;
        b.boarded[i] = (b.boarded[i] ?? 0) + 1;
      } else {
        left.push(c);
      }
    }
    this.w.passengers.setList(this.w.queues, stopId, left);
    this.w.passengers.setList(this.w.riders, busId, staying);
    b.load[i] = staying.length;
    const doors = moved > 0 ? through(moved) : 0;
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
  holdFor(i: number, line: LineState): number {
    const b = this.w.buses;
    const starts = this.w.paths.get(line.id)?.starts;
    if (starts === undefined) {
      return 0;
    }
    const total = starts[line.path.edges.length] ?? 0;
    const at = (j: number): number => (starts[b.seg[j] ?? 0] ?? 0) + (b.along[j] ?? 0);
    const here = at(i);
    let ahead = Infinity;
    let count = 0;
    for (let j = 0; j < b.count; j++) {
      if (b.line[j] !== line.id || b.mode[j] !== BusMode.line) {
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

  /** Rider c off at a stop, out of the door at tick `off`: to walk to a nearby stop for a change, wait there for their next line, or walk on. */
  alight(c: number, stopId: number, off: number): void {
    const host = this.w.host;
    const ctz = host.citizens;
    const stop = this.w.passengers.stopById(stopId);
    ctz.node[c] = stop === undefined ? 0 : stopNode(host.network, stop);
    const change = this.changeTo(c, stopId);
    if (change < 0 && this.w.passengers.waitAt(c, stopId, off)) {
      ctz.bus[c] = -1;
      return;
    }
    if (stop === undefined) {
      host.walkOn(c, ctz.node[c] ?? 0);
    } else {
      host.walkFrom(c, stop, off);
    }
    if (change >= 0) {
      // Off to a nearby stop to board there, the way someone walks to their first stop.
      ctz.stop[c] = change;
      ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.toStop;
    }
  }

  /**
   * Off the bus at a stop: the id of a nearby stop to walk to and board at,
   * when the route table says that's the best way on, else -1. Once there
   * they board or walk on; they never change again on foot.
   */
  changeTo(c: number, stopId: number): number {
    const host = this.w.host;
    const ctz = host.citizens;
    const T = host.routes.transit;
    const s = this.w.passengers.tableIndex(stopId);
    if (s < 0) {
      return -1;
    }
    const row = (host.zones.lotZone[ctz.dest[c] ?? 0] ?? 0) * T.stops + s;
    const to = T.changeStop[row] ?? -1;
    const cost = T.changeCost[row] ?? Infinity;
    if (to < 0 || cost >= (T.rideCost[row] ?? Infinity) || cost >= (T.walkCost[row] ?? Infinity)) {
      return -1;
    }
    return T.stopIds[to] ?? -1;
  }
}
