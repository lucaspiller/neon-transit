import type { City } from '@neon-transit/core';
import { StreetFlag, StreetKind } from '@neon-transit/core';
import type { Fields } from './fields.ts';
import type { Graph } from './graph.ts';
import type { Noise2 } from './noise.ts';
import { layLine, Router } from './roads.ts';
import { MinHeap } from './terrain.ts';

/**
 * The player builds transit, not roads, so the main roads have to be there
 * from the start: every district joined to its neighbours by avenues that
 * run more or less straight. Growth leaves gaps (a radial that stops at the
 * edge of a quarter, two districts linked only through side streets), so
 * after the street graph is done the best street path between each pair of
 * neighbouring districts is upgraded to an avenue, the way real main roads
 * are old streets that got busy.
 */

/** District centres closer than this, metres, count as neighbours. */
export const NEIGHBOUR_RANGE = 1500;
/**
 * Along main roads, neighbouring districts may be at most this much further
 * apart than in a straight line. A backstop, not a target: the worst of 200
 * seeds is 4.7 (an airport or a hill in the way); the median worst is 2.2.
 */
export const MAX_DETOUR = 5;
/** Pairs already joined within this detour are left alone. */
const GOOD_ENOUGH = 1.35;

type Streets = Pick<City, 'nodes' | 'edges'>;

/** Adjacency lists for a compact street graph. */
export function adjacency(edges: City['edges'], nodeCount: number): number[][] {
  const around: number[][] = Array.from({ length: nodeCount }, () => []);
  for (let e = 0; e < edges.from.length; e++) {
    around[edges.from[e] ?? 0]?.push(e);
    around[edges.to[e] ?? 0]?.push(e);
  }
  return around;
}

function edgeLength(s: Streets, e: number): number {
  const a = s.edges.from[e] ?? 0;
  const b = s.edges.to[e] ?? 0;
  return Math.hypot(
    (s.nodes.x[b] ?? 0) - (s.nodes.x[a] ?? 0),
    (s.nodes.y[b] ?? 0) - (s.nodes.y[a] ?? 0),
  );
}

export function isMajor(s: Streets, e: number): boolean {
  return (s.edges.kind[e] ?? 0) >= StreetKind.avenue && !isStairs(s, e);
}

function isStairs(s: Streets, e: number): boolean {
  return ((s.edges.flags[e] ?? 0) & StreetFlag.stairs) !== 0;
}

/**
 * Shortest paths from the nearest of `starts` over the edges `cost` allows
 * (Infinity bars an edge). Returns distances and the edge each node was
 * reached by. With a `target`, stops once that is reached: its distance
 * and path are final, the rest may not be.
 */
export function shortestPaths(
  s: Streets,
  around: readonly (readonly number[])[],
  starts: readonly number[],
  cost: (e: number) => number,
  target = -1,
): { dist: Float64Array; via: Int32Array } {
  const n = s.nodes.x.length;
  const dist = new Float64Array(n).fill(Infinity);
  const via = new Int32Array(n).fill(-1);
  const heap = new MinHeap();
  for (const start of starts) {
    dist[start] = 0;
    heap.push(start, 0);
  }
  while (heap.size > 0) {
    const d = heap.peekKey();
    const v = heap.pop();
    if (d > (dist[v] ?? Infinity)) {
      continue;
    }
    if (v === target) {
      break;
    }
    for (const e of around[v] ?? []) {
      const c = cost(e);
      if (!Number.isFinite(c)) {
        continue;
      }
      const o = s.edges.from[e] === v ? (s.edges.to[e] ?? 0) : (s.edges.from[e] ?? 0);
      if (d + c < (dist[o] ?? Infinity)) {
        dist[o] = d + c;
        via[o] = e;
        heap.push(o, d + c);
      }
    }
  }
  return { dist, via };
}

