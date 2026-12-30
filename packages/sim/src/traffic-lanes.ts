import {
  ALL,
  MAX_AHEAD,
  NO_LANE,
  PULL_OUT_LOOK,
  SHORT_STREET,
  STYLES,
  VehicleKind,
} from './traffic-shared.ts';
import type { Body } from './crossings.ts';
import { CAR_DRIVE, JUNCTION_ROOM, LANE_CHANGE_LOOK, LANE_CHANGE_MIN } from './tuning.ts';

import type { Traffic } from './traffic.ts';

/** What each lane holds this tick: the vehicles on it, the room they use, and who may pull out or in. */
export class LaneBooks {
  private readonly w: Traffic;

  constructor(w: Traffic) {
    this.w = w;
  }

  /**
   * Before run(): a car waiting at the kerb beside lane `rank` of d, `along`
   * metres in, to pull out. Whoever comes up behind it in that lane stops
   * short and lets it out (see pullOutAt), unless too close to stop.
   */
  keepAt(d: number, rank: number, along: number, body: Body, firm = false): void {
    const key = this.w.lanes.key(d, rank);
    const kept = firm ? this.w.keptHard : this.w.kept;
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
    const list = this.w.keptTrack.get(d) ?? [];
    list.push(along - body.back - CAR_DRIVE.gap, along + body.front);
    this.w.keptTrack.set(d, list);
  }

