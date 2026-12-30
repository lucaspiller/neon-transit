import type { City, StreetKind } from '@neon-transit/core';
import { cityRoads, PAVEMENT_CENTRE, surfaceAt } from '@neon-transit/core';
import { end as zebraEnd, zebras } from '@neon-transit/roadlab/zebras.ts';
import type { StreetLanes } from './lanes.ts';
import { NO_ZEBRA_TIME, ZEBRA_TIME } from './tuning.ts';

/**
 * Where walkers are drawn: along the middle of a pavement, and through a
 * node by its pedestrian crossings (Road Lab's zebras).
 *
 * At a node the streets meeting there are its arms, in Road Lab's corner
 * order, and between each two neighbouring arms is a corner of pavement.
 * Getting from one corner to the next means crossing the arm between them,
 * on its zebra, or where the street starts if it has none. A walker goes
 * round the node the way that crosses fewer arms.
 *
 * Arms are named by the directed edge leaving the node along them. A side
 * is +1 right of that way out, -1 left of it. Walkers only cross an arm on
 * its zebra, or round the end of a dead end: their routes go over
 * pavements, a directed edge and a side (see walk-routes.ts), and `turn`
 * prices getting round a node so that crossing anywhere else costs
 * NO_ZEBRA_TIME.
 */

/**
 * A walker's drawn path: points in city space, the street surface under each
 * (NaN off the streets), and per point what is crossed on the way to it from
 * the point before: -1 for nothing (along a pavement or round a corner), else
 * 2 * arm, + 1 when starting on its side +1 (the kerb by the lanes leaving
 * the node along it, so over those first).
 */
export interface WalkPath {
  readonly x: number[];
  readonly y: number[];
  readonly z: number[];
  readonly cross: number[];
}

export class Walkways {
  private readonly lanes: StreetLanes;
  private readonly city: City;
  /** Per node, CSR: its arms in corner order, as the directed edge leaving along each. */
  readonly armStart: Int32Array;
  readonly arms: Int32Array;
  /** Per corner (same index as `arms`: corner i runs from arm i to arm i + 1): a point round it, city space; NaN for none. */
  readonly apexX: Float64Array;
  readonly apexY: Float64Array;
  /** Per directed edge out of a node: metres from the node along its street where walkers cross it. */
  private readonly ringZ: Float64Array;
  /** Per arm (same index as `arms`): 1 where walkers cross it on a zebra or round a dead end. */
  readonly crossable: Uint8Array;
  /** Per directed edge: its index among its tail node's arms, -1 where it isn't one. */
  readonly armIndex: Int32Array;
  /**
   * Per node, CSR into `turn`: (2k)² entries for its k arms. Seconds to get
   * round it from arm i side si to arm j side sj are at
   * [(2i + bi) * 2k + 2j + bj], where b is 1 for side -1.
   */
  readonly turnStart: Int32Array;
  readonly turn: Float32Array;

