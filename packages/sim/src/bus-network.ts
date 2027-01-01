import { TransitCommands } from './transit-commands.ts';
import { insertSorted } from './transit-shared.ts';
import type {
  BusOutput,
  FleetOutput,
  LineLedgerView,
  Meet,
  TransitView,
  VehiclePlace,
} from './transit-shared.ts';
import { TransitTrack, depotTrack } from './transit-track.ts';
import { TransitDepots } from './transit-depots.ts';
import { TransitFleet } from './transit-fleet.ts';
import { TransitRunning } from './transit-running.ts';
import { TransitRiders } from './transit-riders.ts';
import { TransitOutputs } from './transit-outputs.ts';
import type { Traffic } from './traffic.ts';
import type { City, Hasher } from '@neon-transit/core';
import { stopDirected } from '@neon-transit/core';
import type { Citizens } from './citizens.ts';
import type { Crossings } from './crossings.ts';
import { Phase } from './citizens.ts';
import type { Command } from './commands.ts';
import type { DepotJunction } from './depot-junction.ts';
import type { Signals } from './signals.ts';
import type { TrackState } from './tram-track.ts';
import { NO_TRACK, TramTrack, railPaths, trackOffsets, trackSignals } from './tram-track.ts';
import type { RoadNetwork } from './network.ts';
import type { RouteTable } from './router.ts';
import type {
  BusTrip,
  Buses,
  DepotState,
  LineLedger,
  LinePath,
  LineState,
  SavedTransitInputs,
  StopGaveUp,
  StopState,
  TransitInputs,
  TransitSnapshot,
  TransitStats,
} from './transit.ts';
import {
  BUS_FIELD_NAMES,
  PLANNED_DWELL,
  busLanes,
  copyBuses,
  legSeconds,
  pathStarts,
  stopAlong,
} from './transit.ts';
import { servicePeriod } from './depots.ts';
import type { KerbStretch } from './parking.ts';
import { DEFAULT_HEADWAY, MAX_HEADWAY, MIN_HEADWAY } from './tuning.ts';
import type { Zones } from './zones.ts';
import type { Connector } from './lanes.ts';

export * from './transit-shared.ts';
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
  /** Who has each pedestrian crossing: buses give way like cars. */
  readonly crossings: Crossings;
  /**
   * Asks for the city to be swapped for `city`, with a depot's junction cut into a street (see
   * DepotJunction). The simulation does it once the command being applied is done, and then
   * calls the bus network's cityEdited.
   */
  editCity(city: City, edit: DepotJunction): void;
  /** Current car speed on a directed edge for its load, m/s. */
  carSpeedOn(d: number): number;
  /**
   * Where a vehicle is drawn `along` metres into d's lane, come off `from`
   * (see StreetLanes.place): offsets are metres right of travel; `axles`
   * and `through` as there.
   */
  place(
    from: number,
    leave: number,
    d: number,
    enter: number,
    exit: number,
    along: number,
    axles?: number,
    through?: Connector,
  ): VehiclePlace;
  /** Where a vehicle in traffic's lanes is drawn (lanes by rank, part way over to rankTo), as cars are. */
  placeRanked(
    from: number,
    fromLane: number,
    d: number,
    rank: number,
    rankTo: number,
    shift: number,
    speed: number,
    along: number,
    front: number,
  ): VehiclePlace;
  /** Wake a citizen at a tick (they're also woken early only if rescheduled). */
  schedule(c: number, tick: number): void;
  /** Send a citizen walking from a street node to their destination. */
  walkOn(c: number, node: number): void;
  /** Send a citizen off a bus at a stop, walking from the kerb there, once they're out of the door at tick `off`. */
  walkFrom(c: number, stop: StopState, off: number): void;
}

export interface Economy {
  readonly money: number;
  /** Always false: kept for the credit limit that comes later (none for now). */
  readonly locked: boolean;
  readonly stats: Readonly<TransitStats>;
}

/**
 * The player's stops, lines and buses, the passengers on them and the
 * money. Lives inside a Simulation, which owns the citizens and the roads.
 */
