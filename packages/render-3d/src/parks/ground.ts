import type { MeshData, Paint, Polygon, Vec2, Vec3 } from '@neon-transit/assets';
import { polygon } from '@neon-transit/assets';
import { ShapeUtils, Vector2 } from 'three/webgpu';
import type { TerrainGrid } from './site.ts';

/**
 * Ground for parks: rings, distances to them, and surfaces laid over the
 * terrain. A lawn or a square is cut into grid cells clipped to its ring, so
 * it has a vertex every few metres inside and follows the hills instead of
 * cutting into them; a path is a strip along a polyline, also draped.
 */

export type Height = (x: number, y: number) => number;

/** Distance from (x, y) to the nearest point of the ring's outline. */
export function edgeDistance(ring: Polygon, x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    best = Math.min(best, segmentDistance(x, y, ax, ay, bx, by));
  }
  return best;
}

export function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Is (x, y) inside the ring with at least `margin` metres to its outline? */
export function within(ring: Polygon, x: number, y: number, margin: number): boolean {
  return polygon.contains(ring, x, y) && (margin <= 0 || edgeDistance(ring, x, y) >= margin);
}

/** Distance from (x, y) to a polyline. */
export function lineDistance(line: readonly Vec2[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i] ?? [0, 0];
    const [bx, by] = line[i + 1] ?? [0, 0];
    best = Math.min(best, segmentDistance(x, y, ax, ay, bx, by));
  }
  return best;
}

/** The part of a ring inside an axis-aligned box (Sutherland–Hodgman; the box is convex). */
export function clipToBox(ring: Polygon, x0: number, y0: number, x1: number, y1: number): Vec2[] {
  let out: Vec2[] = [...ring];
  const planes: [number, number, number][] = [
    // inside when nx * x + ny * y >= d
    [1, 0, x0],
    [-1, 0, -x1],
    [0, 1, y0],
    [0, -1, -y1],
  ];
  for (const [nx, ny, d] of planes) {
    if (out.length === 0) {
      break;
    }
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i] ?? [0, 0];
      const q = input[(i + 1) % input.length] ?? p;
      const sp = nx * p[0] + ny * p[1] - d;
      const sq = nx * q[0] + ny * q[1] - d;
      if (sp >= 0) {
        out.push(p);
      }
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return out;
}

/** A square grid laid on the city: cell corners at (x0 + i * step, y0 + j * step). */
export interface Cells {
  readonly x0: number;
  readonly y0: number;
  readonly step: number;
}

/**
 * Lays the ring over the ground `lift` metres up, cut into the grid's cells,
 * each split south-west to north-east the way the terrain mesh splits its
 * quads. Every piece lies inside one triangle of the grid, so when `height`
 * is flat over each of them (see `terrainSurface`) the lawn follows the
 * terrain exactly, not just at its corners. Faces up, uvs in metres.
 */
export function drape(
  mesh: MeshData,
  ring: Polygon,
  cells: Cells | number,
  height: Height,
  lift: number,
  paint: Paint,
): void {
  const cell = typeof cells === 'number' ? { x0: 0, y0: 0, step: cells } : cells;
  const { x0: ox, y0: oy, step } = cell;
  // On a terrain mesh's grid, a cell is split along its diagonal as the mesh splits it.
  const split = typeof cells !== 'number';
  const at = (x: number, y: number): Vec3 => [x, y, height(x, y) + lift];
  const fill = (piece: readonly Vec2[]): void => {
    const clean = unspike(piece);
    if (clean.length < 3 || Math.abs(polygon.signedArea(clean)) < 1e-4) {
      return;
    }
    if (convex(clean)) {
      const a = at(clean[0]?.[0] ?? 0, clean[0]?.[1] ?? 0);
      for (let k = 1; k + 1 < clean.length; k++) {
        const [x1, y1] = clean[k] ?? [0, 0];
        const [x2, y2] = clean[k + 1] ?? [0, 0];
        triUp(mesh, a, at(x1, y1), at(x2, y2), paint);
      }
      return;
    }
    const contour = clean.map(([x, y]) => new Vector2(x, y));
    for (const [ia, ib, ic] of ShapeUtils.triangulateShape(contour, [])) {
      const pa = clean[ia ?? 0] ?? [0, 0];
      const pb = clean[ib ?? 0] ?? [0, 0];
      const pc = clean[ic ?? 0] ?? [0, 0];
      triUp(mesh, at(pa[0], pa[1]), at(pb[0], pb[1]), at(pc[0], pc[1]), paint);
    }
  };
  const inside = (x: number, y: number): boolean =>
    polygon.contains(ring, x, y) || edgeDistance(ring, x, y) < 1e-6;
  const box = polygon.bounds(ring);
  const i0 = Math.floor((box.minX - ox) / step);
  const i1 = Math.ceil((box.maxX - ox) / step);
  const j0 = Math.floor((box.minY - oy) / step);
  const j1 = Math.ceil((box.maxY - oy) / step);
  for (let j = j0; j < j1; j++) {
    for (let i = i0; i < i1; i++) {
      const x0 = ox + i * step;
      const y0 = oy + j * step;
      const x1 = x0 + step;
      const y1 = y0 + step;
      const piece = clipToBox(ring, x0, y0, x1, y1);
      if (piece.length < 3 || Math.abs(polygon.signedArea(piece)) < 1e-4) {
        continue;
      }
      // Nearly all its area and every corner: a corner a few centimetres out is barely any area.
      if (
        polygon.signedArea(piece) > step * step * 0.9999 &&
        inside(x0, y0) &&
        inside(x1, y0) &&
        inside(x1, y1) &&
        inside(x0, y1)
      ) {
        quadUp(mesh, at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1), paint);
        continue;
      }
      if (!split) {
        fill(piece);
        continue;
      }
      // Either side of the cell's diagonal: (x - x0) - (y - y0) >= 0 is the south-east half.
      const d = x0 - y0;
      fill(clipHalf(piece, 1, -1, d));
      fill(clipHalf(piece, -1, 1, -d));
    }
  }
}

