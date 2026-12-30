import { MinHeap } from './heap.ts';
import type { RoadNetwork } from './network.ts';
import type { TransitInputs, TransitTable } from './transit.ts';
import { buildTransitTable, NO_TRANSIT } from './transit.ts';
import type { WalkTrees } from './walk-routes.ts';
import type { Zones } from './zones.ts';

/**
 * What a route table is built from. Captured from the simulation at one
 * tick and stored in saves, so a loaded game rebuilds the exact table.
 */
export interface RouteInputs {
  /** Per directed edge: seconds to drive it now, signal wait included; Infinity where cars can't go. */
  readonly driveTime: Float32Array;
  /** Per zone: seconds a driver expects to lose to finding a kerb space there. */
  readonly parkingPenalty: Float32Array;
}

/**
 * The best journey of each shape between every pair of zones, and the
 * next-hop trees that let a traveller follow it.
 */
export interface RouteTable {
  readonly zones: number;
  readonly nodes: number;
  /** Seconds, indexed origin × zones + destination, zone node to zone node. */
  readonly walk: Float32Array;
  /** Seconds of driving, same layout; Infinity when cars can't get there. */
  readonly drive: Float32Array;
  /** Per destination zone, the walking tree toward its node (see walk-routes.ts). */
  readonly nextWalk: readonly Int32Array[];
  /** Next directed edge toward each zone's node: destination × nodes + node; -1 at the node or when unreachable. */
  readonly nextDrive: Int32Array;
  /** Seconds of driving to each zone's node from each node, same layout as nextDrive; Infinity when unreachable. */
  readonly driveFrom: Float32Array;
  readonly parkingPenalty: Float32Array;
  /** Walk → bus → walk journeys, with the stop-level choices. */
  readonly transit: TransitTable;
}

export function buildRouteTable(
  network: RoadNetwork,
  walking: WalkTrees,
  zones: Zones,
  inputs: RouteInputs,
  transit: TransitInputs = NO_TRANSIT,
): RouteTable {
  const S = transit.stopIds.length;
  const egress = new Float32Array(zones.count * S);
  const Z = zones.count;
  const N = network.nodeCount;
  const walk = new Float32Array(Z * Z);
  const drive = new Float32Array(Z * Z);
  const nextWalk: Int32Array[] = [];
  const nextDrive = new Int32Array(Z * N);
  const driveFrom = new Float32Array(Z * N);
  const dist = new Float64Array(N);
  const heap = new MinHeap(N);
  for (let dz = 0; dz < Z; dz++) {
    const target = zones.node[dz] ?? 0;
    const offset = dz * N;
    const tree = walking.tree(target);
    nextWalk.push(tree.next);
    for (let oz = 0; oz < Z; oz++) {
      walk[oz * Z + dz] = tree.dist[zones.node[oz] ?? 0] ?? Infinity;
    }
    for (let s = 0; s < S; s++) {
      egress[dz * S + s] = tree.dist[transit.stopNode[s] ?? 0] ?? Infinity;
    }
    towards(network, target, inputs.driveTime, dist, nextDrive, offset, heap);
    driveFrom.set(dist, offset);
    for (let oz = 0; oz < Z; oz++) {
      drive[oz * Z + dz] = dist[zones.node[oz] ?? 0] ?? Infinity;
    }
  }
  return {
    zones: Z,
    nodes: N,
    walk,
    drive,
    nextWalk,
    nextDrive,
    driveFrom,
    parkingPenalty: Float32Array.from(inputs.parkingPenalty),
    transit: buildTransitTable(walking, zones, transit, egress),
  };
}

/**
 * Dijkstra backwards from the target over incoming edges: dist[v] is the
 * cost from v to the target and next[offset + v] the edge v should take.
 */
function towards(
  network: RoadNetwork,
  target: number,
  cost: ArrayLike<number>,
  dist: Float64Array,
  next: Int32Array,
  offset: number,
  heap: MinHeap,
): void {
  const N = network.nodeCount;
  dist.fill(Infinity);
  next.fill(-1, offset, offset + N);
  const { inStart, inEdges, tail } = network;
  dist[target] = 0;
  heap.clear();
  heap.push(0, target);
  while (heap.length > 0) {
    const d = heap.peekKey();
    const u = heap.pop();
    if (d > (dist[u] ?? Infinity)) {
      continue;
    }
    const end = inStart[u + 1] ?? 0;
    for (let i = inStart[u] ?? 0; i < end; i++) {
      const edge = inEdges[i] ?? 0;
      const c = cost[edge] ?? Infinity;
      if (c === Infinity) {
        continue;
      }
      const v = tail[edge] ?? 0;
      const nd = d + c;
      if (nd < (dist[v] ?? Infinity)) {
        dist[v] = nd;
        next[offset + v] = edge;
        heap.push(nd, v);
      }
    }
  }
}
