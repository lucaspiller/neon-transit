import { seconds } from './transit-shared.ts';
import type { LineState } from './transit.ts';
import {
  BUS_FIELD_NAMES,
  BusFlag,
  BusMode,
  PLANNED_DWELL,
  copyBuses,
  edgesBetween,
  legSeconds,
  pathStarts,
} from './transit.ts';
import { servicePeriod, targetHeadway } from './depots.ts';
import {
  BUS_COST,
  BUS_RESALE,
  DUE_CONDITION,
  MIN_DISPATCH_SHARE,
  TRAM_COST,
  YARD_SECONDS,
} from './tuning.ts';
import type { BusNetwork } from './bus-network.ts';

/** Which buses serve which line: sending them there, taking them off the road, and dispatching. */
export class TransitFleet {
  private readonly w: BusNetwork;

  constructor(w: BusNetwork) {
    this.w = w;
  }

  /** Slots of the buses going round a line now. */
  busesOn(line: number): number[] {
    const slots: number[] = [];
    for (let i = 0; i < this.w.buses.count; i++) {
      if (this.w.buses.line[i] === line && this.w.buses.mode[i] === BusMode.line) {
        slots.push(i);
      }
    }
    return slots;
  }

  /** Whether a bus counts towards its line's "has": out to it or on it, and not on its way in. */
  serving(i: number): boolean {
    const mode = this.w.buses.mode[i];
    const flags = this.w.buses.flags[i] ?? 0;
    return (
      (mode === BusMode.out || mode === BusMode.line) &&
      (flags & (BusFlag.release | BusFlag.urgent)) === 0
    );
  }

  /** The directed edge a bus is on, or -1 parked. */
  edgeOf(i: number): number {
    const b = this.w.buses;
    const mode = b.mode[i];
    if (mode === BusMode.line) {
      return this.w.passengers.lineById(b.line[i] ?? -1)?.path.edges[b.seg[i] ?? 0] ?? -1;
    }
    if (mode === BusMode.out || mode === BusMode.back) {
      return this.w.trips.get(b.id[i] ?? -1)?.edges[b.seg[i] ?? 0] ?? -1;
    }
    return -1;
  }

  moveLoad(from: number, to: number, i: number): void {
    if (from === to) {
      return;
    }
    const load = this.w.host.load;
    if (from >= 0) {
      load[from] = (load[from] ?? 0) - this.w.yards.roadShare(i, from);
    }
    if (to >= 0) {
      load[to] = (load[to] ?? 0) + this.w.yards.roadShare(i, to);
    }
  }

  /** Riders step off where the bus is and walk on. */
  dropRiders(i: number): void {
    const id = this.w.buses.id[i] ?? -1;
    const riders = this.w.riders.get(id);
    if (riders === undefined) {
      return;
    }
    const net = this.w.host.network;
    const d = Math.max(this.edgeOf(i), 0);
    const near =
      (this.w.buses.along[i] ?? 0) < net.lanes.laneLength(d) / 2
        ? (net.tail[d] ?? 0)
        : (net.head[d] ?? 0);
    for (const c of riders) {
      this.w.host.walkOn(c, near);
    }
    this.w.riders.delete(id);
    this.w.buses.load[i] = 0;
  }

  /** Takes a line bus off the road for a reroute: riders walk on. */
  offRoad(i: number): void {
    this.dropRiders(i);
    this.moveLoad(this.edgeOf(i), -1, i);
  }

