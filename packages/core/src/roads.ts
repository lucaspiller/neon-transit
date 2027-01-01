import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { layout, roadBendRadius } from '@neon-transit/roadlab/geometry.ts';
import type { Layout, Problem } from '@neon-transit/roadlab/geometry.ts';
import { layoutMemo } from '@neon-transit/roadlab/memo.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import { types, verge } from '@neon-transit/roadlab/network.ts';
import type { Network, Node, Road, RoadType } from '@neon-transit/roadlab/network.ts';
import { groundAt } from '@neon-transit/roadlab/terrain.ts';
import type { Terrain as RoadTerrain } from '@neon-transit/roadlab/terrain.ts';
import type { City } from './city.ts';
import { roadType, SEA_LEVEL, StreetFlag } from './city.ts';

/**
 * The city's streets as a Road Lab network: one road per street edge, numbered the same, and one
 * node per street node. Road Lab draws y down the screen (south) where the city counts y north,
 * so a city point (x, y) is (x, -y) in Road Lab. That mirror keeps traffic on the right.
 */

/** Ground under water, pushed down this far so Road Lab bridges it instead of dipping in. */
const RIVER_BED = 12;

export const toRoadLab = (x: number, y: number): Point => ({ x, y: -y });
export const fromRoadLab = (p: Point): { x: number; y: number } => ({ x: p.x, y: -p.y });

/** The city's terrain in Road Lab's form, rows flipped to run south from the north edge. */
export function roadTerrain(terrain: City['terrain'], size: number): RoadTerrain {
  const { samples, heights } = terrain;
  const spacing = size / (samples - 1);
  const out = new Array<number>(samples * samples);
  for (let j = 0; j < samples; j++) {
    const row = samples - 1 - j;
    for (let i = 0; i < samples; i++) {
      const h = heights[row * samples + i] ?? 0;
      out[j * samples + i] = h < SEA_LEVEL ? h - RIVER_BED : h;
    }
  }
  return { x0: 0, y0: -size, spacing, cols: samples, rows: samples, heights: out };
}

/**
 * Street nodes and edges, in whatever arrays hold them, as a Road Lab network.
 *
 * Paths are a network of their own in Road Lab: one doesn't join the streets at their node but
 * stops on the pavement, so the streets are laid out as if it weren't there. Each end of a path
 * at a node with streets gets a node of its own, appended after the street nodes, where the path
 * leaves the pavement (see pathEnd), raised or lowered to the street's level at the node.
 */
