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
      rings.forEach((other, j) => {
        for (let m = 0; j !== k && m < other.length; m++) {
          const [r, s] = corners(other, m);
          const tr = (r.x - p.x) * dx + (r.y - p.y) * dy;
          const ts = (s.x - p.x) * dx + (s.y - p.y) * dy;
          const off = (px: number, py: number): number =>
            Math.abs((px - p.x) * -dy + (py - p.y) * dx);
          if (off(r.x, r.y) < 0.2 && off(s.x, s.y) < 0.2 && ts < tr) {
            shared.push([Math.max(ts, 0), Math.min(tr, length)]);
          }
        }
      });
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
