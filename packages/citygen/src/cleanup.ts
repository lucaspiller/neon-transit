import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import { StreetFlag } from '@neon-transit/core';
import { MAX_ARMS } from '@neon-transit/roadlab/arms.ts';
import type { Fields } from './fields.ts';
import type { Graph } from './graph.ts';
import { clearOfWater } from './insert.ts';

/** Shortest street edge kept; shorter ones are merged into a junction. */
export const MIN_EDGE = 8;
/** Streets meeting at a node closer than this in angle lose the minor one. */
const MIN_JUNCTION_ANGLE = (18 * Math.PI) / 180;

/**
 * Final tidy-up of the street graph: merges near-coincident junctions,
 * drops streets that meet at a sliver angle, and keeps only the part of the
 * network a car can reach (stairs included where both ends are reachable).
 */
/** `keep` marks edges that must survive (the airport perimeter). */
export function cleanupGraph(
  g: Graph,
  f: Fields,
  keep: (e: number) => boolean = () => false,
): void {
  mergeCoincident(g);
  for (let round = 0; round < 4; round++) {
    const merged = mergeShortEdges(g, f, keep);
    const dropped = dropSliverAngles(g, keep);
    if (merged + dropped === 0) {
      break;
    }
  }
  dropDeadBridges(g);
  keepMainComponent(g);
}

/** Nodes a bridge end must reach without the bridge; matches the bridge-ends check. */
const BRIDGE_REACH = 6;

/**
 * A bridge whose far side was trimmed away (or never grew) goes, with the
 * dead-end road that led to it: a bridge to nowhere is no use to anyone.
 */
export function dropDeadBridges(g: Graph): void {
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] !== true || ((g.flags[e] ?? 0) & StreetFlag.bridge) === 0) {
      continue;
    }
    const a = g.a[e] ?? 0;
    const b = g.b[e] ?? 0;
    if (reaches(g, a, e) && reaches(g, b, e)) {
      continue;
    }
    g.removeEdge(e);
    for (let v of [a, b]) {
      while (g.degree(v) === 1) {
        const only = g.adj[v]?.[0] ?? -1;
        const next = g.other(only, v);
        g.removeEdge(only);
        v = next;
      }
    }
  }
}

/** True when `start` reaches BRIDGE_REACH nodes within as many hops, not using `bridge`. */
function reaches(g: Graph, start: number, bridge: number): boolean {
  const seen = new Set([start]);
  let frontier = [start];
  for (let hop = 0; hop < BRIDGE_REACH && seen.size < BRIDGE_REACH; hop++) {
    const next: number[] = [];
    for (const n of frontier) {
      for (const e of g.adj[n] ?? []) {
        const o = g.other(e, n);
        if (e !== bridge && !seen.has(o)) {
          seen.add(o);
          next.push(o);
        }
      }
    }
    frontier = next;
  }
  return seen.size >= BRIDGE_REACH;
}

/**
 * Nodes on the same spot (two roads drawn to the same router cell, a bridge
 * landing where a street already ends) become one, or their edges would
 * touch without a junction.
 */
function mergeCoincident(g: Graph): void {
  const at = new Map<number, number>();
  for (let n = 0; n < g.nodeCount; n++) {
    if (g.degree(n) === 0) {
      continue;
    }
    // Centimetre cells; the map is 3 km, so x * 1e6 + y never collides.
    const key = Math.round((g.x[n] ?? 0) * 100) * 1e6 + Math.round((g.y[n] ?? 0) * 100);
    const keep = at.get(key);
    if (keep === undefined) {
      at.set(key, n);
      continue;
    }
    for (const d of [...(g.adj[n] ?? [])]) {
      const o = g.other(d, n);
      const kind = g.kind[d] ?? 0;
      const flags = g.flags[d] ?? 0;
      g.removeEdge(d);
      if (o === keep) {
        continue;
      }
      const twin = g.edgeBetween(keep, o);
      if (twin >= 0) {
        g.kind[twin] = Math.max(g.kind[twin] ?? 0, kind);
      } else {
        g.addEdge(keep, o, kind, flags);
      }
    }
  }
}

function mergeShortEdges(g: Graph, f: Fields, keepEdge: (e: number) => boolean): number {
  let count = 0;
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] !== true || g.length(e) >= MIN_EDGE) {
      continue;
    }
    if (foldEdge(g, f, e, keepEdge, MAX_ARMS)) {
      count++;
    }
  }
  return count;
}

/**
 * Folds edge e away by moving one end onto the other, the busier end staying put. Neither may
 * move where that would leave more than `arms` streets at the junction. If neither end can move,
 * the edge goes instead, unless `keepEdge` holds it or only `arms` held it back. True when the
 * graph changed.
 */
