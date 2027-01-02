import type { City, RngState } from '@neon-transit/core';
import {
  Hasher,
  PortableMath,
  SECONDS_PER_TICK,
  TICKS_PER_HOUR,
  createRng,
} from '@neon-transit/core';
import type { TransitHost } from './bus-network.ts';
import { BusNetwork } from './bus-network.ts';
import { parkingPenalty } from './choice.ts';
import type { CitizenDetail } from './citizen-detail.ts';
import type { BuildingDetail } from './building-detail.ts';
import { buildingDetail } from './building-detail.ts';
import { citizenDetail } from './citizen-detail.ts';
import type { Citizens } from './citizens.ts';
import { CITIZEN_FIELD_NAMES, CitizenFlag, Phase, copyCitizens, populate } from './citizens.ts';
import type { Command, StampedCommand } from './commands.ts';
import { commandNumbers } from './commands.ts';
import type { Coming } from './edit-prep.ts';
import { prepareEdit } from './edit-prep.ts';
import { remapSnapshot } from './city-edit.ts';
import { removeLots } from './lot-removal.ts';
import { Crossings } from './crossings.ts';
import type { DepotJunction } from './depot-junction.ts';
import { MinHeap } from './heap.ts';
import { Parking } from './parking.ts';
import { RoadNetwork } from './network.ts';
import { Planner } from './planner.ts';
import { CarPlans, type CarPlansSnapshot } from './car-plans.ts';
import { RouteRefresh } from './route-refresh.ts';
import type { RouteInputs, RouteTable } from './router.ts';
import { RouteBuild, buildRouteTable } from './router.ts';
import { Traffic } from './traffic.ts';
import type { SavedTransitInputs, TransitInputs, TransitSnapshot } from './transit.ts';
import { emptyTransit } from './transit.ts';
import {
  CAR_BODY,
  DEFAULT_POPULATION,
  DEMAND_HALF_LIFE_HOURS,
  DRIVE_MEMORY_HOURS,
  INITIAL_PARKED_SHARE,
  JAMMED_SPEED_SHARE,
  KERB_PATIENCE,
  PULL_OUT_LENGTH,
  QUEUE_DELAY,
  ROUTE_REFRESH_HOURS,
  SIGNAL_DELAY,
  START_MONEY,
  STOPPED_SPEED,
} from './tuning.ts';
import type { WalkTrees } from './walk-routes.ts';
import type { Walkways } from './walkways.ts';
import type { Zones } from './zones.ts';
import { zonesOf } from './zones.ts';
import { WalkPaths } from './walk-paths.ts';
import { Trips } from './trips.ts';
import { Driving } from './driving.ts';
import { Pedestrians } from './pedestrians.ts';
import {
  OutputBuilder,
  STUCK_TICKS,
  type OutputHost,
  type SimCounts,
  type SimOutput,
} from './sim-output.ts';
export { AgentKind, signalBits } from './sim-output.ts';
export type { SimCounts, SimOutput } from './sim-output.ts';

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
  /** Per street edge: parked cars (spaces not empty). */
  readonly parked: Int32Array;
  /** Per kerb parking space: a Space (see parking.ts). Old saves only have `parked`. */
  readonly spaces?: Uint8Array;
  /** Per kerb parking space: the look of the car in it (Parking.look). */
  readonly spaceLooks?: Int32Array;
  /** Per arm: crossings drivers claimed last tick (Crossings.claims). Old saves have none. */
  readonly claims?: Uint8Array;
  /** Per directed edge: cars on it, counted for route costs. Old saves count them again. */
  readonly load?: Int32Array;
  /** SimOptions.walkCost it was started with. Old saves: 1. */
  readonly walkCost?: number;
  /** Per street edge: 1 when closed to vehicles. */
  readonly closed: Uint8Array;
  /** Per zone: recent trip starts and destinations, decaying. */
  readonly demandOut: Float32Array;
  readonly demandIn: Float32Array;
  /** What the route table in use was built from. */
  readonly routeInputs: RouteInputs;
  /** And its transit part. Old saves have none: it is taken again from the network as it is. */
  readonly transitInputs?: SavedTransitInputs;
  /** Per directed edge: cars' average seconds on it, and the tick the last one left it (-1 none). Old saves have neither. */
  readonly driveSeconds?: Float32Array;
  readonly driveLeft?: Int32Array;
  readonly nextRouteTick: number;
  /** What the refresh under way, due at nextRouteTick, is built from (see RouteRefresh). */
  readonly nextRouteInputs?: RouteInputs;
  /** Drivers' plans made with the route table in use. Old saves have none: they plan again. */
  readonly carPlans?: CarPlansSnapshot;
  readonly stats: SimStats;
  readonly pending: readonly StampedCommand[];
  /** Stops, lines, buses and money. */
  readonly transit: TransitSnapshot;
}

