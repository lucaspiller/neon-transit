import { MinHeap } from './heap.ts';
import type { RoadNetwork } from './network.ts';
import type { Walkways } from './walkways.ts';

/**
 * Walking routes go over pavements: a walker's state is the directed edge
 * they walk and the side of it they keep to, 2 * edge, + 1 on the left of
 * travel. Getting from one to the next round a node costs Walkways' `turn`,
 * so walkers cross streets on zebras.
 *
 * A walking tree has `walkBlock(network)` entries: first per node the state
 * to set off on from it (a walker leaving a door or a stop there), then per
 * state the one to go on to at its end; -1 where the walk is over, or when
 * the end can't be reached.
 */

/** A walking tree to one node, and the seconds from each node to it. */
export interface WalkTree {
  readonly next: Int32Array;
  readonly dist: Float32Array;
}

/** A walking tree over a small area, as `keys` (indices into a full tree), their `next` and seconds to the goal from them. */
export interface NearTree {
  readonly keys: Int32Array;
  readonly next: Int32Array;
  readonly dist: Float32Array;
}

/**
 * Walking trees, each worked out once: walking times and zebras never
 * change, so route rebuilds (for traffic) reuse them.
 */
export class WalkTrees {
  private readonly network: RoadNetwork;
  private readonly ways: Walkways;
  private readonly trees = new Map<number, WalkTree>();
  private readonly stateDist: Float64Array;
  private readonly nodeDist: Float64Array;
  private readonly heap: MinHeap;
  private readonly scratch: Int32Array;
  /** States the last search gave a time, so only they need clearing. */
  private touched: number[] = [];
  /** Per index of a full tree, 1 while a near search still needs it reached. */
  private readonly mark: Uint8Array;
  /** How far the last search went. */
  private reached = 0;

  constructor(network: RoadNetwork, ways: Walkways) {
    this.network = network;
    this.ways = ways;
    this.stateDist = new Float64Array(2 * network.tail.length);
    this.nodeDist = new Float64Array(network.nodeCount);
    this.heap = new MinHeap(walkBlock(network));
    this.scratch = new Int32Array(walkBlock(network)).fill(-1);
    this.stateDist.fill(Infinity);
    this.nodeDist.fill(Infinity);
    this.mark = new Uint8Array(walkBlock(network));
  }

  /** The tree to node `target`. */
  tree(target: number): WalkTree {
    let tree = this.trees.get(target);
    if (tree === undefined) {
      const { inStart, inEdges, walkTime } = this.network;
      const ends: number[] = [];
      const costs: number[] = [];
      // Walking any pavement into the target gets there.
      for (let i = inStart[target] ?? 0; i < (inStart[target + 1] ?? 0); i++) {
        const p = inEdges[i] ?? 0;
        const cost = walkTime[p] ?? Infinity;
        ends.push(2 * p, 2 * p + 1);
        costs.push(cost, cost);
      }
      const next = new Int32Array(walkBlock(this.network)).fill(-1);
      const nodes = this.search(target, ends, costs, Infinity, next);
      tree = { next, dist: Float32Array.from(this.nodeDist) };
      this.trees.set(target, tree);
      this.clear(nodes);
    }
    return tree;
  }

  /**
   * The tree to a spot part way along pavements `ends`, `costs` seconds
   * from their starts, over only what is within `reach` seconds of it, or
   * further, out to every index of a full tree in `need` (up to `cap`).
   */
  near(
    ends: readonly number[],
    costs: readonly number[],
    reach: number,
    need: readonly number[] = [],
    cap = reach,
  ): NearTree {
    const next = this.scratch;
    const mark = this.mark;
    let pending = 0;
    for (const i of need) {
      if (mark[i] === 0) {
        mark[i] = 1;
        pending++;
      }
    }
    const nodes = this.search(-1, ends, costs, cap, next, reach, pending);
    const out = this.reached;
    for (const i of need) {
      mark[i] = 0;
    }
    const N = this.network.nodeCount;
    const found: number[] = [];
    for (const v of nodes) {
      if ((this.nodeDist[v] ?? Infinity) <= out) {
        found.push(v);
      }
    }
    for (const t of this.touched) {
      if ((this.stateDist[t] ?? Infinity) <= out) {
        found.push(N + t);
      }
    }
    const keys = Int32Array.from(found).sort();
    const tree = {
      keys,
      next: keys.map((i) => next[i] ?? -1),
      dist: Float32Array.from(keys, (i) =>
        i < N ? (this.nodeDist[i] ?? Infinity) : (this.stateDist[i - N] ?? Infinity),
      ),
    };
    this.clear(nodes);
    for (const t of this.touched) {
      next[N + t] = -1;
    }
    for (const v of nodes) {
      next[v] = -1;
    }
    return tree;
  }

