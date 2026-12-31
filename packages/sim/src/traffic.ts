import { SECONDS_PER_TICK } from '@neon-transit/core';
import {
  ALL,
  CHOOSE_EVERY,
  CONFLICT_ROOM,
  Held,
  MAX_AHEAD,
  MIN_SPACING,
  NO_LANE,
  PICK_LANE,
  STYLES,
  changeSpan,
  freeAcc,
  idm,
} from './traffic-shared.ts';
import { LaneBooks } from './traffic-lanes.ts';
import { Junctions } from './traffic-junction.ts';
import { LookAhead } from './traffic-ahead.ts';
import { Priority } from './traffic-priority.ts';
import type { Body, Crossings } from './crossings.ts';
import type { StreetLanes } from './lanes.ts';
import { Turn } from './lanes.ts';
import { rushFor, type Signals, stopFor } from './signals.ts';
import type { RoadNetwork } from './network.ts';
import {
  CAR_DRIVE,
  COURTESY_BRAKE,
  INDICATE_REACH,
  JAM_DETOUR,
  JUNCTION_LOOK,
  LANE_CHANGE_GAP,
  LANE_CHANGE_LOOK,
  LANE_CHANGE_MIN,
  LANE_CHANGE_SAFE,
  LANE_CHANGE_TIGHT_GAP,
  LANE_CHANGE_URGENT,
  STOPPED_SPEED,
  WRONG_LANE_WAIT,
  ZEBRA_PATIENCE,
} from './tuning.ts';

export {
  changeSpan,
  Held,
  MAX_AHEAD,
  NO_LANE,
  PICK_LANE,
  SHORT_STREET,
  VehicleKind,
} from './traffic-shared.ts';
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

const NO_BODY: Body = { front: 0, back: 0 };

