import { ALL } from './traffic-shared.ts';
import {
  COURTESY_REACH,
  DETOUR_EXTRA,
  DETOUR_LOOK,
  DETOUR_STRETCH,
  LANE_CHANGE_TIGHT_GAP,
  STOPPED_SPEED,
} from './tuning.ts';

import type { Traffic } from './traffic.ts';

/** What a vehicle sees ahead of it on its lane, and the choices that come from it: routes, detours and courtesy. */
export class LookAhead {
  private readonly w: Traffic;

  constructor(w: Traffic) {
    this.w = w;
  }

  /**
   * The seconds to drive each directed edge, and on from the end of each to
   * each zone with the way there (RouteTable.driveAfter, nextAfter), for detours.
   */
  useRoutes(driveTime: Float32Array, driveAfter: Float32Array, nextAfter: Int32Array): void {
    this.w.driveTime = driveTime;
    this.w.driveAfter = driveAfter;
    this.w.nextAfter = nextAfter;
  }

  /**
   * Whether s's way on from n comes back through `node` within DETOUR_LOOK
   * streets: round the block, or into a dead end to turn, to the junction it
   * left. As a detour from there that only goes round to the same queue.
   */
  comesBack(s: number, n: number, node: number): boolean {
    const dz = this.w.dest[s] ?? -1;
    if (dz < 0) {
      return false;
    }
    const net = this.w.net;
    const base = dz * 2 * net.edgeCount;
    let e = n;
    for (let k = 0; k < DETOUR_LOOK && e >= 0; k++) {
      if (net.head[e] === node) {
        return true;
      }
      e = this.w.nextAfter[base + e] ?? -1;
    }
    return false;
  }

  /** Seconds from the start of n to s's destination, by turns cars can make; Infinity when not known. */
  costVia(s: number, n: number): number {
    const dz = this.w.dest[s] ?? -1;
    if (dz < 0) {
      return Infinity;
    }
    const D = 2 * this.w.net.edgeCount;
    return (this.w.driveTime[n] ?? Infinity) + (this.w.driveAfter[dz * D + n] ?? Infinity);
  }

  /**
   * The best way on from d other than `not` that lane `rank` leads to and
   * has room now, not back, and not much longer than `not`; -1 for none.
   */
  detour(s: number, d: number, rank: number, not: number): number {
    const net = this.w.net;
    const node = net.head[d] ?? 0;
    const was = this.w.nextMask[s] ?? ALL;
    const limit = this.costVia(s, not) * DETOUR_STRETCH + DETOUR_EXTRA;
    let best = -1;
    let bestCost = limit;
    for (let i = net.outStart[node] ?? 0; i < (net.outStart[node + 1] ?? 0); i++) {
      const n = net.outEdges[i] ?? 0;
      if (n === not || n === (d ^ 1) || (net.carSpeed[n] ?? 0) <= 0) {
        continue;
      }
      const cost = this.costVia(s, n);
      if (cost <= bestCost && this.comesBack(s, n, node)) {
        continue;
      }
      if (!(cost <= bestCost)) {
        continue;
      }
      const links = this.w.lanes.links(d, n);
      for (let k = 0; k < links.length; k += 2) {
        if (links[k] === rank) {
          this.w.nextMask[s] = ALL;
          if (this.w.junctions.roomFor(s, n, this.w.junctions.enterRank(s, d, rank, n), -1)) {
            best = n;
            bestCost = cost;
          }
          break;
        }
      }
    }
    this.w.nextMask[s] = was;
    return best;
  }

  /**
   * Another way on from d that lane `rank` leads to for vehicle s, the
   * quickest (costVia; ties, and a bus, which has none, to the first),
   * avoiding a turn back; -1 for none.
   */
  otherTurn(s: number, d: number, rank: number): number {
    const net = this.w.net;
    const node = net.head[d] ?? 0;
    let back = -1;
    let best = -1;
    let bestCost = Infinity;
    for (let i = net.outStart[node] ?? 0; i < (net.outStart[node + 1] ?? 0); i++) {
      const n = net.outEdges[i] ?? 0;
      if ((net.carSpeed[n] ?? 0) <= 0) {
        continue;
      }
      const links = this.w.lanes.links(d, n);
      for (let k = 0; k < links.length; k += 2) {
        if (links[k] === rank) {
          if (n === (d ^ 1)) {
            back = n;
          } else {
            const cost = Math.min(this.costVia(s, n), Number.MAX_VALUE);
            if (best < 0 || cost < bestCost) {
              best = n;
              bestCost = cost;
            }
          }
          break;
        }
      }
    }
    return best >= 0 ? best : back;
  }

  /** The end (exclusive) of lane key's entries. */
  endOf(key: number): number {
    return this.w.laneFill[key] ?? this.w.laneStart[key] ?? 0;
  }

  /** The entry just ahead of `pos` in lane key (the last with a greater position), -1 for none. */
  aheadIn(key: number, pos: number): number {
    const a = this.w.laneStart[key] ?? 0;
    let lo = a;
    let hi = this.endOf(key);
    // First entry at or behind pos.
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.w.entryPos[mid] ?? 0) > pos) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo > a ? lo - 1 : -1;
  }

  isTouched(key: number): boolean {
    // A lane with entries has start <= fill and was cleared to 0 otherwise; check the fill moved.
    const a = this.w.laneStart[key] ?? 0;
    const b = this.w.laneFill[key] ?? 0;
    if (b > a) {
      return true;
    }
    return false;
  }

  /**
   * The nearest driver ahead of vehicle s in a lane beside it, within
   * COURTESY_REACH, who needs to move into rank `rank`: its entry, or -1.
   */
  courtesyFor(s: number, d: number, rank: number, along: number): number {
    const lanes = this.w.lanes;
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
      const a = this.w.laneStart[key] ?? 0;
      let e = this.aheadIn(key, along);
      while (e >= a && (this.w.entryPos[e] ?? 0) <= along + COURTESY_REACH) {
        const w = this.w.entrySlot[e] ?? 0;
        if (
          w !== s &&
          this.w.entryGhost[e] === 0 &&
          this.w.slotEntry[w] === e &&
          (this.w.lane[w] ?? 0) + (this.w.want[w] ?? 0) === rank &&
          this.roomAhead(lanes.key(d, rank), this.w.entryPos[e] ?? 0, w)
        ) {
          if ((this.w.entryPos[e] ?? 0) < bestPos) {
            bestPos = this.w.entryPos[e] ?? 0;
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
  roomAhead(key: number, pos: number, w: number): boolean {
    const ahead = this.aheadIn(key, pos);
    if (ahead < 0) {
      return true;
    }
    const l = this.w.entrySlot[ahead] ?? 0;
    const room =
      (this.w.entryPos[ahead] ?? 0) - (this.w.back[l] ?? 0) - pos - (this.w.front[w] ?? 0);
    return room >= LANE_CHANGE_TIGHT_GAP || (this.w.speed[l] ?? 0) >= STOPPED_SPEED;
  }
}
