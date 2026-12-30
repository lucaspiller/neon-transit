import { SECONDS_PER_TICK } from '@neon-transit/core';
import type { Body, Crossings } from './crossings.ts';
import type { Connector, StreetLanes } from './lanes.ts';
import { Standing, Turn } from './lanes.ts';
import type { RoadNetwork } from './network.ts';
import type { DriveStyle } from './tuning.ts';
import {
  BUS_DRIVE,
  CAR_DRIVE,
  COURTESY_BRAKE,
  COURTESY_REACH,
  INDICATE_REACH,
  JUNCTION_LOOK,
  JUNCTION_ROOM,
  LANE_CHANGE_GAP,
  LANE_CHANGE_LOOK,
  LANE_CHANGE_MIN,
  LANE_CHANGE_SAFE,
  LANE_CHANGE_TIGHT_GAP,
  LANE_CHANGE_TIME,
  LANE_CHANGE_URGENT,
  OVERTAKE_REACH,
  STOPPED_SPEED,
  STUCK_PUSH,
  TRAM_DRIVE,
  WRONG_LANE_WAIT,
  ZEBRA_PATIENCE,
  JAM_DETOUR,
  DETOUR_STRETCH,
  DETOUR_EXTRA,
  GIVE_WAY_GAP,
} from './tuning.ts';

/**
 * Traffic: every car, bus and tram on the streets in real lane queues.
 *
 * Each tick the sim and the bus network add every vehicle on a street with
 * where it is and where it goes next (`spec`, then `add`). `index` sorts
 * them into their lanes, front first; `run` moves each one with the
 * Intelligent Driver Model behind whatever is ahead of it: the vehicle in
 * front, a stop line it must wait at, or the back of the queue in the lane
 * it turns into. Everyone moves from where everyone was at the start of
 * the tick, so the order they're moved in changes nothing but who gets the
 * last bit of room through a junction. The owners then read back where
 * each vehicle got to (the `out` arrays) and do their own bookkeeping.
 *
 * Positions are as lanes.ts has them: a directed edge, metres into its
 * lane (`along`, negative while on the connector through the junction in
 * from `from`), and a lane by rank, 0 the inside one. A vehicle changing
 * lanes is in both lanes until it's over (`shift` from 0 to 1). A vehicle
 * through a junction but with its back still in it is also listed at the
 * end of the lane it left, so whoever follows it there keeps their distance.
 *
 * Nothing here is saved: it is all rebuilt each tick from the vehicles.
 */

export const VehicleKind = { car: 0, bus: 1, tram: 2 } as const;
/** Who goes first at a junction, by VehicleKind: trams, then buses, then cars. */
const PRIORITY: readonly number[] = [0, 1, 2];
const NO_BODY: Body = { front: 0, back: 0 };

/** What held a vehicle back (Traffic.outHeld). */
export const Held = {
  free: 0,
  following: 1,
  wrongLane: 2,
  walkers: 3,
  noRoom: 4,
  stop: 5,
  giveWay: 6,
} as const;
/** Seconds to spare after someone is through a meeting point before another gets there. */
const CONFLICT_MARGIN = 0.4;
/** Metres a car waiting for a meeting point keeps its front short of it. */
const CONFLICT_ROOM = 0.5;

/** Seconds to cover `dist` metres from `v` m/s, speeding up at `accel` to at most `top`. */
function eta(dist: number, v: number, top: number, accel: number): number {
  if (dist <= 0) {
    return 0;
  }
  const vmax = Math.max(top, v, 0.1);
  const tUp = (vmax - v) / accel;
  const dUp = v * tUp + 0.5 * accel * tUp * tUp;
  if (dUp >= dist) {
    return (-v + Math.sqrt(v * v + 2 * accel * dist)) / accel;
  }
  return tUp + (dist - dUp) / vmax;
}
const STYLES: readonly DriveStyle[] = [CAR_DRIVE, BUS_DRIVE, TRAM_DRIVE];
/** Every lane, as a mask of ranks. */
const ALL = -1;
/** No lane: a tram on its own track. As a next lane: pick one. */
export const NO_LANE = -2;
export const PICK_LANE = -1;
/** Metres always kept to the vehicle ahead, whatever the model says. */
const MIN_SPACING = 0.3;
/** Within this of a stop with almost no speed, a vehicle is at it. */
const STOP_SNAP = 0.3;
/** m/s a vehicle rolls the last of STOP_SNAP at. */
const STOP_CREEP = 1;
/** Discretionary lane changes (overtaking, a faster lane) are weighed every this many ticks per vehicle. */
const CHOOSE_EVERY = 10;
/** A street shorter than this, metres, has no room to move over on: drivers pick their lane for it on the one before. */
export const SHORT_STREET = 3 * LANE_CHANGE_MIN;
/** At most this many streets past the next are looked at for the lane to be in (VehicleSpec.after). */
export const MAX_AHEAD = 6;
/** Seconds of the speed of a car coming up behind that one pulling out from the kerb wants clear. */
const PULL_OUT_LOOK = 2.5;
const DT = SECONDS_PER_TICK;

/** What the owner tells traffic about a vehicle when adding it (see Traffic.spec). */
export interface VehicleSpec {
  /** Who it is: a citizen, or -1 - a bus slot. */
  owner: number;
  /** The zone it drives to, for weighing a way round a jam (see Traffic.useRoutes); -1 for none. */
  dest: number;
  kind: number;
  edge: number;
  along: number;
  speed: number;
  /** Rank, or -1 to pick one; NO_LANE on a tram's own track. */
  lane: number;
  laneTo: number;
  shift: number;
  from: number;
  fromLane: number;
  body: Body;
  /** Top speed of the vehicle itself, m/s (the street's limit applies too). */
  top: number;
  /** The directed edge after this one, -1 at the end. */
  next: number;
  /**
   * The directed edges after `next`, as far as the route goes through
   * streets too short to move over on (SHORT_STREET), and one more: the
   * lane it needs at the end of those is picked before them.
   */
  after: Int32Array;
  afterCount: number;
  /** The lane it turns into on `next`: PICK_LANE, a rank, or NO_LANE. */
  nextLane: number;
  /** For vehicles that keep to set lanes (trams): metres of the connector onto `next`, and of the one it came in on. */
  connector: number;
  fromConnector: number;
  /** Ranks it may leave this edge by, as a bit mask (0: those the lane links allow). */
  mask: number;
  /** Ranks it would like to be in on `next` (0: those that lead on to `next2`). */
  nextMask: number;
  /** Metres into the lane it must stop at (a bus stop), Infinity for none. */
  stop: number;
  /** Seconds it has been held up. */
  waited: number;
  /** May take another turn when stuck in the wrong lane. */
  reroute: boolean;
  /** Keeps to the kerb lane when it can (buses). */
  keepRight: boolean;
  /** Never changes lanes (trams). */
  fixed: boolean;
}

export class Traffic {
  private readonly net: RoadNetwork;
  private readonly lanes: StreetLanes;
  private readonly crossings: Crossings;
  /** Fill in, then add(). */
  readonly spec: VehicleSpec = {
    owner: 0,
    kind: 0,
    edge: 0,
    along: 0,
    speed: 0,
    lane: -1,
    laneTo: -1,
    shift: 0,
    from: -1,
    fromLane: 0,
    body: { front: 0, back: 0 },
    top: Infinity,
    next: -1,
    dest: -1,
    after: new Int32Array(MAX_AHEAD),
    afterCount: 0,
    nextLane: PICK_LANE,
    connector: 0,
    fromConnector: 0,
    mask: 0,
    nextMask: 0,
    stop: Infinity,
    waited: 0,
    reroute: false,
    keepRight: false,
    fixed: false,
  };

  /** Vehicles this tick. */
  count = 0;
  private capacity = 0;
  owner = new Int32Array(0);
  private kind = new Uint8Array(0);
  private edge = new Int32Array(0);
  private along = new Float64Array(0);
  private speed = new Float64Array(0);
  private lane = new Int8Array(0);
  private laneTo = new Int8Array(0);
  private shift = new Float64Array(0);
  private from = new Int32Array(0);
  private fromLane = new Int8Array(0);
  private front = new Float64Array(0);
  private back = new Float64Array(0);
  private top = new Float64Array(0);
  private next = new Int32Array(0);
  private nextLane = new Int8Array(0);
  private connector = new Float64Array(0);
  private fromConnector = new Float64Array(0);
  private mask = new Int32Array(0);
  private nextMask = new Int32Array(0);
  private stop = new Float64Array(0);
  private waited = new Float64Array(0);
  /** Each slot's body, as added (front and back are also in their own arrays). */
  private bodyOf: Body[] = [];
  private flags = new Uint8Array(0);
  private dest = new Int32Array(0);
  /** VehicleSpec.after per slot, MAX_AHEAD each, and how many. */
  private afters = new Int32Array(0);
  private afterCount = new Uint8Array(0);
  private driveTime: Float32Array = new Float32Array(0);
  private driveFrom: Float32Array = new Float32Array(0);
  /** -1 or 1: the way it needs to move over (rank down or up), 0 for not. */
  private want = new Int8Array(0);

  /** Vehicles in no lane this tick (trams on their own track). */
  private readonly loose: number[] = [];
  /** Every tram this tick, on its own track or in a lane: one on its own track follows whichever is ahead. */
  private readonly trams: number[] = [];
  /** Per node this tick: the vehicles in its junction on a lane's connector, for their conflict points. */
  private readonly inJunction: (number[] | undefined)[] = [];
  /** The nodes whose inJunction lists have anyone in them this tick, so only those are emptied. */
  private readonly junctionsUsed: number[] = [];

  /** Where each vehicle ended the tick: the owner copies these back. */
  outEdge = new Int32Array(0);
  outAlong = new Float64Array(0);
  outSpeed = new Float64Array(0);
  outLane = new Int8Array(0);
  outLaneTo = new Int8Array(0);
  outShift = new Float64Array(0);
  outFrom = new Int32Array(0);
  outFromLane = new Int8Array(0);
  /** m/s², for brake lights. */
  outAccel = new Float64Array(0);
  /** Turn: 1 left, -1 right, 0 off. */
  outIndicator = new Int8Array(0);
  /** What held it back most this tick (Held), for stats and tests. */
  outHeld = new Uint8Array(0);

