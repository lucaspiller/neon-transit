import {
  ALL,
  CONFLICT_MARGIN,
  CONFLICT_ROOM,
  MAX_AHEAD,
  MIN_SPACING,
  NO_LANE,
  PICK_LANE,
  STYLES,
  eta,
} from './traffic-shared.ts';
import type { Connector } from './lanes.ts';
import { CAR_DRIVE, JUNCTION_ROOM, STOPPED_SPEED, STUCK_PUSH } from './tuning.ts';

import type { Traffic } from './traffic.ts';
import { Creep } from './traffic-creep.ts';

/** Junctions for one vehicle: the path through, who is in the way, and whether there is room on the street beyond. */
export class Junctions {
  private readonly w: Traffic;

  /** Left turns at the lights waiting inside the junction for oncoming traffic. */
  readonly creep: Creep;

  constructor(w: Traffic) {
    this.w = w;
    this.creep = new Creep(w);
  }

  /**
   * Whether s can go through the junction into lane `enter` of n and stop
   * there clear of it, behind whoever is at the back of it and whoever else
   * is going in this tick, its back clear of n's crossing. A street too short
   * to wait on (the link between two halves of a big junction) counts as part
   * of the junction: then it's whether there's room on the street after it,
   * as far as the route is known (`depth` into the streets after `next`; -1
   * for none known). Once s has waited long enough, the end of its way
   * through the junction that no one else's way comes near counts as room
   * too (see freeEnd). A bend is no junction: no one crosses it, so s may stand
   * in it, its back out over the bend and the street or short link (`before`
   * metres of it clear of the junction behind) it came from.
   */
  roomFor(s: number, n: number, enter: number, depth = 0, before = 0): boolean {
    if (enter < 0) {
      return true;
    }
    const key = this.w.lanes.key(n, enter);
    const entering = this.enteringOf(key);
    const touched = this.w.ahead.isTouched(key);
    const style = STYLES[this.w.kind[s] ?? 0] ?? CAR_DRIVE;
    // Waited long enough, it takes any room its length fits in, over the crossing too.
    const pushy = (this.w.waited[s] ?? 0) >= STUCK_PUSH;
    const need =
      (this.w.front[s] ?? 0) +
      (this.w.back[s] ?? 0) +
      (pushy ? MIN_SPACING : style.gap + JUNCTION_ROOM);
    const bend = this.bendInto(n);
    const lanes = this.w.lanes;
    const extra =
      bend >= 0
        ? before + (lanes.laneFromNode[bend ^ 1] ?? 0) + (lanes.laneFromNode[n] ?? 0)
        : pushy && depth <= 0
          ? this.freeEnd(n, enter)
          : 0;
    const clear = pushy || bend >= 0 ? 0 : Math.max(0, this.w.crossings.clearAfter(n));
    const length = lanes.laneLength(n) + (this.w.front[s] ?? 0) + extra;
    // Straight from its own street round a bend, its back can stay where it is: it goes when it
    // gets its gap and a little further, and waits on n for the junction after.
    const round = bend >= 0 && depth <= 0;
    if (length - clear < need && !round) {
      // Too short to wait on: no one standing in it, and room beyond.
      if (touched) {
        const l = this.w.entrySlot[this.w.ahead.endOf(key) - 1] ?? 0;
        if ((this.w.speed[l] ?? 0) < STOPPED_SPEED) {
          return false;
        }
      }
      const count = depth >= 0 ? (this.w.afterCount[s] ?? 0) : 0;
      if (depth < 0 || depth >= count) {
        return true;
      }
      const m = this.w.afters[s * MAX_AHEAD + depth] ?? -1;
      if (m < 0) {
        return true;
      }
      const links = this.w.lanes.links(n, m);
      let any = false;
      for (let k = 0; k < links.length; k += 2) {
        if (links[k] === enter) {
          any = true;
          if (
            this.roomFor(s, m, links[k + 1] ?? 0, depth + 1, extra + lanes.laneLength(n) - clear)
          ) {
            return true;
          }
        }
      }
      return !any;
    }
    if (!touched && entering === 0) {
      return true;
    }
    const want = round ? need - (this.w.front[s] ?? 0) - (this.w.back[s] ?? 0) : need;
    // Room once everyone in it has closed up...
    if (this.w.books.usedOf(key) + want + clear > length) {
      return false;
    }
    if (!touched) {
      return true;
    }
    // ...and behind whoever is at the back of it, if they're stopped there.
    const last = this.w.ahead.endOf(key) - 1;
    const l = this.w.entrySlot[last] ?? 0;
    if ((this.w.speed[l] ?? 0) >= STOPPED_SPEED) {
      return true;
    }
    const tail = (this.w.entryPos[last] ?? 0) - (this.w.back[l] ?? 0) + extra;
    return Math.min(tail, length) - entering - clear >= want;
  }

  /** Per lane key, freeEnd's answer (NaN until asked). */
  private ends = new Float64Array(0);