/** The node nearest (x, y) that `ok` accepts, and how far it is; -1 when none. */
export function nearestNode(
  s: Streets,
  x: number,
  y: number,
  ok: (n: number) => boolean,
): { node: number; d: number } {
  let node = -1;
  let best = Infinity;
  for (let n = 0; n < s.nodes.x.length; n++) {
    const d = Math.hypot((s.nodes.x[n] ?? 0) - x, (s.nodes.y[n] ?? 0) - y);
    if (d < best && ok(n)) {
      best = d;
      node = n;
    }
  }
  return { node, d: best };
}

/**
 * Upgrades street paths to avenues until every pair of neighbouring
 * districts is joined by main roads with a modest detour, and the main
 * roads form one network. Edits `streets.edges.kind` in place.
 */
export function linkDistricts(
  streets: Streets,
  centreX: ArrayLike<number>,
  centreY: ArrayLike<number>,
  height: (x: number, y: number) => number,
  banned?: Uint8Array,
): void {
  const { nodes, edges } = streets;
  const around = adjacency(edges, nodes.x.length);
  const major = (e: number): number => (isMajor(streets, e) ? edgeLength(streets, e) : Infinity);
  // Upgrading: main roads are cheapest, then streets; lanes, steep climbs
  // and stairs are avoided so the new avenues stay drivable.
  // Length and grade per edge, once: only the kind changes as roads are upgraded.
  const lengths = new Float64Array(edges.from.length);
  const grades = new Float64Array(edges.from.length);
  for (let e = 0; e < edges.from.length; e++) {
    const len = edgeLength(streets, e);
    const a = edges.from[e] ?? 0;
    const b = edges.to[e] ?? 0;
    lengths[e] = len;
    grades[e] =
      Math.abs(
        height(nodes.x[b] ?? 0, nodes.y[b] ?? 0) - height(nodes.x[a] ?? 0, nodes.y[a] ?? 0),
      ) / Math.max(len, 1);
  }
  const upgrade = (e: number): number => {
    if (isStairs(streets, e)) {
      return Infinity;
    }
    // A street Road Lab would not take wider stays as it is, unless it is a main road already.
    if (banned?.[e] === 1 && (edges.kind[e] ?? 0) < StreetKind.avenue) {
      return Infinity;
    }
    const len = lengths[e] ?? 0;
    const kind = edges.kind[e] ?? 0;
    const factor = kind >= StreetKind.avenue ? 0.6 : kind === StreetKind.street ? 1 : 1.6;
    return len * factor * (1 + Math.max(0, (grades[e] ?? 0) - 0.06) * 25);
  };
  const promote = (end: number, via: Int32Array): void => {
    for (let v = end, guard = 0; via[v] !== -1 && guard < nodes.x.length; guard++) {
      const e = via[v] ?? -1;
      if (e < 0) {
        break;
      }
      if ((edges.kind[e] ?? 0) < StreetKind.avenue) {
        edges.kind[e] = StreetKind.avenue;
      }
      v = edges.from[e] === v ? (edges.to[e] ?? 0) : (edges.from[e] ?? 0);
    }
  };
  // A district joins at a node a main road can reach: one with a street that may be widened.
  const reachable = (n: number): boolean => (around[n] ?? []).some((e) => upgrade(e) < Infinity);

  const count = centreX.length;
  const anchors = Array.from(
    { length: count },
    (_, d) => nearestNode(streets, centreX[d] ?? 0, centreY[d] ?? 0, reachable).node,
  );
  const pairs: { a: number; b: number; straight: number }[] = [];
  for (let a = 0; a < count; a++) {
    for (let b = a + 1; b < count; b++) {
      const straight = Math.hypot(
        (centreX[a] ?? 0) - (centreX[b] ?? 0),
        (centreY[a] ?? 0) - (centreY[b] ?? 0),
      );
      if (straight <= NEIGHBOUR_RANGE) {
        pairs.push({ a, b, straight });
      }
    }
  }
  pairs.sort((p, q) => p.straight - q.straight || p.a - q.a || p.b - q.b);
  for (const { a, b, straight } of pairs) {
    const from = anchors[a] ?? -1;
    const to = anchors[b] ?? -1;
    if (from < 0 || to < 0) {
      continue;
    }
    const now = shortestPaths(streets, around, [from], major, to).dist[to] ?? Infinity;
    if (now <= straight * GOOD_ENOUGH) {
      continue;
    }
    promote(to, shortestPaths(streets, around, [from], upgrade, to).via);
  }

  // Loose ends of main road (a radial that stops in a quarter) join the
  // network by the cheapest street path.
  for (let guard = 0; guard < 40; guard++) {
    const comp = majorComponents(streets, around);
    if (comp.count <= 1) {
      break;
    }
    // From the biggest component, reach the nearest node of any other one.
    const main: number[] = [];
    comp.id.forEach((c, n) => {
      if (c === comp.biggest) {
        main.push(n);
      }
    });
    const { dist, via } = shortestPaths(streets, around, main, upgrade);
    let target = -1;
    let best = Infinity;
    for (let n = 0; n < nodes.x.length; n++) {
      const c = comp.id[n] ?? -1;
      if (c >= 0 && c !== comp.biggest && (dist[n] ?? Infinity) < best) {
        best = dist[n] ?? Infinity;
        target = n;
      }
    }
    if (target < 0) {
      break;
    }
    promote(target, via);
  }
}