  /** Per lane key this tick: where cars waiting at the kerb beside it are let out from, their back less a gap (keepAt). */
  private readonly kept = new Map<number, number[]>();
  /** The same, of buses and trams crossing to or from their yard, which drivers brake hard for. */
  private readonly keptHard = new Map<number, number[]>();
  /** Per directed edge: stretches of its own tram track kept clear, start and end pairs (see keepTrack). */
  private readonly keptTrack = new Map<number, number[]>();
  /** Per lane key: where its entries start (CSR), front first. */
  private readonly laneStart: Int32Array;
  private laneFill: Int32Array;
  /** Lanes with anyone in them this tick. */
  private touched: Int32Array;
  private touchedCount = 0;
  private entrySlot = new Int32Array(0);
  private entryPos = new Float64Array(0);
  private entryGhost = new Uint8Array(0);
  /** Per vehicle: its entry in its lane, and in the lane it's moving to (-1 when not). */
  private slotEntry = new Int32Array(0);
  private slotEntry2 = new Int32Array(0);
  /** Per lane key: metres of it taken by vehicles in it or let in this tick. */
  private used: Float64Array;
  /** Per lane key: the tick `used` is for (older is none). */
  private usedTick: Int32Array;
  /** Per lane key: metres taken by vehicles going into it through the junction this tick. */
  private entering: Float64Array;
  private enteringTick: Int32Array;
  /** Per lane key: the last tick a vehicle beside it needed to move into it. */
  private wantInto: Int32Array;
  /** Per lane key: a lane change into it started this tick, at this many metres. */
  private claimTick: Int32Array;
  private claimPos: Float64Array;
  /** Per lane key: the tick someone last came onto it (through a junction or from the kerb). */
  private enteredTick: Int32Array;
  private tick = 0;

  constructor(net: RoadNetwork, crossings: Crossings) {
    this.net = net;
    this.lanes = net.lanes;
    this.crossings = crossings;
    const n = this.lanes.laneCount;
    this.laneStart = new Int32Array(n + 1);
    this.laneFill = new Int32Array(n);
    this.touched = new Int32Array(n);
    this.used = new Float64Array(n);
    this.usedTick = new Int32Array(n).fill(-1);
    this.entering = new Float64Array(n);
    this.enteringTick = new Int32Array(n).fill(-1);
    this.wantInto = new Int32Array(n).fill(-1);
    this.claimTick = new Int32Array(n).fill(-1);
    this.claimPos = new Float64Array(n);
    this.enteredTick = new Int32Array(n).fill(-1);
  }

  /** Starts a tick: no vehicles. */
  begin(tick: number): void {
    this.tick = tick;
    this.count = 0;
    this.kept.clear();
    this.keptHard.clear();
    this.keptTrack.clear();
  }

  /**
   * Before run(): a car waiting at the kerb beside lane `rank` of d, `along`
   * metres in, to pull out. Whoever comes up behind it in that lane stops
   * short and lets it out (see pullOutAt), unless too close to stop.
   */
  keepAt(d: number, rank: number, along: number, body: Body, firm = false): void {
    const key = this.lanes.key(d, rank);
    const kept = firm ? this.keptHard : this.kept;
    const list = kept.get(key);
    const back = along - body.back - CAR_DRIVE.gap;
    // Firm: where it starts and ends, so that a car already inside stops too (see keptInside).
    const entry = firm ? [back, along + body.front] : [back];
    if (list === undefined) {
      kept.set(key, entry);
    } else {
      list.push(...entry);
    }
  }

  /**
   * Before run(): a stretch of d's own tram track, round `along`, kept clear
   * while a bus or tram crosses to or from its yard there (as keepAt does
   * for lanes). A tram coming up stops short of it; one already in it goes on.
   */
  keepTrack(d: number, along: number, body: Body): void {
    const list = this.keptTrack.get(d) ?? [];
    list.push(along - body.back - CAR_DRIVE.gap, along + body.front);
    this.keptTrack.set(d, list);
  }

  /** The nearest place a car at the kerb is let out from (keepAt) ahead of a front `head` metres into lane key, Infinity for none. */
  private keptAhead(key: number, head: number, firm = false): number {
    const list = (firm ? this.keptHard : this.kept).get(key);
    let best = Infinity;
    if (list !== undefined) {
      for (let i = 0; i < list.length; i += firm ? 2 : 1) {
        const at = list[i] ?? Infinity;
        if (at >= head && at < best) {
          best = at;
        }
      }
    }
    return best;
  }

  /** Whether a front `head` metres into lane key is already inside a firmly kept stretch (keepAt). */
  private keptInside(key: number, head: number): boolean {
    const list = this.keptHard.get(key);
    if (list !== undefined) {
      for (let i = 0; i + 1 < list.length; i += 2) {
        if (head > (list[i] ?? 0) && head <= (list[i + 1] ?? 0)) {
          return true;
        }
      }
    }
    return false;
  }

  /** Adds the vehicle in `spec`; returns its slot for this tick. */
  add(): number {
    const p = this.spec;
    const s = this.count++;
    if (s >= this.capacity) {
      this.grow(Math.max(256, this.capacity * 2));
    }
    const lanes = this.lanes;
    const d = p.edge;
    this.owner[s] = p.owner;
    this.kind[s] = p.kind;
    this.edge[s] = d;
    this.along[s] = p.along;
    this.speed[s] = p.speed;
    this.from[s] = p.from;
    this.fromLane[s] = p.fromLane;
    this.bodyOf[s] = p.body;
    this.front[s] = p.body.front;
    this.back[s] = p.body.back;
    this.top[s] = p.top;
    this.next[s] = p.next;
    this.nextLane[s] = p.nextLane;
    this.connector[s] = p.connector;
    this.fromConnector[s] = p.fromConnector;
    let mask: number;
    let want: number;
    if (p.fixed || p.next < 0) {
      mask = ALL;
      want = p.nextMask !== 0 ? p.nextMask : ALL;
    } else if (p.mask !== 0 && p.nextMask !== 0) {
      mask = p.mask;
      want = p.nextMask;
    } else {
      const found = this.routeMasks(d, p.next, p.after, p.afterCount);
      mask = p.mask !== 0 ? p.mask : found;
      want = p.nextMask !== 0 ? p.nextMask : this.routeWant;
    }
    if (mask === 0) {
      // No lane links onto next (a bus line's turn Road Lab has none for): any lane goes.
      mask = ALL;
    }
    this.mask[s] = mask;
    this.nextMask[s] = want;
    this.stop[s] = p.stop;
    this.waited[s] = p.waited;
    this.dest[s] = p.dest;
    this.afterCount[s] = p.fixed ? 0 : p.afterCount;
    for (let k = 0; k < p.afterCount; k++) {
      this.afters[s * MAX_AHEAD + k] = p.after[k] ?? -1;
    }
    this.flags[s] = (p.reroute ? 1 : 0) | (p.keepRight ? 2 : 0) | (p.fixed ? 4 : 0);
    let lane = p.lane;
    let laneTo = p.laneTo;
    const count = lanes.lanes(d);
    if (lane !== NO_LANE && (lane < 0 || lane >= count)) {
      // Not placed yet (a fresh trip or an old save): the lane nearest the kerb it may leave by.
      lane = count - 1;
      while (lane > 0 && (mask & (1 << lane)) === 0) {
        lane--;
      }
      laneTo = lane;
    }
    if (count === 0) {
      lane = NO_LANE;
    }
    if (lane === NO_LANE || laneTo < 0 || laneTo >= count) {
      laneTo = lane;
    }
    this.lane[s] = lane;
    this.laneTo[s] = laneTo;
    this.shift[s] = laneTo === lane ? 0 : p.shift;
    this.want[s] = 0;
    return s;
  }

  /** What routeMasks found for the lanes to be in on next. */
  routeWant: number = ALL;

  /**
   * The lanes of d to be in for going on to next and then `after`; the
   * lanes to be in on next go in routeWant. Depends only on the way ahead,
   * so an owner can keep it until that changes (spec.mask and nextMask).
   */
  routeMasks(d: number, next: number, after: ArrayLike<number>, afterCount: number): number {
    // The lanes to be in on each street ahead, from the last back: on a
    // street too short to move over on, those that lead into the right lane of the next.
    let want = ALL;
    for (let k = afterCount - 1; k >= 0; k--) {
      const a = k > 0 ? (after[k - 1] ?? -1) : next;
      const b = after[k] ?? -1;
      const leave = this.leaveMask(a, b);
      const through = this.throughMask(a, b, leave, want);
      want = through !== 0 ? through : leave;
    }
    this.routeWant = want;
    let mask = this.leaveMask(d, next);
    if (mask === 0) {
      mask = ALL;
    }
    if (want !== ALL && this.lanes.laneLength(next) < SHORT_STREET) {
      // Too short a street next to move over on: be in a lane for what comes after it already.
      const through = this.throughMask(d, next, mask, want);
      if (through !== 0) {
        mask = through;
      }
    }
    return mask;
  }