export interface SimOptions {
  /** Citizens in a fresh simulation; ignored when resuming a snapshot. */
  readonly population?: number | undefined;
  /**
   * Walking between zones counts this many times what it costs, so more
   * drive: for test maps, too small for a walk to put anyone off. Not saved.
   */
  readonly walkCost?: number | undefined;
  /**
   * Share of people who can drive, the same everywhere, instead of the share
   * by home density (driveShareAt): for test maps. Only for a fresh
   * simulation; each citizen's flag is saved.
   */
  readonly driveShare?: number | undefined;
}

const DEMAND_DECAY_EVERY = 25;
const DEMAND_DECAY = 0.5 ** (DEMAND_DECAY_EVERY / (DEMAND_HALF_LIFE_HOURS * TICKS_PER_HOUR));

export class Simulation {
  city!: City;
  network!: RoadNetwork;
  zones!: Zones;
  tickNow!: number;
  rng!: RngState;
  citizens!: Citizens;
  /** Kerb parking spaces and the cars in them. */
  parking!: Parking;
  /** Per driveway (see Parking): cars in it setting off (driving, CitizenFlag.driveway); one at a time. Rebuilt from the citizens. */
  drivewayBusy!: Uint8Array;
  /** Per street edge: 1 when closed to vehicles. */
  private closed!: Uint8Array;
  /** Drawing only: per node, how far back from it things stop. */
  kerb: Float64Array | undefined;
  /** Scratch for move: who walks or drives this tick. */
  moving!: Int32Array;
  load!: Int32Array;
  demandOut!: Float32Array;
  demandIn!: Float32Array;
  routeInputs!: RouteInputs;
  /** Per directed edge: what cars leaving it took on it, for the router (see captureRouteInputs). */
  driveSeconds!: Float32Array;
  driveLeft!: Int32Array;
  routes!: RouteTable;
  /** The transit part of what `routes` was built from, kept for saves. */
  private transitInputs!: TransitInputs;
  private refresh!: RouteRefresh;
  private rebuildNow = false;
  /** City edits the bus network asked for while a command applied; made once it has (see apply). */
  private readonly cityEdits: { city: City; edit: DepotJunction }[] = [];
  /** The route table an edit being prepared has begun, for the edit to take (see prepareEdit). */
  private preparedRoutes: RouteBuild | undefined;
  /** The transit network version the kerb parking was last closed for (see closeStopKerbs). */
  private kerbsFor = -1;
  stats!: SimStats;
  private pending!: StampedCommand[];
  wakes = new MinHeap(1024);
  /** Who has each pedestrian crossing; counts rebuilt every tick. */
  crossings!: Crossings;
  traffic!: Traffic;
  view!: OutputBuilder;
  /** The parts of the simulation that move citizens (see each class). */
  walkPaths!: WalkPaths;
  trips!: Trips;
  driving!: Driving;
  pedestrians!: Pedestrians;
  /** Per citizen: their car's slot in traffic this tick, -1 for none. */
  carSlot!: Int32Array;
  walkCost!: number;
  /** Per citizen, findWay's answer: the way on their car plans from the street it is on. */
  plans!: CarPlans;
  /** Per citizen, drawnScale's answer: for which pavement, way there, destination and route build. */
  scaleKey!: Int32Array;
  scaleDest!: Int32Array;
  scaleRoutes!: Int32Array;
  scaleOf!: Float64Array;
  /** How many times the route table has been built, so findWay knows its answers are stale. */
  routesBuilt = 0;
  /**
   * Per citizen, derived: the segment walked and the share along it where
   * the next kerb is (Infinity past the last), so a walker far from one
   * needn't look at their path. Dropped when routes change their paths.
   */
  kerbEdge!: Int32Array;
  kerbShare!: Float64Array;
  planner!: Planner;
  /** The player's stops, lines and buses, and the money. */
  transit!: BusNetwork;

