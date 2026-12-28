import { StreetFlag, StreetKind } from '@neon-transit/core';
import type { Frame } from './geo.ts';
import { SIZE, toLocal } from './geo.ts';
import type { OsmWay } from './osm.ts';
import type { OsmExtract } from './osm.ts';

/** A street graph in our format, as plain arrays (what goes in the JSON). */
export interface StreetGraph {
  readonly nodes: { readonly x: number[]; readonly y: number[] };
  readonly edges: {
    readonly from: number[];
    readonly to: number[];
    readonly kind: number[];
    readonly flags: number[];
  };
}

/** Points between junctions that bend a chain by less than this are dropped. */
const SIMPLIFY = 1;

/**
 * OSM highway class to our StreetKind. OSM has no "ring boulevard" class, so
 * a main road whose name says it runs on the old walls becomes a boulevard
 * (see RING_NAME).
 */
export function streetKind(tags: Readonly<Record<string, string>>): StreetKind {
  const highway = (tags['highway'] ?? '').replace(/_link$/, '');
  switch (highway) {
    case 'motorway':
    case 'trunk':
    case 'primary':
      return isRing(tags) ? StreetKind.boulevard : StreetKind.arterial;
    case 'secondary':
    case 'tertiary':
      return isRing(tags) ? StreetKind.boulevard : StreetKind.avenue;
    case 'living_street':
    case 'pedestrian':
    case 'steps':
    case 'service':
      return StreetKind.lane;
    default:
      return StreetKind.street;
  }
}

/**
 * Names of streets on former walls and moats: German -ring/Gürtel, Dutch
 * -vest, Spanish/Catalan ronda, Polish podwale, Czech příkop, boulevards.
 * shortcut: a name heuristic; it misses rings with plain names.
 */
const RING_NAME = /(ring|gürtel|vest)$|boulevard|bulevar|bulwar|^ronda\b|podwale|příkop|wall\b/iu;

function isRing(tags: Readonly<Record<string, string>>): boolean {
  return RING_NAME.test(tags['name'] ?? '');
}

export function streetFlags(tags: Readonly<Record<string, string>>): number {
  let flags = 0;
  const bridge = tags['bridge'];
  if (bridge !== undefined && bridge !== 'no') {
    flags |= StreetFlag.bridge;
  }
  if (tags['highway'] === 'steps') {
    flags |= StreetFlag.stairs;
  }
  const width = Number.parseFloat(tags['width'] ?? '');
  if (
    tags['highway'] === 'pedestrian' ||
    tags['highway'] === 'living_street' ||
    tags['highway'] === 'service' ||
    (Number.isFinite(width) && width < 6)
  ) {
    flags |= StreetFlag.narrow;
  }
  return flags;
}

/** Ways we drop even though their highway class is kept. */
function skipWay(way: OsmWay): boolean {
  const tunnel = way.tags['tunnel'];
  // Tunnels cross under other streets without a junction, which breaks the
  // planar graph; building passages are short and on the surface, so keep them.
  const underground = tunnel !== undefined && tunnel !== 'no' && tunnel !== 'building_passage';
  return underground || way.tags['area'] === 'yes' || way.tags['highway'] === undefined;
}

/**
 * The city's streets as our graph: OSM ways clipped to the square, split at
 * every junction, with the points between junctions thinned to within
 * SIMPLIFY metres. Coordinates are rounded to 0.1 m and points that round to
 * the same place are one node.
 */
export function buildStreets(frame: Frame, osm: OsmExtract): StreetGraph {
  const ways = osm.roads.filter((w) => !skipWay(w));
  // How many way positions use each OSM node: 2 or more means a junction.
  const uses = new Map<number, number>();
  for (const way of ways) {
    way.nodes.forEach((id, i) => {
      const end = i === 0 || i === way.nodes.length - 1;
      uses.set(id, (uses.get(id) ?? 0) + (end ? 2 : 1));
    });
  }
  const graph: StreetGraph = {
    nodes: { x: [], y: [] },
    edges: { from: [], to: [], kind: [], flags: [] },
  };
  const index = new Map<string, number>();
  const seen = new Set<string>();
  const nodeAt = (x: number, y: number): number => {
    const rx = Math.round(x * 10) / 10;
    const ry = Math.round(y * 10) / 10;
    const key = `${String(rx)},${String(ry)}`;
    let id = index.get(key);
    if (id === undefined) {
      id = graph.nodes.x.length;
      graph.nodes.x.push(rx);
      graph.nodes.y.push(ry);
      index.set(key, id);
    }
    return id;
  };
  const addChain = (points: readonly [number, number][], kind: number, flags: number): void => {
    const kept = simplify(points);
    for (let i = 0; i + 1 < kept.length; i++) {
      const a = kept[i];
      const b = kept[i + 1];
      if (a === undefined || b === undefined) {
        continue;
      }
      const from = nodeAt(a[0], a[1]);
      const to = nodeAt(b[0], b[1]);
      const key = from < to ? `${String(from)}-${String(to)}` : `${String(to)}-${String(from)}`;
      if (from === to || seen.has(key)) {
        continue;
      }
      seen.add(key);
      graph.edges.from.push(from);
      graph.edges.to.push(to);
      graph.edges.kind.push(kind);
      graph.edges.flags.push(flags);
    }
  };
  for (const way of ways) {
    const kind = streetKind(way.tags);
    const flags = streetFlags(way.tags);
    const points: ([number, number] | undefined)[] = way.nodes.map((id) => {
      const node = osm.nodes.get(id);
      return node === undefined ? undefined : toLocal(frame, node.lat, node.lon);
    });
    // Walk the way segment by segment, clipped to the square; a chain ends at
    // a junction, the square's edge or a missing node.
    let chain: [number, number][] = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i];
      const b = points[i + 1];
      const clipped = a !== undefined && b !== undefined ? clip(a, b) : undefined;
      if (clipped === undefined) {
        addChain(chain, kind, flags);
        chain = [];
        continue;
      }
      const [ca, cb, cutA, cutB] = clipped;
      if (chain.length === 0 || cutA) {
        addChain(chain, kind, flags);
        chain = [ca];
      }
      chain.push(cb);
      const junction = (uses.get(way.nodes[i + 1] ?? -1) ?? 0) >= 2;
      if (cutB || junction) {
        addChain(chain, kind, flags);
        chain = [cb];
      }
    }
    addChain(chain, kind, flags);
  }
  return pruneLooseStairs(graph);
}

