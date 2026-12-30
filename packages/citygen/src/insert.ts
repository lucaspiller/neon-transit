import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import { StreetFlag, StreetKind } from '@neon-transit/core';
import { MAX_ARMS } from '@neon-transit/roadlab/arms.ts';
import type { Fields } from './fields.ts';
import type { Graph } from './graph.ts';

/**
 * Adding streets to the graph while keeping it planar: snapping to nearby
 * nodes and edges, and splitting edges where a new street crosses them.
 */

const NODE_SNAP = 10;
const EDGE_SNAP = 7;
/** Junctions closer than this to an existing node reuse it. */
const JUNCTION_SNAP = 7;

/** True when node n already has as many streets as a junction may: new ones join elsewhere. */
export function full(g: Graph, n: number): boolean {
  return g.degree(n) >= MAX_ARMS;
}

export function addEdgeOnce(g: Graph, a: number, b: number, kind: number, flags = 0): number {
  if (a === b) {
    return -1;
  }
  const existing = g.edgeBetween(a, b);
  if (existing >= 0) {
    g.kind[existing] = Math.max(g.kind[existing] ?? 0, kind);
    return existing;
  }
  return g.addEdge(a, b, kind, flags);
}

function crosses(g: Graph, a: number, b: number): boolean {
  return g.firstCrossing(g.x[a] ?? 0, g.y[a] ?? 0, g.x[b] ?? 0, g.y[b] ?? 0, a, b) !== undefined;
}

/** A node at (x, y): an existing one nearby, a split of a nearby edge, or a new one. */
export function attach(g: Graph, x: number, y: number, skipNode = -1): number {
  const n = g.nearestNode(x, y, NODE_SNAP, (m) => m === skipNode);
  if (n >= 0) {
    return n;
  }
  const near = g.nearestEdge(
    x,
    y,
    EDGE_SNAP,
    (e) => g.a[e] === skipNode || g.b[e] === skipNode || isBridge(g, e),
  );
  if (near !== undefined) {
    return junctionOn(g, near.edge, near.x, near.y);
  }
  return g.addNode(x, y);
}

/**
 * A node on edge e at (x, y): one of its ends when close, else a split. With `spare`, -1 when the
 * end is full: side streets keep off busy junctions, main roads still go through them.
 */
function junctionOn(g: Graph, e: number, x: number, y: number, spare = false): number {
  const a = g.a[e] ?? 0;
  const b = g.b[e] ?? 0;
  const da = Math.hypot((g.x[a] ?? 0) - x, (g.y[a] ?? 0) - y);
  const db = Math.hypot((g.x[b] ?? 0) - x, (g.y[b] ?? 0) - y);
  const end = da <= db ? a : b;
  if (Math.min(da, db) < JUNCTION_SNAP) {
    return spare && full(g, end) ? -1 : end;
  }
  return g.splitEdge(e, x, y);
}

/**
 * Draws a road from node `from` to (x, y), making junctions where it crosses
 * other streets and carrying on through them. Returns the end node.
 */
export function through(
  g: Graph,
  f: Fields,
  from: number,
  x: number,
  y: number,
  kind: number,
): number {
  let cur = from;
  for (let guard = 0; guard < 40; guard++) {
    const cx = g.x[cur] ?? 0;
    const cy = g.y[cur] ?? 0;
    const hit = g.firstCrossing(cx, cy, x, y, cur);
    if (hit !== undefined && isBridge(g, hit.edge)) {
      return cur;
    }
    if (hit !== undefined) {
      const jx = cx + (x - cx) * hit.t;
      const jy = cy + (y - cy) * hit.t;
      let j = junctionOn(g, hit.edge, jx, jy);
      if (j !== cur && crosses(g, cur, j) && g.alive[hit.edge] === true) {
        // Snapping to the crossed edge's end would cross something else.
        j = g.splitEdge(hit.edge, jx, jy);
      }
      if (j !== cur && !crosses(g, cur, j) && dry(g, f, cur, j)) {
        addEdgeOnce(g, cur, j, kind);
        cur = j;
        continue;
      }
      return cur;
    }
    let end = attach(g, x, y, cur);
    if (end === cur) {
      return cur;
    }
    if (crosses(g, cur, end)) {
      end = g.addNode(x, y);
      if (crosses(g, cur, end)) {
        return cur;
      }
    }
    if (!dry(g, f, cur, end)) {
      return cur;
    }
    addEdgeOnce(g, cur, end, kind);
    return end;
  }
  return cur;
}