  /** Sorts the vehicles added into their lanes. Call once, after every add. */
  index(): void {
    const lanes = this.lanes;
    const n = this.count;
    const start = this.laneStart;
    // Clear what the last tick touched.
    for (let k = 0; k < this.touchedCount; k++) {
      const key = this.touched[k] ?? 0;
      start[key] = 0;
      this.laneFill[key] = 0;
    }
    this.touchedCount = 0;
    let entries = 0;
    const touch = (key: number): void => {
      if ((start[key] ?? 0) === 0) {
        this.touched[this.touchedCount++] = key;
      }
      start[key] = (start[key] ?? 0) + 1;
      entries++;
    };
    for (let s = 0; s < n; s++) {
      const lane = this.lane[s] ?? -1;
      if (lane < 0) {
        // A tram gone onto its own track still stands in the lane it left, back to its tail.
        if (this.ghosted(s)) {
          touch(lanes.key(this.from[s] ?? 0, this.fromLane[s] ?? 0));
        }
        continue;
      }
      const d = this.edge[s] ?? 0;
      touch(lanes.key(d, lane));
      const to = this.laneTo[s] ?? lane;
      if (to !== lane) {
        touch(lanes.key(d, to));
      }
      if (this.ghosted(s)) {
        touch(lanes.key(this.from[s] ?? 0, this.fromLane[s] ?? 0));
      }
    }
    if (this.entrySlot.length < entries) {
      const size = Math.ceil(entries * 1.5);
      this.entrySlot = new Int32Array(size);
      this.entryPos = new Float64Array(size);
      this.entryGhost = new Uint8Array(size);
    }
    // Counts into starts, lane by lane in key order so lists sit in that order.
    const keys = this.touched.subarray(0, this.touchedCount);
    let at = 0;
    for (const key of keys) {
      const c = start[key] ?? 0;
      start[key] = at;
      this.laneFill[key] = at;
      at += c;
    }
    const place = (key: number, s: number, pos: number, ghost: number): void => {
      const e = this.laneFill[key] ?? 0;
      this.laneFill[key] = e + 1;
      this.entrySlot[e] = s;
      this.entryPos[e] = pos;
      this.entryGhost[e] = ghost;
    };
    for (let s = 0; s < n; s++) {
      const lane = this.lane[s] ?? -1;
      if (lane < 0) {
        if (this.ghosted(s)) {
          const from = this.from[s] ?? 0;
          const pos = lanes.laneLength(from) + this.connFrom(s) + (this.along[s] ?? 0);
          place(lanes.key(from, this.fromLane[s] ?? 0), s, pos, 1);
        }
        continue;
      }
      const d = this.edge[s] ?? 0;
      const x = this.along[s] ?? 0;
      place(lanes.key(d, lane), s, x, 0);
      const to = this.laneTo[s] ?? lane;
      if (to !== lane) {
        place(lanes.key(d, to), s, x, 0);
      }
      if (this.ghosted(s)) {
        const from = this.from[s] ?? 0;
        const leave = this.fromLane[s] ?? 0;
        const pos = lanes.laneLength(from) + this.connFrom(s) + x;
        place(lanes.key(from, leave), s, pos, 1);
      }
    }
    // Front first in each lane (insertion sort: lanes are short), then who is where.
    this.slotEntry2.fill(-1, 0, n);
    // Off the lanes (trams on their own track): checked separately for giving way.
    this.loose.length = 0;
    this.trams.length = 0;
    for (const node of this.junctionsUsed) {
      const list = this.inJunction[node];
      if (list !== undefined) {
        list.length = 0;
      }
    }
    this.junctionsUsed.length = 0;
    for (let s = 0; s < n; s++) {
      if ((this.kind[s] ?? 0) === VehicleKind.tram) {
        this.trams.push(s);
      }
      if ((this.lane[s] ?? -1) === NO_LANE) {
        this.loose.push(s);
      } else if (this.pathOf(s) !== null) {
        const node = this.net.head[this.from[s] ?? 0] ?? 0;
        let list = this.inJunction[node];
        if (list === undefined) {
          list = [];
          this.inJunction[node] = list;
        }
        if (list.length === 0) {
          this.junctionsUsed.push(node);
        }
        list.push(s);
      }
    }
    for (const key of keys) {
      const a = start[key] ?? 0;
      const b = this.laneFill[key] ?? a;
      for (let i = a + 1; i < b; i++) {
        const slot = this.entrySlot[i] ?? 0;
        const pos = this.entryPos[i] ?? 0;
        const ghost = this.entryGhost[i] ?? 0;
        let j = i - 1;
        while (
          j >= a &&
          ((this.entryPos[j] ?? 0) < pos ||
            ((this.entryPos[j] ?? 0) === pos && (this.entrySlot[j] ?? 0) > slot))
        ) {
          this.entrySlot[j + 1] = this.entrySlot[j] ?? 0;
          this.entryPos[j + 1] = this.entryPos[j] ?? 0;
          this.entryGhost[j + 1] = this.entryGhost[j] ?? 0;
          j--;
        }
        this.entrySlot[j + 1] = slot;
        this.entryPos[j + 1] = pos;
        this.entryGhost[j + 1] = ghost;
      }
      let used = 0;
      for (let i = a; i < b; i++) {
        if (this.entryGhost[i] === 1) {
          continue;
        }
        const slot = this.entrySlot[i] ?? 0;
        const style = STYLES[this.kind[slot] ?? 0] ?? CAR_DRIVE;
        used += (this.front[slot] ?? 0) + (this.back[slot] ?? 0) + style.gap;
        if (this.lane[slot] === key - lanes.key(this.edge[slot] ?? 0, 0)) {
          this.slotEntry[slot] = i;
        } else {
          this.slotEntry2[slot] = i;
        }
      }
      this.setUsed(key, used);
    }
    // Who must move over before the end of their street, for the drivers beside them.
    for (let s = 0; s < n; s++) {
      const lane = this.lane[s] ?? -1;
      if (lane < 0 || this.laneTo[s] !== lane || (this.flags[s] ?? 0) & 4) {
        continue;
      }
      const mask = this.mask[s] ?? ALL;
      if ((mask & (1 << lane)) !== 0) {
        continue;
      }
      const d = this.edge[s] ?? 0;
      const gate = Math.max(0, this.lanes.laneLength(d) - (this.front[s] ?? 0));
      if (gate - LANE_CHANGE_MIN - (this.along[s] ?? 0) > LANE_CHANGE_LOOK) {
        continue;
      }
      const way = this.towards(mask, lane, lanes.lanes(d));
      if (way !== 0) {
        this.want[s] = way;
        const key = lanes.key(d, lane + way);
        this.wantInto[key] = this.tick;
      }
    }
  }

  /** Moves every vehicle one tick (see the class comment); the results go into the `out` arrays. */
  run(): void {
    const n = this.count;
    const first = n > 0 ? (this.tick * 7919) % n : 0;
    for (let i = 0; i < n; i++) {
      this.step(first + i < n ? first + i : first + i - n);
    }
  }

  /** The ranks of d that lead onto n, as a bit mask. */
  leaves(d: number, n: number): number {
    return this.leaveMask(d, n);
  }

  /** Metres of lane rank `rank` of d taken this tick. */
  usedIn(d: number, rank: number): number {
    return this.usedOf(this.lanes.key(d, rank));
  }

  /**
   * Whether a vehicle `length` metres long (gap included) can start into
   * lane `rank` of d from the kerb; if so the room is taken.
   */
  takeRoom(d: number, rank: number, length: number): boolean {
    const key = this.lanes.key(d, rank);
    const used = this.usedOf(key);
    if (used > 0 && used + length > this.lanes.laneLength(d)) {
      return false;
    }
    this.setUsed(key, used + length);
    return true;
  }

  /**
   * Whether a vehicle with `body` can pull out from the kerb at the start of
   * lane `rank` of d: nothing in the lane behind where it would be, nor
   * coming onto it this tick, and room ahead. If so the spot is taken.
   */
  /**
   * Holds room at the start of lane `rank` of d for a driver waiting at
   * the kerb to pull out there: drivers coming through the junction treat
   * it as taken, so a gap opens. Call between begin and run.
   */
  keepFor(d: number, rank: number, body: Body): void {
    const key = this.lanes.key(d, rank);
    this.entering[key] = this.enteringOf(key) + body.front + body.back + CAR_DRIVE.gap;
    this.enteringTick[key] = this.tick;
  }

  pullOut(d: number, rank: number, body: Body): boolean {
    const key = this.lanes.key(d, rank);
    if (this.enteredTick[key] === this.tick) {
      return false;
    }
    if (this.isTouched(key)) {
      const last = this.endOf(key) - 1;
      const l = this.entrySlot[last] ?? 0;
      const tail = (this.entryPos[last] ?? 0) - (this.back[l] ?? 0);
      if (tail < body.front + CAR_DRIVE.gap + JUNCTION_ROOM) {
        return false;
      }
    }
    this.enteredTick[key] = this.tick;
    return true;
  }

  /**
   * After run(): whether nobody but slot `skip` takes up any of lane `rank` of
   * d from `lo` to `hi` metres in, or is coming up on it from behind with less
   * than PULL_OUT_LOOK seconds of its speed to spare.
   */
  laneClear(d: number, rank: number, lo: number, hi: number, skip: number): boolean {
    const key = this.lanes.key(d, rank);
    if (!this.isTouched(key)) {
      return true;
    }
    for (let k = this.laneStart[key] ?? 0; k < this.endOf(key); k++) {
      const l = this.entrySlot[k] ?? 0;
      const pos = this.entryPos[k] ?? 0;
      const ahead =
        pos + (this.front[l] ?? 0) + (pos < lo ? (this.speed[l] ?? 0) * PULL_OUT_LOOK : 0);
      if (l !== skip && ahead > lo && pos - (this.back[l] ?? 0) < hi) {
        return false;
      }
    }
    return true;
  }

  /**
   * After run(): whether a car standing at the kerb `along` metres into lane
   * `rank` of d, beside it, has room to pull out into it: clear of the car
   * ahead, and of the one behind with PULL_OUT_LOOK seconds of its speed to spare.
   */
  pullOutAt(d: number, rank: number, along: number, body: Body): boolean {
    const key = this.lanes.key(d, rank);
    if (!this.isTouched(key)) {
      return true;
    }
    const gap = CAR_DRIVE.gap;
    for (let k = this.laneStart[key] ?? 0; k < this.endOf(key); k++) {
      const l = this.entrySlot[k] ?? 0;
      const pos = this.entryPos[k] ?? 0;
      if (pos >= along) {
        if (pos - (this.back[l] ?? 0) < along + body.front + gap) {
          return false;
        }
      } else if (
        pos + (this.front[l] ?? 0) + (this.speed[l] ?? 0) * PULL_OUT_LOOK + gap >
        along - body.back
      ) {
        return false;
      }
    }
    return true;
  }

  private usedOf(key: number): number {
    return this.usedTick[key] === this.tick ? (this.used[key] ?? 0) : 0;
  }

  private setUsed(key: number, metres: number): void {
    this.usedTick[key] = this.tick;
    this.used[key] = metres;
  }

  // --- One vehicle ---

