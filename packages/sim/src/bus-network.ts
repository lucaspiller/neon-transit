import type { Traffic } from './traffic.ts';
import { MAX_AHEAD, NO_LANE, PICK_LANE, SHORT_STREET, VehicleKind } from './traffic.ts';
import type { City, Hasher, StreetKind } from '@neon-transit/core';
import {
  cityRoads,
  heightAt,
  SEA_LEVEL,
  SECONDS_PER_TICK,
  PAVEMENT_CENTRE,
  stopDirected,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  TICKS_PER_SECOND,
  PortableMath,
} from '@neon-transit/core';
import type { Citizens } from './citizens.ts';
import type { Body, Crossings } from './crossings.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import type { Command, TrackPick, VehicleMode } from './commands.ts';
import { joinTram, planTramLink, trackConnection } from '@neon-transit/roadlab/tram.ts';
import { types } from '@neon-transit/roadlab/network.ts';
import type { TrackState } from './tram-track.ts';
import {
  laneRight,
  NO_TRACK,
  railPaths,
  planTramPath,
  reservedTrack,
  roadTypes,
  trackOffsets,
  tramFreeSpeed,
  TramTrack,
  tramTime,
} from './tram-track.ts';
import type { RoadNetwork } from './network.ts';
import type { RouteTable } from './router.ts';
import type {
  Buses,
  BusTrip,
  DepotState,
  LineDay,
  LineLedger,
  LinePath,
  LineState,
  StopGaveUp,
  StopState,
  TransitInputs,
  TransitLineInput,
  TransitSnapshot,
  TransitStats,
} from './transit.ts';
import {
  BUS_FIELD_NAMES,
  BusFlag,
  BusMode,
  busFreeSpeed,
  busTime,
  climbShare,
  copyBuses,
  edgesBetween,
  legSeconds,
  busLanes,
  pathStarts,
  planLinePath,
  PLANNED_DWELL,
  stopAlong,
  stopNode,
} from './transit.ts';
import { depotDistances, depotSite, servicePeriod, targetHeadway } from './depots.ts';
import type { KerbStretch } from './parking.ts';
import {
  BUS_BODY,
  STOP_BAY_MARGIN,
  CREEP_SPEED,
  BUS_CAPACITY,
  BUS_CAR_EQUIVALENT,
  BUS_COST,
  BUS_HOURLY_COST,
  BUS_RESALE,
  BUS_HOLD_MAX,
  BUS_HOLD_SHARE,
  BUS_TOP_SPEED,
  DEFAULT_FARE,
  DEFAULT_HEADWAY,
  DEPOT_SPACES,
  DUE_CONDITION,
  DUE_DETOUR,
  DWELL_BASE,
  DWELL_PER_PASSENGER,
  BUS_DOORS,
  DOOR_OPEN,
  LINE_COLOURS,
  MAX_HEADWAY,
  MIN_DISPATCH_SHARE,
  MIN_HEADWAY,
  PARKED_COST_SHARE,
  SERVICE_PER_HOUR,
  URGENT_CONDITION,
  WEAR_FULL_LOAD,
  WEAR_PER_KM,
  WORN_RIDE_PENALTY,
  WORN_SPEED_SHARE,
  YARD_SECONDS,
  YARD_WAIT_MAX,
  YARD_MOUTH,
  CAR_DRIVE,
  MAX_FARE,
  MAX_STOP_WAIT,
  STOP_COST,
  STOP_SNAP,
  TRACK_COST_PER_METRE,
  TRACK_RESALE,
  TRAM_CAPACITY,
  TRAM_CAR_EQUIVALENT,
  TRAM_CAR_LENGTH,
  TRAM_CAR_SPACING,
  TRAM_BODY,
  TRAM_CARS,
  WALK_SPEED,
  TRAM_COST,
  TRAM_HOURLY_COST,
  TRAM_TOP_SPEED,
} from './tuning.ts';
import type { Zones } from './zones.ts';
import type { Connector } from './lanes.ts';
import { railKey } from './lanes.ts';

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
  /** Whether a car is within r metres of the stretch from (ax, ay) to (bx, by). */
  carsNear(ax: number, ay: number, bx: number, by: number, r: number): boolean;
  /** Wake a citizen at a tick (they're also woken early only if rescheduled). */
  schedule(c: number, tick: number): void;
  /** Send a citizen walking from a street node to their destination. */
  walkOn(c: number, node: number): void;
  /** Send a citizen off a bus at a stop, walking from the kerb there, once they're out of the door at tick `off`. */
  walkFrom(c: number, stop: StopState, off: number): void;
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
  /**
   * Its build-out, where kerb parking is: the pavement brought out over the
   * parking strip, metres along the street as Road Lab measures it, from → to.
   * Or at a tram stop on a boulevard, an island platform in its planted
   * middle (`island`). Null where there's neither.
   */
  readonly buildOut: {
    readonly from: number;
    readonly to: number;
    readonly island?: true;
  } | null;
}

/** A line as the views draw it. */
export interface LineView {
  readonly id: number;
  /** What runs it: buses, or trams on laid track. */
  readonly mode: VehicleMode;
  /** 0xRRGGBB. */
  readonly colour: number;
  readonly stops: readonly number[];
  readonly fare: number;
  /** Buses out on the line now, or driving out to it ("has"). */
  readonly buses: number;
  /** Buses the line needs now: round trip over the target headway, rounded up. 0 with no service. */
  readonly needs: number;
  /** Home depot id, -1 with none. */
  readonly depot: number;
  /** Base headway, real seconds, before the service profile stretches it. */
  readonly baseHeadway: number;
  /** The line's own headway per period (ServicePeriod order, 0 for none), or null when it follows the profile. */
  readonly periods: readonly [number, number, number, number] | null;
  /** Headway the line runs at in the current period, real seconds; 0 when it has no service now. */
  readonly targetHeadway: number;
  /** Seconds between buses with the buses it has, at the last route rebuild; Infinity with none. */
  readonly headway: number;
  /** Seconds for one bus to go round, at the last route rebuild. */
  readonly roundTrip: number;
  /** The most buses it needs in any service period. */
  readonly peakNeeds: number;
  /** Metres round the loop. */
  readonly length: number;
  /** Each call in order, with seconds after the first call a bus gets there (free flow, planned dwells). */
  readonly visits: readonly { readonly stop: number; readonly offset: number }[];
  /** Per depot: seconds to drive from it to where its buses would join this line; Infinity with no way. */
  readonly depotTimes: readonly { readonly depot: number; readonly seconds: number }[];
  /** Mean condition of its buses (1 fresh, 0 worn out); 1 with none. */
  readonly condition: number;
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

/** A depot as the views draw it. */
export interface DepotView {
  readonly id: number;
  /** What it keeps: buses, or trams. */
  readonly mode: VehicleMode;
  readonly lot: number;
  /** The lot's centre, and its height. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The street edge it fronts, and the gate: the middle of that edge's centre line. */
  readonly edge: number;
  readonly gateX: number;
  readonly gateY: number;
  readonly spaces: number;
  /** Buses it owns, wherever they are. */
  readonly buses: number;
  /** Buses standing in it now. */
  readonly inDepot: number;
  /** Of those, ones fit to go out (condition at least DUE_CONDITION). */
  readonly spares: number;
  /** Line ids that have it as home. */
  readonly lines: readonly number[];
}

/** The player's network as plain data; `version` changes whenever any of it does. */
export interface TransitView {
  readonly version: number;
  readonly stops: readonly StopView[];
  readonly lines: readonly LineView[];
  readonly depots: readonly DepotView[];
  /** Tram track laid, in Road Lab's terms (see tram-track.ts). */
  readonly track: TrackState;
  /** The city's service profile: per period (ServicePeriod order), the headway factor, 0 for none. */
  readonly profile: readonly [number, number, number, number];
  /** The service period now (a ServicePeriod). */
  readonly period: number;
  /** The colour the next line made will get, for drawing it before it exists. */
  readonly nextLineColour: number;
}

export interface Economy {
  readonly money: number;
  /** Always false: kept for the credit limit that comes later (none for now). */
  readonly locked: boolean;
  readonly stats: Readonly<TransitStats>;
}

/** Where a line and a depot meet: the visits buses join and leave by, and the drive each way, seconds. */
interface Meet {
  joinVisit: number;
  leaveVisit: number;
  outSeconds: number;
  backSeconds: number;
}

const seconds = (s: number): number => Math.max(1, Math.round(s * TICKS_PER_SECOND));
/** Stops on one street closer than this are refused. */
const MIN_STOP_GAP = 25;

/** Metres a build-out keeps from a crossing: Road Lab drops the kerb 3 m either side of one. */
const CROSSING_RAMP = 3.5;

/**
 * The kerb a stop keeps clear of parking: where its bus stands (its tram
 * with `tram`), and STOP_BAY_MARGIN past either end.
 */
export function stopStretch(network: RoadNetwork, stop: StopState, tram: boolean): KerbStretch {
  const d = stopDirected(stop.edge, stop.side);
  const along = stopAlong(network, stop, d);
  const body = tram ? TRAM_BODY : BUS_BODY;
  return {
    d,
    from: along - body.back - STOP_BAY_MARGIN,
    to: along + body.front + STOP_BAY_MARGIN,
  };
}

/**
 * A stop's build-out: its stretch of kerb (stopStretch) as metres along
 * its street as Road Lab measures it, from → to, kept to the street's lanes
 * so it stays clear of junctions and crossings. On a street with a parking
 * strip, the kerb brought out over it. At a tram stop on a boulevard's
 * planted middle, an island platform beside the tram in the middle's other
 * half, if no track is laid there (`island`). Otherwise null, as where too
 * little of it fits.
 */
export function stopBuildOut(
  network: RoadNetwork,
  stop: StopState,
  tram: boolean,
  track: TrackState = NO_TRACK,
): StopView['buildOut'] {
  const lanes = network.lanes;
  const { d, from, to } = stopStretch(network, stop, tram);
  // The middle's two track slots: 3 runs from → to, 2 back (Road Lab's lane numbers).
  const other = (d & 1) === 0 ? 2 : 3;
  const island =
    tram &&
    reservedTrack(network, d) &&
    !track.lanes.some((lane) => lane.road === stop.edge && lane.lane === other);
  if (!island && (lanes.parkingRight[stop.edge] ?? 0) <= 0) {
    return null;
  }
  const a = Math.max(from, 0);
  const b = Math.min(to, lanes.laneLength(d));
  if (b - a < 2 * STOP_BAY_MARGIN) {
    return null;
  }
  const start = lanes.laneStart[stop.edge] ?? 0;
  const end = lanes.laneEnd[stop.edge] ?? 0;
  const [sa, sb] = (d & 1) === 0 ? [start + a, start + b] : [end - b, end - a];
  // Clear of the crossing at either end and the kerb Road Lab drops beside it.
  const e = stop.edge;
  const lo = Math.max(sa, (lanes.crossFar[2 * e] ?? 0) + CROSSING_RAMP);
  const hi = Math.min(
    sb,
    (lanes.roadLength[e] ?? 0) - (lanes.crossFar[2 * e + 1] ?? 0) - CROSSING_RAMP,
  );
  if (hi - lo < 2 * STOP_BAY_MARGIN) {
    return null;
  }
  return island ? { from: lo, to: hi, island: true } : { from: lo, to: hi };
}

/**
 * The player's stops, lines and buses, the passengers on them and the
 * money. Lives inside a Simulation, which owns the citizens and the roads.
 */
export class BusNetwork {
  private readonly host: TransitHost;
  private stops: StopState[];
  private lines: LineState[];
  private depots: DepotState[];
  private buses: Buses;
  private track: TrackState;
  /** The laid track as a graph trams route over; rebuilt when track changes. */
  private tram: TramTrack;
  /** Paths through junctions along the rails (see railPaths). */
  private rails: Map<string, Connector>;
  /** Trips of buses driving out or back, by bus id. */
  private readonly trips = new Map<number, BusTrip>();
  private profile: [number, number, number, number];
  private nextStopId: number;
  private nextLineId: number;
  private nextDepotId: number;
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
  /** Per depot: free-flow seconds from its gate to each node, and from each node to it. Dropped when streets change. */
  private readonly reach = new Map<number, { from: Float64Array; to: Float64Array }>();
  /** Per line and depot ("line:depot"): where buses join the line and leave it. Dropped when either changes. */
  private readonly meets = new Map<string, Meet>();
  /** Buses each line needs now, from the last dispatch. */
  private readonly needs = new Map<number, number>();
  /** Takings and costs per line id. */
  private readonly ledgers = new Map<number, LineLedger>();
  /** This tick's traffic, and each bus's slot in it by id (see addTraffic). */
  private traffic: Traffic | undefined;
  private readonly slotOf = new Map<number, number>();
  /** People who gave up waiting, per stop id. */
  private readonly gaveUp = new Map<number, StopGaveUp>();
  private period: number;
  private notices: string[] = [];
  private version = 1;
  private view: TransitView | undefined;

