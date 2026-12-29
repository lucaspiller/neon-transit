import { Random } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { StreetLanes } from '@neon-transit/sim';
import { streetLanes } from '@neon-transit/sim';
import type { AgentFrame } from './agents.ts';
import { AgentKind } from './agents.ts';
import { halfWidth } from './streets.ts';

/** Walkers keep this far in from the pavement's outer edge. */
const WALK_IN = 0.9;

/** Share of agents that walk. */
const WALKERS = 0.3;

/**
 * Made-up traffic for testing the 3D view before the sim has real traffic:
 * cars in Road Lab's lanes (as the sim drives them, see the sim's
 * lanes.ts) and walkers on the pavements, each
 * wandering the street graph at its own speed, turning at random at
 * junctions. Seeded, so the same seed and steps give the same frames.
 */
export class FakeTraffic {
  readonly frame: AgentFrame & {
    readonly x: Float32Array;
    readonly y: Float32Array;
    readonly kind: Uint8Array;
    readonly id: Int32Array;
    readonly heading: Float32Array;
  };
  private readonly city: City;
  private readonly lanes: StreetLanes;
  private readonly random: Random;
  /** Edges leaving each node, both ways: 2e is from → to, 2e + 1 back. */
  private readonly outStart: Int32Array;
  private readonly outList: Int32Array;
  private readonly edge: Int32Array;
  private readonly along: Float32Array;
  private readonly speed: Float32Array;
  private readonly side: Float32Array;
  /** Cars: the edge they came off (-1 none), and along is metres into the lane, negative on the connector. */
  private readonly from: Int32Array;
  /** Cars: the edge they'll turn onto next, picked on the way in so they get in lane. */
  private readonly ahead: Int32Array;