export class BusNetwork {
  /** The parts of the network (see each class). */
  readonly commands: TransitCommands;
  readonly trackWork: TransitTrack;
  readonly garages: TransitDepots;
  readonly fleet: TransitFleet;
  readonly running: TransitRunning;
  readonly passengers: TransitRiders;
  readonly outputs: TransitOutputs;
  readonly host: TransitHost;
  stops: StopState[];
  lines: LineState[];
  depots: DepotState[];
  buses: Buses;
  track: TrackState;
  /** The laid track as a graph trams route over; rebuilt when track changes. */
  tram: TramTrack;
  /** Paths through junctions along the rails (see railPaths). */
  rails: Map<string, Connector>;
  /** The traffic lights with this track (see trackSignals); traffic takes them each tick. */
  signals: Signals;
  /** Trips of buses driving out or back, by bus id. */
  readonly trips = new Map<number, BusTrip>();
  /**
   * By tram id: the trip out it just joined its line from, kept while its back cars are still on
   * the way in (the depot's road and the junction onto the line), so they are drawn following it
   * and not back along the line. Only for drawing: not saved, and nothing the sim decides reads it.
   */
  readonly tails = new Map<number, BusTrip>();
  profile: [number, number, number, number];
  nextStopId: number;
  nextLineId: number;
  nextDepotId: number;
  nextBusId: number;
  moneyNow: number;
  /** No credit limit for now, so never locked; a save made while locked loads unlocked. */
  private readonly lockedNow = false;
  readonly statsNow: TransitStats;
  /** Waiting citizens per stop id, by (start of wait, citizen). Rebuilt from citizens on load. */
  readonly queues = new Map<number, number[]>();
  /** Riders per bus id, by citizen. Rebuilt from citizens on load. */
  readonly riders = new Map<number, number[]>();
  /** Per line: metres to the start of each path edge, and its lanes (busLanes). */
  readonly paths = new Map<number, { starts: Float64Array; lanes: Float32Array }>();
  headways = new Map<number, { headway: number; roundTrip: number }>();
  /** Per depot: free-flow seconds from its gate to each node, and from each node to it. Dropped when streets change. */
  readonly reach = new Map<number, { from: Float64Array; to: Float64Array }>();
  /** Per line and depot ("line:depot"): where buses join the line and leave it. Dropped when either changes. */
  readonly meets = new Map<string, Meet>();
  /** Buses each line needs now, from the last dispatch. */
  readonly needs = new Map<number, number>();
  /** Takings and costs per line id. */
  readonly ledgers = new Map<number, LineLedger>();
  /** This tick's traffic, and each bus's slot in it by id (see addTraffic). */
  traffic: Traffic | undefined;
  readonly slotOf = new Map<number, number>();
  /** People who gave up waiting, per stop id. */
  readonly gaveUp = new Map<number, StopGaveUp>();
  period: number;
  notices: string[] = [];
  version = 1;
  view: TransitView | undefined;