  private step(s: number): void {
    const lanes = this.lanes;
    const net = this.net;
    const x = this.crossings;
    const style = STYLES[this.kind[s] ?? 0] ?? CAR_DRIVE;
    const d = this.edge[s] ?? 0;
    const along = this.along[s] ?? 0;
    const v = this.speed[s] ?? 0;
    const front = this.front[s] ?? 0;
    const back = this.back[s] ?? 0;
    const body = this.bodyOf[s] ?? NO_BODY;
    const from = this.from[s] ?? -1;
    const flags = this.flags[s] ?? 0;
    const fixed = (flags & 4) !== 0;
    let rank = this.lane[s] ?? NO_LANE;
    let to = this.laneTo[s] ?? rank;
    let shift = this.shift[s] ?? 0;
    let next = this.next[s] ?? -1;
    const length = lanes.laneLength(d);
    const gate = Math.max(0, length - front);
    const mask = this.mask[s] ?? ALL;
    const count = lanes.lanes(d);
    if (
      v === 0 &&
      rank >= 0 &&
      to === rank &&
      along >= 0 &&
      this.queued(s, d, rank, along, front, gate, style, fixed, mask, count)
    ) {
      return;
    }

    // How fast it would go with the road to itself: the street, its own top, round corners.
    // On its own track (rank NO_LANE) a tram keeps its own speed.
    let v0 =
      rank === NO_LANE
        ? (this.top[s] ?? 0)
        : Math.min(this.top[s] ?? Infinity, net.carSpeed[d] ?? 0);
    let crossAt = Infinity;
    let crossP = 0;
    if (along < 0 && from >= 0 && !fixed && rank >= 0) {
      const connector = lanes.connectorByRank(from, this.fromLane[s] ?? 0, d, rank);
      v0 = Math.min(v0, connector.speed);
      // Someone in the junction where its way crosses theirs first: waits short of it.
      const own = this.pathOf(s);
      if (own !== null) {
        crossP = own.p;
        crossAt = this.blockedOn(s, net.head[from] ?? 0, connector, own.p);
      }
    }
    const leaveRank = to;
    let allowed = fixed || rank < 0 || (mask & (1 << leaveRank)) !== 0;
    // In the wrong lane with no room left to move over (or stuck waiting to for long
    // enough): any turn this lane allows, finding a new way on from there.
    const tooLate = along + LANE_CHANGE_MIN > gate + 1;
    if (
      !allowed &&
      next >= 0 &&
      (flags & 1) !== 0 &&
      (tooLate ||
        ((this.waited[s] ?? 0) >= WRONG_LANE_WAIT &&
          v < STOPPED_SPEED &&
          along >= gate - LANE_CHANGE_MIN - 1))
    ) {
      const other = this.otherTurn(d, leaveRank);
      if (other >= 0) {
        next = other;
        this.next[s] = other;
        this.nextMask[s] = ALL;
        this.afterCount[s] = 0;
        allowed = true;
      } else if ((this.waited[s] ?? 0) >= 2 * WRONG_LANE_WAIT) {
        // A lane that leads nowhere (it should never be): squeeze into the nearest that does.
        allowed = true;
      }
    }
    if (
      !allowed &&
      next >= 0 &&
      (flags & 1) === 0 &&
      (this.waited[s] ?? 0) >= WRONG_LANE_WAIT &&
      v < STOPPED_SPEED &&
      along >= gate - LANE_CHANGE_MIN - 1
    ) {
      // Can't take another way (a bus on its line), and no one lets it over: it squeezes across.
      allowed = true;
    }
    const dist = gate - along;
    const firm = (this.waited[s] ?? 0) >= ZEBRA_PATIENCE;
    const look = (v * v) / (2 * style.brake) + JUNCTION_LOOK;
    let enter: number = NO_LANE;
    let conn = 0;
    const nearJunction = next >= 0 && allowed && dist <= look;
    if (
      nearJunction &&
      (flags & 1) !== 0 &&
      rank >= 0 &&
      v < STOPPED_SPEED &&
      (this.waited[s] ?? 0) >= JAM_DETOUR &&
      !this.roomFor(s, next, this.enterRank(s, d, leaveRank, next))
    ) {
      // Held a while for room on the way it wants: any other way its lane goes that has room, finding a new way on from there.
      const other = this.detour(s, d, leaveRank, next);
      if (other >= 0) {
        next = other;
        this.next[s] = other;
        this.nextMask[s] = ALL;
        this.afterCount[s] = 0;
      }
    }
    if (nearJunction) {
      enter = this.enterRank(s, d, leaveRank, next);
      conn = this.connNext(s, d, leaveRank, next, enter);
      if (!fixed && rank >= 0 && enter >= 0) {
        const vt = lanes.connectorByRank(d, leaveRank, next, enter).speed;
        if (vt < v0) {
          // Slow for the corner in time, braking gently.
          v0 = Math.min(v0, Math.sqrt(vt * vt + 1.2 * style.brake * Math.max(0, dist)));
        }
      }
    }

    // Following: the vehicle ahead in its lane, and in the lane it moves to.
    let acc = freeAcc(v, v0, style);
    let limit = Infinity;
    let limitSpeed = Infinity;
    let firstOnEdge = true;
    if (rank >= 0) {
      for (let pass = 0; pass < 2; pass++) {
        if (pass === 1 && to === rank) {
          break;
        }
        const e = (pass === 0 ? this.slotEntry[s] : this.slotEntry2[s]) ?? 0;
        if (e <= (this.laneStart[lanes.key(d, pass === 0 ? rank : to)] ?? 0)) {
          continue;
        }
        const l = this.entrySlot[e - 1] ?? 0;
        const pos = this.entryPos[e - 1] ?? 0;
        const tail = pos - (this.back[l] ?? 0);
        const vl = this.speed[l] ?? 0;
        acc = Math.min(acc, idm(v, v0, tail - along - front, v - vl, style));
        if (tail - front - MIN_SPACING < limit) {
          limit = tail - front - MIN_SPACING;
          limitSpeed = vl;
        }
        if (this.entryGhost[e - 1] === 0) {
          firstOnEdge = false;
        }
      }
    }

    let insideAt = Infinity;
    if (crossAt < Infinity) {
      // As a stop line, metres along this lane: its front short of the meeting point.
      const stopHere = along + (crossAt - CONFLICT_ROOM - (crossP + front));
      // A little over it already (crept up): stops where it is.
      const room = Math.max(0, stopHere - along);
      if ((v * v) / (2 * style.hardBrake) <= room + 0.2) {
        acc = Math.min(acc, idm(v, v0, room + style.gap, v, style));
        if (stopHere < limit) {
          limit = Math.max(stopHere, along);
          limitSpeed = 0;
          insideAt = limit;
        }
      }
    }

    // Out of the same lane by another way: behind whoever went first, till their ways part.
    if (!fixed && rank >= 0) {
      let ahead: { gap: number; v: number } | null = null;
      const own = along < 0 ? this.pathOf(s) : null;
      if (own !== null) {
        ahead = this.firstOut(s, net.head[from] ?? 0, from, this.fromLane[s] ?? 0, own.path, own.p);
      } else if (along >= 0 && next >= 0 && length - along <= JUNCTION_LOOK) {
        ahead = this.firstOut(s, net.head[d] ?? 0, d, leaveRank, null, along - length);
      }
      if (ahead !== null) {
        acc = Math.min(acc, idm(v, v0, ahead.gap, v - ahead.v, style));
        if (along + ahead.gap - MIN_SPACING < limit) {
          limit = Math.max(along, along + ahead.gap - MIN_SPACING);
          limitSpeed = ahead.v;
        }
      }
    }

    if (rank === NO_LANE) {
      // On its own track: the tram ahead on the same track, this street or (its back still here) the next,
      // whether that one is on its own track too or has turned into a lane.
      for (const t of this.trams) {
        if (t === s) {
          continue;
        }
        let pos = Infinity;
        if (this.edge[t] === d && (this.along[t] ?? 0) > along) {
          pos = this.along[t] ?? 0;
        } else if (this.from[t] === d && this.edge[t] === next) {
          pos = length + (this.connector[s] ?? 0) + (this.along[t] ?? 0);
        }
        if (pos === Infinity) {
          continue;
        }
        const tail = pos - (this.back[t] ?? 0);
        const vl = this.speed[t] ?? 0;
        acc = Math.min(acc, idm(v, v0, tail - along - front, v - vl, style));
        if (tail - front - MIN_SPACING < limit) {
          limit = tail - front - MIN_SPACING;
          limitSpeed = vl;
        }
      }
      // A stretch kept clear for a yard ahead on this street: stops short of it as of a tram standing there.
      const kept = this.keptTrack.get(d) ?? [];
      for (let k = 0; k + 1 < kept.length; k += 2) {
        const start = kept[k] ?? 0;
        if (start >= along + front) {
          acc = Math.min(acc, idm(v, v0, start - along - front, v, style));
          if (start - front < limit) {
            limit = start - front;
            limitSpeed = 0;
          }
        }
      }
    }

    // Moving over: when it must before the end of the street, or when it pays.
    let want = this.want[s] ?? 0;
    if (!fixed && rank >= 0 && to === rank && along >= 0 && count > 1) {
      let target = -1;
      let brake = LANE_CHANGE_SAFE;
      let gap = LANE_CHANGE_GAP;
      if (want !== 0 && !allowed) {
        target = rank + want;
        // Pickier far back, taking tighter gaps nearer the end.
        const left = gate - LANE_CHANGE_MIN - along;
        const urgency = Math.min(Math.max(1 - left / LANE_CHANGE_LOOK, 0), 1);
        brake = LANE_CHANGE_SAFE + (LANE_CHANGE_URGENT - LANE_CHANGE_SAFE) * urgency;
        gap = LANE_CHANGE_GAP + (LANE_CHANGE_TIGHT_GAP - LANE_CHANGE_GAP) * urgency;
      } else if (allowed && (this.tick + (this.owner[s] ?? 0)) % CHOOSE_EVERY === 0) {
        target = this.better(s, d, rank, along, v, v0, mask, dist);
      }
      if (target >= 0 && target < count && along + LANE_CHANGE_MIN <= gate + 1) {
        if (this.fits(s, d, target, along, v, v0, style, brake, gap)) {
          to = target;
          shift = 0;
          want = 0;
          const key = lanes.key(d, target);
          this.claimTick[key] = this.tick;
          this.claimPos[key] = along;
          // Whoever is ahead in the new lane now counts.
          const ahead = this.aheadIn(key, along);
          if (ahead >= 0) {
            const l = this.entrySlot[ahead] ?? 0;
            const tail = (this.entryPos[ahead] ?? 0) - (this.back[l] ?? 0);
            acc = Math.min(acc, idm(v, v0, tail - along - front, v - (this.speed[l] ?? 0), style));
            if (tail - front - MIN_SPACING < limit) {
              limit = tail - front - MIN_SPACING;
              limitSpeed = this.speed[l] ?? 0;
            }
          }
        }
      }
    }

    // A stop line ahead: the junction's, a bus stop, a walker on the crossing inside the junction.
    let stopAt = Infinity;
    let why: number = Held.free;
    let hard = false;
    let go = false;
    if (next >= 0 && firstOnEdge) {
      if (!allowed) {
        // Wait where there's still room to move over.
        const wait = Math.max(0, gate - LANE_CHANGE_MIN);
        stopAt = along <= wait + STOP_SNAP ? wait : gate;
        why = Held.wrongLane;
      } else if (nearJunction) {
        const walkers =
          x.blockedIn(d, firm || x.driven(d ^ 1)) ||
          (!x.waitsInside(next, -conn - dist, body) && x.blockedOut(next, firm || x.driven(next)));
        const room = walkers ? false : this.roomFor(s, next, enter);
        const canStop = (v * v) / (3 * style.brake) <= dist + 0.1;
        if (walkers) {
          stopAt = gate;
          hard = true;
          if (firm && dist < STOP_SNAP + 0.5) {
            // Its turn: no more walkers step out in front of it, and it goes once those on are over.
            x.claim(d ^ 1);
            x.claim(next);
          }
          why = Held.walkers;
        } else if (!room && canStop) {
          stopAt = gate;
          why = Held.noRoom;
        } else if (canStop && this.mustYield(s, d, next, leaveRank, enter, along - length)) {
          stopAt = gate;
          why = Held.giveWay;
          if (firm && dist < STOP_SNAP + 0.5) {
            // Still its turn at the crossings while it gives way, or the next walker steps out meanwhile.
            x.claim(d ^ 1);
            x.claim(next);
          }
        } else if (
          !canStop &&
          (v * v) / (2 * style.hardBrake) <= dist + 0.1 &&
          this.crossesInside(s, d, next, leaveRank, enter, along - length)
        ) {
          // Too fast to stop gently, but it would hit someone in the junction: brakes hard.
          stopAt = gate;
          hard = true;
          why = Held.giveWay;
        } else {
          go = true;
          if (enter >= 0) {
            const key = lanes.key(next, enter);
            this.setUsed(key, this.usedOf(key) + front + back + style.gap);
            this.entering[key] = this.enteringOf(key) + front + back + style.gap;
            this.enteringTick[key] = this.tick;
            // Behind the back of the queue in the lane it turns into.
            const start = this.laneStart[key] ?? 0;
            const end = this.endOf(key);
            if (end > start) {
              const l = this.entrySlot[end - 1] ?? 0;
              if (l !== s) {
                const tail = length + conn + (this.entryPos[end - 1] ?? 0) - (this.back[l] ?? 0);
                const vl = this.speed[l] ?? 0;
                acc = Math.min(acc, idm(v, v0, tail - along - front, v - vl, style));
                if (tail - front - MIN_SPACING < limit) {
                  limit = tail - front - MIN_SPACING;
                  limitSpeed = vl;
                }
              }
            }
          }
        }
      } else {
        // Not there yet: nothing ahead but the end of the street, where it may yet have to stop.
        stopAt = Infinity;
      }
    }
    const own = this.stop[s] ?? Infinity;
    if (own < Infinity) {
      // Its own stop first (a bus stop at the stop line): not through the junction till it's served.
      go = false;
    }
    if (own < stopAt) {
      stopAt = own;
      why = Held.stop;
    }
    if (this.kept.size > 0 && rank >= 0) {
      // Letting a car out from the kerb ahead, if it can still stop for it.
      const kept = this.keptAhead(lanes.key(d, rank), along + front);
      const room = kept - front - along;
      if (kept < Infinity && room >= (v * v) / (2 * style.brake) && kept - front < stopAt) {
        stopAt = kept - front;
        why = Held.following;
      }
    }
    if (this.keptHard.size > 0 && rank >= 0) {
      // A bus or tram crossing to or from its yard: brakes hard for it, if it can at all.
      const key = lanes.key(d, rank);
      const kept = this.keptAhead(key, along + front, true);
      const room = kept - front - along;
      const stop = (v * v) / (2 * style.hardBrake);
      if (this.keptInside(key, along + front) && along + stop < stopAt) {
        // Already over the line (following it close): stops as short as it can.
        stopAt = along + stop;
        hard = true;
        why = Held.following;
      } else if (kept < Infinity && room >= stop && kept - front < stopAt) {
        stopAt = kept - front;
        hard = true;
        why = Held.following;
      }
    }
    if (along < 0 && from >= 0) {
      const wait = x.waitAt(d, body);
      if (along <= wait && x.blockedOut(d, firm || x.driven(d)) && wait < stopAt) {
        stopAt = wait;
        if (firm) {
          x.claim(d);
        }
        hard = true;
        why = Held.walkers;
      }
    }
    if (stopAt < Infinity && along <= stopAt + STOP_SNAP) {
      acc = Math.min(acc, idm(v, v0, stopAt - along + style.gap, v, style));
      if (stopAt < limit) {
        limit = Math.max(stopAt, along);
        limitSpeed = 0;
      }
    }

    // Letting in a driver beside who must move over into this lane.
    if (rank >= 0 && to === rank && count > 1) {
      const key = lanes.key(d, rank);
      if (this.wantInto[key] === this.tick) {
        const w = this.courtesyFor(s, d, rank, along);
        if (w >= 0) {
          const ws = this.entrySlot[w] ?? 0;
          const tail = (this.entryPos[w] ?? 0) - (this.back[ws] ?? 0);
          // Far enough back that it fits in front.
          const yielding = idm(
            v,
            v0,
            tail - along - front - LANE_CHANGE_GAP,
            v - (this.speed[ws] ?? 0),
            style,
          );
          if (yielding >= -COURTESY_BRAKE) {
            acc = Math.min(acc, yielding);
          }
        }
      }
    }

    // Move.
    acc = Math.max(acc, -2 * style.hardBrake);
    let v1 = v + acc * DT;
    let moved: number;
    if (v1 <= 0) {
      moved = acc < 0 ? Math.min((v * v) / (-2 * acc), v * DT) : 0;
      v1 = 0;
    } else {
      moved = ((v + v1) / 2) * DT;
    }
    let x1 = along + Math.max(0, moved);
    if (x1 > limit) {
      x1 = Math.max(along, limit);
      v1 = Math.min(v1, limitSpeed);
    }
    if (stopAt >= x1 && stopAt - x1 < STOP_SNAP && stopAt <= limit && v1 < STOPPED_SPEED) {
      // All but there: rolls the last bit at a crawl rather than hopping onto the line.
      x1 = Math.min(stopAt, Math.max(x1, along + STOP_CREEP * DT));
      v1 = x1 >= stopAt ? 0 : STOP_CREEP;
    }
    if (hard && along <= stopAt && x1 > stopAt) {
      x1 = stopAt;
      v1 = 0;
    }
    // Committed to the crossing on the street turned into once past the wait.
    if (along < 0 && from >= 0) {
      const wait = x.waitAt(d, body);
      if (along <= wait && x1 > wait) {
        x.drive(d);
      }
    }
    // Over to the new lane, at the pace it drives.
    if (to !== rank) {
      shift += (x1 - along) / changeSpan(v1, gate - along);
      if (shift >= 1) {
        rank = to;
        shift = 0;
      }
    }
    let edge = d;
    let fromOut = from;
    let fromLaneOut = this.fromLane[s] ?? 0;
    if (next >= 0 && x1 >= gate && go) {
      // Through the junction: what's left of this lane and the connector count down to the next lane.
      if (to !== rank) {
        rank = to;
        shift = 0;
      }
      fromOut = d;
      fromLaneOut = rank;
      edge = next;
      x1 = x1 - length - conn;
      rank = enter;
      to = enter;
      if (enter >= 0) {
        this.enteredTick[lanes.key(next, enter)] = this.tick;
      }
      x.occupy(d, next, x1, conn, body);
    } else if (next >= 0 && x1 > gate) {
      x1 = Math.max(along, gate);
      v1 = Math.min(v1, v);
    }
    this.outEdge[s] = edge;
    this.outAlong[s] = x1;
    this.outSpeed[s] = v1;
    this.outLane[s] = rank;
    this.outLaneTo[s] = to;
    this.outShift[s] = shift;
    this.outFrom[s] = fromOut;
    this.outFromLane[s] = fromLaneOut;
    this.outAccel[s] = (v1 - v) / DT;
    // Indicators: moving over or waiting to, then the turn ahead or the one being taken.
    let indicator = 0;
    if (to !== rank && edge === d) {
      indicator = to > rank ? Turn.right : Turn.left;
    } else if (want !== 0 && to === rank && edge === d) {
      indicator = want > 0 ? Turn.right : Turn.left;
    } else if (edge !== d || (x1 < 0 && from >= 0)) {
      indicator = lanes.turnKind(fromOut, edge);
    } else if (next >= 0 && gate - x1 < INDICATE_REACH) {
      indicator = lanes.turnKind(d, next);
    }
    this.outIndicator[s] = indicator;
    this.outHeld[s] =
      stopAt < Infinity && stopAt <= limit + MIN_SPACING
        ? why
        : limit < Infinity
          ? limit === insideAt
            ? Held.giveWay
            : Held.following
          : Held.free;
  }

