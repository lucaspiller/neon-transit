import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTreeD,
  booleanOpDWithPolyTree,
  differenceD,
  inflatePathsD,
  intersectD,
  unionD,
} from '@countertype/clipper2-ts';
import type { PathD, PathsD, PolyPathD } from '@countertype/clipper2-ts';
import * as THREE from 'three';
import type { Coat, Stroke } from './draw.ts';
import type { Elevation } from './elevation.ts';
import { dashes } from './math.ts';
import type { Point } from './math.ts';

// Builds the road surface as real meshes. Clipper does the cut-outs (pavement opened for a tram
// exit, paint stopped at a level crossing) on the geometry itself, so the result stays correct
// once roads get heights. Raised coats (kerbs, the boulevard, ballast, sleepers, rails) become
// slabs with walls. Flat coats such as paint sit a few millimetres above the one before them, and
// the depth buffer sorts it all, the same way it will sort a bridge deck over a road.

const precision = 4; // 0.1 mm, well below the thinnest line of paint.
const lift = 0.01;
const background = new THREE.Color('#141f28');

const area = (path: PathD): number =>
  path.reduce((sum, p, i) => {
    const q = path[(i + 1) % path.length] ?? p;
    return sum + p.x * q.y - q.x * p.y;
  }, 0) / 2;

// Same winding for every input, so overlapping pieces add up instead of cancelling.
const positive = (paths: Point[][]): PathsD =>
  paths
    .filter((path) => path.length > 2)
    .map((path) => (area(path) < 0 ? path.toReversed() : path));

function outline({ points, width, dash, offset = 0 }: Stroke): PathsD {
  const lines = dash === undefined ? [points] : dashes(points, dash[0], dash[1], offset);
  return inflatePathsD(lines, width / 2, JoinType.Miter, EndType.Butt, 4, precision);
}

// A polyline as an outline, `round` for round joins and ends.
export function strokeRegion(lines: Point[][], width: number, round = false): PathsD {
  return unionD(
    inflatePathsD(
      lines.filter((line) => line.length > 1),
      width / 2,
      round ? JoinType.Round : JoinType.Miter,
      round ? EndType.Round : EndType.Butt,
      4,
      precision,
    ),
    [],
    FillRule.NonZero,
    precision,
  );
}

export function fillRegion(polygons: Point[][]): PathsD {
  return unionD(positive(polygons), [], FillRule.NonZero, precision);
}

export function ringRegion(at: Point, outer: number, inner = 0): PathsD {
  const circle = (r: number): Point[] =>
    Array.from({ length: 32 }, (_, i) => ({
      x: at.x + Math.cos((i / 32) * Math.PI * 2) * r,
      y: at.y + Math.sin((i / 32) * Math.PI * 2) * r,
    }));
  const disc = fillRegion([circle(outer)]);
  return inner > 0
    ? differenceD(disc, fillRegion([circle(inner)]), FillRule.NonZero, precision)
    : disc;
}

export function coatRegion({ fills, strokes, keep, cut }: Coat): PathsD {
  let region = unionD(
    [...positive(fills), ...positive(strokes.flatMap(outline))],
    [],
    FillRule.NonZero,
    precision,
  );
  if (keep !== undefined) region = intersectD(region, positive(keep), FillRule.NonZero, precision);
  // A cut along an edge the coat shares with it leaves a hairline where the two round apart at
  // `precision`: pavement across a street's end, at kerb height, where its junction's asphalt
  // is drawn in another chunk. Opening by a millimetre drops it.
  if (cut !== undefined) {
    region = opened(differenceD(region, positive(cut), FillRule.NonZero, precision));
  }
  return region;
}

// Light comes from the north-west, so walls facing it read brighter than walls facing away.
const light = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };

// Base and top height of a slab at a point.
export type Level = (p: Point) => readonly [number, number];

export const flatLevel =
  (base: number, top: number): Level =>
  () => [base, top];

// The start of every piece of an edge, halving pieces inside the zone until they are short.
function split(a: Point, b: Point, zone: Zone, out: Point[] = []): Point[] {
  if (Math.hypot(b.x - a.x, b.y - a.y) <= stepAt(zone, [a, b])) {
    out.push(a);
    return out;
  }
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  split(a, m, zone, out);
  return split(m, b, zone, out);
}

