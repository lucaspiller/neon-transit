import type { City, RngState, StreetKind } from '@neon-transit/core';
import {
  createRng,
  Hasher,
  heightAt,
  SEA_LEVEL,
  STREET_WIDTH,
  StreetFlag,
  nextFloat,
  SECONDS_PER_TICK,
  TICKS_PER_HOUR,
  TICKS_PER_SECOND,
} from '@neon-transit/core';
import type {
  BusOutput,
  Economy,
  FleetOutput,
  LineLedgerView,
  TransitHost,
  TransitView,
  VehiclePlace,
} from './bus-network.ts';
import { BusNetwork } from './bus-network.ts';
import { directWalkSeconds, journeyCosts, modeShares, parkingPenalty } from './choice.ts';
import type { Citizens } from './citizens.ts';
import {
  Activity,
  CITIZEN_FIELD_NAMES,
  CitizenFlag,
  copyCitizens,
  Mode,
  Phase,
  populate,
} from './citizens.ts';
import type { Command, StampedCommand } from './commands.ts';
import { commandNumbers } from './commands.ts';
import { MinHeap } from './heap.ts';
import type { Connector, LanePlace } from './lanes.ts';
import { RoadNetwork } from './network.ts';
import { Planner } from './planner.ts';
import type { RouteInputs, RouteTable } from './router.ts';
import { buildRouteTable } from './router.ts';
import type { TransitSnapshot } from './transit.ts';
import { coverageGrid, emptyTransit } from './transit.ts';
import {
  DEFAULT_POPULATION,
  DEMAND_HALF_LIFE_HOURS,
  GIVE_UP_WAIT,
  STUCK_PUSH,
  ZONE_SIZE,
  INITIAL_PARKED_SHARE,
  JAMMED_SPEED_SHARE,
  ROUTE_REFRESH_HOURS,
  SIGNAL_DELAY,
  START_MONEY,
} from './tuning.ts';
import { Zones } from './zones.ts';

export interface SimStats {
  commandsApplied: number;
  tripsStarted: number;
  tripsDone: number;
  walkTrips: number;
  driveTrips: number;
  /** Drivers who abandoned their car in a jam and walked on. */
  gaveUp: number;
  /** Cars that appeared at the kerb because none was parked nearby. */
  carsSpawned: number;
  /** Cars that vanished on arrival because every nearby space was taken. */
  carsDespawned: number;
  /** Ticks spent on completed trips, door to door. */
  journeyTicks: number;
  routeBuilds: number;
}

/** Everything needed to resume a simulation exactly. Stored in saves. */
export interface SimSnapshot {
  readonly tick: number;
  readonly rng: Uint32Array;
  readonly citizens: Citizens;
  /** Per street edge: parked cars. */
  readonly parked: Int32Array;
  /** Per street edge: 1 when closed to vehicles. */
  readonly closed: Uint8Array;
  /** Per zone: recent trip starts and destinations, decaying. */
  readonly demandOut: Float32Array;
  readonly demandIn: Float32Array;
  /** What the route table in use was built from. */
  readonly routeInputs: RouteInputs;
  readonly nextRouteTick: number;
  readonly stats: SimStats;
  readonly pending: readonly StampedCommand[];
  /** Stops, lines, buses and money. */
  readonly transit: TransitSnapshot;
}

/** Kinds of moving thing in SimOutput.agentKind. People on a bus aren't agents: they're in busLoad. */
export const AgentKind = { walker: 1, car: 2, stuckCar: 3, waiting: 4 } as const;

/** What the views read: flat arrays, one per field. */
export interface SimOutput extends BusOutput, FleetOutput {
  readonly tick: number;
  readonly agentCount: number;
  readonly agentX: Float32Array;
  readonly agentY: Float32Array;
  /** An AgentKind per agent. */
  readonly agentKind: Uint8Array;
  /**
   * The citizen per agent. The agent list is compacted every output, so
   * this is what matches an agent across outputs (to interpolate, or keep
   * a car's look).
   */
  readonly agentId: Int32Array;
  /** Height in metres: the bridge deck (node heights along the edge) or the ground (at least sea level). */
  readonly agentZ: Float32Array;
  /** Travel direction in radians, atan2(dy, dx); 0 for someone waiting at a node. */
  readonly agentHeading: Float32Array;
  /** Per street edge (both kerbs together): cars parked there. */
  readonly parkedPerEdge: Uint16Array;
  /** Per street edge: the fuller direction's vehicles over capacity, 0 to 1; -1 when closed. */
  readonly edgeLoad: Float32Array;
  /** The zone grid: cells per side and cell size in metres. */
  readonly zoneCols: number;
  readonly zoneSize: number;
  /** Per grid cell: recent trip starts and destinations (trips per game hour, roughly). */
  readonly demandOut: Float32Array;
  readonly demandIn: Float32Array;
  /** Per grid cell: 0 with no stop a bus calls at in walking reach, 1 well served (see coverageGrid). */
  readonly coverage: Float32Array;
  readonly counts: SimCounts;
  /** The player's stops and lines; the same object (and version) until they change. */
  readonly transit: TransitView;
  /** Per stop in transit.stops order: people waiting there. */
  readonly stopWaiting: Uint16Array;
  /** Per stop in transit.stops order: people who gave up waiting there since midnight. */
  readonly stopGaveUp: Uint16Array;
  /** Per line in transit.lines order: its takings and costs. */
  readonly lineLedgers: readonly LineLedgerView[];
  readonly economy: Economy;
  /** Messages for the player since the last output, such as why a command was refused. */
  readonly notices: readonly string[];
}

export interface SimCounts {
  readonly citizens: number;
  readonly atHome: number;
  readonly walking: number;
  readonly driving: number;
  readonly parked: number;
  readonly stuck: number;
  readonly waiting: number;
  readonly riding: number;
}

export interface SimOptions {
  /** Citizens in a fresh simulation; ignored when resuming a snapshot. */
  readonly population?: number | undefined;
}

const DEMAND_DECAY_EVERY = 25;
const DEMAND_DECAY = 0.5 ** (DEMAND_DECAY_EVERY / (DEMAND_HALF_LIFE_HOURS * TICKS_PER_HOUR));

/** Drawn cars keep this far apart, nose to nose: a car and a gap... */
const CAR_SPACING = 6.5;
/** ...squeezed to this before a queue runs back into the junction behind (squeezing more past its node). */
const MIN_CAR_SPACING = 5;
/** Walkers take the pavement on their destination's side unless it is this nearly straight ahead. */
const DEST_SIDE_SINE = 0.2;
/** Drawn traffic stops this far short of the cross street's kerb. */
const STOP_LINE_GAP = 1;
/** Walkers walk this far outside the kerb, on the pavement the 3D streets draw. */
const PAVEMENT_OFFSET = 1;
/** On bridges the pavement is inside the parapets: this far in from the deck edge. */
const BRIDGE_PAVEMENT_INSET = 0.5;