  /**
   * Metres at the end of every way through n's tail junction into lane `enter`
   * of n that no way into another lane comes near: a car that has waited long
   * enough may stand there, its back out of the lane, and hold no one up.
   */
  freeEnd(n: number, enter: number): number {
    const lanes = this.w.lanes;
    const key = lanes.key(n, enter);
    if (this.ends.length <= key) {
      const grown = new Float64Array(Math.max(key + 1, this.ends.length * 2)).fill(NaN);
      grown.set(this.ends);
      this.ends = grown;
    }
    const kept = this.ends[key] ?? NaN;
    if (!Number.isNaN(kept)) {
      return kept;
    }
    const net = this.w.net;
    const node = net.tail[n] ?? 0;
    const into: Connector[] = [];
    const others: Connector[] = [];
    for (let i = net.inStart[node] ?? 0; i < (net.inStart[node + 1] ?? 0); i++) {
      const d = net.inEdges[i] ?? 0;
      for (let j = net.outStart[node] ?? 0; j < (net.outStart[node + 1] ?? 0); j++) {
        const o = net.outEdges[j] ?? 0;
        const links = lanes.links(d, o);
        for (let k = 0; k < links.length; k += 2) {
          const to = links[k + 1] ?? 0;
          const path = lanes.connectorByRank(d, links[k] ?? 0, o, to);
          if (path.length > 0) {
            (o === n && to === enter ? into : others).push(path);
          }
        }
      }
    }
    let free = into.length > 0 ? Infinity : 0;
    for (const path of into) {
      let end = 0;
      for (const other of others) {
        end = Math.max(end, lanes.conflict(path, other)?.[1] ?? 0);
      }
      free = Math.min(free, path.length - end);
    }
    this.ends[key] = free;
    return free;
  }

  /**
   * The way into n through its tail node when that node is a bend: n's street
   * and one other meet there, with no lights. -1 otherwise.
   */
  bendInto(n: number): number {
    const net = this.w.net;
    const node = net.tail[n] ?? 0;
    if ((net.signal[node] ?? 0) !== 0) {
      return -1;
    }
    let into = -1;
    for (let i = net.inStart[node] ?? 0; i < (net.inStart[node + 1] ?? 0); i++) {
      const e = net.inEdges[i] ?? 0;
      if (e === (n ^ 1)) {
        continue;
      }
      if (into >= 0) {
        return -1;
      }
      into = e;
    }
    for (let i = net.outStart[node] ?? 0; i < (net.outStart[node + 1] ?? 0); i++) {
      const e = net.outEdges[i] ?? 0;
      if (e !== n && e !== (into ^ 1)) {
        return -1;
      }
    }
    return into;
  }

