import { MinHeap } from './heap.ts';
import type { RoadNetwork } from './network.ts';
import type { Walkways } from './walkways.ts';

/**
 * Walking routes go over pavements: a walker's state is the directed edge
 * they walk and the side of it they keep to, 2 * edge, + 1 on the left of
 * travel. Getting from one to the next round a node costs Walkways' `turn`,
 * so walkers cross streets on zebras.
 *
 * A walking tree to one node has `walkBlock(network)` entries: first per
 * node the state to set off on from it (a walker leaving a door or a stop
 * there), then per state the one to go on to at its end; -1 at the target
 * or when it can't be reached.
 */

/** A walking tree to one node, and the seconds from each node to it. */
export interface WalkTree {
  readonly next: Int32Array;
  readonly dist: Float32Array;
}

/**
 * Walking trees by target node, each worked out once: walking times and
 * zebras never change, so route rebuilds (for traffic) reuse them.
 */
export class WalkTrees {
  private readonly network: RoadNetwork;
  private readonly ways: Walkways;
  private readonly trees = new Map<number, WalkTree>();
  private readonly stateDist: Float64Array;
  private readonly nodeDist: Float64Array;
  private readonly heap: MinHeap;

  constructor(network: RoadNetwork, ways: Walkways) {
    this.network = network;
    this.ways = ways;
    this.stateDist = new Float64Array(2 * network.tail.length);
    this.nodeDist = new Float64Array(network.nodeCount);
    this.heap = new MinHeap(walkBlock(network));
  }

  tree(target: number): WalkTree {
    let tree = this.trees.get(target);
    if (tree === undefined) {
      const next = new Int32Array(walkBlock(this.network));
      walkTowards(
        this.network,
        this.ways,
        target,
        this.stateDist,
        this.nodeDist,
        next,
        0,
        this.heap,
      );
      tree = { next, dist: Float32Array.from(this.nodeDist) };
      this.trees.set(target, tree);
    }
    return tree;
  }
}

/** Entries per walking tree in `next`. */
export function walkBlock(network: RoadNetwork): number {
  return network.nodeCount + 2 * network.tail.length;
}

/** The pavement state for directed edge d on side `side` (+1 right of travel). */
export function walkState(d: number, side: number): number {
  return 2 * d + (side < 0 ? 1 : 0);
}

/**
 * Dijkstra backwards over pavements to `target`. Leaves in `nodeDist` the
 * seconds from each node to it, in `dist` (2 per directed edge) those from
 * the start of each state, and the tree in `next` from `offset`.
 */
function walkTowards(
  network: RoadNetwork,
  ways: Walkways,
  target: number,
  dist: Float64Array,
  nodeDist: Float64Array,
  next: Int32Array,
  offset: number,
  heap: MinHeap,
): void {
  const N = network.nodeCount;
  const states = dist.length;
  const { inStart, inEdges, tail, walkTime } = network;
  const { armIndex, armStart, turnStart, turn } = ways;
  dist.fill(Infinity);
  next.fill(-1, offset, offset + N + states);
  heap.clear();
  // Walking any pavement into the target gets there.
  for (let i = inStart[target] ?? 0; i < (inStart[target + 1] ?? 0); i++) {
    const p = inEdges[i] ?? 0;
    const cost = walkTime[p] ?? Infinity;
    if (cost === Infinity) {
      continue;
    }
    for (let b = 0; b < 2; b++) {
      dist[2 * p + b] = cost;
      heap.push(cost, 2 * p + b);
    }
  }
  while (heap.length > 0) {
    const d = heap.peekKey();
    const t = heap.pop();
    if (d > (dist[t] ?? Infinity)) {
      continue;
    }
    const v = tail[t >> 1] ?? 0;
    if (v === target) {
      continue;
    }
    // Round v onto t: from arm p ^ 1 for each pavement p coming in.
    const k2 = 2 * ((armStart[v + 1] ?? 0) - (armStart[v] ?? 0));
    const base = turnStart[v] ?? 0;
    const j = armIndex[t >> 1] ?? -1;
    for (let i = inStart[v] ?? 0; i < (inStart[v + 1] ?? 0); i++) {
      const p = inEdges[i] ?? 0;
      const walk = walkTime[p] ?? Infinity;
      if (walk === Infinity) {
        continue;
      }
      const a = armIndex[p ^ 1] ?? -1;
      for (let b = 0; b < 2; b++) {
        // Right of travel coming in is the left of the arm going out: bit 1 - b.
        const round =
          a < 0 || j < 0 ? 0 : (turn[base + (2 * a + 1 - b) * k2 + 2 * j + (t & 1)] ?? 0);
        const nd = d + walk + round;
        const s = 2 * p + b;
        if (nd < (dist[s] ?? Infinity)) {
          dist[s] = nd;
          next[offset + N + s] = t;
          heap.push(nd, s);
        }
      }
    }
  }
  nodeDist.fill(Infinity);
  nodeDist[target] = 0;
  for (let t = 0; t < states; t++) {
    const v = tail[t >> 1] ?? 0;
    if (v !== target && (dist[t] ?? Infinity) < (nodeDist[v] ?? Infinity)) {
      nodeDist[v] = dist[t] ?? Infinity;
      next[offset + v] = t;
    }
  }
}