// Where a slab's height varies, as bounding boxes. Pieces there longer than `step` get split so
// the slab bends smoothly: short steps for a quick ramp, long ones for a gentle railway grade.
interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  step?: number; // This box's own step, where it differs from the zone's.
}
export interface Zone {
  boxes: Box[];
  step: number;
}

const boxOf = (points: readonly Point[], margin: number): Box => ({
  minX: Math.min(...points.map((p) => p.x)) - margin,
  maxX: Math.max(...points.map((p) => p.x)) + margin,
  minY: Math.min(...points.map((p) => p.y)) - margin,
  maxY: Math.max(...points.map((p) => p.y)) + margin,
});

// The zone's boxes by cell, so a lookup checks the few nearby rather than all of them.
const boxCell = 16;
const grids = new WeakMap<Zone, Map<number, Box[]>>();
const cellKey = (x: number, y: number): number => x * 1_048_576 + y;

function gridOf(zone: Zone): Map<number, Box[]> {
  let grid = grids.get(zone);
  if (grid !== undefined) return grid;
  grid = new Map();
  for (const box of zone.boxes) {
    for (let x = Math.floor(box.minX / boxCell); x <= Math.floor(box.maxX / boxCell); x++) {
      for (let y = Math.floor(box.minY / boxCell); y <= Math.floor(box.maxY / boxCell); y++) {
        const list = grid.get(cellKey(x, y));
        if (list === undefined) grid.set(cellKey(x, y), [box]);
        else list.push(box);
      }
    }
  }
  grids.set(zone, grid);
  return grid;
}

// The finest step of the zone's boxes that touch a bounding box, or Infinity outside them all.
function stepIn(zone: Zone, minX: number, minY: number, maxX: number, maxY: number): number {
  const [x0, x1] = [Math.floor(minX / boxCell), Math.floor(maxX / boxCell)];
  const [y0, y1] = [Math.floor(minY / boxCell), Math.floor(maxY / boxCell)];
  let step = Infinity;
  const check = (boxes: readonly Box[]): void => {
    for (const z of boxes) {
      if (maxX >= z.minX && minX <= z.maxX && maxY >= z.minY && minY <= z.maxY) {
        step = Math.min(step, z.step ?? zone.step);
      }
    }
  };
  // Few boxes or a big area: checking them all is quicker than the cells.
  if (zone.boxes.length < 16 || (x1 - x0 + 1) * (y1 - y0 + 1) > zone.boxes.length) {
    check(zone.boxes);
    return step;
  }
  const grid = gridOf(zone);
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) check(grid.get(cellKey(x, y)) ?? []);
  }
  return step;
}

// The finest step of the zone's boxes the points touch, or Infinity outside them all.
const stepAt = (zone: Zone, points: readonly Point[]): number => {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return stepIn(zone, minX, minY, maxX, maxY);
};

const orient = (a: Point, b: Point, c: Point): number =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

// Most triangles one polygon's roof may refine to, so a bad input can't take the page down.
const maxTriangles = 2_000_000;