  constructor(city: City, lanes: StreetLanes) {
    this.city = city;
    this.lanes = lanes;
    const { network, layout } = cityRoads(city);
    const { from, to } = city.edges;
    const n = city.nodes.x.length;
    const m = from.length;
    const byEnd = zebras(network, layout).byEnd;

    // Arms in Road Lab's corner order at junctions; at other nodes any order goes round.
    const ring: number[][] = Array.from({ length: n }, () => []);
    const corners: ({ x: number; y: number } | undefined)[][] = Array.from({ length: n }, () => []);
    const ordered = new Uint8Array(n);
    for (const junction of layout.junctions) {
      const node = junction.node;
      ordered[node] = 1;
      const list = required(ring[node]);
      for (const { road, start } of junction.arms) {
        list.push(start ? 2 * road : 2 * road + 1);
      }
      const centre = network.nodes[node] ?? { x: 0, y: 0 };
      corners[node] = junction.kerbs.map((kerb) => {
        const mid = kerb[kerb.length >> 1];
        if (mid === undefined) return undefined;
        const dx = mid.x - centre.x;
        const dy = mid.y - centre.y;
        const d = Math.hypot(dx, dy) || 1;
        // From the kerb's middle half a pavement out, away from the node; Road Lab's y is south.
        const out = 0.9;
        return { x: mid.x + (dx / d) * out, y: -(mid.y + (dy / d) * out) };
      });
    }
    for (let e = 0; e < m; e++) {
      const a = from[e] ?? 0;
      const b = to[e] ?? 0;
      if (ordered[a] === 0) required(ring[a]).push(2 * e);
      if (ordered[b] === 0 && b !== a) required(ring[b]).push(2 * e + 1);
    }
    this.armStart = new Int32Array(n + 1);
    for (let v = 0; v < n; v++) {
      this.armStart[v + 1] = (this.armStart[v] ?? 0) + required(ring[v]).length;
    }
    const total = this.armStart[n] ?? 0;
    this.arms = new Int32Array(total);
    this.apexX = new Float64Array(total).fill(Number.NaN);
    this.apexY = new Float64Array(total).fill(Number.NaN);
    for (let v = 0; v < n; v++) {
      const base = this.armStart[v] ?? 0;
      required(ring[v]).forEach((d, i) => {
        this.arms[base + i] = d;
        const apex = corners[v]?.[i];
        if (apex !== undefined) {
          this.apexX[base + i] = apex.x;
          this.apexY[base + i] = apex.y;
        }
      });
    }

    this.ringZ = new Float64Array(2 * m);
    for (let e = 0; e < m; e++) {
      const length = lanes.roadLength[e] ?? 0;
      for (const atStart of [true, false]) {
        const zebra = byEnd.get(zebraEnd(e, atStart));
        const s = zebra?.s ?? (atStart ? lanes.streetStart[e] : lanes.streetEnd[e]) ?? 0;
        this.ringZ[atStart ? 2 * e : 2 * e + 1] = atStart ? s : length - s;
      }
    }

    this.crossable = new Uint8Array(total);
    this.armIndex = new Int32Array(2 * m).fill(-1);
    this.turnStart = new Int32Array(n + 1);
    for (let v = 0; v < n; v++) {
      const base = this.armStart[v] ?? 0;
      const count = (this.armStart[v + 1] ?? 0) - base;
      for (let i = 0; i < count; i++) {
        const d = this.arms[base + i] ?? 0;
        this.armIndex[d] = i;
        const zebra = byEnd.get(zebraEnd(d >> 1, (d & 1) === 0));
        // A zebra on this arm at this node (a mid-block one sits at its own node).
        const here = zebra?.node === v;
        this.crossable[base + i] = here || count === 1 ? 1 : 0;
      }
      this.turnStart[v + 1] = (this.turnStart[v] ?? 0) + 4 * count * count;
    }
    this.turn = new Float32Array(this.turnStart[n] ?? 0);
    for (let v = 0; v < n; v++) {
      const base = this.armStart[v] ?? 0;
      const count = (this.armStart[v + 1] ?? 0) - base;
      const at = this.turnStart[v] ?? 0;
      for (let from = 0; from < 2 * count; from++) {
        for (let to = 0; to < 2 * count; to++) {
          const side = (k: number): number => ((k & 1) === 1 ? -1 : 1);
          this.turn[at + from * 2 * count + to] = this.plan(
            base,
            count,
            from >> 1,
            side(from),
            to >> 1,
            side(to),
          ).cost;
        }
      }
    }
  }

  /**
   * The way round a node, its arms from `base` in `arms`, from arm `at` on
   * side `side` to arm `goal` on side `goalSide`: +1 by rising arm index,
   * -1 the other way, whichever costs less (crossing fewer arms, and only
   * on zebras where it can); and its seconds.
   */
  private plan(
    base: number,
    count: number,
    at: number,
    side: number,
    goal: number,
    goalSide: number,
  ): { way: number; cost: number } {
    // Corner c runs from arm c (side +1) to arm c + 1 (side -1).
    const from = side > 0 ? at : (at - 1 + count) % count;
    const to = goalSide > 0 ? goal : (goal - 1 + count) % count;
    const price = (i: number): number =>
      this.crossable[base + i] === 1 ? ZEBRA_TIME : NO_ZEBRA_TIME;
    let ahead = 0;
    for (let k = 0; k < (to - from + count) % count; k++) {
      ahead += price((from + k + 1) % count);
    }
    let back = 0;
    for (let k = 0; k < (from - to + count) % count; k++) {
      back += price((from - k + count) % count);
    }
    return ahead <= back ? { way: 1, cost: ahead } : { way: -1, cost: back };
  }

