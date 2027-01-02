import type { Connector, LanePlace } from './lane-shared.ts';
import { CONFLICT_GAP, NO_CONNECTOR, SAME_LANE, WAITING_CAR, turnSpeed } from './lane-shared.ts';
import { PortableMath } from '@neon-transit/core';
import { lerp, snap } from './lane-route.ts';
import type { StreetLanes } from './lanes.ts';

/** A connector's path, and the lane ends it joins. */
interface TurnShape {
  readonly a: LanePlace;
  readonly b: LanePlace;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly s: Float64Array;
}

/**
 * Where two turn paths conflict (see Connectors.conflict), by their sample arrays: a city edit
 * makes new connectors, but those of junctions it didn't touch keep their paths (see TurnMemo),
 * so their conflicts carry over. The answer reads nothing else, so it is the same.
 */
const pathConflicts = new WeakMap<Float64Array, WeakMap<Float64Array, Float64Array | null>>();

/** The conflict of paths `a` and `b` known already (see pathConflicts); undefined when not. */
function knownConflict(a: Float64Array, b: Float64Array): Float64Array | null | undefined {
  return pathConflicts.get(a)?.get(b);
}

/** Keeps the conflict `z` of paths `a` and `b`. */
function keepConflict(a: Float64Array, b: Float64Array, z: Float64Array | null): void {
  let byB = pathConflicts.get(a);
  if (byB === undefined) {
    byB = new WeakMap();
    pathConflicts.set(a, byB);
  }
  byB.set(b, z);
}

/** The paths vehicles follow through a junction: building them, where two of them part or cross, and a point along one. */
export class Connectors {
  private readonly w: StreetLanes;

  constructor(w: StreetLanes) {
    this.w = w;
  }

  /** Per edge pair (from, then d), per leave and enter offset: the connectors made so far. Numbers, not a string key: looked up for every car drawn. */
  readonly connectors = new Map<number, Map<number, Map<number, Connector>>>();

  /** Connectors made so far, for their ids. */
  made = 0;

  /**
   * Paths through junctions worked out ahead (see shape), by from, leave, d and enter: only the
   * shape, the slow part. A connector's id and slot go by the order the simulation asks for
   * them, so it is made when first asked for, from its shape here.
   */
  private readonly shapes = new Map<string, TurnShape>();

  /** Works out ahead the path connector(from, leave, d, enter) will take; false if it was known. */
  shape(from: number, leave: number, d: number, enter: number): boolean {
    if (
      from < 0 ||
      from === d ||
      this.connectors
        .get(from * 0x100000 + d)
        ?.get(leave)
        ?.has(enter) === true
    ) {
      return false;
    }
    const key = `${String(from)},${String(leave)},${String(d)},${String(enter)}`;
    if (this.shapes.has(key)) {
      return false;
    }
    this.shapes.set(key, this.turnShape(from, leave, d, enter));
    return true;
  }

  /** Every connector made so far, as from, leave, d, enter. */
  *madeKeys(): Generator<readonly [number, number, number, number]> {
    for (const [pair, byLeave] of this.connectors) {
      for (const [leave, byEnter] of byLeave) {
        for (const enter of byEnter.keys()) {
          yield [Math.floor(pair / 0x100000), leave, pair % 0x100000, enter];
        }
      }
    }
  }

  private turnShape(from: number, leave: number, d: number, enter: number): TurnShape {
    const a = this.w.onLane(from, this.w.laneLength(from), leave);
    const b = this.w.onLane(d, 0, enter);
    // Its streets' centre lines, which it keeps right of where traffic comes back the other way.
    const keep = {
      a: this.w.lanes(from ^ 1) > 0 ? leave : Infinity,
      b: this.w.lanes(d ^ 1) > 0 ? enter : Infinity,
    };
    return { a, b, ...this.w.turnPath(a, b, this.waiting(from, leave), keep) };
  }

  readonly rails = new Map<string, Connector>();

  /**
   * Per connector id, then per the other connector's id, where they come too close to pass side
   * by side (see conflict). Keyed in two steps so both keys stay small integers, which Maps
   * look up much faster than a combined key past 2^31.
   */
  readonly conflicts: (Map<number, Float64Array | null> | undefined)[] = [];