  /**
   * Where vehicle s, `p` metres into `path` through `node`'s junction (less
   * than 0 short of it), must keep its front short of: where its way meets
   * that of someone else in the junction who is there first or gets there
   * first. Infinity when nothing holds it.
   */
  blockedOn(s: number, node: number, path: Connector, p: number): number {
    const list = this.w.inJunction[node];
    if (list === undefined || list.length === 0) {
      return Infinity;
    }
    const lanes = this.w.lanes;
    const front = this.w.front[s] ?? 0;
    const back = this.w.back[s] ?? 0;
    const v = this.w.speed[s] ?? 0;
    const accel = (STYLES[this.w.kind[s] ?? 0] ?? CAR_DRIVE).accel;
    const waited = this.w.waited[s] ?? 0;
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
      const tFront = this.w.front[t] ?? 0;
      const tBack = this.w.back[t] ?? 0;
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
      if (lanes.opposite(this.creep.arm(s), this.w.from[t] ?? -1) && this.creep.waiting(t, node)) {
        // A left turn waiting in here for oncoming traffic, s among it, short of their meeting: s goes first.
        continue;
      }
      const vt = this.w.speed[t] ?? 0;
      // Stuck long enough: goes first past anyone standing short of it who has waited less, so a
      // ring of cars each waiting on the next breaks up (next tick it is in, and they wait for it).
      const tWaited = this.w.waited[t] ?? 0;
      if (
        waited >= STUCK_PUSH &&
        vt < STOPPED_SPEED &&
        ((this.w.flags[t] ?? 0) & 4) === 0 &&
        (tWaited < waited || (tWaited === waited && t > s))
      ) {
        continue;
      }
      const at = (STYLES[this.w.kind[t] ?? 0] ?? CAR_DRIVE).accel;
      const etaMe = eta(-mine, v, path.speed, accel);
      const etaThem = eta(-theirs, vt, other.path.speed, at);
      const clear = eta(tOut - (tp - tBack), vt, other.path.speed, at);
      if (clear + CONFLICT_MARGIN <= etaMe) {
        // Through before it gets there.
        continue;
      }
      const tram = ((this.w.flags[s] ?? 0) & 4) !== 0;
      const theirTram = ((this.w.flags[t] ?? 0) & 4) !== 0;
      if (theirTram && !tram) {
        // A tram goes first, whoever gets there first.
        hold = Math.min(hold, sIn);
        continue;
      }
      if (tram && !theirTram) {
        // Short of its way still: the car waits for the tram.
        continue;
      }
      if (etaThem < etaMe || (etaThem === etaMe && t < s)) {
        hold = Math.min(hold, sIn);
      }
    }
    return Math.min(hold, this.creep.holdAt(s, node, path, p));
  }

  /** Vehicle s's connector through the junction it's in and metres into it, or null when it's not in one on a lane's connector. */
  pathOf(s: number): { path: Connector; p: number } | null {
    // The same till the next index (vehicles only move once all have stepped): once per slot.
    if (this.pathRound[s] === this.round) {
      return this.paths[s] ?? null;
    }
    if (s >= this.pathRound.length) {
      const grown = new Int32Array(Math.max(256, 2 * s + 2));
      grown.set(this.pathRound);
      this.pathRound = grown;
    }
    const found = this.findPath(s);
    this.paths[s] = found;
    this.pathRound[s] = this.round;
    return found;
  }

  /** Counts up each time the vehicles are indexed afresh: paths found before are stale. */
  round = 1;
  /** Per slot, the round its path was found in, and what it was (see pathOf). */
  private pathRound = new Int32Array(0);
  private readonly paths: ({ path: Connector; p: number } | null)[] = [];

  private findPath(s: number): { path: Connector; p: number } | null {
    const from = this.w.from[s] ?? -1;
    const d = this.w.edge[s] ?? 0;
    const lane = this.w.lane[s] ?? -1;
    const leave = this.w.fromLane[s] ?? -1;
    const along = this.w.along[s] ?? 0;
    if (from < 0 || from === d || along - (this.w.back[s] ?? 0) >= 0) {
      return null;
    }
    // A tram on its rails, on its own track or a street's lanes: others wait for it.
    const rails = this.w.fromPath[s] ?? null;
    if (rails !== null) {
      return rails.length > 0 ? { path: rails, p: rails.length + along } : null;
    }
    if (lane < 0 || leave < 0) {
      return null;
    }
    const path = this.w.lanes.connectorByRank(from, leave, d, lane);
    return path.length > 0 ? { path, p: path.length + along } : null;
  }

  enteringOf(key: number): number {
    return this.w.enteringTick[key] === this.w.tick ? (this.w.entering[key] ?? 0) : 0;
  }

  /** The lane vehicle s turns into on n, leaving d by rank `leave`: lane links that lead on, then the emptier. */
  enterRank(s: number, d: number, leave: number, n: number): number {
    const fixed = this.w.nextLane[s] ?? PICK_LANE;
    if (fixed !== PICK_LANE) {
      return fixed;
    }
    const lanes = this.w.lanes;
    const links = lanes.links(d, n);
    if (links.length === 0) {
      return n === (d ^ 1) ? 0 : Math.max(0, lanes.lanes(n) - 1);
    }
    const want = this.w.nextMask[s] ?? ALL;
    const keepRight = ((this.w.flags[s] ?? 0) & 2) !== 0;
    let best = -1;
    let bestScore = Infinity;
    for (let k = 0; k < links.length; k += 2) {
      if (links[k] !== leave) {
        continue;
      }
      const enter = links[k + 1] ?? 0;
      const score =
        ((want & (1 << enter)) !== 0 ? 0 : 1e6) +
        this.w.books.usedOf(lanes.key(n, enter)) -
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
  connNext(s: number, d: number, leave: number, n: number, enter: number): number {
    if ((this.w.flags[s] ?? 0) & 4 || leave < 0 || enter < 0) {
      return this.w.connector[s] ?? 0;
    }
    return this.w.lanes.connectorByRank(d, leave, n, enter).length;
  }

  /** Metres of the connector vehicle s came through onto its edge. */
  connFrom(s: number): number {
    const lane = this.w.lane[s] ?? -1;
    const leave = this.w.fromLane[s] ?? -1;
    if ((this.w.flags[s] ?? 0) & 4 || leave < 0 || lane < 0) {
      return this.w.fromConnector[s] ?? 0;
    }
    return this.w.lanes.connectorByRank(this.w.from[s] ?? 0, leave, this.w.edge[s] ?? 0, lane)
      .length;
  }

  /** Whether vehicle s is through a junction with its back still in it, so it's in the way at the end of the lane it left. */
  ghosted(s: number): boolean {
    const from = this.w.from[s] ?? -1;
    return (
      from >= 0 &&
      from !== this.w.edge[s] &&
      (this.w.fromLane[s] ?? -1) >= 0 &&
      ((this.w.lane[s] ?? -1) >= 0 || (this.w.lane[s] ?? -1) === NO_LANE) &&
      (this.w.along[s] ?? 0) - (this.w.back[s] ?? 0) < 0
    );
  }

  /** Bit mask of the ranks of d that lane links take onto n; every lane when none do. */
  leaveMask(d: number, n: number): number {
    return this.w.lanes.leaveMask(d, n);
  }

  /** The ranks in `mask` of d with a lane link onto n into a rank in `after`; ALL in, ALL out. */
  throughMask(d: number, n: number, mask: number, after: number): number {
    if (after === ALL) {
      return mask;
    }
    const links = this.w.lanes.links(d, n);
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
  towards(mask: number, rank: number, count: number): number {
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
}
