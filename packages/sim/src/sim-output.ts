import type {
  BusOutput,
  Economy,
  FleetOutput,
  LineLedgerView,
  TransitView,
} from './bus-network.ts';
import type { DrawPath } from './sim-shared.ts';
import { seconds } from './sim-shared.ts';
import { alongLeg, legLength } from './legs.ts';
import { heightAt, SEA_LEVEL, TICKS_PER_SECOND } from '@neon-transit/core';
import { TRAM_BODY, WALK_SPEED } from './tuning.ts';
import type { City } from '@neon-transit/core';
import { pavementCentreOf, surfaceAt, SECONDS_PER_TICK, PortableMath } from '@neon-transit/core';
import type { VehiclePlace } from './bus-network.ts';
import type { BusNetwork } from './bus-network.ts';
import { type Drawn, Doorways } from './boarding.ts';
import type { Citizens } from './citizens.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import type { Parking } from './parking.ts';
import { Space } from './parking.ts';
import type { Connector, LanePlace } from './lanes.ts';
import { Turn } from './lanes.ts';
import type { RoadNetwork } from './network.ts';
import type { Traffic } from './traffic.ts';
import { changeSpan } from './traffic.ts';
import { coverageGrid } from './transit.ts';
import {
  DEMAND_HALF_LIFE_HOURS,
  PULL_OUT_LENGTH,
  SIT_SECONDS,
  STOPPED_SPEED,
  ZONE_SIZE,
  CAR_BODY,
} from './tuning.ts';
import { kerbKey, stopKey, walkLine, type WaitPlace, WaitSpots } from './waiting.ts';
import type { Zones } from './zones.ts';

/** Kinds of moving thing in SimOutput.agentKind. People on a bus aren't agents: they're in busLoad. */
/**
 * parkedCar: a car standing in a kerb parking space, nobody in it. They come after
 * the citizens in the agent arrays, with agentId = citizen count + the space's number,
 * so each space keeps its id; agentSignal is 0.
 */
export const AgentKind = { walker: 1, car: 2, stuckCar: 3, waiting: 4, parkedCar: 5 } as const;

/** Braking harder than this, m/s², shows the brake lights. */
const BRAKE_ACCEL = 1;

/** What drawCar keeps per citizen: the CAR_MEMO_KEYS numbers it placed a car from, then x, y, z and heading. */
const CAR_MEMO_KEYS = 8;

const CAR_MEMO = CAR_MEMO_KEYS + 4;

/** Metres a car turning off into a driveway rolls on as it turns: it stops that far short of it to turn in. */
export const DRIVEWAY_TURN = 5;

const KERB_CROWD_REACH = 20;

/** Slack in metres when matching a walker's spot on their path to a kerb. */
export const KERB_EPSILON = 1e-6;

/** Metres a crowd at a zebra's kerb may spread along it: toward the junction, and away. */
const KERB_TOWARD_JUNCTION = 0.8;

/** Metres before a corner, a crossing or the end of their path a walker is back on the drawn line. */
export const LINE_FADE = 4;

/** Metres before its space a car pulling in starts indicating. */
const PULL_IN_SIGNAL = 30;

/** Metres from a car's middle back to its rear axle, which follows the way it turns. */
const REAR_AXLE = 1.4;

/** Metres back from a stop a crowd may spread: beside where a tram (the longest) stands, as it pulls up with its nose at the stop. */
const STOP_CROWD_BACK = TRAM_BODY.back;

const STOP_CROWD_MIN = 1.6;

/** Metres a crowd at a stop keeps clear of the junctions at its street's ends, and may always spread either way. */
const STOP_JUNCTION_CLEAR = 6;

/** A car held up this long counts as stuck (drawn so, and in the counts). */
export const STUCK_TICKS = 5 * TICKS_PER_SECOND;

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

/** A lane rank within a street's `count` lanes; the kerb lane for one not picked yet. */
export function clampLane(rank: number, count: number): number {
  return rank < 0 || rank >= count ? Math.max(0, count - 1) : rank;
}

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

/** The ground or the sea surface, the same as the 3D view's streets and doors. */
function groundAt(city: City, x: number, y: number): number {
  return Math.max(heightAt(city, x, y), SEA_LEVEL);
}

/** Where the road is by segment k of drawn path `path`: as for roadFirst, 0 between crossings. */
function roadSide(path: DrawPath, k: number): number {
  const before = path.firstCross <= k;
  const after = path.lastCross > k;
  return !before ? path.roadFirst : !after ? path.roadLast : 0;
}

/** A car's lights as SimOutput.agentSignal packs them: brake lights, the indicator (Turn: 1 left, -1 right) and reversing lights. */
export function signalBits(brake: boolean, indicator: number, reverse = false): number {
  return (brake ? 1 : 0) | (indicator > 0 ? 2 : indicator < 0 ? 4 : 0) | (reverse ? 8 : 0);
}