/**
 * Drops stairs that lead nowhere, repeatedly: with footways gone, most OSM
 * steps are loose bits in parks and courtyards. What stays are stairs that
 * link streets at both ends, like citygen's.
 */
function pruneLooseStairs(graph: StreetGraph): StreetGraph {
  const { from, to, flags } = graph.edges;
  const degree = new Int32Array(graph.nodes.x.length);
  for (let e = 0; e < from.length; e++) {
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    degree[a] = (degree[a] ?? 0) + 1;
    degree[b] = (degree[b] ?? 0) + 1;
  }
  const alive = new Uint8Array(from.length).fill(1);
  for (let changed = true; changed;) {
    changed = false;
    for (let e = 0; e < from.length; e++) {
      const a = from[e] ?? 0;
      const b = to[e] ?? 0;
      if (alive[e] === 1 && ((flags[e] ?? 0) & StreetFlag.stairs) !== 0) {
        if ((degree[a] ?? 0) <= 1 || (degree[b] ?? 0) <= 1) {
          alive[e] = 0;
          degree[a] = (degree[a] ?? 0) - 1;
          degree[b] = (degree[b] ?? 0) - 1;
          changed = true;
        }
      }
    }
  }
  const out: StreetGraph = {
    nodes: { x: [], y: [] },
    edges: { from: [], to: [], kind: [], flags: [] },
  };
  const remap = new Int32Array(graph.nodes.x.length).fill(-1);
  const keep = (v: number): number => {
    if ((remap[v] ?? -1) < 0) {
      remap[v] = out.nodes.x.length;
      out.nodes.x.push(graph.nodes.x[v] ?? 0);
      out.nodes.y.push(graph.nodes.y[v] ?? 0);
    }
    return remap[v] ?? 0;
  };
  for (let e = 0; e < from.length; e++) {
    if (alive[e] === 1) {
      out.edges.from.push(keep(from[e] ?? 0));
      out.edges.to.push(keep(to[e] ?? 0));
      out.edges.kind.push(graph.edges.kind[e] ?? 0);
      out.edges.flags.push(flags[e] ?? 0);
    }
  }
  return out;
}

/** Liang–Barsky clip of segment a-b to the square; flags say which end was cut. */
function clip(
  a: [number, number],
  b: [number, number],
): [[number, number], [number, number], boolean, boolean] | undefined {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [
    [-dx, a[0]],
    [dx, SIZE - a[0]],
    [-dy, a[1]],
    [dy, SIZE - a[1]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) {
        return undefined;
      }
    } else {
      const r = q / p;
      if (p < 0) {
        t0 = Math.max(t0, r);
      } else {
        t1 = Math.min(t1, r);
      }
    }
  }
  if (t0 > t1) {
    return undefined;
  }
  const at = (t: number): [number, number] => [a[0] + t * dx, a[1] + t * dy];
  return [t0 > 0 ? at(t0) : a, t1 < 1 ? at(t1) : b, t0 > 0, t1 < 1];
}

/** Douglas–Peucker: keeps the ends and every point that bends the chain by SIMPLIFY or more. */
function simplify(points: readonly [number, number][]): [number, number][] {
  if (points.length <= 2) {
    return [...points];
  }
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  for (let range = stack.pop(); range !== undefined; range = stack.pop()) {
    const [first, last] = range;
    const a = points[first];
    const b = points[last];
    if (a === undefined || b === undefined) {
      continue;
    }
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    let worst = -1;
    let worstAt = -1;
    for (let i = first + 1; i < last; i++) {
      const p = points[i];
      if (p === undefined) {
        continue;
      }
      const d =
        len > 0
          ? Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / len
          : Math.hypot(p[0] - a[0], p[1] - a[1]);
      if (d > worst) {
        worst = d;
        worstAt = i;
      }
    }
    if (worst >= SIMPLIFY) {
      keep[worstAt] = 1;
      stack.push([first, worstAt], [worstAt, last]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}
