import { MinHeap } from './heap.ts';
import { DEAD_END_TURN } from './tuning.ts';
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
  /**
   * The directed edge to take next toward each zone's node, having come along
   * directed edge e: destination × directed edges + e; -1 at the node or when
   * unreachable. By the turns cars can make there, so never back down e except
   * at a dead end (see allowedTurns). Starting from a node, see firstDrive.
   */
  readonly nextAfter: Int32Array;
  /** Seconds of driving to each zone's node from the end of each directed edge, same layout as nextAfter; Infinity when unreachable. */
  readonly driveAfter: Float32Array;
  /** RouteInputs.driveTime it was built with. */
  readonly driveTime: Float32Array;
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
  private readonly nextAfter: Int32Array;
  private readonly driveAfter: Float32Array;
  private readonly dist: Float64Array;
  private readonly turns: Turns;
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
    const D = 2 * network.edgeCount;
    this.walk = new Float32Array(Z * Z);
    this.drive = new Float32Array(Z * Z);
    this.nextAfter = new Int32Array(Z * D);
    this.driveAfter = new Float32Array(Z * D);
    this.dist = new Float64Array(D);
    this.heap = new MinHeap(D);
    this.turns = allowedTurns(network, inputs.driveTime);
  }

  /** Builds up to `count` more destination zones. */
  run(count: number): void {
    const { network, zones, dist } = this;
    const Z = zones.count;
    const D = 2 * network.edgeCount;
    const { driveTime } = this.inputs;
    const end = Math.min(Z, this.zone + count);
    for (let dz = this.zone; dz < end; dz++) {
      const target = zones.node[dz] ?? 0;
      const offset = dz * D;
      const tree = this.walking.tree(target);
      this.nextWalk.push(tree.next);
      for (let oz = 0; oz < Z; oz++) {
        this.walk[oz * Z + dz] = tree.dist[zones.node[oz] ?? 0] ?? Infinity;
      }
      towards(network, this.turns, target, driveTime, dist, this.nextAfter, offset, this.heap);
      this.driveAfter.set(dist, offset);
      for (let oz = 0; oz < Z; oz++) {
        const from = zones.node[oz] ?? 0;
        this.drive[oz * Z + dz] =
          from === target
            ? 0
            : startCost(driveTime, dist, firstEdge(network, driveTime, dist, from));
      }
    }
    this.zone = end;
  }

  /**
   * Builds its share of the zones left over the `ticks` left for it. A build begun again part
   * way (a save loaded, a city edited) catches up over those ticks rather than all at the end.
   */
  runShare(ticks: number): void {
    this.run(Math.ceil((this.zones.count - this.zone) / Math.max(1, ticks)));
  }

  /**
   * Whether this build makes the table buildRouteTable would for these: the same walking trees,
   * zone nodes, streets and inputs, to the bit. An edit's is begun before the edit lands.
   */
  matches(network: RoadNetwork, walking: WalkTrees, zones: Zones, inputs: RouteInputs): boolean {
    const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
      if (a.length !== b.length) {
        return false;
      }
      for (let i = 0; i < a.length; i++) {
        if (!Object.is(a[i], b[i])) {
          return false;
        }
      }
      return true;
    };
    const mine = this.network;
    return (
      walking === this.walking &&
      mine.nodeCount === network.nodeCount &&
      same(mine.tail, network.tail) &&
      same(mine.head, network.head) &&
      same(this.zones.node, zones.node) &&
      same(this.inputs.driveTime, inputs.driveTime) &&
      same(this.inputs.parkingPenalty, inputs.parkingPenalty)
    );
  }

  /** Builds the zones left and the transit part; the table, holding `inputs` (equal to its own). */
  finish(transit: TransitInputs, inputs = this.inputs): RouteTable {
    const { zones, walking } = this;
    const Z = zones.count;
    this.run(Z);
    return {
      zones: Z,
      nodes: this.network.nodeCount,
      walk: this.walk,
      drive: this.drive,
      nextWalk: this.nextWalk,
      nextAfter: this.nextAfter,
      driveAfter: this.driveAfter,
      driveTime: inputs.driveTime,
      parkingPenalty: Float32Array.from(inputs.parkingPenalty),
      transit: transitPart(walking, zones, transit),
    };
  }
}

/** The transit part of a route table, for `transit`: walk to a stop, ride, walk on. */
function transitPart(walking: WalkTrees, zones: Zones, transit: TransitInputs): TransitTable {
  const Z = zones.count;
  const S = transit.stopIds.length;
  const egress = new Float32Array(Z * S);
  for (let dz = 0; dz < Z; dz++) {
    const tree = walking.tree(zones.node[dz] ?? 0);
    for (let s = 0; s < S; s++) {
      egress[dz * S + s] = tree.dist[transit.stopNode[s] ?? 0] ?? Infinity;
    }
  }
  return buildTransitTable(walking, zones, transit, egress);
}