// Earcut's triangles of one polygon, refined until every edge inside the zone is shorter than the
// zone's step there, as corner indices into `points`, which gains the new corners. Earcut fans
// long slivers out of one corner, and halving a sliver only makes thinner ones, so the triangles
// are first flipped to Delaunay (about as wide as they are long), then each edge that is too long
// is halved on both sides, so no crack opens, and flipped again. Outline edges never flip and are
// halved at the same points as the walls along them.
function refine(points: Point[], faces: readonly number[][], zone: Zone): number[] {
  // Plain numbers rather than objects and tuples: this runs for every triangle of every road.
  // Pushed, not mapped: map makes a holey array, and V8 boxes each `xs[i] ?? 0` read from one.
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of points) {
    xs.push(p.x);
    ys.push(p.y);
  }
  const corners: number[] = []; // Three per triangle, counter-clockwise.
  const twin: number[] = []; // The half-edge across each edge, -1 on the outline.
  const done: number[] = []; // Per triangle, 1 once its edges are short enough.
  const corner = (e: number): number => corners[e] ?? 0;
  const twinOf = (e: number): number => twin[e] ?? -1;
  const next = (e: number): number => (e % 3 === 2 ? e - 2 : e + 1);
  const prev = (e: number): number => (e % 3 === 0 ? e + 2 : e - 1);
  const link = (e: number, f: number): void => {
    twin[e] = f;
    if (f >= 0) twin[f] = e;
  };
  const set = (t: number, a: number, b: number, c: number): void => {
    corners[t] = a;
    corners[t + 1] = b;
    corners[t + 2] = c;
    done[t / 3] = 0;
  };
  // Orientation of corners i, j and k, as orient gives it.
  const turn = (i: number, j: number, k: number): number => {
    const ax = xs[i] ?? 0;
    const ay = ys[i] ?? 0;
    return ((xs[j] ?? 0) - ax) * ((ys[k] ?? 0) - ay) - ((ys[j] ?? 0) - ay) * ((xs[k] ?? 0) - ax);
  };
  // Whether corner d lies inside the circle through corners a, b and c, taken counter-clockwise.
  // Points on the circle are outside, so four corners of a rectangle never flip back and forth.
  const circles = (a: number, b: number, c: number, d: number): boolean => {
    const dx = xs[d] ?? 0;
    const dy = ys[d] ?? 0;
    const ax = (xs[a] ?? 0) - dx;
    const ay = (ys[a] ?? 0) - dy;
    const bx = (xs[b] ?? 0) - dx;
    const by = (ys[b] ?? 0) - dy;
    const cx = (xs[c] ?? 0) - dx;
    const cy = (ys[c] ?? 0) - dy;
    const aa = ax * ax + ay * ay;
    const bb = bx * bx + by * by;
    const cc = cx * cx + cy * cy;
    const det = aa * (bx * cy - cx * by) - bb * (ax * cy - cx * ay) + cc * (ax * by - bx * ay);
    return det > 1e-9 * (aa + bb + cc) * (aa + bb + cc);
  };
  const n = points.length;
  const open = new Map<number, number>();
  for (const [a = 0, b = 0, c = 0] of faces) {
    const t = corners.length;
    if (turn(a, b, c) < 0) set(t, a, c, b);
    else set(t, a, b, c);
    for (let e = t; e < t + 3; e++) {
      const from = corner(e);
      const to = corner(next(e));
      const other = open.get(to * n + from);
      twin[e] = -1;
      if (other === undefined) {
        open.set(from * n + to, e);
      } else {
        link(e, other);
        open.delete(to * n + from);
      }
    }
  }
  const stack: number[] = [];
  let flips = 0;
  const legalise = (): void => {
    while (stack.length > 0 && flips < maxTriangles) {
      const e = stack.pop() ?? 0;
      const f = twinOf(e);
      if (f < 0) continue;
      const ne = next(e);
      const pe = prev(e);
      const a = corner(e);
      const b = corner(ne);
      const c = corner(pe);
      const d = corner(prev(f));
      if (!circles(a, b, c, d) || turn(a, d, c) <= 0 || turn(d, b, c) <= 0) continue;
      // Triangles abc and bad become dca and cdb.
      flips++;
      const x1 = twinOf(ne);
      const x2 = twinOf(pe);
      const y1 = twinOf(next(f));
      const y2 = twinOf(prev(f));
      const t = e - (e % 3);
      const u = f - (f % 3);
      set(t, d, c, a);
      set(u, c, d, b);
      link(t, u);
      link(t + 1, x2);
      link(t + 2, y1);
      link(u + 1, y2);
      link(u + 2, x1);
      stack.push(t + 1, t + 2, u + 1, u + 2);
    }
  };
  // Halves edge e, and the triangle across it too.
  const halve = (e: number): void => {
    const f = twinOf(e);
    const t = e - (e % 3);
    const a = corner(e);
    const b = corner(next(e));
    const c = corner(prev(e));
    const x1 = twinOf(next(e));
    const x2 = twinOf(prev(e));
    const m = points.length;
    const mid = { x: ((xs[a] ?? 0) + (xs[b] ?? 0)) / 2, y: ((ys[a] ?? 0) + (ys[b] ?? 0)) / 2 };
    points.push(mid);
    xs.push(mid.x);
    ys.push(mid.y);
    // Triangle abc becomes amc and mbc.
    const s = corners.length;
    set(t, a, m, c);
    set(s, m, b, c);
    twin.push(-1, -1, -1);
    link(t + 1, s + 2);
    link(t + 2, x2);
    link(s + 1, x1);
    stack.push(t + 2, s + 1);
    if (f < 0) {
      twin[t] = -1;
    } else {
      // Triangle bad becomes bmd and mad.
      const u = f - (f % 3);
      const d = corner(prev(f));
      const y1 = twinOf(next(f));
      const y2 = twinOf(prev(f));
      const w = corners.length;
      set(u, b, m, d);
      set(w, m, a, d);
      twin.push(-1, -1, -1);
      link(t, w);
      link(s, u);
      link(u + 1, w + 2);
      link(u + 2, y2);
      link(w + 1, y1);
      stack.push(w + 1, u + 2);
    }
    legalise();
  };
  for (let e = 0; e < corners.length; e++) stack.push(e);
  legalise();
  // Whether edge i of triangle t, `length` long, is longer than its step.
  const over = (t: number, i: number, length: number): boolean => {
    const a = corner(t + i);
    const b = corner(t + (i === 2 ? 0 : i + 1));
    const ax = xs[a] ?? 0;
    const ay = ys[a] ?? 0;
    const bx = xs[b] ?? 0;
    const by = ys[b] ?? 0;
    return (
      length > stepIn(zone, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by))
    );
  };
  // The longest edge of triangle t that is longer than its step, or -1.
  const tooLong = (t: number): number => {
    const p = corner(t);
    const q = corner(t + 1);
    const r = corner(t + 2);
    const px = xs[p] ?? 0;
    const py = ys[p] ?? 0;
    const qx = xs[q] ?? 0;
    const qy = ys[q] ?? 0;
    const rx = xs[r] ?? 0;
    const ry = ys[r] ?? 0;
    const l0 = Math.hypot(qx - px, qy - py);
    const l1 = Math.hypot(rx - qx, ry - qy);
    const l2 = Math.hypot(px - rx, py - ry);
    const longest = Math.max(l0, l1, l2);
    // The triangle's step is the finest of its edges', so most triangles stop here.
    const minX = Math.min(px, qx, rx);
    const minY = Math.min(py, qy, ry);
    if (longest <= stepIn(zone, minX, minY, Math.max(px, qx, rx), Math.max(py, qy, ry))) {
      return -1;
    }
    // Longest first, and of two the same length the earlier.
    const lengths = [l0, l1, l2];
    for (const i of [0, 1, 2].sort((i, j) => (lengths[j] ?? 0) - (lengths[i] ?? 0))) {
      if (over(t, i, lengths[i] ?? 0)) return t + i;
    }
    return -1;
  };
  for (let changed = true; changed && corners.length < maxTriangles * 3;) {
    changed = false;
    for (let t = 0; t < corners.length && corners.length < maxTriangles * 3;) {
      const e = done[t / 3] === 1 ? -1 : tooLong(t);
      if (e < 0) {
        done[t / 3] = 1;
        t += 3;
      } else {
        halve(e);
        changed = true;
      }
    }
  }
  return corners;
}