  /** Back to no times, after a search that reached `nodes` and `touched`. */
  private clear(nodes: readonly number[]): void {
    for (const t of this.touched) {
      this.stateDist[t] = Infinity;
    }
    for (const v of nodes) {
      this.nodeDist[v] = Infinity;
    }
  }

  private search(
    target: number,
    ends: readonly number[],
    costs: readonly number[],
    reach: number,
    next: Int32Array,
    least = reach,
    needed = 0,
  ): number[] {
    let pending = needed;
    const mark = this.mark;
    this.reached = least;
    const N = this.network.nodeCount;
    const { inStart, inEdges, tail, walkTime } = this.network;
    const { armIndex, armStart, turnStart, turn } = this.ways;
    const dist = this.stateDist;
    const nodeDist = this.nodeDist;
    const heap = this.heap;
    const touched: number[] = [];
    this.touched = touched;
    heap.clear();
    ends.forEach((t, i) => {
      const cost = costs[i] ?? Infinity;
      if (cost < (dist[t] ?? Infinity)) {
        if (dist[t] === Infinity) {
          touched.push(t);
        }
        dist[t] = cost;
        heap.push(cost, t);
      }
    });
    // Dijkstra backwards: pop a state, then price walking onto it from each pavement into its tail.
    while (heap.length > 0) {
      const d = heap.peekKey();
      if (d > reach) {
        break;
      }
      if (d > least && pending === 0) {
        break;
      }
      const t = heap.pop();
      if (d > (dist[t] ?? Infinity)) {
        continue;
      }
      const v = tail[t >> 1] ?? 0;
      if (pending > 0) {
        // Settled: out to here, at least.
        for (const i of [N + t, v]) {
          if (mark[i] === 1) {
            mark[i] = 2;
            pending--;
            this.reached = Math.max(this.reached, d);
          }
        }
      }
      if (v === target) {
        continue;
      }
      const k2 = 2 * ((armStart[v + 1] ?? 0) - (armStart[v] ?? 0));
      const base = turnStart[v] ?? 0;
      const j = armIndex[t >> 1] ?? -1;
      for (let i = inStart[v] ?? 0; i < (inStart[v + 1] ?? 0); i++) {
        const p = inEdges[i] ?? 0;
        const walk = walkTime[p] ?? Infinity;
        if (walk === Infinity) {
          continue;
        }
        // Round v from arm p ^ 1; right of travel coming in is the left of that arm: bit 1 - b.
        const a = armIndex[p ^ 1] ?? -1;
        for (let b = 0; b < 2; b++) {
          const round =
            a < 0 || j < 0 ? 0 : (turn[base + (2 * a + 1 - b) * k2 + 2 * j + (t & 1)] ?? 0);
          const nd = d + walk + round;
          const s = 2 * p + b;
          if (nd < (dist[s] ?? Infinity)) {
            if (dist[s] === Infinity) {
              touched.push(s);
            }
            dist[s] = nd;
            next[N + s] = t;
            heap.push(nd, s);
          }
        }
      }
    }
    // Each node sets off on its quickest state; in state order, so ties go the same way every time.
    const nodes: number[] = [];
    if (target >= 0) {
      nodeDist[target] = 0;
      nodes.push(target);
    }
    // Most of the city: every state in order; a small area: just those reached, sorted.
    const order = touched.length * 8 > dist.length ? null : Int32Array.from(touched).sort();
    const count = order === null ? dist.length : order.length;
    for (let k = 0; k < count; k++) {
      const t = order === null ? k : (order[k] ?? 0);
      if (dist[t] === Infinity) {
        continue;
      }
      const v = tail[t >> 1] ?? 0;
      if (v !== target && (dist[t] ?? Infinity) < (nodeDist[v] ?? Infinity)) {
        if (nodeDist[v] === Infinity) {
          nodes.push(v);
        }
        nodeDist[v] = dist[t] ?? Infinity;
        next[v] = t;
      }
    }
    return nodes;
  }
}

/** What a near tree says for index `i` of a full tree; -2 when it doesn't reach there. */
export function nearNext(tree: NearTree, i: number): number {
  let lo = 0;
  let hi = tree.keys.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const key = tree.keys[mid] ?? 0;
    if (key === i) {
      return tree.next[mid] ?? -1;
    }
    if (key < i) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return -2;
}

/** Seconds to the goal of a near tree from the start of its index `i`; Infinity where it doesn't reach. */
export function nearDist(tree: NearTree, i: number): number {
  let lo = 0;
  let hi = tree.keys.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const key = tree.keys[mid] ?? 0;
    if (key === i) {
      return tree.dist[mid] ?? Infinity;
    }
    if (key < i) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Infinity;
}

/** Entries per walking tree. */
export function walkBlock(network: RoadNetwork): number {
  return network.nodeCount + 2 * network.tail.length;
}

/** The pavement state for directed edge d on side `side` (+1 right of travel). */
export function walkState(d: number, side: number): number {
  return 2 * d + (side < 0 ? 1 : 0);
}