/** Eases 0 to 1 in and out (smoothstep). */
export function smooth(f: number): number {
  return f * f * (3 - 2 * f);
}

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

/** Share of the way into a space a car backing in is turned out most: past half, so the second turn, swinging its nose in, is the sharper. */
const S_PEAK = 0.75;

/** Radians a drawn path turns by, at most, and still counts as going straight on. */
const STRAIGHT_TURN = 0.3;

/** What output preparation reads of the simulation; it changes none of it. */
export interface OutputHost {
  readonly city: City;
  readonly network: RoadNetwork;
  readonly zones: Zones;
  readonly citizens: Citizens;
  readonly parking: Parking;
  readonly traffic: Traffic;
  readonly transit: BusNetwork;
  readonly closed: Uint8Array;
  readonly load: Int32Array;
  readonly demandIn: Float32Array;
  readonly demandOut: Float32Array;
  readonly tickNow: number;
  readonly carSlot: Int32Array;
  counts(): SimCounts;
  cornerToward(node: number, lot: number): { x: number; y: number };
  doorLeg(c: number): number[];
  drawPath(c: number, e: number, side?: number): DrawPath;
}

/**
 * Turns simulation state into what the renderers read (SimOutput): where
 * everyone and every vehicle is drawn, and the overlays. Reads the simulation
 * through OutputHost and keeps only drawing caches of its own, which are not saved.
 */
export class OutputBuilder {
  /** Drawing only: the street's height under each parking space. */
  private parkedZ: Float32Array | undefined;
  /** Per citizen, CAR_MEMO numbers: what drawCar last placed their car from, then where. */
  private carMemo = new Float64Array(0);
  /** Per citizen, the point of its draw path it was last drawn short of (drawing only). */
  private walkHint = new Int32Array(0);
  /** Where people waiting are drawn (drawing only; not saved). */
  private readonly waitSpots = new WaitSpots();
  /** Where those getting on and off buses are drawn (drawing only, not saved). */
  private readonly doorways = new Doorways();

  private readonly host: OutputHost;

  constructor(host: OutputHost) {
    this.host = host;
  }