/** The ground or the sea surface, the same as the 3D view's streets and doors. */
function groundAt(city: City, x: number, y: number): number {
  return Math.max(heightAt(city, x, y), SEA_LEVEL);
}

/** Where a walker on a segment is drawn: see Simulation.drawPath. */
interface DrawPath {
  /** The lane or pavement's start (at the tail stop line) and direction. */
  readonly x0: number;
  readonly y0: number;
  readonly ux: number;
  readonly uy: number;
  /** Metres from the tail node to the lane's start; the segment's length. */
  readonly s0: number;
  readonly street: number;
  /** Metres of lane, then of crossing to (qx, qy); their sum. */
  readonly lane: number;
  readonly cross: number;
  readonly length: number;
  readonly qx: number;
  readonly qy: number;
  readonly bridge: boolean;
  readonly nextBridge: boolean;
  /** Tail and head node heights, for bridge decks. */
  readonly z0: number;
  readonly z1: number;
}

export class Simulation {
  readonly city: City;
  readonly network: RoadNetwork;
  readonly zones: Zones;
  private tickNow: number;
  private readonly rng: RngState;
  private readonly citizens: Citizens;
  private readonly parked: Int32Array;
  private readonly closed: Uint8Array;
  /** Drawing only: per node, how far back from it things stop. */
  private clearance: Float64Array | undefined;
  private kerb: Float64Array | undefined;
  private readonly load: Int32Array;
  private readonly demandOut: Float32Array;
  private readonly demandIn: Float32Array;
  private routeInputs: RouteInputs;
  private routes: RouteTable;
  private nextRouteTick: number;
  private rebuildNow = false;
  private readonly stats: SimStats;
  private readonly pending: StampedCommand[];
  private readonly wakes = new MinHeap(1024);
  private readonly planner: Planner;
  /** The player's stops, lines and buses, and the money. */
  readonly transit: BusNetwork;