  constructor(host: TransitHost, snapshot: TransitSnapshot) {
    this.host = host;
    this.stops = snapshot.stops.map((s) => ({ ...s }));
    this.lines = snapshot.lines.map((l) => ({ ...l, stops: [...l.stops] }));
    this.depots = snapshot.depots.map((d) => ({ ...d }));
    this.buses = copyBuses(snapshot.buses, Math.max(8, snapshot.buses.count));
    this.track = snapshot.track ?? NO_TRACK;
    this.tram = new TramTrack(host.network, this.track);
    this.rails = railPaths(this.host.city, this.track);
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
    for (let i = 0; i < this.buses.count; i++) {
      const d = this.edgeOf(i);
      if (d >= 0) {
        host.load[d] = (host.load[d] ?? 0) + this.roadShare(i, d);
      }
    }
    // A line from a version 4 save went there and back past both kerbs: plan it as a round trip.
    for (const line of [...this.lines]) {
      if (!this.callsFromKerbs(line) && !this.reroute(line, line.stops)) {
        this.removeLine(line.id);
      }
    }
    // A save from before depots: give it one, and turn its bus counts into headways.
    if (this.lines.some((l) => l.headway <= 0)) {
      this.addFirstDepot();
    }
  }

  /**
   * Lines from a version 5 save had buses and no depot. A free depot goes on
   * the eligible lot nearest the first line's first stop, every bus joins
   * it (still out on its line), and each line runs at its old headway.
   */
  private addFirstDepot(): void {
    const first = this.lines[0];
    const [x, y] = this.stopPosition(first?.stops[0] ?? -1);
    let site: ReturnType<typeof depotSite>;
    for (let r = 1; r <= 64 && site === undefined; r *= 2) {
      // Search outwards: depotSite only looks within DEPOT_SNAP of the point.
      for (let k = 0; k < 8 && site === undefined; k++) {
        const a = (k / 8) * 2 * Math.PI;
        site = depotSite(
          this.host.city,
          x + PortableMath.cos(a) * r * 60,
          y + PortableMath.sin(a) * r * 60,
        );
      }
    }
    const id = site === undefined ? -1 : this.nextDepotId++;
    if (site !== undefined) {
      this.depots.push({
        id,
        lot: site.lot,
        edge: site.edge,
        spaces: Math.max(DEPOT_SPACES, this.buses.count),
      });
    }
    for (let i = 0; i < this.buses.count; i++) {
      this.buses.depot[i] = id;
    }
    const time = this.freeTime();
    this.lines = this.lines.map((line) => {
      if (line.headway > 0) {
        return line;
      }
      const count = this.busesOn(line.id).length;
      let roundTrip = 0;
      for (const leg of legSeconds(this.host.network, line.path, time)) {
        roundTrip += leg + PLANNED_DWELL;
      }
      const headway =
        count > 0 && Number.isFinite(roundTrip)
          ? Math.min(Math.max(Math.round(roundTrip / count / 30) * 30, MIN_HEADWAY), MAX_HEADWAY)
          : DEFAULT_HEADWAY;
      return { ...line, depot: id, headway };
    });
    this.changed();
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

  /** Applies a command; returns whether the network changed (the route table must be rebuilt). */
  apply(command: Command): boolean {
    switch (command.type) {
      case 'closeStreet':
        this.reach.clear();
        this.meets.clear();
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
        return this.layTrack(command.road, command.lane);
      case 'linkTrack':
        return this.linkTrack(command.from, command.to);
      case 'removeTrack':
        return this.removeTrack(command.road, command.lane);
    }
  }

  // --- Track ---

  /** The city's Road Lab network with the track laid so far. */
  private trackGraph() {
    const { network, layout } = cityRoads(this.host.city);
    const graph = {
      ...network,
      tramLanes: [...this.track.lanes],
      tramLinks: [...this.track.links],
    };
    return { graph, layout };
  }

  /** The path through the junction from `from` onto d (lane offsets leave and enter) a tram takes: along the rails, where there are any. */
  private tramConnector(from: number, leave: number, d: number, enter: number): Connector {
    return (
      this.rails.get(railKey(from, leave, d, enter)) ??
      this.host.network.lanes.connector(from, leave, d, enter)
    );
  }

  /** The path vehicle i takes through the junction from `from` onto d: a tram's along its rails. */
  private through(i: number, from: number, leave: number, d: number, enter: number): Connector {
    return this.isTram(i)
      ? this.tramConnector(from, leave, d, enter)
      : this.host.network.lanes.connector(from, leave, d, enter);
  }

  /** Whether street edge e can take track: one vehicles drive, with that lane. */
  private trackable(road: number, lane: number): string | undefined {
    const net = this.host.network;
    if (road < 0 || road >= net.edgeCount) {
      return 'No street there for track';
    }
    if ((net.carSpeed[2 * road] ?? 0) === 0 && (net.carSpeed[2 * road + 1] ?? 0) === 0) {
      return "Track can't go on that street";
    }
    const type = roadTypes(net)(road);
    if (!Number.isInteger(lane) || lane < 0 || lane >= types[type].lanes) {
      return 'No lane there for track';
    }
    return undefined;
  }

  private setTrack(track: TrackState): void {
    this.track = track;
    this.tram = new TramTrack(this.host.network, track);
    this.rails = railPaths(this.host.city, this.track);
    this.meets.clear();
    this.replanAll();
    this.changed();
  }

  private laneCost(road: number, lane: number): number {
    const k = this.tram.find(road, lane);
    const d = k >= 0 ? (this.tram.directed[k] ?? 2 * road) : 2 * road;
    return Math.round(this.host.network.lanes.laneLength(d) * TRACK_COST_PER_METRE);
  }

  private layTrack(road: number, lane: number): boolean {
    const why = this.trackable(road, lane);
    if (why !== undefined) {
      return this.refuse(why);
    }
    if (this.tram.find(road, lane) >= 0) {
      return this.refuse('Track is already laid there');
    }
    const net = this.host.network;
    const cost = Math.round(net.lanes.laneLength(2 * road) * TRACK_COST_PER_METRE);
    if (!this.spend(cost)) {
      return false;
    }
    this.setTrack({ ...this.track, lanes: [...this.track.lanes, { road, lane }] });
    return true;
  }

  private linkTrack(from: TrackPick, to: TrackPick): boolean {
    for (const end of [from, to]) {
      const why = this.trackable(end.road, end.lane);
      if (why !== undefined) {
        return this.refuse(why);
      }
    }
    const { graph, layout } = this.trackGraph();
    let link;
    try {
      link = planTramLink(graph, layout, from, to);
    } catch (error) {
      return this.refuse(error instanceof Error ? error.message : "Those tracks can't be linked");
    }
    const next = joinTram(graph, link);
    if (next.tramLinks.length === graph.tramLinks.length) {
      return this.refuse('Those tracks are already linked');
    }
    const added = next.tramLanes.filter((l) => this.tram.find(l.road, l.lane) < 0);
    let cost = 0;
    for (const l of added) {
      cost += Math.round(this.host.network.lanes.laneLength(2 * l.road) * TRACK_COST_PER_METRE);
    }
    const rows = trackConnection(graph, layout, link).rows;
    cost += Math.round((rows.at(-1)?.s ?? 0) * TRACK_COST_PER_METRE);
    if (!this.spend(cost)) {
      return false;
    }
    this.setTrack({ lanes: next.tramLanes, links: next.tramLinks });
    return true;
  }

  private removeTrack(road: number, lane: number): boolean {
    const k = this.tram.find(road, lane);
    if (k < 0) {
      return this.refuse('No track there');
    }
    const on = (edges: Int32Array, track: Int16Array | undefined): boolean =>
      track !== undefined && edges.some((d, i) => d >> 1 === road && track[i] === lane);
    if (this.lines.some((l) => on(l.path.edges, l.path.track))) {
      return this.refuse('A tram line runs on this track');
    }
    if ([...this.trips.values()].some((t) => on(t.edges, t.track))) {
      return this.refuse('A tram is driving on this track');
    }
    if (
      this.depots.some(
        (d) =>
          d.mode === 'tram' &&
          d.edge === road &&
          this.tram.on(2 * road).length + this.tram.on(2 * road + 1).length <= 1,
      )
    ) {
      return this.refuse('A tram depot needs this track');
    }
    const refund = this.laneCost(road, lane) * TRACK_RESALE;
    this.moneyNow += refund;
    this.statsNow.capitalSpent -= refund;
    const touches = (p: { road: number; lane: number | null }): boolean =>
      p.road === road && p.lane === lane;
    this.setTrack({
      lanes: this.track.lanes.filter((l) => !touches(l)),
      links: this.track.links.filter((l) => !touches(l.a) && !touches(l.b)),
    });
    return true;
  }

  private busIndex(id: number): number {
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.id[i] === id) {
        return i;
      }
    }
    return -1;
  }

