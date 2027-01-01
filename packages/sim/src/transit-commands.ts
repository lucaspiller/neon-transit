import { MIN_STOP_GAP, samePath, withoutRepeats } from './transit-shared.ts';
import type { Command, VehicleMode } from './commands.ts';
import { planTramPath, tramTime } from './tram-track.ts';
import type { LinePath, LineState, StopState } from './transit.ts';
import { BUS_FIELD_NAMES, BusFlag, BusMode, planLinePath } from './transit.ts';
import { depotJunction } from './depot-junction.ts';
import { DEPOT_NO_ROOM } from './depot-lots.ts';
import { depotTrack } from './transit-track.ts';
import { roadTypes } from './tram-track.ts';
import { types } from '@neon-transit/roadlab/network.ts';
import {
  BUS_COST,
  DEFAULT_FARE,
  DEFAULT_HEADWAY,
  LINE_COLOURS,
  MAX_FARE,
  MAX_HEADWAY,
  MIN_HEADWAY,
  STOP_COST,
  STOP_SNAP,
  TRAM_COST,
} from './tuning.ts';
import type { BusNetwork } from './bus-network.ts';

/** What the player can do to the network: lay track, place stops, depots and lines, buy and sell buses. */
export class TransitCommands {
  private readonly w: BusNetwork;

  constructor(w: BusNetwork) {
    this.w = w;
  }

  /** Applies a command; returns whether the network changed (the route table must be rebuilt). */
  apply(command: Command): boolean {
    switch (command.type) {
      case 'closeStreet':
        this.w.reach.clear();
        this.w.meets.clear();
        this.replanAll();
        this.replanTrips();
        return true;
      case 'placeStop':
        return this.placeStop(command.x, command.y, command.side);
      case 'removeStop':
        return this.removeStop(command.stop);
      case 'createLine':
        return this.createLine(command.stops, command.mode ?? 'bus');
      case 'editLine':
        return this.editLine(command.line, command.stops);
      case 'removeLine':
        return this.removeLine(command.line);
      case 'setLineHeadway':
        return this.setLineHeadway(command.line, command.headway, command.periods ?? null);
      case 'setLineFare':
        return this.setLineFare(command.line, command.fare);
      case 'setLineDepot':
        return this.setLineDepot(command.line, command.depot);
      case 'placeDepot':
        return this.placeDepot(command.x, command.y, command.mode ?? 'bus');
      case 'removeDepot':
        return this.removeDepot(command.depot);
      case 'buyBuses':
        return this.buyBuses(command.depot, command.count);
      case 'sellBuses':
        return this.sellBuses(command.depot, command.count);
      case 'setServiceProfile':
        return this.setServiceProfile(command.factors);
      case 'sendBusToDepot':
        return this.sendBusToDepot(command.bus);
      case 'sellBus':
        return this.sellBus(command.bus);
      case 'layTrack':
        return this.w.trackWork.layTrack(command.road, command.lane);
      case 'linkTrack':
        return this.w.trackWork.linkTrack(command.from, command.to);
      case 'removeTrack':
        return this.w.trackWork.removeTrack(command.road, command.lane);
    }
  }

  busIndex(id: number): number {
    for (let i = 0; i < this.w.buses.count; i++) {
      if (this.w.buses.id[i] === id) {
        return i;
      }
    }
    return -1;
  }

  sendBusToDepot(id: number): boolean {
    const i = this.busIndex(id);
    if (i < 0) {
      return this.refuse(`No bus ${String(id)}`);
    }
    const b = this.w.buses;
    b.flags[i] = (b.flags[i] ?? 0) | BusFlag.held;
    if (b.mode[i] === BusMode.line || b.mode[i] === BusMode.out) {
      this.w.fleet.goBack(i);
      b.flags[i] = (b.flags[i] ?? 0) | BusFlag.held;
    }
    this.changed();
    return true;
  }

  sellBus(id: number): boolean {
    const i = this.busIndex(id);
    if (i < 0) {
      return this.refuse(`No bus ${String(id)}`);
    }
    this.w.fleet.removeBuses(new Set([i]), true);
    this.changed();
    return true;
  }

  placeStop(x: number, y: number, side: 1 | -1): boolean {
    const net = this.w.host.network;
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
    for (const s of this.w.stops) {
      // The other kerb is free: a stop each way at the same spot is how a line comes back.
      if (s.edge === best && s.side === side && Math.abs(s.t - t) * length < MIN_STOP_GAP) {
        return this.refuse('Too close to another stop');
      }
    }
    if (!this.spend(STOP_COST)) {
      return false;
    }
    this.w.stops.push({ id: this.w.nextStopId++, edge: best, t, side });
    this.changed();
    return true;
  }