/**
 * `table` with its transit part made again for `transit`, its walking and driving as they are: a
 * line or track changed, not the streets, so only the transit part is out of date.
 */
export function withTransit(
  table: RouteTable,
  walking: WalkTrees,
  zones: Zones,
  transit: TransitInputs,
): RouteTable {
  return { ...table, transit: transitPart(walking, zones, transit) };
}

/**
 * The turns cars can make, for the search: per directed edge e, the directed
 * edges p a car can come along and turn onto e from (e's tail is p's head),
 * as inStart / inEdges. A turn is one the lanes link; going back down the
 * street it came along only at a dead end, where no other way on is open
 * (and it costs DEAD_END_TURN more).
 */
export interface Turns {
  readonly inStart: Int32Array;
  readonly inEdges: Int32Array;
}

export function allowedTurns(network: RoadNetwork, driveTime: ArrayLike<number>): Turns {
  const D = 2 * network.edgeCount;
  const { outStart, outEdges, tail, head } = network;
  const open = (n: number): boolean => (driveTime[n] ?? Infinity) < Infinity;
  const deadEnd = (p: number): boolean => {
    const v = head[p] ?? 0;
    for (let i = outStart[v] ?? 0; i < (outStart[v + 1] ?? 0); i++) {
      const n = outEdges[i] ?? 0;
      if (n !== (p ^ 1) && open(n)) {
        return false;
      }
    }
    return true;
  };
  const inStart = new Int32Array(D + 1);
  const list: number[] = [];
  for (let e = 0; e < D; e++) {
    inStart[e] = list.length;
    const v = tail[e] ?? 0;
    for (let i = network.inStart[v] ?? 0; i < (network.inStart[v + 1] ?? 0); i++) {
      const p = network.inEdges[i] ?? 0;
      if (p === (e ^ 1) ? deadEnd(p) : network.lanes.links(p, e).length > 0) {
        list.push(p);
      }
    }
  }
  inStart[D] = list.length;
  return { inStart, inEdges: Int32Array.from(list) };
}

/**
 * The directed edge to start along from `node` toward the zone whose
 * driveAfter part is `after` (no way in to turn from yet, so any way out);
 * -1 when none gets there.
 */
export function firstEdge(
  network: RoadNetwork,
  driveTime: ArrayLike<number>,
  after: ArrayLike<number>,
  node: number,
): number {
  let best = -1;
  let bestCost = Infinity;
  for (let i = network.outStart[node] ?? 0; i < (network.outStart[node + 1] ?? 0); i++) {
    const n = network.outEdges[i] ?? 0;
    const cost = startCost(driveTime, after, n);
    if (cost < bestCost) {
      best = n;
      bestCost = cost;
    }
  }
  return best;
}

/** Seconds from the start of n to the zone whose driveAfter part is `after`. */
function startCost(driveTime: ArrayLike<number>, after: ArrayLike<number>, n: number): number {
  return n < 0 ? Infinity : (driveTime[n] ?? Infinity) + (after[n] ?? Infinity);
}

/** The first directed edge from `node` toward zone dz by table `routes`; -1 at its node or when unreachable. */
export function firstDrive(
  routes: RouteTable,
  network: RoadNetwork,
  dz: number,
  node: number,
): number {
  const D = 2 * network.edgeCount;
  return firstEdge(network, routes.driveTime, routes.driveAfter.subarray(dz * D, dz * D + D), node);
}

/**
 * Dijkstra backwards from the target over the turns cars can make, one state
 * per directed edge: dist[e] is the cost from the end of e to the target and
 * next[offset + e] the edge to turn onto there.
 */
function towards(
  network: RoadNetwork,
  turns: Turns,
  target: number,
  cost: ArrayLike<number>,
  dist: Float64Array,
  next: Int32Array,
  offset: number,
  heap: MinHeap,
): void {
  const D = dist.length;
  dist.fill(Infinity);
  next.fill(-1, offset, offset + D);
  heap.clear();
  for (let i = network.inStart[target] ?? 0; i < (network.inStart[target + 1] ?? 0); i++) {
    const e = network.inEdges[i] ?? 0;
    dist[e] = 0;
    heap.push(0, e);
  }
  const { inStart, inEdges } = turns;
  while (heap.length > 0) {
    const d = heap.peekKey();
    const e = heap.pop();
    if (d > (dist[e] ?? Infinity)) {
      continue;
    }
    const c = cost[e] ?? Infinity;
    if (c === Infinity) {
      continue;
    }
    const nd = d + c;
    const end = inStart[e + 1] ?? 0;
    for (let i = inStart[e] ?? 0; i < end; i++) {
      const p = inEdges[i] ?? 0;
      const np = p === (e ^ 1) ? nd + DEAD_END_TURN : nd;
      if (np < (dist[p] ?? Infinity)) {
        dist[p] = np;
        next[offset + p] = e;
        heap.push(np, p);
      }
    }
  }
}
