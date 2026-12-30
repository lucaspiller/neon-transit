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
  return new RouteBuild(network, walking, zones, inputs).finish(transit);
}

/**
 * A route table built a few destination zones at a time, so the work can be
 * spread over ticks. The table is the same however it is sliced: each zone's
 * part depends only on the inputs. The transit part is built in finish(), from
 * the bus network as it is then.
 */
export class RouteBuild {
  private zone = 0;
  private readonly walk: Float32Array;
  private readonly drive: Float32Array;
  private readonly nextWalk: Int32Array[] = [];
  private readonly nextDrive: Int32Array;
  private readonly driveFrom: Float32Array;
  private readonly dist: Float64Array;
  private readonly heap: MinHeap;
  private readonly network: RoadNetwork;
  private readonly walking: WalkTrees;
  private readonly zones: Zones;
  readonly inputs: RouteInputs;

  constructor(network: RoadNetwork, walking: WalkTrees, zones: Zones, inputs: RouteInputs) {
    this.network = network;
    this.walking = walking;
    this.zones = zones;
    this.inputs = inputs;
    const Z = zones.count;
    const N = network.nodeCount;
    this.walk = new Float32Array(Z * Z);
    this.drive = new Float32Array(Z * Z);
    this.nextDrive = new Int32Array(Z * N);
    this.driveFrom = new Float32Array(Z * N);
    this.dist = new Float64Array(N);
    this.heap = new MinHeap(N);
  }

  /** Builds up to `count` more destination zones. */
  run(count: number): void {
    const { network, zones, dist } = this;
    const Z = zones.count;
    const N = network.nodeCount;
    const end = Math.min(Z, this.zone + count);
    for (let dz = this.zone; dz < end; dz++) {
      const target = zones.node[dz] ?? 0;
      const offset = dz * N;
      const tree = this.walking.tree(target);
      this.nextWalk.push(tree.next);
      for (let oz = 0; oz < Z; oz++) {
        this.walk[oz * Z + dz] = tree.dist[zones.node[oz] ?? 0] ?? Infinity;
      }
      towards(network, target, this.inputs.driveTime, dist, this.nextDrive, offset, this.heap);
      this.driveFrom.set(dist, offset);
      for (let oz = 0; oz < Z; oz++) {
        this.drive[oz * Z + dz] = dist[zones.node[oz] ?? 0] ?? Infinity;
      }
    }
    this.zone = end;
  }

  /** Builds its share of the zones when they are split into `parts`. */
  runShare(parts: number): void {
    this.run(Math.ceil(this.zones.count / parts));
  }

  /** Builds the zones left and the transit part; the table. */
  finish(transit: TransitInputs): RouteTable {
    const { zones, walking } = this;
    const Z = zones.count;
    this.run(Z);
    const S = transit.stopIds.length;
    const egress = new Float32Array(Z * S);
    for (let dz = 0; dz < Z; dz++) {
      const tree = walking.tree(zones.node[dz] ?? 0);
      for (let s = 0; s < S; s++) {
        egress[dz * S + s] = tree.dist[transit.stopNode[s] ?? 0] ?? Infinity;
      }
    }
    return {
      zones: Z,
      nodes: this.network.nodeCount,
      walk: this.walk,
      drive: this.drive,
      nextWalk: this.nextWalk,
      nextDrive: this.nextDrive,
      driveFrom: this.driveFrom,
      parkingPenalty: Float32Array.from(this.inputs.parkingPenalty),
      transit: buildTransitTable(walking, zones, transit, egress),
    };
  }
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