  /**
   * The quick step for a vehicle stopped in a queue, writing its outputs
   * if it is one: standing, in one lane, with the vehicle ahead on its
   * street within its standstill gap (so following alone keeps it there:
   * the junction is the business of whoever is first), and not trying to
   * move over, turn off or detour this tick.
   * Exactly what step would do for it, without the rest.
   */
  private queued(
    s: number,
    d: number,
    rank: number,
    along: number,
    front: number,
    gate: number,
    style: DriveStyle,
    fixed: boolean,
    mask: number,
    count: number,
  ): boolean {
    const next = this.next[s] ?? -1;
    const allowed = fixed || (mask & (1 << rank)) !== 0;
    if (
      // A bus's own stop; in the wrong lane (it may take another turn); held long near the junction (it may detour).
      (this.stop[s] ?? Infinity) < Infinity ||
      (!allowed && next >= 0) ||
      (gate - along <= JUNCTION_LOOK && (this.waited[s] ?? 0) >= JAM_DETOUR)
    ) {
      return false;
    }
    const want = this.want[s] ?? 0;
    if (!fixed && count > 1 && allowed && (this.tick + (this.owner[s] ?? 0)) % CHOOSE_EVERY === 0) {
      // Looking for a better lane this tick.
      return false;
    }
    const e = this.slotEntry[s] ?? 0;
    if (e <= (this.laneStart[this.lanes.key(d, rank)] ?? 0) || this.entryGhost[e - 1] !== 0) {
      return false;
    }
    const l = this.entrySlot[e - 1] ?? 0;
    const tail = (this.entryPos[e - 1] ?? 0) - (this.back[l] ?? 0);
    if (Math.max(tail - along - front, 0.05) > style.gap) {
      return false;
    }
    this.outEdge[s] = d;
    this.outAlong[s] = along;
    this.outSpeed[s] = 0;
    this.outLane[s] = rank;
    this.outLaneTo[s] = rank;
    this.outShift[s] = this.shift[s] ?? 0;
    this.outFrom[s] = this.from[s] ?? -1;
    this.outFromLane[s] = this.fromLane[s] ?? 0;
    this.outAccel[s] = 0;
    this.outIndicator[s] =
      want !== 0
        ? want > 0
          ? Turn.right
          : Turn.left
        : next >= 0 && gate - along < INDICATE_REACH
          ? this.lanes.turnKind(d, next)
          : 0;
    this.outHeld[s] = Held.following;
    return true;
  }

