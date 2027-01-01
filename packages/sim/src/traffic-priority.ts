import type { Connector } from './lanes.ts';
import { Standing, Turn } from './lanes.ts';
import type { DriveStyle } from './tuning.ts';
import {
  CAR_DRIVE,
  GIVE_WAY_GAP,
  INDICATE_REACH,
  JAM_DETOUR,
  JUNCTION_LOOK,
  LANE_CHANGE_LOOK,
  LANE_CHANGE_MIN,
  LANE_CHANGE_TIGHT_GAP,
  OVERTAKE_REACH,
  STOPPED_SPEED,
  STUCK_PUSH,
} from './tuning.ts';

import { CHOOSE_EVERY, Held, PRIORITY, STYLES, VehicleKind, idm } from './traffic-shared.ts';
import type { Traffic } from './traffic.ts';

/** Who goes first: queueing at a stop line, giving way at junctions and crossings, and which of two ways in is better. */
export class Priority {
  private readonly w: Traffic;
  /** Whether yieldsTo counts oncoming traffic still coming (yieldsBesidesOncoming turns it off). */
  private oncoming = true;

  constructor(w: Traffic) {
    this.w = w;
  }

  /**
   * The quick step for a vehicle stopped in a queue, writing its outputs
   * if it is one: standing, in one lane, with the vehicle ahead on its
   * street within its standstill gap (so following alone keeps it there:
   * the junction is the business of whoever is first), and not trying to
   * move over, turn off or detour this tick.
   * Exactly what step would do for it, without the rest.
   */
  queued(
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
    const next = this.w.next[s] ?? -1;
    const allowed = fixed || (mask & (1 << rank)) !== 0;
    if (
      // A bus's own stop; in the wrong lane (it may take another turn); held long near the junction (it may detour).
      (this.w.stop[s] ?? Infinity) < Infinity ||
      (!allowed && next >= 0) ||
      (gate - along <= JUNCTION_LOOK && (this.w.waited[s] ?? 0) >= JAM_DETOUR)
    ) {
      return false;
    }
    const want = this.w.want[s] ?? 0;
    if (
      !fixed &&
      count > 1 &&
      allowed &&
      (this.w.tick + (this.w.owner[s] ?? 0)) % CHOOSE_EVERY === 0
    ) {
      // Looking for a better lane this tick.
      return false;
    }
    const e = this.w.slotEntry[s] ?? 0;
    if (e <= (this.w.laneStart[this.w.lanes.key(d, rank)] ?? 0) || this.w.entryGhost[e - 1] !== 0) {
      return false;
    }
    const l = this.w.entrySlot[e - 1] ?? 0;
    const tail = (this.w.entryPos[e - 1] ?? 0) - (this.w.back[l] ?? 0);
    if (Math.max(tail - along - front, 0.05) > style.gap) {
      return false;
    }
    this.w.outEdge[s] = d;
    this.w.outAlong[s] = along;
    this.w.outSpeed[s] = 0;
    this.w.outLane[s] = rank;
    this.w.outLaneTo[s] = rank;
    this.w.outShift[s] = this.w.shift[s] ?? 0;
    this.w.outFrom[s] = this.w.from[s] ?? -1;
    this.w.outFromLane[s] = this.w.fromLane[s] ?? 0;
    this.w.outAccel[s] = 0;
    this.w.outIndicator[s] =
      want !== 0
        ? want > 0
          ? Turn.right
          : Turn.left
        : next >= 0 && gate - along < INDICATE_REACH
          ? this.w.lanes.turnKind(d, next)
          : 0;
    this.w.outHeld[s] = Held.following;
    return true;
  }

