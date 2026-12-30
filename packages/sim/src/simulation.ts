import type { City, RngState, StreetKind } from '@neon-transit/core';
import {
  createRng,
  Hasher,
  heightAt,
  SEA_LEVEL,
  PAVEMENT_CENTRE,
  StreetFlag,
  surfaceAt,
  nextFloat,
  SECONDS_PER_TICK,
  TICKS_PER_HOUR,
  TICKS_PER_SECOND,
  PortableMath,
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
import { type Drawn, Doorways } from './boarding.ts';
import { directWalkSeconds, journeyCosts, modeShares, parkingPenalty } from './choice.ts';
import type { CitizenDetail } from './citizen-detail.ts';
import type { BuildingDetail } from './building-detail.ts';
import { buildingDetail } from './building-detail.ts';
import { citizenDetail } from './citizen-detail.ts';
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
import { Crossings, Half } from './crossings.ts';
import { MinHeap } from './heap.ts';
import { Parking, Space } from './parking.ts';
import type { Connector, LanePlace } from './lanes.ts';
import { Turn } from './lanes.ts';
import { RoadNetwork } from './network.ts';
import { Planner } from './planner.ts';
import { CarPlans, type CarPlansSnapshot } from './car-plans.ts';
import { RouteRefresh } from './route-refresh.ts';
import type { RouteInputs, RouteTable } from './router.ts';
import { buildRouteTable, RouteBuild } from './router.ts';
import { changeSpan, MAX_AHEAD, PICK_LANE, SHORT_STREET, Traffic, VehicleKind } from './traffic.ts';
import type { StopState, TransitSnapshot } from './transit.ts';
import { coverageGrid, emptyTransit } from './transit.ts';
import {
  DEFAULT_POPULATION,
  DEMAND_HALF_LIFE_HOURS,
  CREEP_SPEED,
  KERB_PATIENCE,
  CAR_WALK,
  FACING_AWAY,
  PARK_NEAR,
  PULL_SECONDS,
  PULL_OUT_LENGTH,
  PARK_PAST,
  REVERSE_SECONDS,
  SIT_SECONDS,
  PARK_WAIT,
  PARK_SEARCH,
  WALK_SPEED,
  QUEUE_DELAY,
  DRIVE_MEMORY_HOURS,
  DRIVE_SAMPLE_WEIGHT,
  GIVE_UP_WAIT,
  STOPPED_SPEED,
  YARD_LOOK,
  ZONE_SIZE,
  INITIAL_PARKED_SHARE,
  KERB_LOOK,
  NEAR_WALK,
  CAR_BODY,
  JAMMED_SPEED_SHARE,
  ROUTE_REFRESH_HOURS,
  SIGNAL_DELAY,
  START_MONEY,
  TRAM_BODY,
} from './tuning.ts';
import type { NearTree } from './walk-routes.ts';
import { nearDist, nearNext, walkState, WalkTrees } from './walk-routes.ts';
import { hash, kerbKey, stopKey, walkLine, type WaitPlace, WaitSpots } from './waiting.ts';
import { Walkways } from './walkways.ts';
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

/** Kinds of moving thing in SimOutput.agentKind. People on a bus aren't agents: they're in busLoad. */
/**
 * parkedCar: a car standing in a kerb parking space, nobody in it. They come after
 * the citizens in the agent arrays, with agentId = citizen count + the space's number,
 * so each space keeps its id; agentSignal is 0.
 */
export const AgentKind = { walker: 1, car: 2, stuckCar: 3, waiting: 4, parkedCar: 5 } as const;

/** A car's lights as SimOutput.agentSignal packs them: brake lights, the indicator (Turn: 1 left, -1 right) and reversing lights. */
export function signalBits(brake: boolean, indicator: number, reverse = false): number {
  return (brake ? 1 : 0) | (indicator > 0 ? 2 : indicator < 0 ? 4 : 0) | (reverse ? 8 : 0);
}

/** Braking harder than this, m/s², shows the brake lights. */
const BRAKE_ACCEL = 1;
/** Metres either side of its goal a car pulling in counts as there, or past it. */
const PASSED_GOAL = 1;
/** Seconds of driving within which a car finds its own way onto the street it aims to park on (see toAim). */
const AIM_REACH = 600;
/**
 * A search out from a street aimed at, backwards over the streets that lead
 * onto it: per directed edge the seconds found so far, and what is still to
 * look at. It goes only as far as it has been asked about (see aimBest).
 */
interface AimSearch {
  readonly dist: Float64Array;
  readonly heap: MinHeap;
}

/** Bytes of toAim distances kept at once, 8 per directed edge per street aimed at (their heaps come on top, mostly small). */
const AIM_CACHE_BYTES = 32 * 1024 * 1024;
/** Eases 0 to 1 in and out (smoothstep). */
function smooth(f: number): number {
  return f * f * (3 - 2 * f);
}

/** Share of the way into a space a car backing in is turned out most: past half, so the second turn, swinging its nose in, is the sharper. */
const S_PEAK = 0.75;

/** Metres from a car's middle back to its rear axle, which follows the way it turns. */
const REAR_AXLE = 1.4;

/**
 * The way a car's back axle goes to get `span` metres on and `w` metres over,
 * `u` (0 to 1) of the way along it, with the steering eased in and out: the
 * heading goes 0 to its most and back (`bends` 2: an S, as backing into a
 * space) or 0 to its most (`bends` 1: a turn off, as into a driveway).
 * `along` and `over` are metres gone on and over, `turn` the heading off
 * straight, radians (towards the side it goes over to; an S turns back).
 */
function easedCurve(
  span: number,
  w: number,
  u: number,
  bends: 1 | 2,
): { along: number; over: number; turn: number } {
  const STEPS = 32;
  // An S turns its most at S_PEAK of the way, then in more sharply: the nose clears the car in front.
  const shape = (t: number): number =>
    bends === 1
      ? (1 - PortableMath.cos(Math.PI * t)) / 2
      : t < S_PEAK
        ? (1 - PortableMath.cos((Math.PI * t) / S_PEAK)) / 2
        : (1 + PortableMath.cos((Math.PI * (t - S_PEAK)) / (1 - S_PEAK))) / 2;
  const walk = (most: number, upTo: number): { x: number; y: number } => {
    let x = 0;
    let y = 0;
    const n = Math.max(1, Math.round(STEPS * upTo));
    for (let i = 0; i < n; i++) {
      const h = most * shape(((i + 0.5) / n) * upTo);
      x += PortableMath.cos(h) / n;
      y += PortableMath.sin(h) / n;
    }
    return { x: x * upTo, y: y * upTo };
  };
  // The most it turns, and the metres per unit of walk: the dear part, and the same all the way along.
  const key = `${String(bends)} ${String(span)} ${String(w)}`;
  let fit = easedFits.get(key);
  if (fit === undefined) {
    fit = fitEased(span, w, bends, walk);
    if (easedFits.size >= EASED_FITS_KEPT) {
      easedFits.clear();
    }
    easedFits.set(key, fit);
  }
  const at = walk(fit.most, u);
  return { along: at.x * fit.length, over: at.y * fit.length, turn: fit.most * shape(u) };
}

/** easedCurve's fits by bends, span and w: a car pulling in or out keeps one all the way. */
const easedFits = new Map<string, { most: number; length: number }>();
const EASED_FITS_KEPT = 4096;

/** The most an eased curve turns to get `w` over in `span` on, and its metres per unit of `walk`. */
function fitEased(
  span: number,
  w: number,
  bends: 1 | 2,
  walk: (most: number, upTo: number) => { x: number; y: number },
): { most: number; length: number } {
  // The most it turns: whatever gets the right share over for the distance on.
  let lo = 0;
  let hi = bends === 2 ? Math.PI / 2 : Math.PI * 0.75;
  for (let k = 0; k < 24; k++) {
    const mid = (lo + hi) / 2;
    const end = walk(mid, 1);
    if (end.y / end.x < w / span) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const most = (lo + hi) / 2;
  return { most, length: span / walk(most, 1).x };
}

/** Metres past its space, at least, a car stops to back in from. */
const MIN_BACK_IN = 3;
/** Seconds someone waits by the driveway for another car to come out of it first. */
const DRIVEWAY_RETRY = 5;
/** Metres before its space a car pulling in starts indicating. */
const PULL_IN_SIGNAL = 30;
/** Metres a car turning off into a driveway rolls on as it turns: it stops that far short of it to turn in. */
const DRIVEWAY_TURN = 5;
/** m/s² a driver plans on braking at to pull in to a space ahead. */
const PULL_IN_BRAKE = 2;
/** How much faster or slower than WALK_SPEED someone walks, at most: each their own pace. */
const PACE_SPREAD = 0.15;
/** A car held up this long counts as stuck (drawn so, and in the counts). */
const STUCK_TICKS = 5 * TICKS_PER_SECOND;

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
  /** Height in metres: the street surface as the 3D view draws it, or the ground (at least sea level) off the streets. */
  readonly agentZ: Float32Array;
  /** Travel direction in radians, atan2(dy, dx); 0 for someone waiting at a node. */
  readonly agentHeading: Float32Array;
  /** Cars: bit 0 brake lights; bits 1 and 2 the indicator, left and right; bit 3 reversing (see signalBits). */
  readonly agentSignal: Uint8Array;
  /** Per agent: a car's look (picks its model and colour), the same car keeping it parked and driven. */
  readonly agentLook: Int32Array;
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

/** The ground or the sea surface, the same as the 3D view's streets and doors. */
function groundAt(city: City, x: number, y: number): number {
  return Math.max(heightAt(city, x, y), SEA_LEVEL);
}

/** The point a share `t` of the way along polyline `leg` (x, y pairs), and the heading there. */
function alongLeg(leg: readonly number[], t: number): { x: number; y: number; heading: number } {
  let total = 0;
  for (let k = 2; k < leg.length; k += 2) {
    total += Math.hypot((leg[k] ?? 0) - (leg[k - 2] ?? 0), (leg[k + 1] ?? 0) - (leg[k - 1] ?? 0));
  }
  let left = t * total;
  for (let k = 2; k < leg.length; k += 2) {
    const dx = (leg[k] ?? 0) - (leg[k - 2] ?? 0);
    const dy = (leg[k + 1] ?? 0) - (leg[k - 1] ?? 0);
    const span = Math.hypot(dx, dy);
    if (left <= span || k + 2 >= leg.length) {
      const f = span > 0 ? Math.min(left / span, 1) : 0;
      return {
        x: (leg[k - 2] ?? 0) + dx * f,
        y: (leg[k - 1] ?? 0) + dy * f,
        heading: PortableMath.atan2(dy, dx),
      };
    }
    left -= span;
  }
  return { x: leg[0] ?? 0, y: leg[1] ?? 0, heading: 0 };
}

/** Radians a drawn path turns by, at most, and still counts as going straight on. */
const STRAIGHT_TURN = 0.3;
/** What drawCar keeps per citizen: the CAR_MEMO_KEYS numbers it placed a car from, then x, y, z and heading. */
const CAR_MEMO_KEYS = 8;
const CAR_MEMO = CAR_MEMO_KEYS + 4;

/** Metres before a corner, a crossing or the end of their path a walker is back on the drawn line. */
const LINE_FADE = 4;

/**
 * Metres from `u` metres along drawn path `path` (on its segment k) to the
 * nearest end of the straight bit of pavement it is on, up to LINE_FADE:
 * where a walker can keep to a line of their own without cutting a corner
 * or stepping off the kerb.
 */
function straightReach(path: DrawPath, k: number, u: number): number {
  const last = path.at.length - 1;
  if ((path.cross[k] ?? -1) >= 0) {
    return 0;
  }
  const heading = (j: number): number => path.heading[j] ?? 0;
  const long = (j: number): boolean => (path.at[j] ?? 0) - (path.at[j - 1] ?? 0) > 0.05;
  // Against their own segment, so the many small turns of a rounded corner add up.
  const bends = (a: number, b: number): boolean => {
    const d = Math.abs(heading(a) - heading(b));
    return Math.min(d, 2 * Math.PI - d) > STRAIGHT_TURN;
  };
  // Back to where it stops being straight (or the start), then on ahead the same way.
  let back = k;
  for (let j = k - 1; j >= 1 && u - (path.at[j] ?? 0) < LINE_FADE; j--) {
    if (!long(j)) {
      continue;
    }
    if ((path.cross[j] ?? -1) >= 0 || bends(j, k)) {
      break;
    }
    back = j;
  }
  let ahead = k;
  for (let j = k + 1; j <= last && (path.at[j - 1] ?? 0) - u < LINE_FADE; j++) {
    if (!long(j)) {
      continue;
    }
    if ((path.cross[j] ?? -1) >= 0 || bends(j, k)) {
      break;
    }
    ahead = j;
  }
  const from = path.at[back - 1] ?? 0;
  const to = path.at[ahead] ?? 0;
  return Math.min(u - from, to - u, LINE_FADE);
}

/** Where the road is by segment k of drawn path `path`: as for roadFirst, 0 between crossings. */
function roadSide(path: DrawPath, k: number): number {
  const before = path.firstCross <= k;
  const after = path.lastCross > k;
  return !before ? path.roadFirst : !after ? path.roadLast : 0;
}

/** The point a share `t` of the way along drawn path `path`. */
function pathPoint(path: DrawPath, t: number): { x: number; y: number } {
  const last = path.at.length - 1;
  const u = Math.min(Math.max(t, 0), 1) * (path.at[last] ?? 0);
  let k = 1;
  while (k < last && (path.at[k] ?? 0) < u) {
    k++;
  }
  const a0 = path.at[k - 1] ?? 0;
  const span = (path.at[k] ?? a0) - a0;
  const f = span > 0 ? Math.min(Math.max((u - a0) / span, 0), 1) : 0;
  const x0 = path.x[k - 1] ?? 0;
  const y0 = path.y[k - 1] ?? 0;
  return { x: x0 + ((path.x[k] ?? x0) - x0) * f, y: y0 + ((path.y[k] ?? y0) - y0) * f };
}

/** The share of the way along drawn path `path` nearest (x, y), short of its first crossing. */
function nearestOnPavement(path: DrawPath, x: number, y: number): number {
  const total = path.at[path.at.length - 1] ?? 0;
  let best = Infinity;
  let u = 0;
  for (let k = 1; k < path.at.length && (path.cross[k] ?? -1) < 0; k++) {
    const x0 = path.x[k - 1] ?? 0;
    const y0 = path.y[k - 1] ?? 0;
    const dx = (path.x[k] ?? x0) - x0;
    const dy = (path.y[k] ?? y0) - y0;
    const span = dx * dx + dy * dy;
    const f = span > 0 ? Math.min(Math.max(((x - x0) * dx + (y - y0) * dy) / span, 0), 1) : 0;
    const d = Math.hypot(x0 + dx * f - x, y0 + dy * f - y);
    if (d < best) {
      best = d;
      const a0 = path.at[k - 1] ?? 0;
      u = a0 + ((path.at[k] ?? a0) - a0) * f;
    }
  }
  return total > 0 ? u / total : 0;
}

/** Pushes onto `leg` the points of drawn path `path` from share `t0` of the way along to `t1`. */
function pathBetween(path: DrawPath, t0: number, t1: number, leg: number[]): void {
  const total = path.at[path.at.length - 1] ?? 0;
  const u0 = Math.min(Math.max(t0, 0), 1) * total;
  const u1 = Math.min(Math.max(t1, 0), 1) * total;
  const a = pathPoint(path, t0);
  leg.push(a.x, a.y);
  const ks: number[] = [];
  for (let k = 1; k < path.at.length - 1; k++) {
    const at = path.at[k] ?? 0;
    if (at > Math.min(u0, u1) && at < Math.max(u0, u1)) {
      ks.push(k);
    }
  }
  if (u1 < u0) {
    ks.reverse();
  }
  for (const k of ks) {
    leg.push(path.x[k] ?? 0, path.y[k] ?? 0);
  }
  const b = pathPoint(path, t1);
  leg.push(b.x, b.y);
}

/** Metres a crowd at a stop keeps clear of the junctions at its street's ends, and may always spread either way. */
const STOP_JUNCTION_CLEAR = 6;
const STOP_CROWD_MIN = 1.6;
/** Metres back from a stop a crowd may spread: beside where a tram (the longest) stands, as it pulls up with its nose at the stop. */
const STOP_CROWD_BACK = TRAM_BODY.back;
/** Metres a crowd at a zebra's kerb may spread along it: toward the junction, and away. */
const KERB_TOWARD_JUNCTION = 0.8;
const KERB_CROWD_REACH = 20;

/**
 * Walking's pavements, crossings and trees, which depend only on the city
 * (walk times never change in a run). Every simulation of the same City
 * object shares them, so the second one (a test, a reload) skips building
 * them. A road edit makes a new City, and with it new ones: this assumes a
 * City is never changed in place, and that RoadNetwork(city) takes nothing
 * but the city. The trees' scratch buffers are shared too, which is safe
 * while every use of them runs to the end synchronously.
 */
interface Walking {
  readonly ways: Walkways;
  readonly trees: WalkTrees;
  /** Per destination lot, walked to: the walking tree to its front pavement round it. */
  readonly nearLots: Map<number, NearTree>;
}
const sharedWalking = new WeakMap<City, Walking>();

/** Where a walker on a segment is drawn: see Simulation.drawPath. */
interface DrawPath {
  /** Points in city space; z is the street surface on a pavement, NaN off the streets (the ground). */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Metres along the path to each point; the last is its length. */
  readonly at: Float64Array;
  /** Per point: the arm crossed on the way to it, -1 for none (see Walkways). */
  readonly cross: Int32Array;
  /**
   * Where the road is, before its first crossing and after its last: +1 on
   * the left of the way along, -1 on the right, 0 not known (no street after).
   */
  readonly roadFirst: number;
  readonly roadLast: number;
  /** The first point past 0 with a crossing (the point count for none), and the last (-1 for none). */
  readonly firstCross: number;
  readonly lastCross: number;
  /** Per point past 0: the heading of the stretch to it. */
  readonly heading: Float64Array;
}

/** Slack in metres when matching a walker's spot on their path to a kerb. */
const KERB_EPSILON = 1e-6;
/** Metres a car can be off its lane's line from tail to head in carsNear: across a wide road, or through a big junction. */
const CARS_NEAR_SLACK = 60;

export class Simulation {
  readonly city: City;
  readonly network: RoadNetwork;
  readonly zones: Zones;
  private tickNow: number;
  private readonly rng: RngState;
  private readonly citizens: Citizens;
  /** Kerb parking spaces and the cars in them. */
  private readonly parking: Parking;
  /** Per driveway (see Parking): cars in it setting off (driving, CitizenFlag.driveway); one at a time. Rebuilt from the citizens. */
  private drivewayBusy: Uint8Array;
  /** Per street edge: 1 when closed to vehicles. */
  private readonly closed: Uint8Array;
  /** Drawing only: per node, how far back from it things stop. */
  private kerb: Float64Array | undefined;
  private walkingCache: Walking | undefined;
  /** Drawing only: the street's height under each parking space. */
  private parkedZ: Float32Array | undefined;
  /** Scratch for move: who walks or drives this tick. */
  private readonly moving: Int32Array;
  /** Walkers' drawn paths by (segment, side, next segment, next side); bounded by the street graph. */
  private readonly pathCache = new Map<number, DrawPath>();
  /** Per citizen, CAR_MEMO numbers: what drawCar last placed their car from, then where. */
  private carMemo = new Float64Array(0);
  /**
   * Per walker: the street path drawPath last gave them, with the segment,
   * side and destination it was for, good while the route table it came
   * from stands. Saves finding the next segment again every frame.
   */
  /** Per citizen, the point of its draw path it was last drawn short of (see output). */
  private walkHint = new Int32Array(0);
  private pathMemo: {
    routes: RouteTable | undefined;
    edge: Int32Array;
    side: Int8Array;
    dest: Int32Array;
    path: (DrawPath | undefined)[];
  } = {
    routes: undefined,
    edge: new Int32Array(0),
    side: new Int8Array(0),
    dest: new Int32Array(0),
    path: [],
  };
  private readonly load: Int32Array;
  private readonly demandOut: Float32Array;
  private readonly demandIn: Float32Array;
  private routeInputs: RouteInputs;
  /** Per directed edge: what cars leaving it took on it, for the router (see captureRouteInputs). */
  private readonly driveSeconds: Float32Array;
  private readonly driveLeft: Int32Array;
  private routes: RouteTable;
  private readonly refresh: RouteRefresh;
  private rebuildNow = false;
  /** The transit network version the kerb parking was last closed for (see closeStopKerbs). */
  private kerbsFor = -1;
  private readonly stats: SimStats;
  private readonly pending: StampedCommand[];
  private readonly wakes = new MinHeap(1024);
  /** Who has each pedestrian crossing; counts rebuilt every tick. */
  private readonly crossings: Crossings;
  /** Where people waiting are drawn (drawing only; not saved). */
  private readonly waitSpots = new WaitSpots();
  /** Where those getting on and off buses are drawn (drawing only, not saved). */
  private readonly doorways = new Doorways();
  private readonly traffic: Traffic;
  /** Per citizen: their car's slot in traffic this tick, -1 for none. */
  private carSlot: Int32Array;
  private readonly walkCost: number;
  /** Per citizen, findWay's answer: the way on their car plans from the street it is on. */
  private readonly plans: CarPlans;
  /**
   * Per street aimed at, its search (see toAim), most recently used last;
   * for the route build `aimRoutes`.
   */
  private readonly aimDist = new Map<number, AimSearch>();
  private aimRoutes = -1;
  /** Per directed edge, how many drivers aim to park on it (see aimForSpace); counted afresh each tick it's needed. */
  private aimers = new Int32Array(0);
  private aimersTick = -1;
  /** Per citizen, drawnScale's answer: for which pavement, way there, destination and route build. */
  private scaleKey: Int32Array;
  private scaleDest: Int32Array;
  private scaleRoutes: Int32Array;
  private scaleOf: Float64Array;
  /** How many times the route table has been built, so findWay knows its answers are stale. */
  private routesBuilt = 0;
  /**
   * Per citizen, derived: the segment walked and the share along it where
   * the next kerb is (Infinity past the last), so a walker far from one
   * needn't look at their path. Dropped when routes change their paths.
   */
  private readonly kerbEdge: Int32Array;
  private readonly kerbShare: Float64Array;
  private readonly planner: Planner;
  /** The player's stops, lines and buses, and the money. */
  readonly transit: BusNetwork;

  constructor(city: City, snapshot?: SimSnapshot, options: SimOptions = {}) {
    this.city = city;
    this.network = new RoadNetwork(city);
    this.zones = new Zones(city, this.network);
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
      this.parking = new Parking(this.network.lanes, this.lotDriveways());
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
      this.parking = new Parking(this.network.lanes, this.lotDriveways());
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
    this.transit = new BusNetwork(
      this.transitHost(),
      snapshot?.transit ?? emptyTransit(START_MONEY),
    );
    this.closeStopKerbs();
    this.routes = this.build(this.routeInputs);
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
        // Where it set off from, if it's moving over already (see driveStep).
        const park = ctz.park[c] ?? 0;
        const i = this.drivewayAt(
          ctz.edge[c] ?? 0,
          (ctz.along[c] ?? 0) - PULL_OUT_LENGTH * (1 - Math.min(park, 1)),
        );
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
    const ctz = this.citizens;
    this.applyDue();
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
        this.routes = done.finish(this.transit.inputs(done.inputs.driveTime));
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
        this.wake(c);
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
    const ctz = this.citizens;
    const net = this.network;
    const zones = this.zones;
    const p = this.parking;
    let parkedCars = 0;
    for (let i = 0; i < p.count; i++) {
      const state = p.state[i];
      if (state === Space.parked || state === Space.claimed) {
        parkedCars++;
      }
    }
    const room = ctz.count + parkedCars;
    const fits = previous !== undefined && previous.agentX.length >= room;
    const agentX = fits ? previous.agentX : new Float32Array(Math.max(64, room));
    const agentY = fits ? previous.agentY : new Float32Array(agentX.length);
    const agentKind = fits ? previous.agentKind : new Uint8Array(agentX.length);
    const agentId = fits ? previous.agentId : new Int32Array(agentX.length);
    const agentZ = fits ? previous.agentZ : new Float32Array(agentX.length);
    const agentHeading = fits ? previous.agentHeading : new Float32Array(agentX.length);
    const agentSignal = fits ? previous.agentSignal : new Uint8Array(agentX.length);
    const agentLook = fits ? previous.agentLook : new Int32Array(agentX.length);
    // Agents on a segment, with the segment and the share of it behind them
    // (then, once placed on their drawn path, metres along that path).
    const onEdge: number[] = [];
    const drawEdge = new Int32Array(agentX.length);
    const drawAlong = new Float64Array(agentX.length);
    const spots = this.waitSpots;
    spots.fit(ctz.count);
    const fleet = this.transit.busOutput();
    const doorways = this.doorways;
    doorways.frame(ctz.count, fleet);
    const now = this.tickNow * SECONDS_PER_TICK;
    let n = 0;
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c];
      let boarding: Drawn | undefined;
      if (phase === Phase.ride) {
        // Still drawn walking up to the door while they're on their way, even once through it.
        boarding = doorways.boarding(
          c,
          ctz.bus[c] ?? -1,
          (ctz.wake[c] ?? -1) * SECONDS_PER_TICK,
          now,
          spots.last(c, now),
        );
        if (boarding === undefined) {
          doorways.aboard(c, ctz.bus[c] ?? -1);
          spots.walking(c, 0, 0, now, false);
          continue;
        }
      } else if (
        phase === Phase.walk &&
        ((ctz.flags[c] ?? 0) & CitizenFlag.alighting) !== 0 &&
        (ctz.wake[c] ?? 0) > this.tickNow
      ) {
        doorways.aboard(c, ctz.bus[c] ?? -1);
        continue;
      } else if (phase === Phase.wait && (ctz.legStart[c] ?? 0) > this.tickNow) {
        // Changing lines: not off the last one yet.
        continue;
      } else {
        const step = doorways.off(c);
        if (step !== undefined) {
          spots.stepOff(c, step.x, step.y, now, step.ox, step.oy);
        }
      }
      if (phase === Phase.at) {
        spots.walking(c, 0, 0, now, false);
        continue;
      }
      let x: number;
      let y: number;
      let z: number;
      let heading = 0;
      if (boarding !== undefined) {
        spots.walking(c, 0, 0, now, false);
        ({ x, y, heading } = boarding);
        z = groundAt(this.city, x, y);
      } else if (phase === Phase.wait) {
        const place = this.waitingPlace(c);
        if (place === undefined) {
          x = 0;
          y = 0;
        } else {
          ({ x, y } = spots.place(c, stopKey(ctz.stop[c] ?? 0), place, false, now));
        }
        z = groundAt(this.city, x, y);
      } else if (phase === Phase.doorOut || phase === Phase.doorIn) {
        const leg = this.doorLeg(c);
        const start = ctz.legStart[c] ?? 0;
        const span = Math.max((ctz.wake[c] ?? 0) - start, 1);
        const t = Math.min(Math.max((this.tickNow - start) / span, 0), 1);
        // Out: from the door along the leg. In: along it to the door.
        const placed = alongLeg(leg, phase === Phase.doorOut ? t : 1 - t);
        x = placed.x;
        y = placed.y;
        heading =
          phase === Phase.doorOut
            ? placed.heading
            : PortableMath.atan2(
                -PortableMath.sin(placed.heading),
                -PortableMath.cos(placed.heading),
              );
        // Blended, so someone off a bus right by where they're going walks there from its door.
        ({ x, y } = spots.walking(c, x, y, now, true));
        z = groundAt(this.city, x, y);
      } else {
        const e = ctz.edge[c] ?? -1;
        if (e < 0) {
          // A tick at the street before the first segment or the last door leg.
          const corner = this.cornerToward(ctz.node[c] ?? 0, ctz.dest[c] ?? 0);
          // Blended, so someone just off a bus walks there from its door.
          ({ x, y } = spots.walking(c, corner.x, corner.y, now, true));
          z = groundAt(this.city, x, y);
        } else {
          if (phase === Phase.drive) {
            spots.walking(c, 0, 0, now, false);
          }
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
      agentSignal[n] = 0;
      agentId[n] = c;
      agentLook[n] = ctz.car[c] ?? c;
      agentKind[n] =
        phase === Phase.wait && boarding === undefined
          ? AgentKind.waiting
          : phase !== Phase.drive
            ? AgentKind.walker
            : (ctz.wait[c] ?? 0) >= STUCK_TICKS
              ? AgentKind.stuckCar
              : AgentKind.car;
      n++;
    }

    // Cars are drawn where traffic has them: in their lane, part way over to
    // the next when moving over, through junctions on the connector.
    for (const i of onEdge) {
      if (agentKind[i] === AgentKind.walker) {
        continue;
      }
      const c = agentId[i] ?? 0;
      this.drawCar(c);
      const m = CAR_MEMO * c + CAR_MEMO_KEYS;
      const memo = this.carMemo;
      agentX[i] = memo[m] ?? 0;
      agentY[i] = memo[m + 1] ?? 0;
      agentZ[i] = memo[m + 2] ?? 0;
      agentHeading[i] = memo[m + 3] ?? 0;
      const slot = this.carSlot[c] ?? -1;
      if (slot >= 0 && this.traffic.owner[slot] === c) {
        const t = this.traffic;
        const brake =
          (t.outAccel[slot] ?? 0) < -BRAKE_ACCEL || (t.outSpeed[slot] ?? 0) < STOPPED_SPEED;
        agentSignal[i] = signalBits(brake, t.outIndicator[slot] ?? 0);
      } else {
        agentSignal[i] = signalBits((ctz.speed[c] ?? 0) < STOPPED_SPEED, 0);
      }
      // Parking: indicating towards the kerb from a little before, then brakes on in the space.
      // Backing in: reversing lights too. Setting off: indicating out from the moment the driver is in.
      const goal = ctz.goal[c] ?? 0;
      const park = ctz.park[c] ?? 0;
      const space = (ctz.space[c] ?? 0) > 0;
      if (goal > 0 && park >= 1 && space) {
        agentSignal[i] = signalBits(true, 0);
      } else if (goal > 0 && goal - (ctz.along[c] ?? 0) < PULL_IN_SIGNAL) {
        agentSignal[i] = signalBits(true, Turn.right, park > 0 && space);
      } else if (goal === 0 && park >= 1 && (ctz.wait[c] ?? 0) * SECONDS_PER_TICK < SIT_SECONDS) {
        agentSignal[i] = signalBits(true, Turn.left);
      } else if (goal === 0 && park > 0) {
        agentSignal[i] = signalBits(false, Turn.left);
      }
    }

    // Walkers go along a pavement, and through a node round its corners and over its crossings to
    // where the next segment of their route starts (or the corner their door leg leaves from).
    for (const i of onEdge) {
      if (agentKind[i] !== AgentKind.walker) {
        continue;
      }
      const path = this.drawPath(agentId[i] ?? 0, drawEdge[i] ?? 0);
      const last = path.at.length - 1;
      const u = (drawAlong[i] ?? 0) * (path.at[last] ?? 0);
      // The first point from 1 at least u along (the last if none). Walkers go forward, so on from
      // where they were last drawn when that's still behind u; else halving: paths round corners
      // in many short steps.
      const c = agentId[i] ?? 0;
      if (c >= this.walkHint.length) {
        this.walkHint = new Int32Array(Math.max(ctz.count, c + 1));
      }
      let k = 1;
      let hi = last;
      const hint = this.walkHint[c] ?? 0;
      if (hint >= 1 && hint <= last && (path.at[hint - 1] ?? 0) < u) {
        k = hint;
        while (k < last && (path.at[k] ?? 0) < u) {
          k++;
        }
        hi = k;
      }
      while (k < hi) {
        const mid = (k + hi) >> 1;
        if ((path.at[mid] ?? 0) < u) {
          k = mid + 1;
        } else {
          hi = mid;
        }
      }
      this.walkHint[c] = k;
      const x0 = path.x[k - 1] ?? 0;
      const y0 = path.y[k - 1] ?? 0;
      const x1 = path.x[k] ?? x0;
      const y1 = path.y[k] ?? y0;
      const a0 = path.at[k - 1] ?? 0;
      const span = (path.at[k] ?? a0) - a0;
      const f = span > 0 ? Math.min(Math.max((u - a0) / span, 0), 1) : 0;
      // Off the drawn line by their own line, away from the road.
      const road = roadSide(path, k);
      const line =
        span > 0 && road !== 0
          ? (-road * walkLine(agentId[i] ?? 0, now) * straightReach(path, k, u)) / LINE_FADE / span
          : 0;
      const x = x0 + (x1 - x0) * f - (y1 - y0) * line;
      const y = y0 + (y1 - y0) * f + (x1 - x0) * line;
      const z0 = path.z[k - 1] ?? Number.NaN;
      const z1 = path.z[k] ?? Number.NaN;
      const kerb = this.kerbPlace(c, path, u);
      const drawn =
        kerb === undefined
          ? spots.walking(c, x, y, now, true)
          : spots.place(c, kerbKey(kerb.over), kerb.place, true, now);
      agentX[i] = drawn.x;
      agentY[i] = drawn.y;
      agentZ[i] =
        Number.isNaN(z0) || Number.isNaN(z1)
          ? Number.isNaN(z0) && Number.isNaN(z1)
            ? groundAt(this.city, x, y)
            : Number.isNaN(z0)
              ? z1
              : z0
          : z0 + (z1 - z0) * f;
      if (span > 0) {
        agentHeading[i] = path.heading[k] ?? 0;
      }
    }

    // Cars parked at the kerb, nobody in them (or someone walking to them).
    const parkedZ =
      this.parkedZ ??
      Float32Array.from({ length: p.count }, (_, i) =>
        surfaceAt(this.city, p.street[i] ?? 0, p.t[i] ?? 0, p.x[i] ?? 0, p.y[i] ?? 0),
      );
    this.parkedZ = parkedZ;
    for (let i = 0; i < p.count; i++) {
      const state = p.state[i];
      if (state !== Space.parked && state !== Space.claimed) {
        continue;
      }
      agentX[n] = p.x[i] ?? 0;
      agentY[n] = p.y[i] ?? 0;
      agentZ[n] = parkedZ[i] ?? 0;
      agentHeading[n] = p.heading[i] ?? 0;
      agentSignal[n] = 0;
      agentKind[n] = AgentKind.parkedCar;
      agentId[n] = ctz.count + i;
      agentLook[n] = p.look[i] ?? i;
      n++;
    }

    const parkedPerEdge = previous?.parkedPerEdge ?? new Uint16Array(net.edgeCount);
    for (let e = 0; e < net.edgeCount; e++) {
      parkedPerEdge[e] = Math.min(this.parking.takenOn[e] ?? 0, 0xffff);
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
      agentSignal,
      agentLook,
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
      ...fleet,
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
    axles = 0,
    through?: Connector,
  ): VehiclePlace {
    const place = this.network.lanes.place(from, leave, d, enter, exit, along, axles, through);
    return { x: place.x, y: place.y, z: this.laneZ(place), heading: place.heading };
  }

  /**
   * Puts where citizen c's car is drawn (x, y, z, heading) in carMemo, after
   * what placeCar reads. A car standing still reads the same each frame, so
   * it is placed again only when one of those has changed.
   */
  private drawCar(c: number): void {
    const ctz = this.citizens;
    if (CAR_MEMO * (c + 1) > this.carMemo.length) {
      const grown = new Float64Array(CAR_MEMO * Math.max(ctz.count, c + 1)).fill(Number.NaN);
      grown.set(this.carMemo);
      this.carMemo = grown;
    }
    const memo = this.carMemo;
    const m = CAR_MEMO * c;
    const park = ctz.park[c] ?? 0;
    const from = ctz.from[c] ?? -1;
    const fromLane = ctz.fromLane[c] ?? 0;
    const edge = ctz.edge[c] ?? 0;
    const lane = ctz.lane[c] ?? -1;
    const laneTo = ctz.laneTo[c] ?? -1;
    const shift = ctz.laneShift[c] ?? 0;
    const speed = ctz.speed[c] ?? 0;
    const along = ctz.along[c] ?? 0;
    // Pulling in or out reads more besides: placed every time.
    if (
      park <= 0 &&
      memo[m] === from &&
      memo[m + 1] === fromLane &&
      memo[m + 2] === edge &&
      memo[m + 3] === lane &&
      memo[m + 4] === laneTo &&
      memo[m + 5] === shift &&
      memo[m + 6] === speed &&
      memo[m + 7] === along
    ) {
      return;
    }
    const place = this.placeCar(c);
    memo[m] = park > 0 ? Number.NaN : from;
    memo[m + 1] = fromLane;
    memo[m + 2] = edge;
    memo[m + 3] = lane;
    memo[m + 4] = laneTo;
    memo[m + 5] = shift;
    memo[m + 6] = speed;
    memo[m + 7] = along;
    memo[m + CAR_MEMO_KEYS] = place.x;
    memo[m + CAR_MEMO_KEYS + 1] = place.y;
    memo[m + CAR_MEMO_KEYS + 2] = this.laneZ(place);
    memo[m + CAR_MEMO_KEYS + 3] = place.heading;
  }

  /** Where citizen c's car is, as traffic has it (see output). */
  private placeCar(c: number): LanePlace {
    const ctz = this.citizens;
    const park = ctz.park[c] ?? 0;
    if (park > 0) {
      // Part way between its lane and the kerb, facing along the path it takes (as placeShift does).
      const lanes = this.network.lanes;
      const e = ctz.edge[c] ?? 0;
      const lane = lanes.right(e, clampLane(ctz.lane[c] ?? -1, lanes.lanes(e)));
      const over = lanes.pulledIn(e) - lane;
      const goal = ctz.goal[c] ?? 0;
      const f = Math.min(park, 1);
      const side = Math.sign(over);
      const w = Math.abs(over);
      // The back axle follows the way it takes and the car faces along it, as a real one does,
      // so it never slides sideways. `ahead`: metres of lane the axle has gone on; `out`: metres
      // over towards the kerb; `turn`: radians off the lane's heading, towards the kerb if over > 0.
      let ahead: number;
      let out: number;
      let turn: number;
      if (goal > 0 && (ctz.space[c] ?? 0) > 0) {
        // Backing in: an S from level with the car in front to in the space.
        const span = goal - (this.parking.along[(ctz.space[c] ?? 0) - 1] ?? 0);
        const arc = easedCurve(Math.max(span, 0.1), w, smooth(f), 2);
        ahead = goal - (ctz.along[c] ?? 0) - arc.along;
        out = arc.over;
        turn = -arc.turn;
      } else if (goal > 0) {
        // Turning off into a driveway, rolling on DRIVEWAY_TURN metres as it goes over.
        const arc = easedCurve(DRIVEWAY_TURN, w, smooth(f), 1);
        ahead = arc.along;
        out = arc.over;
        turn = arc.turn;
      } else {
        // Pulling out, `park` falling as it rolls on PULL_OUT_LENGTH metres.
        ahead = 0;
        out = w * smooth(f);
        turn = -PortableMath.atan((w * 6 * f * (1 - f)) / PULL_OUT_LENGTH);
      }
      const axle = lanes.onLane(e, (ctz.along[c] ?? 0) - REAR_AXLE + ahead, lane + side * out);
      // Turning towards the kerb is turning right: clockwise for traffic on the right.
      const angle = -side * turn;
      const cos = PortableMath.cos(angle);
      const sin = PortableMath.sin(angle);
      const dx = axle.dx * cos - axle.dy * sin;
      const dy = axle.dx * sin + axle.dy * cos;
      return {
        ...axle,
        x: axle.x + dx * REAR_AXLE,
        y: axle.y + dy * REAR_AXLE,
        dx,
        dy,
        heading: PortableMath.atan2(dy, dx),
      };
    }
    return this.placeRanked(
      ctz.from[c] ?? -1,
      ctz.fromLane[c] ?? 0,
      ctz.edge[c] ?? 0,
      ctz.lane[c] ?? -1,
      ctz.laneTo[c] ?? -1,
      ctz.laneShift[c] ?? 0,
      ctz.speed[c] ?? 0,
      ctz.along[c] ?? 0,
      CAR_BODY.front,
    );
  }

  /** Where a vehicle in traffic's lanes is drawn: lanes by rank, `shift` of the way over to laneTo. */
  private placeRanked(
    from: number,
    fromLane: number,
    e: number,
    rank: number,
    rankTo: number,
    shift: number,
    speed: number,
    along: number,
    front: number,
  ): LanePlace {
    const lanes = this.network.lanes;
    const count = lanes.lanes(e);
    const lane = clampLane(rank, count);
    const laneTo = clampLane(rankTo, count);
    const enter = lanes.right(e, lane);
    const leave = from >= 0 ? lanes.right(from, Math.max(0, fromLane)) : 0;
    const room = lanes.laneLength(e) - front - along;
    return lanes.placeShift(
      from,
      leave,
      e,
      enter,
      enter,
      lanes.right(e, laneTo),
      shift,
      changeSpan(speed, room),
      along,
      front / 2,
    );
  }

  /** Height of the street under a spot on a lane, as the 3D view draws it (cuttings, embankments, bridges). */
  private laneZ(place: LanePlace): number {
    return surfaceAt(this.city, place.edge, place.t, place.x, place.y);
  }

  /** Where someone waiting at a stop stands: on the pavement by it, the crowd along the kerb. */
  private waitingPlace(c: number): WaitPlace | undefined {
    const net = this.network;
    const stop = this.transit.stopById(this.citizens.stop[c] ?? -1);
    if (stop === undefined) {
      return undefined;
    }
    const d = 2 * stop.edge;
    const a = net.tail[d] ?? 0;
    const b = net.head[d] ?? 0;
    const ax = net.x(a);
    const ay = net.y(a);
    const dx = net.x(b) - ax;
    const dy = net.y(b) - ay;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    // (uy, -ux) is right of a → b, and a stop's side is 1 on the right kerb: the road is back the other way.
    const centre = PAVEMENT_CENTRE[(this.city.edges.kind[stop.edge] ?? 0) as StreetKind];
    const at = stop.t * len;
    // Beside where a bus or tram stands, back from the stop the way it comes (-u on the right
    // kerb, +u on the left), and clear of the junctions at either end.
    const back =
      stop.side === 1 ? Math.min(STOP_CROWD_BACK, at - STOP_JUNCTION_CLEAR) : STOP_CROWD_MIN;
    const ahead =
      stop.side === 1 ? STOP_CROWD_MIN : Math.min(STOP_CROWD_BACK, len - at - STOP_JUNCTION_CLEAR);
    return {
      x: ax + ux * at + uy * stop.side * centre,
      y: ay + uy * at - ux * stop.side * centre,
      ux,
      uy,
      wx: -uy * stop.side,
      wy: ux * stop.side,
      uMin: Math.min(-STOP_CROWD_MIN, -back),
      uMax: Math.max(STOP_CROWD_MIN, ahead),
    };
  }

  /**
   * Where walker c, drawn `u` metres along drawn path `path`, waits at a
   * zebra's kerb, and which; none when they're not held at one.
   */
  private kerbPlace(
    c: number,
    path: DrawPath,
    u: number,
  ): { over: number; place: WaitPlace } | undefined {
    const ctz = this.citizens;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) === 0) {
      return undefined;
    }
    for (let k = 1; k < path.at.length; k++) {
      const over = path.cross[k] ?? -1;
      if (over < 0 || Math.abs((path.at[k - 1] ?? 0) - u) > KERB_EPSILON + 0.01) {
        continue;
      }
      const x = path.x[k - 1] ?? 0;
      const y = path.y[k - 1] ?? 0;
      let wx = (path.x[k] ?? x) - x;
      let wy = (path.y[k] ?? y) - y;
      const wl = Math.hypot(wx, wy);
      if (wl < 1e-6) {
        return undefined;
      }
      wx /= wl;
      wy /= wl;
      // Along the kerb, away from the junction the arm leaves.
      const net = this.network;
      const d = over >> 1;
      const node = net.tail[d] ?? 0;
      const ox = x - net.x(node);
      const oy = y - net.y(node);
      const across = ox * wx + oy * wy;
      let ux = ox - wx * across;
      let uy = oy - wy * across;
      const out = Math.hypot(ux, uy);
      if (out < 0.1) {
        ux = -wy;
        uy = wx;
      } else {
        ux /= out;
        uy /= out;
      }
      const reach = Math.min(KERB_CROWD_REACH, net.lengthOf(d) / 2 - out);
      return {
        over,
        place: { x, y, ux, uy, wx, wy, uMin: -KERB_TOWARD_JUNCTION, uMax: Math.max(0, reach) },
      };
    }
    return undefined;
  }

  /** Walking trees, kept across route rebuilds. */
  walkTrees(): WalkTrees {
    return this.walking().trees;
  }

  /** Pavements and crossings, for drawing walkers and routing them. */
  walkways(): Walkways {
    return this.walking().ways;
  }

  /** What walking needs that depends on the city alone, shared by every simulation of it. */
  private walking(): Walking {
    let walking = this.walkingCache;
    if (walking === undefined) {
      walking = sharedWalking.get(this.city);
      if (walking === undefined) {
        const ways = new Walkways(this.city, this.network.lanes);
        walking = { ways, trees: new WalkTrees(this.network, ways), nearLots: new Map() };
        sharedWalking.set(this.city, walking);
      }
      this.walkingCache = walking;
    }
    return walking;
  }

  /**
   * The path walker c is drawn on while on directed segment e: its pavement,
   * then round the head node to the next segment of its route. Stateless:
   * the next segment comes from the route table, so two outputs agree
   * wherever they are taken.
   */
  private drawPath(c: number, e: number, side = this.citizens.side[c] ?? 1): DrawPath {
    const net = this.network;
    const toStop = ((this.citizens.flags[c] ?? 0) & CitizenFlag.toStop) !== 0;
    const dest = this.citizens.dest[c] ?? 0;
    let memo = this.pathMemo;
    if (memo.routes !== this.routes || c >= memo.edge.length) {
      const size = Math.max(this.citizens.count, c + 1);
      memo = {
        routes: this.routes,
        edge: new Int32Array(size).fill(-1),
        side: new Int8Array(size),
        dest: new Int32Array(size),
        path: [],
      };
      this.pathMemo = memo;
    }
    // Walking to a stop, the way on depends on the buses too: not kept.
    if (!toStop && memo.edge[c] === e && memo.side[c] === side && memo.dest[c] === dest) {
      const kept = memo.path[c];
      if (kept !== undefined) {
        return kept;
      }
    }
    const b = net.head[e] ?? 0;
    const state = walkState(e, side);
    const ahead = toStop ? this.transit.peekTowardStop(c, b, state) : -1;
    const then = ahead >= 0 ? ahead : this.nextWalkFrom(c, b, state);
    const next = then < 0 ? -1 : then >> 1;
    const nextSide = then < 0 ? 0 : (then & 1) === 1 ? -1 : 1;
    const key = state * (4 * net.edgeCount + 1) + then + 1;
    let path = this.pathCache.get(key);
    if (path === undefined) {
      const walk = this.walkways().path(e, side, next, nextSide);
      if (next < 0 && this.doorAlong(c, e, side) === Infinity) {
        // Off the street towards the door leg's corner.
        const corner = this.cornerToward(b, this.citizens.dest[c] ?? 0);
        walk.x.push(corner.x);
        walk.y.push(corner.y);
        walk.z.push(Number.NaN);
        walk.cross.push(-1);
      }
      const at = new Float64Array(walk.x.length);
      for (let k = 1; k < walk.x.length; k++) {
        at[k] =
          (at[k - 1] ?? 0) +
          Math.hypot(
            (walk.x[k] ?? 0) - (walk.x[k - 1] ?? 0),
            (walk.y[k] ?? 0) - (walk.y[k - 1] ?? 0),
          );
      }
      const x = Float64Array.from(walk.x);
      const y = Float64Array.from(walk.y);
      const cross = Int32Array.from(walk.cross);
      const heading = new Float64Array(x.length);
      let firstCross = cross.length;
      let lastCross = -1;
      for (let k = 1; k < x.length; k++) {
        heading[k] = PortableMath.atan2(
          (y[k] ?? 0) - (y[k - 1] ?? 0),
          (x[k] ?? 0) - (x[k - 1] ?? 0),
        );
        if ((cross[k] ?? -1) >= 0) {
          firstCross = Math.min(firstCross, k);
          lastCross = k;
        }
      }
      path = {
        x,
        y,
        z: Float64Array.from(walk.z),
        at,
        cross,
        firstCross,
        lastCross,
        heading,
        // Side +1 is the pavement right of the segment, so the road is on its left.
        roadFirst: side,
        roadLast: nextSide,
      };
      // Door-leg paths depend on the lot too: keep only the street ones.
      if (next >= 0) {
        this.pathCache.set(key, path);
      }
    }
    if (next >= 0 && !toStop) {
      memo.edge[c] = e;
      memo.side[c] = side;
      memo.dest[c] = dest;
      memo.path[c] = path;
    }
    return path;
  }

  /**
   * The pavement state (see walk-routes.ts) walker c goes on to at node b
   * toward their destination, coming off `state` (-1 from the node itself);
   * -1 when their door is there.
   */
  private nextWalkFrom(c: number, b: number, state: number): number {
    const dest = this.citizens.dest[c] ?? 0;
    const index = state < 0 ? b : this.network.nodeCount + state;
    // Near the lot, to the pavement in front of it.
    const tree = this.nearLot(dest);
    if (tree !== undefined) {
      const near = nearNext(tree, index);
      const front = this.zones.frontState[dest] ?? -1;
      if (near === -1 && (state === front || state === (front ^ 3))) {
        // Past the door on its pavement: back the other way along it.
        return state ^ 3;
      }
      if (near !== -2) {
        return near;
      }
    }
    const dz = this.zones.lotZone[dest] ?? 0;
    if (this.zones.nodeZone[b] === dz) {
      return -1;
    }
    return this.routes.nextWalk[dz]?.[index] ?? -1;
  }

  /** The walking tree to lot's front pavement, over what is near it; none where it has none. */
  private nearLot(lot: number): NearTree | undefined {
    const front = this.zones.frontState[lot] ?? -1;
    if (front < 0) {
      return undefined;
    }
    let tree = this.walking().nearLots.get(lot);
    if (tree === undefined) {
      // Along either way of the pavement, to the lot.
      const d = front >> 1;
      const walk = this.network.walkTime[d] ?? 0;
      const share = (this.zones.frontAlong[lot] ?? 0) / Math.max(this.network.lengthOf(d), 1e-9);
      const ends = [front, front ^ 3];
      const costs = [walk * share, walk * (1 - share)];
      // Far enough to take in every pavement into its zone's nodes, where walkers would otherwise stop.
      const zone = this.zones.lotZone[lot] ?? 0;
      const net = this.network;
      const into: number[] = [];
      for (const v of this.zones.zoneNodes[zone] ?? []) {
        into.push(v);
        for (let i = net.inStart[v] ?? 0; i < (net.inStart[v + 1] ?? 0); i++) {
          const p = net.inEdges[i] ?? 0;
          if ((net.walkTime[p] ?? Infinity) !== Infinity) {
            into.push(net.nodeCount + 2 * p, net.nodeCount + 2 * p + 1);
          }
        }
      }
      tree = this.walkTrees().near(ends, costs, NEAR_WALK, into, 1e5);
      this.walking().nearLots.set(lot, tree);
    }
    return tree;
  }

  /**
   * Metres along directed edge e where walker c, on its `side` pavement,
   * is at their destination's door leg: Infinity where that isn't the
   * pavement in front of it (or they are walking to a stop).
   */
  /** Metres of directed segment e to a metre of the path walker c is drawn on along it. */
  private drawnScale(c: number, e: number, side: number): number {
    // Kept until they're on another pavement or the routes change (a stop's way, or the lot
    // a door leg goes to, doesn't change along one).
    const toStop = ((this.citizens.flags[c] ?? 0) & CitizenFlag.toStop) !== 0 ? 1 : 0;
    const key = 2 * walkState(e, side) + toStop;
    const dest = this.citizens.dest[c] ?? 0;
    if (
      this.scaleKey[c] === key &&
      this.scaleDest[c] === dest &&
      this.scaleRoutes[c] === this.routesBuilt
    ) {
      return this.scaleOf[c] ?? 1;
    }
    const path = this.drawPath(c, e, side);
    const drawn = path.at[path.at.length - 1] ?? 0;
    const scale = drawn > 0 ? this.network.lengthOf(e) / drawn : 1;
    this.scaleKey[c] = key;
    this.scaleDest[c] = dest;
    this.scaleRoutes[c] = this.routesBuilt;
    this.scaleOf[c] = scale;
    return scale;
  }
  private doorAlong(c: number, e: number, side: number): number {
    const ctz = this.citizens;
    const lot = ctz.dest[c] ?? 0;
    const front = this.zones.frontState[lot] ?? -1;
    if (front < 0 || ((ctz.flags[c] ?? 0) & (CitizenFlag.toStop | CitizenFlag.toCar)) !== 0) {
      return Infinity;
    }
    const state = walkState(e, side);
    const along = this.zones.frontAlong[lot] ?? 0;
    return state === front
      ? along
      : state === (front ^ 3)
        ? this.network.lengthOf(e) - along
        : Infinity;
  }

  /**
   * The way citizen c's door leg is drawn, as x, y pairs from the door of
   * the lot (the origin going out, the destination coming in): out to the
   * pavement in front, and along it to a car at the kerb there.
   */
  private doorLeg(c: number): number[] {
    const ctz = this.citizens;
    const zones = this.zones;
    const out = ctz.phase[c] === Phase.doorOut;
    const lot = out ? (ctz.lot[c] ?? 0) : (ctz.dest[c] ?? 0);
    const leg = [zones.doorX[lot] ?? 0, zones.doorY[lot] ?? 0];
    const flags = ctz.flags[c] ?? 0;
    if ((flags & CitizenFlag.direct) !== 0) {
      // In from the origin's door, across the zone's own ground.
      const origin = ctz.lot[c] ?? 0;
      leg.push(zones.doorX[origin] ?? 0, zones.doorY[origin] ?? 0);
      return leg;
    }
    const front = zones.frontState[lot] ?? -1;
    if ((flags & CitizenFlag.frontDoor) !== 0 && front >= 0 && (out || (ctz.edge[c] ?? -1) >= 0)) {
      // Out to the pavement in front, then along their drawn path to where they set off (back
      // to a kerb, maybe); or in from where they stopped, the same way back.
      const start = out
        ? this.setOffFront(c)
        : { state: walkState(ctz.edge[c] ?? 0, ctz.side[c] ?? 1), along: ctz.along[c] ?? 0 };
      const e = start.state >> 1;
      const path = this.drawPath(c, e, (start.state & 1) === 1 ? -1 : 1);
      const f = this.frontPoint(lot);
      const share = start.along / Math.max(this.network.lengthOf(e), 1e-9);
      pathBetween(path, nearestOnPavement(path, f.x, f.y), share, leg);
      return leg;
    }
    if ((flags & (CitizenFlag.frontDoor | CitizenFlag.byCar)) !== 0 && front >= 0) {
      const f = this.frontPoint(lot);
      leg.push(f.x, f.y);
      const space = (ctz.space[c] ?? 0) - 1;
      if ((flags & CitizenFlag.byCar) !== 0 && space >= 0) {
        // Along the pavement to the car, then across to its door.
        const p = this.parking;
        const d = p.edge[space] ?? 0;
        const share = this.network.lanes.shareOf(d, p.along[space] ?? 0);
        const at = this.walkways().pavementAt(d, 1, share);
        leg.push(at.x, at.y, p.doorX[space] ?? 0, p.doorY[space] ?? 0);
      }
      return leg;
    }
    const corner = this.cornerToward(ctz.node[c] ?? 0, lot);
    leg.push(corner.x, corner.y);
    return leg;
  }

  /** Seconds to walk citizen c's door leg. */
  private doorLegSeconds(c: number): number {
    const leg = this.doorLeg(c);
    let metres = 0;
    for (let k = 2; k < leg.length; k += 2) {
      metres += Math.hypot(
        (leg[k] ?? 0) - (leg[k - 2] ?? 0),
        (leg[k + 1] ?? 0) - (leg[k - 1] ?? 0),
      );
    }
    return metres / WALK_SPEED;
  }

  /**
   * Puts walker c `along` metres into pavement state `state`: facing
   * whichever way along it is the shorter walk to their door (when the
   * door's walking tree reaches here; otherwise the way it runs, as for bus
   * riders), and back at the kerb of any crossing they would start out on.
   */
  private setOffOnPavement(c: number, state: number, along: number): void {
    const start = this.startOnPavement(c, state, along, this.citizens.mode[c] !== Mode.bus);
    this.setWalking(c, start.state, start.along);
  }

  private setWalking(c: number, state: number, along: number): void {
    const ctz = this.citizens;
    ctz.edge[c] = state >> 1;
    ctz.side[c] = (state & 1) === 1 ? -1 : 1;
    ctz.along[c] = along;
  }

  /** Where walker c sets off from the pavement in front of their lot (see setOffOnPavement). */
  private setOffFront(c: number): { state: number; along: number } {
    const ctz = this.citizens;
    const lot = ctz.lot[c] ?? 0;
    const front = this.zones.frontState[lot] ?? 0;
    const along = this.zones.frontAlong[lot] ?? 0;
    // Drivers go the way it runs, to the car at its end; bus riders as their stop says.
    const choose = ctz.mode[c] === Mode.walk;
    return this.startOnPavement(c, front, along, choose);
  }

  /** As setOffOnPavement, without setting anything. */
  private startOnPavement(
    c: number,
    state: number,
    along: number,
    choose: boolean,
  ): { state: number; along: number } {
    const ctz = this.citizens;
    const net = this.network;
    const length = net.lengthOf(state >> 1);
    const walk = net.walkTime[state >> 1] ?? 0;
    const dest = ctz.dest[c] ?? 0;
    const tree = choose ? this.nearLot(dest) : undefined;
    let pick = state;
    let at = along;
    if (tree !== undefined && length > 0) {
      const front = this.zones.frontState[dest] ?? -1;
      const door = this.zones.frontAlong[dest] ?? 0;
      // Seconds to the door from `a` metres into s: straight there when it is ahead on s, else
      // to s's end and the door's walking tree from that node.
      const cost = (s: number, a: number): number => {
        const ahead = s === front ? door : s === (front ^ 3) ? length - door : -1;
        if (a <= ahead) {
          return ((ahead - a) / length) * walk;
        }
        return ((length - a) / length) * walk + nearDist(tree, net.head[s >> 1] ?? 0);
      };
      if (cost(state ^ 3, length - along) < cost(state, along)) {
        pick = state ^ 3;
        at = length - along;
      }
    }
    return { state: pick, along: this.kerbClamp(c, pick, at) };
  }

  /**
   * `along` metres into pavement state `state`, or less: back to the kerb
   * of the crossing walker c's drawn path steps onto, when set down past it
   * (out of a door or a car near a junction), so they look and cross like
   * anyone else instead of starting out in the road.
   */
  private kerbClamp(c: number, state: number, along: number): number {
    const e = state >> 1;
    const path = this.drawPath(c, e, (state & 1) === 1 ? -1 : 1);
    const total = path.at[path.at.length - 1] ?? 0;
    const length = this.network.lengthOf(e);
    for (let k = 1; k < path.at.length && total > 0; k++) {
      if ((path.cross[k] ?? -1) >= 0) {
        return Math.min(along, ((path.at[k - 1] ?? 0) / total) * length);
      }
    }
    return along;
  }

  /** The kerb (directed edge, parked on its right) along lot's front pavement; -1 for none. */
  private frontKerb(lot: number): number {
    const front = this.zones.frontState[lot] ?? -1;
    return front < 0 ? -1 : (front & 1) === 0 ? front >> 1 : (front >> 1) ^ 1;
  }

  /** Where the door leg of a lot meets its front pavement. */
  private frontPoint(lot: number): { x: number; y: number } {
    const front = this.zones.frontState[lot] ?? 0;
    const d = front >> 1;
    const share = (this.zones.frontAlong[lot] ?? 0) / Math.max(this.network.lengthOf(d), 1e-9);
    return this.walkways().pavementAt(d, (front & 1) === 1 ? -1 : 1, share);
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

  /** Per node: the middle of the pavement of the widest street meeting there. */
  private junctionKerb(): Float64Array {
    if (this.kerb === undefined) {
      const { from, to, kind, flags } = this.city.edges;
      const kerb = new Float64Array(this.network.nodeCount);
      for (let e = 0; e < from.length; e++) {
        if (((flags[e] ?? 0) & StreetFlag.path) !== 0) {
          continue;
        }
        const pavement = PAVEMENT_CENTRE[(kind[e] ?? 0) as StreetKind];
        for (const node of [from[e] ?? 0, to[e] ?? 0]) {
          kerb[node] = Math.max(kerb[node] ?? 0, pavement);
        }
      }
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

  /** Closes kerb parking at every stop, for its build-out, and opens it where a stop has gone. */
  private closeStopKerbs(): void {
    this.kerbsFor = this.transit.networkVersion;
    this.parking.close(this.transit.kerbStretches());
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
      crossings: this.crossings,
      carSpeedOn: (d) => this.carSpeedOn(d),
      place: (from, leave, d, enter, exit, along, axles, through) =>
        this.placeVehicle(from, leave, d, enter, exit, along, axles, through),
      placeRanked: (from, fromLane, d, rank, rankTo, shift, speed, along, front) => {
        const place = this.placeRanked(from, fromLane, d, rank, rankTo, shift, speed, along, front);
        return { x: place.x, y: place.y, z: this.laneZ(place), heading: place.heading };
      },
      schedule: (c, tick) => {
        this.schedule(c, tick);
      },
      carsNear: (ax, ay, bx, by, r) => this.carsNear(ax, ay, bx, by, r),
      walkOn: (c, node) => {
        this.walkOn(c, node);
      },
      walkFrom: (c, stop, off) => {
        this.walkFrom(c, stop, off);
      },
    };
  }

  /** Whether a driving car's centre is, or within YARD_LOOK seconds will be, within r metres (plus its half length) of the stretch from (ax, ay) to (bx, by). */
  private carsNear(ax: number, ay: number, bx: number, by: number, r: number): boolean {
    const ctz = this.citizens;
    const reach = r + CAR_BODY.front;
    const net = this.network;
    const lanes = net.lanes;
    for (let c = 0; c < ctz.count; c++) {
      if (ctz.phase[c] !== Phase.drive || (this.carSlot[c] ?? -1) < 0) {
        continue;
      }
      // A car at `along` on lane e, or on its way in through the junction at e's tail, is no
      // further than that along the lane from e's tail, nor than the rest of it from e's head,
      // give or take a junction and its lane: placing it is dear, so skip the ones too far off.
      const e = ctz.edge[c] ?? 0;
      const along = ctz.along[c] ?? 0;
      const slack = CARS_NEAR_SLACK + reach + (ctz.speed[c] ?? 0) * YARD_LOOK;
      const tail = net.tail[e] ?? 0;
      const head = net.head[e] ?? 0;
      if (
        segmentDistance(net.x(tail), net.y(tail), ax, ay, bx, by) > Math.abs(along) + slack ||
        segmentDistance(net.x(head), net.y(head), ax, ay, bx, by) >
          Math.abs(lanes.laneLength(e) - along) + slack
      ) {
        continue;
      }
      const place = this.placeCar(c);
      // Where it is, and where it will be over the next few seconds at its speed.
      const ahead = (ctz.speed[c] ?? 0) * YARD_LOOK;
      for (let k = 0; k <= 4; k++) {
        const x = place.x + (PortableMath.cos(place.heading) * ahead * k) / 4;
        const y = place.y + (PortableMath.sin(place.heading) * ahead * k) / 4;
        if (segmentDistance(x, y, ax, ay, bx, by) < reach) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Someone off a bus at a stop: on the pavement there, headed for the
   * stop's node (where the route table has them walk on from), stepping out
   * of the door at tick `off`.
   */
  private walkFrom(c: number, stop: StopState, off: number): void {
    const ctz = this.citizens;
    const net = this.network;
    const bus = ctz.bus[c] ?? -1;
    // The stop's node is the nearer end: back along 2e (to its tail) or on along it.
    const back = stop.t < 0.5;
    const d = 2 * stop.edge + (back ? 1 : 0);
    this.walkOn(c, net.head[d] ?? 0);
    ctz.edge[c] = d;
    ctz.along[c] = (back ? 1 - stop.t : stop.t) * net.lengthOf(d);
    ctz.side[c] = back ? -stop.side : stop.side;
    if (off > this.tickNow) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.alighting;
      ctz.bus[c] = bus;
      ctz.wake[c] = off;
    }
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

  private build(inputs: RouteInputs): RouteTable {
    return buildRouteTable(
      this.network,
      this.walkTrees(),
      this.zones,
      inputs,
      this.transit.inputs(inputs.driveTime),
    );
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
    const walkStreets =
      (zones.frontState[origin] ?? -1) >= 0 && (zones.frontState[dest] ?? -1) >= 0;
    if (oz === dz && !walkStreets) {
      ctz.mode[c] = Mode.walk;
      ctz.flags[c] = CitizenFlag.direct;
      ctz.phase[c] = Phase.doorIn;
      this.stats.walkTrips++;
      this.schedule(c, this.tickNow + seconds(directWalkSeconds(zones, origin, dest)));
      return;
    }
    if (oz === dz) {
      // In one zone: a walk, along the streets.
      ctz.mode[c] = Mode.walk;
      this.stats.walkTrips++;
    } else {
      const [, drive, bus] = modeShares(
        journeyCosts(this.routes, zones, origin, dest, this.walkCost, ctz.drives[c] === 1),
      );
      const pick = nextFloat(this.rng);
      ctz.mode[c] = pick < drive ? Mode.drive : pick < drive + bus ? Mode.bus : Mode.walk;
      if (ctz.mode[c] === Mode.drive) {
        this.stats.driveTrips++;
      } else if (ctz.mode[c] === Mode.walk) {
        this.stats.walkTrips++;
      }
    }
    ctz.phase[c] = Phase.doorOut;
    ctz.node[c] = zones.lotNode[origin] ?? 0;
    const drive = ctz.mode[c] === Mode.drive;
    const space = drive ? this.findCar(c) : -1;
    const out = drive && space < 0 ? this.drivewayOut(c) : -1;
    if (out >= 0) {
      // Out to a car brought round from the lot, at the kerb in front.
      this.stats.carsSpawned++;
      ctz.space[c] = 0;
      ctz.edge[c] = out;
      ctz.flags[c] = CitizenFlag.byCar | CitizenFlag.driveway;
      // A car of their own out of the lot: a look nobody parked has yet, as like as not.
      ctz.car[c] = (Math.imul(c + 1, 0x9e3779b1) ^ this.tickNow) & 0x7fffffff;
      this.schedule(c, this.tickNow + seconds(this.doorLegSeconds(c)));
      return;
    }
    if (space >= 0) {
      // Out to a car at the kerb nearby, parked or there for them.
      const p = this.parking;
      p.set(space, Space.claimed);
      ctz.space[c] = space + 1;
      ctz.edge[c] = p.edge[space] ?? 0;
      ctz.along[c] = p.along[space] ?? 0;
      ctz.flags[c] = CitizenFlag.byCar;
      this.schedule(c, this.tickNow + seconds(this.doorLegSeconds(c)));
      return;
    }
    // Out onto the pavement in front; drivers walk along it to their car at its end.
    const front = zones.frontState[origin] ?? -1;
    if (front >= 0 && (!drive || this.network.drivable[this.network.head[front >> 1] ?? 0] === 1)) {
      ctz.flags[c] = drive ? CitizenFlag.frontDoor | CitizenFlag.toCar : CitizenFlag.frontDoor;
      this.schedule(c, this.tickNow + seconds(this.doorLegSeconds(c)));
    } else {
      this.schedule(c, this.tickNow + seconds(zones.lotDoor[origin] ?? 0));
    }
  }

  private reachStreet(c: number): void {
    const ctz = this.citizens;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.byCar) !== 0) {
      // In the car at the kerb: it pulls out once there's a gap (see kerbStep).
      if (((ctz.flags[c] ?? 0) & CitizenFlag.driveway) !== 0) {
        const i = this.drivewayAt(ctz.edge[c] ?? 0, ctz.along[c] ?? 0);
        if ((this.drivewayBusy[i] ?? 0) > 0) {
          // Someone else's car is coming out of the driveway: waits for it.
          this.schedule(c, this.tickNow + seconds(DRIVEWAY_RETRY));
          return;
        }
        this.drivewayBusy[i] = 1;
      }
      if ((ctz.space[c] ?? 0) > 0) {
        this.parking.set((ctz.space[c] ?? 0) - 1, Space.held);
        ctz.car[c] = this.parking.look[(ctz.space[c] ?? 0) - 1] ?? 0;
      }
      const lanes = this.network.lanes;
      const e = ctz.edge[c] ?? 0;
      const rank = Math.max(0, lanes.lanes(e) - 1);
      ctz.flags[c] = (ctz.flags[c] ?? 0) & CitizenFlag.driveway;
      ctz.phase[c] = Phase.drive;
      ctz.from[c] = -1;
      ctz.fromLane[c] = 0;
      ctz.speed[c] = 0;
      ctz.lane[c] = rank;
      ctz.laneTo[c] = rank;
      ctz.laneShift[c] = 0;
      ctz.park[c] = 1;
      ctz.goal[c] = 0;
      ctz.wait[c] = 0;
      return;
    }
    const oz = this.zones.lotZone[ctz.lot[c] ?? 0] ?? 0;
    ctz.edge[c] = -1;
    ctz.along[c] = 0;
    if (ctz.mode[c] === Mode.drive && ((ctz.flags[c] ?? 0) & CitizenFlag.toCar) === 0) {
      this.takeCar(oz);
      ctz.phase[c] = Phase.drive;
      return;
    }
    ctz.phase[c] = Phase.walk;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.frontDoor) !== 0) {
      // On the pavement in front of the lot, heading for its node.
      // Where the door leg ended (see doorLeg).
      const start = this.setOffFront(c);
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.frontDoor;
      this.kerbEdge[c] = -1;
      this.setWalking(c, start.state, start.along);
    }
    if (ctz.mode[c] === Mode.bus && !this.transit.startWalkToStop(c)) {
      // The bus way went in a rebuild since the choice: walk it.
      ctz.mode[c] = Mode.walk;
      this.stats.walkTrips++;
    }
  }

  /** At the pavement in front of the destination: walk in to the door. */
  private reachDoor(c: number): void {
    const ctz = this.citizens;
    this.holdCrossing(c, 0);
    // Keeps the edge and where they are on it, where the door leg is drawn from: along the
    // pavement to in front of the door (someone off a bus there may be past it), then in.
    ctz.phase[c] = Phase.doorIn;
    ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.frontDoor;
    ctz.legStart[c] = this.tickNow;
    this.schedule(c, this.tickNow + seconds(this.doorLegSeconds(c)));
  }

  /** Off the street at the first node in the destination zone: park if driving, then walk to the door. */
  private reachZoneNode(c: number): void {
    const ctz = this.citizens;
    const dest = ctz.dest[c] ?? 0;
    if (ctz.phase[c] === Phase.drive) {
      this.letGoOfSpace(c);
      this.parkCar(this.zones.lotZone[dest] ?? 0);
      if ((this.zones.frontState[dest] ?? -1) >= 0) {
        // Parked: on foot along the pavements to the one in front of the door.
        ctz.phase[c] = Phase.walk;
        ctz.edge[c] = -1;
        ctz.along[c] = 0;
        ctz.side[c] = 1;
        this.kerbEdge[c] = -1;
        return;
      }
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
    ctz.space[c] = 0;
    ctz.goal[c] = 0;
    ctz.park[c] = 0;
    ctz.aim[c] = 0;
    this.planner.plan(c, this.tickNow);
    this.schedule(c, ctz.wake[c] ?? 0);
  }

  /** Off-street (no space by the door to walk to): a parked car in the zone if there is one goes; otherwise one appears. */
  private takeCar(zone: number): void {
    const p = this.parking;
    for (const e of this.zones.kerbEdges[zone] ?? []) {
      for (let i = p.start[2 * e] ?? 0; i < (p.start[2 * e + 2] ?? 0); i++) {
        if (p.state[i] === Space.parked) {
          p.set(i, Space.empty);
          return;
        }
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
    const p = this.parking;
    const free = (e: number): boolean => {
      for (let i = p.start[2 * e] ?? 0; i < (p.start[2 * e + 2] ?? 0); i++) {
        if (p.state[i] === Space.empty) {
          p.set(i, Space.parked);
          return true;
        }
      }
      return false;
    };
    if (street >= 0 && free(street)) {
      return true;
    }
    for (const e of this.zones.kerbEdges[zone] ?? []) {
      if (free(e)) {
        return true;
      }
    }
    return false;
  }

  /**
   * A car for citizen c setting off from their lot: the parked one nearest
   * their door within CAR_WALK (one facing away from where they're going
   * counts as further), else a free space nearest the door within CAR_WALK,
   * where one appears for them. Returns the space, -1 for none.
   */
  private findCar(c: number): number {
    const ctz = this.citizens;
    const zones = this.zones;
    const net = this.network;
    const p = this.parking;
    const lot = ctz.lot[c] ?? 0;
    const lx = zones.lotX[lot] ?? 0;
    const ly = zones.lotY[lot] ?? 0;
    const dz = zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    const from = this.routes.driveFrom;
    const base = dz * net.nodeCount;
    let car = -1;
    let carCost = CAR_WALK;
    let free = -1;
    let freeCost = CAR_WALK;
    // Only along the lot's own pavement: no one crosses the road to a car.
    const kerb = this.frontKerb(lot);
    p.near(lx, ly, CAR_WALK, (i) => {
      const state = p.state[i];
      if ((state !== Space.parked && state !== Space.empty) || (kerb >= 0 && p.edge[i] !== kerb)) {
        return;
      }
      const walk = Math.hypot((p.doorX[i] ?? 0) - lx, (p.doorY[i] ?? 0) - ly);
      if (state === Space.empty) {
        if (walk < freeCost) {
          free = i;
          freeCost = walk;
        }
        return;
      }
      const d = p.edge[i] ?? 0;
      const away = (from[base + (net.head[d] ?? 0)] ?? 0) > (from[base + (net.tail[d] ?? 0)] ?? 0);
      const cost = walk + (away ? FACING_AWAY : 0);
      if (cost < carCost) {
        car = i;
        carCost = cost;
      }
    });
    if (car >= 0) {
      return car;
    }
    if (free >= 0) {
      this.stats.carsSpawned++;
    }
    return free;
  }

  /** Per directed edge, metres into its lane each lot in front of it wants its driveway at (level with it). */
  private lotDriveways(): number[][] {
    const zones = this.zones;
    const net = this.network;
    const lanes = net.lanes;
    const want: number[][] = Array.from({ length: 2 * net.edgeCount }, () => []);
    for (let lot = 0; lot < zones.lotX.length; lot++) {
      const front = zones.frontState[lot] ?? -1;
      if (front < 0) {
        continue;
      }
      const d0 = front >> 1;
      const along = zones.frontAlong[lot] ?? 0;
      for (const d of [d0, d0 ^ 1]) {
        if (lanes.lanes(d) > 0) {
          want[d]?.push(
            (d === d0 ? along : net.lengthOf(d0) - along) - (lanes.laneFromNode[d] ?? 0),
          );
        }
      }
    }
    return want;
  }

  /**
   * No car or space within CAR_WALK of citizen c's lot: one comes out of the
   * lot's driveway (a gap in the parked cars) onto the street in front, the
   * way that heads for the destination. Returns the directed edge (`ctz.along` set), -1 for none.
   */
  private drivewayOut(c: number): number {
    const ctz = this.citizens;
    const zones = this.zones;
    const net = this.network;
    const lot = ctz.lot[c] ?? 0;
    const front = zones.frontState[lot] ?? -1;
    if (front < 0) {
      return -1;
    }
    const d0 = front >> 1;
    const along0 = zones.frontAlong[lot] ?? 0;
    const base = (zones.lotZone[ctz.dest[c] ?? 0] ?? 0) * net.nodeCount;
    const from = this.routes.driveFrom;
    let best = -1;
    let bestCost = Infinity;
    for (const d of [d0, d0 ^ 1]) {
      const near =
        (d === d0 ? along0 : net.lengthOf(d0) - along0) - (net.lanes.laneFromNode[d] ?? 0);
      const i = this.parking.drivewayNear(d, near);
      const cost = from[base + (net.head[d] ?? 0)] ?? Infinity;
      if (i >= 0 && (best < 0 || cost < bestCost)) {
        best = d;
        bestCost = cost;
        ctz.along[c] = this.parking.driveway[i] ?? 0;
      }
    }
    return best;
  }

  /** Lets go of the space citizen c holds for their car (pulling in, or still in it at the kerb). */
  private letGoOfSpace(c: number): void {
    const ctz = this.citizens;
    const space = (ctz.space[c] ?? 0) - 1;
    if (space >= 0 && this.parking.state[space] === Space.held) {
      // One parking never got there, one pulling out is on its way; one still at the kerb leaves the car where it is.
      const kerb = (ctz.goal[c] ?? 0) === 0 && (ctz.park[c] ?? 0) >= 1;
      this.parking.set(space, kerb ? Space.parked : Space.empty);
    }
    // Still pulling out of a driveway (see driveStep): it won't finish now, so the next car may come.
    const park = Math.min(ctz.park[c] ?? 0, 1);
    this.leaveDriveway(c, ctz.edge[c] ?? 0, (ctz.along[c] ?? 0) - PULL_OUT_LENGTH * (1 - park));
    ctz.space[c] = 0;
    ctz.goal[c] = 0;
    ctz.park[c] = 0;
  }

  // --- Moving ---

  private move(): void {
    const ctz = this.citizens;
    const n = ctz.count;
    const moving = this.countCrossings();
    // Every vehicle on a street into traffic, which moves them all; then each takes up where it got to.
    const traffic = this.traffic;
    traffic.begin(this.tickNow);
    traffic.useRoutes(this.routeInputs.driveTime, this.routes.driveFrom);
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
        this.carSlot[c] = this.addCar(c);
      } else if ((ctz.wait[c] ?? 0) * SECONDS_PER_TICK >= KERB_PATIENCE) {
        const next = this.routeOn(c, ctz.node[c] ?? 0);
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
        this.walkStep(c);
      } else if (phase === Phase.drive) {
        this.driveStep(c);
      }
    }
  }

  /** Citizen c's way on from the end of directed edge e, through any streets too short to move over on, into the way* cache. */
  private findWay(c: number, e: number): void {
    const net = this.network;
    const next = this.wayOn(c, e);
    let count = 0;
    let at = next;
    while (at >= 0 && count < MAX_AHEAD) {
      const after = this.wayOn(c, at);
      if (after < 0) {
        break;
      }
      this.plans.after[c * MAX_AHEAD + count++] = after;
      if (net.lanes.laneLength(after) >= SHORT_STREET) {
        break;
      }
      at = after;
    }
    this.plans.edge[c] = e;
    this.plans.dest[c] = this.citizens.dest[c] ?? 0;
    this.plans.routes[c] = this.routesBuilt;
    this.plans.next[c] = next;
    this.plans.count[c] = count;
    if (next >= 0) {
      this.plans.mask[c] = this.traffic.routeMasks(
        e,
        next,
        this.plans.after.subarray(c * MAX_AHEAD),
        count,
      );
      this.plans.want[c] = this.traffic.routeWant;
    } else {
      this.plans.mask[c] = 0;
      this.plans.want[c] = 0;
    }
  }

  /** Citizen c's car into traffic; returns its slot. */
  private addCar(c: number): number {
    const ctz = this.citizens;
    const e = ctz.edge[c] ?? 0;
    const spec = this.traffic.spec;
    if (!this.plans.holds(c, e, ctz.dest[c] ?? 0, this.routesBuilt)) {
      this.findWay(c, e);
    }
    const next = this.plans.next[c] ?? -1;
    if ((ctz.goal[c] ?? 0) === 0 && (ctz.park[c] ?? 0) === 0 && ctz.looked[c] !== e + 1) {
      ctz.looked[c] = e + 1;
      this.lookForSpace(c, e, next < 0);
    }
    const goal = ctz.goal[c] ?? 0;
    spec.owner = c;
    spec.dest = this.driveZone(c);
    spec.kind = VehicleKind.car;
    spec.edge = e;
    spec.along = ctz.along[c] ?? 0;
    spec.speed = ctz.speed[c] ?? 0;
    spec.lane = ctz.lane[c] ?? -1;
    spec.laneTo = ctz.laneTo[c] ?? -1;
    spec.shift = ctz.laneShift[c] ?? 0;
    spec.from = ctz.from[c] ?? -1;
    spec.fromLane = ctz.fromLane[c] ?? 0;
    spec.body = CAR_BODY;
    spec.top = Infinity;
    spec.next = next;
    const count = this.plans.count[c] ?? 0;
    for (let k = 0; k < count; k++) {
      spec.after[k] = this.plans.after[c * MAX_AHEAD + k] ?? -1;
    }
    spec.afterCount = count;
    spec.nextLane = PICK_LANE;
    spec.connector = 0;
    spec.fromConnector = 0;
    spec.mask = this.plans.mask[c] ?? 0;
    spec.nextMask = this.plans.want[c] ?? 0;
    spec.stop = goal > 0 ? goal : Infinity;
    spec.waited = (ctz.wait[c] ?? 0) * SECONDS_PER_TICK;
    spec.reroute = true;
    spec.keepRight = goal > 0;
    spec.fixed = false;
    return this.traffic.add();
  }

  /**
   * The directed edge citizen c drives on after e. Routes are kept per
   * node, so they can say to go back the way the car came (after a detour,
   * or when routes are rebuilt): then the best other way on, unless there's none.
   */
  private wayOn(c: number, e: number): number {
    const net = this.network;
    const node = net.head[e] ?? 0;
    const aim = (this.citizens.aim[c] ?? 0) - 1;
    if (aim >= 0) {
      // Near the street it aims to park on: the quickest way onto it by the turns there are.
      const best = this.aimBest(this.toAim(aim), e, node);
      if (best >= 0) {
        return best;
      }
    }
    const way = this.routeOn(c, node);
    if (way !== (e ^ 1)) {
      return way;
    }
    const dz = this.driveZone(c);
    const driveTime = this.routeInputs.driveTime;
    const driveFrom = this.routes.driveFrom;
    const nodes = net.nodeCount;
    let best = way;
    let bestCost = Infinity;
    for (let i = net.outStart[node] ?? 0; i < (net.outStart[node + 1] ?? 0); i++) {
      const n = net.outEdges[i] ?? 0;
      if (n === way || (net.carSpeed[n] ?? 0) <= 0 || net.lanes.links(e, n).length === 0) {
        continue;
      }
      const head = net.head[n] ?? 0;
      const cost =
        (driveTime[n] ?? Infinity) +
        (this.zones.nodeZone[head] === dz ? 0 : (driveFrom[dz * nodes + head] ?? Infinity));
      if (cost < bestCost) {
        bestCost = cost;
        best = n;
      }
    }
    return best;
  }

  /**
   * The search for seconds onto street `aim` from each directed edge (see
   * aimBest), kept until routes are rebuilt. Heading at the street's end
   * node instead circles for good where its way in is a U-turn there, or
   * through a street of the next zone.
   */
  private toAim(aim: number): AimSearch {
    const cache = this.aimDist;
    if (this.aimRoutes !== this.routesBuilt) {
      cache.clear();
      this.aimRoutes = this.routesBuilt;
    }
    const kept = cache.get(aim);
    if (kept !== undefined) {
      cache.delete(aim);
      cache.set(aim, kept);
      return kept;
    }
    const driveTime = this.routeInputs.driveTime;
    let search: AimSearch | undefined;
    if (cache.size >= Math.max(1, Math.floor(AIM_CACHE_BYTES / (8 * driveTime.length)))) {
      // The street aimed at least recently makes room, and its arrays are reused.
      for (const [oldest, reused] of cache) {
        cache.delete(oldest);
        search = reused;
        break;
      }
    }
    if (search?.dist.length !== driveTime.length) {
      search = { dist: new Float64Array(driveTime.length), heap: new MinHeap() };
    }
    search.dist.fill(Infinity);
    search.heap.clear();
    search.dist[aim] = 0;
    search.heap.push(0, aim);
    cache.set(aim, search);
    return search;
  }

  /**
   * The way out of `node` after e, by the turns there are, that is quickest
   * onto the street `search` is for, up to AIM_REACH; -1 when none gets there.
   * The search (Dijkstra) goes on only until the quickest of them is certain:
   * everything still to look at is slower. It settles in the same order, with
   * the same times, as one run to the end, so the answer is the same; ties go
   * to the first way out.
   */
  private aimBest(search: AimSearch, e: number, node: number): number {
    const net = this.network;
    const driveTime = this.routeInputs.driveTime;
    const { dist, heap } = search;
    const first = net.outStart[node] ?? 0;
    const last = net.outStart[node + 1] ?? 0;
    for (;;) {
      let best = -1;
      let bestDist = Infinity;
      for (let i = first; i < last; i++) {
        const n = net.outEdges[i] ?? 0;
        if ((dist[n] ?? Infinity) < bestDist && net.lanes.links(e, n).length > 0) {
          best = n;
          bestDist = dist[n] ?? Infinity;
        }
      }
      // Strictly past it, so another way out can't still tie with it.
      if (heap.length === 0 || heap.peekKey() > bestDist) {
        return best;
      }
      const at = heap.peekKey();
      const m = heap.pop();
      if (at > (dist[m] ?? Infinity)) {
        continue;
      }
      const tail = net.tail[m] ?? 0;
      for (let i = net.inStart[tail] ?? 0; i < (net.inStart[tail + 1] ?? 0); i++) {
        const p = net.inEdges[i] ?? 0;
        const via = at + (driveTime[p] ?? Infinity);
        if (
          via < (dist[p] ?? Infinity) &&
          via <= AIM_REACH &&
          (net.carSpeed[p] ?? 0) > 0 &&
          net.lanes.links(p, m).length > 0
        ) {
          dist[p] = via;
          heap.push(via, p);
        }
      }
    }
  }

  /** The zone citizen c drives for: their destination's, or that of the street they aim to park on. */
  private driveZone(c: number): number {
    const aim = (this.citizens.aim[c] ?? 0) - 1;
    const zones = this.zones;
    return aim >= 0
      ? (zones.nodeZone[this.network.tail[aim] ?? 0] ?? 0)
      : (zones.lotZone[this.citizens.dest[c] ?? 0] ?? 0);
  }

  /**
   * The directed edge citizen c drives on from node `at`, or -1 there (their
   * destination's zone) or with no way on. Aiming for a street to park on
   * (`aim`): onto it from its tail; in its zone, the way on nearest its tail.
   */
  private routeOn(c: number, at: number): number {
    const net = this.network;
    const aim = (this.citizens.aim[c] ?? 0) - 1;
    const dz = this.driveZone(c);
    if (aim >= 0) {
      const target = net.tail[aim] ?? 0;
      if (at === target) {
        return aim;
      }
      if (this.zones.nodeZone[at] === dz) {
        let best = -1;
        let bestDist = Infinity;
        for (let i = net.outStart[at] ?? 0; i < (net.outStart[at + 1] ?? 0); i++) {
          const n = net.outEdges[i] ?? 0;
          const head = net.head[n] ?? 0;
          const dist = Math.hypot(net.x(head) - net.x(target), net.y(head) - net.y(target));
          if ((net.carSpeed[n] ?? 0) > 0 && dist < bestDist) {
            best = n;
            bestDist = dist;
          }
        }
        return best;
      }
    } else if (this.zones.nodeZone[at] === dz) {
      return -1;
    }
    return this.routes.nextDrive[dz * net.nodeCount + at] ?? -1;
  }

  /**
   * Rebuilds who stands at, walks over and drives over each crossing from
   * where everyone is. Returns the walkers and drivers, in citizen order.
   */
  private countCrossings(): Int32Array {
    const ctz = this.citizens;
    const x = this.crossings;
    const moving = this.moving;
    let count = 0;
    x.clear();
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c];
      if (phase === Phase.walk) {
        moving[count++] = c;
        x.hold(ctz.crossing[c] ?? 0, 1);
        if (((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
          x.holdKerb(ctz.crossing[c] ?? 0, 1);
        }
      } else if (phase === Phase.drive) {
        moving[count++] = c;
        const e = ctz.edge[c] ?? -1;
        const from = ctz.from[c] ?? -1;
        const along = ctz.along[c] ?? 0;
        if (e >= 0 && from >= 0 && from !== e && x.near(from, e, along, CAR_BODY)) {
          x.occupy(from, e, along, this.carConnector(c).length, CAR_BODY);
        }
      }
    }
    this.transit.countCrossings(x);
    return moving.subarray(0, count);
  }

  /**
   * Walker c going from `from` to `to` metres along segment e this tick:
   * how far they get. They stop at the kerb of each crossing on their drawn
   * path, look for KERB_LOOK, and step out once no vehicle is driving over
   * it. Vehicles wait for them meanwhile, and for the half of the road they
   * are still to clear once past the middle (see Crossings).
   */
  private crossStep(c: number, e: number, from: number, to: number): number {
    const ctz = this.citizens;
    const length = this.network.lengthOf(e);
    const held = ctz.crossing[c] ?? 0;
    if (held === 0 && this.kerbEdge[c] === e && to < (this.kerbShare[c] ?? 0) * length) {
      return to;
    }
    if (held !== 0 && ((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
      const hold = ctz.hold[c] ?? 0;
      if (hold > 0) {
        ctz.hold[c] = hold - 1;
        return from;
      }
      if (!this.crossings.free(held >> 2)) {
        return from;
      }
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.atKerb;
      this.crossings.holdKerb(held, -1);
    }
    const path = this.drawPath(c, e);
    const total = path.at[path.at.length - 1] ?? 0;
    let next = Infinity;
    if (length > 0 && total > 0) {
      const u0 = (from / length) * total;
      const u1 = (to / length) * total;
      for (let k = 1; k < path.at.length; k++) {
        const over = path.cross[k] ?? -1;
        if (over < 0) {
          continue;
        }
        const arm = over >> 1;
        const start = path.at[k - 1] ?? 0;
        const end = path.at[k] ?? 0;
        if (held !== 0 && held >> 2 === arm && u0 >= start - KERB_EPSILON && u0 < end) {
          if (u1 < end) {
            // On it: past the middle, only the half ahead is still theirs.
            const ahead = (over & 1) === 1 ? Half.in : Half.out;
            this.holdCrossing(c, 4 * arm + (u1 >= (start + end) / 2 ? ahead : Half.in | Half.out));
            return to;
          }
          this.holdCrossing(c, 0);
          continue;
        }
        if (start > u1) {
          next = start / total;
          break;
        }
        if (start >= u0 - KERB_EPSILON) {
          this.holdCrossing(c, 4 * arm + (Half.in | Half.out));
          ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.atKerb;
          this.crossings.holdKerb(ctz.crossing[c] ?? 0, 1);
          ctz.hold[c] = Math.round(KERB_LOOK * TICKS_PER_SECOND);
          return (start / total) * length;
        }
      }
    }
    // Off any crossing; one no longer on the path (a route rebuild moved it) too.
    this.holdCrossing(c, 0);
    this.kerbEdge[c] = e;
    this.kerbShare[c] = next;
    return to;
  }

  /** Walker c's hold on a crossing becomes `hold` (see Crossings); 0 lets go. */
  private holdCrossing(c: number, hold: number): void {
    const ctz = this.citizens;
    const was = ctz.crossing[c] ?? 0;
    if (was === hold) {
      return;
    }
    this.crossings.hold(was, -1);
    if (((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
      this.crossings.holdKerb(was, -1);
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.atKerb;
    }
    this.crossings.hold(hold, 1);
    ctz.crossing[c] = hold;
  }

  private walkStep(c: number): void {
    const ctz = this.citizens;
    const net = this.network;
    let e = ctz.edge[c] ?? -1;
    let along = ctz.along[c] ?? 0;
    let side = ctz.side[c] ?? 1;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.alighting) !== 0) {
      if ((ctz.wake[c] ?? 0) > this.tickNow) {
        return; // Still on the bus, waiting their turn at the door.
      }
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.alighting;
      ctz.bus[c] = -1;
    }
    // Segment metres to a metre of what they're drawn walking along.
    let scale = 1;
    if (e >= 0) {
      // Their own pace, from who they are (so nothing to save): most near the middle.
      const pace = 1 + PACE_SPREAD * (hash(c, 20) + hash(c, 21) - 1);
      // At their pace along what's drawn (corners and crossings too), not the segment's length:
      // a short stub drawn round a junction would have them run.
      const length = net.lengthOf(e);
      scale = this.drawnScale(c, e, side);
      const to = along + (length / (net.walkTime[e] ?? 1)) * scale * pace * SECONDS_PER_TICK;
      along = this.crossStep(c, e, along, to);
      if (along >= this.doorAlong(c, e, side)) {
        this.reachDoor(c);
        return;
      }
    }
    if (e < 0 || along >= net.lengthOf(e)) {
      this.holdCrossing(c, 0);
    }
    while (e < 0 || along >= net.lengthOf(e)) {
      // Drawn metres past the end, on into the next segment.
      const carry = e < 0 ? 0 : (along - net.lengthOf(e)) / scale;
      const at = e < 0 ? (ctz.node[c] ?? 0) : (net.head[e] ?? 0);
      const state = e < 0 ? -1 : walkState(e, side);
      if (((ctz.flags[c] ?? 0) & CitizenFlag.toCar) !== 0) {
        // At the end of the pavement in front of home, by the car: drive off.
        ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toCar;
        ctz.node[c] = at;
        ctz.edge[c] = -1;
        ctz.along[c] = 0;
        this.takeCar(this.zones.lotZone[ctz.lot[c] ?? 0] ?? 0);
        ctz.phase[c] = Phase.drive;
        return;
      }
      let next = -1;
      if (((ctz.flags[c] ?? 0) & CitizenFlag.toStop) !== 0) {
        next = this.transit.nextTowardStop(c, at, state);
        if (next === -1) {
          return; // At the stop, waiting.
        }
      }
      if (next < 0) {
        next = this.nextWalkFrom(c, at, state);
      }
      if (next < 0) {
        // There, or cut off from it (never on a connected graph): step off here.
        ctz.node[c] = at;
        this.reachZoneNode(c);
        return;
      }
      e = next >> 1;
      side = (next & 1) === 1 ? -1 : 1;
      scale = this.drawnScale(c, e, side);
      along = carry * scale;
      if (along >= this.doorAlong(c, e, side)) {
        ctz.edge[c] = e;
        ctz.side[c] = side;
        this.reachDoor(c);
        return;
      }
    }
    ctz.edge[c] = e;
    ctz.along[c] = along;
    ctz.side[c] = side;
  }

  private driveStep(c: number): void {
    const ctz = this.citizens;
    const net = this.network;
    const e = ctz.edge[c] ?? -1;
    if (e < 0) {
      this.pullOut(c);
      return;
    }
    if ((ctz.goal[c] ?? 0) > 0 && (ctz.park[c] ?? 0) > 0 && (ctz.space[c] ?? 0) > 0) {
      this.parkStep(c, e);
      return;
    }
    if ((ctz.park[c] ?? 0) >= 1 && (ctz.goal[c] ?? 0) === 0) {
      this.kerbStep(c);
      return;
    }
    const slot = this.carSlot[c] ?? -1;
    if (slot < 0) {
      return;
    }
    const t = this.traffic;
    const to = t.outEdge[slot] ?? e;
    const before = ctz.along[c] ?? 0;
    ctz.along[c] = t.outAlong[slot] ?? 0;
    const speed = t.outSpeed[slot] ?? 0;
    ctz.speed[c] = speed;
    ctz.lane[c] = t.outLane[slot] ?? -1;
    ctz.laneTo[c] = t.outLaneTo[slot] ?? -1;
    ctz.laneShift[c] = t.outShift[slot] ?? 0;
    const waited = speed < CREEP_SPEED ? (ctz.wait[c] ?? 0) + 1 : 0;
    ctz.wait[c] = waited;
    const goal = ctz.goal[c] ?? 0;
    const park = ctz.park[c] ?? 0;
    if (goal > 0) {
      const at = ctz.along[c] ?? 0;
      const space = (ctz.space[c] ?? 0) - 1;
      const lanes = net.lanes;
      const kerbLane = Math.max(0, lanes.lanes(e) - 1);
      if (to !== e || at > goal + PASSED_GOAL) {
        // Past it after all (pushed on through a jam): looks again on the next street.
        this.letGoOfSpace(c);
      } else if (at >= goal - PASSED_GOAL && speed < STOPPED_SPEED) {
        const inLane = (ctz.lane[c] ?? -1) === kerbLane && (ctz.laneTo[c] ?? -1) === kerbLane;
        if (space < 0) {
          // A driveway: turns off into it from the kerb lane, and is gone.
          if (inLane) {
            ctz.park[c] = park + SECONDS_PER_TICK / PULL_SECONDS;
            if ((ctz.park[c] ?? 0) >= 1) {
              this.pulledIn(c, e);
            }
            return;
          }
        } else {
          // Level with the car in front of the space: backs in once the lane behind is clear.
          const back = (this.parking.along[space] ?? 0) - CAR_BODY.back;
          if (inLane && t.laneClear(e, kerbLane, back, at - CAR_BODY.back, slot)) {
            ctz.park[c] = SECONDS_PER_TICK / REVERSE_SECONDS;
            ctz.speed[c] = 0;
            ctz.wait[c] = 0;
            return;
          }
          if (waited * SECONDS_PER_TICK >= PARK_WAIT) {
            this.letGoOfSpace(c);
          }
        }
      }
    } else if (park > 0) {
      // Pulling out: over into the lane as it rolls on.
      ctz.park[c] =
        to === e
          ? Math.max(0, park - Math.max(0, (ctz.along[c] ?? 0) - before) / PULL_OUT_LENGTH)
          : 0;
      if ((ctz.park[c] ?? 0) === 0) {
        if ((ctz.space[c] ?? 0) > 0) {
          this.parking.set((ctz.space[c] ?? 0) - 1, Space.empty);
          ctz.space[c] = 0;
        }
        // Where it set off from: it moved over as it rolled PULL_OUT_LENGTH.
        this.leaveDriveway(c, e, before - PULL_OUT_LENGTH * (1 - park));
      }
    }
    if (to !== e) {
      // Through a junction.
      if ((ctz.from[c] ?? -1) >= 0) {
        // Came on at its start, so this was the whole street.
        this.leftEdge(e, ctz.edgeTick[c] ?? this.tickNow);
      }
      this.leaveEdge(e);
      this.load[to] = (this.load[to] ?? 0) + 1;
      ctz.edge[c] = to;
      ctz.edgeTick[c] = this.tickNow;
      ctz.from[c] = t.outFrom[slot] ?? e;
      ctz.fromLane[c] = t.outFromLane[slot] ?? 0;
      if (((ctz.flags[c] ?? 0) & CitizenFlag.ditching) !== 0) {
        this.giveUp(c, to, net.head[e] ?? 0);
      }
      return;
    }
    if ((ctz.along[c] ?? 0) >= this.crossings.gate(e, CAR_BODY)) {
      // The end of the street with nowhere on: there, or no way on from here.
      const at = net.head[e] ?? 0;
      if (this.routeOn(c, at) < 0) {
        const dz = this.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
        if (this.zones.nodeZone[at] === dz) {
          // By the destination with nowhere to park yet: on to the nearest free space.
          this.aimForSpace(c, e);
        } else {
          this.giveUp(c, e, at, true);
        }
        return;
      }
    }
    if (waited * SECONDS_PER_TICK >= GIVE_UP_WAIT && waited % TICKS_PER_SECOND === 0) {
      // Nowhere to park and still stuck long after: gone anyway, so it can't hold the street for good.
      this.giveUp(c, e, net.head[e] ?? 0, waited * SECONDS_PER_TICK >= 2 * GIVE_UP_WAIT);
    }
  }

  /**
   * Driving along directed edge e towards citizen c's destination: picks a
   * free kerb space ahead on it to back into, the nearest the door within
   * PARK_NEAR (CAR_WALK on the last street of the way; any, once looking
   * further afield, see aimForSpace). With nowhere free left at all
   * (CitizenFlag.anyKerb), a driveway ahead instead.
   */
  private lookForSpace(c: number, e: number, last: boolean): void {
    const ctz = this.citizens;
    const p = this.parking;
    const dest = ctz.dest[c] ?? 0;
    const lx = this.zones.lotX[dest] ?? 0;
    const ly = this.zones.lotY[dest] ?? 0;
    const v = ctz.speed[c] ?? 0;
    const ahead = (ctz.along[c] ?? 0) + (v * v) / (2 * PULL_IN_BRAKE) + CAR_BODY.front + 2;
    const reach = this.network.lanes.laneLength(e) - CAR_BODY.front - 0.5;
    const aim = (ctz.aim[c] ?? 0) - 1;
    let best = -1;
    let bestWalk = aim >= 0 ? Infinity : last ? CAR_WALK : PARK_NEAR;
    for (let i = p.start[e] ?? 0; i < (p.start[e + 1] ?? 0); i++) {
      // Room to stop past it and back in, short of the junction.
      if (
        p.state[i] !== Space.empty ||
        (p.along[i] ?? 0) + PARK_PAST < ahead ||
        (p.along[i] ?? 0) + MIN_BACK_IN > reach
      ) {
        continue;
      }
      const walk = Math.hypot((p.doorX[i] ?? 0) - lx, (p.doorY[i] ?? 0) - ly);
      if (walk < bestWalk) {
        best = i;
        bestWalk = walk;
      }
    }
    if (best >= 0) {
      p.set(best, Space.held);
      ctz.space[c] = best + 1;
      // Level with the car in front, but no further than it can get before the junction.
      ctz.goal[c] = Math.min((p.along[best] ?? 0) + PARK_PAST, reach);
      return;
    }
    if (((ctz.flags[c] ?? 0) & CitizenFlag.anyKerb) !== 0) {
      // Stops DRIVEWAY_TURN short of it, and rolls on that far turning in.
      const at = this.parking.drivewayAhead(e, ahead + DRIVEWAY_TURN);
      // Only one it can turn into short of the junction.
      if (at >= 0 && at <= reach) {
        ctz.space[c] = 0;
        ctz.goal[c] = at - DRIVEWAY_TURN;
      } else {
        this.aimForSpace(c, e);
      }
    } else if (aim === e) {
      // Taken meanwhile: the next nearest.
      this.aimForSpace(c, e);
    }
  }

  /**
   * Where a car stops to back into kerb space i, as lookForSpace has it:
   * PARK_PAST beyond it but short of the junction, and -1 with no room to
   * back in short of it: a goal the car can't reach would hold it and the
   * queue behind for good.
   */
  private parkGoal(i: number): number {
    const at = this.parking.along[i] ?? 0;
    const reach = this.network.lanes.laneLength(this.parking.edge[i] ?? 0) - CAR_BODY.front - 0.5;
    return at + MIN_BACK_IN > reach ? -1 : Math.min(at + PARK_PAST, reach);
  }

  /**
   * Citizen c, driving on e, has found nowhere to park by the destination:
   * drives on to the street with the free space nearest it, within
   * PARK_SEARCH. With none, pulls off into a driveway on the next street.
   */
  private aimForSpace(c: number, e: number): void {
    const ctz = this.citizens;
    const p = this.parking;
    const zones = this.zones;
    const net = this.network;
    const dest = ctz.dest[c] ?? 0;
    const lx = zones.lotX[dest] ?? 0;
    const ly = zones.lotY[dest] ?? 0;
    const aimers = this.countAimers();
    let best = -1;
    let bestWalk = PARK_SEARCH;
    p.near(lx, ly, PARK_SEARCH, (i) => {
      const d = p.edge[i] ?? 0;
      if (
        p.state[i] !== Space.empty ||
        d === e ||
        (zones.nodeZone[net.tail[d] ?? 0] ?? -1) < 0 ||
        this.parkGoal(i) < 0 ||
        (aimers[d] ?? 0) >= this.freeSpaces(d)
      ) {
        // A street with as many already on their way to it as it has spaces free is as good as full:
        // all heading for the one nearest left, most circle the block for good.
        return;
      }
      const walk = Math.hypot((p.doorX[i] ?? 0) - lx, (p.doorY[i] ?? 0) - ly);
      if (walk < bestWalk) {
        best = d;
        bestWalk = walk;
      }
    });
    if (best >= 0) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.anyKerb;
    } else {
      // Nowhere: any way on from the end of this street, and off it into a driveway there.
      ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.anyKerb;
      const at = net.head[e] ?? 0;
      for (let i = net.outStart[at] ?? 0; i < (net.outStart[at + 1] ?? 0); i++) {
        const n = net.outEdges[i] ?? 0;
        if (
          (net.carSpeed[n] ?? 0) > 0 &&
          net.lanes.links(e, n).length > 0 &&
          (best < 0 || n !== (e ^ 1))
        ) {
          best = n;
        }
      }
    }
    ctz.aim[c] = best + 1;
    aimers[best] = (aimers[best] ?? 0) + 1;
    this.plans.edge[c] = -1;
    ctz.looked[c] = 0;
  }

  /** Per directed edge, the drivers aiming to park on it now. */
  private countAimers(): Int32Array {
    const ctz = this.citizens;
    if (this.aimersTick === this.tickNow) {
      return this.aimers;
    }
    if (this.aimers.length !== this.network.carSpeed.length) {
      this.aimers = new Int32Array(this.network.carSpeed.length);
    }
    const aimers = this.aimers.fill(0);
    for (let c = 0; c < ctz.count; c++) {
      const aim = (ctz.aim[c] ?? 0) - 1;
      if (aim >= 0 && ctz.phase[c] === Phase.drive) {
        aimers[aim] = (aimers[aim] ?? 0) + 1;
      }
    }
    this.aimersTick = this.tickNow;
    return aimers;
  }

  /** Empty kerb spaces on directed edge d a car can park in. */
  private freeSpaces(d: number): number {
    const p = this.parking;
    let free = 0;
    for (let i = p.start[d] ?? 0; i < (p.start[d + 1] ?? 0); i++) {
      if (p.state[i] === Space.empty && this.parkGoal(i) >= 0) {
        free++;
      }
    }
    return free;
  }

  /** Citizen c's car is pulled in at its goal on e: left in its space (or gone up a driveway), and they walk to the door. */
  private pulledIn(c: number, e: number): void {
    const ctz = this.citizens;
    const p = this.parking;
    const space = (ctz.space[c] ?? 0) - 1;
    this.leaveEdge(e);
    if (space >= 0) {
      p.set(space, Space.parked);
      p.look[space] = ctz.car[c] ?? 0;
    } else {
      this.stats.carsDespawned++;
    }
    const dest = ctz.dest[c] ?? 0;
    ctz.goal[c] = 0;
    ctz.park[c] = 0;
    ctz.aim[c] = 0;
    ctz.speed[c] = 0;
    ctz.wait[c] = 0;
    ctz.node[c] = this.network.head[e] ?? 0;
    const net = this.network;
    if ((this.zones.frontState[dest] ?? -1) >= 0 && (net.walkTime[e] ?? Infinity) !== Infinity) {
      // Out onto the pavement by the car, and along the pavements to the door.
      const along = space >= 0 ? (p.along[space] ?? 0) : (ctz.along[c] ?? 0) + DRIVEWAY_TURN;
      ctz.space[c] = 0;
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~(CitizenFlag.byCar | CitizenFlag.anyKerb);
      ctz.phase[c] = Phase.walk;
      this.kerbEdge[c] = -1;
      this.setOffOnPavement(c, walkState(e, 1), net.lanes.shareOf(e, along) * net.lengthOf(e));
      return;
    }
    ctz.phase[c] = Phase.doorIn;
    ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.byCar;
    ctz.legStart[c] = this.tickNow;
    this.schedule(c, this.tickNow + seconds(this.doorLegSeconds(c)));
  }

  /** Citizen c backing into their space on e (park 0 to 1), then sitting a moment in it (1 to 2) before getting out. */
  private parkStep(c: number, e: number): void {
    const ctz = this.citizens;
    const park = ctz.park[c] ?? 0;
    const next = park + SECONDS_PER_TICK / (park < 1 ? REVERSE_SECONDS : SIT_SECONDS);
    ctz.park[c] = park < 1 ? Math.min(next, 1) : next;
    ctz.speed[c] = 0;
    const goal = ctz.goal[c] ?? 0;
    const at = this.parking.along[(ctz.space[c] ?? 0) - 1] ?? 0;
    const f = Math.min(ctz.park[c] ?? 0, 1);
    ctz.along[c] = goal - (goal - at) * smooth(f);
    if ((ctz.park[c] ?? 0) >= 2) {
      this.pulledIn(c, e);
    }
  }

  /** Driveway index at `along` metres into lane d (one of drivewayNear's). */
  private drivewayAt(d: number, along: number): number {
    return Math.max(0, this.parking.drivewayNear(d, along));
  }

  /** Citizen c's car, which set off from `along` on e, is out of the driveway (or gone back in): the next may come. */
  private leaveDriveway(c: number, e: number, along: number): void {
    const ctz = this.citizens;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.driveway) === 0) {
      return;
    }
    ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.driveway;
    const i = this.drivewayAt(e, along);
    this.drivewayBusy[i] = Math.max(0, (this.drivewayBusy[i] ?? 0) - 1);
  }

  /** Citizen c in their car at the kerb: sits a moment, then pulls out into the lane beside once there's a gap. */
  private kerbStep(c: number): void {
    const ctz = this.citizens;
    const lanes = this.network.lanes;
    const e = ctz.edge[c] ?? 0;
    const rank = Math.max(0, lanes.lanes(e) - 1);
    const waited = (ctz.wait[c] ?? 0) + 1;
    if (waited * SECONDS_PER_TICK < SIT_SECONDS) {
      // Settling in, lights on.
      ctz.wait[c] = waited;
      return;
    }
    if (!this.traffic.pullOutAt(e, rank, ctz.along[c] ?? 0, CAR_BODY)) {
      ctz.wait[c] = waited;
      if (waited * SECONDS_PER_TICK >= GIVE_UP_WAIT && waited % TICKS_PER_SECOND === 0) {
        this.giveUp(c, -1, this.network.head[e] ?? 0);
      }
      return;
    }
    // Its space stays held till it's out in the lane (see driveStep).
    ctz.park[c] = 1 - 1e-3;
    ctz.wait[c] = 0;
    ctz.edgeTick[c] = this.tickNow;
    // A new trip: looks for a space along this street too, if it ends here.
    ctz.looked[c] = 0;
    this.load[e] = (this.load[e] ?? 0) + 1;
  }

  /** Citizen c starts driving from the kerb at their node, onto the first street of the way, once there's room. */
  private pullOut(c: number): void {
    const ctz = this.citizens;
    const net = this.network;
    const at = ctz.node[c] ?? 0;
    const dz = this.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    if (this.zones.nodeZone[at] === dz) {
      ctz.node[c] = at;
      this.reachZoneNode(c);
      return;
    }
    const next = this.routeOn(c, at);
    if (next < 0) {
      this.giveUp(c, -1, at, true);
      return;
    }
    const lanes = net.lanes;
    const lane = Math.max(0, lanes.lanes(next) - 1);
    if (!this.traffic.pullOut(next, lane, CAR_BODY)) {
      const waited = (ctz.wait[c] ?? 0) + 1;
      ctz.wait[c] = waited;
      if (waited * SECONDS_PER_TICK >= GIVE_UP_WAIT && waited % TICKS_PER_SECOND === 0) {
        this.giveUp(c, -1, at);
      }
      return;
    }
    this.load[next] = (this.load[next] ?? 0) + 1;
    ctz.edge[c] = next;
    ctz.edgeTick[c] = this.tickNow;
    ctz.from[c] = -1;
    ctz.fromLane[c] = 0;
    ctz.along[c] = 0;
    ctz.speed[c] = 0;
    ctz.lane[c] = lane;
    ctz.laneTo[c] = lane;
    ctz.laneShift[c] = 0;
    ctz.wait[c] = 0;
    ctz.looked[c] = 0;
  }

  /** The path citizen c's car takes through the junction onto the street it's on. */
  private carConnector(c: number): Connector {
    const ctz = this.citizens;
    const lanes = this.network.lanes;
    const e = ctz.edge[c] ?? 0;
    return lanes.connectorByRank(
      ctz.from[c] ?? -1,
      ctz.fromLane[c] ?? 0,
      e,
      clampLane(ctz.lane[c] ?? -1, lanes.lanes(e)),
    );
  }

  /** A car that came onto directed edge d at tick `since` leaves it at its end: folds its time into d's average. */
  private leftEdge(d: number, since: number): void {
    const took = (this.tickNow - since) * SECONDS_PER_TICK;
    const last = this.driveLeft[d] ?? -1;
    const keep =
      last < 0
        ? 0
        : (1 - DRIVE_SAMPLE_WEIGHT) *
          PortableMath.exp(-(this.tickNow - last) / (DRIVE_MEMORY_HOURS * TICKS_PER_HOUR));
    this.driveSeconds[d] = keep * (this.driveSeconds[d] ?? 0) + (1 - keep) * took;
    this.driveLeft[d] = this.tickNow;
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
    if ((ctz.park[c] ?? 0) >= 1 && (ctz.goal[c] ?? 0) === 0) {
      // Still at the kerb: the car stays in its space (or goes back up the driveway).
      if (((ctz.flags[c] ?? 0) & CitizenFlag.driveway) !== 0) {
        this.leaveDriveway(c, ctz.edge[c] ?? 0, ctz.along[c] ?? 0);
        this.stats.carsDespawned++;
      }
      this.letGoOfSpace(c);
      this.stats.gaveUp++;
      ctz.node[c] = at;
      ctz.edge[c] = -1;
      ctz.wait[c] = 0;
      ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.gaveUp;
      this.arrive(c);
      return true;
    }
    this.letGoOfSpace(c);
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

/** A lane rank within a street's `count` lanes; the kerb lane for one not picked yet. */
function clampLane(rank: number, count: number): number {
  return rank < 0 || rank >= count ? Math.max(0, count - 1) : rank;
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