/** Components of the main-road network: a component id per node (-1 off it). */
export function majorComponents(
  s: Streets,
  around: readonly (readonly number[])[],
): { id: Int32Array; count: number; biggest: number } {
  const n = s.nodes.x.length;
  const id = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  for (let start = 0; start < n; start++) {
    if (id[start] !== -1 || !(around[start] ?? []).some((e) => isMajor(s, e))) {
      continue;
    }
    const c = sizes.length;
    let size = 0;
    const stack = [start];
    id[start] = c;
    while (stack.length > 0) {
      const v = stack.pop() ?? 0;
      size++;
      for (const e of around[v] ?? []) {
        if (!isMajor(s, e)) {
          continue;
        }
        const o = s.edges.from[e] === v ? (s.edges.to[e] ?? 0) : (s.edges.from[e] ?? 0);
        if (id[o] === -1) {
          id[o] = c;
          stack.push(o);
        }
      }
    }
    sizes.push(size);
  }
  let biggest = 0;
  sizes.forEach((size, c) => {
    if (size > (sizes[biggest] ?? 0)) {
      biggest = c;
    }
  });
  return { id, count: sizes.length, biggest };
}

/**
 * Sample places that must be joined by a sensible road: grid spacing in
 * metres, and how much longer than the straight line the street path may be
 * before a new road is laid. Fine for quarters, coarse for districts.
 */
/**
 * The new road must beat min(detour now x 0.7, 1.6), so any detour past
 * 1.6 / 0.7 = 2.29 decides the same; distances past this are not needed.
 */
const CAP_DETOUR = 2.3;
const GAP_SCALES = [
  { spacing: 400, detour: 1.8 },
  { spacing: 900, detour: 1.6 },
] as const;

/**
 * Where the streets that grew don't join two nearby parts of the city
 * without a long way round (a river with no bridge, a ridge), a new avenue
 * is routed across: over the water on a bridge, along the contours up a
 * hill. Sample places sit on a coarse grid; each is checked against its
 * grid neighbours.
 */
export function closeGaps(g: Graph, f: Fields, noise: Noise2): void {
  const router = new Router(f, noise);
  for (const { spacing, detour } of GAP_SCALES) {
    closeGapsAt(g, f, router, spacing, detour);
  }
}