// Which parts of a slab to build. `least` leaves out walls lower than that everywhere along a
// piece, Infinity leaving out every wall; `top: false` leaves out the top.
export interface SlabParts {
  least?: number;
  top?: boolean;
}

// A slab of the region: shaded walls along every outline, then the top. Shades are grey
// multipliers of the material colour, 1 on top. Clipper hands back outer rings and holes with
// opposite windings, so the same edge rule points every wall outward. Inside `zone` the slab is
// cut finer so its height can follow the level function.
export function slab(
  region: PathsD,
  level: Level,
  zone?: Zone,
  { least = 0, top = true }: SlabParts = {},
): Solid {
  const positions: number[] = [];
  const shades: number[] = [];
  for (const ring of least === Infinity ? [] : region) {
    for (const [i, p0] of ring.entries()) {
      const q0 = ring[(i + 1) % ring.length] ?? p0;
      const d = Math.hypot(q0.x - p0.x, q0.y - p0.y);
      if (d === 0) continue;
      const facing = ((q0.y - p0.y) * light.x - (q0.x - p0.x) * light.y) / d;
      const shade = 0.6 + 0.25 * facing;
      const points = zone !== undefined ? split(p0, q0, zone) : [p0];
      points.push(q0);
      // Each point's level once: it ends one piece and starts the next.
      let [pb, pt] = level(p0);
      for (let k = 1; k < points.length; k++) {
        const p = points[k - 1] ?? p0;
        const q = points[k] ?? q0;
        const [qb, qt] = level(q);
        if ((pt - pb >= 1e-3 || qt - qb >= 1e-3) && Math.max(qt - qb, pt - pb) >= least) {
          positions.push(p.x, pb, p.y, q.x, qb, q.y, q.x, qt, q.y);
          positions.push(p.x, pb, p.y, q.x, qt, q.y, p.x, pt, p.y);
          for (let n = 0; n < 18; n++) shades.push(shade);
        }
        pb = qb;
        pt = qt;
      }
    }
  }
  if (!top) return { positions, shades };
  // Each corner's height once, however many triangles share it.
  const { points, index } = roof(region, zone);
  // Pushed, not mapped: V8 boxes each `tops[i] ?? 0` read from a mapped (holey) array.
  const tops: number[] = [];
  for (const p of points) tops.push(level(p)[1]);
  for (const i of index) {
    const p = points[i] ?? { x: 0, y: 0 };
    positions.push(p.x, tops[i] ?? 0, p.y);
    shades.push(1, 1, 1);
  }
  return { positions, shades };
}