  /**
   * Whether lane `enter` of n has room for vehicle s behind whoever is at
   * the back of it, and whoever else is going in this tick, with its back
   * clear of n's crossing: so it won't stop in the junction or on the zebra.
   */
  /**
   * Whether s can go through the junction into lane `enter` of n and stop
   * there clear of it. A street too short to wait on (the link between two
   * halves of a big junction) counts as part of the junction: then it's
   * whether there's room on the street after it, as far as the route is
   * known (`depth` into the streets after `next`; -1 for none known).
   */
  private roomFor(s: number, n: number, enter: number, depth = 0): boolean {
    if (enter < 0) {
      return true;
    }
    const key = this.lanes.key(n, enter);
    const entering = this.enteringOf(key);
    const touched = this.isTouched(key);
    const style = STYLES[this.kind[s] ?? 0] ?? CAR_DRIVE;
    // Waited long enough, it takes any room its length fits in, over the crossing too.
    const pushy = (this.waited[s] ?? 0) >= STUCK_PUSH;
    const need =
      (this.front[s] ?? 0) +
      (this.back[s] ?? 0) +
      (pushy ? MIN_SPACING : style.gap + JUNCTION_ROOM);
    const clear = pushy ? 0 : Math.max(0, this.crossings.clearAfter(n));
    const length = this.lanes.laneLength(n) + (this.front[s] ?? 0);
    if (length - clear < need) {
      // Too short to wait on: no one standing in it, and room beyond.
      if (touched) {
        const l = this.entrySlot[this.endOf(key) - 1] ?? 0;
        if ((this.speed[l] ?? 0) < STOPPED_SPEED) {
          return false;
        }
      }
      const count = depth >= 0 ? (this.afterCount[s] ?? 0) : 0;
      if (depth < 0 || depth >= count) {
        return true;
      }
      const m = this.afters[s * MAX_AHEAD + depth] ?? -1;
      if (m < 0) {
        return true;
      }
      const links = this.lanes.links(n, m);
      let any = false;
      for (let k = 0; k < links.length; k += 2) {
        if (links[k] === enter) {
          any = true;
          if (this.roomFor(s, m, links[k + 1] ?? 0, depth + 1)) {
            return true;
          }
        }
      }
      return !any;
    }
    if (!touched && entering === 0) {
      return true;
    }
    // Room once everyone in it has closed up...
    if (this.usedOf(key) + need + clear > length) {
      return false;
    }
    if (!touched) {
      return true;
    }
    // ...and behind whoever is at the back of it, if they're stopped there.
    const last = this.endOf(key) - 1;
    const l = this.entrySlot[last] ?? 0;
    if ((this.speed[l] ?? 0) >= STOPPED_SPEED) {
      return true;
    }
    const tail = (this.entryPos[last] ?? 0) - (this.back[l] ?? 0);
    return Math.min(tail, length) - entering - clear >= need;
  }

  /**
   * Whether s, about to go from d onto n, must wait for someone with
   * priority: in the junction already or getting there within GIVE_WAY_GAP,
   * on a way that crosses or joins its own. Trams first, then Road Lab's
   * priority road, then the right-hand rule; a left turn waits for oncoming
   * traffic. Vehicles stopped short of the junction don't count, so no one
   * waits for someone who's waiting too.
   */
  private mustYield(
    s: number,
    d: number,
    n: number,
    leave: number,
    enter: number,
    p: number,
  ): boolean {
    const lanes = this.lanes;
    const node = this.net.head[d] ?? 0;
    const tram = (this.kind[s] ?? 0) === VehicleKind.tram;
    // Those in the junction already: only if they'll be where its way crosses theirs when it gets there.
    const path =
      (this.flags[s] ?? 0) & 4 || leave < 0 || enter < 0
        ? null
        : lanes.connectorByRank(d, leave, n, enter);
    if (path !== null && this.blockedOn(s, node, path, p) < Infinity) {
      return true;
    }
    if (lanes.standing[d] === Standing.none && !(!tram && this.loose.length > 0)) {
      return false;
    }
    const net = this.net;
    for (let i = net.inStart[node] ?? 0; i < (net.inStart[node + 1] ?? 0); i++) {
      const a = net.inEdges[i] ?? 0;
      if (a === d) {
        continue;
      }
      const count = lanes.lanes(a);
      for (let r = 0; r < count; r++) {
        const key = lanes.key(a, r);
        if (!this.isTouched(key)) {
          continue;
        }
        // The front of the lane: any in the junction already (ghosts), then the first still coming.
        const end = this.endOf(key);
        for (let e = this.laneStart[key] ?? 0; e < end; e++) {
          const t = this.entrySlot[e] ?? 0;
          const ghost = this.entryGhost[e] === 1;
          if (
            ghost &&
            path !== null &&
            ((this.flags[t] ?? 0) & 4) === 0 &&
            this.pathOf(t) !== null
          ) {
            // Already weighed by its conflict points.
            continue;
          }
          if (
            this.yieldsTo(s, d, n, t, a, ghost ? (this.edge[t] ?? -1) : (this.next[t] ?? -1), ghost)
          ) {
            return true;
          }
          if (!ghost) {
            break;
          }
        }
      }
    }
    for (const t of this.loose) {
      if (t === s) {
        continue;
      }
      const at = this.edge[t] ?? 0;
      const from = this.from[t] ?? -1;
      if ((this.along[t] ?? 0) < 0 && from >= 0 && net.head[from] === node && from !== d) {
        if (this.yieldsTo(s, d, n, t, from, at, true)) {
          return true;
        }
      } else if (
        net.head[at] === node &&
        at !== d &&
        this.yieldsTo(s, d, n, t, at, this.next[t] ?? -1, false)
      ) {
        return true;
      }
    }
    return false;
  }

  /** Whether s (from d onto n) waits for t, coming from a onto b, in the junction already or not. */
  private yieldsTo(
    s: number,
    d: number,
    n: number,
    t: number,
    a: number,
    b: number,
    inside: boolean,
  ): boolean {
    if (b < 0) {
      return false;
    }
    const lanes = this.lanes;
    if (inside && b === (d ^ 1)) {
      // Through onto the street s is leaving, its back still out of the mouth beside s's lane:
      // nowhere s's way goes. (On a street shorter than a car, two waiting for each other there lock for good.)
      return false;
    }
    if (
      !inside &&
      (this.waited[s] ?? 0) >= STUCK_PUSH &&
      (this.kind[t] ?? 0) !== VehicleKind.tram
    ) {
      // Waited long enough behind a steady stream: it noses out into the next gap it sees.
      return false;
    }
    if (!inside) {
      // Only someone moving, and near enough to be there within the gap.
      const v = this.speed[t] ?? 0;
      if (v < STOPPED_SPEED) {
        return false;
      }
      const dist = lanes.laneLength(a) - (this.front[t] ?? 0) - (this.along[t] ?? 0);
      if (dist > v * GIVE_WAY_GAP) {
        return false;
      }
    }
    // Do the ways meet? Into the same street always; a right turn hugs its corner; head on, straight past each other.
    const mine = lanes.turnKind(d, n);
    const theirs = lanes.turnKind(a, b);
    const headOn = lanes.opposite(d, a);
    if (n !== b) {
      if (mine === Turn.right || theirs === Turn.right) {
        return false;
      }
      if (headOn && mine === theirs) {
        return false;
      }
    }
    if (inside) {
      return true;
    }
    // Who goes first: trams, then buses, then the priority road, then whoever has the other on their left.
    const kindMe = this.kind[s] ?? VehicleKind.car;
    const kindThem = this.kind[t] ?? VehicleKind.car;
    if (kindMe !== kindThem) {
      return (PRIORITY[kindThem] ?? 0) > (PRIORITY[kindMe] ?? 0);
    }
    const me = lanes.standing[d] ?? 0;
    const them = lanes.standing[a] ?? 0;
    if (me === Standing.minor && them === Standing.major) {
      return true;
    }
    if (me === Standing.major && them === Standing.minor) {
      return false;
    }
    if (me === Standing.none && them === Standing.none) {
      return false;
    }
    if (headOn) {
      // Turning across oncoming traffic gives way to it.
      return mine === Turn.left && theirs !== Turn.left;
    }
    return me !== Standing.major && lanes.rightOf(d, a);
  }

  /** Whether s, `p` metres into its way from d (leaving by `leave`) onto n (by `enter`), would meet someone in the junction there first. */
  private crossesInside(
    s: number,
    d: number,
    n: number,
    leave: number,
    enter: number,
    p: number,
  ): boolean {
    if ((this.flags[s] ?? 0) & 4 || leave < 0 || enter < 0) {
      return false;
    }
    const path = this.lanes.connectorByRank(d, leave, n, enter);
    return this.blockedOn(s, this.net.head[d] ?? 0, path, p) < Infinity;
  }

  /**
   * Where vehicle s, `p` metres into `path` through `node`'s junction (less
   * than 0 short of it), must keep its front short of: where its way meets
   * that of someone else in the junction who is there first or gets there
   * first. Infinity when nothing holds it.
   */
  private blockedOn(s: number, node: number, path: Connector, p: number): number {
    const list = this.inJunction[node];
    if (list === undefined || list.length === 0) {
      return Infinity;
    }
    const lanes = this.lanes;
    const front = this.front[s] ?? 0;
    const back = this.back[s] ?? 0;
    const v = this.speed[s] ?? 0;
    const accel = (STYLES[this.kind[s] ?? 0] ?? CAR_DRIVE).accel;
    const waited = this.waited[s] ?? 0;
    let hold = Infinity;
    for (const t of list) {
      if (t === s) {
        continue;
      }
      const other = this.pathOf(t);
      if (other === null) {
        continue;
      }
      const z = lanes.conflict(path, other.path);
      if (z === null) {
        continue;
      }
      const sIn = z[0] ?? 0;
      const sOut = z[1] ?? 0;
      const tIn = z[2] ?? 0;
      const tOut = z[3] ?? 0;
      const tp = other.p;
      const tFront = this.front[t] ?? 0;
      const tBack = this.back[t] ?? 0;
      if (p - back >= sOut || tp - tBack >= tOut) {
        // One of them is past it.
        continue;
      }
      const mine = p + front - sIn;
      const theirs = tp + tFront - tIn;
      if (mine > 0) {
        // In it already: holds only for someone further in.
        if (theirs > mine || (theirs === mine && t < s)) {
          hold = Math.min(hold, p + front + CONFLICT_ROOM);
        }
        continue;
      }
      if (theirs > 0) {
        hold = Math.min(hold, sIn);
        continue;
      }
      const vt = this.speed[t] ?? 0;
      // Stuck long enough: goes first past anyone standing short of it who has waited less, so a
      // ring of cars each waiting on the next breaks up (next tick it is in, and they wait for it).
      const tWaited = this.waited[t] ?? 0;
      if (
        waited >= STUCK_PUSH &&
        vt < STOPPED_SPEED &&
        ((this.flags[t] ?? 0) & 4) === 0 &&
        (tWaited < waited || (tWaited === waited && t > s))
      ) {
        continue;
      }
      const at = (STYLES[this.kind[t] ?? 0] ?? CAR_DRIVE).accel;
      const etaMe = eta(-mine, v, path.speed, accel);
      const etaThem = eta(-theirs, vt, other.path.speed, at);
      const clear = eta(tOut - (tp - tBack), vt, other.path.speed, at);
      if (clear + CONFLICT_MARGIN <= etaMe) {
        // Through before it gets there.
        continue;
      }
      if ((this.flags[t] ?? 0) & 4) {
        // A tram goes first, whoever gets there first.
        hold = Math.min(hold, sIn);
        continue;
      }
      if (etaThem < etaMe || (etaThem === etaMe && t < s)) {
        hold = Math.min(hold, sIn);
      }
    }
    return hold;
  }

