import type { City } from './city.ts';
import { polygonRange } from './city.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';

/**
 * The outline of lots that stand side by side, as segments (ax, ay, bx, by) in metres:
 * every side of every lot, less the stretches where another of the lots runs along it.
 */
export function lotsOutline(
  city: City,
  lots: readonly number[],
): [number, number, number, number][] {
  const rings = lots.map((lot) => lotRing(city, lot));
  const all = lotBoxes(city);
  const box = (k: number): number[] => {
    const at = (lots[k] ?? 0) * 4;
    return [all[at] ?? 0, all[at + 1] ?? 0, all[at + 2] ?? 0, all[at + 3] ?? 0];
  };
  // Lots that touch, by bounding box: only their sides can run along each other.
  const byLeft = rings.map((_, k) => k).sort((p, q) => (box(p)[0] ?? 0) - (box(q)[0] ?? 0));
  const near: Point[][][] = rings.map(() => []);
  byLeft.forEach((k, i) => {
    const [, b0 = 0, c0 = 0, d0 = 0] = box(k);
    for (let n = i + 1; n < byLeft.length; n++) {
      const j = byLeft[n] ?? 0;
      const [a1 = 0, b1 = 0, , d1 = 0] = box(j);
      if (a1 > c0 + 0.2) {
        break;
      }
      if (b1 <= d0 + 0.2 && d1 >= b0 - 0.2) {
        near[k]?.push(rings[j] ?? []);
        near[j]?.push(rings[k] ?? []);
      }
    }
  });
  const out: [number, number, number, number][] = [];
  rings.forEach((ring, k) => {
    for (let i = 0; i < ring.length; i++) {
      const [p, q] = corners(ring, i);
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      if (length < 1e-6) {
        continue;
      }
      const dx = (q.x - p.x) / length;
      const dy = (q.y - p.y) / length;
      // Stretches of this side that another lot's side runs back along.
      const shared: [number, number][] = [];
      for (const other of near[k] ?? []) {
        for (let m = 0; m < other.length; m++) {
          const [r, s] = corners(other, m);
          const tr = (r.x - p.x) * dx + (r.y - p.y) * dy;
          const ts = (s.x - p.x) * dx + (s.y - p.y) * dy;
          const off = (px: number, py: number): number =>
            Math.abs((px - p.x) * -dy + (py - p.y) * dx);
          const [from, to] = [Math.max(ts, 0), Math.min(tr, length)];
          // On the same line and overlapping this side: lots further along the line don't count.
          if (off(r.x, r.y) < 0.2 && off(s.x, s.y) < 0.2 && from < to) {
            shared.push([from, to]);
          }
        }
      }
      shared.sort((u, v) => u[0] - v[0]);
      let at = 0;
      for (const [start, end] of [...shared, [length, length] as [number, number]]) {
        if (start - at > 0.05) {
          out.push([p.x + dx * at, p.y + dy * at, p.x + dx * start, p.y + dy * start]);
        }
        at = Math.max(at, end);
      }
    }
  });
  return out;
}

/** The ring's i-th side, as its two corners. */
export function corners(ring: readonly Point[], i: number): [Point, Point] {
  const origin = { x: 0, y: 0 };
  return [ring[i] ?? origin, ring[(i + 1) % ring.length] ?? origin];
}

/** A lot's outline as points. */
export function lotRing(city: City, lot: number): Point[] {
  const { polygons } = city.lots;
  const [from, to] = polygonRange(polygons, lot);
  const ring: Point[] = [];
  for (let v = from; v < to; v++) {
    ring.push({ x: polygons.x[v] ?? 0, y: polygons.y[v] ?? 0 });
  }
  return ring;
}

/** The average of a lot's corners, metres. */
export function middle(city: City, lot: number): [number, number] {
  const ring = lotRing(city, lot);
  const n = Math.max(ring.length, 1);
  return [ring.reduce((s, p) => s + p.x, 0) / n, ring.reduce((s, p) => s + p.y, 0) / n];
}

const boxes = new WeakMap<City['lots']['polygons'], Float64Array>();

/** Each lot's bounding box, min x, min y, max x, max y, kept for its polygons. */
function lotBoxes(city: City): Float64Array {
  const { polygons } = city.lots;
  let out = boxes.get(polygons);
  if (out === undefined) {
    const count = polygons.start.length - 1;
    out = new Float64Array(count * 4);
    for (let lot = 0; lot < count; lot++) {
      const [from, to] = polygonRange(polygons, lot);
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let v = from; v < to; v++) {
        const [x, y] = [polygons.x[v] ?? 0, polygons.y[v] ?? 0];
        [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      }
      out.set([x0, y0, x1, y1], lot * 4);
    }
    boxes.set(polygons, out);
  }
  return out;
}

/** The lots whose bounding boxes come within `pad` metres of the points' bounding box. */
export function lotsNear(city: City, points: readonly Point[], pad: number): number[] {
  const b = lotBoxes(city);
  const x0 = Math.min(...points.map((p) => p.x)) - pad;
  const y0 = Math.min(...points.map((p) => p.y)) - pad;
  const x1 = Math.max(...points.map((p) => p.x)) + pad;
  const y1 = Math.max(...points.map((p) => p.y)) + pad;
  const grid = lotGrid(b);
  const found = new Set<number>();
  for (let cy = grid.cell(y0); cy <= grid.cell(y1); cy++) {
    for (let cx = grid.cell(x0); cx <= grid.cell(x1); cx++) {
      for (const lot of grid.lots[cy * grid.cols + cx] ?? []) {
        const k = lot * 4;
        if (
          (b[k] ?? 0) <= x1 &&
          (b[k + 2] ?? 0) >= x0 &&
          (b[k + 1] ?? 0) <= y1 &&
          (b[k + 3] ?? 0) >= y0
        ) {
          found.add(lot);
        }
      }
    }
  }
  return [...found].sort((p, q) => p - q);
}

/** Side of a cell of the lots' grid, metres. */
const LOT_CELL = 64;

interface LotGrid {
  readonly cols: number;
  /** The cell, clamped to the grid, a coordinate falls in. */
  readonly cell: (v: number) => number;
  /** Per cell: the lots whose boxes reach it. */
  readonly lots: readonly number[][];
}

const grids = new WeakMap<Float64Array, LotGrid>();

/** The lots' boxes by grid cell, for lotsNear. */
function lotGrid(b: Float64Array): LotGrid {
  let grid = grids.get(b);
  if (grid === undefined) {
    let extent = 0;
    for (const v of b) extent = Math.max(extent, v);
    const cols = Math.max(1, Math.ceil(extent / LOT_CELL));
    const cell = (v: number): number => Math.min(cols - 1, Math.max(0, Math.floor(v / LOT_CELL)));
    const lots: number[][] = Array.from({ length: cols * cols }, () => []);
    for (let lot = 0; lot * 4 < b.length; lot++) {
      const k = lot * 4;
      for (let cy = cell(b[k + 1] ?? 0); cy <= cell(b[k + 3] ?? 0); cy++) {
        for (let cx = cell(b[k] ?? 0); cx <= cell(b[k + 2] ?? 0); cx++) {
          lots[cy * cols + cx]?.push(lot);
        }
      }
    }
    grid = { cols, cell, lots };
    grids.set(b, grid);
  }
  return grid;
}