  /** The nearest place a car at the kerb is let out from (keepAt) ahead of a front `head` metres into lane key, Infinity for none. */
  keptAhead(key: number, head: number, firm = false): number {
    const list = (firm ? this.w.keptHard : this.w.kept).get(key);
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
  keptInside(key: number, head: number): boolean {
    const list = this.w.keptHard.get(key);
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
    const p = this.w.spec;
    const s = this.w.count++;
    if (s >= this.w.capacity) {
      this.w.grow(Math.max(256, this.w.capacity * 2));
    }
    const lanes = this.w.lanes;
    const d = p.edge;
    this.w.owner[s] = p.owner;
    this.w.kind[s] = p.kind;
    this.w.edge[s] = d;
    this.w.along[s] = p.along;
    this.w.speed[s] = p.speed;
    this.w.from[s] = p.from;
    this.w.fromLane[s] = p.fromLane;
    this.w.bodyOf[s] = p.body;
    this.w.front[s] = p.body.front;
    this.w.back[s] = p.body.back;
    this.w.top[s] = p.top;
    this.w.next[s] = p.next;
    this.w.nextLane[s] = p.nextLane;
    this.w.connector[s] = p.connector;
    this.w.fromConnector[s] = p.fromConnector;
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
      want = p.nextMask !== 0 ? p.nextMask : this.w.routeWant;
    }
    if (mask === 0) {
      // No lane links onto next (a bus line's turn Road Lab has none for): any lane goes.
      mask = ALL;
    }
    this.w.mask[s] = mask;
    this.w.nextMask[s] = want;
    this.w.stop[s] = p.stop;
    this.w.waited[s] = p.waited;
    this.w.dest[s] = p.dest;
    this.w.afterCount[s] = p.fixed ? 0 : p.afterCount;
    for (let k = 0; k < p.afterCount; k++) {
      this.w.afters[s * MAX_AHEAD + k] = p.after[k] ?? -1;
    }
    this.w.flags[s] = (p.reroute ? 1 : 0) | (p.keepRight ? 2 : 0) | (p.fixed ? 4 : 0);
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
    this.w.lane[s] = lane;
    this.w.laneTo[s] = laneTo;
    this.w.shift[s] = laneTo === lane ? 0 : p.shift;
    this.w.want[s] = 0;
    return s;
  }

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
      const leave = this.w.junctions.leaveMask(a, b);
      const through = this.w.junctions.throughMask(a, b, leave, want);
      want = through !== 0 ? through : leave;
    }
    this.w.routeWant = want;
    let mask = this.w.junctions.leaveMask(d, next);
    if (mask === 0) {
      mask = ALL;
    }
    if (want !== ALL && this.w.lanes.laneLength(next) < SHORT_STREET) {
      // Too short a street next to move over on: be in a lane for what comes after it already.
      const through = this.w.junctions.throughMask(d, next, mask, want);
      if (through !== 0) {
        mask = through;
      }
    }
    return mask;
  }

  /** Sorts the vehicles added into their lanes. Call once, after every add. */
  index(): void {
    const lanes = this.w.lanes;
    const n = this.w.count;
    const start = this.w.laneStart;
    // Clear what the last tick touched.
    for (let k = 0; k < this.w.touchedCount; k++) {
      const key = this.w.touched[k] ?? 0;
      start[key] = 0;
      this.w.laneFill[key] = 0;
    }
    this.w.touchedCount = 0;
    let entries = 0;
    const touch = (key: number): void => {
      if ((start[key] ?? 0) === 0) {
        this.w.touched[this.w.touchedCount++] = key;
      }
      start[key] = (start[key] ?? 0) + 1;
      entries++;
    };
    for (let s = 0; s < n; s++) {
      const lane = this.w.lane[s] ?? -1;
      if (lane < 0) {
        // A tram gone onto its own track still stands in the lane it left, back to its tail.
        if (this.w.junctions.ghosted(s)) {
          touch(lanes.key(this.w.from[s] ?? 0, this.w.fromLane[s] ?? 0));
        }
        continue;
      }
      const d = this.w.edge[s] ?? 0;
      touch(lanes.key(d, lane));
      const to = this.w.laneTo[s] ?? lane;
      if (to !== lane) {
        touch(lanes.key(d, to));
      }
      if (this.w.junctions.ghosted(s)) {
        touch(lanes.key(this.w.from[s] ?? 0, this.w.fromLane[s] ?? 0));
      }
    }
    if (this.w.entrySlot.length < entries) {
      const size = Math.ceil(entries * 1.5);
      this.w.entrySlot = new Int32Array(size);
      this.w.entryPos = new Float64Array(size);
      this.w.entryGhost = new Uint8Array(size);
    }
    // Counts into starts, lane by lane in key order so lists sit in that order.
    const keys = this.w.touched.subarray(0, this.w.touchedCount);
    let at = 0;
    for (const key of keys) {
      const c = start[key] ?? 0;
      start[key] = at;
      this.w.laneFill[key] = at;
      at += c;
    }
    const place = (key: number, s: number, pos: number, ghost: number): void => {
      const e = this.w.laneFill[key] ?? 0;
      this.w.laneFill[key] = e + 1;
      this.w.entrySlot[e] = s;
      this.w.entryPos[e] = pos;
      this.w.entryGhost[e] = ghost;
    };
    for (let s = 0; s < n; s++) {
      const lane = this.w.lane[s] ?? -1;
      if (lane < 0) {
        if (this.w.junctions.ghosted(s)) {
          const from = this.w.from[s] ?? 0;
          const pos =
            lanes.laneLength(from) + this.w.junctions.connFrom(s) + (this.w.along[s] ?? 0);
          place(lanes.key(from, this.w.fromLane[s] ?? 0), s, pos, 1);
        }
        continue;
      }
      const d = this.w.edge[s] ?? 0;
      const x = this.w.along[s] ?? 0;
      place(lanes.key(d, lane), s, x, 0);
      const to = this.w.laneTo[s] ?? lane;
      if (to !== lane) {
        place(lanes.key(d, to), s, x, 0);
      }
      if (this.w.junctions.ghosted(s)) {
        const from = this.w.from[s] ?? 0;
        const leave = this.w.fromLane[s] ?? 0;
        const pos = lanes.laneLength(from) + this.w.junctions.connFrom(s) + x;
        place(lanes.key(from, leave), s, pos, 1);
      }
    }
    // Front first in each lane (insertion sort: lanes are short), then who is where.
    this.w.slotEntry2.fill(-1, 0, n);
    // Off the lanes (trams on their own track): checked separately for giving way.
    this.w.loose.length = 0;
    this.w.trams.length = 0;
    for (const node of this.w.junctionsUsed) {
      const list = this.w.inJunction[node];
      if (list !== undefined) {
        list.length = 0;
      }
    }
    this.w.junctionsUsed.length = 0;
    for (let s = 0; s < n; s++) {
      if ((this.w.kind[s] ?? 0) === VehicleKind.tram) {
        this.w.trams.push(s);
      }
      if ((this.w.lane[s] ?? -1) === NO_LANE) {
        this.w.loose.push(s);
      } else if (this.w.junctions.pathOf(s) !== null) {
        const node = this.w.net.head[this.w.from[s] ?? 0] ?? 0;
        let list = this.w.inJunction[node];
        if (list === undefined) {
          list = [];
          this.w.inJunction[node] = list;
        }
        if (list.length === 0) {
          this.w.junctionsUsed.push(node);
        }
        list.push(s);
      }
    }
    for (const key of keys) {
      const a = start[key] ?? 0;
      const b = this.w.laneFill[key] ?? a;
      for (let i = a + 1; i < b; i++) {
        const slot = this.w.entrySlot[i] ?? 0;
        const pos = this.w.entryPos[i] ?? 0;
        const ghost = this.w.entryGhost[i] ?? 0;
        let j = i - 1;
        while (
          j >= a &&
          ((this.w.entryPos[j] ?? 0) < pos ||
            ((this.w.entryPos[j] ?? 0) === pos && (this.w.entrySlot[j] ?? 0) > slot))
        ) {
          this.w.entrySlot[j + 1] = this.w.entrySlot[j] ?? 0;
          this.w.entryPos[j + 1] = this.w.entryPos[j] ?? 0;
          this.w.entryGhost[j + 1] = this.w.entryGhost[j] ?? 0;
          j--;
        }
        this.w.entrySlot[j + 1] = slot;
        this.w.entryPos[j + 1] = pos;
        this.w.entryGhost[j + 1] = ghost;
      }
      let used = 0;
      for (let i = a; i < b; i++) {
        if (this.w.entryGhost[i] === 1) {
          continue;
        }
        const slot = this.w.entrySlot[i] ?? 0;
        const style = STYLES[this.w.kind[slot] ?? 0] ?? CAR_DRIVE;
        used += (this.w.front[slot] ?? 0) + (this.w.back[slot] ?? 0) + style.gap;
        if (this.w.lane[slot] === key - lanes.key(this.w.edge[slot] ?? 0, 0)) {
          this.w.slotEntry[slot] = i;
        } else {
          this.w.slotEntry2[slot] = i;
        }
      }
      this.setUsed(key, used);
    }
    // Who must move over before the end of their street, for the drivers beside them.
    for (let s = 0; s < n; s++) {
      const lane = this.w.lane[s] ?? -1;
      if (lane < 0 || this.w.laneTo[s] !== lane || (this.w.flags[s] ?? 0) & 4) {
        continue;
      }
      const mask = this.w.mask[s] ?? ALL;
      if ((mask & (1 << lane)) !== 0) {
        continue;
      }
      const d = this.w.edge[s] ?? 0;
      const gate = Math.max(0, this.w.lanes.laneLength(d) - (this.w.front[s] ?? 0));
      if (gate - LANE_CHANGE_MIN - (this.w.along[s] ?? 0) > LANE_CHANGE_LOOK) {
        continue;
      }
      const way = this.w.junctions.towards(mask, lane, lanes.lanes(d));
      if (way !== 0) {
        this.w.want[s] = way;
        const key = lanes.key(d, lane + way);
        this.w.wantInto[key] = this.w.tick;
      }
    }
  }

  /** The ranks of d that lead onto n, as a bit mask. */
  leaves(d: number, n: number): number {
    return this.w.junctions.leaveMask(d, n);
  }

  /** Metres of lane rank `rank` of d taken this tick. */
  usedIn(d: number, rank: number): number {
    return this.usedOf(this.w.lanes.key(d, rank));
  }

  /**
   * Whether a vehicle `length` metres long (gap included) can start into
   * lane `rank` of d from the kerb; if so the room is taken.
   */
  takeRoom(d: number, rank: number, length: number): boolean {
    const key = this.w.lanes.key(d, rank);
    const used = this.usedOf(key);
    if (used > 0 && used + length > this.w.lanes.laneLength(d)) {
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
    const key = this.w.lanes.key(d, rank);
    this.w.entering[key] =
      this.w.junctions.enteringOf(key) + body.front + body.back + CAR_DRIVE.gap;
    this.w.enteringTick[key] = this.w.tick;
  }

  pullOut(d: number, rank: number, body: Body): boolean {
    const key = this.w.lanes.key(d, rank);
    if (this.w.enteredTick[key] === this.w.tick) {
      return false;
    }
    if (this.w.ahead.isTouched(key)) {
      const last = this.w.ahead.endOf(key) - 1;
      const l = this.w.entrySlot[last] ?? 0;
      const tail = (this.w.entryPos[last] ?? 0) - (this.w.back[l] ?? 0);
      if (tail < body.front + CAR_DRIVE.gap + JUNCTION_ROOM) {
        return false;
      }
    }
    this.w.enteredTick[key] = this.w.tick;
    return true;
  }

  /**
   * After run(): whether nobody but slot `skip` takes up any of lane `rank` of
   * d from `lo` to `hi` metres in, or is coming up on it from behind with less
   * than PULL_OUT_LOOK seconds of its speed to spare.
   */
  laneClear(d: number, rank: number, lo: number, hi: number, skip: number): boolean {
    const key = this.w.lanes.key(d, rank);
    if (!this.w.ahead.isTouched(key)) {
      return true;
    }
    for (let k = this.w.laneStart[key] ?? 0; k < this.w.ahead.endOf(key); k++) {
      const l = this.w.entrySlot[k] ?? 0;
      const pos = this.w.entryPos[k] ?? 0;
      const ahead =
        pos + (this.w.front[l] ?? 0) + (pos < lo ? (this.w.speed[l] ?? 0) * PULL_OUT_LOOK : 0);
      if (l !== skip && ahead > lo && pos - (this.w.back[l] ?? 0) < hi) {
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
    const key = this.w.lanes.key(d, rank);
    if (!this.w.ahead.isTouched(key)) {
      return true;
    }
    const gap = CAR_DRIVE.gap;
    for (let k = this.w.laneStart[key] ?? 0; k < this.w.ahead.endOf(key); k++) {
      const l = this.w.entrySlot[k] ?? 0;
      const pos = this.w.entryPos[k] ?? 0;
      if (pos >= along) {
        if (pos - (this.w.back[l] ?? 0) < along + body.front + gap) {
          return false;
        }
      } else if (
        pos + (this.w.front[l] ?? 0) + (this.w.speed[l] ?? 0) * PULL_OUT_LOOK + gap >
        along - body.back
      ) {
        return false;
      }
    }
    return true;
  }

  usedOf(key: number): number {
    return this.w.usedTick[key] === this.w.tick ? (this.w.used[key] ?? 0) : 0;
  }

  setUsed(key: number, metres: number): void {
    this.w.usedTick[key] = this.w.tick;
    this.w.used[key] = metres;
  }
}