/** Points along a polyline every `step` metres (ends included). */
export function densify(line: readonly number[], step: number): number[] {
  const out: number[] = [];
  for (let k = 0; k + 3 < line.length; k += 2) {
    const ax = line[k] ?? 0;
    const ay = line[k + 1] ?? 0;
    const bx = line[k + 2] ?? 0;
    const by = line[k + 3] ?? 0;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let i = 0; i < n; i++) {
      out.push(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n);
    }
  }
  if (line.length >= 2) {
    out.push(line[line.length - 2] ?? 0, line[line.length - 1] ?? 0);
  }
  return out;
}

/** Every `spacing` metres along a dense polyline, first and last kept. */
function resample(dense: readonly number[], spacing: number): number[] {
  const out = [dense[0] ?? 0, dense[1] ?? 0];
  let acc = 0;
  for (let k = 2; k < dense.length; k += 2) {
    acc += Math.hypot(
      (dense[k] ?? 0) - (dense[k - 2] ?? 0),
      (dense[k + 1] ?? 0) - (dense[k - 1] ?? 0),
    );
    if (acc >= spacing) {
      out.push(dense[k] ?? 0, dense[k + 1] ?? 0);
      acc = 0;
    }
  }
  const lx = dense[dense.length - 2] ?? 0;
  const ly = dense[dense.length - 1] ?? 0;
  if (out[out.length - 2] !== lx || out[out.length - 1] !== ly) {
    if (acc < spacing * 0.4 && out.length > 2) {
      out.splice(-2, 2);
    }
    out.push(lx, ly);
  }
  return out;
}

export interface RoadOptions {
  readonly kind: number;
  /** Longest water crossing to bridge; longer ones break the road. */
  readonly maxBridge: number;
  /** Metres between the road's nodes. */
  readonly spacing: number;
  /** Keep the road inside this margin from the map edge (0 lets it reach it). */
  readonly margin?: number;
}

/**
 * Lays a major road along a polyline: land stretches become street edges,
 * short water crossings become bridges, long ones break the road.
 * Returns the node ids it passes through, in order (with -1 at breaks).
 */
export function drawRoad(
  g: Graph,
  f: Fields,
  line: readonly number[],
  options: RoadOptions,
): number[] {
  const dense = densify(line, 5);
  const count = dense.length / 2;
  const wet = (i: number): boolean => f.water(dense[i * 2] ?? 0, dense[i * 2 + 1] ?? 0);
  const visited: number[] = [];
  let cur = -1;
  let i = 0;
  while (i < count) {
    const water = wet(i);
    let j = i;
    while (j + 1 < count && wet(j + 1) === water) {
      j++;
    }
    if (!water) {
      const run = dense.slice(i * 2, j * 2 + 2);
      const anchors = resample(run, options.spacing);
      for (let k = 0; k < anchors.length; k += 2) {
        const x = anchors[k] ?? 0;
        const y = anchors[k + 1] ?? 0;
        if (cur < 0) {
          cur = attach(g, x, y);
        } else if (Math.hypot(x - (g.x[cur] ?? 0), y - (g.y[cur] ?? 0)) < 1) {
          // The first point past a bridge is its landing: a second node on
          // the same spot would read as crossing the bridge and stop the road.
          continue;
        } else {
          const next = through(g, f, cur, x, y, options.kind);
          if (next === cur) {
            continue;
          }
          cur = next;
        }
        visited.push(cur);
      }
    } else {
      const span = (j - i + 2) * 5;
      const landing = j + 1;
      if (cur >= 0 && landing < count && span <= options.maxBridge) {
        const lx = dense[landing * 2] ?? 0;
        const ly = dense[landing * 2 + 1] ?? 0;
        // Land a little inland so the far end isn't on the waterline.
        const end = attach(g, lx, ly, cur);
        if (end !== cur && !crosses(g, cur, end) && !f.water(g.x[end] ?? 0, g.y[end] ?? 0)) {
          addEdgeOnce(g, cur, end, options.kind, StreetFlag.bridge);
          cur = end;
          visited.push(cur);
        } else {
          cur = -1;
          visited.push(-1);
        }
      } else {
        cur = -1;
        visited.push(-1);
      }
    }
    i = j + 1;
  }
  return visited;
}

export interface GrowResult {
  node: number;
  /** True when the street joined the network and shouldn't grow further. */
  joined: boolean;
}

/** Steepest grade for a street that cars use; steeper short links become stairs. */
const MAX_STREET_GRADE = 0.13;
const MAX_STAIRS_GRADE = 0.45;

/**
 * One step of minor street growth from node `from` toward (x, y), with the
 * local rules: stop at the first street crossed, snap to nearby junctions
 * and streets, stay off water, and turn steep short links into stairs.
 */