  /**
   * Whether s, about to go from d onto n, must wait for someone with
   * priority: in the junction already or getting there within GIVE_WAY_GAP,
   * on a way that crosses or joins its own. Trams first, then Road Lab's
   * priority road, then the right-hand rule; a left turn waits for oncoming
   * traffic. Vehicles stopped short of the junction don't count, so no one
   * waits for someone who's waiting too. Turning left at the lights with only oncoming traffic
   * to wait for, it may pull in and wait inside the junction instead (Creep).
   */
  mustYield(s: number, d: number, n: number, leave: number, enter: number, p: number): boolean {
    return (
      this.yields(s, d, n, leave, enter, p) &&
      !this.w.junctions.creep.enters(s, d, n, leave, enter, p)
    );
  }

  /** Whether s must wait for anyone but oncoming traffic still coming (mustYield's rules): a left turn's check before it creeps in. */
  yieldsBesidesOncoming(
    s: number,
    d: number,
    n: number,
    leave: number,
    enter: number,
    p: number,
  ): boolean {
    this.oncoming = false;
    const yields = this.yields(s, d, n, leave, enter, p);
    this.oncoming = true;
    return yields;
  }

  private yields(
    s: number,
    d: number,
    n: number,
    leave: number,
    enter: number,
    p: number,
  ): boolean {
    const lanes = this.w.lanes;
    const node = this.w.net.head[d] ?? 0;
    const tram = (this.w.kind[s] ?? 0) === VehicleKind.tram;
    // Those in the junction already: only if they'll be where its way crosses theirs when it gets there.
    const path =
      (this.w.flags[s] ?? 0) & 4
        ? (this.w.path[s] ?? null)
        : leave < 0 || enter < 0
          ? null
          : lanes.connectorByRank(d, leave, n, enter);
    if (path !== null && this.w.junctions.blockedOn(s, node, path, p) < Infinity) {
      return true;
    }
    if (lanes.standing[d] === Standing.none && !(!tram && this.w.loose.length > 0)) {
      return false;
    }
    const net = this.w.net;
    for (let i = net.inStart[node] ?? 0; i < (net.inStart[node + 1] ?? 0); i++) {
      const a = net.inEdges[i] ?? 0;
      if (a === d) {
        continue;
      }
      const count = lanes.lanes(a);
      for (let r = 0; r < count; r++) {
        const key = lanes.key(a, r);
        if (!this.w.ahead.isTouched(key)) {
          continue;
        }
        // The front of the lane: any in the junction already (ghosts), then the first still coming.
        const end = this.w.ahead.endOf(key);
        for (let e = this.w.laneStart[key] ?? 0; e < end; e++) {
          const t = this.w.entrySlot[e] ?? 0;
          const ghost = this.w.entryGhost[e] === 1;
          if (
            ghost &&
            path !== null &&
            ((this.w.flags[t] ?? 0) & 4) === 0 &&
            this.w.junctions.pathOf(t) !== null
          ) {
            // Already weighed by its conflict points.
            continue;
          }
          if (
            this.yieldsTo(
              s,
              d,
              n,
              t,
              a,
              ghost ? (this.w.edge[t] ?? -1) : (this.w.next[t] ?? -1),
              ghost,
            )
          ) {
            return true;
          }
          if (!ghost) {
            break;
          }
        }
      }
    }
    for (const t of this.w.loose) {
      if (t === s) {
        continue;
      }
      const at = this.w.edge[t] ?? 0;
      const from = this.w.from[t] ?? -1;
      if ((this.w.along[t] ?? 0) < 0 && from >= 0 && net.head[from] === node && from !== d) {
        if (this.yieldsTo(s, d, n, t, from, at, true)) {
          return true;
        }
      } else if (
        net.head[at] === node &&
        at !== d &&
        this.yieldsTo(s, d, n, t, at, this.w.next[t] ?? -1, false)
      ) {
        return true;
      }
    }
    return false;
  }