/** Within this of a stop with almost no speed, a vehicle is at it. */
const STOP_SNAP = 0.3;
/** m/s a vehicle rolls the last of STOP_SNAP at. */
const STOP_CREEP = 1;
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
  /** The parts of Traffic that keep the lanes' books, look ahead and cross junctions (see each class). */
  readonly books: LaneBooks;
  readonly junctions: Junctions;
  readonly ahead: LookAhead;
  readonly priority: Priority;
  readonly net: RoadNetwork;
  readonly lanes: StreetLanes;
  /** The lights with the laid tram track (trackSignals), handed over by transit each tick. */
  signals: Signals;
  readonly crossings: Crossings;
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
  capacity = 0;
  owner = new Int32Array(0);
  kind = new Uint8Array(0);
  edge = new Int32Array(0);
  along = new Float64Array(0);
  speed = new Float64Array(0);
  lane = new Int8Array(0);
  laneTo = new Int8Array(0);
  shift = new Float64Array(0);
  from = new Int32Array(0);
  fromLane = new Int8Array(0);
  front = new Float64Array(0);
  back = new Float64Array(0);
  top = new Float64Array(0);
  next = new Int32Array(0);
  nextLane = new Int8Array(0);
  connector = new Float64Array(0);
  fromConnector = new Float64Array(0);
  mask = new Int32Array(0);
  nextMask = new Int32Array(0);
  stop = new Float64Array(0);
  waited = new Float64Array(0);
  /** Each slot's body, as added (front and back are also in their own arrays). */
  bodyOf: Body[] = [];
  flags = new Uint8Array(0);
  dest = new Int32Array(0);
  /** VehicleSpec.after per slot, MAX_AHEAD each, and how many. */
  afters = new Int32Array(0);
  afterCount = new Uint8Array(0);
  driveTime: Float32Array = new Float32Array(0);
  driveAfter: Float32Array = new Float32Array(0);
  nextAfter: Int32Array = new Int32Array(0);
  /** -1 or 1: the way it needs to move over (rank down or up), 0 for not. */
  want = new Int8Array(0);

  /** Vehicles in no lane this tick (trams on their own track). */
  readonly loose: number[] = [];
  /** Every tram this tick, on its own track or in a lane: one on its own track follows whichever is ahead. */
  readonly trams: number[] = [];
  /** Per node this tick: the vehicles in its junction on a lane's connector, for their conflict points. */
  readonly inJunction: (number[] | undefined)[] = [];
  /** The nodes whose inJunction lists have anyone in them this tick, so only those are emptied. */
  readonly junctionsUsed: number[] = [];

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
  readonly kept = new Map<number, number[]>();
  /** The same, of buses and trams crossing to or from their yard, which drivers brake hard for. */
  readonly keptHard = new Map<number, number[]>();
  /** Per directed edge: stretches of its own tram track kept clear, start and end pairs (see keepTrack). */
  readonly keptTrack = new Map<number, number[]>();
  /** Per lane key: where its entries start (CSR), front first. */
  readonly laneStart: Int32Array;
  laneFill: Int32Array;
  /** Lanes with anyone in them this tick. */
  touched: Int32Array;
  touchedCount = 0;
  entrySlot = new Int32Array(0);
  entryPos = new Float64Array(0);
  entryGhost = new Uint8Array(0);
  /** Per vehicle: its entry in its lane, and in the lane it's moving to (-1 when not). */
  slotEntry = new Int32Array(0);
  slotEntry2 = new Int32Array(0);
  /** Per lane key: metres of it taken by vehicles in it or let in this tick. */
  used: Float64Array;
  /** Per lane key: the tick `used` is for (older is none). */
  usedTick: Int32Array;
  /** Per lane key: metres taken by vehicles going into it through the junction this tick. */
  entering: Float64Array;
  enteringTick: Int32Array;
  /** Per lane key: the last tick a vehicle beside it needed to move into it. */
  wantInto: Int32Array;
  /** Per lane key: a lane change into it started this tick, at this many metres. */
  claimTick: Int32Array;
  claimPos: Float64Array;
  /** Per lane key: the tick someone last came onto it (through a junction or from the kerb). */
  enteredTick: Int32Array;
  tick = 0;

  constructor(net: RoadNetwork, crossings: Crossings) {
    this.books = new LaneBooks(this);
    this.junctions = new Junctions(this);
    this.ahead = new LookAhead(this);
    this.priority = new Priority(this);
    this.net = net;
    this.lanes = net.lanes;
    this.signals = net.lanes.signals;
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

  /** What routeMasks found for the lanes to be in on next. */
  routeWant: number = ALL;

  /** Moves every vehicle one tick (see the class comment); the results go into the `out` arrays. */
  run(): void {
    const n = this.count;
    const first = n > 0 ? (this.tick * 7919) % n : 0;
    for (let i = 0; i < n; i++) {
      this.step(first + i < n ? first + i : first + i - n);
    }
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
      this.priority.queued(s, d, rank, along, front, gate, style, fixed, mask, count)
    ) {
      return;
    }

    // How fast it would go with the road to itself: the street, its own top, round corners.
    // On its own track (rank NO_LANE) a tram keeps its own speed.
    // Amber ahead and the line in reach: a driver who rushes puts its foot down (rushFor).
    let v0 =
      rushFor(this.signals.light(d, this.tick * DT), v, gate - along, style) *
      Math.min(this.top[s] ?? 0, rank === NO_LANE ? Infinity : (net.carSpeed[d] ?? 0));
    let crossAt = Infinity;
    let crossP = 0;
    if (along < 0 && from >= 0 && !fixed && rank >= 0) {
      const connector = lanes.connectorByRank(from, this.fromLane[s] ?? 0, d, rank);
      v0 = Math.min(v0, connector.speed);
      // Someone in the junction where its way crosses theirs first: waits short of it.
      const own = this.junctions.pathOf(s);
      if (own !== null) {
        crossP = own.p;
        crossAt = this.junctions.blockedOn(s, net.head[from] ?? 0, connector, own.p);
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
      const other = this.ahead.otherTurn(s, d, leaveRank);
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
      !this.junctions.roomFor(s, next, this.junctions.enterRank(s, d, leaveRank, next))
    ) {
      // Held a while for room on the way it wants: any other way its lane goes that has room, finding a new way on from there.
      const other = this.ahead.detour(s, d, leaveRank, next);
      if (other >= 0) {
        next = other;
        this.next[s] = other;
        this.nextMask[s] = ALL;
        this.afterCount[s] = 0;
      }
    }
    if (nearJunction) {
      enter = this.junctions.enterRank(s, d, leaveRank, next);
      conn = this.junctions.connNext(s, d, leaveRank, next, enter);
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
      const own = along < 0 ? this.junctions.pathOf(s) : null;
      if (own !== null) {
        ahead = this.priority.firstOut(
          s,
          net.head[from] ?? 0,
          from,
          this.fromLane[s] ?? 0,
          own.path,
          own.p,
        );
      } else if (along >= 0 && next >= 0 && length - along <= JUNCTION_LOOK) {
        ahead = this.priority.firstOut(s, net.head[d] ?? 0, d, leaveRank, null, along - length);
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
        target = this.priority.better(s, d, rank, along, v, v0, mask, dist);
      }
      if (target >= 0 && target < count && along + LANE_CHANGE_MIN <= gate + 1) {
        if (this.priority.fits(s, d, target, along, v, v0, style, brake, gap)) {
          to = target;
          shift = 0;
          want = 0;
          const key = lanes.key(d, target);
          this.claimTick[key] = this.tick;
          this.claimPos[key] = along;
          // Whoever is ahead in the new lane now counts.
          const ahead = this.ahead.aheadIn(key, along);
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

    // Traffic lights (stopFor). Every car judges them, not only the first: one close behind a car that
    // made it on amber stops too, and so does one with no way on yet (it picks one at the line).
    const forLight = stopFor(this.signals.light(d, this.tick * DT), v, gate - along, style);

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
        const room = walkers ? false : this.junctions.roomFor(s, next, enter);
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
        } else if (forLight > 0) {
          stopAt = gate;
          hard = forLight > 1;
          why = Held.signal;
        } else if (!room && canStop) {
          stopAt = gate;
          why = Held.noRoom;
        } else if (
          canStop &&
          this.priority.mustYield(s, d, next, leaveRank, enter, along - length)
        ) {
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
          this.priority.crossesInside(s, d, next, leaveRank, enter, along - length)
        ) {
          // Too fast to stop gently, but it would hit someone in the junction: brakes hard.
          stopAt = gate;
          hard = true;
          why = Held.giveWay;
        } else {
          go = true;
          if (enter >= 0) {
            const key = lanes.key(next, enter);
            this.books.setUsed(key, this.books.usedOf(key) + front + back + style.gap);
            this.entering[key] = this.junctions.enteringOf(key) + front + back + style.gap;
            this.enteringTick[key] = this.tick;
            // Behind the back of the queue in the lane it turns into.
            const start = this.laneStart[key] ?? 0;
            const end = this.ahead.endOf(key);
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
    if (forLight > 0 && !go && gate < stopAt) {
      [stopAt, hard, why] = [gate, forLight > 1, Held.signal];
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
      const kept = this.books.keptAhead(lanes.key(d, rank), along + front);
      const room = kept - front - along;
      if (kept < Infinity && room >= (v * v) / (2 * style.brake) && kept - front < stopAt) {
        stopAt = kept - front;
        why = Held.following;
      }
    }
    if (this.keptHard.size > 0 && rank >= 0) {
      // A bus or tram crossing to or from its yard: brakes hard for it, if it can at all.
      const key = lanes.key(d, rank);
      const kept = this.books.keptAhead(key, along + front, true);
      const room = kept - front - along;
      const stop = (v * v) / (2 * style.hardBrake);
      if (this.books.keptInside(key, along + front) && along + stop < stopAt) {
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
        const w = this.ahead.courtesyFor(s, d, rank, along);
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
      // Held at the line: no faster than it got there, so it doesn't stand still at speed.
      x1 = Math.max(along, gate);
      v1 = Math.min(v1, v, (x1 - along) / DT);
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

  grow(size: number): void {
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

  keepAt(d: number, rank: number, along: number, body: Body, firm = false): void {
    this.books.keepAt(d, rank, along, body, firm);
  }

  keepTrack(d: number, along: number, body: Body): void {
    this.books.keepTrack(d, along, body);
  }

  add(): number {
    return this.books.add();
  }

  routeMasks(d: number, next: number, after: ArrayLike<number>, afterCount: number): number {
    return this.books.routeMasks(d, next, after, afterCount);
  }

  index(): void {
    this.books.index();
  }

  leaves(d: number, n: number): number {
    return this.books.leaves(d, n);
  }

  usedIn(d: number, rank: number): number {
    return this.books.usedIn(d, rank);
  }

  takeRoom(d: number, rank: number, length: number): boolean {
    return this.books.takeRoom(d, rank, length);
  }

  keepFor(d: number, rank: number, body: Body): void {
    this.books.keepFor(d, rank, body);
  }

  pullOut(d: number, rank: number, body: Body): boolean {
    return this.books.pullOut(d, rank, body);
  }

  laneClear(d: number, rank: number, lo: number, hi: number, skip: number): boolean {
    return this.books.laneClear(d, rank, lo, hi, skip);
  }

  pullOutAt(d: number, rank: number, along: number, body: Body): boolean {
    return this.books.pullOutAt(d, rank, along, body);
  }

  useRoutes(driveTime: Float32Array, driveAfter: Float32Array, nextAfter: Int32Array): void {
    this.ahead.useRoutes(driveTime, driveAfter, nextAfter);
  }

  yieldsTo(
    s: number,
    d: number,
    n: number,
    t: number,
    a: number,
    b: number,
    inside: boolean,
  ): boolean {
    return this.priority.yieldsTo(s, d, n, t, a, b, inside);
  }
}
