import type { Street } from './geometry.ts';
import { required } from './math.ts';
import type { Point, Station } from './math.ts';
import { types, verge } from './network.ts';
import { groundAt } from './terrain.ts';
import type { Terrain } from './terrain.ts';
import type { RoadType } from './network.ts';
import type { Profile } from './elevation.ts';

// A junction on the ground: a surface through its node's level that tilts with the ground, and
// meets each street at the street's own height, level across. Raised junctions and those on flat
// ground have none, and are level at their node.
export interface Pad {
  centre: Point;
  level: number;
  gx: number; // The tilt: the plane's grade along x and y.
  gy: number;
  seams: Seam[];
  flat: boolean;
}

// Where a street meets the junction: a level edge across the street from `a` to `b`.
export interface Seam {
  a: Point;
  b: Point;
  h: number;
}

export const plane = (pad: Pad, p: Point): number =>
  pad.level + pad.gx * (p.x - pad.centre.x) + pad.gy * (p.y - pad.centre.y);

// A pad's height at a point: the plane, bent near each seam to meet that street exactly. Each
// seam's difference from the plane blends in by inverse square distance against the node, which
// keeps the plane, so the bend fades toward the middle and the node stays at its level.
export function padHeight(pad: Pad, p: Point): number {
  const base = plane(pad, p);
  if (pad.flat) return base;
  const dc = (p.x - pad.centre.x) ** 2 + (p.y - pad.centre.y) ** 2;
  if (dc < 1e-12) return base;
  let weights = 1 / dc;
  let sum = 0;
  for (const { a, b, h } of pad.seams) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const u = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    const q = { x: a.x + dx * u, y: a.y + dy * u };
    const off = h - plane(pad, q);
    const d = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
    if (d < 1e-12) return base + off;
    weights += 1 / d;
    sum += off / d;
  }
  return base + sum / weights;
}

export type Streets = Pick<Street, 'rows' | 'fromJunction' | 'toJunction'>[];

// The last terrain seen. A city generator hands over a fresh copy of the same ground for every
// layout: one equal to the last stands in for it, so lines worked out on it are found again.
export let lastTerrain: Terrain | undefined;

export const standIns = new WeakMap<Terrain, Terrain>();

export function sameTerrain(terrain: Terrain | undefined): Terrain | undefined {
  const last = lastTerrain;
  if (terrain === undefined || terrain === last) return terrain;
  const known = standIns.get(terrain);
  if (known !== undefined) return known;
  if (
    last?.x0 === terrain.x0 &&
    last.y0 === terrain.y0 &&
    last.spacing === terrain.spacing &&
    last.cols === terrain.cols &&
    last.rows === terrain.rows &&
    last.heights.length === terrain.heights.length &&
    last.heights.every((h, i) => Object.is(h, terrain.heights[i]))
  ) {
    standIns.set(terrain, last);
    return last;
  }
  lastTerrain = terrain;
  return terrain;
}

// Where a street's two ends meet a junction: the middle of the end, the edge across it, and the
// ground there. Kept by the street's rows, which a memo keeps while the street is unchanged.
export interface Edge {
  p: Point;
  a: Point;
  b: Point;
  ground: number;
}

export const edgeCache = new WeakMap<
  readonly Station[],
  { type: RoadType; terrain: Terrain; edges: [Edge, Edge] }
>();

export function edgesOf(rows: readonly Station[], type: RoadType, terrain: Terrain): [Edge, Edge] {
  const known = edgeCache.get(rows);
  if (known?.type === type && known.terrain === terrain) return known.edges;
  const half = types[type].half + verge(type);
  const edge = ({ p, dir }: Station): Edge => {
    const side = { x: -dir.y * half, y: dir.x * half };
    return {
      p,
      a: { x: p.x - side.x, y: p.y - side.y },
      b: { x: p.x + side.x, y: p.y + side.y },
      ground: groundAt(terrain, p),
    };
  };
  const edges: [Edge, Edge] = [edge(required(rows[0])), edge(required(rows.at(-1)))];
  edgeCache.set(rows, { type, terrain, edges });
  return edges;
}

export interface Planned {
  lines: Profile[];
  pads: Map<number, Pad>;
}