  /** Whether s (from d onto n) waits for t, coming from a onto b, in the junction already or not. */
  yieldsTo(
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
    const lanes = this.w.lanes;
    if (inside && b === (d ^ 1)) {
      // Through onto the street s is leaving, its back still out of the mouth beside s's lane:
      // nowhere s's way goes. (On a street shorter than a car, two waiting for each other there lock for good.)
      return false;
    }
    if (
      !inside &&
      (this.w.waited[s] ?? 0) >= STUCK_PUSH &&
      (this.w.kind[t] ?? 0) !== VehicleKind.tram
    ) {
      // Waited long enough behind a steady stream: it noses out into the next gap it sees.
      return false;
    }
    if (!inside) {
      // Only someone moving, and near enough to be there within the gap.
      const v = this.w.speed[t] ?? 0;
      if (v < STOPPED_SPEED) {
        return false;
      }
      const dist = lanes.laneLength(a) - (this.w.front[t] ?? 0) - (this.w.along[t] ?? 0);
      if (dist > v * GIVE_WAY_GAP) {
        return false;
      }
    }
    // Do the ways meet? Into the same street always; a right turn hugs its corner; head on, straight past each other.
    const mine = lanes.turnKind(d, n);
    const theirs = lanes.turnKind(a, b);
    const headOn = lanes.opposite(d, a);
    if (headOn && !inside && !this.oncoming && (this.w.kind[t] ?? 0) !== VehicleKind.tram) {
      return false;
    }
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
    const { planOf, phaseOf } = this.w.signals;
    const plan = planOf[d] ?? -1;
    if (plan >= 0 && plan === planOf[a] && phaseOf[d] !== phaseOf[a]) {
      // Under lights, someone coming on another phase has red: it stops for it, not s for them.
      return false;
    }
    // Who goes first: trams, then buses, then the priority road, then whoever has the other on their left.
    const kindMe = this.w.kind[s] ?? VehicleKind.car;
    const kindThem = this.w.kind[t] ?? VehicleKind.car;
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
  crossesInside(s: number, d: number, n: number, leave: number, enter: number, p: number): boolean {
    if ((this.w.flags[s] ?? 0) & 4 || leave < 0 || enter < 0) {
      return false;
    }
    const path = this.w.lanes.connectorByRank(d, leave, n, enter);
    return this.w.junctions.blockedOn(s, this.w.net.head[d] ?? 0, path, p) < Infinity;
  }

  /**
   * The nearest vehicle ahead of s that left `leave`'s lane `lane` into
   * `node`'s junction by another way, its back not yet clear of s's `own`
   * (null: s's way not picked yet, so anywhere in the junction): the gap to
   * its back, s being `p` metres into its way (less than 0 short of it).
   */
  firstOut(
    s: number,
    node: number,
    leave: number,
    lane: number,
    own: Connector | null,
    p: number,
  ): { gap: number; v: number } | null {
    const list = this.w.inJunction[node];
    if (list === undefined) {
      return null;
    }
    const front = this.w.front[s] ?? 0;
    let best: { gap: number; v: number } | null = null;
    for (const t of list) {
      if (t === s || this.w.from[t] !== leave || this.w.fromLane[t] !== lane) {
        continue;
      }
      const other = this.w.junctions.pathOf(t);
      if (other === null || other.p <= p || other.path.id === own?.id) {
        continue;
      }
      const tail = other.p - (this.w.back[t] ?? 0);
      if (own !== null && tail >= this.w.lanes.parting(other.path, own)) {
        continue;
      }
      const gap = tail - (p + front);
      if (best === null || gap < best.gap) {
        best = { gap, v: this.w.speed[t] ?? 0 };
      }
    }
    return best;
  }

  /**
   * Whether vehicle s, `along` metres into d, can move over into lane
   * `target`: a gap of at least `gap` metres either side, and neither it
   * nor the driver behind there has to brake harder than `brake`.
   */
  fits(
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
    const key = this.w.lanes.key(d, target);
    if (
      this.w.claimTick[key] === this.w.tick &&
      Math.abs((this.w.claimPos[key] ?? 0) - along) < 25
    ) {
      return false;
    }
    const front = this.w.front[s] ?? 0;
    const back = this.w.back[s] ?? 0;
    const touched = this.w.ahead.isTouched(key);
    if (!touched) {
      return true;
    }
    const ahead = this.w.ahead.aheadIn(key, along);
    const end = this.w.ahead.endOf(key);
    if (ahead >= 0) {
      const l = this.w.entrySlot[ahead] ?? 0;
      const room = (this.w.entryPos[ahead] ?? 0) - (this.w.back[l] ?? 0) - along - front;
      const stopped = v < STOPPED_SPEED && (this.w.speed[l] ?? 0) < STOPPED_SPEED;
      if (
        stopped
          ? room < LANE_CHANGE_TIGHT_GAP
          : room < gap || idm(v, v0, room, v - (this.w.speed[l] ?? 0), style) < -brake
      ) {
        return false;
      }
    }
    const behind = ahead >= 0 ? ahead + 1 : (this.w.laneStart[key] ?? 0);
    if (behind < end) {
      const f = this.w.entrySlot[behind] ?? 0;
      const room = along - back - (this.w.entryPos[behind] ?? 0) - (this.w.front[f] ?? 0);
      const vf = this.w.speed[f] ?? 0;
      if (vf < STOPPED_SPEED && v < STOPPED_SPEED) {
        // Both stopped (a queue): nosing in needs only a little room.
        if (room < LANE_CHANGE_TIGHT_GAP) {
          return false;
        }
        return true;
      }
      const fStyle = STYLES[this.w.kind[f] ?? 0] ?? CAR_DRIVE;
      const fv0 = Math.min(this.w.top[f] ?? Infinity, this.w.net.carSpeed[d] ?? 0);
      if (room < gap || idm(vf, fv0, room, vf - v, fStyle) < -brake) {
        return false;
      }
    }
    return true;
  }

  /**
   * A lane worth moving into, when it may: past a bus or tram stopped
   * ahead, to the kerb for a bus, or into a lane moving much better.
   * -1 for none.
   */
  better(
    s: number,
    d: number,
    rank: number,
    along: number,
    v: number,
    v0: number,
    mask: number,
    dist: number,
  ): number {
    const lanes = this.w.lanes;
    const count = lanes.lanes(d);
    const free = dist > LANE_CHANGE_LOOK;
    const ok = (r: number): boolean =>
      r >= 0 && r < count && (free || (mask & (1 << r)) !== 0) && dist > LANE_CHANGE_MIN * 2;
    const key = lanes.key(d, rank);
    const e = this.w.slotEntry[s] ?? 0;
    const start = this.w.laneStart[key] ?? 0;
    const keepRight = ((this.w.flags[s] ?? 0) & 2) !== 0;
    if (keepRight && ok(rank + 1) && (mask & (1 << (rank + 1))) !== 0) {
      return rank + 1;
    }
    if (e <= start || this.w.entryGhost[e - 1] === 1) {
      return -1;
    }
    const l = this.w.entrySlot[e - 1] ?? 0;
    const room = (this.w.entryPos[e - 1] ?? 0) - (this.w.back[l] ?? 0) - along;
    const vl = this.w.speed[l] ?? 0;
    if ((this.w.kind[l] ?? 0) !== VehicleKind.car && vl < STOPPED_SPEED && room < OVERTAKE_REACH) {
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
      const ahead = this.w.ahead.isTouched(other) ? this.w.ahead.aheadIn(other, along) : -1;
      const otherRoom =
        ahead < 0
          ? Infinity
          : (this.w.entryPos[ahead] ?? 0) -
            (this.w.back[this.w.entrySlot[ahead] ?? 0] ?? 0) -
            along;
      if (otherRoom > 2 * room + 15) {
        return r;
      }
    }
    return -1;
  }
}