export interface Solid {
  positions: number[];
  shades: number[];
}

export function solidGeometry({ positions, shades }: Solid): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
  return geometry;
}

// Whether the triangles cover exactly the polygon's area. Where a hole touches the outline
// (asphalt running up to where a chunk cuts the pavement off), or the outline touches itself,
// earcut can lay triangles across the gap, which covers more.
function covers(
  points: Point[],
  faces: readonly number[][],
  contour: PathD,
  holes: PathD[],
): boolean {
  const at = (i: number | undefined): Point => points[i ?? 0] ?? { x: 0, y: 0 };
  const got = faces.reduce((sum, [a, b, c]) => sum + Math.abs(orient(at(a), at(b), at(c))) / 2, 0);
  const want = holes.reduce((sum, hole) => sum - Math.abs(area(hole)), Math.abs(area(contour)));
  return Math.abs(got - want) <= 1e-4 * want + 1e-3;
}

// Shrunk by a millimetre and grown back: a strip of no width between a hole and the outline, or
// between two parts of the outline, goes, so the hole opens onto the outside and the parts split.
const opened = (paths: PathsD): PathsD =>
  inflatePathsD(
    inflatePathsD(paths, -1e-3, JoinType.Miter, EndType.Polygon, 4, precision),
    1e-3,
    JoinType.Miter,
    EndType.Polygon,
    4,
    precision,
  );

// The region's triangles as corners and three indices into them per triangle, refined inside
// `zone`: see refine.
function roof(region: PathsD, zone?: Zone): { points: Point[]; index: number[] } {
  const all: Point[] = [];
  const index: number[] = [];
  const add = (paths: PathsD, retry: boolean): void => {
    const tree = new PolyTreeD();
    booleanOpDWithPolyTree(ClipType.Union, paths, null, tree, FillRule.NonZero, precision);
    visit(tree, retry);
  };
  const visit = (node: PolyPathD, retry: boolean): void => {
    for (let i = 0; i < node.count; i++) {
      const outer = node.child(i);
      const contour = outer.poly ?? [];
      const holes: PathD[] = [];
      for (let j = 0; j < outer.count; j++) {
        const hole = outer.child(j);
        holes.push(hole.poly ?? []);
        visit(hole, retry); // Islands inside holes.
      }
      const points = [...contour, ...holes.flat()];
      const v = (path: PathD): THREE.Vector2[] => path.map((p) => new THREE.Vector2(p.x, p.y));
      const faces = THREE.ShapeUtils.triangulateShape(v(contour), holes.map(v));
      if (retry && !covers(points, faces, contour, holes)) {
        add(opened([contour, ...holes]), false);
        continue;
      }
      const offset = all.length;
      if (zone !== undefined) {
        for (const k of refine(points, faces, zone)) index.push(offset + k);
      } else {
        for (const face of faces) {
          if (face.every((k) => k < points.length)) index.push(...face.map((k) => offset + k));
        }
      }
      for (const p of points) all.push(p);
    }
  };
  add(region, true);
  return { points: all, index };
}

