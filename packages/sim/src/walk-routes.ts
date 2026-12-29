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

/** A walking tree over a small area, as `keys` (indices into a full tree) and their `next`. */
export interface NearTree {
  readonly keys: Int32Array;
  readonly next: Int32Array;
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

  constructor(network: RoadNetwork, ways: Walkways) {
    this.network = network;
    this.ways = ways;
    this.stateDist = new Float64Array(2 * network.tail.length);
    this.nodeDist = new Float64Array(network.nodeCount);
    this.heap = new MinHeap(walkBlock(network));
    this.scratch = new Int32Array(walkBlock(network));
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
      const next = new Int32Array(walkBlock(this.network));
      this.search(target, ends, costs, Infinity, next);
      tree = { next, dist: Float32Array.from(this.nodeDist) };
      this.trees.set(target, tree);
    }
    return tree;
  }

  /**
   * The tree to a spot part way along pavements `ends`, `costs` seconds
   * from their starts, over only what is within `reach` seconds of it.
   */
  near(ends: readonly number[], costs: readonly number[], reach: number): NearTree {
    const next = this.scratch;
    this.search(-1, ends, costs, reach, next);
    const keys: number[] = [];
    const values: number[] = [];
    const N = this.network.nodeCount;
    for (let i = 0; i < next.length; i++) {
      const d = i < N ? (this.nodeDist[i] ?? Infinity) : (this.stateDist[i - N] ?? Infinity);
      if (d <= reach) {
        keys.push(i);
        values.push(next[i] ?? -1);
      }
    }
    return { keys: Int32Array.from(keys), next: Int32Array.from(values) };
  }

  private search(
    target: number,
    ends: readonly number[],
    costs: readonly number[],
    reach: number,
    next: Int32Array,
  ): void {
    const N = this.network.nodeCount;
    const { inStart, inEdges, tail, walkTime } = this.network;
    const { armIndex, armStart, turnStart, turn } = this.ways;
    const dist = this.stateDist;
    const nodeDist = this.nodeDist;
    const heap = this.heap;
    dist.fill(Infinity);
    next.fill(-1);
    heap.clear();
    ends.forEach((t, i) => {
      const cost = costs[i] ?? Infinity;
      if (cost < (dist[t] ?? Infinity)) {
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
      const t = heap.pop();
      if (d > (dist[t] ?? Infinity)) {
        continue;
      }
      const v = tail[t >> 1] ?? 0;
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
            dist[s] = nd;
            next[N + s] = t;
            heap.push(nd, s);
          }
        }
      }
    }
    nodeDist.fill(Infinity);
    if (target >= 0) {
      nodeDist[target] = 0;
    }
    for (let t = 0; t < dist.length; t++) {
      const v = tail[t >> 1] ?? 0;
      if (v !== target && (dist[t] ?? Infinity) < (nodeDist[v] ?? Infinity)) {
        nodeDist[v] = dist[t] ?? Infinity;
        next[v] = t;
      }
    }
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

/** Entries per walking tree. */
export function walkBlock(network: RoadNetwork): number {
  return network.nodeCount + 2 * network.tail.length;
}

/** The pavement state for directed edge d on side `side` (+1 right of travel). */
export function walkState(d: number, side: number): number {
  return 2 * d + (side < 0 ? 1 : 0);
}