  constructor(city: City, count: number, seed = 1) {
    this.city = city;
    this.lanes = streetLanes(city);
    this.random = new Random(seed);
    const { from, to } = city.edges;
    const nodes = city.nodes.x.length;
    const degree = new Int32Array(nodes + 1);
    for (let e = 0; e < from.length; e++) {
      const a = from[e] ?? 0;
      const b = to[e] ?? 0;
      degree[a + 1] = (degree[a + 1] ?? 0) + 1;
      degree[b + 1] = (degree[b + 1] ?? 0) + 1;
    }
    for (let n = 0; n < nodes; n++) {
      degree[n + 1] = (degree[n + 1] ?? 0) + (degree[n] ?? 0);
    }
    this.outStart = degree;
    this.outList = new Int32Array(degree[nodes] ?? 0);
    const fill = degree.slice(0, nodes);
    for (let e = 0; e < from.length; e++) {
      const a = from[e] ?? 0;
      const b = to[e] ?? 0;
      this.outList[fill[a] ?? 0] = 2 * e;
      fill[a] = (fill[a] ?? 0) + 1;
      this.outList[fill[b] ?? 0] = 2 * e + 1;
      fill[b] = (fill[b] ?? 0) + 1;
    }

    this.edge = new Int32Array(count);
    this.along = new Float32Array(count);
    this.speed = new Float32Array(count);
    this.side = new Float32Array(count);
    this.from = new Int32Array(count).fill(-1);
    this.ahead = new Int32Array(count);
    const kind = new Uint8Array(count);
    const id = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      const walker = this.random.float() < WALKERS;
      kind[i] = walker ? AgentKind.walker : AgentKind.car;
      id[i] = i;
      this.edge[i] = Math.floor(this.random.float() * from.length * 2);
      this.along[i] = this.random.float() * this.lengthOf(walker, this.edge[i] ?? 0);
      this.speed[i] = walker ? this.random.range(1.1, 1.6) : this.random.range(7, 13);
      // Walkers keep to one pavement or the other.
      this.side[i] = walker && this.random.float() < 0.5 ? -1 : 1;
      this.ahead[i] = this.next(this.edge[i] ?? 0);
    }
    this.frame = {
      count,
      x: new Float32Array(count),
      y: new Float32Array(count),
      kind,
      id,
      heading: new Float32Array(count),
    };
    this.place();
  }

  /** Moves everyone on by `seconds` and refreshes `frame`. */
  step(seconds: number): AgentFrame {
    for (let i = 0; i < this.frame.count; i++) {
      let d = (this.along[i] ?? 0) + (this.speed[i] ?? 0) * seconds;
      let e = this.edge[i] ?? 0;
      const walker = this.frame.kind[i] === AgentKind.walker;
      let length = this.lengthOf(walker, e);
      // A fast car can cross a short edge in one step: keep turning.
      for (let hops = 0; d > length && hops < 8; hops++) {
        const next = this.ahead[i] ?? 0;
        this.ahead[i] = this.next(next);
        d -= length;
        if (!walker) {
          // Cars go through the junction on the connector into the next lane.
          const turn = this.lanes.turn(e, next, i);
          const connector = this.lanes.connector(
            e,
            this.lanes.right(e, turn.leave),
            next,
            this.lanes.right(next, turn.enter),
          );
          d -= connector.length;
          this.from[i] = e;
        }
        e = next;
        length = this.lengthOf(walker, e);
      }
      this.edge[i] = e;
      this.along[i] = Math.min(d, length);
    }
    this.place();
    return this.frame;
  }

  /** A random way on from the end of directed edge `d`, not straight back unless it must. */
  private next(d: number): number {
    const e = d >> 1;
    const node = (d & 1) === 0 ? (this.city.edges.to[e] ?? 0) : (this.city.edges.from[e] ?? 0);
    const start = this.outStart[node] ?? 0;
    const end = this.outStart[node + 1] ?? 0;
    const choices = end - start;
    if (choices <= 1) {
      return d ^ 1;
    }
    const pick = this.outList[start + Math.floor(this.random.float() * (choices - 1))] ?? d;
    // The list holds the way back too; skip it by swapping in the last choice.
    return pick === (d ^ 1) ? (this.outList[end - 1] ?? d) : pick;
  }

  /** Metres of directed edge d: node to node for a walker, its lane for a car. */
  private lengthOf(walker: boolean, d: number): number {
    if (!walker) {
      return this.lanes.laneLength(d);
    }
    const e = d >> 1;
    const { x, y } = this.city.nodes;
    const a = this.city.edges.from[e] ?? 0;
    const b = this.city.edges.to[e] ?? 0;
    return Math.max(0.1, Math.hypot((x[b] ?? 0) - (x[a] ?? 0), (y[b] ?? 0) - (y[a] ?? 0)));
  }

  private place(): void {
    const { x, y } = this.city.nodes;
    const { from, to } = this.city.edges;
    const out = this.frame;
    for (let i = 0; i < out.count; i++) {
      const d = this.edge[i] ?? 0;
      if (out.kind[i] !== AgentKind.walker) {
        const back = this.from[i] ?? -1;
        const into = back >= 0 ? this.lanes.turn(back, d, i) : undefined;
        const right = (rank: number, e: number): number => this.lanes.right(e, rank);
        const enter = into === undefined ? this.lanes.kerb(d) : right(into.enter, d);
        const exit = right(this.lanes.turn(d, this.ahead[i] ?? 0, i).leave, d);
        const place = this.lanes.place(
          back,
          into === undefined ? 0 : right(into.leave, back),
          d,
          enter,
          exit,
          this.along[i] ?? 0,
        );
        out.x[i] = place.x;
        out.y[i] = place.y;
        out.heading[i] = place.heading;
        continue;
      }
      const e = d >> 1;
      const forward = (d & 1) === 0;
      const a = forward ? (from[e] ?? 0) : (to[e] ?? 0);
      const b = forward ? (to[e] ?? 0) : (from[e] ?? 0);
      const ax = x[a] ?? 0;
      const ay = y[a] ?? 0;
      const dx = (x[b] ?? 0) - ax;
      const dy = (y[b] ?? 0) - ay;
      const length = Math.hypot(dx, dy) || 1;
      const t = (this.along[i] ?? 0) / length;
      const offset = (halfWidth(this.city, e) - WALK_IN) * (this.side[i] ?? 1);
      // Right of travel is (dy, -dx).
      out.x[i] = ax + dx * t + (dy / length) * offset;
      out.y[i] = ay + dy * t - (dx / length) * offset;
      out.heading[i] = Math.atan2(dy, dx);
    }
  }
}