export function foldEdge(
  g: Graph,
  f: Fields,
  e: number,
  keepEdge: (e: number) => boolean = () => false,
  arms = Infinity,
): boolean {
  const a = g.a[e] ?? 0;
  const b = g.b[e] ?? 0;
  // A node with kept streets stays where it is.
  const fixed = (n: number): boolean => (g.adj[n] ?? []).some((d) => d !== e && keepEdge(d));
  const can = (k: number, d: number): boolean =>
    !fixed(d) && armsAfterFold(g, k, d) <= arms && canFold(g, f, k, d);
  let [keep, drop] = g.degree(a) >= g.degree(b) ? [a, b] : [b, a];
  if (!can(keep, drop)) {
    [keep, drop] = [drop, keep];
    if (!can(keep, drop)) {
      // Kept, or held back only by the junction it would crowd: it stays, for the fitter to judge.
      if (keepEdge(e) || armsAfterFold(g, a, b) > arms) {
        return false;
      }
      // Neither end can move: lose the stub; components are fixed after.
      g.removeEdge(e);
      return true;
    }
  }
  g.removeEdge(e);
  for (const d of [...(g.adj[drop] ?? [])]) {
    const o = g.other(d, drop);
    const kind = g.kind[d] ?? 0;
    const flags = g.flags[d] ?? 0;
    g.removeEdge(d);
    if (o === keep) {
      continue;
    }
    const twin = g.edgeBetween(keep, o);
    if (twin >= 0) {
      g.kind[twin] = Math.max(g.kind[twin] ?? 0, kind);
    } else {
      g.addEdge(keep, o, kind, flags);
    }
  }
  return true;
}

/** How many streets keep would have once drop's moved onto it: two to one place count once. */
function armsAfterFold(g: Graph, keep: number, drop: number): number {
  const others = new Set<number>();
  for (const n of [keep, drop]) {
    for (const e of g.adj[n] ?? []) {
      others.add(g.other(e, n));
    }
  }
  others.delete(keep);
  others.delete(drop);
  return others.size;
}

/** True when moving drop's streets onto keep crosses nothing and stays dry. */
function canFold(g: Graph, f: Fields, keep: number, drop: number): boolean {
  const kx = g.x[keep] ?? 0;
  const ky = g.y[keep] ?? 0;
  for (const d of g.adj[drop] ?? []) {
    const o = g.other(d, drop);
    if (o === keep) {
      continue;
    }
    const ox = g.x[o] ?? 0;
    const oy = g.y[o] ?? 0;
    const bridge = ((g.flags[d] ?? 0) & StreetFlag.bridge) !== 0;
    if (bridge ? f.water(kx, ky) : !clearOfWater(f, kx, ky, ox, oy)) {
      return false;
    }
    const skip = (e: number): boolean => g.a[e] === drop || g.b[e] === drop;
    if (g.firstCrossing(kx, ky, ox, oy, keep, o, skip) !== undefined) {
      return false;
    }
  }
  return true;
}

function dropSliverAngles(g: Graph, keep: (e: number) => boolean): number {
  let count = 0;
  for (let n = 0; n < g.nodeCount; n++) {
    const edges = g.adj[n] ?? [];
    if (edges.length < 2) {
      continue;
    }
    const angle = (e: number): number => {
      const o = g.other(e, n);
      return PortableMath.atan2((g.y[o] ?? 0) - (g.y[n] ?? 0), (g.x[o] ?? 0) - (g.x[n] ?? 0));
    };
    const sorted = [...edges].sort((p, q) => angle(p) - angle(q));
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i] ?? 0;
      const q = sorted[(i + 1) % sorted.length] ?? 0;
      let gap = angle(q) - angle(p);
      if (gap < 0) {
        gap += Math.PI * 2;
      }
      if (gap < MIN_JUNCTION_ANGLE) {
        // Drop the minor street, or the longer one if they're equal. Never
        // the only way on from a bridge: that would leave it going nowhere.
        const rank = (e: number): number =>
          (keep(e) ? 1e9 : 0) +
          (onlyWayOn(g, e, n) ? 5e8 : 0) +
          (g.kind[e] ?? 0) * 1e6 -
          g.length(e);
        g.removeEdge(rank(p) < rank(q) ? p : q);
        count++;
        break;
      }
    }
  }
  return count;
}

/** True when e, seen from n, is all that joins a bridge end to the rest. */
function onlyWayOn(g: Graph, e: number, n: number): boolean {
  const o = g.other(e, n);
  const ends = g.adj[o] ?? [];
  return (
    ends.length === 2 && ends.some((d) => d !== e && ((g.flags[d] ?? 0) & StreetFlag.bridge) !== 0)
  );
}

/** Removes everything not in the largest car-reachable component. */
export function keepMainComponent(g: Graph): void {
  const comp = new Int32Array(g.nodeCount).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < g.nodeCount; s++) {
    if (comp[s] !== -1 || g.degree(s) === 0) {
      continue;
    }
    const id = sizes.length;
    let size = 0;
    const stack = [s];
    comp[s] = id;
    while (stack.length > 0) {
      const n = stack.pop() ?? 0;
      size++;
      for (const e of g.adj[n] ?? []) {
        if ((g.flags[e] ?? 0) & StreetFlag.path) {
          continue;
        }
        const o = g.other(e, n);
        if (comp[o] === -1) {
          comp[o] = id;
          stack.push(o);
        }
      }
    }
    sizes.push(size);
  }
  let main = 0;
  sizes.forEach((v, i) => {
    if (v > (sizes[main] ?? 0)) {
      main = i;
    }
  });
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] === true && (comp[g.a[e] ?? 0] !== main || comp[g.b[e] ?? 0] !== main)) {
      g.removeEdge(e);
    }
  }
}