  /**
   * The nearest vehicle ahead of s that left `leave`'s lane `lane` into
   * `node`'s junction by another way, its back not yet clear of s's `own`
   * (null: s's way not picked yet, so anywhere in the junction): the gap to
   * its back, s being `p` metres into its way (less than 0 short of it).
   */
  private firstOut(
    s: number,
    node: number,
    leave: number,
    lane: number,
    own: Connector | null,
    p: number,
  ): { gap: number; v: number } | null {
    const list = this.inJunction[node];
    if (list === undefined) {
      return null;
    }
    const front = this.front[s] ?? 0;
    let best: { gap: number; v: number } | null = null;
    for (const t of list) {
      if (t === s || this.from[t] !== leave || this.fromLane[t] !== lane) {
        continue;
      }
      const other = this.pathOf(t);
      if (other === null || other.p <= p || other.path.id === own?.id) {
        continue;
      }
      const tail = other.p - (this.back[t] ?? 0);
      if (own !== null && tail >= this.lanes.parting(other.path, own)) {
        continue;
      }
      const gap = tail - (p + front);
      if (best === null || gap < best.gap) {
        best = { gap, v: this.speed[t] ?? 0 };
      }
    }
    return best;
  }

  /** Vehicle s's connector through the junction it's in and metres into it, or null when it's not in one on a lane's connector. */
  private pathOf(s: number): { path: Connector; p: number } | null {
    const from = this.from[s] ?? -1;
    const d = this.edge[s] ?? 0;
    const lane = this.lane[s] ?? -1;
    const leave = this.fromLane[s] ?? -1;
    const along = this.along[s] ?? 0;
    if (from < 0 || from === d || lane < 0 || leave < 0 || along - (this.back[s] ?? 0) >= 0) {
      return null;
    }
    // Trams too (on a street's lanes): they never give way here, but others wait for them.
    const path = this.lanes.connectorByRank(from, leave, d, lane);
    return path.length > 0 ? { path, p: path.length + along } : null;
  }

  private enteringOf(key: number): number {
    return this.enteringTick[key] === this.tick ? (this.entering[key] ?? 0) : 0;
  }

  /** The lane vehicle s turns into on n, leaving d by rank `leave`: lane links that lead on, then the emptier. */
  private enterRank(s: number, d: number, leave: number, n: number): number {
    const fixed = this.nextLane[s] ?? PICK_LANE;
    if (fixed !== PICK_LANE) {
      return fixed;
    }
    const lanes = this.lanes;
    const links = lanes.links(d, n);
    if (links.length === 0) {
      return n === (d ^ 1) ? 0 : Math.max(0, lanes.lanes(n) - 1);
    }
    const want = this.nextMask[s] ?? ALL;
    const keepRight = ((this.flags[s] ?? 0) & 2) !== 0;
    let best = -1;
    let bestScore = Infinity;
    for (let k = 0; k < links.length; k += 2) {
      if (links[k] !== leave) {
        continue;
      }
      const enter = links[k + 1] ?? 0;
      const score =
        ((want & (1 << enter)) !== 0 ? 0 : 1e6) +
        this.usedOf(lanes.key(n, enter)) -
        (keepRight ? enter * 50 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = enter;
      }
    }
    if (best < 0) {
      // Not a lane this turn is taken from (it should have moved over): the nearest that is.
      let gap = Infinity;
      for (let k = 0; k < links.length; k += 2) {
        const g = Math.abs((links[k] ?? 0) - leave);
        if (g < gap) {
          gap = g;
          best = links[k + 1] ?? 0;
        }
      }
    }
    return best;
  }

  /** Metres of the connector vehicle s takes from lane `leave` of d to lane `enter` of n. */
  private connNext(s: number, d: number, leave: number, n: number, enter: number): number {
    if ((this.flags[s] ?? 0) & 4 || leave < 0 || enter < 0) {
      return this.connector[s] ?? 0;
    }
    return this.lanes.connectorByRank(d, leave, n, enter).length;
  }

  /** Metres of the connector vehicle s came through onto its edge. */
  private connFrom(s: number): number {
    const lane = this.lane[s] ?? -1;
    const leave = this.fromLane[s] ?? -1;
    if ((this.flags[s] ?? 0) & 4 || leave < 0 || lane < 0) {
      return this.fromConnector[s] ?? 0;
    }
    return this.lanes.connectorByRank(this.from[s] ?? 0, leave, this.edge[s] ?? 0, lane).length;
  }

  /** Whether vehicle s is through a junction with its back still in it, so it's in the way at the end of the lane it left. */
  private ghosted(s: number): boolean {
    const from = this.from[s] ?? -1;
    return (
      from >= 0 &&
      from !== this.edge[s] &&
      (this.fromLane[s] ?? -1) >= 0 &&
      ((this.lane[s] ?? -1) >= 0 || (this.lane[s] ?? -1) === NO_LANE) &&
      (this.along[s] ?? 0) - (this.back[s] ?? 0) < 0
    );
  }

  /** Bit mask of the ranks of d that lane links take onto n; every lane when none do. */
  private leaveMask(d: number, n: number): number {
    return this.lanes.leaveMask(d, n);
  }

  /** The ranks in `mask` of d with a lane link onto n into a rank in `after`; ALL in, ALL out. */
  private throughMask(d: number, n: number, mask: number, after: number): number {
    if (after === ALL) {
      return mask;
    }
    const links = this.lanes.links(d, n);
    let through = 0;
    for (let k = 0; k < links.length; k += 2) {
      const leave = links[k] ?? 0;
      if ((mask & (1 << leave)) !== 0 && (after & (1 << (links[k + 1] ?? 0))) !== 0) {
        through |= 1 << leave;
      }
    }
    return through;
  }

  /** -1 or 1 towards the nearest rank in `mask` from `rank`, 0 when none. */
  private towards(mask: number, rank: number, count: number): number {
    for (let k = 1; k < count; k++) {
      if (rank + k < count && (mask & (1 << (rank + k))) !== 0) {
        return 1;
      }
      if (rank - k >= 0 && (mask & (1 << (rank - k))) !== 0) {
        return -1;
      }
    }
    return 0;
  }

  /** The seconds to drive each directed edge and on from each node to each zone (RouteTable.driveFrom), for detours. */
  useRoutes(driveTime: Float32Array, driveFrom: Float32Array): void {
    this.driveTime = driveTime;
    this.driveFrom = driveFrom;
  }

  /** Seconds from the start of n to s's destination; Infinity when not known. */
  private costVia(s: number, n: number): number {
    const dz = this.dest[s] ?? -1;
    if (dz < 0) {
      return Infinity;
    }
    const nodes = this.net.nodeCount;
    return (
      (this.driveTime[n] ?? Infinity) +
      (this.driveFrom[dz * nodes + (this.net.head[n] ?? 0)] ?? Infinity)
    );
  }

  /**
   * The best way on from d other than `not` that lane `rank` leads to and
   * has room now, not back, and not much longer than `not`; -1 for none.
   */
  private detour(s: number, d: number, rank: number, not: number): number {
    const net = this.net;
    const node = net.head[d] ?? 0;
    const was = this.nextMask[s] ?? ALL;
    const limit = this.costVia(s, not) * DETOUR_STRETCH + DETOUR_EXTRA;
    let best = -1;
    let bestCost = limit;
    for (let i = net.outStart[node] ?? 0; i < (net.outStart[node + 1] ?? 0); i++) {
      const n = net.outEdges[i] ?? 0;
      if (n === not || n === (d ^ 1) || (net.carSpeed[n] ?? 0) <= 0) {
        continue;
      }
      const cost = this.costVia(s, n);
      if (!(cost <= bestCost)) {
        continue;
      }
      const links = this.lanes.links(d, n);
      for (let k = 0; k < links.length; k += 2) {
        if (links[k] === rank) {
          this.nextMask[s] = ALL;
          if (this.roomFor(s, n, this.enterRank(s, d, rank, n), -1)) {
            best = n;
            bestCost = cost;
          }
          break;
        }
      }
    }
    this.nextMask[s] = was;
    return best;
  }

  /** Another way on from d that lane `rank` leads to, avoiding a turn back; -1 for none. */
  private otherTurn(d: number, rank: number): number {
    const net = this.net;
    const node = net.head[d] ?? 0;
    let back = -1;
    for (let i = net.outStart[node] ?? 0; i < (net.outStart[node + 1] ?? 0); i++) {
      const n = net.outEdges[i] ?? 0;
      if ((net.carSpeed[n] ?? 0) <= 0) {
        continue;
      }
      const links = this.lanes.links(d, n);
      for (let k = 0; k < links.length; k += 2) {
        if (links[k] === rank) {
          if (n !== (d ^ 1)) {
            return n;
          }
          back = n;
        }
      }
    }
    return back;
  }

  /** The end (exclusive) of lane key's entries. */
  private endOf(key: number): number {
    return this.laneFill[key] ?? this.laneStart[key] ?? 0;
  }