  private sendBusToDepot(id: number): boolean {
    const i = this.busIndex(id);
    if (i < 0) {
      return this.refuse(`No bus ${String(id)}`);
    }
    const b = this.buses;
    b.flags[i] = (b.flags[i] ?? 0) | BusFlag.held;
    if (b.mode[i] === BusMode.line || b.mode[i] === BusMode.out) {
      this.goBack(i);
      b.flags[i] = (b.flags[i] ?? 0) | BusFlag.held;
    }
    this.changed();
    return true;
  }

  private sellBus(id: number): boolean {
    const i = this.busIndex(id);
    if (i < 0) {
      return this.refuse(`No bus ${String(id)}`);
    }
    this.removeBuses(new Set([i]), true);
    this.changed();
    return true;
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
    this.gaveUp.delete(id);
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

  private createLine(stopIds: readonly number[], mode: VehicleMode): boolean {
    const path = this.plan(stopIds, mode);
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
      depot: this.nearestDepot(path, mode),
      headway: DEFAULT_HEADWAY,
      periods: null,
      nextDispatch: this.host.tick,
      ...(mode === 'tram' && { mode }),
    };
    if (line.depot < 0) {
      this.notices.push(
        mode === 'tram'
          ? 'Place a tram depot on the track so this line can run'
          : 'Place a depot so this line can run',
      );
    }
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
    const path = this.plan(stopIds, line.mode ?? 'bus');
    if (path === undefined) {
      return false;
    }
    const onLine = this.busesOn(line.id);
    for (const i of onLine) {
      this.offRoad(i);
    }
    const updated: LineState = { ...line, stops: withoutRepeats(stopIds), path };
    this.lines = this.lines.map((l) => (l.id === line.id ? updated : l));
    this.paths.set(line.id, this.pathInfo(path));
    this.forgetMeets(line.id);
    const taken: number[] = [];
    for (const i of onLine) {
      this.spreadOnto(i, updated, taken);
    }
    // Buses still driving out head for the new path's meeting point.
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.line[i] === line.id && this.buses.mode[i] === BusMode.out) {
        this.sendTowardsLine(i, updated);
      }
    }
    return true;
  }

  private removeLine(id: number): boolean {
    if (this.lineById(id) === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    this.ledgers.delete(id);
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.line[i] === id && this.buses.mode[i] !== BusMode.depot) {
        this.goBack(i);
        this.buses.line[i] = -1;
      }
    }
    this.lines = this.lines.filter((l) => l.id !== id);
    this.paths.delete(id);
    this.forgetMeets(id);
    this.revalidate();
    this.changed();
    return true;
  }

  private setLineHeadway(
    id: number,
    headway: number,
    periods: readonly [number, number, number, number] | null,
  ): boolean {
    const line = this.lineById(id);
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
    this.lines = this.lines.map((l) => (l.id === id ? { ...l, headway: base, periods: own } : l));
    this.changed();
    return true;
  }

  private setLineDepot(id: number, depot: number): boolean {
    const line = this.lineById(id);
    if (line === undefined) {
      return this.refuse(`No line ${String(id)}`);
    }
    const home = this.depotById(depot);
    if (home === undefined) {
      return this.refuse(`No depot ${String(depot)}`);
    }
    if ((home.mode ?? 'bus') !== (line.mode ?? 'bus')) {
      return this.refuse(
        line.mode === 'tram' ? 'A tram line needs a tram depot' : 'A bus line needs a bus depot',
      );
    }
    this.lines = this.lines.map((l) => (l.id === id ? { ...l, depot } : l));
    this.changed();
    return true;
  }

  private placeDepot(x: number, y: number, mode: VehicleMode): boolean {
    const site = depotSite(this.host.city, x, y, new Set(this.depots.map((d) => d.lot)));
    if (site === undefined) {
      return this.refuse('No lot for a depot there');
    }
    if (mode === 'tram' && !this.tram.fronts(site.edge)) {
      return this.refuse('A tram depot must front a street with track');
    }
    if (!this.spend(site.cost)) {
      return false;
    }
    const id = this.nextDepotId++;
    this.depots.push({
      id,
      lot: site.lot,
      edge: site.edge,
      spaces: DEPOT_SPACES,
      ...(mode === 'tram' && { mode }),
    });
    this.lines = this.lines.map((l) =>
      l.depot < 0 && (l.mode ?? 'bus') === mode ? { ...l, depot: id } : l,
    );
    this.changed();
    return true;
  }

  private removeDepot(id: number): boolean {
    if (!this.depots.some((d) => d.id === id)) {
      return this.refuse(`No depot ${String(id)}`);
    }
    const gone = new Set<number>();
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.depot[i] === id) {
        gone.add(i);
      }
    }
    this.removeBuses(gone, true);
    this.depots = this.depots.filter((d) => d.id !== id);
    this.reach.delete(id);
    this.meets.clear();
    this.lines = this.lines.map((l) =>
      l.depot === id ? { ...l, depot: this.nearestDepot(l.path, l.mode ?? 'bus') } : l,
    );
    this.revalidate();
    this.changed();
    return true;
  }

  private buyBuses(id: number, wanted: number): boolean {
    const depot = this.depotById(id);
    if (depot === undefined) {
      return this.refuse(`No depot ${String(id)}`);
    }
    const tram = depot.mode === 'tram';
    const room = depot.spaces - this.ownedBy(id);
    if (room <= 0) {
      return this.refuse(`The depot holds ${String(depot.spaces)} ${tram ? 'trams' : 'buses'}`);
    }
    const count = Math.min(Math.max(0, Math.floor(wanted)), room);
    for (let n = 0; n < count; n++) {
      if (!this.spend(tram ? TRAM_COST : BUS_COST)) {
        break;
      }
      const i = this.growBuses();
      const b = this.buses;
      for (const name of BUS_FIELD_NAMES) {
        b[name][i] = 0;
      }
      b.id[i] = this.nextBusId++;
      b.line[i] = -1;
      b.depot[i] = id;
      b.mode[i] = BusMode.depot;
      b.condition[i] = 1;
    }
    this.changed();
    return count > 0;
  }

  private sellBuses(id: number, wanted: number): boolean {
    if (this.depotById(id) === undefined) {
      return this.refuse(`No depot ${String(id)}`);
    }
    const parked: number[] = [];
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.depot[i] === id && this.buses.mode[i] === BusMode.depot) {
        parked.push(i);
      }
    }
    if (parked.length === 0) {
      return this.refuse('No buses in the depot to sell');
    }
    parked.sort((a, z) => (this.buses.condition[a] ?? 0) - (this.buses.condition[z] ?? 0) || a - z);
    this.removeBuses(new Set(parked.slice(0, Math.max(0, Math.floor(wanted)))), true);
    this.changed();
    return true;
  }

  private setServiceProfile(factors: readonly number[]): boolean {
    this.profile = [0, 1, 2, 3].map((k) =>
      Math.min(Math.max(Math.round((factors[k] ?? 1) * 4) / 4, 0), 4),
    ) as [number, number, number, number];
    this.changed();
    return true;
  }

  /** The depot for `mode` nearest a path's first edge, as the crow flies; -1 with none. */
  private nearestDepot(path: LinePath, mode: VehicleMode): number {
    const net = this.host.network;
    const n = net.tail[path.edges[0] ?? 0] ?? 0;
    let best = -1;
    let bestD = Infinity;
    for (const depot of this.depots) {
      if ((depot.mode ?? 'bus') !== mode) {
        continue;
      }
      const [gx, gy] = this.gate(depot);
      const d = Math.hypot(gx - net.x(n), gy - net.y(n));
      if (d < bestD) {
        bestD = d;
        best = depot.id;
      }
    }
    return best;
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

  /** After streets change: buses driving out or back find their way again from where they are. */
  private replanTrips(): void {
    const b = this.buses;
    for (let i = 0; i < b.count; i++) {
      const line = this.lineById(b.line[i] ?? -1);
      if (b.mode[i] === BusMode.out && line !== undefined) {
        this.sendTowardsLine(i, line);
      } else if (b.mode[i] === BusMode.back) {
        this.goBack(i);
      }
    }
  }

  /** Plans a path through stop ids, refusing with a notice when it can't. */
  private plan(stopIds: readonly number[], mode: VehicleMode): LinePath | undefined {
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

  private planFor(mode: VehicleMode, stops: readonly StopState[]): LinePath | undefined {
    const net = this.host.network;
    return mode === 'tram'
      ? planTramPath(net, this.tram, tramTime(net, this.host.closed), stops)
      : planLinePath(net, this.host.closed, stops);
  }

  /** After streets close or open: lines take the best way round, or keep theirs if there's none. */
  private replanAll(): void {
    for (const line of [...this.lines]) {
      const stops = line.stops
        .map((id) => this.stops.find((s) => s.id === id))
        .filter((s): s is StopState => s !== undefined);
      const path = this.planFor(line.mode ?? 'bus', stops);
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

  // --- Depots ---

  private depotById(id: number): DepotState | undefined {
    return this.depots.find((d) => d.id === id);
  }

  /** Buses a depot owns, wherever they are. */
  private ownedBy(depot: number): number {
    let n = 0;
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.depot[i] === depot) {
        n++;
      }
    }
    return n;
  }

  /** Parked buses at a depot fit to go out, best first. */
  private sparesAt(depot: number): number[] {
    const b = this.buses;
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
  private gate(depot: DepotState): [number, number] {
    const net = this.host.network;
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
  private keepYardClear(i: number, traffic: Traffic): void {
    const d = this.edgeOf(i);
    if (d < 0) {
      return;
    }
    const lanes = this.host.network.lanes;
    const along = this.buses.along[i] ?? 0;
    const body = this.body(i);
    const reach = Math.max(body.front, body.back) + YARD_MOUTH;
    const mouth = { front: reach, back: reach };
    const firm = Math.abs(this.buses.yard[i] ?? 0) < seconds(YARD_SECONDS);
    for (const [arm, at] of [
      [d, along],
      [d ^ 1, lanes.laneLength(d) - along],
    ] as const) {
      for (let rank = 0; rank < lanes.lanes(arm); rank++) {
        traffic.keepAt(arm, rank, at, mouth, firm);
      }
      // One waiting at the kerb to turn in already stands on the street: trams either way stop short of
      // where it will sweep across, else one could stop at the kerb on the other track in its way.
      if (firm || (this.buses.yard[i] ?? 0) < 0) {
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
  private yardBlocked(i: number): boolean {
    const b = this.buses;
    const depot = this.depots.find((d) => d.id === b.depot[i]);
    if (depot === undefined) {
      return false;
    }
    if (this.yardTaken(i, true) || this.readyInMouth(i)) {
      return true;
    }
    const shed = this.shed(depot);
    const place = this.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
    // The whole stretch from the shed to its place on the street, whichever way it's going,
    // and on the street the length of its body behind that place.
    const back = this.body(i).back;
    return (
      this.host.carsNear(shed.x, shed.y, place.x, place.y, 2.5) ||
      this.host.carsNear(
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
  private yardTaken(i: number, out: boolean): boolean {
    const b = this.buses;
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
  private tramAtMouth(i: number): boolean {
    const b = this.buses;
    const d = this.edgeOf(i);
    if (d < 0) {
      return false;
    }
    const length = this.host.network.lanes.laneLength(d);
    const at = b.along[i] ?? 0;
    const reach = Math.max(this.body(i).front, this.body(i).back) + YARD_MOUTH;
    const waitingIn = (b.yard[i] ?? 0) < 0;
    const depot = this.depots.find((x) => x.id === b.depot[i]);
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
      const e = this.edgeOf(j);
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
  private readyInMouth(i: number): boolean {
    const b = this.buses;
    const d = this.edgeOf(i);
    if (d < 0) {
      return false;
    }
    const length = this.host.network.lanes.laneLength(d);
    const at = b.along[i] ?? 0;
    const reach = Math.max(this.body(i).front, this.body(i).back) + YARD_MOUTH;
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
      const e = this.edgeOf(j);
      if (e !== d && e !== (d ^ 1)) {
        continue;
      }
      const mouth = e === d ? at : length - at;
      const nose = (b.along[j] ?? 0) + this.body(j).front;
      if (nose > mouth - reach - CAR_DRIVE.gap && nose <= mouth + reach) {
        return true;
      }
    }
    return false;
  }

  /** Straight-line metres from vehicle i's place on the street to a shed. */
  private toShed(i: number, shed: { x: number; y: number }): number {
    const b = this.buses;
    const p = this.placeOn(i, b.seg[i] ?? 0, b.along[i] ?? 0);
    return Math.hypot(p.x - shed.x, p.y - shed.y);
  }

  /**
   * Whether vehicle j is part way across its yard, or out of it with its back
   * still trailing across (as placeCars draws it). Not one waiting in the shed
   * or at the kerb to set off.
   */
  private inYard(j: number): boolean {
    const b = this.buses;
    const yard = b.yard[j] ?? 0;
    if (yard !== 0) {
      return Math.abs(yard) < seconds(YARD_SECONDS);
    }
    const trip = b.mode[j] === BusMode.out ? this.trips.get(b.id[j] ?? -1) : undefined;
    if (trip === undefined) {
      return false;
    }
    const join = this.host.network.lanes.alongOf(trip.edges[0] ?? 0, 0.5);
    const { seg, along } = this.backFrom(j, this.body(j).back);
    return seg === 0 && along < join;
  }

  /** Where buses park: the depot lot's centre, on the ground there. */
  private shed(depot: DepotState): { x: number; y: number; z: number } {
    const lots = this.host.city.lots.polygons;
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
    return { x, y, z: Math.max(heightAt(this.host.city, x, y), SEA_LEVEL) };
  }

  private freeTime(mode: VehicleMode = 'bus'): (d: number) => number {
    return mode === 'tram'
      ? tramTime(this.host.network, this.host.closed)
      : busTime(this.host.network, this.host.closed);
  }

  // --- Trams ---

  /** Whether vehicle i is a tram: one kept at a tram depot. */
  private isTram(i: number): boolean {
    return this.depotById(this.buses.depot[i] ?? -1)?.mode === 'tram';
  }

  /** Road space vehicle i takes on directed edge d, in cars. */
  private roadShare(i: number, d: number): number {
    if (!this.isTram(i)) {
      return BUS_CAR_EQUIVALENT;
    }
    return reservedTrack(this.host.network, d) ? 0 : TRAM_CAR_EQUIVALENT;
  }

  private capacityOf(i: number): number {
    return this.isTram(i) ? TRAM_CAPACITY : BUS_CAPACITY;
  }

  /** The track lane index of segment `seg` of a tram path or trip; -1 off track. */
  private trackLane(edges: Int32Array, track: Int16Array | undefined, seg: number): number {
    if (track === undefined) {
      return -1;
    }
    return this.tram.find((edges[seg] ?? 0) >> 1, track[seg] ?? 0);
  }

  /** The track lane tram i is on now; -1 parked or off track. */
  private laneNow(i: number): number {
    const b = this.buses;
    const seg = b.seg[i] ?? 0;
    if (b.mode[i] === BusMode.line) {
      const path = this.lineById(b.line[i] ?? -1)?.path;
      return path === undefined ? -1 : this.trackLane(path.edges, path.track, seg);
    }
    const trip = this.trips.get(b.id[i] ?? -1);
    return trip === undefined ? -1 : this.trackLane(trip.edges, trip.track, seg);
  }

  /** Track lanes in front of a tram depot, either way, with how far along each its gate is. */
  private gateLanes(depot: DepotState): number[] {
    return [...this.tram.on(2 * depot.edge), ...this.tram.on(2 * depot.edge + 1)];
  }

  /** Metres right of travel a trip drives segment `seg` at: its track lane, or the kerb. */
  private tripRight(trip: BusTrip | undefined, seg: number): number {
    const d = trip?.edges[seg] ?? 0;
    if (trip?.track === undefined) {
      return this.host.network.lanes.kerb(d);
    }
    return laneRight(roadTypes(this.host.network)(d >> 1), trip.track[seg] ?? 0);
  }

  /**
   * The quickest way for a tram from any of `from` (lane, metres along it)
   * onto any lane of `to`: its edges and track, from the first lane on.
   */
  private tramWay(
    from: readonly { lane: number; along: number }[],
    to: readonly number[],
  ):
    | { edges: Int32Array; track: Int16Array; seconds: number; along: number; to: number }
    | undefined {
    const net = this.host.network;
    const time = this.freeTime('tram');
    let best:
      | { edges: Int32Array; track: Int16Array; seconds: number; along: number; to: number }
      | undefined;
    for (const { lane, along } of from) {
      if (lane < 0) {
        continue;
      }
      const way = this.tram.wayTo(lane, along, to, net, time);
      if (way !== undefined && (best === undefined || way.seconds < best.seconds)) {
        const run = this.tram.run(way.lanes);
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
  private meet(line: LineState, depotId: number): Meet | undefined {
    const key = `${String(line.id)}:${String(depotId)}`;
    const known = this.meets.get(key);
    if (known !== undefined) {
      return known;
    }
    const depot = this.depotById(depotId);
    if (depot === undefined) {
      return undefined;
    }
    if (depot.mode === 'tram' || line.mode === 'tram') {
      const meet = this.tramMeet(line, depot);
      this.meets.set(key, meet);
      return meet;
    }
    const net = this.host.network;
    let reach = this.reach.get(depotId);
    if (reach === undefined) {
      const time = this.freeTime();
      reach = {
        from: depotDistances(net, depot.edge, time, false),
        to: depotDistances(net, depot.edge, time, true),
      };
      this.reach.set(depotId, reach);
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
    this.meets.set(key, meet);
    return meet;
  }

  /** Where a tram line meets a tram depot, by track: like meet, lane by lane. */
  private tramMeet(line: LineState, depot: DepotState): Meet {
    const meet: Meet = { joinVisit: 0, leaveVisit: 0, outSeconds: Infinity, backSeconds: Infinity };
    if (line.mode !== 'tram' || depot.mode !== 'tram') {
      return meet;
    }
    const net = this.host.network;
    const { path } = line;
    const gates = this.gateLanes(depot);
    const fromGates = gates.map((lane) => ({
      lane,
      along: net.lanes.alongOf(this.tram.directed[lane] ?? 0, 0.5),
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

  private forgetMeets(line: number): void {
    const prefix = `${String(line)}:`;
    for (const key of [...this.meets.keys()]) {
      if (key.startsWith(prefix)) {
        this.meets.delete(key);
      }
    }
  }

  // --- Buses ---

  /** Slots of the buses going round a line now. */
  private busesOn(line: number): number[] {
    const slots: number[] = [];
    for (let i = 0; i < this.buses.count; i++) {
      if (this.buses.line[i] === line && this.buses.mode[i] === BusMode.line) {
        slots.push(i);
      }
    }
    return slots;
  }

  /** Whether a bus counts towards its line's "has": out to it or on it, and not on its way in. */
  private serving(i: number): boolean {
    const mode = this.buses.mode[i];
    const flags = this.buses.flags[i] ?? 0;
    return (
      (mode === BusMode.out || mode === BusMode.line) &&
      (flags & (BusFlag.release | BusFlag.urgent)) === 0
    );
  }

  /** The directed edge a bus is on, or -1 parked. */
  private edgeOf(i: number): number {
    const b = this.buses;
    const mode = b.mode[i];
    if (mode === BusMode.line) {
      return this.lineById(b.line[i] ?? -1)?.path.edges[b.seg[i] ?? 0] ?? -1;
    }
    if (mode === BusMode.out || mode === BusMode.back) {
      return this.trips.get(b.id[i] ?? -1)?.edges[b.seg[i] ?? 0] ?? -1;
    }
    return -1;
  }

  private moveLoad(from: number, to: number, i: number): void {
    if (from === to) {
      return;
    }
    const load = this.host.load;
    if (from >= 0) {
      load[from] = (load[from] ?? 0) - this.roadShare(i, from);
    }
    if (to >= 0) {
      load[to] = (load[to] ?? 0) + this.roadShare(i, to);
    }
  }

  /** Riders step off where the bus is and walk on. */
  private dropRiders(i: number): void {
    const id = this.buses.id[i] ?? -1;
    const riders = this.riders.get(id);
    if (riders === undefined) {
      return;
    }
    const net = this.host.network;
    const d = Math.max(this.edgeOf(i), 0);
    const near =
      (this.buses.along[i] ?? 0) < net.lanes.laneLength(d) / 2
        ? (net.tail[d] ?? 0)
        : (net.head[d] ?? 0);
    for (const c of riders) {
      this.host.walkOn(c, near);
    }
    this.riders.delete(id);
    this.buses.load[i] = 0;
  }

  /** Takes a line bus off the road for a reroute: riders walk on. */
  private offRoad(i: number): void {
    this.dropRiders(i);
    this.moveLoad(this.edgeOf(i), -1, i);
  }

  /** Puts a bus on a line at the stop furthest from `taken` (positions along the path), so they start spread out. */
  private spreadOnto(i: number, line: LineState, taken: number[]): void {
    const { path } = line;
    const starts = this.paths.get(line.id)?.starts ?? pathStarts(this.host.network, path);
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
    const b = this.buses;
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
  private wayTo(
    from: number,
    along: number,
    to: number,
  ): { edges: Int32Array; seconds: number } | undefined {
    const net = this.host.network;
    const time = this.freeTime();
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
  private sendTowardsLine(i: number, line: LineState): void {
    const b = this.buses;
    const net = this.host.network;
    const before = this.edgeOf(i);
    const depot = this.depotById(b.depot[i] ?? -1);
    const meet = depot === undefined ? undefined : this.meet(line, depot.id);
    const joinSeg = line.path.visitSeg[meet?.joinVisit ?? 0] ?? 0;
    const target = line.path.edges[joinSeg] ?? 0;
    let best: { edges: Int32Array; seconds: number; along: number; track?: Int16Array } | undefined;
    if (line.mode === 'tram') {
      const target = this.trackLane(line.path.edges, line.path.track, joinSeg);
      const from =
        b.mode[i] === BusMode.depot && depot !== undefined
          ? this.gateLanes(depot).map((lane) => ({
              lane,
              along: net.lanes.alongOf(this.tram.directed[lane] ?? 0, 0.5),
            }))
          : [{ lane: this.laneNow(i), along: b.along[i] ?? 0 }];
      best = target < 0 ? undefined : this.tramWay(from, [target]);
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
      this.trips.delete(b.id[i] ?? -1);
      b.mode[i] = BusMode.line;
      b.seg[i] = joinSeg;
      b.along[i] = 0;
      b.visit[i] = meet?.joinVisit ?? 0;
      this.moveLoad(before, this.edgeOf(i), i);
      return;
    }
    this.trips.set(b.id[i] ?? -1, {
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
  private join(i: number): void {
    const b = this.buses;
    const id = b.id[i] ?? -1;
    const trip = this.trips.get(id);
    const line = this.lineById(b.line[i] ?? -1);
    if (trip === undefined || line === undefined) {
      this.goBack(i);
      return;
    }
    const { path } = line;
    const seg = trip.seg;
    const along = b.along[i] ?? 0;
    // The next visit on from here, round the loop.
    const starts = this.paths.get(line.id)?.starts ?? pathStarts(this.host.network, path);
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
    this.trips.delete(id);
    b.mode[i] = BusMode.line;
    b.seg[i] = seg;
    b.visit[i] = visit;
    b.flags[i] = 0;
  }

  /** Sends a bus back to its depot from where it is; riders still on walk on. */
  private goBack(i: number): void {
    const b = this.buses;
    const depot = this.depotById(b.depot[i] ?? -1);
    const before = this.edgeOf(i);
    this.dropRiders(i);
    if (depot === undefined || before < 0) {
      this.park(i);
      return;
    }
    const net = this.host.network;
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
      const old = this.trips.get(id);
      const seg = b.seg[i] ?? 0;
      this.trips.set(id, {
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
      this.changed();
      return;
    }
    let best: { edges: Int32Array; seconds: number; g: number; track?: Int16Array } | undefined;
    if (depot.mode === 'tram') {
      const way = this.tramWay([{ lane: this.laneNow(i), along }], this.gateLanes(depot));
      best = way === undefined ? undefined : { ...way, g: this.tram.directed[way.to] ?? 0 };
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
    this.trips.set(id, {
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
    this.changed();
  }

  /** At the gate on the way back: off the street and across the yard into the shed. */
  private pullIn(i: number): void {
    // It keeps its place on the street until parked, like one pulling out; time queued on the street isn't time waited at the yard.
    this.buses.yard[i] = -seconds(YARD_SECONDS);
    this.buses.wait[i] = 0;
  }

  /** Into the depot: off the road, on no line, servicing from now. */
  private park(i: number): void {
    const b = this.buses;
    this.dropRiders(i);
    this.moveLoad(this.edgeOf(i), -1, i);
    this.trips.delete(b.id[i] ?? -1);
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
    this.changed();
  }

  /** Takes buses away for good (sold, or their depot closed); riders walk on. */
  private removeBuses(gone: ReadonlySet<number>, sell: boolean): void {
    if (gone.size === 0) {
      return;
    }
    for (const i of gone) {
      this.dropRiders(i);
      this.moveLoad(this.edgeOf(i), -1, i);
      this.trips.delete(this.buses.id[i] ?? -1);
      if (sell) {
        const price = (this.isTram(i) ? TRAM_COST : BUS_COST) * BUS_RESALE;
        this.moneyNow += price;
        this.statsNow.capitalSpent -= price;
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

  /** Seconds for one bus to go round a line: from the last route rebuild, else at free flow. */
  private roundTripOf(line: LineState): number {
    const known = this.headways.get(line.id)?.roundTrip;
    if (known !== undefined) {
      return known;
    }
    let total = 0;
    for (const leg of legSeconds(this.host.network, line.path, this.freeTime(line.mode))) {
      total += leg + PLANNED_DWELL;
    }
    this.headways.set(line.id, { headway: Infinity, roundTrip: total });
    return total;
  }

  /** Buses a line needs now for its headway, and that headway (0 with no service). */
  private demand(line: LineState): { needs: number; target: number } {
    const target = targetHeadway(line, this.profile, this.period);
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
  private dispatch(): void {
    const tick = this.host.tick;
    const period = servicePeriod(tick);
    if (period !== this.period) {
      this.period = period;
      this.changed();
    }
    const b = this.buses;
    for (const line of [...this.lines]) {
      const { needs, target } = this.demand(line);
      if (this.needs.get(line.id) !== needs) {
        this.needs.set(line.id, needs);
        this.changed();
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
        this.changed();
      } else if (has < needs && released.length > 0) {
        const i = released[0] ?? 0;
        b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.release;
        this.changed();
      } else if (has < needs && tick >= line.nextDispatch) {
        const spare = this.sparesAt(line.depot)[0];
        if (spare !== undefined) {
          b.line[spare] = line.id;
          this.sendTowardsLine(spare, line);
          // Well short, they go out closer together and holding at stops spreads them.
          const next = tick + seconds(target * Math.max(has / needs, MIN_DISPATCH_SHARE));
          this.lines = this.lines.map((l) => (l.id === line.id ? { ...l, nextDispatch: next } : l));
          this.changed();
        }
      }
    }
  }

  /** Steps every bus one tick, sends and takes back buses, and charges running costs. */
  /** Puts every bus and tram on a street into traffic (see traffic.ts). */
  addTraffic(traffic: Traffic): void {
    this.traffic = traffic;
    this.slotOf.clear();
    const b = this.buses;
    const net = this.host.network;
    const lanes = net.lanes;
    const spec = traffic.spec;
    for (let i = 0; i < b.count; i++) {
      if ((b.yard[i] ?? 0) !== 0 && b.mode[i] !== BusMode.depot) {
        this.keepYardClear(i, traffic);
        continue;
      }
      if (b.mode[i] === BusMode.depot) {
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
      const tram = this.isTram(i);
      const body = this.body(i);
      const along = b.along[i] ?? 0;
      const path = line?.path;
      const v = b.visit[i] ?? 0;
      const due =
        onLine &&
        path !== undefined &&
        ((b.flags[i] ?? 0) & BusFlag.served) === 0 &&
        (path.visitSeg[v] ?? -1) === seg;
      // As stepBus has them: no further than the junction's stop line.
      const gate = this.host.crossings.gate(d, body);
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
      spec.speed = placed ? (b.speed[i] ?? 0) : 0;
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
        const pathLanes = onLine ? this.paths.get(b.line[i] ?? -1)?.lanes : undefined;
        const right = (k: number, out: number): number =>
          pathLanes?.[2 * k + out] ?? this.tripRight(trip, k);
        const lane = this.trackRank(d, right(seg, 0));
        spec.lane = lane;
        spec.laneTo = lane;
        spec.shift = 0;
        spec.fromLane = prev >= 0 ? this.trackRank(prev, right(prevSeg, 1)) : NO_LANE;
        spec.nextLane = next >= 0 ? this.trackRank(next, right(nextSeg, 0)) : NO_LANE;
        spec.connector =
          next >= 0 ? this.tramConnector(d, right(seg, 1), next, right(nextSeg, 0)).length : 0;
        spec.fromConnector =
          prev >= 0 ? this.tramConnector(prev, right(prevSeg, 1), d, right(seg, 0)).length : 0;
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
        // Into the kerb lane for a stop on this street, if the way on goes from there.
        const kerb = 1 << Math.max(0, lanes.lanes(d) - 1);
        spec.mask = due && next >= 0 && (traffic.leaves(d, next) & kerb) !== 0 ? kerb : 0;
        spec.keepRight = true;
        spec.fixed = false;
      }
      this.slotOf.set(b.id[i] ?? -1, traffic.add());
    }
  }

  /** The rank of a tram's track on d, NO_LANE where it has its own (out of the traffic). */
  private trackRank(d: number, right: number): number {
    const net = this.host.network;
    if (reservedTrack(net, d)) {
      return NO_LANE;
    }
    const rank = net.lanes.rankOf(d, right);
    return rank >= 0 ? rank : NO_LANE;
  }

  /** What bus i drives along: its line's path or its trip's edges; undefined when it has neither. */
  private wayOf(
    i: number,
  ): { edges: Int32Array; trip: BusTrip | undefined; line: LineState | undefined } | undefined {
    const b = this.buses;
    const line = this.lineById(b.line[i] ?? -1);
    if (b.mode[i] === BusMode.line) {
      return line === undefined ? undefined : { edges: line.path.edges, trip: undefined, line };
    }
    const trip = this.trips.get(b.id[i] ?? -1);
    if (trip === undefined || (b.mode[i] === BusMode.out && line === undefined)) {
      return undefined;
    }
    return { edges: trip.edges, trip, line };
  }

  step(): void {
    this.dispatch();
    const b = this.buses;
    for (let i = 0; i < b.count; i++) {
      this.stepBus(i);
    }
    if (b.count > 0) {
      let cost = 0;
      for (let i = 0; i < b.count; i++) {
        const hourly = (this.isTram(i) ? TRAM_HOURLY_COST : BUS_HOURLY_COST) / TICKS_PER_HOUR;
        if (b.mode[i] === BusMode.depot) {
          cost += hourly * PARKED_COST_SHARE;
          continue;
        }
        cost += hourly;
        // Each vehicle out on the road charges its line.
        const line = b.line[i] ?? -1;
        if (line >= 0 && this.lineById(line) !== undefined) {
          const books = this.ledger(line);
          books.today.costs += hourly;
          books.total.costs += hourly;
        }
      }
      this.moneyNow -= cost;
      this.statsNow.runningCosts += cost;
    }
    if ((this.host.tick + 1) % TICKS_PER_DAY === 0) {
      this.newDay();
    }
  }

  /** Midnight: today's counts become yesterday's. */
  private newDay(): void {
    for (const books of this.ledgers.values()) {
      books.yesterday = books.today;
      books.today = { boardings: 0, fares: 0, costs: 0 };
    }
    for (const counted of this.gaveUp.values()) {
      counted.yesterday = counted.today;
      counted.today = 0;
    }
    this.buses.boardedToday.fill(0);
  }

  private ledger(line: number): LineLedger {
    let books = this.ledgers.get(line);
    if (books === undefined) {
      const zero = (): LineDay => ({ boardings: 0, fares: 0, costs: 0 });
      books = { line, today: zero(), yesterday: zero(), total: zero() };
      this.ledgers.set(line, books);
    }
    return books;
  }

  /** Condition back while parked; counts the bus serviced once it's full again after coming in worn. */
  private service(i: number): void {
    const b = this.buses;
    const condition = (b.condition[i] ?? 0) + SERVICE_PER_HOUR / TICKS_PER_HOUR;
    if (condition < 1) {
      b.condition[i] = condition;
      return;
    }
    b.condition[i] = 1;
    b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.held;
    if (((b.flags[i] ?? 0) & BusFlag.servicing) !== 0) {
      b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.servicing;
      this.statsNow.serviced++;
    }
  }

  /** Wear for `metres` driven on d: more uphill and fuller. Past URGENT_CONDITION the bus heads in. */
  private wear(i: number, metres: number, d: number): void {
    const b = this.buses;
    const fill = (b.load[i] ?? 0) / this.capacityOf(i);
    const loss =
      (((WEAR_PER_KM * metres) / 1000) * (1 + WEAR_FULL_LOAD * fill)) /
      climbShare(this.host.network, d);
    const condition = Math.max((b.condition[i] ?? 0) - loss, 0);
    b.condition[i] = condition;
    if (condition < URGENT_CONDITION && b.mode[i] === BusMode.line) {
      b.flags[i] = (b.flags[i] ?? 0) | BusFlag.urgent;
    }
  }

  /** Adds each bus driving through a junction to the crossings it passes over (see Crossings). */
  countCrossings(crossings: Crossings): void {
    const b = this.buses;
    for (let i = 0; i < b.count; i++) {
      if (b.mode[i] === BusMode.depot || (b.yard[i] ?? 0) !== 0 || (b.along[i] ?? 0) >= 0) {
        continue;
      }
      const edges =
        b.mode[i] === BusMode.line
          ? this.lineById(b.line[i] ?? -1)?.path.edges
          : this.trips.get(b.id[i] ?? -1)?.edges;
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
      const trip = line ? undefined : this.trips.get(b.id[i] ?? -1);
      const lanes = line ? this.paths.get(b.line[i] ?? -1)?.lanes : undefined;
      const connector = this.through(
        i,
        prev,
        lanes?.[2 * prevSeg + 1] ?? this.tripRight(trip, prevSeg),
        d,
        lanes?.[2 * seg] ?? this.tripRight(trip, seg),
      ).length;
      crossings.occupy(prev, d, along, connector, body);
    }
  }

  /** How far bus i reaches ahead of and behind where it is placed (see Crossings). */
  private body(i: number): Body {
    return this.isTram(i) ? TRAM_BODY : BUS_BODY;
  }

  private stepBus(i: number): void {
    const b = this.buses;
    const host = this.host;
    const mode = b.mode[i];
    if (mode === BusMode.depot) {
      this.service(i);
      return;
    }
    const yard = b.yard[i] ?? 0;
    if (yard !== 0) {
      this.statsNow.emptySeconds += SECONDS_PER_TICK;
      // Waits for the cars on the rest of its way across the yard, as a driver pulling out would.
      // Decided once, at the shed or the kerb: once across the lanes it goes on, and cars stop for it.
      const starting = Math.abs(yard) === seconds(YARD_SECONDS);
      if (
        starting &&
        (this.yardTaken(i, yard > 0) ||
          ((b.wait[i] ?? 0) < seconds(YARD_WAIT_MAX) && this.yardBlocked(i)))
      ) {
        b.wait[i] = (b.wait[i] ?? 0) + 1;
        return;
      }
      if (starting) {
        // Waiting here wasn't being stuck in traffic: it doesn't make it pushy on the street.
        b.wait[i] = 0;
      }
      b.yard[i] = yard > 0 ? yard - 1 : yard + 1;
      if (yard === -1) {
        this.park(i);
      }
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
    const line = this.lineById(b.line[i] ?? -1);
    let edges: Int32Array;
    let trip: BusTrip | undefined;
    if (mode === BusMode.line) {
      if (line === undefined) {
        this.goBack(i);
        return;
      }
      edges = line.path.edges;
    } else {
      trip = this.trips.get(b.id[i] ?? -1);
      if (trip === undefined || (mode === BusMode.out && line === undefined)) {
        this.park(i);
        return;
      }
      edges = trip.edges;
      this.statsNow.emptySeconds += SECONDS_PER_TICK;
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
    const end =
      trip !== undefined && mode === BusMode.back && seg === P - 1
        ? Math.min(trip.endAlong, gate)
        : Infinity;
    if (line !== undefined && along >= stopAt) {
      this.atStop(i, line);
      return;
    }
    if (along >= end) {
      this.pullIn(i);
      return;
    }
    // Traffic moved it (see addTraffic); a bus out this tick only joins it next.
    const slot = this.slotOf.get(b.id[i] ?? -1) ?? -1;
    const traffic = this.traffic;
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
    b.wait[i] = speed < CREEP_SPEED ? (b.wait[i] ?? 0) + 1 : 0;
    if (to !== d) {
      // Through a junction, onto the next segment.
      this.moveLoad(d, to, i);
      b.seg[i] = nextSeg;
      b.along[i] = x1;
      b.fromLane[i] = traffic.outFromLane[slot] ?? 0;
      b.laneOn[i] = to + 1;
      // The stop just served is behind.
      b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.served;
      if (mode === BusMode.out && nextSeg === P - 1) {
        this.join(i);
      }
      return;
    }
    b.along[i] = x1;
    b.laneOn[i] = d + 1;
    if (line !== undefined && x1 >= stopAt - 1e-6) {
      this.atStop(i, line);
      return;
    }
    if (x1 >= end - 1e-6) {
      this.pullIn(i);
      return;
    }
    if (x1 < gate - 1e-6) {
      return;
    }
    if (nextSeg >= P) {
      // A trip ran out without parking or joining: settle it now.
      if (mode === BusMode.out) {
        this.join(i);
      } else {
        this.park(i);
      }
      return;
    }
    if (edges[nextSeg] === d) {
      // Round the same street again.
      this.moveLoad(d, d, i);
      b.seg[i] = nextSeg;
      b.along[i] = 0;
      b.flags[i] = (b.flags[i] ?? 0) & ~BusFlag.served;
      if (mode === BusMode.out && nextSeg === P - 1) {
        this.join(i);
      }
    }
  }

  /**
   * Whether a bus at visit v of its line goes in from here: urgent always;
   * released at the stop nearest its depot; due there too when the drive
   * in is short and a spare (or a bus the line can spare) covers it.
   */
  private goesIn(i: number, line: LineState, v: number): boolean {
    const b = this.buses;
    const flags = b.flags[i] ?? 0;
    if ((flags & BusFlag.urgent) !== 0) {
      return true;
    }
    const meet = this.meet(line, b.depot[i] ?? -1);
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
    if (this.sparesAt(line.depot).length > 0) {
      return true;
    }
    let has = 0;
    for (let j = 0; j < b.count; j++) {
      if (b.line[j] === line.id && this.serving(j)) {
        has++;
      }
    }
    return has > (this.needs.get(line.id) ?? 0);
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
    // One through each door every DWELL_PER_PASSENGER, those getting off first.
    const doorCount = this.isTram(i) ? TRAM_CARS : BUS_DOORS;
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
      this.riders.delete(busId);
      b.load[i] = 0;
      b.dwell[i] = moved > 0 ? seconds(through(moved)) : 0;
      this.goBack(i);
      return;
    }
    const queue = this.queues.get(stopId) ?? [];
    const capacity = this.capacityOf(i);
    const left: number[] = [];
    // Waiting starts at the street's end nearest the stop: someone who got there only just now
    // is still on their way down to it, and too far off to get on.
    const stop = this.stopById(stopId);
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
        ctz.legStart[c] = this.host.tick;
        this.moneyNow += line.fare;
        this.statsNow.fareIncome += line.fare;
        this.statsNow.boardings++;
        if (((ctz.flags[c] ?? 0) & CitizenFlag.rode) === 0) {
          ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.rode;
          this.statsNow.busTrips++;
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
    this.setList(this.queues, stopId, left);
    this.setList(this.riders, busId, staying);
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
  private alight(c: number, stopId: number, off: number): void {
    const host = this.host;
    const ctz = host.citizens;
    const stop = this.stopById(stopId);
    ctz.node[c] = stop === undefined ? 0 : stopNode(host.network, stop);
    const change = this.changeTo(c, stopId);
    if (change < 0 && this.waitAt(c, stopId, off)) {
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
  private changeTo(c: number, stopId: number): number {
    const host = this.host;
    const ctz = host.citizens;
    const T = host.routes.transit;
    const s = this.tableIndex(stopId);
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
    return true;
  }

  /**
   * The pavement state (see walk-routes.ts) someone walking to their stop
   * goes on to at node `at`, coming off `state` (-1 from the node itself);
   * -1 at the stop or when there's no way. Changes nothing.
   */
  peekTowardStop(c: number, at: number, state: number): number {
    const host = this.host;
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
    const next = this.peekTowardStop(c, at, state);
    if (next < 0) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toStop;
      return -2;
    }
    return next;
  }

  /** Starts waiting at a stop for the line the route table says to board; false if riding on doesn't beat walking. */
  private waitAt(c: number, stopId: number, from = this.host.tick): boolean {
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
    ctz.legStart[c] = from;
    this.enqueue(c, stopId);
    host.schedule(c, from + seconds(MAX_STOP_WAIT));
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
    const counted = this.gaveUp.get(stopId) ?? { stop: stopId, today: 0, yesterday: 0 };
    counted.today++;
    this.gaveUp.set(stopId, counted);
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
      if (path === undefined || b.mode[i] !== BusMode.line) {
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

  /** Changes whenever stops, lines, depots or track do. */
  get networkVersion(): number {
    return this.version;
  }

  /**
   * The kerb each stop keeps clear of parking: where its bus stands, or its
   * tram if a tram line calls there, and STOP_BAY_MARGIN past either end.
   */
  kerbStretches(): KerbStretch[] {
    const tramStops = this.tramStops();
    return this.stops.map((stop) => this.stretchOf(stop, tramStops));
  }

  private tramStops(): Set<number> {
    return new Set(this.lines.filter((l) => l.mode === 'tram').flatMap((l) => l.stops));
  }

  private stretchOf(stop: StopState, tramStops: Set<number>): KerbStretch {
    return stopStretch(this.host.network, stop, tramStops.has(stop.id));
  }

  private buildOutOf(stop: StopState, tramStops: Set<number>): StopView['buildOut'] {
    return stopBuildOut(this.host.network, stop, tramStops.has(stop.id), this.track);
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
    const legsBy = new Map<number, Float64Array>();
    for (const line of this.lines) {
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
    this.headways = headways;
    for (const line of this.lines) {
      const timing = headways.get(line.id) ?? { headway: Infinity, roundTrip: Infinity };
      const { needs, target } = this.demand(line);
      let has = 0;
      let condition = 0;
      let on = 0;
      for (let i = 0; i < this.buses.count; i++) {
        if (this.buses.line[i] === line.id) {
          has += this.serving(i) ? 1 : 0;
          if (this.buses.mode[i] === BusMode.line) {
            condition += this.buses.condition[i] ?? 1;
            on++;
          }
        }
      }
      const supply = Math.min(needs, has + this.sparesAt(line.depot).length);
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
    this.view = undefined;
    return {
      stopIds: Int32Array.from(this.stops, (s) => s.id),
      stopNode: Int32Array.from(this.stops, (s) => stopNode(net, s)),
      stopX: Float64Array.from(this.stops, (s) => net.lanes.centre(s.edge, s.t).x),
      stopY: Float64Array.from(this.stops, (s) => net.lanes.centre(s.edge, s.t).y),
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
    const tramStops = this.tramStops();
    const stops = this.stops.map((s): StopView => {
      const { x, y, dx, dy } = net.lanes.centre(s.edge, s.t);
      const a = net.tail[2 * s.edge] ?? 0;
      const b = net.head[2 * s.edge] ?? 0;
      const za = z[a] ?? 0;
      const out = s.side * PAVEMENT_CENTRE[(this.host.city.edges.kind[s.edge] ?? 0) as StreetKind];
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
        buildOut: this.buildOutOf(s, tramStops),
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
      let has = 0;
      let condition = 0;
      let on = 0;
      for (let i = 0; i < this.buses.count; i++) {
        if (this.buses.line[i] === l.id) {
          has += this.serving(i) ? 1 : 0;
          if (this.buses.mode[i] === BusMode.line) {
            condition += this.buses.condition[i] ?? 1;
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
        needs: this.needs.get(l.id) ?? this.demand(l).needs,
        depot: l.depot,
        baseHeadway: l.headway,
        periods: l.periods === null ? null : [...l.periods],
        targetHeadway: targetHeadway(l, this.profile, this.period),
        condition: on > 0 ? condition / on : 1,
        headway: timing?.headway ?? Infinity,
        roundTrip: timing?.roundTrip ?? Infinity,
        peakNeeds: this.peakNeeds(l),
        length: (this.paths.get(l.id)?.starts ?? pathStarts(net, l.path))[edges.length] ?? 0,
        visits: this.visitTimes(l),
        depotTimes: this.depots.map((d) => ({
          depot: d.id,
          seconds: this.meet(l, d.id)?.outSeconds ?? Infinity,
        })),
        points,
        edges: Int32Array.from(edges),
        lanes: (this.paths.get(l.id)?.lanes ?? busLanes(net, l.path)).slice(),
      };
    });
    const depots = this.depots.map((d): DepotView => {
      const centre = this.shed(d);
      const [gateX, gateY] = this.gate(d);
      let buses = 0;
      let inDepot = 0;
      let spares = 0;
      for (let i = 0; i < this.buses.count; i++) {
        if (this.buses.depot[i] !== d.id) {
          continue;
        }
        buses++;
        if (this.buses.mode[i] === BusMode.depot) {
          inDepot++;
          spares += (this.buses.condition[i] ?? 0) >= DUE_CONDITION ? 1 : 0;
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
        lines: this.lines.filter((l) => l.depot === d.id).map((l) => l.id),
      };
    });
    this.view = {
      version: this.version,
      stops,
      lines,
      depots,
      track: this.track,
      profile: [...this.profile],
      period: this.period,
      nextLineColour: LINE_COLOURS[this.nextLineId % LINE_COLOURS.length] ?? 0xffffff,
    };
    return this.view;
  }

  /** People waiting at each stop, in transitView().stops order. */
  /** The most buses the line needs in any period, as the profile or its own headways stand. */
  private peakNeeds(line: LineState): number {
    const roundTrip = this.roundTripOf(line);
    let most = 0;
    for (let p = 0; p < 4; p++) {
      const target = targetHeadway(line, this.profile, p);
      if (target > 0 && Number.isFinite(roundTrip)) {
        most = Math.max(most, Math.ceil(roundTrip / target));
      }
    }
    return most;
  }

  /** Each call round the loop, and seconds after the first that a bus gets there, at free flow with planned dwells. */
  private visitTimes(line: LineState): { stop: number; offset: number }[] {
    const legs = legSeconds(this.host.network, line.path, this.freeTime(line.mode));
    let offset = 0;
    return Array.from(line.path.visitStop, (stop, k) => {
      const here = { stop, offset };
      offset += (legs[k] ?? 0) + PLANNED_DWELL;
      return here;
    });
  }

  /** People who gave up waiting since midnight, per stop in transitView().stops order. */
  stopGaveUp(): Uint16Array {
    return Uint16Array.from(this.stops, (s) => Math.min(this.gaveUp.get(s.id)?.today ?? 0, 0xffff));
  }

  /** Each line's books, in transitView().lines order. */
  lineLedgers(): LineLedgerView[] {
    return this.lines.map((l) => {
      const books = this.ledger(l.id);
      let gaveUp = 0;
      for (const stop of new Set(l.path.visitStop)) {
        gaveUp += this.gaveUp.get(stop)?.today ?? 0;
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
    const b = this.buses;
    const n = b.count;
    const next = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      if (b.mode[i] === BusMode.line) {
        const line = this.lineById(b.line[i] ?? -1);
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
      fleetTram: Uint8Array.from({ length: n }, (_, i) => (this.isTram(i) ? 1 : 0)),
    };
  }

  /** Who is on a bus: the stop each gets off at and the tick they got on. */
  ridersOn(busId: number): { citizen: number; alight: number; boardedTick: number }[] {
    const ctz = this.host.citizens;
    return (this.riders.get(busId) ?? []).map((c) => ({
      citizen: c,
      alight: ctz.alight[c] ?? -1,
      boardedTick: ctz.legStart[c] ?? 0,
    }));
  }

  waiting(out?: Uint16Array): Uint16Array {
    const counts = out?.length === this.stops.length ? out : new Uint16Array(this.stops.length);
    this.stops.forEach((s, i) => {
      counts[i] = Math.min(this.queues.get(s.id)?.length ?? 0, 0xffff);
    });
    return counts;
  }

  /** Positions and loads of the buses on the roads, for the views; parked ones aren't listed. */
  busOutput(): BusOutput {
    const b = this.buses;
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
      busCapacity: Uint16Array.from(slots, (i) => this.capacityOf(i)),
      busTram: Uint8Array.from(slots, (i) => (this.isTram(i) ? 1 : 0)),
      tramCars: new Float32Array(n * TRAM_CARS * 4),
      busDwelling: new Uint8Array(n),
      busCondition: Float32Array.from(slots, (i) => b.condition[i] ?? 1),
      busMode: Uint8Array.from(slots, (i) => b.mode[i] ?? 0),
      busDepot: Int32Array.from(slots, (i) => b.depot[i] ?? -1),
    };
    const sheds = new Map<number, { x: number; y: number; z: number }>();
    if (slots.some((i) => (b.yard[i] ?? 0) !== 0)) {
      for (const d of this.depots) {
        sheds.set(d.id, this.shed(d));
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
  private placeOn(i: number, seg: number, along: number): VehiclePlace {
    const b = this.buses;
    if (
      !this.isTram(i) &&
      seg === b.seg[i] &&
      b.laneOn[i] === (this.wayOf(i)?.edges[seg] ?? -2) + 1
    ) {
      // A bus in traffic: the lane it's in, as cars are drawn.
      const way = this.wayOf(i);
      const edges = way?.edges ?? new Int32Array(1);
      const P = edges.length;
      const prevSeg = seg > 0 ? seg - 1 : b.mode[i] === BusMode.line ? P - 1 : -1;
      return this.host.placeRanked(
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
      const edges = this.lineById(line)?.path.edges ?? new Int32Array(1);
      const lanes = this.paths.get(line)?.lanes;
      const P = edges.length;
      const prev = (seg + P - 1) % P;
      const from = edges[prev] ?? -1;
      const leave = lanes?.[2 * prev + 1] ?? 0;
      const d = edges[seg] ?? 0;
      const enter = lanes?.[2 * seg] ?? 0;
      return this.host.place(
        from,
        leave,
        d,
        enter,
        lanes?.[2 * seg + 1] ?? 0,
        along,
        this.isTram(i) ? 0 : BUS_BODY.front / 2,
        this.isTram(i) && from >= 0 && from !== d
          ? this.tramConnector(from, leave, d, enter)
          : undefined,
      );
    }
    // Buses out and back keep to the kerb lane; trams to their track.
    const trip = this.trips.get(b.id[i] ?? -1);
    const edges = trip?.edges ?? new Int32Array(1);
    const d = edges[seg] ?? 0;
    const prev = seg > 0 ? (edges[seg - 1] ?? -1) : -1;
    const right = this.tripRight(trip, seg);
    const leave = prev >= 0 ? this.tripRight(trip, seg - 1) : 0;
    return this.host.place(
      prev,
      leave,
      d,
      right,
      right,
      along,
      this.isTram(i) ? 0 : BUS_BODY.front / 2,
      this.isTram(i) && prev >= 0 && prev !== d
        ? this.tramConnector(prev, leave, d, right)
        : undefined,
    );
  }

  /**
   * A point `back` metres behind tram i's nose, along the way it came: back
   * through the junction and onto the segment before when it has to.
   */
  private behind(i: number, back: number): VehiclePlace {
    const { seg, along } = this.backFrom(i, back);
    return this.placeOn(i, seg, along);
  }

  /** Segment and metres into it `back` metres behind vehicle i along its way; before its first segment, `along` goes below 0. */
  private backFrom(i: number, back: number): { seg: number; along: number } {
    const b = this.buses;
    const net = this.host.network;
    let seg = b.seg[i] ?? 0;
    let along = (b.along[i] ?? 0) - back;
    const onLine = b.mode[i] === BusMode.line;
    const line = onLine ? this.lineById(b.line[i] ?? -1) : undefined;
    const trip = onLine ? undefined : this.trips.get(b.id[i] ?? -1);
    const edges = line?.path.edges ?? trip?.edges ?? new Int32Array(1);
    const lanes = onLine ? this.paths.get(b.line[i] ?? -1)?.lanes : undefined;
    const P = edges.length;
    for (let guard = 0; guard < 8; guard++) {
      const prev = onLine ? (seg + P - 1) % P : seg - 1;
      if (prev < 0 || (onLine && P < 2)) {
        break;
      }
      const into = this.through(
        i,
        edges[prev] ?? 0,
        lanes?.[2 * prev + 1] ?? this.tripRight(trip, prev),
        edges[seg] ?? 0,
        lanes?.[2 * seg] ?? this.tripRight(trip, seg),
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
  private placeCars(i: number, k: number, out: BusOutput): void {
    const b = this.buses;
    const head = { x: out.busX[k] ?? 0, y: out.busY[k] ?? 0, z: out.busZ[k] ?? 0 };
    const yard = b.yard[i] ?? 0;
    const depot = this.depots.find((d) => d.id === b.depot[i]);
    const trip = b.mode[i] === BusMode.out ? this.trips.get(b.id[i] ?? -1) : undefined;
    const shed = depot === undefined ? undefined : this.shed(depot);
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
      const join = this.host.network.lanes.alongOf(trip.edges[0] ?? 0, 0.5);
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
      h.number(d.id).number(d.lot).number(d.edge).number(d.spaces);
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
}

/** A line's books for the views, with people who gave up at its stops today. */
export interface LineLedgerView {
  readonly line: number;
  readonly today: Readonly<LineDay>;
  readonly yesterday: Readonly<LineDay>;
  readonly total: Readonly<LineDay>;
  readonly gaveUp: number;
}

/** Every bus, parked or out, in one order; new arrays each output. */
export interface FleetOutput {
  readonly fleetId: Int32Array;
  readonly fleetDepot: Int32Array;
  /** The line it serves or is heading to; -1 parked. */
  readonly fleetLine: Int32Array;
  /** A BusMode. */
  readonly fleetMode: Uint8Array;
  readonly fleetCondition: Float32Array;
  readonly fleetLoad: Int32Array;
  /** BusFlag bits: release, urgent, servicing, held. */
  readonly fleetFlags: Uint8Array;
  /** Stop id it's driving to on its line; -1 off the line. */
  readonly fleetNext: Int32Array;
  readonly fleetBoardedToday: Int32Array;
  readonly fleetBoarded: Int32Array;
  /** 1 for a tram, 0 for a bus. */
  readonly fleetTram: Uint8Array;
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
  /** Line id; -1 for a bus driving back to its depot from a line that's gone. */
  readonly busLine: Int32Array;
  readonly busLoad: Uint16Array;
  readonly busCapacity: Uint16Array;
  /** 1 while standing at a stop with the doors open. */
  readonly busDwelling: Uint8Array;
  /** 1 fresh, 0 worn out. */
  readonly busCondition: Float32Array;
  /** A BusMode: out (to its line), line, or back (to its depot). Buses in a depot aren't listed. */
  readonly busMode: Uint8Array;
  /** Owning depot id. */
  readonly busDepot: Int32Array;
  /** 1 for a tram, 0 for a bus. */
  readonly busTram: Uint8Array;
  /**
   * Per vehicle, TRAM_CARS cars of 4 numbers (x, y, z of the car's middle,
   * heading): each car lies between its own ends along the track, so a
   * tram bends at its joints. Zeros for buses. busX is a tram's nose.
   */
  readonly tramCars: Float32Array;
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

/** Metres from each end of a tram car to its bogie. */
const TRAM_BOGIE_INSET = 1.5;
