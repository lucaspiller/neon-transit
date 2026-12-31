import { SECONDS_PER_TICK } from '@neon-transit/core';
import type { Connector } from './lanes.ts';
import { Turn } from './lanes.ts';
import { Light } from './signals.ts';
import { CONFLICT_ROOM, STYLES } from './traffic-shared.ts';
import { CAR_DRIVE, GIVE_WAY_GAP, STOPPED_SPEED } from './tuning.ts';
import type { Traffic } from './traffic.ts';

/**
 * Turning left at the lights: on green, a driver who has only oncoming traffic to give way to
 * pulls into the junction and waits there, short of the oncoming lanes, and turns once they're
 * clear, red or not by then (it is in the junction, so it clears it). One at a time from a lane,
 * and only where the whole car fits in before the oncoming lanes. While it waits there the
 * oncoming traffic goes first (blockedOn passes it by), so it holds up no one coming straight on.
 */
export class Creep {
  private readonly w: Traffic;
  /** Per connector id: metres into it where it first meets a way coming head on (Infinity: none). */
  private readonly points = new Map<number, number>();

  constructor(w: Traffic) {
    this.w = w;
  }

  /**
   * Whether s, from lane `leave` of d onto lane `enter` of n and `p` metres into that way, may
   * go in to wait at its point rather than at the stop line: turning left on green, room for
   * it in there, no one from its lane waiting there already, and only oncoming traffic to give way to.
   */
  enters(s: number, d: number, n: number, leave: number, enter: number, p: number): boolean {
    const w = this.w;
    const { lanes } = w;
    if (
      ((w.flags[s] ?? 0) & 4) !== 0 ||
      leave < 0 ||
      enter < 0 ||
      lanes.turnKind(d, n) !== Turn.left ||
      (w.signals.planOf[d] ?? -1) < 0 ||
      w.signals.light(d, w.tick * SECONDS_PER_TICK) !== Light.green
    ) {
      return false;
    }
    const node = w.net.head[d] ?? 0;
    const path = lanes.connectorByRank(d, leave, n, enter);
    if (this.point(node, d, path) - CONFLICT_ROOM < (w.front[s] ?? 0) + (w.back[s] ?? 0)) {
      return false;
    }
    for (const t of w.inJunction[node] ?? []) {
      const own =
        t === s || w.from[t] !== d || w.fromLane[t] !== leave ? null : w.junctions.pathOf(t);
      if (
        own !== null &&
        lanes.turnKind(d, w.edge[t] ?? -1) === Turn.left &&
        own.p + (w.front[t] ?? 0) < this.point(node, d, own.path)
      ) {
        return false;
      }
    }
    return !w.priority.yieldsBesidesOncoming(s, d, n, leave, enter, p);
  }

  /**
   * Where s, in the junction on its way `path` and `p` metres into it, waits for oncoming traffic
   * still coming: metres into its way, Infinity when it needn't (not a left turn at the lights,
   * past its point already, no one coming, or too fast to stop short of it).
   */
  holdAt(s: number, node: number, path: Connector, p: number): number {
    const w = this.w;
    const from = w.from[s] ?? -1;
    const d = w.edge[s] ?? -1;
    if (
      (w.along[s] ?? 0) >= 0 ||
      from < 0 ||
      ((w.flags[s] ?? 0) & 4) !== 0 ||
      (w.signals.planOf[from] ?? -1) < 0 ||
      w.lanes.turnKind(from, d) !== Turn.left
    ) {
      return Infinity;
    }
    const at = this.point(node, from, path);
    const room = at - CONFLICT_ROOM - (p + (w.front[s] ?? 0));
    const v = w.speed[s] ?? 0;
    const brake = (STYLES[w.kind[s] ?? 0] ?? CAR_DRIVE).hardBrake;
    if (
      room < -CONFLICT_ROOM ||
      (v * v) / (2 * brake) > room + 0.2 ||
      !this.coming(node, from, d)
    ) {
      return Infinity;
    }
    return at;
  }

  /** Whether t, in junction `node`, waits at its point for oncoming traffic (holdAt; worked out afresh, as slots change each tick). */
  waiting(t: number, node: number): boolean {
    const own = this.w.junctions.pathOf(t);
    return own !== null && this.holdAt(t, node, own.path, own.p) < Infinity;
  }

  /** The way s comes into the junction it's at or in. */
  arm(s: number): number {
    const from = this.w.from[s] ?? -1;
    return (this.w.along[s] ?? 0) < 0 && from >= 0 ? from : (this.w.edge[s] ?? -1);
  }

  /** Whether anyone on a lane coming head on to `from` is moving, within GIVE_WAY_GAP of the junction, on a way that meets the turn onto d. */
  private coming(node: number, from: number, d: number): boolean {
    const w = this.w;
    const { lanes, net } = w;
    for (let i = net.inStart[node] ?? 0; i < (net.inStart[node + 1] ?? 0); i++) {
      const a = net.inEdges[i] ?? 0;
      if (a === from || !lanes.opposite(from, a)) {
        continue;
      }
      for (let r = 0; r < lanes.lanes(a); r++) {
        const key = lanes.key(a, r);
        if (!w.ahead.isTouched(key)) {
          continue;
        }
        const end = w.ahead.endOf(key);
        for (let e = w.laneStart[key] ?? 0; e < end; e++) {
          if (w.entryGhost[e] === 1) {
            continue;
          }
          const t = w.entrySlot[e] ?? 0;
          const b = w.next[t] ?? -1;
          const turn = b < 0 ? Turn.left : lanes.turnKind(a, b);
          const v = w.speed[t] ?? 0;
          const dist = lanes.laneLength(a) - (w.front[t] ?? 0) - (w.along[t] ?? 0);
          if (
            turn !== Turn.left &&
            (turn !== Turn.right || b === d) &&
            v >= STOPPED_SPEED &&
            dist <= v * GIVE_WAY_GAP
          ) {
            return true;
          }
          break;
        }
      }
    }
    return false;
  }

  /** Metres into `path` (from d through `node`) where it first meets a way in from the arm opposite d, other than a left turn. */
  private point(node: number, d: number, path: Connector): number {
    const known = this.points.get(path.id);
    if (known !== undefined) {
      return known;
    }
    const { lanes, net } = this.w;
    let at = Infinity;
    const start = net.inStart[node] ?? 0;
    const stop = net.inStart[node + 1] ?? 0;
    for (let i = start; i < stop; i++) {
      const a = net.inEdges[i] ?? 0;
      if (a === d || !lanes.opposite(d, a)) {
        continue;
      }
      for (let j = start; j < stop; j++) {
        const n = (net.inEdges[j] ?? 0) ^ 1;
        if (n === (a ^ 1) || lanes.turnKind(a, n) === Turn.left) {
          continue;
        }
        const links = lanes.links(a, n);
        for (let k = 0; k + 1 < links.length; k += 2) {
          const z = lanes.conflict(
            path,
            lanes.connectorByRank(a, links[k] ?? 0, n, links[k + 1] ?? 0),
          );
          at = Math.min(at, z?.[0] ?? Infinity);
        }
      }
    }
    this.points.set(path.id, at);
    return at;
  }
}