  removeStop(id: number): boolean {
    if (!this.w.stops.some((s) => s.id === id)) {
      return this.refuse(`No stop ${String(id)}`);
    }
    this.w.stops = this.w.stops.filter((s) => s.id !== id);
    this.w.gaveUp.delete(id);
    for (const line of [...this.w.lines]) {
      if (!line.stops.includes(id)) {
        continue;
      }
      const rest = withoutRepeats(line.stops.filter((s) => s !== id));
      if (rest.length < 2 || !this.reroute(line, rest)) {
        this.removeLine(line.id);
      }
    }
    this.w.passengers.revalidate();
    this.changed();
    return true;
  }

  createLine(stopIds: readonly number[], mode: VehicleMode): boolean {
    const path = this.plan(stopIds, mode);
    if (path === undefined) {
      return false;
    }
    const id = this.w.nextLineId++;
    const colour = LINE_COLOURS[id % LINE_COLOURS.length] ?? 0xffffff;
    const line: LineState = {
      id,
      colour,
      stops: withoutRepeats(stopIds),
      fare: DEFAULT_FARE,
      path,
      depot: this.nearestDepot(path, mode),
      headway: DEFAULT_HEADWAY,
      periods: null,
      nextDispatch: this.w.host.tick,
      ...(mode === 'tram' && { mode }),
    };
    if (line.depot < 0) {
      this.w.notices.push(
        mode === 'tram'
          ? 'Place a tram depot on the track so this line can run'
          : 'Place a depot so this line can run',
      );
    }
    this.w.lines.push(line);
    this.w.paths.set(id, this.w.pathInfo(path));
    this.changed();
    return true;
  }

  editLine(id: number, stopIds: readonly number[]): boolean {
    const line = this.w.passengers.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    if (!this.reroute(line, stopIds)) {
      return false;
    }
    this.w.passengers.revalidate();
    this.changed();
    return true;
  }

  /** New stops for a line: its buses start again spread along the new path. */
  reroute(line: LineState, stopIds: readonly number[]): boolean {
    const path = this.plan(stopIds, line.mode ?? 'bus');
    if (path === undefined) {
      return false;
    }
    const onLine = this.w.fleet.busesOn(line.id);
    for (const i of onLine) {
      this.w.fleet.offRoad(i);
    }
    const updated: LineState = { ...line, stops: withoutRepeats(stopIds), path };
    this.w.lines = this.w.lines.map((l) => (l.id === line.id ? updated : l));
    this.w.paths.set(line.id, this.w.pathInfo(path));
    this.w.garages.forgetMeets(line.id);
    const taken: number[] = [];
    for (const i of onLine) {
      this.w.fleet.spreadOnto(i, updated, taken);
    }
    // Buses still driving out head for the new path's meeting point.
    for (let i = 0; i < this.w.buses.count; i++) {
      if (this.w.buses.line[i] === line.id && this.w.buses.mode[i] === BusMode.out) {
        this.w.fleet.sendTowardsLine(i, updated);
      }
    }
    return true;
  }