/**
 * A clipped ring without the zero-width spikes clipping a concave ring
 * leaves along the clip's edges (out along a side and straight back), nor
 * repeated points, either of which can make a triangulation reach outside.
 */
function unspike(ring: readonly Vec2[]): Vec2[] {
  let out = [...ring];
  for (let changed = true; changed && out.length >= 3;) {
    changed = false;
    const next: Vec2[] = [];
    for (let i = 0; i < out.length; i++) {
      const p = next[next.length - 1] ?? out[out.length - 1] ?? [0, 0];
      const c = out[i] ?? [0, 0];
      const n = out[(i + 1) % out.length] ?? c;
      const ux = c[0] - p[0];
      const uy = c[1] - p[1];
      const vx = n[0] - c[0];
      const vy = n[1] - c[1];
      const same = Math.hypot(ux, uy) < 1e-7;
      // Straight on or straight back: c adds nothing but a fold.
      const fold =
        Math.abs(ux * vy - uy * vx) < 1e-9 * (1 + Math.hypot(ux, uy) * Math.hypot(vx, vy));
      if (same || fold) {
        changed = true;
        continue;
      }
      next.push(c);
    }
    out = next;
  }
  return out;
}

/** Whether a counter-clockwise ring turns left at every corner. */
function convex(ring: readonly Vec2[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] ?? [0, 0];
    const b = ring[(i + 1) % ring.length] ?? a;
    const c = ring[(i + 2) % ring.length] ?? b;
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < -1e-9) {
      return false;
    }
  }
  return true;
}

/** The part of a polygon where nx * x + ny * y >= d. */
function clipHalf(ring: readonly Vec2[], nx: number, ny: number, d: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i] ?? [0, 0];
    const q = ring[(i + 1) % ring.length] ?? p;
    const sp = nx * p[0] + ny * p[1] - d;
    const sq = nx * q[0] + ny * q[1] - d;
    if (sp >= 0) {
      out.push(p);
    }
    if (sp >= 0 !== sq >= 0) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/**
 * The terrain mesh's surface at a set of its levels of detail, the highest of
 * them at each point: flat over each triangle of the finest level asked for,
 * with `height` (exact at the mesh's vertices) at its corners. A lawn on the
 * finest of these levels' grid is then over the terrain whichever of them is
 * drawn. `levels` index `grid.steps`.
 */
export function terrainSurface(
  height: Height,
  grid: TerrainGrid,
  levels: readonly number[],
): Height {
  const surfaces = levels.map((level) => {
    const step = grid.spacing * (grid.steps[level] ?? 1);
    return (x: number, y: number): number => {
      const gx = (x - grid.x0) / step;
      const gy = (y - grid.y0) / step;
      const i = Math.floor(gx);
      const j = Math.floor(gy);
      const fx = gx - i;
      const fy = gy - j;
      const cx = grid.x0 + i * step;
      const cy = grid.y0 + j * step;
      const sw = height(cx, cy);
      const ne = height(cx + step, cy + step);
      // South-east triangle (sw, se, ne) or north-west (sw, ne, nw).
      if (fx >= fy) {
        const se = height(cx + step, cy);
        return sw + (se - sw) * fx + (ne - se) * fy;
      }
      const nw = height(cx, cy + step);
      return sw + (nw - sw) * fy + (ne - nw) * fx;
    };
  });
  if (surfaces.length === 1) {
    return surfaces[0] ?? height;
  }
  return (x, y) => {
    let top = -Infinity;
    for (const s of surfaces) {
      top = Math.max(top, s(x, y));
    }
    return top;
  };
}