  /**
   * The path through the node between `from` and d: from `from`'s lane end,
   * `leave` metres right of travel, to the start of d's lane, `enter` metres
   * right, leaving and arriving along the lanes (see turnPath). Empty with no edge before, or the same edge.
   */
  connector(from: number, leave: number, d: number, enter: number): Connector {
    if (from < 0 || from === d) {
      return NO_CONNECTOR;
    }
    const pair = from * 0x100000 + d;
    let byLeave = this.connectors.get(pair);
    if (byLeave === undefined) {
      byLeave = new Map();
      this.connectors.set(pair, byLeave);
    }
    let byEnter = byLeave.get(leave);
    if (byEnter === undefined) {
      byEnter = new Map();
      byLeave.set(leave, byEnter);
    }
    const cached = byEnter.get(enter);
    if (cached !== undefined) {
      return cached;
    }
    const key = `${String(from)},${String(leave)},${String(d)},${String(enter)}`;
    const shaped = this.shapes.get(key);
    this.shapes.delete(key);
    const { a, b, x, y, s } = shaped ?? this.turnShape(from, leave, d, enter);
    const length = snap(s.at(-1) ?? 0);
    const bend = PortableMath.acos(Math.min(Math.max(a.dx * b.dx + a.dy * b.dy, -1), 1));
    const junction = this.w.tailOf[from ^ 1] ?? 0;
    const slot = this.w.junctionSlots[junction] ?? 0;
    this.w.junctionSlots[junction] = slot + 1;
    const connector = {
      id: this.made++,
      junction,
      slot,
      length,
      bend,
      speed: turnSpeed(length, bend),
      x,
      y,
      s,
    };
    byEnter.set(enter, connector);
    return connector;
  }

  /**
   * Two connectors out of the same lane: metres along a from which it is
   * clear of b (further than CONFLICT_GAP from it), so that a vehicle on a
   * with its back past there no longer holds up one on b.
   */
  parting(a: Connector, b: Connector): number {
    let partings = this.w.partings[a.id];
    if (partings === undefined) {
      partings = new Map();
      this.w.partings[a.id] = partings;
    }
    const cached = partings.get(b.id);
    if (cached !== undefined) {
      return cached;
    }
    const close = CONFLICT_GAP * CONFLICT_GAP;
    let at = a.length;
    for (let i = 0; i < a.x.length; i++) {
      const ax = a.x[i] ?? 0;
      const ay = a.y[i] ?? 0;
      let near = false;
      for (let j = 0; j < b.x.length && !near; j++) {
        const dx = (b.x[j] ?? 0) - ax;
        const dy = (b.y[j] ?? 0) - ay;
        near = dx * dx + dy * dy < close;
      }
      if (!near) {
        at = a.s[i] ?? 0;
        break;
      }
    }
    partings.set(b.id, at);
    return at;
  }

  conflictsOf(id: number): Map<number, Float64Array | null> {
    let map = this.conflicts[id];
    if (map === undefined) {
      map = new Map();
      this.conflicts[id] = map;
    }
    return map;
  }

