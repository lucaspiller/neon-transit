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
  if (cut !== undefined) region = differenceD(region, positive(cut), FillRule.NonZero, precision);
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
  let step = Infinity;
  for (const z of zone.boxes) {
    if (maxX >= z.minX && minX <= z.maxX && maxY >= z.minY && minY <= z.maxY) {
      step = Math.min(step, z.step ?? zone.step);
    }
  }
  return step;
};

// Halves the longest edge until every edge in a triangle inside the zone is short.
function refineTriangle(t: readonly [Point, Point, Point], zone: Zone, out: Point[]): void {
  const lengths = [0, 1, 2].map((i) => {
    const p = t[i] ?? t[0];
    const q = t[(i + 1) % 3] ?? t[0];
    return Math.hypot(q.x - p.x, q.y - p.y);
  });
  const longest = Math.max(...lengths);
  if (longest <= stepAt(zone, t)) {
    out.push(...t);
    return;
  }
  const i = lengths.indexOf(longest);
  const [p, q, r] = [t[i] ?? t[0], t[(i + 1) % 3] ?? t[0], t[(i + 2) % 3] ?? t[0]];
  const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  refineTriangle([p, m, r], zone, out);
  refineTriangle([m, q, r], zone, out);
}

// A slab of the region: shaded walls along every outline, then the top. Shades are grey
// multipliers of the material colour, 1 on top. Clipper hands back outer rings and holes with
// opposite windings, so the same edge rule points every wall outward. Inside `zone` the slab is
// cut finer so its height can follow the level function.
export function slab(region: PathsD, level: Level, zone?: Zone): Solid {
  const positions: number[] = [];
  const shades: number[] = [];
  for (const ring of region) {
    for (const [i, p0] of ring.entries()) {
      const q0 = ring[(i + 1) % ring.length] ?? p0;
      const d = Math.hypot(q0.x - p0.x, q0.y - p0.y);
      if (d === 0) continue;
      const facing = ((q0.y - p0.y) * light.x - (q0.x - p0.x) * light.y) / d;
      const shade = 0.6 + 0.25 * facing;
      const points = zone !== undefined ? split(p0, q0, zone) : [p0];
      points.push(q0);
      for (let k = 1; k < points.length; k++) {
        const p = points[k - 1] ?? p0;
        const q = points[k] ?? q0;
        const [pb, pt] = level(p);
        const [qb, qt] = level(q);
        if (pt - pb < 1e-3 && qt - qb < 1e-3) continue;
        positions.push(
          ...[p.x, pb, p.y, q.x, qb, q.y, q.x, qt, q.y],
          ...[p.x, pb, p.y, q.x, qt, q.y, p.x, pt, p.y],
        );
        for (let n = 0; n < 18; n++) shades.push(shade);
      }
    }
  }
  const roof = triangulate(region);
  const points: Point[] = [];
  for (let i = 0; i + 2 < roof.length; i += 3) {
    const t = [roof[i], roof[i + 1], roof[i + 2]] as [Point, Point, Point];
    if (zone !== undefined && stepAt(zone, t) < Infinity) refineTriangle(t, zone, points);
    else points.push(...t);
  }
  for (const p of points) {
    positions.push(p.x, level(p)[1], p.y);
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

// Triangles of the region, three points each.
export function triangulate(region: PathsD): Point[] {
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Union, region, null, tree, FillRule.NonZero, precision);
  const triangles: Point[] = [];
  const visit = (node: PolyPathD): void => {
    for (let i = 0; i < node.count; i++) {
      const outer = node.child(i);
      const contour = outer.poly ?? [];
      const holes: PathD[] = [];
      for (let j = 0; j < outer.count; j++) {
        const hole = outer.child(j);
        holes.push(hole.poly ?? []);
        visit(hole); // Islands inside holes.
      }
      const points = [...contour, ...holes.flat()];
      const v = (path: PathD): THREE.Vector2[] => path.map((p) => new THREE.Vector2(p.x, p.y));
      for (const face of THREE.ShapeUtils.triangulateShape(v(contour), holes.map(v))) {
        const corners = face.map((index) => points[index]);
        if (corners.every((p) => p !== undefined)) triangles.push(...corners);
      }
    }
  };
  visit(tree);
  return triangles;
}

const inside = (p: Point, polygon: PathD): boolean => {
  let hit = false;
  for (const [i, a] of polygon.entries()) {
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
      for (const [i, a] of path.entries()) {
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
      for (const [i, a] of line.entries()) {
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
export function coatLevel(coat: Coat, lift = 0): { level: Level; zone?: Zone } {
  const base = coat.base ?? 0;
  // Only flat coats (paint) are lifted over what they cover. Raised coats keep their true heights,
  // so a rail head set flush in the asphalt really is flush.
  const raised = (coat.top ?? 0) - base > 1e-3;
  const top = (coat.top ?? 0) + (raised ? 0 : lift);
  const ramp = coat.ramp;
  if (ramp === undefined) return { level: flatLevel(base, top) };
  let distance: (p: Point) => number;
  let boxes: Box[];
  if (ramp.near !== undefined) {
    const lines = ramp.near.filter((line) => line.length > 0);
    if (lines.length === 0) return { level: flatLevel(base, top) };
    distance = distanceToLines(lines, ramp.length);
    boxes = lines.map((line) => boxOf(line, ramp.length));
  } else {
    let from = positive(ramp.from ?? []);
    if (ramp.within !== undefined) {
      from = intersectD(from, positive(ramp.within), FillRule.NonZero, precision);
    }
    if (from.length === 0) return { level: flatLevel(base, top) };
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
    for (const { geometry } of this.meshes) geometry.dispose();
    this.group.clear();
    const all = layers.flatMap(({ coats, height }) => {
      let flats = 0;
      return coats.map((coat) => {
        if ((coat.top ?? 0) - (coat.base ?? 0) <= 1e-3) flats++;
        return { coat, height, flats };
      });
    });
    this.colors = all.map(({ coat }) => coat.color);
    this.meshes = all.map(({ coat, height, flats }, i) => {
      const { level, zone } = elevated(coatLevel(coat, flats * lift), height);
      const geometry = solidGeometry(slab(coatRegion(coat), level, zone));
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