  /** Puts a bus on a line at the stop furthest from `taken` (positions along the path), so they start spread out. */
  spreadOnto(i: number, line: LineState, taken: number[]): void {
    const { path } = line;
    const starts = this.w.paths.get(line.id)?.starts ?? pathStarts(this.w.host.network, path);
    const total = starts[path.edges.length] ?? 1;
    let bestVisit = 0;
    let bestGap = -1;
    for (let k = 0; k < path.visitStop.length; k++) {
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
    const b = this.w.buses;
    b.seg[i] = path.visitSeg[bestVisit] ?? 0;
    b.along[i] = path.visitAlong[bestVisit] ?? 0;
    b.visit[i] = bestVisit;
    b.dwell[i] = 0;
    b.hold[i] = 0;
    b.wait[i] = 0;
    b.flags[i] = (b.flags[i] ?? 0) & (BusFlag.release | BusFlag.urgent);
    taken.push((starts[b.seg[i] ?? 0] ?? 0) + (b.along[i] ?? 0));
    this.moveLoad(-1, this.edgeOf(i), i);
  }

  /**
   * The quickest way from directed edge `from` (from `along` on it) onto
   * `to`, from the first edge to the last; undefined with none.
   */
  wayTo(
    from: number,
    along: number,
    to: number,
  ): { edges: Int32Array; seconds: number } | undefined {
    const net = this.w.host.network;
    const time = this.w.yards.freeTime();
    if (from === to && along <= net.lanes.laneLength(from) / 2) {
      return { edges: Int32Array.of(from), seconds: 0 };
    }
    const between = edgesBetween(net, from, to, time);
    if (between === undefined) {
      return undefined;
    }
    let seconds = time(to);
    for (const d of between) {
      seconds += time(d);
    }
    return { edges: Int32Array.from([from, ...between, to]), seconds };
  }

  /**
   * Sends a bus to join its line where it meets the bus's depot: from the
   * depot's gate when parked, else from where it is. With no way there it
   * appears on the line.
   */
  sendTowardsLine(i: number, line: LineState): void {
    const b = this.w.buses;
    const net = this.w.host.network;
    const before = this.edgeOf(i);
    const depot = this.w.yards.depotById(b.depot[i] ?? -1);
    const meet = depot === undefined ? undefined : this.w.yards.meet(line, depot.id);
    const joinSeg = line.path.visitSeg[meet?.joinVisit ?? 0] ?? 0;
    const target = line.path.edges[joinSeg] ?? 0;
    let best: { edges: Int32Array; seconds: number; along: number; track?: Int16Array } | undefined;
    if (line.mode === 'tram') {
      const target = this.w.yards.trackLane(line.path.edges, line.path.track, joinSeg);
      const from =
        b.mode[i] === BusMode.depot && depot !== undefined
          ? this.w.yards.gateLanes(depot).map((lane) => ({
              lane,
              along: net.lanes.alongOf(this.w.tram.directed[lane] ?? 0, 0.5),
            }))
          : [{ lane: this.w.yards.laneNow(i), along: b.along[i] ?? 0 }];
      best = target < 0 ? undefined : this.w.yards.tramWay(from, [target]);
    } else if (b.mode[i] === BusMode.depot && depot !== undefined) {
      for (const g of [2 * depot.edge, 2 * depot.edge + 1]) {
        const along = net.lanes.alongOf(g, 0.5);
        const way = this.wayTo(g, along, target);
        if (way !== undefined && (best === undefined || way.seconds < best.seconds)) {
          best = { ...way, along };
        }
      }
    } else if (before >= 0) {
      const along = b.along[i] ?? 0;
      const way = this.wayTo(before, along, target);
      best = way === undefined ? undefined : { ...way, along };
    }
    const wasParked = b.mode[i] === BusMode.depot;
    const yard = b.yard[i] ?? 0;
    b.line[i] = line.id;
    b.dwell[i] = 0;
    b.hold[i] = 0;
    b.wait[i] = 0;
    b.flags[i] = 0;
    // Out of the shed from the start, or turned round partway in.
    b.yard[i] = wasParked ? seconds(YARD_SECONDS) : yard < 0 ? seconds(YARD_SECONDS) + yard : yard;
    if (best === undefined) {
      b.yard[i] = 0;
      this.w.trips.delete(b.id[i] ?? -1);
      b.mode[i] = BusMode.line;
      b.seg[i] = joinSeg;
      b.along[i] = 0;
      b.visit[i] = meet?.joinVisit ?? 0;
      this.moveLoad(before, this.edgeOf(i), i);
      return;
    }
    this.w.trips.set(b.id[i] ?? -1, {
      bus: b.id[i] ?? -1,
      edges: best.edges,
      endAlong: 0,
      seg: joinSeg,
      ...(best.track !== undefined && { track: best.track }),
    });
    b.mode[i] = BusMode.out;
    b.seg[i] = 0;
    b.along[i] = best.along;
    this.moveLoad(before, this.edgeOf(i), i);
    if (best.edges.length === 1) {
      this.join(i);
    }
  }

  /** A bus driving out reaches its trip's last edge: it's on the line now. */
  join(i: number): void {
    const b = this.w.buses;
    const id = b.id[i] ?? -1;
    const trip = this.w.trips.get(id);
    const line = this.w.passengers.lineById(b.line[i] ?? -1);
    if (trip === undefined || line === undefined) {
      this.goBack(i);
      return;
    }
    const { path } = line;
    const seg = trip.seg;
    const along = b.along[i] ?? 0;
    // The next visit on from here, round the loop.
    const starts = this.w.paths.get(line.id)?.starts ?? pathStarts(this.w.host.network, path);
    const total = starts[path.edges.length] ?? 1;
    const here = (starts[seg] ?? 0) + along;
    let visit = 0;
    let bestAhead = Infinity;
    for (let k = 0; k < path.visitStop.length; k++) {
      const pos = (starts[path.visitSeg[k] ?? 0] ?? 0) + (path.visitAlong[k] ?? 0);
      const ahead = (((pos - here) % total) + total) % total;
      if (ahead < bestAhead) {
        bestAhead = ahead;
        visit = k;
      }
    }
    this.w.trips.delete(id);
    b.mode[i] = BusMode.line;
    b.seg[i] = seg;
    b.visit[i] = visit;
    b.flags[i] = 0;
  }

  /** Sends a bus back to its depot from where it is; riders still on walk on. */
  goBack(i: number): void {
    const b = this.w.buses;
    const depot = this.w.yards.depotById(b.depot[i] ?? -1);
    const before = this.edgeOf(i);
    this.dropRiders(i);
    if (depot === undefined || before < 0) {
      this.park(i);
      return;
    }
    const net = this.w.host.network;
    const along = b.along[i] ?? 0;
    const yard = b.yard[i] ?? 0;
    if (yard >= seconds(YARD_SECONDS)) {
      // Not yet set off from the shed: it stays there. Turned round, it would be put out on the street to come back in.
      this.park(i);
      return;
    }
    if (yard > 0) {
      // Still in the yard on the way out: turn round and drive back in.
      const id = b.id[i] ?? -1;
      const old = this.w.trips.get(id);
      const seg = b.seg[i] ?? 0;
      this.w.trips.set(id, {
        bus: id,
        edges: Int32Array.of(before),
        endAlong: along,
        seg: -1,
        ...(old?.track !== undefined && { track: old.track.slice(seg, seg + 1) }),
      });
      b.mode[i] = BusMode.back;
      b.seg[i] = 0;
      b.yard[i] = yard - seconds(YARD_SECONDS);
      b.flags[i] = 0;
      this.w.commands.changed();
      return;
    }
    let best: { edges: Int32Array; seconds: number; g: number; track?: Int16Array } | undefined;
    if (depot.mode === 'tram') {
      const way = this.w.yards.tramWay(
        [{ lane: this.w.yards.laneNow(i), along }],
        this.w.yards.gateLanes(depot),
      );
      best = way === undefined ? undefined : { ...way, g: this.w.tram.directed[way.to] ?? 0 };
    } else {
      for (const g of [2 * depot.edge, 2 * depot.edge + 1]) {
        const way = this.wayTo(before, along, g);
        if (way !== undefined && (best === undefined || way.seconds < best.seconds)) {
          best = { ...way, g };
        }
      }
    }
    if (best === undefined) {
      this.park(i);
      return;
    }
    const id = b.id[i] ?? -1;
    this.w.trips.set(id, {
      bus: id,
      edges: best.edges,
      endAlong: net.lanes.alongOf(best.g, 0.5),
      seg: -1,
      ...(best.track !== undefined && { track: best.track }),
    });
    b.mode[i] = BusMode.back;
    b.seg[i] = 0;
    b.hold[i] = 0;
    b.wait[i] = 0;
    b.flags[i] = 0;
    this.w.commands.changed();
  }

  /** At the gate on the way back: off the street and across the yard into the shed. */
  pullIn(i: number): void {
    // It keeps its place on the street until parked, like one pulling out; time queued on the street isn't time waited at the yard.
    this.w.buses.yard[i] = -seconds(YARD_SECONDS);
    this.w.buses.wait[i] = 0;
  }

  /** Into the depot: off the road, on no line, servicing from now. */
  park(i: number): void {
    const b = this.w.buses;
    this.dropRiders(i);
    this.moveLoad(this.edgeOf(i), -1, i);
    this.w.trips.delete(b.id[i] ?? -1);
    b.mode[i] = BusMode.depot;
    b.line[i] = -1;
    b.seg[i] = 0;
    b.along[i] = 0;
    b.visit[i] = 0;
    b.dwell[i] = 0;
    b.hold[i] = 0;
    b.wait[i] = 0;
    b.yard[i] = 0;
    b.load[i] = 0;
    b.flags[i] =
      ((b.condition[i] ?? 1) < DUE_CONDITION ? BusFlag.servicing : 0) |
      ((b.flags[i] ?? 0) & BusFlag.held);
    this.w.commands.changed();
  }

  /** Takes buses away for good (sold, or their depot closed); riders walk on. */
  removeBuses(gone: ReadonlySet<number>, sell: boolean): void {
    if (gone.size === 0) {
      return;
    }
    for (const i of gone) {
      this.dropRiders(i);
      this.moveLoad(this.edgeOf(i), -1, i);
      this.w.trips.delete(this.w.buses.id[i] ?? -1);
      if (sell) {
        const price = (this.w.yards.isTram(i) ? TRAM_COST : BUS_COST) * BUS_RESALE;
        this.w.moneyNow += price;
        this.w.statsNow.capitalSpent -= price;
      }
    }
    // Compact, keeping order.
    const b = this.w.buses;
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

  growBuses(): number {
    if (this.w.buses.count === this.w.buses.id.length) {
      this.w.buses = copyBuses(this.w.buses, Math.max(8, this.w.buses.count * 2));
    }
    return this.w.buses.count++;
  }

  /** Seconds for one bus to go round a line: from the last route rebuild, else at free flow. */
  roundTripOf(line: LineState): number {
    const known = this.w.headways.get(line.id)?.roundTrip;
    if (known !== undefined) {
      return known;
    }
    let total = 0;
    for (const leg of legSeconds(
      this.w.host.network,
      line.path,
      this.w.yards.freeTime(line.mode),
    )) {
      total += leg + PLANNED_DWELL;
    }
    this.w.headways.set(line.id, { headway: Infinity, roundTrip: total });
    return total;
  }

  /** Buses a line needs now for its headway, and that headway (0 with no service). */
  demand(line: LineState): { needs: number; target: number } {
    const target = targetHeadway(line, this.w.profile, this.w.period);
    const roundTrip = this.roundTripOf(line);
    const needs =
      target > 0 && Number.isFinite(roundTrip) && line.depot >= 0
        ? Math.ceil(roundTrip / target)
        : 0;
    return { needs, target };
  }

  /**
   * Matches each line's buses to its headway: sends a spare from the home
   * depot when it's short (a headway apart, sooner the shorter it is), takes
   * back a bus it was letting go, or lets the most worn go when it has too
   * many. Released buses go in from the stop nearest their depot.
   */
  dispatch(): void {
    const tick = this.w.host.tick;
    const period = servicePeriod(tick);
    if (period !== this.w.period) {
      this.w.period = period;
      this.w.commands.changed();
    }
    const b = this.w.buses;
    for (const line of [...this.w.lines]) {
      const { needs, target } = this.demand(line);
      if (this.w.needs.get(line.id) !== needs) {
        this.w.needs.set(line.id, needs);
        this.w.commands.changed();
      }
      let has = 0;
      const released: number[] = [];
      const serving: number[] = [];
      for (let i = 0; i < b.count; i++) {
        if (b.line[i] !== line.id) {
          continue;
        }
        if (this.serving(i)) {
          has++;
          serving.push(i);
        } else if (b.mode[i] === BusMode.line && ((b.flags[i] ?? 0) & BusFlag.release) !== 0) {
          released.push(i);
        }
      }
      if (has > needs) {
        serving.sort((x, z) => (b.condition[x] ?? 0) - (b.condition[z] ?? 0) || z - x);
        for (const i of serving.slice(0, has - needs)) {
          if (b.mode[i] === BusMode.out) {
            this.goBack(i);
          } else {
            b.flags[i] = (b.flags[i] ?? 0) | BusFlag.release;
          }
        }
        this.w.commands.changed();
      } else if (has < needs && released.length > 0) {
        const i = released[0] ?? 0;
        b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.release;
        this.w.commands.changed();
      } else if (has < needs && tick >= line.nextDispatch) {
        const spare = this.w.yards.sparesAt(line.depot)[0];
        if (spare !== undefined) {
          b.line[spare] = line.id;
          this.sendTowardsLine(spare, line);
          // Well short, they go out closer together and holding at stops spreads them.
          const next = tick + seconds(target * Math.max(has / needs, MIN_DISPATCH_SHARE));
          this.w.lines = this.w.lines.map((l) =>
            l.id === line.id ? { ...l, nextDispatch: next } : l,
          );
          this.w.commands.changed();
        }
      }
    }
  }
}