  constructor(city: City, snapshot?: SimSnapshot, options: SimOptions = {}) {
    this.city = city;
    this.network = new RoadNetwork(city);
    this.zones = new Zones(city, this.network);
    const edges = this.network.edgeCount;
    this.load = new Int32Array(2 * edges);
    if (snapshot === undefined) {
      this.tickNow = 0;
      this.rng = createRng(city.seed);
      this.citizens = populate(
        city,
        this.zones,
        this.rng,
        options.population ?? DEFAULT_POPULATION,
      );
      this.parked = Int32Array.from(this.network.kerbSpaces, (spaces) =>
        Math.round(spaces * INITIAL_PARKED_SHARE),
      );
      this.closed = new Uint8Array(edges);
      this.demandOut = new Float32Array(this.zones.count);
      this.demandIn = new Float32Array(this.zones.count);
      this.stats = {
        commandsApplied: 0,
        tripsStarted: 0,
        tripsDone: 0,
        walkTrips: 0,
        driveTrips: 0,
        gaveUp: 0,
        carsSpawned: 0,
        carsDespawned: 0,
        journeyTicks: 0,
        routeBuilds: 0,
      };
      this.pending = [];
      this.routeInputs = this.captureRouteInputs();
      this.nextRouteTick = Math.round(ROUTE_REFRESH_HOURS * TICKS_PER_HOUR);
    } else {
      this.tickNow = snapshot.tick;
      this.rng = Uint32Array.from(snapshot.rng);
      this.citizens = copyCitizens(snapshot.citizens);
      this.parked = Int32Array.from(snapshot.parked);
      this.closed = Uint8Array.from(snapshot.closed);
      this.demandOut = Float32Array.from(snapshot.demandOut);
      this.demandIn = Float32Array.from(snapshot.demandIn);
      this.stats = { ...snapshot.stats };
      this.pending = [...snapshot.pending];
      this.routeInputs = {
        driveTime: Float32Array.from(snapshot.routeInputs.driveTime),
        parkingPenalty: Float32Array.from(snapshot.routeInputs.parkingPenalty),
      };
      this.nextRouteTick = snapshot.nextRouteTick;
    }
    this.transit = new BusNetwork(
      this.transitHost(),
      snapshot?.transit ?? emptyTransit(START_MONEY),
    );
    this.routes = this.build(this.routeInputs);
    this.planner = new Planner(this.citizens, this.zones, this.rng, () => this.routes);
    const ctz = this.citizens;
    if (snapshot === undefined) {
      for (let c = 0; c < ctz.count; c++) {
        this.planner.plan(c, 0);
        ctz.wake[c] = Math.max(ctz.wake[c] ?? 0, 1);
      }
    }
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c];
      if (phase === Phase.drive) {
        const e = ctz.edge[c] ?? -1;
        if (e >= 0) {
          this.load[e] = (this.load[e] ?? 0) + 1;
        }
      } else if (phase !== Phase.walk && phase !== Phase.ride) {
        this.wakes.push(ctz.wake[c] ?? 0, c);
      }
    }
  }

  get tick(): number {
    return this.tickNow;
  }

  get population(): number {
    return this.citizens.count;
  }

  get statistics(): Readonly<SimStats> {
    return this.stats;
  }

  /** Queue a command. It applies before `tick` is stepped. */
  enqueue(stamped: StampedCommand): void {
    if (!Number.isInteger(stamped.tick) || stamped.tick < this.tickNow) {
      throw new Error(
        `Command for tick ${String(stamped.tick)} arrived at tick ${String(this.tickNow)}`,
      );
    }
    // Stable: same-tick commands keep the order they were queued in.
    let at = this.pending.length;
    while (at > 0 && (this.pending[at - 1]?.tick ?? 0) > stamped.tick) {
      at--;
    }
    this.pending.splice(at, 0, stamped);
  }

  step(): void {
    const ctz = this.citizens;
    this.applyDue();
    if (this.rebuildNow || this.tickNow >= this.nextRouteTick) {
      this.routeInputs = this.captureRouteInputs();
      this.routes = this.build(this.routeInputs);
      this.stats.routeBuilds++;
      if (this.tickNow >= this.nextRouteTick) {
        this.nextRouteTick += Math.round(ROUTE_REFRESH_HOURS * TICKS_PER_HOUR);
      }
      this.rebuildNow = false;
    }
    while (this.wakes.peekKey() <= this.tickNow) {
      const key = this.wakes.peekKey();
      const c = this.wakes.pop();
      // A wake that was rescheduled or cancelled (boarding a bus) is stale.
      if (ctz.wake[c] === key) {
        this.wake(c);
      }
    }
    this.move();
    this.transit.step();
    if (this.tickNow % DEMAND_DECAY_EVERY === 0) {
      for (let z = 0; z < this.zones.count; z++) {
        this.demandOut[z] = (this.demandOut[z] ?? 0) * DEMAND_DECAY;
        this.demandIn[z] = (this.demandIn[z] ?? 0) * DEMAND_DECAY;
      }
    }
    this.tickNow++;
  }

  /**
   * Applies the commands stamped for the current tick now, without moving
   * time on, so building while paused shows at once. step() would apply them
   * first thing anyway, so the run is the same either way.
   */
  applyDue(): void {
    while (this.pending.length > 0 && this.pending[0]?.tick === this.tickNow) {
      const next = this.pending.shift();
      if (next !== undefined) {
        this.apply(next.command);
      }
    }
  }

  runUntil(tick: number): void {
    while (this.tickNow < tick) {
      this.step();
    }
  }

  snapshot(): SimSnapshot {
    return {
      tick: this.tickNow,
      rng: Uint32Array.from(this.rng),
      citizens: copyCitizens(this.citizens),
      parked: Int32Array.from(this.parked),
      closed: Uint8Array.from(this.closed),
      demandOut: Float32Array.from(this.demandOut),
      demandIn: Float32Array.from(this.demandIn),
      routeInputs: {
        driveTime: Float32Array.from(this.routeInputs.driveTime),
        parkingPenalty: Float32Array.from(this.routeInputs.parkingPenalty),
      },
      nextRouteTick: this.nextRouteTick,
      stats: { ...this.stats },
      pending: [...this.pending],
      transit: this.transit.snapshot(),
    };
  }

  /** A hash of the whole simulation state, for determinism checks. */
  /** Who is on a bus (by id): the stop each gets off at and the tick they got on. */
  ridersOn(busId: number): { citizen: number; alight: number; boardedTick: number }[] {
    return this.transit.ridersOn(busId);
  }

  hash(): string {
    const h = new Hasher().number(this.tickNow).bytes(this.rng).number(this.citizens.count);
    for (const name of CITIZEN_FIELD_NAMES) {
      h.bytes(this.citizens[name]);
    }
    h.bytes(this.parked)
      .bytes(this.closed)
      .bytes(this.load)
      .bytes(this.demandOut)
      .bytes(this.demandIn)
      .bytes(this.routeInputs.driveTime)
      .bytes(this.routeInputs.parkingPenalty)
      .number(this.nextRouteTick);
    for (const value of Object.values(this.stats) as number[]) {
      h.number(value);
    }
    this.transit.hash(h);
    return h
      .number(this.pending.length)
      .bytes(Float64Array.from(this.pending.flatMap(commandNumbers)))
      .digest();
  }

  counts(): SimCounts {
    const ctz = this.citizens;
    let atHome = 0;
    let walking = 0;
    let driving = 0;
    let stuck = 0;
    let waiting = 0;
    let riding = 0;
    for (let c = 0; c < ctz.count; c++) {
      switch (ctz.phase[c] ?? Phase.at) {
        case Phase.at:
          if (ctz.lot[c] === ctz.home[c]) {
            atHome++;
          }
          break;
        case Phase.drive:
          driving++;
          if ((ctz.wait[c] ?? 0) > 0) {
            stuck++;
          }
          break;
        case Phase.wait:
          waiting++;
          break;
        case Phase.ride:
          riding++;
          break;
        default:
          walking++;
      }
    }
    let parked = 0;
    for (const value of this.parked) {
      parked += value;
    }
    return { citizens: ctz.count, atHome, walking, driving, parked, stuck, waiting, riding };
  }

  /** Mean vehicles over capacity across segments that have any, weighted by length; 0 to 1. */
  congestion(): number {
    let weighted = 0;
    let length = 0;
    for (let d = 0; d < this.load.length; d++) {
      const n = this.load[d] ?? 0;
      if (n > 0) {
        const len = this.network.lengthOf(d);
        weighted += (n / Math.max(this.network.capacity[d] ?? 1, 1)) * len;
        length += len;
      }
    }
    return length > 0 ? weighted / length : 0;
  }

  /** Fill (or allocate) the output arrays with the current state. */
  output(previous?: SimOutput): SimOutput {
    const ctz = this.citizens;
    const net = this.network;
    const zones = this.zones;
    const fits = previous !== undefined && previous.agentX.length >= ctz.count;
    const agentX = fits ? previous.agentX : new Float32Array(Math.max(64, ctz.count));
    const agentY = fits ? previous.agentY : new Float32Array(agentX.length);
    const agentKind = fits ? previous.agentKind : new Uint8Array(agentX.length);
    const agentId = fits ? previous.agentId : new Int32Array(agentX.length);
    const agentZ = fits ? previous.agentZ : new Float32Array(agentX.length);
    const agentHeading = fits ? previous.agentHeading : new Float32Array(agentX.length);
    // Agents on a segment, with the segment and the share of it behind them
    // (then, once placed on their drawn path, metres along that path).
    const onEdge: number[] = [];
    const drawEdge = new Int32Array(agentX.length);
    const drawAlong = new Float64Array(agentX.length);
    let n = 0;
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c];
      if (phase === Phase.at || phase === Phase.ride) {
        continue;
      }
      let x: number;
      let y: number;
      let z: number;
      let heading = 0;
      if (phase === Phase.wait) {
        ({ x, y, z } = this.placeWaiting(c));
      } else if (phase === Phase.doorOut || phase === Phase.doorIn) {
        const lot = phase === Phase.doorOut ? (ctz.lot[c] ?? 0) : (ctz.dest[c] ?? 0);
        let ox: number;
        let oy: number;
        if (((ctz.flags[c] ?? 0) & CitizenFlag.direct) !== 0) {
          ox = zones.lotX[ctz.lot[c] ?? 0] ?? 0;
          oy = zones.lotY[ctz.lot[c] ?? 0] ?? 0;
        } else {
          ({ x: ox, y: oy } = this.cornerToward(ctz.node[c] ?? 0, lot));
        }
        const lx = zones.lotX[lot] ?? 0;
        const ly = zones.lotY[lot] ?? 0;
        const start = ctz.legStart[c] ?? 0;
        const span = Math.max((ctz.wake[c] ?? 0) - start, 1);
        const t = Math.min(Math.max((this.tickNow - start) / span, 0), 1);
        // Out: door to node. In: node (or the origin door) to the door.
        const s = phase === Phase.doorOut ? t : 1 - t;
        x = lx + (ox - lx) * s;
        y = ly + (oy - ly) * s;
        z = groundAt(this.city, x, y);
        heading =
          phase === Phase.doorOut ? Math.atan2(oy - ly, ox - lx) : Math.atan2(ly - oy, lx - ox);
      } else {
        const e = ctz.edge[c] ?? -1;
        if (e < 0) {
          // A tick at the street before the first segment or the last door leg.
          ({ x, y } = this.cornerToward(ctz.node[c] ?? 0, ctz.dest[c] ?? 0));
          z = groundAt(this.city, x, y);
        } else {
          // Placed below, once cars on the same segment are spaced out.
          onEdge.push(n);
          drawEdge[n] = e;
          drawAlong[n] =
            phase === Phase.drive
              ? (ctz.along[c] ?? 0)
              : Math.min((ctz.along[c] ?? 0) / net.lengthOf(e), 1);
          x = 0;
          y = 0;
          z = 0;
        }
      }
      agentX[n] = x;
      agentY[n] = y;
      agentZ[n] = z;
      agentHeading[n] = heading;
      agentId[n] = c;
      agentKind[n] =
        phase === Phase.wait
          ? AgentKind.waiting
          : phase !== Phase.drive
            ? AgentKind.walker
            : (ctz.wait[c] ?? 0) > 0
              ? AgentKind.stuckCar
              : AgentKind.car;
      n++;
    }

    // Cars drive Road Lab's lanes: metres into the lane from the sim, each
    // in the lane it leaves the street by (its file), through junctions on
    // the connector from the lane it came in on.
    const cars = onEdge.filter((i) => agentKind[i] !== AgentKind.walker);
    const lanes = net.lanes;
    const drawFile = new Uint8Array(agentX.length);
    const enterOf = new Float64Array(agentX.length);
    const exitOf = new Float64Array(agentX.length);
    for (const i of cars) {
      const c = agentId[i] ?? 0;
      const e = drawEdge[i] ?? 0;
      const from = ctz.from[c] ?? -1;
      const next = this.nextDrive(c, e);
      const leave = next < 0 ? lanes.lanes(e) - 1 : lanes.turn(e, next, c).leave;
      drawFile[i] = leave;
      exitOf[i] = lanes.right(e, leave);
      enterOf[i] = from >= 0 && from !== e ? this.carTurn(c, from, e).enter : lanes.kerb(e);
    }
    // Cars queue nose to tail instead of sharing a spot, each file on its
    // own; a file too long for the lane squeezes, then runs back through
    // the junction behind. Drawing only: the model counts cars, not places.
    cars.sort(
      (p, q) =>
        (drawEdge[p] ?? 0) - (drawEdge[q] ?? 0) ||
        (drawFile[p] ?? 0) - (drawFile[q] ?? 0) ||
        (drawAlong[q] ?? 0) - (drawAlong[p] ?? 0) ||
        (agentId[p] ?? 0) - (agentId[q] ?? 0),
    );
    for (let first = 0; first < cars.length;) {
      const head = cars[first] ?? 0;
      let last = first + 1;
      while (
        last < cars.length &&
        drawEdge[cars[last] ?? 0] === drawEdge[head] &&
        drawFile[cars[last] ?? 0] === drawFile[head]
      ) {
        last++;
      }
      const front = drawAlong[head] ?? 0;
      const behind = last - first - 1;
      const gap = behind > 0 ? Math.min(CAR_SPACING, Math.max(MIN_CAR_SPACING, front / behind)) : 0;
      for (let k = first + 1; k < last; k++) {
        const i = cars[k] ?? 0;
        drawAlong[i] = Math.min(drawAlong[i] ?? 0, (drawAlong[cars[k - 1] ?? 0] ?? 0) - gap);
      }
      first = last;
    }
    for (const i of cars) {
      const c = agentId[i] ?? 0;
      const e = drawEdge[i] ?? 0;
      const from = ctz.from[c] ?? -1;
      const leave = from >= 0 && from !== e ? this.carTurn(c, from, e).leave : 0;
      const place = lanes.place(from, leave, e, enterOf[i] ?? 0, exitOf[i] ?? 0, drawAlong[i] ?? 0);
      agentX[i] = place.x;
      agentY[i] = place.y;
      agentZ[i] = this.laneZ(place);
      agentHeading[i] = place.heading;
    }

    // Walkers go along a pavement from the tail junction's stop line to the
    // head's, then across the junction to where the next segment of their
    // route starts (or the corner their door leg leaves from).
    for (const i of onEdge) {
      if (agentKind[i] !== AgentKind.walker) {
        continue;
      }
      const path = this.drawPath(agentId[i] ?? 0, drawEdge[i] ?? 0);
      const u = (drawAlong[i] ?? 0) * path.length;
      let x: number;
      let y: number;
      let z: number;
      if (u <= path.lane || path.cross <= 0) {
        x = path.x0 + path.ux * u;
        y = path.y0 + path.uy * u;
        agentHeading[i] = Math.atan2(path.uy, path.ux);
        if (path.bridge) {
          const t = Math.min(Math.max((path.s0 + u) / path.street, 0), 1);
          z = path.z0 + (path.z1 - path.z0) * t;
        } else {
          z = groundAt(this.city, x, y);
        }
      } else {
        const f = Math.min((u - path.lane) / path.cross, 1);
        const x1 = path.x0 + path.ux * path.lane;
        const y1 = path.y0 + path.uy * path.lane;
        x = x1 + (path.qx - x1) * f;
        y = y1 + (path.qy - y1) * f;
        agentHeading[i] = Math.atan2(path.qy - y1, path.qx - x1);
        z = path.bridge || path.nextBridge ? path.z1 : groundAt(this.city, x, y);
      }
      agentX[i] = x;
      agentY[i] = y;
      agentZ[i] = z;
    }

    const parkedPerEdge = previous?.parkedPerEdge ?? new Uint16Array(net.edgeCount);
    for (let e = 0; e < net.edgeCount; e++) {
      parkedPerEdge[e] = Math.min(this.parked[e] ?? 0, 0xffff);
    }
    const edgeLoad = previous?.edgeLoad ?? new Float32Array(net.edgeCount);
    for (let e = 0; e < net.edgeCount; e++) {
      if (this.closed[e] === 1) {
        edgeLoad[e] = -1;
        continue;
      }
      const forward = (this.load[2 * e] ?? 0) / Math.max(net.capacity[2 * e] ?? 1, 1);
      const backward = (this.load[2 * e + 1] ?? 0) / Math.max(net.capacity[2 * e + 1] ?? 1, 1);
      edgeLoad[e] = Math.min(Math.max(forward, backward), 1);
    }
    const cells = zones.cols * zones.cols;
    const transit = this.transit.transitView();
    const demandOut = previous?.demandOut ?? new Float32Array(cells);
    const demandIn = previous?.demandIn ?? new Float32Array(cells);
    // Trips per game hour: the decayed count over its mean lifetime.
    const perHour = 1 / (DEMAND_HALF_LIFE_HOURS / Math.LN2);
    for (let z = 0; z < zones.count; z++) {
      const cell = zones.cell[z] ?? 0;
      demandOut[cell] = (this.demandOut[z] ?? 0) * perHour;
      demandIn[cell] = (this.demandIn[z] ?? 0) * perHour;
    }
    return {
      tick: this.tickNow,
      agentCount: n,
      agentX,
      agentY,
      agentKind,
      agentId,
      agentZ,
      agentHeading,
      parkedPerEdge,
      edgeLoad,
      zoneCols: zones.cols,
      zoneSize: ZONE_SIZE,
      demandOut,
      demandIn,
      coverage: coverageGrid(
        zones.cols,
        ZONE_SIZE,
        transit.stops,
        transit.lines,
        previous?.coverage,
      ),
      counts: this.counts(),
      ...this.transit.busOutput(),
      transit,
      stopWaiting: this.transit.waiting(previous?.stopWaiting),
      ...this.transit.fleetOutput(),
      stopGaveUp: this.transit.stopGaveUp(),
      lineLedgers: this.transit.lineLedgers(),
      economy: this.transit.economy(),
      notices: this.transit.drainNotices(),
    };
  }

  /**
   * Where a vehicle `along` metres into directed edge d's lane is drawn (see
   * StreetLanes.place), on the street surface. Buses use it.
   */
  private placeVehicle(
    from: number,
    leave: number,
    d: number,
    enter: number,
    exit: number,
    along: number,
  ): VehiclePlace {
    const place = this.network.lanes.place(from, leave, d, enter, exit, along);
    return { x: place.x, y: place.y, z: this.laneZ(place), heading: place.heading };
  }

  /** Height of the street under a spot on a lane: the deck on a bridge, else the ground. */
  private laneZ(place: LanePlace): number {
    const street = place.edge;
    if (((this.city.edges.flags[street] ?? 0) & StreetFlag.bridge) === 0) {
      return groundAt(this.city, place.x, place.y);
    }
    const nodeZ = this.city.nodes.z;
    const az = nodeZ[this.city.edges.from[street] ?? 0] ?? 0;
    return az + ((nodeZ[this.city.edges.to[street] ?? 0] ?? 0) - az) * place.t;
  }

  /** The directed edge citizen c drives on after d, or -1 at their destination's node. */
  private nextDrive(c: number, d: number): number {
    const net = this.network;
    const b = net.head[d] ?? 0;
    const dz = this.zones.lotZone[this.citizens.dest[c] ?? 0] ?? 0;
    return this.zones.nodeZone[b] === dz
      ? -1
      : (this.routes.nextDrive[dz * net.nodeCount + b] ?? -1);
  }

  /** Someone waiting at a stop: on a pavement by it, spread along the kerb so a crowd reads as one. */
  private placeWaiting(c: number): { x: number; y: number; z: number } {
    const net = this.network;
    const stop = this.transit.stopById(this.citizens.stop[c] ?? -1);
    if (stop === undefined) {
      return { x: 0, y: 0, z: 0 };
    }
    const d = 2 * stop.edge;
    const a = net.tail[d] ?? 0;
    const b = net.head[d] ?? 0;
    const ax = net.x(a);
    const ay = net.y(a);
    const dx = net.x(b) - ax;
    const dy = net.y(b) - ay;
    const len = Math.hypot(dx, dy) || 1;
    const half = STREET_WIDTH[(this.city.edges.kind[stop.edge] ?? 0) as StreetKind] / 2;
    // (-dy, dx) is left of from → to; a stop's side is 1 on the right kerb.
    const side = -stop.side * (half + PAVEMENT_OFFSET);
    // Up to 6 m either side of the stop, by citizen.
    const spread = ((Math.imul(c, 0x9e3779b1) >>> 0) / 0x100000000 - 0.5) * 12;
    const t = Math.min(Math.max(stop.t + spread / len, 0), 1);
    const x = ax + dx * t - (dy / len) * side;
    const y = ay + dy * t + (dx / len) * side;
    return { x, y, z: groundAt(this.city, x, y) };
  }

  private drawSpan(e: number): { start: number; end: number } {
    const net = this.network;
    const a = net.tail[e] ?? 0;
    const b = net.head[e] ?? 0;
    const len = Math.hypot(net.x(b) - net.x(a), net.y(b) - net.y(a));
    const clear = this.junctionClearance();
    const start = clear[a] ?? 0;
    const end = clear[b] ?? 0;
    // Short segments share what length there is.
    const scale = Math.min(1, (len * 0.9) / Math.max(start + end, 1e-6));
    return { start: start * scale, end: len - end * scale };
  }

  /**
   * The path walker c is drawn on while on directed segment e: its pavement
   * between the stop lines, then the crossing to the next segment of its
   * route. Stateless: the next segment comes from the route table, so two
   * outputs agree wherever they are taken.
   */
  private drawPath(c: number, e: number): DrawPath {
    const net = this.network;
    const ctz = this.citizens;
    const a = net.tail[e] ?? 0;
    const b = net.head[e] ?? 0;
    const ax = net.x(a);
    const ay = net.y(a);
    const street = Math.hypot(net.x(b) - ax, net.y(b) - ay) || 1;
    const ux = (net.x(b) - ax) / street;
    const uy = (net.y(b) - ay) / street;
    const span = this.drawSpan(e);
    const off = this.drawOffset(c, e);
    const x0 = ax + ux * span.start - uy * off;
    const y0 = ay + uy * span.start + ux * off;
    const lane = Math.max(span.end - span.start, 0);
    const x1 = x0 + ux * lane;
    const y1 = y0 + uy * lane;
    const dest = ctz.dest[c] ?? 0;
    const dz = this.zones.lotZone[dest] ?? 0;
    const there = this.zones.nodeZone[b] === dz;
    const next = there ? -1 : (this.routes.nextWalk[dz * net.nodeCount + b] ?? -1);
    let qx: number;
    let qy: number;
    if (next < 0) {
      ({ x: qx, y: qy } = this.cornerToward(b, dest));
    } else {
      const nb = net.head[next] ?? 0;
      const nl = Math.hypot(net.x(nb) - net.x(b), net.y(nb) - net.y(b)) || 1;
      const nux = (net.x(nb) - net.x(b)) / nl;
      const nuy = (net.y(nb) - net.y(b)) / nl;
      const start = this.drawSpan(next).start;
      const noff = this.drawOffset(c, next);
      qx = net.x(b) + nux * start - nuy * noff;
      qy = net.y(b) + nuy * start + nux * noff;
    }
    const cross = Math.hypot(qx - x1, qy - y1);
    const flags = this.city.edges.flags;
    const nodeZ = this.city.nodes.z;
    return {
      x0,
      y0,
      ux,
      uy,
      s0: span.start,
      street,
      lane,
      cross,
      length: lane + cross,
      qx,
      qy,
      bridge: ((flags[e >> 1] ?? 0) & StreetFlag.bridge) !== 0,
      nextBridge: next >= 0 && ((flags[next >> 1] ?? 0) & StreetFlag.bridge) !== 0,
      z0: nodeZ[a] ?? 0,
      z1: nodeZ[b] ?? 0,
    };
  }

  /**
   * Sideways from segment e's centre line, + to the left of travel. Walkers
   * take the pavement on the side their destination is on, or, when it is
   * about straight ahead, their own side (by citizen), so they cross a road
   * only when the way on needs the other pavement.
   */
  private drawOffset(c: number, e: number): number {
    const street = e >> 1;
    const half = STREET_WIDTH[(this.city.edges.kind[street] ?? 0) as StreetKind] / 2;
    const net = this.network;
    const bridge = ((this.city.edges.flags[street] ?? 0) & StreetFlag.bridge) !== 0;
    const pavement = bridge ? half - BRIDGE_PAVEMENT_INSET : half + PAVEMENT_OFFSET;
    const a = net.tail[e] ?? 0;
    const b = net.head[e] ?? 0;
    const dx = net.x(b) - net.x(a);
    const dy = net.y(b) - net.y(a);
    const lot = this.citizens.dest[c] ?? 0;
    const tx = (this.zones.lotX[lot] ?? 0) - net.x(b);
    const ty = (this.zones.lotY[lot] ?? 0) - net.y(b);
    const cross = dx * ty - dy * tx;
    const left =
      Math.abs(cross) > DEST_SIDE_SINE * Math.hypot(dx, dy) * Math.hypot(tx, ty)
        ? cross > 0
        : (c & 1) === 1;
    return left ? pavement : -pavement;
  }

  /** Where door legs meet a node: on the pavement of its widest street, on the side of the lot. */
  private cornerToward(node: number, lot: number): { x: number; y: number } {
    const net = this.network;
    const nx = net.x(node);
    const ny = net.y(node);
    const dx = (this.zones.lotX[lot] ?? 0) - nx;
    const dy = (this.zones.lotY[lot] ?? 0) - ny;
    const d = Math.hypot(dx, dy);
    const r = Math.min(this.junctionKerb()[node] ?? 0, d / 2);
    return d > 0 ? { x: nx + (dx / d) * r, y: ny + (dy / d) * r } : { x: nx, y: ny };
  }

  /** Per node: half the widest street meeting there plus a gap; less where a street just bends. */
  private junctionClearance(): Float64Array {
    this.junctionKerb();
    return this.clearance ?? new Float64Array(0);
  }

  /** Per node: half the widest street meeting there plus the pavement offset. */
  private junctionKerb(): Float64Array {
    if (this.clearance === undefined || this.kerb === undefined) {
      const { from, to, kind, flags } = this.city.edges;
      const clear = new Float64Array(this.network.nodeCount);
      const degree = new Int32Array(this.network.nodeCount);
      for (let e = 0; e < from.length; e++) {
        if (((flags[e] ?? 0) & StreetFlag.stairs) !== 0) {
          continue;
        }
        const half = STREET_WIDTH[(kind[e] ?? 0) as StreetKind] / 2;
        for (const node of [from[e] ?? 0, to[e] ?? 0]) {
          clear[node] = Math.max(clear[node] ?? 0, half + STOP_LINE_GAP);
          degree[node] = (degree[node] ?? 0) + 1;
        }
      }
      const kerb = new Float64Array(clear.length);
      for (let node = 0; node < clear.length; node++) {
        kerb[node] = (clear[node] ?? 0) - STOP_LINE_GAP + PAVEMENT_OFFSET;
        const d = degree[node] ?? 0;
        if (d <= 2) {
          // A bend: half a car's spacing either side, so the last car of
          // one segment and the first of the next don't meet at the node.
          clear[node] = d === 2 ? CAR_SPACING / 2 : 0;
        }
      }
      this.clearance = clear;
      this.kerb = kerb;
    }
    return this.kerb;
  }

  // --- Commands ---

  private apply(command: Command): void {
    this.stats.commandsApplied++;
    if (command.type === 'closeStreet') {
      const edge = this.nearestCarEdge(command.x, command.y);
      if (edge < 0) {
        return;
      }
      this.closed[edge] = command.closed ? 1 : 0;
      this.rebuildNow = true;
    }
    if (this.transit.apply(command)) {
      this.rebuildNow = true;
    }
  }

  /** What the bus network sees of the simulation. */
  private transitHost(): TransitHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const sim = this;
    return {
      city: this.city,
      network: this.network,
      zones: this.zones,
      citizens: this.citizens,
      load: this.load,
      closed: this.closed,
      get tick() {
        return sim.tickNow;
      },
      get routes() {
        return sim.routes;
      },
      carSpeedOn: (d) => this.carSpeedOn(d),
      place: (from, leave, d, enter, exit, along) =>
        this.placeVehicle(from, leave, d, enter, exit, along),
      schedule: (c, tick) => {
        this.schedule(c, tick);
      },
      walkOn: (c, node) => {
        this.walkOn(c, node);
      },
    };
  }

  /** Someone leaving the bus network on foot from a street node, for their destination. */
  private walkOn(c: number, node: number): void {
    const ctz = this.citizens;
    ctz.phase[c] = Phase.walk;
    ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toStop;
    ctz.node[c] = node;
    ctz.edge[c] = -1;
    ctz.along[c] = 0;
    ctz.bus[c] = -1;
    ctz.wake[c] = -1;
  }

  private nearestCarEdge(px: number, py: number): number {
    const net = this.network;
    let best = -1;
    let bestD = Infinity;
    for (let e = 0; e < net.edgeCount; e++) {
      if ((net.carSpeed[2 * e] ?? 0) === 0) {
        continue;
      }
      const a = net.tail[2 * e] ?? 0;
      const b = net.head[2 * e] ?? 0;
      const d = segmentDistance(px, py, net.x(a), net.y(a), net.x(b), net.y(b));
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  // --- Routes ---

  private captureRouteInputs(): RouteInputs {
    const net = this.network;
    const driveTime = new Float32Array(2 * net.edgeCount);
    for (let d = 0; d < driveTime.length; d++) {
      const speed = this.carSpeedOn(d);
      driveTime[d] =
        speed === 0 || this.closed[d >> 1] === 1
          ? Infinity
          : net.lengthOf(d) / speed + (net.signal[net.head[d] ?? 0] === 1 ? SIGNAL_DELAY : 0);
    }
    const parkingPenaltyByZone = new Float32Array(this.zones.count);
    for (let z = 0; z < this.zones.count; z++) {
      let spaces = 0;
      let parked = 0;
      for (const e of this.zones.kerbEdges[z] ?? []) {
        spaces += net.kerbSpaces[e] ?? 0;
        parked += this.parked[e] ?? 0;
      }
      parkingPenaltyByZone[z] = parkingPenalty(parked, spaces);
    }
    return { driveTime, parkingPenalty: parkingPenaltyByZone };
  }

  private build(inputs: RouteInputs): RouteTable {
    return buildRouteTable(this.network, this.zones, inputs, this.transit.inputs(inputs.driveTime));
  }

  /** The route table in use. */
  get routeTable(): RouteTable {
    return this.routes;
  }

  /** What the route table in use was built from; for benchmarks and tools. */
  get currentRouteInputs(): RouteInputs {
    return this.routeInputs;
  }

  /** Current speed on a directed edge for its load, m/s; 0 where cars can't go. */
  private carSpeedOn(d: number): number {
    const free = this.network.carSpeed[d] ?? 0;
    const ratio = Math.min((this.load[d] ?? 0) / Math.max(this.network.capacity[d] ?? 1, 1), 1);
    return free * Math.max(JAMMED_SPEED_SHARE, 1 - (1 - JAMMED_SPEED_SHARE) * ratio * ratio);
  }

  // --- Trips ---

  private wake(c: number): void {
    const ctz = this.citizens;
    switch (ctz.phase[c] ?? Phase.at) {
      case Phase.at:
        this.startTrip(c);
        return;
      case Phase.doorOut:
        this.reachStreet(c);
        return;
      case Phase.doorIn:
        this.arrive(c);
        return;
      case Phase.wait:
        this.transit.giveUpWaiting(c);
        return;
    }
  }

  private schedule(c: number, tick: number): void {
    const at = Math.max(tick, this.tickNow + 1);
    this.citizens.wake[c] = at;
    this.wakes.push(at, c);
  }

  private startTrip(c: number): void {
    const ctz = this.citizens;
    const zones = this.zones;
    const origin = ctz.lot[c] ?? 0;
    const dest = ctz.dest[c] ?? 0;
    if (origin === dest) {
      // Nothing to do today: stay and plan again.
      ctz.activity[c] = ctz.purpose[c] ?? Activity.home;
      this.planner.plan(c, this.tickNow);
      this.schedule(c, ctz.wake[c] ?? 0);
      return;
    }
    const oz = zones.lotZone[origin] ?? 0;
    const dz = zones.lotZone[dest] ?? 0;
    this.stats.tripsStarted++;
    this.demandOut[oz] = (this.demandOut[oz] ?? 0) + 1;
    this.demandIn[dz] = (this.demandIn[dz] ?? 0) + 1;
    ctz.tripStart[c] = this.tickNow;
    ctz.legStart[c] = this.tickNow;
    ctz.flags[c] = 0;
    ctz.wait[c] = 0;
    ctz.hold[c] = 0;
    ctz.edge[c] = -1;
    if (oz === dz) {
      ctz.mode[c] = Mode.walk;
      ctz.flags[c] = CitizenFlag.direct;
      ctz.phase[c] = Phase.doorIn;
      this.stats.walkTrips++;
      this.schedule(c, this.tickNow + seconds(directWalkSeconds(zones, origin, dest)));
      return;
    }
    const [, drive, bus] = modeShares(journeyCosts(this.routes, zones, origin, dest));
    const pick = nextFloat(this.rng);
    ctz.mode[c] = pick < drive ? Mode.drive : pick < drive + bus ? Mode.bus : Mode.walk;
    if (ctz.mode[c] === Mode.drive) {
      this.stats.driveTrips++;
    } else if (ctz.mode[c] === Mode.walk) {
      this.stats.walkTrips++;
    }
    ctz.phase[c] = Phase.doorOut;
    ctz.node[c] = zones.lotNode[origin] ?? 0;
    this.schedule(c, this.tickNow + seconds(zones.lotDoor[origin] ?? 0));
  }

  private reachStreet(c: number): void {
    const ctz = this.citizens;
    const oz = this.zones.lotZone[ctz.lot[c] ?? 0] ?? 0;
    ctz.edge[c] = -1;
    ctz.along[c] = 0;
    if (ctz.mode[c] === Mode.drive) {
      this.takeCar(oz);
      ctz.phase[c] = Phase.drive;
      return;
    }
    ctz.phase[c] = Phase.walk;
    if (ctz.mode[c] === Mode.bus && !this.transit.startWalkToStop(c)) {
      // The bus way went in a rebuild since the choice: walk it.
      ctz.mode[c] = Mode.walk;
      this.stats.walkTrips++;
    }
  }

  /** Off the street at the first node in the destination zone: park if driving, then walk to the door. */
  private reachZoneNode(c: number): void {
    const ctz = this.citizens;
    const dest = ctz.dest[c] ?? 0;
    if (ctz.phase[c] === Phase.drive) {
      this.parkCar(this.zones.lotZone[dest] ?? 0);
    }
    ctz.phase[c] = Phase.doorIn;
    ctz.edge[c] = -1;
    ctz.legStart[c] = this.tickNow;
    const door = this.zones.doorSeconds(ctz.node[c] ?? 0, dest, this.network);
    this.schedule(c, this.tickNow + seconds(door));
  }

  private arrive(c: number): void {
    const ctz = this.citizens;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.gaveUp) === 0) {
      this.stats.tripsDone++;
      this.stats.journeyTicks += this.tickNow - (ctz.tripStart[c] ?? this.tickNow);
    }
    ctz.lot[c] = ctz.dest[c] ?? 0;
    ctz.activity[c] = ctz.purpose[c] ?? Activity.home;
    ctz.phase[c] = Phase.at;
    ctz.flags[c] = 0;
    this.planner.plan(c, this.tickNow);
    this.schedule(c, ctz.wake[c] ?? 0);
  }

  /** A parked car in the zone if there is one; otherwise one appears at the kerb. */
  private takeCar(zone: number): void {
    for (const e of this.zones.kerbEdges[zone] ?? []) {
      if ((this.parked[e] ?? 0) > 0) {
        this.parked[e] = (this.parked[e] ?? 0) - 1;
        return;
      }
    }
    this.stats.carsSpawned++;
  }

  /** A free space in the zone if there is one; otherwise the car goes off-street and is gone. */
  private parkCar(zone: number): void {
    if (!this.tryPark(zone, -1)) {
      this.stats.carsDespawned++;
    }
  }

  /** Takes a free kerb space on the given street, else anywhere in the zone. */
  private tryPark(zone: number, street: number): boolean {
    if (street >= 0 && (this.parked[street] ?? 0) < (this.network.kerbSpaces[street] ?? 0)) {
      this.parked[street] = (this.parked[street] ?? 0) + 1;
      return true;
    }
    for (const e of this.zones.kerbEdges[zone] ?? []) {
      if ((this.parked[e] ?? 0) < (this.network.kerbSpaces[e] ?? 0)) {
        this.parked[e] = (this.parked[e] ?? 0) + 1;
        return true;
      }
    }
    return false;
  }

  // --- Moving ---

  private move(): void {
    const ctz = this.citizens;
    // Start somewhere new each tick, so no one always loses the race for
    // the last space on a segment.
    const n = ctz.count;
    const first = n > 0 ? (this.tickNow * 7919) % n : 0;
    for (let i = 0; i < n; i++) {
      const c = first + i < n ? first + i : first + i - n;
      const phase = ctz.phase[c];
      if (phase === Phase.walk) {
        this.walkStep(c);
      } else if (phase === Phase.drive) {
        this.driveStep(c);
      }
    }
  }

  private walkStep(c: number): void {
    const ctz = this.citizens;
    const net = this.network;
    const dz = this.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    const offset = dz * net.nodeCount;
    let e = ctz.edge[c] ?? -1;
    let along = ctz.along[c] ?? 0;
    if (e >= 0) {
      along += (net.lengthOf(e) / (net.walkTime[e] ?? 1)) * SECONDS_PER_TICK;
    }
    while (e < 0 || along >= net.lengthOf(e)) {
      const carry = e < 0 ? 0 : along - net.lengthOf(e);
      const at = e < 0 ? (ctz.node[c] ?? 0) : (net.head[e] ?? 0);
      if (((ctz.flags[c] ?? 0) & CitizenFlag.toStop) !== 0) {
        const toStop = this.transit.nextTowardStop(c, at);
        if (toStop === -1) {
          return; // At the stop, waiting.
        }
        if (toStop >= 0) {
          e = toStop;
          along = carry;
          continue;
        }
      }
      const next = this.zones.nodeZone[at] === dz ? -1 : (this.routes.nextWalk[offset + at] ?? -1);
      if (next < 0) {
        // There, or cut off from it (never on a connected graph): step off here.
        ctz.node[c] = at;
        this.reachZoneNode(c);
        return;
      }
      e = next;
      along = carry;
    }
    ctz.edge[c] = e;
    ctz.along[c] = along;
  }

  private driveStep(c: number): void {
    const ctz = this.citizens;
    const net = this.network;
    const hold = ctz.hold[c] ?? 0;
    if (hold > 0) {
      ctz.hold[c] = hold - 1;
      return;
    }
    const dz = this.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    const e = ctz.edge[c] ?? -1;
    let at: number;
    if (e >= 0) {
      // To the stop line at the end of the lane; signals and full streets hold cars there.
      const length = net.lanes.laneLength(e);
      let along = ctz.along[c] ?? 0;
      if (along < length) {
        along += this.carSpeedOn(e) * SECONDS_PER_TICK;
        if (along < length) {
          ctz.along[c] = along;
          return;
        }
        ctz.along[c] = length;
      }
      at = net.head[e] ?? 0;
      const flags = ctz.flags[c] ?? 0;
      if (
        net.signal[at] === 1 &&
        this.zones.nodeZone[at] !== dz &&
        (flags & CitizenFlag.signalServed) === 0
      ) {
        ctz.flags[c] = flags | CitizenFlag.signalServed;
        ctz.hold[c] = Math.round(SIGNAL_DELAY * TICKS_PER_SECOND);
        return;
      }
    } else {
      at = ctz.node[c] ?? 0;
    }
    if (this.zones.nodeZone[at] === dz) {
      this.leaveEdge(e);
      ctz.node[c] = at;
      this.reachZoneNode(c);
      return;
    }
    if (((ctz.flags[c] ?? 0) & CitizenFlag.ditching) !== 0 && this.giveUp(c, e, at)) {
      return;
    }
    const next = this.routes.nextDrive[dz * net.nodeCount + at] ?? -1;
    if (next < 0) {
      this.giveUp(c, e, at, true);
      return;
    }
    let waited = 0;
    if ((this.load[next] ?? 0) >= (net.capacity[next] ?? 0)) {
      waited = (ctz.wait[c] ?? 0) + 1;
      ctz.wait[c] = waited;
      if (waited * SECONDS_PER_TICK >= GIVE_UP_WAIT && this.giveUp(c, e, at)) {
        return;
      }
      if (waited % seconds(STUCK_PUSH) !== 0) {
        return;
      }
    }
    this.leaveEdge(e);
    this.load[next] = (this.load[next] ?? 0) + 1;
    ctz.edge[c] = next;
    ctz.from[c] = e;
    // Through the junction first: the connector's metres count down to the new lane's start.
    ctz.along[c] = e >= 0 ? -this.carConnector(c, e, next).length : 0;
    ctz.wait[c] = waited;
    ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.signalServed;
  }

  /** The lanes citizen c drives from directed edge d onto n, metres right of travel (lanes.ts). */
  private carTurn(c: number, d: number, n: number): { leave: number; enter: number } {
    const lanes = this.network.lanes;
    const turn = lanes.turn(d, n, c);
    return { leave: lanes.right(d, turn.leave), enter: lanes.right(n, turn.enter) };
  }

  /** The path citizen c's car takes through the node from directed edge d onto n. */
  private carConnector(c: number, d: number, n: number): Connector {
    const turn = this.carTurn(c, d, n);
    return this.network.lanes.connector(d, turn.leave, n, turn.enter);
  }

  private leaveEdge(e: number): void {
    if (e >= 0) {
      this.load[e] = (this.load[e] ?? 0) - 1;
    }
  }

  /**
   * The jam valve: the driver pulls over where they are stuck (the car
   * joins the shared cars there) and goes into a building, finishing the
   * trip off the map; walking on from a jam would take game days. With no
   * kerb space at hand they keep driving and pull over at the first free
   * one. Returns whether the trip ended; `force` ends it regardless (no
   * route on), sending the car off-street.
   */
  private giveUp(c: number, e: number, at: number, force = false): boolean {
    const ctz = this.citizens;
    if (!this.tryPark(this.zones.nodeZone[at] ?? 0, e >= 0 ? e >> 1 : -1)) {
      if (!force) {
        ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.ditching;
        return false;
      }
      this.stats.carsDespawned++;
    }
    this.leaveEdge(e);
    this.stats.gaveUp++;
    ctz.node[c] = at;
    ctz.edge[c] = -1;
    ctz.wait[c] = 0;
    ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.gaveUp;
    this.arrive(c);
    return true;
  }
}

function seconds(s: number): number {
  return Math.max(1, Math.round(s * TICKS_PER_SECOND));
}

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared > 0
      ? Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / lengthSquared, 0), 1)
      : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}