  removeLine(id: number): boolean {
    if (this.w.passengers.lineById(id) === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    this.w.ledgers.delete(id);
    for (let i = 0; i < this.w.buses.count; i++) {
      if (this.w.buses.line[i] === id && this.w.buses.mode[i] !== BusMode.depot) {
        this.w.fleet.goBack(i);
        this.w.buses.line[i] = -1;
      }
    }
    this.w.lines = this.w.lines.filter((l) => l.id !== id);
    this.w.paths.delete(id);
    this.w.garages.forgetMeets(id);
    this.w.passengers.revalidate();
    this.changed();
    return true;
  }

  setLineHeadway(
    id: number,
    headway: number,
    periods: readonly [number, number, number, number] | null,
  ): boolean {
    const line = this.w.passengers.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    const base = Math.min(Math.max(headway, MIN_HEADWAY), MAX_HEADWAY);
    const own =
      periods === null
        ? null
        : (periods.map((h) => (h > 0 ? Math.min(Math.max(h, MIN_HEADWAY), MAX_HEADWAY) : 0)) as [
            number,
            number,
            number,
            number,
          ]);
    this.w.lines = this.w.lines.map((l) =>
      l.id === id ? { ...l, headway: base, periods: own } : l,
    );
    this.changed();
    return true;
  }

  setLineDepot(id: number, depot: number): boolean {
    const line = this.w.passengers.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    const home = this.w.garages.depotById(depot);
    if (home === undefined) {
      return this.refuse(`No depot ${String(depot)}`);
    }
    if ((home.mode ?? 'bus') !== (line.mode ?? 'bus')) {
      return this.refuse(
        line.mode === 'tram' ? 'A tram line needs a tram depot' : 'A bus line needs a bus depot',
      );
    }
    this.w.lines = this.w.lines.map((l) => (l.id === id ? { ...l, depot } : l));
    this.changed();
    return true;
  }

  /**
   * Places a depot: cuts its road into its lots' street (the city is swapped by the host once
   * this command is done) and adds it. A tram depot's road is linked to the street's track both
   * ways; a street without track gets its middle lane each way laid, charged with the depot.
   */
  placeDepot(x: number, y: number, mode: VehicleMode): boolean {
    const taken = new Set(this.w.depots.flatMap((d) => d.lots));
    const result = depotJunction(this.w.host.city, x, y, taken, mode);
    if ('reason' in result) {
      return this.refuse(DEPOT_NO_ROOM);
    }
    const { city, junction, site, lots, cost, shed, capacity } = result;
    // A tram depot's street gets track where it has none: its middle lane each way, laid with it.
    let track = this.w.track;
    let trackCost = 0;
    if (mode === 'tram') {
      if (depotTrack(city, track, junction) === undefined) {
        const street = junction.split;
        const type = roadTypes(this.w.host.network)(street);
        const half = types[type].lanes / 2;
        const middle = [Math.ceil(half) - 1, Math.floor(half)].filter(
          (lane, k, all) =>
            all.indexOf(lane) === k &&
            this.w.trackWork.trackable(street, lane) === undefined &&
            this.w.tram.find(street, lane) < 0,
        );
        track = {
          ...track,
          lanes: [...track.lanes, ...middle.map((lane) => ({ road: street, lane }))],
        };
        trackCost = middle.reduce((sum, lane) => sum + this.w.trackWork.laneCost(street, lane), 0);
      }
      if (depotTrack(city, track, junction) === undefined) {
        return this.refuse("The street's track can't be linked to a depot there");
      }
    }
    if (!this.spend(cost + trackCost)) {
      return false;
    }
    if (track !== this.w.track) {
      this.w.trackWork.setTrack(track);
    }
    const id = this.w.nextDepotId++;
    this.w.depots.push({
      id,
      lot: site.lot,
      lots,
      shed,
      road: junction.road,
      spaces: capacity,
      ...(mode === 'tram' && { mode }),
    });
    this.w.lines = this.w.lines.map((l) =>
      l.depot < 0 && (l.mode ?? 'bus') === mode ? { ...l, depot: id } : l,
    );
    this.w.host.editCity(city, junction);
    this.changed();
    return true;
  }

  removeDepot(id: number): boolean {
    if (!this.w.depots.some((d) => d.id === id)) {
      return this.refuse(`No depot ${String(id)}`);
    }
    const gone = new Set<number>();
    for (let i = 0; i < this.w.buses.count; i++) {
      if (this.w.buses.depot[i] === id) {
        gone.add(i);
      }
    }
    this.w.fleet.removeBuses(gone, true);
    this.w.depots = this.w.depots.filter((d) => d.id !== id);
    this.w.reach.delete(id);
    this.w.meets.clear();
    this.w.lines = this.w.lines.map((l) =>
      l.depot === id ? { ...l, depot: this.nearestDepot(l.path, l.mode ?? 'bus') } : l,
    );
    this.w.passengers.revalidate();
    this.changed();
    return true;
  }

  buyBuses(id: number, wanted: number): boolean {
    const depot = this.w.garages.depotById(id);
    if (depot === undefined) {
      return this.refuse(`No depot ${String(id)}`);
    }
    const tram = depot.mode === 'tram';
    const room = depot.spaces - this.w.garages.ownedBy(id);
    if (room <= 0) {
      return this.refuse(`The depot holds ${String(depot.spaces)} ${tram ? 'trams' : 'buses'}`);
    }
    const count = Math.min(Math.max(0, Math.floor(wanted)), room);
    for (let n = 0; n < count; n++) {
      if (!this.spend(tram ? TRAM_COST : BUS_COST)) {
        break;
      }
      const i = this.w.fleet.growBuses();
      const b = this.w.buses;
      for (const name of BUS_FIELD_NAMES) {
        b[name][i] = 0;
      }
      b.id[i] = this.w.nextBusId++;
      b.line[i] = -1;
      b.depot[i] = id;
      b.mode[i] = BusMode.depot;
      b.condition[i] = 1;
    }
    this.changed();
    return count > 0;
  }

  sellBuses(id: number, wanted: number): boolean {
    if (this.w.garages.depotById(id) === undefined) {
      return this.refuse(`No depot ${String(id)}`);
    }
    const parked: number[] = [];
    for (let i = 0; i < this.w.buses.count; i++) {
      if (this.w.buses.depot[i] === id && this.w.buses.mode[i] === BusMode.depot) {
        parked.push(i);
      }
    }
    if (parked.length === 0) {
      return this.refuse('No buses in the depot to sell');
    }
    parked.sort(
      (a, z) => (this.w.buses.condition[a] ?? 0) - (this.w.buses.condition[z] ?? 0) || a - z,
    );
    this.w.fleet.removeBuses(new Set(parked.slice(0, Math.max(0, Math.floor(wanted)))), true);
    this.changed();
    return true;
  }

  setServiceProfile(factors: readonly number[]): boolean {
    this.w.profile = [0, 1, 2, 3].map((k) =>
      Math.min(Math.max(Math.round((factors[k] ?? 1) * 4) / 4, 0), 4),
    ) as [number, number, number, number];
    this.changed();
    return true;
  }

  /** The depot for `mode` nearest a path's first edge, as the crow flies; -1 with none. */
  nearestDepot(path: LinePath, mode: VehicleMode): number {
    const net = this.w.host.network;
    const n = net.tail[path.edges[0] ?? 0] ?? 0;
    let best = -1;
    let bestD = Infinity;
    for (const depot of this.w.depots) {
      if ((depot.mode ?? 'bus') !== mode) {
        continue;
      }
      const [gx, gy] = this.w.garages.ends(depot).junction;
      const d = Math.hypot(gx - net.x(n), gy - net.y(n));
      if (d < bestD) {
        bestD = d;
        best = depot.id;
      }
    }
    return best;
  }

  setLineFare(id: number, fare: number): boolean {
    const line = this.w.passengers.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    const clamped = Math.min(Math.max(Math.round(fare * 2) / 2, 0), MAX_FARE);
    this.w.lines = this.w.lines.map((l) => (l.id === id ? { ...l, fare: clamped } : l));
    this.changed();
    return true;
  }

  /** After streets change: buses driving out or back find their way again from where they are. */
  replanTrips(): void {
    const b = this.w.buses;
    for (let i = 0; i < b.count; i++) {
      const line = this.w.passengers.lineById(b.line[i] ?? -1);
      if (b.mode[i] === BusMode.out && line !== undefined) {
        this.w.fleet.sendTowardsLine(i, line);
      } else if (b.mode[i] === BusMode.back) {
        this.w.fleet.goBack(i);
      }
    }
  }

  /** Plans a path through stop ids, refusing with a notice when it can't. */
  plan(stopIds: readonly number[], mode: VehicleMode): LinePath | undefined {
    const ids = withoutRepeats(stopIds);
    const stops: StopState[] = [];
    for (const id of ids) {
      const stop = this.w.stops.find((s) => s.id === id);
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
    const path = this.planFor(mode, stops);
    if (path === undefined) {
      this.refuse(
        mode === 'tram'
          ? "Those stops can't be joined by linked track on their side of the street"
          : "Those stops can't be joined by road",
      );
    }
    return path;
  }

  planFor(mode: VehicleMode, stops: readonly StopState[]): LinePath | undefined {
    const net = this.w.host.network;
    return mode === 'tram'
      ? planTramPath(net, this.w.tram, tramTime(net, this.w.host.closed), stops)
      : planLinePath(net, this.w.host.closed, stops);
  }

  /** After streets close or open: lines take the best way round, or keep theirs if there's none. */
  replanAll(): void {
    for (const line of [...this.w.lines]) {
      const stops = line.stops
        .map((id) => this.w.stops.find((s) => s.id === id))
        .filter((s): s is StopState => s !== undefined);
      const path = this.planFor(line.mode ?? 'bus', stops);
      if (path !== undefined && !samePath(path, line.path)) {
        this.reroute(line, line.stops);
      }
    }
    this.changed();
  }

  refuse(message: string): false {
    this.w.notices.push(message);
    return false;
  }

  /** No credit limit yet: money may go as negative as building takes it. */
  spend(cost: number): boolean {
    this.w.moneyNow -= cost;
    this.w.statsNow.capitalSpent += cost;
    return true;
  }

  changed(): void {
    this.w.version++;
    this.w.view = undefined;
  }
}