function closeGapsAt(g: Graph, f: Fields, router: Router, spacing: number, detour: number): void {
  const places: number[] = [];
  for (let y = spacing / 2; y < g.size; y += spacing) {
    for (let x = spacing / 2; x < g.size; x += spacing) {
      places.push(g.nearestNode(x, y, spacing / 3, (n) => g.degree(n) === 0));
    }
  }
  const cols = Math.ceil((g.size - spacing / 2) / spacing);
  places.forEach((from, i) => {
    if (from < 0) {
      return;
    }
    // The neighbours east, north-west, north and north-east: each pair once.
    const targets: number[] = [];
    for (const [di, dj] of [
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
    ] as const) {
      const ci = (i % cols) + di;
      const cj = Math.floor(i / cols) + dj;
      if (ci >= 0 && ci < cols && cj < cols) {
        const to = places[cj * cols + ci] ?? -1;
        if (to >= 0) {
          targets.push(to);
        }
      }
    }
    // A detour past CAP_DETOUR decides the same as no way round at all, so
    // the search stops there instead of covering the whole city.
    let limit = 0;
    for (const to of targets) {
      const straight = Math.hypot(
        (g.x[to] ?? 0) - (g.x[from] ?? 0),
        (g.y[to] ?? 0) - (g.y[from] ?? 0),
      );
      limit = Math.max(limit, straight * CAP_DETOUR);
    }
    let dist = graphDistances(g, from, limit);
    for (const to of targets) {
      const ax = g.x[from] ?? 0;
      const ay = g.y[from] ?? 0;
      const bx = g.x[to] ?? 0;
      const by = g.y[to] ?? 0;
      const straight = Math.hypot(bx - ax, by - ay);
      const now = (dist[to] ?? Infinity) / straight;
      if (straight < spacing / 2 || now <= detour) {
        continue;
      }
      const line = router.route(ax, ay, bx, by, { waterCost: 60, maxGrade: 0.08, repel: 1 });
      if (line === undefined) {
        continue;
      }
      let len = 0;
      for (let k = 2; k < line.length; k += 2) {
        len += Math.hypot(
          (line[k] ?? 0) - (line[k - 2] ?? 0),
          (line[k + 1] ?? 0) - (line[k - 1] ?? 0),
        );
      }
      // Only worth it when the new road really is the short way.
      if (len / straight < Math.min(now * 0.7, 1.6)) {
        const before = g.edgeCount;
        layLine(g, f, from, to, line, StreetKind.avenue, 340, 60);
        // A late road can be stopped by the streets already there; whatever
        // of it leads nowhere (a bridge to an empty bank) goes again.
        pruneDangling(g, before);
        dist = graphDistances(g, from, limit);
      }
    }
  });
}

/**
 * Street distance from `start` to every node, by car (no stairs). Nodes
 * further than `limit` may be left at Infinity.
 */
function graphDistances(g: Graph, start: number, limit: number): Float64Array {
  const dist = new Float64Array(g.nodeCount).fill(Infinity);
  const heap = new MinHeap();
  dist[start] = 0;
  heap.push(start, 0);
  while (heap.size > 0) {
    const d = heap.peekKey();
    if (d > limit) {
      break;
    }
    const v = heap.pop();
    if (d > (dist[v] ?? Infinity)) {
      continue;
    }
    for (const e of g.adj[v] ?? []) {
      if (((g.flags[e] ?? 0) & StreetFlag.stairs) !== 0) {
        continue;
      }
      const o = g.other(e, v);
      const nd = d + g.length(e);
      if (nd < (dist[o] ?? Infinity)) {
        dist[o] = nd;
        heap.push(o, nd);
      }
    }
  }
  return dist;
}

/** Peels new edges (index from `first` on) that end in a dead end, until none do. */
function pruneDangling(g: Graph, first: number): void {
  for (let changed = true; changed;) {
    changed = false;
    for (let e = first; e < g.edgeCount; e++) {
      if (g.alive[e] === true && (g.degree(g.a[e] ?? 0) < 2 || g.degree(g.b[e] ?? 0) < 2)) {
        g.removeEdge(e);
        changed = true;
      }
    }
  }
}

/**
 * Bits of main road cut off from the main network, where no street could be widened to join
 * them, go back to being streets: a main road that leads nowhere misleads the player.
 */
export function demoteStrayMainRoads(streets: Streets): void {
  const { nodes, edges } = streets;
  const comp = majorComponents(streets, adjacency(edges, nodes.x.length));
  if (comp.count <= 1) {
    return;
  }
  for (let e = 0; e < edges.from.length; e++) {
    const c = comp.id[edges.from[e] ?? 0] ?? -1;
    if (isMajor(streets, e) && c !== comp.biggest) {
      edges.kind[e] = StreetKind.street;
    }
  }
}
