import type { City, StreetKind } from '@neon-transit/core';
import { StreetFlag } from '@neon-transit/core';
import type { StreetLanes } from './lanes.ts';
import { streetLanes } from './lanes.ts';
import {
  CAR_SPEED,
  JAM_SPACING,
  KERB_DENSITY_CUT,
  KERB_JUNCTION_CLEAR,
  KERB_PER_CAR,
  KERB_SHARE,
  STAIRS_MIN_SPEED,
  WALK_SPEED,
} from './tuning.ts';
import { exp } from './exp.ts';

/**
 * The street graph as the simulation sees it, derived from the city on load.
 * Every street edge e is two directed edges: 2e runs from → to, 2e + 1 runs
 * to → from. Traffic, routes and walking times are all per directed edge.
 */
export class RoadNetwork {
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** Per street edge: 3D length in metres along its Road Lab road, node to node (at least 1). */
  readonly length: Float64Array;
  /** Per street edge: kerb spaces for parked cars. */
  readonly kerbSpaces: Int32Array;
  /** Per directed edge: start and end node. */
  readonly tail: Int32Array;
  readonly head: Int32Array;
  /** Per directed edge: walking time in seconds, slope included. */
  readonly walkTime: Float64Array;
  /** Per directed edge: free-flow car speed in m/s; 0 where cars can't go (paths). */
  readonly carSpeed: Float64Array;
  /** Per edge: 1 for a depot's access road, which only buses and trams drive. */
  readonly depotRoad: Uint8Array;
  /** Per directed edge: rise over run, positive uphill. */
  readonly slope: Float64Array;
  /** Per directed edge: cars that fit before the segment is full. */
  readonly capacity: Int32Array;
  /** Per node: 1 for a junction with signals. */
  readonly signal: Uint8Array;
  /** Per node: 1 when it's on the main network cars can reach. */
  readonly drivable: Uint8Array;
  /** Directed edges into each node, CSR: inStart[n] to inStart[n + 1]. */
  readonly inStart: Int32Array;
  readonly inEdges: Int32Array;
  /** Directed edges out of each node, CSR. */
  readonly outStart: Int32Array;
  readonly outEdges: Int32Array;
  /** Where vehicles drive: the Road Lab lanes and the connectors through junctions. */
  readonly lanes: StreetLanes;
  readonly city: City;

  constructor(city: City) {
    this.city = city;
    this.lanes = streetLanes(city);
    const { from, to, kind, flags } = city.edges;
    const { x, y, z } = city.nodes;
    const n = x.length;
    const m = from.length;
    this.nodeCount = n;
    this.edgeCount = m;
    this.length = new Float64Array(m);
    this.kerbSpaces = new Int32Array(m);
    this.tail = new Int32Array(2 * m);
    this.head = new Int32Array(2 * m);
    this.walkTime = new Float64Array(2 * m);
    this.carSpeed = new Float64Array(2 * m);
    this.depotRoad = new Uint8Array(m);
    this.slope = new Float64Array(2 * m);
    this.capacity = new Int32Array(2 * m);
    this.signal = new Uint8Array(n);
    this.drivable = new Uint8Array(n);

    const frontDensity = averageFrontDensity(city);
    const degree = new Int32Array(n);
    const majorDegree = new Int32Array(n);
    for (let e = 0; e < m; e++) {
      const a = from[e] ?? 0;
      const b = to[e] ?? 0;
      const k = (kind[e] ?? 0) as StreetKind;
      const f = flags[e] ?? 0;
      const path = (f & StreetFlag.path) !== 0;
      const bridge = (f & StreetFlag.bridge) !== 0;
      const depot = (f & StreetFlag.depot) !== 0;
      this.depotRoad[e] = depot ? 1 : 0;
      const horizontal =
        this.lanes.roadLength[e] ??
        Math.hypot((x[b] ?? 0) - (x[a] ?? 0), (y[b] ?? 0) - (y[a] ?? 0));
      const rise = (z[b] ?? 0) - (z[a] ?? 0);
      const length = Math.max(Math.hypot(horizontal, rise), 1);
      this.length[e] = length;
      const slope = horizontal > 0.5 ? rise / horizontal : 0;
      for (const dir of [0, 1]) {
        const d = 2 * e + dir;
        this.tail[d] = dir === 0 ? a : b;
        this.head[d] = dir === 0 ? b : a;
        const s = dir === 0 ? slope : -slope;
        this.slope[d] = s;
        let speed = WALK_SPEED * tobler(s);
        if (path) {
          speed = Math.max(speed, STAIRS_MIN_SPEED);
        }
        this.walkTime[d] = length / speed;
        this.carSpeed[d] = path ? 0 : CAR_SPEED[k];
        const lanes = this.lanes.lanes(d);
        this.capacity[d] = path ? 0 : Math.max(1, Math.floor((length * lanes) / JAM_SPACING));
      }
      if (!path && !bridge && !depot) {
        const kerb = Math.max(0, length - 2 * KERB_JUNCTION_CLEAR) * 2;
        const share = KERB_SHARE[k] * (1 - KERB_DENSITY_CUT * (frontDensity[e] ?? 0));
        this.kerbSpaces[e] = Math.floor((kerb * share) / KERB_PER_CAR);
      }
      if (!path) {
        degree[a] = (degree[a] ?? 0) + 1;
        degree[b] = (degree[b] ?? 0) + 1;
        if (k >= 2) {
          majorDegree[a] = (majorDegree[a] ?? 0) + 1;
          majorDegree[b] = (majorDegree[b] ?? 0) + 1;
        }
      }
    }
    // Signals where 2 or more main roads meet at a real junction.
    for (let v = 0; v < n; v++) {
      this.signal[v] = (degree[v] ?? 0) >= 3 && (majorDegree[v] ?? 0) >= 2 ? 1 : 0;
    }

    const csr = (key: Int32Array): { start: Int32Array; edges: Int32Array } => {
      const start = new Int32Array(n + 1);
      for (let d = 0; d < 2 * m; d++) {
        const v = key[d] ?? 0;
        start[v + 1] = (start[v + 1] ?? 0) + 1;
      }
      for (let v = 0; v < n; v++) {
        start[v + 1] = (start[v + 1] ?? 0) + (start[v] ?? 0);
      }
      const fill = start.slice(0, n);
      const edges = new Int32Array(2 * m);
      for (let d = 0; d < 2 * m; d++) {
        const v = key[d] ?? 0;
        edges[fill[v] ?? 0] = d;
        fill[v] = (fill[v] ?? 0) + 1;
      }
      return { start, edges };
    };
    const incoming = csr(this.head);
    this.inStart = incoming.start;
    this.inEdges = incoming.edges;
    const outgoing = csr(this.tail);
    this.outStart = outgoing.start;
    this.outEdges = outgoing.edges;
    this.markDrivable();
  }