  constructor(city: City, snapshot?: SimSnapshot, options: SimOptions = {}) {
    this.init(city, snapshot, options);
  }

  /**
   * Builds all the state for `city`, from `snapshot` or fresh. The constructor
   * does it, and editCity does it again in place, so everything here is
   * assigned, never kept from before.
   */
  private init(city: City, snapshot: SimSnapshot | undefined, options: SimOptions): void {
    this.wakes = new MinHeap(1024);
    this.rebuildNow = false;
    this.kerbsFor = -1;
    this.kerb = undefined;
    this.walkPaths = new WalkPaths(this);
    this.trips = new Trips(this);
    this.driving = new Driving(this);
    this.pedestrians = new Pedestrians(this);
    this.city = city;
    this.network = new RoadNetwork(city);
    this.zones = zonesOf(city, this.network);
    const edges = this.network.edgeCount;
    this.load = new Int32Array(2 * edges);
    this.driveSeconds =
      snapshot?.driveSeconds === undefined
        ? new Float32Array(2 * edges)
        : Float32Array.from(snapshot.driveSeconds);
    this.driveLeft =
      snapshot?.driveLeft === undefined
        ? new Int32Array(2 * edges).fill(-1)
        : Int32Array.from(snapshot.driveLeft);
    this.crossings = new Crossings(this.network.lanes);
    this.traffic = new Traffic(this.network, this.crossings);
    let nextRouteTick: number;
    if (snapshot === undefined) {
      this.tickNow = 0;
      this.rng = createRng(city.seed);
      this.citizens = populate(
        city,
        this.zones,
        this.rng,
        options.population ?? DEFAULT_POPULATION,
        options.driveShare,
      );
      this.parking = new Parking(this.network.lanes, this.trips.lotDriveways());
      this.parking.fill(INITIAL_PARKED_SHARE);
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
      nextRouteTick = Math.round(ROUTE_REFRESH_HOURS * TICKS_PER_HOUR);
    } else {
      this.tickNow = snapshot.tick;
      this.rng = Uint32Array.from(snapshot.rng);
      this.citizens = copyCitizens(snapshot.citizens);
      this.parking = new Parking(this.network.lanes, this.trips.lotDriveways());
      if (snapshot.spaces === undefined) {
        snapshot.parked.forEach((cars, e) => {
          this.parking.fillStreet(e, cars);
        });
      } else {
        this.parking.load(snapshot.spaces);
        this.parking.look.set(snapshot.spaceLooks?.subarray(0, this.parking.count) ?? []);
      }
      this.closed = Uint8Array.from(snapshot.closed);
      this.crossings.claims.set(snapshot.claims?.subarray(0, this.crossings.claims.length) ?? []);
      this.demandOut = Float32Array.from(snapshot.demandOut);
      this.demandIn = Float32Array.from(snapshot.demandIn);
      this.stats = { ...snapshot.stats };
      this.pending = [...snapshot.pending];
      this.routeInputs = {
        driveTime: Float32Array.from(snapshot.routeInputs.driveTime),
        parkingPenalty: Float32Array.from(snapshot.routeInputs.parkingPenalty),
      };
      nextRouteTick = snapshot.nextRouteTick;
    }
    this.view = new OutputBuilder(this.outputHost());
    this.transit = new BusNetwork(
      this.transitHost(),
      snapshot?.transit ?? emptyTransit(START_MONEY),
    );
    this.closeStopKerbs();
    this.routes = this.build(
      this.routeInputs,
      snapshot?.transitInputs === undefined
        ? undefined
        : this.transit.restoreInputs(snapshot.transitInputs),
    );
    this.routesBuilt++;
    this.refresh = new RouteRefresh(
      nextRouteTick,
      (inputs) => new RouteBuild(this.network, this.walkTrees(), this.zones, inputs),
      snapshot?.nextRouteInputs,
    );
    this.kerbEdge = new Int32Array(this.citizens.count).fill(-1);
    this.walkCost = options.walkCost ?? snapshot?.walkCost ?? 1;
    this.carSlot = new Int32Array(this.citizens.count).fill(-1);
    this.drivewayBusy = new Uint8Array(this.parking.driveway.length);
    for (let c = 0; c < this.citizens.count; c++) {
      const ctz = this.citizens;
      if (ctz.phase[c] === Phase.drive && ((ctz.flags[c] ?? 0) & CitizenFlag.driveway) !== 0) {
        // A save from before cars kept theirs: where it set off from, if it's moving over already (see driveStep).
        const park = ctz.park[c] ?? 0;
        const i =
          (ctz.driveway[c] ?? 0) > 0
            ? (ctz.driveway[c] ?? 0) - 1
            : this.driving.drivewayAt(
                ctz.edge[c] ?? 0,
                (ctz.along[c] ?? 0) - PULL_OUT_LENGTH * (1 - Math.min(park, 1)),
              );
        ctz.driveway[c] = i + 1;
        this.drivewayBusy[i] = (this.drivewayBusy[i] ?? 0) + 1;
      }
    }
    this.plans = new CarPlans(this.citizens.count);
    if (snapshot?.carPlans !== undefined) {
      this.plans.load(snapshot.carPlans, this.routesBuilt, (e, next, after, count) => {
        const mask = this.traffic.routeMasks(e, next, after, count);
        return { mask, want: this.traffic.routeWant };
      });
    }
    this.scaleKey = new Int32Array(this.citizens.count).fill(-1);
    this.scaleDest = new Int32Array(this.citizens.count);
    this.scaleRoutes = new Int32Array(this.citizens.count).fill(-1);
    this.scaleOf = new Float64Array(this.citizens.count);
    this.moving = new Int32Array(this.citizens.count);
    this.kerbShare = new Float64Array(this.citizens.count);
    this.planner = new Planner(this.citizens, this.zones, this.rng, () => this.routes);
    const ctz = this.citizens;
    if (snapshot === undefined) {
      for (let c = 0; c < ctz.count; c++) {
        this.planner.plan(c, 0);
        ctz.wake[c] = Math.max(ctz.wake[c] ?? 0, 1);
      }
    }
    if (snapshot?.load !== undefined) {
      this.load.set(snapshot.load.subarray(0, this.load.length));
    }
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c];
      if (phase === Phase.drive) {
        const e = ctz.edge[c] ?? -1;
        // Not yet out of its kerb space: not counted till it pulls out (see kerbStep).
        if (e >= 0 && snapshot?.load === undefined && (ctz.park[c] ?? 0) < 1) {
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

  /** Everyone's state, to read only; for tests and tools such as `yarn ridership`. */
  get people(): Readonly<Citizens> {
    return this.citizens;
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
    this.applyDue();
    // After the commands: one may have edited the city, which rebuilds the citizens (see editCity).
    const ctz = this.citizens;
    if (this.rebuildNow) {
      this.routeInputs = this.captureRouteInputs();
      this.routes = this.build(this.routeInputs);
      this.routesBuilt++;
      this.kerbEdge.fill(-1);
      this.stats.routeBuilds++;
      this.refresh.rebuilt(this.tickNow);
      this.rebuildNow = false;
    } else {
      const done = this.refresh.step(this.tickNow, () => this.captureRouteInputs());
      if (done !== undefined) {
        this.routeInputs = done.inputs;
        this.transitInputs = this.transit.inputs(done.inputs.driveTime);
        this.routes = done.finish(this.transitInputs);
        this.routesBuilt++;
        this.plans.keepOnStreet(this.citizens, this.routesBuilt);
        this.kerbEdge.fill(-1);
        this.stats.routeBuilds++;
      }
    }
    while (this.wakes.peekKey() <= this.tickNow) {
      const key = this.wakes.peekKey();
      const c = this.wakes.pop();
      // A wake that was rescheduled or cancelled (boarding a bus) is stale.
      if (ctz.wake[c] === key) {
        this.trips.wake(c);
      }
    }
    this.move();
    this.transit.step();
    if (this.transit.networkVersion !== this.kerbsFor) {
      this.closeStopKerbs();
    }
    if (this.tickNow % DEMAND_DECAY_EVERY === 0) {
      for (let z = 0; z < this.zones.count; z++) {
        this.demandOut[z] = (this.demandOut[z] ?? 0) * DEMAND_DECAY;
        this.demandIn[z] = (this.demandIn[z] ?? 0) * DEMAND_DECAY;
      }
    }
    this.tickNow++;
  }

  /**
   * The slow work `command` would do on the city as it is (see prepareEdit), a piece per
   * step: run it ahead, while the simulation goes on, and applying the command takes less.
   * `coming` hears the city the command will make, with its depot's shed, as soon as it's known.
   */
  prepare(command: Command, coming?: Coming): Generator<void, void, void> {
    const taken = new Set(this.transit.depots.flatMap((d) => d.lots));
    return prepareEdit(this.city, command, taken, this.network.lanes, this, {
      inputs: this.routeInputs,
      keep: (build) => (this.preparedRoutes = build),
      coming,
    });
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
      parked: Int32Array.from(this.parking.takenOn),
      spaces: Uint8Array.from(this.parking.state),
      spaceLooks: Int32Array.from(this.parking.look),
      claims: Uint8Array.from(this.crossings.claims),
      load: Int32Array.from(this.load),
      walkCost: this.walkCost,
      closed: Uint8Array.from(this.closed),
      demandOut: Float32Array.from(this.demandOut),
      demandIn: Float32Array.from(this.demandIn),
      routeInputs: {
        driveTime: Float32Array.from(this.routeInputs.driveTime),
        parkingPenalty: Float32Array.from(this.routeInputs.parkingPenalty),
      },
      transitInputs: this.transit.saveInputs(this.transitInputs),
      driveSeconds: Float32Array.from(this.driveSeconds),
      driveLeft: Int32Array.from(this.driveLeft),
      nextRouteTick: this.refresh.nextTick,
      ...(this.refresh.inputs === undefined
        ? {}
        : {
            nextRouteInputs: {
              driveTime: Float32Array.from(this.refresh.inputs.driveTime),
              parkingPenalty: Float32Array.from(this.refresh.inputs.parkingPenalty),
            },
          }),
      carPlans: this.plans.snapshot(this.routesBuilt),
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

  /** What the person panel shows about citizen `c`; undefined for no such citizen. */
  citizenDetail(c: number): CitizenDetail | undefined {
    if (!Number.isInteger(c) || c < 0 || c >= this.citizens.count) {
      return undefined;
    }
    return citizenDetail(this.citizens, this.zones, this.routes, this.walkCost, c, this.tickNow);
  }

  /** Lot `lot` for the building panel; undefined for no such lot. */
  buildingDetail(lot: number): BuildingDetail | undefined {
    if (!Number.isInteger(lot) || lot < 0 || lot >= this.city.lots.block.length) {
      return undefined;
    }
    return buildingDetail(this.city, this.citizens, this.zones, this.routes, this.walkCost, lot);
  }

  hash(): string {
    const h = new Hasher().number(this.tickNow).bytes(this.rng).number(this.citizens.count);
    for (const name of CITIZEN_FIELD_NAMES) {
      h.bytes(this.citizens[name]);
    }
    h.bytes(this.parking.state)
      .bytes(this.crossings.claims)
      .bytes(this.closed)
      .bytes(this.load)
      .bytes(this.demandOut)
      .bytes(this.demandIn)
      .bytes(this.routeInputs.driveTime)
      .bytes(this.routeInputs.parkingPenalty)
      .bytes(this.driveSeconds)
      .bytes(this.driveLeft)
      .number(this.refresh.nextTick);
    const next = this.refresh.inputs;
    h.number(next === undefined ? 0 : 1);
    if (next !== undefined) {
      h.bytes(next.driveTime).bytes(next.parkingPenalty);
    }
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
          if ((ctz.wait[c] ?? 0) >= STUCK_TICKS) {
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
    for (const value of this.parking.takenOn) {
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
    return this.view.output(previous);
  }

  /** Walking trees, kept across route rebuilds. */
  walkTrees(): WalkTrees {
    return this.walkPaths.walking().trees;
  }

  /** Pavements and crossings, for drawing walkers and routing them. */
  walkways(): Walkways {
    return this.walkPaths.walking().ways;
  }

  // --- Commands ---

  private apply(command: Command): void {
    this.stats.commandsApplied++;
    if (command.type === 'closeStreet') {
      const edge = this.trips.nearestCarEdge(command.x, command.y);
      if (edge < 0) {
        return;
      }
      this.closed[edge] = command.closed ? 1 : 0;
      this.rebuildNow = true;
    }
    const changed = this.transit.apply(command);
    const edits = this.cityEdits.splice(0);
    for (const { city, edit } of edits) {
      this.editCity(city, edit);
      this.transit.cityEdited(edit);
    }
    // A new city has its routes built already.
    if (changed && edits.length === 0) {
      this.rebuildNow = true;
    }
  }

  /**
   * Swaps in `city`, this one with a depot's junction cut into a street (see
   * DepotJunction), and carries everyone over: cars, walkers, buses, stops,
   * lines, kerb parking. The lots the edit takes are removed (see removeLots). The simulation is rebuilt in place, so the objects
   * it holds (network, zones, citizens, transit...) are new ones: read them
   * from it again, don't keep them.
   */
  editCity(city: City, edit: DepotJunction): void {
    const walkers = this.walkPaths.walkersOn(edit.split);
    const remapped = remapSnapshot(this.snapshot(), this.city, city, edit, this);
    const taken = removeLots(city, remapped, edit.takenLots);
    this.init(taken.city, taken.snapshot, {});
    this.refresh.edited(this.tickNow);
    this.walkPaths.putBack(walkers);
  }

  /** Closes kerb parking at every stop, for its build-out, and opens it where a stop has gone. */
  private closeStopKerbs(): void {
    this.kerbsFor = this.transit.networkVersion;
    this.parking.close(this.transit.kerbStretches());
  }

  /** What the bus network sees of the simulation. */
  private outputHost(): OutputHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const sim = this;
    return {
      city: this.city,
      network: this.network,
      zones: this.zones,
      citizens: this.citizens,
      parking: this.parking,
      traffic: this.traffic,
      closed: this.closed,
      load: this.load,
      demandIn: this.demandIn,
      demandOut: this.demandOut,
      get transit() {
        return sim.transit;
      },
      get tickNow() {
        return sim.tickNow;
      },
      get carSlot() {
        return sim.carSlot;
      },
      counts: () => this.counts(),
      cornerToward: (node, lot) => this.walkPaths.cornerToward(node, lot),
      doorLeg: (c) => this.walkPaths.doorLeg(c),
      drawPath: (c, e, side) => this.walkPaths.drawPath(c, e, side),
    };
  }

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
      crossings: this.crossings,
      editCity: (city, edit) => {
        this.cityEdits.push({ city, edit });
      },
      carSpeedOn: (d) => this.carSpeedOn(d),
      place: (from, leave, d, enter, exit, along, axles, through) =>
        this.view.placeVehicle(from, leave, d, enter, exit, along, axles, through),
      placeRanked: (from, fromLane, d, rank, rankTo, shift, speed, along, front) => {
        const place = this.view.placeRanked(
          from,
          fromLane,
          d,
          rank,
          rankTo,
          shift,
          speed,
          along,
          front,
        );
        return { x: place.x, y: place.y, z: this.view.laneZ(place), heading: place.heading };
      },
      schedule: (c, tick) => {
        this.trips.schedule(c, tick);
      },
      walkOn: (c, node) => {
        this.trips.walkOn(c, node);
      },
      walkFrom: (c, stop, off) => {
        this.trips.walkFrom(c, stop, off);
      },
    };
  }

  // --- Routes ---

  private captureRouteInputs(): RouteInputs {
    const net = this.network;
    const driveTime = new Float32Array(2 * net.edgeCount);
    // The queue on each street now: drivers standing in it hold up whoever comes next.
    const standing = new Float32Array(driveTime.length);
    // And the longest any car standing in it (in the lane, not at the kerb) has been on it, in seconds.
    const longest = new Float32Array(driveTime.length);
    const ctz = this.citizens;
    for (let c = 0; c < ctz.count; c++) {
      const e = ctz.edge[c] ?? -1;
      if (ctz.phase[c] === Phase.drive && e >= 0 && (ctz.speed[c] ?? 0) < STOPPED_SPEED) {
        standing[e] = (standing[e] ?? 0) + 1;
        if ((ctz.park[c] ?? 0) === 0) {
          const on = (this.tickNow - (ctz.edgeTick[c] ?? this.tickNow)) * SECONDS_PER_TICK;
          longest[e] = Math.max(longest[e] ?? 0, on);
        }
      }
    }
    const memory = DRIVE_MEMORY_HOURS * TICKS_PER_HOUR;
    for (let d = 0; d < driveTime.length; d++) {
      const speed = this.carSpeedOn(d);
      if (speed === 0 || this.closed[d >> 1] === 1) {
        driveTime[d] = Infinity;
        continue;
      }
      const formula =
        net.lengthOf(d) / speed +
        (net.signal[net.head[d] ?? 0] === 1 ? SIGNAL_DELAY : 0) +
        ((standing[d] ?? 0) * QUEUE_DELAY) / Math.max(1, net.lanes.lanes(d));
      // What cars that left it took, beyond the formula, fading since the last one left.
      const left = this.driveLeft[d] ?? -1;
      const seen =
        left < 0
          ? formula
          : formula +
            Math.max(0, (this.driveSeconds[d] ?? 0) - formula) *
              PortableMath.exp(-(this.tickNow - left) / memory);
      driveTime[d] = Math.max(formula, seen, longest[d] ?? 0);
    }
    // Drivers circling for a space (none free by the door), by the zone they're bound for.
    const searching = new Int32Array(this.zones.count);
    for (let c = 0; c < ctz.count; c++) {
      if (ctz.phase[c] === Phase.drive && (ctz.aim[c] ?? 0) > 0) {
        const z = this.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
        searching[z] = (searching[z] ?? 0) + 1;
      }
    }
    const parkingPenaltyByZone = new Float32Array(this.zones.count);
    for (let z = 0; z < this.zones.count; z++) {
      let spaces = 0;
      let parked = 0;
      for (const e of this.zones.kerbEdges[z] ?? []) {
        spaces += this.parking.spacesOn[e] ?? 0;
        parked += this.parking.takenOn[e] ?? 0;
      }
      parkingPenaltyByZone[z] = parkingPenalty(parked, spaces, searching[z] ?? 0);
    }
    return { driveTime, parkingPenalty: parkingPenaltyByZone };
  }

  /** The route table from `inputs`, with `transit` or the network's transit as it is now. */
  private build(inputs: RouteInputs, transit = this.transit.inputs(inputs.driveTime)): RouteTable {
    this.transitInputs = transit;
    const ready = this.preparedRoutes;
    this.preparedRoutes = undefined;
    if (ready?.matches(this.network, this.walkTrees(), this.zones, inputs) === true) {
      return ready.finish(transit, inputs);
    }
    return buildRouteTable(this.network, this.walkTrees(), this.zones, inputs, transit);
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

  // --- Moving ---

  private move(): void {
    const ctz = this.citizens;
    const n = ctz.count;
    this.crossings.setLights(this.transit.signals, this.tickNow * SECONDS_PER_TICK);
    const moving = this.pedestrians.countCrossings();
    // Every vehicle on a street into traffic, which moves them all; then each takes up where it got to.
    const traffic = this.traffic;
    traffic.begin(this.tickNow);
    traffic.useRoutes(this.routeInputs.driveTime, this.routes.driveAfter, this.routes.nextAfter);
    this.carSlot.fill(-1);
    for (const c of moving) {
      if (ctz.phase[c] !== Phase.drive) {
        continue;
      }
      if ((ctz.edge[c] ?? -1) >= 0) {
        const goal = ctz.goal[c] ?? 0;
        const space = (ctz.space[c] ?? 0) - 1;
        if (goal > 0 && space >= 0) {
          // About to back into a space, or doing so: those behind hang back short of it.
          const e = ctz.edge[c] ?? 0;
          const at = this.parking.along[space] ?? 0;
          const kerbLane = Math.max(0, this.network.lanes.lanes(e) - 1);
          if (
            (ctz.along[c] ?? 0) - CAR_BODY.back > at - CAR_BODY.back - 1 &&
            (ctz.laneTo[c] ?? -1) === kerbLane
          ) {
            // Firm once it is backing in: one that got close anyway stops as short as it can.
            traffic.keepAt(e, kerbLane, at, CAR_BODY, (ctz.park[c] ?? 0) > 0);
          }
          if ((ctz.park[c] ?? 0) > 0) {
            continue; // Out of the lane's queue, backing in.
          }
        }
        if ((ctz.park[c] ?? 0) >= 1 && goal === 0) {
          // Still at the kerb, out of the lane; after a while those coming along let it out.
          if ((ctz.wait[c] ?? 0) * SECONDS_PER_TICK >= KERB_PATIENCE) {
            const e = ctz.edge[c] ?? 0;
            traffic.keepAt(
              e,
              Math.max(0, this.network.lanes.lanes(e) - 1),
              ctz.along[c] ?? 0,
              CAR_BODY,
            );
          }
          continue;
        }
        this.carSlot[c] = this.driving.addCar(c);
      } else if ((ctz.wait[c] ?? 0) * SECONDS_PER_TICK >= KERB_PATIENCE) {
        const next = this.driving.routeOn(c, ctz.node[c] ?? 0);
        if (next >= 0) {
          traffic.keepFor(next, Math.max(0, this.network.lanes.lanes(next) - 1), CAR_BODY);
        }
      }
    }
    this.transit.addTraffic(traffic);
    traffic.index();
    traffic.run();
    // Start somewhere new each tick, so no one always loses the race for
    // the last space on a segment.
    const first = n > 0 ? (this.tickNow * 7919) % n : 0;
    // The walkers and drivers, in citizen order from `first` round to it.
    let lo = 0;
    let hi = moving.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((moving[mid] ?? 0) < first) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = 0; i < moving.length; i++) {
      const k = lo + i < moving.length ? lo + i : lo + i - moving.length;
      const c = moving[k] ?? 0;
      const phase = ctz.phase[c];
      if (phase === Phase.walk) {
        this.pedestrians.walkStep(c);
      } else if (phase === Phase.drive) {
        this.driving.driveStep(c);
      }
    }
  }
}