  /** The entry just ahead of `pos` in lane key (the last with a greater position), -1 for none. */
  private aheadIn(key: number, pos: number): number {
    const a = this.laneStart[key] ?? 0;
    let lo = a;
    let hi = this.endOf(key);
    // First entry at or behind pos.
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.entryPos[mid] ?? 0) > pos) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo > a ? lo - 1 : -1;
  }

  /**
   * Whether vehicle s, `along` metres into d, can move over into lane
   * `target`: a gap of at least `gap` metres either side, and neither it
   * nor the driver behind there has to brake harder than `brake`.
   */
  private fits(
    s: number,
    d: number,
    target: number,
    along: number,
    v: number,
    v0: number,
    style: DriveStyle,
    brake: number,
    gap: number,
  ): boolean {
    const key = this.lanes.key(d, target);
    if (this.claimTick[key] === this.tick && Math.abs((this.claimPos[key] ?? 0) - along) < 25) {
      return false;
    }
    const front = this.front[s] ?? 0;
    const back = this.back[s] ?? 0;
    const touched = this.isTouched(key);
    if (!touched) {
      return true;
    }
    const ahead = this.aheadIn(key, along);
    const end = this.endOf(key);
    if (ahead >= 0) {
      const l = this.entrySlot[ahead] ?? 0;
      const room = (this.entryPos[ahead] ?? 0) - (this.back[l] ?? 0) - along - front;
      const stopped = v < STOPPED_SPEED && (this.speed[l] ?? 0) < STOPPED_SPEED;
      if (
        stopped
          ? room < LANE_CHANGE_TIGHT_GAP
          : room < gap || idm(v, v0, room, v - (this.speed[l] ?? 0), style) < -brake
      ) {
        return false;
      }
    }
    const behind = ahead >= 0 ? ahead + 1 : (this.laneStart[key] ?? 0);
    if (behind < end) {
      const f = this.entrySlot[behind] ?? 0;
      const room = along - back - (this.entryPos[behind] ?? 0) - (this.front[f] ?? 0);
      const vf = this.speed[f] ?? 0;
      if (vf < STOPPED_SPEED && v < STOPPED_SPEED) {
        // Both stopped (a queue): nosing in needs only a little room.
        if (room < LANE_CHANGE_TIGHT_GAP) {
          return false;
        }
        return true;
      }
      const fStyle = STYLES[this.kind[f] ?? 0] ?? CAR_DRIVE;
      const fv0 = Math.min(this.top[f] ?? Infinity, this.net.carSpeed[d] ?? 0);
      if (room < gap || idm(vf, fv0, room, vf - v, fStyle) < -brake) {
        return false;
      }
    }
    return true;
  }

  private isTouched(key: number): boolean {
    // A lane with entries has start <= fill and was cleared to 0 otherwise; check the fill moved.
    const a = this.laneStart[key] ?? 0;
    const b = this.laneFill[key] ?? 0;
    if (b > a) {
      return true;
    }
    return false;
  }

  /**
   * A lane worth moving into, when it may: past a bus or tram stopped
   * ahead, to the kerb for a bus, or into a lane moving much better.
   * -1 for none.
   */
  private better(
    s: number,
    d: number,
    rank: number,
    along: number,
    v: number,
    v0: number,
    mask: number,
    dist: number,
  ): number {
    const lanes = this.lanes;
    const count = lanes.lanes(d);
    const free = dist > LANE_CHANGE_LOOK;
    const ok = (r: number): boolean =>
      r >= 0 && r < count && (free || (mask & (1 << r)) !== 0) && dist > LANE_CHANGE_MIN * 2;
    const key = lanes.key(d, rank);
    const e = this.slotEntry[s] ?? 0;
    const start = this.laneStart[key] ?? 0;
    const keepRight = ((this.flags[s] ?? 0) & 2) !== 0;
    if (keepRight && ok(rank + 1) && (mask & (1 << (rank + 1))) !== 0) {
      return rank + 1;
    }
    if (e <= start || this.entryGhost[e - 1] === 1) {
      return -1;
    }
    const l = this.entrySlot[e - 1] ?? 0;
    const room = (this.entryPos[e - 1] ?? 0) - (this.back[l] ?? 0) - along;
    const vl = this.speed[l] ?? 0;
    if ((this.kind[l] ?? 0) !== VehicleKind.car && vl < STOPPED_SPEED && room < OVERTAKE_REACH) {
      if (ok(rank - 1)) {
        return rank - 1;
      }
      if (ok(rank + 1)) {
        return rank + 1;
      }
      return -1;
    }
    if (keepRight || room > 30 || vl > 0.6 * v0 || v > vl + 2) {
      return -1;
    }
    // A lane with much more room ahead.
    for (const r of [rank - 1, rank + 1]) {
      if (!ok(r)) {
        continue;
      }
      const other = lanes.key(d, r);
      const ahead = this.isTouched(other) ? this.aheadIn(other, along) : -1;
      const otherRoom =
        ahead < 0
          ? Infinity
          : (this.entryPos[ahead] ?? 0) - (this.back[this.entrySlot[ahead] ?? 0] ?? 0) - along;
      if (otherRoom > 2 * room + 15) {
        return r;
      }
    }
    return -1;
  }

  /**
   * The nearest driver ahead of vehicle s in a lane beside it, within
   * COURTESY_REACH, who needs to move into rank `rank`: its entry, or -1.
   */
  private courtesyFor(s: number, d: number, rank: number, along: number): number {
    const lanes = this.lanes;
    let best = -1;
    let bestPos = Infinity;
    for (const r of [rank - 1, rank + 1]) {
      if (r < 0 || r >= lanes.lanes(d)) {
        continue;
      }
      const key = lanes.key(d, r);
      if (!this.isTouched(key)) {
        continue;
      }
      const a = this.laneStart[key] ?? 0;
      let e = this.aheadIn(key, along);
      while (e >= a && (this.entryPos[e] ?? 0) <= along + COURTESY_REACH) {
        const w = this.entrySlot[e] ?? 0;
        if (
          w !== s &&
          this.entryGhost[e] === 0 &&
          this.slotEntry[w] === e &&
          (this.lane[w] ?? 0) + (this.want[w] ?? 0) === rank &&
          this.roomAhead(lanes.key(d, rank), this.entryPos[e] ?? 0, w)
        ) {
          if ((this.entryPos[e] ?? 0) < bestPos) {
            bestPos = this.entryPos[e] ?? 0;
            best = e;
          }
          break;
        }
        e--;
      }
    }
    return best;
  }

  /** Whether w, `pos` metres along, has room to move in ahead of whoever is in front in lane key. */
  private roomAhead(key: number, pos: number, w: number): boolean {
    const ahead = this.aheadIn(key, pos);
    if (ahead < 0) {
      return true;
    }
    const l = this.entrySlot[ahead] ?? 0;
    const room = (this.entryPos[ahead] ?? 0) - (this.back[l] ?? 0) - pos - (this.front[w] ?? 0);
    return room >= LANE_CHANGE_TIGHT_GAP || (this.speed[l] ?? 0) >= STOPPED_SPEED;
  }

  private grow(size: number): void {
    const grow = <T extends Int32Array | Float64Array | Int8Array | Uint8Array>(
      a: T,
      make: (n: number) => T,
    ): T => {
      const b = make(size);
      b.set(a);
      return b;
    };
    this.owner = grow(this.owner, (n) => new Int32Array(n));
    this.dest = grow(this.dest, (n) => new Int32Array(n));
    this.afters = grow(this.afters, (n) => new Int32Array(n * MAX_AHEAD));
    this.afterCount = grow(this.afterCount, (n) => new Uint8Array(n));
    this.kind = grow(this.kind, (n) => new Uint8Array(n));
    this.edge = grow(this.edge, (n) => new Int32Array(n));
    this.along = grow(this.along, (n) => new Float64Array(n));
    this.speed = grow(this.speed, (n) => new Float64Array(n));
    this.lane = grow(this.lane, (n) => new Int8Array(n));
    this.laneTo = grow(this.laneTo, (n) => new Int8Array(n));
    this.shift = grow(this.shift, (n) => new Float64Array(n));
    this.from = grow(this.from, (n) => new Int32Array(n));
    this.fromLane = grow(this.fromLane, (n) => new Int8Array(n));
    this.front = grow(this.front, (n) => new Float64Array(n));
    this.back = grow(this.back, (n) => new Float64Array(n));
    this.top = grow(this.top, (n) => new Float64Array(n));
    this.next = grow(this.next, (n) => new Int32Array(n));
    this.nextLane = grow(this.nextLane, (n) => new Int8Array(n));
    this.connector = grow(this.connector, (n) => new Float64Array(n));
    this.fromConnector = grow(this.fromConnector, (n) => new Float64Array(n));
    this.mask = grow(this.mask, (n) => new Int32Array(n));
    this.nextMask = grow(this.nextMask, (n) => new Int32Array(n));
    this.stop = grow(this.stop, (n) => new Float64Array(n));
    this.waited = grow(this.waited, (n) => new Float64Array(n));
    this.flags = grow(this.flags, (n) => new Uint8Array(n));
    this.want = grow(this.want, (n) => new Int8Array(n));
    this.slotEntry = grow(this.slotEntry, (n) => new Int32Array(n));
    this.slotEntry2 = grow(this.slotEntry2, (n) => new Int32Array(n));
    this.outEdge = grow(this.outEdge, (n) => new Int32Array(n));
    this.outAlong = grow(this.outAlong, (n) => new Float64Array(n));
    this.outSpeed = grow(this.outSpeed, (n) => new Float64Array(n));
    this.outLane = grow(this.outLane, (n) => new Int8Array(n));
    this.outLaneTo = grow(this.outLaneTo, (n) => new Int8Array(n));
    this.outShift = grow(this.outShift, (n) => new Float64Array(n));
    this.outFrom = grow(this.outFrom, (n) => new Int32Array(n));
    this.outFromLane = grow(this.outFromLane, (n) => new Int8Array(n));
    this.outAccel = grow(this.outAccel, (n) => new Float64Array(n));
    this.outIndicator = grow(this.outIndicator, (n) => new Int8Array(n));
    this.outHeld = grow(this.outHeld, (n) => new Uint8Array(n));
    this.capacity = size;
  }
}

/** Metres over which a vehicle at speed v moves over a lane, no more than `room` (but at least a little). */
export function changeSpan(v: number, room: number): number {
  const span = Math.max(LANE_CHANGE_MIN, v * LANE_CHANGE_TIME);
  return room > 3 ? Math.min(span, room) : Math.min(span, 3);
}

/** The free road term of the model: towards v0, braking comfortably when over it. */
function freeAcc(v: number, v0: number, style: DriveStyle): number {
  if (v0 <= 0.01) {
    return -style.brake;
  }
  const r = v / v0;
  return Math.max(-style.brake, style.accel * (1 - r * r * r * r));
}

/**
 * The Intelligent Driver Model: acceleration at speed v towards v0 with
 * `gap` metres to the vehicle ahead, closing on it at dv m/s.
 */
function idm(v: number, v0: number, gap: number, dv: number, style: DriveStyle): number {
  const want =
    style.gap +
    Math.max(0, v * style.headway + (v * dv) / (2 * Math.sqrt(style.accel * style.brake)));
  const s = Math.max(gap, 0.05);
  const r = v0 > 0.01 ? v / v0 : 2;
  const free = Math.max(-style.brake / style.accel, 1 - r * r * r * r);
  const q = want / s;
  return style.accel * (free - q * q);
}