  constructor(host: TransitHost, snapshot: TransitSnapshot) {
    this.commands = new TransitCommands(this);
    this.trackWork = new TransitTrack(this);
    this.garages = new TransitDepots(this);
    this.fleet = new TransitFleet(this);
    this.running = new TransitRunning(this);
    this.passengers = new TransitRiders(this);
    this.outputs = new TransitOutputs(this);
    this.host = host;
    this.stops = snapshot.stops.map((s) => ({ ...s }));
    this.lines = snapshot.lines.map((l) => ({ ...l, stops: [...l.stops] }));
    this.depots = snapshot.depots.map((d) => ({ ...d }));
    this.buses = copyBuses(snapshot.buses, Math.max(8, snapshot.buses.count));
    this.track = snapshot.track ?? NO_TRACK;
    this.tram = new TramTrack(host.network, this.track);
    this.rails = railPaths(this.host.city, this.track);
    this.signals = trackSignals(this.host.city, this.track);
    for (const trip of snapshot.trips) {
      this.trips.set(trip.bus, { ...trip, edges: Int32Array.from(trip.edges) });
    }
    for (const l of snapshot.ledgers ?? []) {
      this.ledgers.set(l.line, {
        line: l.line,
        today: { ...l.today },
        yesterday: { ...l.yesterday },
        total: { ...l.total },
      });
    }
    for (const g of snapshot.gaveUp ?? []) {
      this.gaveUp.set(g.stop, { ...g });
    }
    this.profile = [...snapshot.profile];
    this.nextStopId = snapshot.nextStopId;
    this.nextLineId = snapshot.nextLineId;
    this.nextDepotId = snapshot.nextDepotId;
    this.nextBusId = snapshot.nextBusId;
    this.moneyNow = snapshot.money;
    this.statsNow = { ...snapshot.stats };
    this.period = servicePeriod(host.tick);
    // Calls in metres into each lane: a save from before Road Lab's lanes had them along the street.
    this.lines = this.lines.map((line) => {
      const { path } = line;
      const visitAlong = Float64Array.from(path.visitStop, (id, k) => {
        const stop = this.passengers.stopById(id);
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
        this.passengers.enqueue(c, ctz.stop[c] ?? -1);
      } else if (ctz.phase[c] === Phase.ride) {
        insertSorted(this.passengers.listFor(this.riders, ctz.bus[c] ?? -1), c, () => 0);
      }
    }
    // Buses are on the roads: count them into the load.
    for (let i = 0; i < this.buses.count; i++) {
      const d = this.fleet.edgeOf(i);
      if (d >= 0) {
        host.load[d] = (host.load[d] ?? 0) + this.garages.roadShare(i, d);
      }
    }
    // A line from a version 4 save went there and back past both kerbs: plan it as a round trip.
    for (const line of [...this.lines]) {
      if (!this.callsFromKerbs(line) && !this.commands.reroute(line, line.stops)) {
        this.commands.removeLine(line.id);
      }
    }
    // A save from before depots: give it one, and turn its bus counts into headways.
    if (this.lines.some((l) => l.headway <= 0)) {
      this.addFirstDepot();
    }
  }

  /**
   * Lines from a version 5 save had buses and no depot, and a depot now needs a junction cut
   * into the city, which a save being loaded can't have: the buses stay out on their lines,
   * owned by no depot, and each line runs at its old headway, with no depot to send more from
   * till the player places one.
   */
  private addFirstDepot(): void {
    const time = this.garages.freeTime();
    this.lines = this.lines.map((line) => {
      if (line.headway > 0) {
        return line;
      }
      const count = this.fleet.busesOn(line.id).length;
      let roundTrip = 0;
      for (const leg of legSeconds(this.host.network, line.path, time)) {
        roundTrip += leg + PLANNED_DWELL;
      }
      const headway =
        count > 0 && Number.isFinite(roundTrip)
          ? Math.min(Math.max(Math.round(roundTrip / count / 30) * 30, MIN_HEADWAY), MAX_HEADWAY)
          : DEFAULT_HEADWAY;
      return { ...line, depot: -1, headway };
    });
    this.commands.changed();
  }

  /** Whether a line's path calls at each of its stops once, in order, driving past its kerb. */
  private callsFromKerbs(line: LineState): boolean {
    const { visitStop, visitSeg, edges } = line.path;
    return (
      visitStop.length === line.stops.length &&
      line.stops.every((id, k) => {
        const stop = this.passengers.stopById(id);
        return (
          stop !== undefined &&
          visitStop[k] === id &&
          edges[visitSeg[k] ?? 0] === stopDirected(stop.edge, stop.side)
        );
      })
    );
  }

  pathInfo(path: LinePath): { starts: Float64Array; lanes: Float32Array } {
    const net = this.host.network;
    const lanes =
      path.track === undefined ? busLanes(net, path) : trackOffsets(net, path.edges, path.track);
    return { starts: pathStarts(net, path, lanes), lanes };
  }

  get money(): number {
    return this.moneyNow;
  }

  get busCount(): number {
    return this.buses.count;
  }

  /** Mean condition of every bus, parked or out; 1 with none. */
  meanCondition(): number {
    let sum = 0;
    for (let i = 0; i < this.buses.count; i++) {
      sum += this.buses.condition[i] ?? 1;
    }
    return this.buses.count > 0 ? sum / this.buses.count : 1;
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

  // --- Track ---

  // --- Depots ---

  // --- Trams ---

  // --- Buses ---

  // --- Passengers ---

  /** Changes whenever stops, lines, depots or track do. */
  get networkVersion(): number {
    return this.version;
  }

  // --- Routes ---

  // --- Output ---

  // --- Saving ---

  snapshot(): TransitSnapshot {
    return {
      stops: this.stops.map((s) => ({ ...s })),
      lines: this.lines.map((l) => ({ ...l, stops: [...l.stops] })),
      depots: this.depots.map((d) => ({ ...d })),
      buses: copyBuses(this.buses),
      trips: [...this.trips.values()]
        .sort((a, z) => a.bus - z.bus)
        .map((t) => ({ ...t, edges: Int32Array.from(t.edges) })),
      track: {
        lanes: this.track.lanes.map((l) => ({ ...l })),
        links: this.track.links.map((l) => ({ ...l, a: { ...l.a }, b: { ...l.b } })),
      },
      profile: [...this.profile],
      ledgers: [...this.ledgers.values()]
        .sort((a, z) => a.line - z.line)
        .map((l) => ({
          line: l.line,
          today: { ...l.today },
          yesterday: { ...l.yesterday },
          total: { ...l.total },
        })),
      gaveUp: [...this.gaveUp.values()].sort((a, z) => a.stop - z.stop).map((g) => ({ ...g })),
      nextStopId: this.nextStopId,
      nextLineId: this.nextLineId,
      nextDepotId: this.nextDepotId,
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
      h.number(l.depot).number(l.headway).number(l.nextDispatch);
      if (l.path.track !== undefined) {
        h.bytes(l.path.track);
      }
      for (const p of l.periods ?? [-1]) {
        h.number(p);
      }
    }
    h.number(this.depots.length);
    for (const d of this.depots) {
      h.number(d.id).number(d.lot).number(d.road).number(d.spaces);
      if (d.mode === 'tram') {
        h.number(1);
      }
    }
    // Track only once there is some, so a city without it hashes as before.
    if (this.track.lanes.length > 0) {
      h.number(this.track.lanes.length);
      for (const l of this.track.lanes) {
        h.number(l.road).number(l.lane);
      }
      h.number(this.track.links.length);
      for (const { a, b } of this.track.links) {
        for (const p of [a, b]) {
          h.number(p.road)
            .number(p.lane ?? -1)
            .number(p.t);
        }
      }
    }
    for (const f of this.profile) {
      h.number(f);
    }
    const trips = [...this.trips.values()].sort((a, z) => a.bus - z.bus);
    h.number(trips.length);
    for (const t of trips) {
      h.number(t.bus).number(t.endAlong).number(t.seg).bytes(t.edges);
      if (t.track !== undefined) {
        h.bytes(t.track);
      }
    }
    const ledgers = [...this.ledgers.values()].sort((a, z) => a.line - z.line);
    h.number(ledgers.length);
    for (const l of ledgers) {
      h.number(l.line);
      for (const day of [l.today, l.yesterday, l.total]) {
        h.number(day.boardings).number(day.fares).number(day.costs);
      }
    }
    const gaveUp = [...this.gaveUp.values()].sort((a, z) => a.stop - z.stop);
    h.number(gaveUp.length);
    for (const g of gaveUp) {
      h.number(g.stop).number(g.today).number(g.yesterday);
    }
    h.number(this.buses.count);
    for (const name of BUS_FIELD_NAMES) {
      h.bytes(this.buses[name].subarray(0, this.buses.count));
    }
    h.number(this.nextStopId)
      .number(this.nextLineId)
      .number(this.nextDepotId)
      .number(this.nextBusId);
    h.number(this.moneyNow).number(0); // the locked flag, always 0 until there is a credit limit
    for (const value of Object.values(this.statsNow) as number[]) {
      h.number(value);
    }
  }

  /**
   * Called on the rebuilt bus network once the simulation has swapped in a city with a depot's
   * junction cut into a street (see Simulation.editCity): the stops, lines and buses are already
   * carried over, so this is for what the network keeps beyond them: a tram depot's road gets its
   * track, linked to the street's.
   */
  cityEdited(edit: DepotJunction): void {
    if (this.depots.some((d) => d.road === edit.road && d.mode === 'tram')) {
      const track = depotTrack(this.host.city, this.track, edit);
      if (track !== undefined) {
        this.trackWork.setTrack(track);
      }
    }
  }

  apply(command: Command): boolean {
    return this.commands.apply(command);
  }

  addTraffic(traffic: Traffic): void {
    traffic.signals = this.signals;
    this.running.addTraffic(traffic);
  }

  step(): void {
    this.running.step();
  }

  countCrossings(crossings: Crossings): void {
    this.running.countCrossings(crossings);
  }

  startWalkToStop(c: number): boolean {
    return this.passengers.startWalkToStop(c);
  }

  peekTowardStop(c: number, at: number, state: number): number {
    return this.passengers.peekTowardStop(c, at, state);
  }

  nextTowardStop(c: number, at: number, state: number): number {
    return this.passengers.nextTowardStop(c, at, state);
  }

  giveUpWaiting(c: number): void {
    this.passengers.giveUpWaiting(c);
  }

  kerbStretches(): KerbStretch[] {
    return this.passengers.kerbStretches();
  }

  stopById(id: number): StopState | undefined {
    return this.passengers.stopById(id);
  }

  stopPosition(stopId: number): [number, number] {
    return this.passengers.stopPosition(stopId);
  }

  inputs(driveTime: Float32Array): TransitInputs {
    return this.passengers.inputs(driveTime);
  }

  /** See TransitRiders.save. */
  saveInputs(inputs: TransitInputs): SavedTransitInputs {
    return this.passengers.save(inputs);
  }

  /** See TransitRiders.restore. */
  restoreInputs(saved: SavedTransitInputs): TransitInputs {
    return this.passengers.restore(saved);
  }

  transitView(): TransitView {
    return this.outputs.transitView();
  }

  stopGaveUp(): Uint16Array {
    return this.outputs.stopGaveUp();
  }

  lineLedgers(): LineLedgerView[] {
    return this.outputs.lineLedgers();
  }

  fleetOutput(): FleetOutput {
    return this.outputs.fleetOutput();
  }

  ridersOn(busId: number): { citizen: number; alight: number; boardedTick: number }[] {
    return this.outputs.ridersOn(busId);
  }

  waiting(out?: Uint16Array): Uint16Array {
    return this.outputs.waiting(out);
  }

  busOutput(): BusOutput {
    return this.outputs.busOutput();
  }
}