// Triangles of the region, three points each, refined inside `zone`: see refine.
export function triangulate(region: PathsD, zone?: Zone): Point[] {
  const { points, index } = roof(region, zone);
  return index.map((i) => points[i] ?? { x: 0, y: 0 });
}

const inside = (p: Point, polygon: PathD): boolean => {
  let hit = false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i] ?? p;
    const b = polygon[(i + polygon.length - 1) % polygon.length] ?? a;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      hit = !hit;
    }
  }
  return hit;
};

const segmentDistance = (p: Point, a: Point, b: Point): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
  );
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
};

// How far a point is from the region, 0 inside, capped at `reach` to skip far-away work.
function distanceTo(region: PathsD, reach: number): (p: Point) => number {
  const boxes = region.map((path) => ({ path, ...boxOf(path, reach) }));
  return (p) => {
    let best = reach;
    let rings = 0;
    for (const { path, minX, maxX, minY, maxY } of boxes) {
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      if (inside(p, path)) rings++;
      for (let i = 0; i < path.length; i++) {
        const a = path[i] ?? p;
        best = Math.min(best, segmentDistance(p, a, path[(i + 1) % path.length] ?? a));
      }
    }
    // Union output never overlaps, so an odd count of rings around the point means inside.
    return rings % 2 === 1 ? 0 : best;
  };
}

// How far a point is from the nearest of some polylines, capped at `reach`.
function distanceToLines(lines: Point[][], reach: number): (p: Point) => number {
  const boxes = lines.map((line) => ({ line, ...boxOf(line, reach) }));
  return (p) => {
    let best = reach;
    for (const { line, minX, maxX, minY, maxY } of boxes) {
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      for (let i = 0; i < line.length; i++) {
        const a = line[i] ?? p;
        best = Math.min(best, segmentDistance(p, a, line[i + 1] ?? a));
      }
    }
    return best;
  };
}

const smooth = (t: number): number => t * t * (3 - 2 * t);
// Two parabolas, a sag then a crest of the same radius: how railways change grade.
const vertical = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t));

// A coat's heights, eased from its ramp heights at the ramp region to its own over the ramp length.
// `tallest` is the most its top can stand over its base anywhere, so the highest its walls go.
export function coatLevel(coat: Coat, lift = 0): { level: Level; zone?: Zone; tallest: number } {
  const base = coat.base ?? 0;
  // Only flat coats (paint) are lifted over what they cover. Raised coats keep their true heights,
  // so a rail head set flush in the asphalt really is flush.
  const raised = (coat.top ?? 0) - base > 1e-3;
  const top = (coat.top ?? 0) + (raised ? 0 : lift);
  const ramp = coat.ramp;
  const flat = { level: flatLevel(base, top), tallest: Math.max(0, top - base) };
  if (ramp === undefined) return flat;
  let distance: (p: Point) => number;
  let boxes: Box[];
  if (ramp.near !== undefined) {
    const lines = ramp.near.filter((line) => line.length > 0);
    if (lines.length === 0) return flat;
    distance = distanceToLines(lines, ramp.length);
    boxes = lines.map((line) => boxOf(line, ramp.length));
  } else {
    let from = positive(ramp.from ?? []);
    if (ramp.within !== undefined) {
      from = intersectD(from, positive(ramp.within), FillRule.NonZero, precision);
    }
    if (from.length === 0) return flat;
    const region = unionD(from, [], FillRule.NonZero, precision);
    distance = distanceTo(region, ramp.length);
    boxes = region.map((ring) => boxOf(ring, ramp.length));
  }
  const ease = ramp.ease === 'vertical' ? vertical : smooth;
  const lower = [ramp.base, ramp.top + (raised ? 0 : lift)] as const;
  return {
    level: (p) => {
      const t = ease(distance(p) / ramp.length);
      return [lower[0] + (base - lower[0]) * t, lower[1] + (top - lower[1]) * t];
    },
    zone: { boxes, step: ramp.ease === 'vertical' ? 2 : 0.5 },
    // The height eases between the ramp's and its own, so it stays within the two.
    tallest: Math.max(0, top - base, lower[1] - lower[0]),
  };
}