  /** Fill (or allocate) the output arrays with the current state. */
  output(previous?: SimOutput): SimOutput {
    const ctz = this.host.citizens;
    const net = this.host.network;
    const zones = this.host.zones;
    const p = this.host.parking;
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
    const fleet = this.host.transit.busOutput();
    const doorways = this.doorways;
    doorways.frame(ctz.count, fleet);
    const now = this.host.tickNow * SECONDS_PER_TICK;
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
        (ctz.wake[c] ?? 0) > this.host.tickNow
      ) {
        doorways.aboard(c, ctz.bus[c] ?? -1);
        continue;
      } else if (phase === Phase.wait && (ctz.legStart[c] ?? 0) > this.host.tickNow) {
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
        z = groundAt(this.host.city, x, y);
      } else if (phase === Phase.wait) {
        const place = this.waitingPlace(c);
        if (place === undefined) {
          x = 0;
          y = 0;
        } else {
          const drawn = spots.place(c, stopKey(ctz.stop[c] ?? 0), place, false, now);
          ({ x, y } = drawn);
          heading = Number.isNaN(drawn.heading) ? heading : drawn.heading;
        }
        z = groundAt(this.host.city, x, y);
      } else if (phase === Phase.doorOut || phase === Phase.doorIn) {
        const leg = this.host.doorLeg(c);
        const start = ctz.legStart[c] ?? 0;
        let span = Math.max((ctz.wake[c] ?? 0) - start, 1);
        if (phase === Phase.doorOut && ((ctz.flags[c] ?? 0) & CitizenFlag.driveway) !== 0) {
          // Out to their car at a walk, then by it while another comes out of the driveway (their
          // wake put back each time), rather than slowing to fill the wait and sliding back.
          span = Math.min(span, Math.max(seconds(legLength(leg) / WALK_SPEED), 1));
        }
        const t = Math.min(Math.max((this.host.tickNow - start) / span, 0), 1);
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
        const drawn = spots.walking(c, x, y, now, true);
        ({ x, y } = drawn);
        heading = Number.isNaN(drawn.heading) ? heading : drawn.heading;
        z = groundAt(this.host.city, x, y);
      } else {
        const e = ctz.edge[c] ?? -1;
        if (e < 0) {
          // A tick at the street before the first segment or the last door leg.
          const corner = this.host.cornerToward(ctz.node[c] ?? 0, ctz.dest[c] ?? 0);
          // Blended, so someone just off a bus walks there from its door.
          const drawn = spots.walking(c, corner.x, corner.y, now, true);
          ({ x, y } = drawn);
          heading = Number.isNaN(drawn.heading) ? heading : drawn.heading;
          z = groundAt(this.host.city, x, y);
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
      const slot = this.host.carSlot[c] ?? -1;
      if (slot >= 0 && this.host.traffic.owner[slot] === c) {
        const t = this.host.traffic;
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
      const path = this.host.drawPath(agentId[i] ?? 0, drawEdge[i] ?? 0);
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
            ? groundAt(this.host.city, x, y)
            : Number.isNaN(z0)
              ? z1
              : z0
          : z0 + (z1 - z0) * f;
      if (!Number.isNaN(drawn.heading)) {
        agentHeading[i] = drawn.heading;
      } else if (span > 0) {
        agentHeading[i] = path.heading[k] ?? 0;
      }
    }

    // Cars parked at the kerb, nobody in them (or someone walking to them).
    const parkedZ =
      this.parkedZ ??
      Float32Array.from({ length: p.count }, (_, i) =>
        surfaceAt(this.host.city, p.street[i] ?? 0, p.t[i] ?? 0, p.x[i] ?? 0, p.y[i] ?? 0),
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
      parkedPerEdge[e] = Math.min(this.host.parking.takenOn[e] ?? 0, 0xffff);
    }
    const edgeLoad = previous?.edgeLoad ?? new Float32Array(net.edgeCount);
    for (let e = 0; e < net.edgeCount; e++) {
      if (this.host.closed[e] === 1) {
        edgeLoad[e] = -1;
        continue;
      }
      const forward = (this.host.load[2 * e] ?? 0) / Math.max(net.capacity[2 * e] ?? 1, 1);
      const backward = (this.host.load[2 * e + 1] ?? 0) / Math.max(net.capacity[2 * e + 1] ?? 1, 1);
      edgeLoad[e] = Math.min(Math.max(forward, backward), 1);
    }
    const cells = zones.cols * zones.cols;
    const transit = this.host.transit.transitView();
    const demandOut = previous?.demandOut ?? new Float32Array(cells);
    const demandIn = previous?.demandIn ?? new Float32Array(cells);
    // Trips per game hour: the decayed count over its mean lifetime.
    const perHour = 1 / (DEMAND_HALF_LIFE_HOURS / Math.LN2);
    for (let z = 0; z < zones.count; z++) {
      const cell = zones.cell[z] ?? 0;
      demandOut[cell] = (this.host.demandOut[z] ?? 0) * perHour;
      demandIn[cell] = (this.host.demandIn[z] ?? 0) * perHour;
    }
    return {
      tick: this.host.tickNow,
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
      counts: this.host.counts(),
      ...fleet,
      transit,
      stopWaiting: this.host.transit.waiting(previous?.stopWaiting),
      ...this.host.transit.fleetOutput(),
      stopGaveUp: this.host.transit.stopGaveUp(),
      lineLedgers: this.host.transit.lineLedgers(),
      economy: this.host.transit.economy(),
      notices: this.host.transit.drainNotices(),
    };
  }

  /**
   * Where a vehicle `along` metres into directed edge d's lane is drawn (see
   * StreetLanes.place), on the street surface. Buses use it.
   */
  placeVehicle(
    from: number,
    leave: number,
    d: number,
    enter: number,
    exit: number,
    along: number,
    axles = 0,
    through?: Connector,
  ): VehiclePlace {
    const place = this.host.network.lanes.place(from, leave, d, enter, exit, along, axles, through);
    return { x: place.x, y: place.y, z: this.laneZ(place), heading: place.heading };
  }

  /**
   * Puts where citizen c's car is drawn (x, y, z, heading) in carMemo, after
   * what placeCar reads. A car standing still reads the same each frame, so
   * it is placed again only when one of those has changed.
   */
  private drawCar(c: number): void {
    const ctz = this.host.citizens;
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
  placeCar(c: number): LanePlace {
    const ctz = this.host.citizens;
    const park = ctz.park[c] ?? 0;
    if (park > 0) {
      // Part way between its lane and the kerb, facing along the path it takes (as placeShift does).
      const lanes = this.host.network.lanes;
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
        const span = goal - (this.host.parking.along[(ctz.space[c] ?? 0) - 1] ?? 0);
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
  placeRanked(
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
    const lanes = this.host.network.lanes;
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
  laneZ(place: LanePlace): number {
    return surfaceAt(this.host.city, place.edge, place.t, place.x, place.y);
  }

  /** Where someone waiting at a stop stands: on the pavement by it, the crowd along the kerb. */
  private waitingPlace(c: number): WaitPlace | undefined {
    const net = this.host.network;
    const stop = this.host.transit.stopById(this.host.citizens.stop[c] ?? -1);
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
    const { kind, flags } = this.host.city.edges;
    const centre = pavementCentreOf(kind[stop.edge] ?? 0, flags[stop.edge] ?? 0);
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
    const ctz = this.host.citizens;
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
      const net = this.host.network;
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
}