export function growStep(
  g: Graph,
  f: Fields,
  from: number,
  x: number,
  y: number,
  kind: number,
  snap: number,
  minAngle: number,
): GrowResult | undefined {
  const fx = g.x[from] ?? 0;
  const fy = g.y[from] ?? 0;
  let tx = x;
  let ty = y;
  let target = -1;
  let joined = false;

  const hit = g.firstCrossing(fx, fy, x, y, from);
  if (hit !== undefined) {
    const jx = fx + (x - fx) * hit.t;
    const jy = fy + (y - fy) * hit.t;
    if (Math.hypot(jx - fx, jy - fy) < 12 || (g.flags[hit.edge] ?? 0) & StreetFlag.bridge) {
      return undefined;
    }
    if (!clearOfWater(f, fx, fy, jx, jy) || !angleOk(g, from, jx - fx, jy - fy, minAngle)) {
      return undefined;
    }
    // Check the crossing angle against the crossed street.
    const ea = g.a[hit.edge] ?? 0;
    const eb = g.b[hit.edge] ?? 0;
    const ex = (g.x[eb] ?? 0) - (g.x[ea] ?? 0);
    const ey = (g.y[eb] ?? 0) - (g.y[ea] ?? 0);
    const cos = Math.abs(
      (ex * (jx - fx) + ey * (jy - fy)) / (Math.hypot(ex, ey) * Math.hypot(jx - fx, jy - fy) || 1),
    );
    if (PortableMath.acos(Math.min(cos, 1)) < minAngle) {
      return undefined;
    }
    target = junctionOn(g, hit.edge, jx, jy, true);
    if (target < 0) {
      return undefined;
    }
    if (crosses(g, from, target)) {
      if (g.alive[hit.edge] !== true) {
        return undefined;
      }
      target = g.splitEdge(hit.edge, jx, jy);
    }
    tx = g.x[target] ?? 0;
    ty = g.y[target] ?? 0;
    joined = true;
  } else {
    const n = g.nearestNode(
      x,
      y,
      snap,
      (m) => m === from || full(g, m) || g.edgeBetween(from, m) >= 0,
    );
    if (n >= 0) {
      target = n;
      joined = true;
    } else {
      const near = g.nearestEdge(x, y, snap * 0.8, (e) => g.a[e] === from || g.b[e] === from);
      if (near !== undefined && !((g.flags[near.edge] ?? 0) & StreetFlag.bridge)) {
        if (Math.hypot(near.x - fx, near.y - fy) < 12) {
          return undefined;
        }
        target = junctionOn(g, near.edge, near.x, near.y, true);
        if (target < 0) {
          return undefined;
        }
        joined = true;
      }
    }
    if (target >= 0) {
      tx = g.x[target] ?? 0;
      ty = g.y[target] ?? 0;
      if (target === from || crosses(g, from, target)) {
        return undefined;
      }
    }
  }

  const len = Math.hypot(tx - fx, ty - fy);
  if (len < 8 || !clearOfWater(f, fx, fy, tx, ty)) {
    return undefined;
  }
  if (!angleOk(g, from, tx - fx, ty - fy, minAngle)) {
    return undefined;
  }
  if (target >= 0 && !angleOk(g, target, fx - tx, fy - ty, minAngle)) {
    return undefined;
  }
  const grade = Math.abs(f.height(tx, ty) - f.height(fx, fy)) / len;
  let flags = 0;
  if (grade > MAX_STREET_GRADE) {
    if (grade > MAX_STAIRS_GRADE || len > 70 || kind > StreetKind.street) {
      return undefined;
    }
    flags = StreetFlag.path;
  }
  if (target < 0) {
    target = g.addNode(tx, ty);
  }
  addEdgeOnce(g, from, target, kind, flags);
  return { node: target, joined };
}

function isBridge(g: Graph, e: number): boolean {
  return ((g.flags[e] ?? 0) & StreetFlag.bridge) !== 0;
}

function dry(g: Graph, f: Fields, a: number, b: number): boolean {
  return clearOfWater(f, g.x[a] ?? 0, g.y[a] ?? 0, g.x[b] ?? 0, g.y[b] ?? 0);
}

function angleOk(g: Graph, n: number, dx: number, dy: number, minAngle: number): boolean {
  return g.minAngleAt(n, dx, dy) >= minAngle;
}

export function clearOfWater(f: Fields, ax: number, ay: number, bx: number, by: number): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 5));
  for (let i = 0; i <= n; i++) {
    const x = ax + ((bx - ax) * i) / n;
    const y = ay + ((by - ay) * i) / n;
    if (f.water(x, y) || f.reserved(x, y)) {
      return false;
    }
  }
  return true;
}