  x(node: number): number {
    return this.city.nodes.x[node] ?? 0;
  }

  y(node: number): number {
    return this.city.nodes.y[node] ?? 0;
  }

  /** Length of a directed edge. */
  lengthOf(directed: number): number {
    return this.length[directed >> 1] ?? 1;
  }

  /** The biggest set of nodes joined by streets cars can use, but for the ends of depot roads. */
  private markDrivable(): void {
    const n = this.nodeCount;
    const component = new Int32Array(n).fill(-1);
    const sizes: number[] = [];
    const stack: number[] = [];
    for (let start = 0; start < n; start++) {
      if (component[start] !== -1 || !this.hasCarEdge(start)) {
        continue;
      }
      const id = sizes.length;
      let size = 0;
      component[start] = id;
      stack.push(start);
      while (stack.length > 0) {
        const v = stack.pop() ?? 0;
        size++;
        for (let i = this.outStart[v] ?? 0; i < (this.outStart[v + 1] ?? 0); i++) {
          const d = this.outEdges[i] ?? 0;
          const w = this.head[d] ?? 0;
          if ((this.carSpeed[d] ?? 0) > 0 && component[w] === -1) {
            component[w] = id;
            stack.push(w);
          }
        }
      }
      sizes.push(size);
    }
    let main = 0;
    sizes.forEach((size, id) => {
      if (size > (sizes[main] ?? 0)) {
        main = id;
      }
    });
    // A depot's road ends in a node nothing else touches: cars don't head for it.
    const { from, to, flags } = this.city.edges;
    const onStreet = new Uint8Array(n);
    for (let e = 0; e < from.length; e++) {
      if (((flags[e] ?? 0) & StreetFlag.depot) === 0) {
        onStreet[from[e] ?? 0] = 1;
        onStreet[to[e] ?? 0] = 1;
      }
    }
    for (let v = 0; v < n; v++) {
      this.drivable[v] = component[v] === main && onStreet[v] === 1 ? 1 : 0;
    }
  }

  /** Whether cars (not buses) may drive directed edge `d`: it has a car speed and isn't a depot's road. */
  carsMayTake(d: number): boolean {
    return (this.carSpeed[d] ?? 0) > 0 && this.depotRoad[d >> 1] === 0;
  }

  private hasCarEdge(node: number): boolean {
    for (let i = this.outStart[node] ?? 0; i < (this.outStart[node + 1] ?? 0); i++) {
      if ((this.carSpeed[this.outEdges[i] ?? 0] ?? 0) > 0) {
        return true;
      }
    }
    return false;
  }
}

/**
 * Tobler's hiking function as a share of flat walking speed: fastest
 * slightly downhill, slower uphill and on steep descents.
 */
export function tobler(slope: number): number {
  return exp(-3.5 * Math.abs(slope + 0.05)) / exp(-3.5 * 0.05);
}

/** Mean density of the lots fronting each edge; 0 for edges with none. */
function averageFrontDensity(city: City): Float32Array {
  const m = city.edges.from.length;
  const sum = new Float32Array(m);
  const count = new Int32Array(m);
  const { frontEdge, density } = city.lots;
  for (let l = 0; l < frontEdge.length; l++) {
    const e = frontEdge[l] ?? -1;
    if (e >= 0 && e < m) {
      sum[e] = (sum[e] ?? 0) + (density[l] ?? 0);
      count[e] = (count[e] ?? 0) + 1;
    }
  }
  for (let e = 0; e < m; e++) {
    const c = count[e] ?? 0;
    sum[e] = c > 0 ? (sum[e] ?? 0) / c : 0;
  }
  return sum;
}