  /**
   * Walker's path along directed edge d, `side` +1 on the pavement right
   * of travel: from where it leaves its tail node's crossings to where it
   * meets its head node's, then round the head node to directed edge
   * `next` on side `nextSide`. With no next, the path ends at the street.
   */
  path(d: number, side: number, next: number, nextSide: number): WalkPath {
    const out: WalkPath = { x: [], y: [], z: [], cross: [] };
    const e = d >> 1;
    const length = this.lanes.roadLength[e] ?? 0;
    const forward = (d & 1) === 0;
    const right = (forward ? side : -side) * this.pavement(e);
    const s0 = forward ? (this.ringZ[d] ?? 0) : length - (this.ringZ[d] ?? 0);
    const s1 = forward ? length - (this.ringZ[d ^ 1] ?? 0) : (this.ringZ[d ^ 1] ?? 0);
    this.push(out, e, s0, right);
    for (const s of this.lanes.rowsBetween(e, s0, s1)) {
      this.push(out, e, s, right);
    }
    this.push(out, e, s1, right);
    if (next >= 0) {
      // Leaving the head node, this street is the arm d ^ 1, and our right is its left.
      this.round(out, d ^ 1, -side, next, nextSide);
    }
    return out;
  }

  /** Round a node from arm `arm` on side `side` to arm `goal` on side `goalSide`, appending to `out`. */
  private round(out: WalkPath, arm: number, side: number, goal: number, goalSide: number): void {
    const node = (arm & 1) === 0 ? this.city.edges.from[arm >> 1] : this.city.edges.to[arm >> 1];
    const base = this.armStart[node ?? 0] ?? 0;
    const count = (this.armStart[(node ?? 0) + 1] ?? 0) - base;
    const index = (d: number): number => {
      for (let i = 0; i < count; i++) {
        if (this.arms[base + i] === d) return i;
      }
      return -1;
    };
    let at = index(arm);
    const target = index(goal);
    if (at < 0 || target < 0 || count === 0) {
      this.place(out, goal, goalSide);
      return;
    }
    let atSide = side;
    // Corner c runs from arm c (side +1) to arm c + 1 (side -1).
    const cornerOf = (i: number, s: number): number => (s > 0 ? i : (i - 1 + count) % count);
    const from = cornerOf(at, side);
    const to = cornerOf(target, goalSide);
    const ahead = (to - from + count) % count;
    const back = (from - to + count) % count;
    const way = this.plan(base, count, at, side, target, goalSide).way;
    const go = (i: number, s: number): void => {
      if (i === at && s === atSide) return;
      if (i !== at) {
        // Along the pavement round a corner, by its apex where there is one.
        const corner = s < 0 ? (i - 1 + count) % count : i;
        const ax = this.apexX[base + corner] ?? Number.NaN;
        if (!Number.isNaN(ax)) {
          out.x.push(ax);
          out.y.push(this.apexY[base + corner] ?? 0);
          out.z.push(Number.NaN);
          out.cross.push(-1);
        }
      }
      const d = required(this.arms[base + i]);
      this.place(out, d, s);
      if (i === at) {
        // Same arm, the other side: over it.
        out.cross[out.cross.length - 1] = 2 * d + (atSide > 0 ? 1 : 0);
      }
      at = i;
      atSide = s;
    };
    if (way > 0) {
      for (let k = 0; k < ahead; k++) {
        const i = (from + k + 1) % count;
        go(i, -1);
        go(i, 1);
      }
    } else {
      for (let k = 0; k < back; k++) {
        const i = (from - k + count) % count;
        go(i, 1);
        go(i, -1);
      }
    }
    go(target, goalSide);
  }

  /** The point `share` of the way along directed edge d, on its pavement on side `side`. */
  pavementAt(d: number, side: number, share: number): { x: number; y: number } {
    const e = d >> 1;
    const length = this.lanes.roadLength[e] ?? 0;
    const forward = (d & 1) === 0;
    const from = this.ringZ[d] ?? 0;
    const to = length - (this.ringZ[d ^ 1] ?? 0);
    const along = Math.min(Math.max(share * length, from), Math.max(from, to));
    const place = this.lanes.atS(
      e,
      forward ? along : length - along,
      (forward ? side : -side) * this.pavement(e),
    );
    return { x: place.x, y: place.y };
  }

  /** Appends the point where arm `d` is crossed, on side `side` of it. */
  private place(out: WalkPath, d: number, side: number): void {
    const e = d >> 1;
    const length = this.lanes.roadLength[e] ?? 0;
    const forward = (d & 1) === 0;
    const z = this.ringZ[d] ?? 0;
    this.push(out, e, forward ? z : length - z, (forward ? side : -side) * this.pavement(e));
  }

  private push(out: WalkPath, e: number, s: number, right: number): void {
    const place = this.lanes.atS(e, s, right);
    out.x.push(place.x);
    out.y.push(place.y);
    out.z.push(surfaceAt(this.city, e, place.t, place.x, place.y));
    out.cross.push(-1);
  }

  private pavement(e: number): number {
    return PAVEMENT_CENTRE[(this.city.edges.kind[e] ?? 0) as StreetKind];
  }
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