export function streetNetwork(
  nodes: { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> },
  edges: {
    readonly from: ArrayLike<number>;
    readonly to: ArrayLike<number>;
    readonly kind: ArrayLike<number>;
    readonly flags?: ArrayLike<number>;
  },
  terrain: RoadTerrain | undefined,
): Network {
  const points: Node[] = Array.from(nodes.x, (x, i) => toRoadLab(x, nodes.y[i] ?? 0));
  const isPath = (e: number): boolean => ((edges.flags?.[e] ?? 0) & StreetFlag.path) !== 0;
  // Per node, the streets meeting there: the way each leaves, and how far its pavement reaches.
  const streetsAt = points.map((): { dir: Point; reach: number; type: RoadType }[] => []);
  for (let e = 0; e < edges.from.length; e++) {
    if (isPath(e)) continue;
    const type = roadType(edges.kind[e] ?? 0, edges.flags?.[e] ?? 0);
    const a = edges.from[e] ?? 0;
    const b = edges.to[e] ?? 0;
    for (const [at, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const dir = unitBetween(points[at], points[other]);
      if (dir !== undefined) {
        streetsAt[at]?.push({ dir, reach: types[type].half + verge(type), type });
      }
    }
  }
  const endOf = (at: number, other: number): number => {
    const streets = streetsAt[at] ?? [];
    const p = points[at];
    const dir = unitBetween(p, points[other]);
    if (streets.length === 0 || p === undefined || dir === undefined) return at;
    const span = Math.hypot((points[other]?.x ?? 0) - p.x, (points[other]?.y ?? 0) - p.y);
    const off = pathEnd(dir, streets);
    const scale = Math.min(
      1,
      (PATH_SETBACK_SHARE * span) / Math.max(1e-9, Math.hypot(off.x, off.y)),
    );
    const end = { x: p.x + off.x * scale, y: p.y + off.y * scale };
    const h = terrain === undefined ? 0 : groundAt(terrain, p) - groundAt(terrain, end);
    points.push(h === 0 ? end : { ...end, h });
    return points.length - 1;
  };
  const roads = Array.from(edges.from, (from, e): Road => {
    let a = from;
    let b = edges.to[e] ?? 0;
    if (isPath(e)) {
      [a, b] = [endOf(a, b), endOf(b, a)];
    }
    const p = points[a] ?? { x: 0, y: 0 };
    const q = points[b] ?? { x: 0, y: 0 };
    const third = { x: (q.x - p.x) / 3, y: (q.y - p.y) / 3 };
    return {
      a,
      b,
      type: roadType(edges.kind[e] ?? 0, edges.flags?.[e] ?? 0),
      curve: [
        { x: p.x, y: p.y },
        { x: p.x + third.x, y: p.y + third.y },
        { x: q.x - third.x, y: q.y - third.y },
        { x: q.x, y: q.y },
      ],
      ...(((edges.flags?.[e] ?? 0) & StreetFlag.bridge) !== 0 && { bridge: true }),
    };
  });
  return { nodes: points, roads, tramLanes: [], tramLinks: [], ...(terrain && { terrain }) };
}

/** A path stops a little inside the pavement it meets, so the two overlap rather than leave a gap. */
const PATH_OVERLAP = 1;
/** A path keeps at least this share of its length, however wide the streets at its ends. */
const PATH_SETBACK_SHARE = 0.4;
/** Metres past a node that a street going straight on into another keeps most of its width. */
const TAPER_REACH = 3;
/** Sines below this count as this: a path nearly along a street stops at a sensible distance. */
const MIN_SINE = 0.35;

/**
 * Where a path leaving a node along `dir` meets the pavement of the streets there, from the node.
 * Each street covers a strip `reach` either side of its line; the path stops where it leaves them. Where two
 * streets alike make a bend, Road Lab rounds it and the lines move in to the curve: a path off
 * its outside (anywhere but between the two) starts on the outer pavement at the curve's middle,
 * the nearest to the node, since heading away it might never reach the curve.
 */
function pathEnd(
  dir: Point,
  streets: readonly { dir: Point; reach: number; type: RoadType }[],
): Point {
  // The curve's middle, from the node: in along the bisector (see layout's bends).
  let shift = { x: 0, y: 0 };
  const [a, b] = streets;
  if (streets.length === 2 && a !== undefined && a.type === b?.type) {
    const turn = PortableMath.acos(
      Math.max(-1, Math.min(1, -(a.dir.x * b.dir.x + a.dir.y * b.dir.y))),
    );
    const inward = unitBetween({ x: 0, y: 0 }, { x: a.dir.x + b.dir.x, y: a.dir.y + b.dir.y });
    if (inward !== undefined && turn > 1e-5 && turn < Math.PI - Math.PI / 12) {
      const by = roadBendRadius(a.type) * (1 / PortableMath.cos(turn / 2) - 1);
      shift = { x: inward.x * by, y: inward.y * by };
      // Outside the wedge between the streets: off the curve's outside.
      if (dir.x * inward.x + dir.y * inward.y < PortableMath.cos((Math.PI - turn) / 2)) {
        const out = by - (a.reach - PATH_OVERLAP);
        return { x: inward.x * out, y: inward.y * out };
      }
    }
  }
  const straightOn =
    a !== undefined &&
    b !== undefined &&
    streets.length === 2 &&
    a.dir.x * b.dir.x + a.dir.y * b.dir.y < -PortableMath.cos(Math.PI / 6);
  let out = 0;
  for (const street of streets) {
    const cos = dir.x * street.dir.x + dir.y * street.dir.y;
    const cross = street.dir.x * dir.y - street.dir.y * dir.x;
    const sin = Math.max(MIN_SINE, Math.abs(cross));
    // Where the node sits across the street's line, the way the path heads across it.
    const off = (street.dir.x * -shift.y - street.dir.y * -shift.x) * (cross < 0 ? -1 : 1);
    const across = (street.reach - off) / sin;
    // Behind the path a street's pavement stops about a verge past the node, or a little further
    // where it goes straight on into another (a transition, which tapers over 6 m either side).
    const behind = Math.min(across, (straightOn ? TAPER_REACH : verge(street.type)) / -cos);
    out = Math.max(out, cos >= 0 ? across : behind);
  }
  // Out through more than half a turn between two streets, the corner rounds the back of the
  // node with their pavements, about as far out as the narrower's reaches.
  if (streets.length >= 2) {
    const angle = (p: Point): number => PortableMath.atan2(p.y, p.x);
    const ccw = (from: Point): number =>
      (((angle(from) - angle(dir)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    // The nearest street either way round from the path.
    const byTurn = streets.map((street) => ({ street, turn: ccw(street.dir) }));
    const next = byTurn.reduce((p, q) => (q.turn < p.turn ? q : p));
    const last = byTurn.reduce((p, q) => (q.turn > p.turn ? q : p));
    if (next.turn + 2 * Math.PI - last.turn > Math.PI) {
      out = Math.max(out, Math.min(next.street.reach, last.street.reach));
    }
  }
  const s = Math.max(0, out - PATH_OVERLAP);
  return { x: dir.x * s, y: dir.y * s };
}

function unitBetween(p: Point | undefined, q: Point | undefined): Point | undefined {
  if (p === undefined || q === undefined) return undefined;
  const d = Math.hypot(q.x - p.x, q.y - p.y);
  return d > 0 ? { x: (q.x - p.x) / d, y: (q.y - p.y) / d } : undefined;
}

export function cityNetwork(city: City): Network {
  return streetNetwork(city.nodes, city.edges, roadTerrain(city.terrain, city.size));
}

export interface CityRoads {
  readonly network: Network;
  readonly layout: Layout;
  /** Road Lab rules the city breaks; empty for a well-made city. */
  readonly problems: readonly Problem[];
}

/**
 * By the city's edges, as a city with only its lots changed (see removeLots) keeps those, its
 * nodes and its terrain: the same roads.
 */
/**
 * Shared by the layouts that look for broken rules: a city edited (a depot's road) is much the
 * same network as the one before, so its check costs about what the edit touched.
 */
const checked = layoutMemo();
/** The quiet layouts' memo: a city edit lays out again only what it changed. */
const drawn = layoutMemo(true);

const cache = new WeakMap<
  City['edges'],
  { readonly nodes: City['nodes']; readonly terrain: City['terrain']; readonly roads: CityRoads }
>();

function known(city: City): CityRoads | undefined {
  const entry = cache.get(city.edges);
  return entry?.nodes === city.nodes && entry.terrain === city.terrain ? entry.roads : undefined;
}

function keep(city: City, roads: CityRoads): void {
  cache.set(city.edges, { nodes: city.nodes, terrain: city.terrain, roads });
}

/**
 * The city's road network and its Road Lab layout, worked out once per city. The checks that
 * find broken rules cost about a third of the layout and only a city's validation reads them, so
 * the layout leaves them out and `problems` lays the roads out again, with them, when first read.
 * The layout is the same either way.
 */
export function cityRoads(city: City): CityRoads {
  let roads = known(city);
  if (roads === undefined) {
    const network = cityNetwork(city);
    let found: Problem[] | undefined;
    roads = {
      network,
      layout: layout(network, { quiet: true, memo: drawn }),
      get problems(): readonly Problem[] {
        if (found === undefined) {
          found = [];
          layout(network, { problems: found, memo: checked });
        }
        return found;
      },
    };
    keep(city, roads);
  }
  return roads;
}

/**
 * The Road Lab rules the city breaks. For a city not laid out yet, the layout that finds them is
 * kept as its `cityRoads`, so a check that goes on to read the layout doesn't pay for it twice.
 */
export function cityRoadProblems(city: City): readonly Problem[] {
  const roads = known(city);
  if (roads !== undefined) return roads.problems;
  const network = cityNetwork(city);
  const problems: Problem[] = [];
  keep(city, { network, layout: layout(network, { problems, memo: checked }), problems });
  return problems;
}

/**
 * Height of an edge's road line at `t` from its start (0 to 1, node to
 * node), as Road Lab raises it over the terrain and across rivers: what the
 * road meshes are built from. The road is level across, but a junction on a
 * hill tilts, so inside one the point (`x`, `y`) gives its height there.
 * A `t` before 0 or past 1 with a point (a queue run back past the node, or a
 * turn through a junction) is off the edge's line: the surface at the point,
 * on the edge's layer.
 */
export function surfaceAt(city: City, edge: number, t: number, x?: number, y?: number): number {
  const { network, layout: roadLayout } = cityRoads(city);
  const at = x === undefined || y === undefined ? undefined : toRoadLab(x, y);
  const field = roadField(network, roadLayout, edge);
  if (at !== undefined && (t < 0 || t > 1)) {
    return field.at(at);
  }
  return field.road(edge, Math.min(1, Math.max(0, t)), at);
}