// Lifts a coat onto the roads' height field. Coat heights are relative to the road surface; bases
// stop at the terrain, so a deck low over the ground becomes a bank and a pier stands on it.
export function elevated(
  { level, zone }: { level: Level; zone?: Zone },
  lift: Elevation | undefined,
): { level: Level; zone?: Zone } {
  if (lift?.raised !== true) return zone === undefined ? { level } : { level, zone };
  // The coat's own ramps keep their fine step; the long grades of the height lines need less.
  const boxes = [
    ...(zone?.boxes.map((box) => ({ ...box, step: box.step ?? zone.step })) ?? []),
    ...lift.sloped.map((box) => ({ ...box, step: box.step ?? 6 })),
  ];
  return {
    level: (p) => {
      const [base, top] = level(p);
      const h = lift.at(p);
      return [Math.min(top + h, Math.max(lift.ground(p), base + h)), top + h];
    },
    ...(boxes.length > 0 && { zone: { boxes, step: 2 } }),
  };
}

// One mesh of road: its colour and its triangles, as plain arrays a worker can hand over.
export interface RoadPiece {
  color: string;
  positions: Float32Array;
  shades: Float32Array;
}

// The meshes of one set of coats per layer, each lifted by its own height field.
export function roadPieces(layers: readonly { coats: Coat[]; height?: Elevation }[]): RoadPiece[] {
  return layers.flatMap(({ coats, height }) => {
    let flats = 0;
    return coats.map((coat) => {
      if ((coat.top ?? 0) - (coat.base ?? 0) <= 1e-3) flats++;
      const { level, zone } = elevated(coatLevel(coat, flats * lift), height);
      const { positions, shades } = slab(coatRegion(coat), level, zone);
      return {
        color: coat.color,
        positions: new Float32Array(positions),
        shades: new Float32Array(shades),
      };
    });
  });
}

export class RoadMeshes {
  readonly group = new THREE.Group();
  private meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private colors: string[] = [];
  private dim = 0;

  // Materials outlive rebuilds: disposing them makes three.js compile the shader again, which
  // costs far more than building the geometry.
  private readonly materials: THREE.MeshBasicMaterial[] = [];

  set coats(coats: Coat[]) {
    this.build([{ coats }]);
  }

  // One set of coats per layer, each lifted by its own height field.
  build(layers: readonly { coats: Coat[]; height?: Elevation }[]): void {
    this.show(roadPieces(layers));
  }

  // Meshes made elsewhere, by roadPieces.
  show(pieces: readonly RoadPiece[]): void {
    for (const { geometry } of this.meshes) geometry.dispose();
    this.group.clear();
    this.colors = pieces.map(({ color }) => color);
    this.meshes = pieces.map(({ positions, shades }, i) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(shades, 3));
      const material = (this.materials[i] ??= new THREE.MeshBasicMaterial({
        side: THREE.DoubleSide,
        vertexColors: true,
      }));
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    });
    this.shade();
  }

  // Fades toward the background without transparency, so the depth buffer keeps working.
  set fade(amount: number) {
    this.dim = amount;
    this.shade();
  }

  private shade(): void {
    for (const [i, { material }] of this.meshes.entries()) {
      material.color.set(this.colors[i] ?? '#000').lerp(background, this.dim);
    }
  }
}