  /**
   * Where two paths through the same junction come close enough that cars on
   * both would touch: metres into a where that stretch starts and ends, then
   * the same into b. Null when they never do, or when they start from the
   * same lane (cars on them follow each other there).
   */
  conflict(a: Connector, b: Connector): Float64Array | null {
    if (a.id < 0 || b.id < 0 || a.id === b.id) {
      return null;
    }
    const same = a.junction === b.junction;
    const table = same ? this.w.junctionConflicts[a.junction] : undefined;
    if (table !== undefined && a.slot < table.size && b.slot < table.size) {
      const kept = table.z[a.slot * table.size + b.slot];
      if (kept !== undefined) {
        return kept;
      }
    } else if (!same) {
      const cached = this.conflictsOf(a.id).get(b.id);
      if (cached !== undefined) {
        return cached;
      }
    }
    const carried = knownConflict(a.x, b.x);
    const known = carried !== undefined;
    let result = carried ?? null;
    const n = a.x.length;
    const m = b.x.length;
    const startGap = Math.hypot((a.x[0] ?? 0) - (b.x[0] ?? 0), (a.y[0] ?? 0) - (b.y[0] ?? 0));
    if (!known && startGap > SAME_LANE) {
      let aIn = Infinity;
      let aOut = -Infinity;
      let bIn = Infinity;
      let bOut = -Infinity;
      const close = CONFLICT_GAP * CONFLICT_GAP;
      for (let i = 0; i < n; i++) {
        const ax = a.x[i] ?? 0;
        const ay = a.y[i] ?? 0;
        for (let j = 0; j < m; j++) {
          const dx = (b.x[j] ?? 0) - ax;
          const dy = (b.y[j] ?? 0) - ay;
          if (dx * dx + dy * dy < close) {
            const sa = a.s[i] ?? 0;
            const sb = b.s[j] ?? 0;
            aIn = Math.min(aIn, sa);
            aOut = Math.max(aOut, sa);
            bIn = Math.min(bIn, sb);
            bOut = Math.max(bOut, sb);
          }
        }
      }
      if (aIn <= aOut) {
        result = Float64Array.of(aIn, aOut, bIn, bOut);
      }
    }
    const reverse =
      result === null
        ? null
        : Float64Array.of(result[2] ?? 0, result[3] ?? 0, result[0] ?? 0, result[1] ?? 0);
    if (!known) {
      keepConflict(a.x, b.x, result);
      keepConflict(b.x, a.x, reverse);
    }
    if (same) {
      const z = this.w.conflictTable(a.junction, Math.max(a.slot, b.slot) + 1);
      z.z[a.slot * z.size + b.slot] = result;
      z.z[b.slot * z.size + a.slot] = reverse;
    } else {
      this.conflictsOf(a.id).set(b.id, result);
      this.conflictsOf(b.id).set(a.id, reverse);
    }
    return result;
  }

  /**
   * Cars waiting at the stop lines of the junction at the head of `from`,
   * one in each lane but the one a vehicle leaves from (`leave` metres right
   * of travel): what a turn must swing clear of.
   */
  waiting(from: number, leave: number): LanePlace[] {
    if (this.w.arrivals.size === 0) {
      for (let e = 0; e < 2 * this.w.edgeCount; e++) {
        const node = this.w.tailOf[e ^ 1] ?? 0;
        let list = this.w.arrivals.get(node);
        if (list === undefined) {
          list = [];
          this.w.arrivals.set(node, list);
        }
        list.push(e);
      }
    }
    const out: LanePlace[] = [];
    for (const e of this.w.arrivals.get(this.w.tailOf[from ^ 1] ?? 0) ?? []) {
      for (let k = 0; k < this.w.lanes(e); k++) {
        const right = this.w.right(e, k);
        if (e !== from || right !== leave) {
          out.push(this.w.onLane(e, this.w.laneLength(e) - WAITING_CAR.stand, right));
        }
      }
    }
    return out;
  }

  /** A spot `u` metres into a connector onto directed edge d. */
  onConnector(connector: Connector, u: number, d: number): LanePlace {
    const { x, y, s } = connector;
    const last = s.length - 1;
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((s[mid] ?? 0) <= u) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const s0 = s[lo] ?? 0;
    const s1 = s[hi] ?? 0;
    const f = s1 > s0 ? Math.min(Math.max((u - s0) / (s1 - s0), 0), 1) : 0;
    // Facing: the piece's direction, eased towards its neighbours' so it turns smoothly, not in steps.
    const dir = (k: number): [number, number] => {
      const i0 = Math.min(Math.max(k, 0), last - 1);
      const ex = (x[i0 + 1] ?? 0) - (x[i0] ?? 0);
      const ey = (y[i0 + 1] ?? 0) - (y[i0] ?? 0);
      const n = Math.sqrt(ex * ex + ey * ey) || 1;
      return [ex / n, ey / n];
    };
    const [cx, cy] = dir(lo);
    const [nx, ny] = f < 0.5 ? dir(lo - 1) : dir(lo + 1);
    const w = f < 0.5 ? 0.5 - f : f - 0.5;
    const hx = cx * (1 - w) + nx * w;
    const hy = cy * (1 - w) + ny * w;
    const norm = Math.sqrt(hx * hx + hy * hy) || 1;
    return {
      x: lerp(x[lo] ?? 0, x[hi] ?? 0, f),
      y: lerp(y[lo] ?? 0, y[hi] ?? 0, f),
      dx: hx / norm,
      dy: hy / norm,
      heading: PortableMath.atan2(hy, hx),
      // Off any street's line (a long one reaches out of the junction onto them): its height is
      // looked up where it is (see surfaceAt), on d's layer.
      edge: d >> 1,
      t: -1,
    };
  }
}