/** A triangle wound to face up, uvs the city metres. */
function triUp(mesh: MeshData, a: Vec3, b: Vec3, c: Vec3, paint: Paint): void {
  const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(cross) < 1e-9) {
    return;
  }
  const [p, q] = cross > 0 ? [b, c] : [c, b];
  mesh.tri(a, p, q, paint, [
    [a[0], a[1]],
    [p[0], p[1]],
    [q[0], q[1]],
  ]);
}

function quadUp(mesh: MeshData, a: Vec3, b: Vec3, c: Vec3, d: Vec3, paint: Paint): void {
  triUp(mesh, a, b, c, paint);
  triUp(mesh, a, c, d, paint);
}

/**
 * A path `width` wide along a polyline, `lift` metres over the ground, with
 * a row of vertices every point and uvs in metres (along, across), so the
 * paving's flags run with it.
 */
export function strip(
  mesh: MeshData,
  line: readonly Vec2[],
  width: number,
  height: Height,
  lift: number,
  paint: Paint,
): void {
  const half = width / 2;
  const left: Vec3[] = [];
  const right: Vec3[] = [];
  for (let i = 0; i < line.length; i++) {
    const [lx, ly] = sideOf(line, i);
    const [x, y] = line[i] ?? [0, 0];
    const lxw = x + lx * half;
    const lyw = y + ly * half;
    const rxw = x - lx * half;
    const ryw = y - ly * half;
    left.push([lxw, lyw, height(lxw, lyw) + lift]);
    right.push([rxw, ryw, height(rxw, ryw) + lift]);
  }
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i] ?? [0, 0];
    const [bx, by] = line[i + 1] ?? [0, 0];
    const ds = Math.hypot(bx - ax, by - ay);
    const r0 = right[i];
    const r1 = right[i + 1];
    const l0 = left[i];
    const l1 = left[i + 1];
    if (r0 === undefined || r1 === undefined || l0 === undefined || l1 === undefined) {
      continue;
    }
    mesh.quad(r0, r1, l1, l0, paint, [
      [0, s],
      [0, s + ds],
      [width, s + ds],
      [width, s],
    ]);
    s += ds;
  }
}

/** The unit normal to the left of a polyline at point i, mitred between its two segments. */
export function sideOf(line: readonly Vec2[], i: number): Vec2 {
  const p = line[Math.max(0, i - 1)] ?? [0, 0];
  const q = line[Math.min(line.length - 1, i + 1)] ?? [0, 0];
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const l = Math.hypot(dx, dy) || 1;
  return [-dy / l, dx / l];
}

/** Points along a polyline every `step` metres or less, ends kept. */
export function resample(line: readonly Vec2[], step: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i] ?? [0, 0];
    const [bx, by] = line[i + 1] ?? [0, 0];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 0; k < n; k++) {
      out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
  }
  const last = line[line.length - 1];
  if (last !== undefined) {
    out.push(last);
  }
  return out;
}

/** Length of a polyline. */
export function lineLength(line: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i] ?? [0, 0];
    const [bx, by] = line[i + 1] ?? [0, 0];
    s += Math.hypot(bx - ax, by - ay);
  }
  return s;
}

/** The point `s` metres along a polyline, and its direction there. */
export function pointAlong(
  line: readonly Vec2[],
  s: number,
): { x: number; y: number; dx: number; dy: number } {
  let left = s;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i] ?? [0, 0];
    const [bx, by] = line[i + 1] ?? [0, 0];
    const l = Math.hypot(bx - ax, by - ay);
    if (left <= l || i + 2 === line.length) {
      const t = l > 0 ? Math.min(1, left / l) : 0;
      return {
        x: ax + (bx - ax) * t,
        y: ay + (by - ay) * t,
        dx: (bx - ax) / (l || 1),
        dy: (by - ay) / (l || 1),
      };
    }
    left -= l;
  }
  const [x, y] = line[0] ?? [0, 0];
  return { x, y, dx: 1, dy: 0 };
}

/** Rounds a polyline's corners (Chaikin), ends kept. */
export function smooth(line: readonly Vec2[], passes: number): Vec2[] {
  let out: Vec2[] = [...line];
  for (let p = 0; p < passes && out.length > 2; p++) {
    const next: Vec2[] = [out[0] ?? [0, 0]];
    for (let i = 0; i + 1 < out.length; i++) {
      const [ax, ay] = out[i] ?? [0, 0];
      const [bx, by] = out[i + 1] ?? [0, 0];
      if (i > 0) {
        next.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25]);
      }
      if (i + 2 < out.length) {
        next.push([ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
      }
    }
    next.push(out[out.length - 1] ?? [0, 0]);
    out = next;
  }
  return out;
}
