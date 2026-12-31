import type { City, Polygons } from '@neon-transit/core';
import { polygonRange } from '@neon-transit/core';

export function ringOf(polygons: Polygons, i: number): number[] {
  const [begin, end] = polygonRange(polygons, i);
  const ring: number[] = [];
  for (let v = begin; v < end; v++) {
    ring.push(polygons.x[v] ?? 0, polygons.y[v] ?? 0);
  }
  return ring;
}

export function signedArea(ring: readonly number[]): number {
  let sum = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum +=
      (ring[i * 2] ?? 0) * (ring[j * 2 + 1] ?? 0) - (ring[j * 2] ?? 0) * (ring[i * 2 + 1] ?? 0);
  }
  return sum / 2;
}

/** Vertex average: inside a convex ring and good enough to point at. */
export function ringCentre(ring: readonly number[]): [number, number] {
  let sx = 0;
  let sy = 0;
  const n = Math.max(1, ring.length / 2);
  for (let i = 0; i < ring.length; i += 2) {
    sx += ring[i] ?? 0;
    sy += ring[i + 1] ?? 0;
  }
  return [sx / n, sy / n];
}

export function ringBounds(ring: readonly number[]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i] ?? 0;
    const y = ring[i + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

export function longestSide(ring: readonly number[]): number {
  const n = ring.length / 2;
  let longest = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    longest = Math.max(
      longest,
      Math.hypot(
        (ring[j * 2] ?? 0) - (ring[i * 2] ?? 0),
        (ring[j * 2 + 1] ?? 0) - (ring[i * 2 + 1] ?? 0),
      ),
    );
  }
  return longest;
}

/** CCW and convex; straight-through vertices are allowed. */
export function isConvex(ring: readonly number[]): boolean {
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const k = (i + 2) % n;
    const cross = orient(
      ring[i * 2] ?? 0,
      ring[i * 2 + 1] ?? 0,
      ring[j * 2] ?? 0,
      ring[j * 2 + 1] ?? 0,
      ring[k * 2] ?? 0,
      ring[k * 2 + 1] ?? 0,
    );
    if (cross < -1e-6) {
      return false;
    }
  }
  return true;
}

/** Separating axis test: true when the convex rings overlap by more than tolerance. */
export function convexOverlap(
  a: readonly number[],
  b: readonly number[],
  tolerance: number,
): boolean {
  for (const ring of [a, b]) {
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ex = (ring[j * 2] ?? 0) - (ring[i * 2] ?? 0);
      const ey = (ring[j * 2 + 1] ?? 0) - (ring[i * 2 + 1] ?? 0);
      const length = Math.hypot(ex, ey);
      if (length === 0) {
        continue;
      }
      const nx = -ey / length;
      const ny = ex / length;
      const [aMin, aMax] = project(a, nx, ny);
      const [bMin, bMax] = project(b, nx, ny);
      if (Math.min(aMax, bMax) - Math.max(aMin, bMin) <= tolerance) {
        return false;
      }
    }
  }
  return true;
}

export function project(ring: readonly number[], nx: number, ny: number): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const d = (ring[i] ?? 0) * nx + (ring[i + 1] ?? 0) * ny;
    min = Math.min(min, d);
    max = Math.max(max, d);
  }
  return [min, max];
}

export function orient(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

export function pointSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function segmentsCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

export function segmentDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  if (segmentsCross(ax, ay, bx, by, cx, cy, dx, dy)) {
    return 0;
  }
  return Math.min(
    pointSegmentDistance(ax, ay, cx, cy, dx, dy),
    pointSegmentDistance(bx, by, cx, cy, dx, dy),
    pointSegmentDistance(cx, cy, ax, ay, bx, by),
    pointSegmentDistance(dx, dy, ax, ay, bx, by),
  );
}

/** Where two touching segments meet, for pointing at; the nearest endpoint if they only touch. */
export function crossingPoint(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): [number, number] {
  const denominator = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (denominator !== 0) {
    const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / denominator;
    if (t >= 0 && t <= 1) {
      return [ax + t * (bx - ax), ay + t * (by - ay)];
    }
  }
  return pointSegmentDistance(ax, ay, cx, cy, dx, dy) < pointSegmentDistance(bx, by, cx, cy, dx, dy)
    ? [ax, ay]
    : [bx, by];
}

/** 0 when the segment touches or enters the ring. */
export function polygonSegmentDistance(
  ring: readonly number[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  if (pointInRing(ring, ax, ay) || pointInRing(ring, bx, by)) {
    return 0;
  }
  const n = ring.length / 2;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    best = Math.min(
      best,
      segmentDistance(
        ring[i * 2] ?? 0,
        ring[i * 2 + 1] ?? 0,
        ring[j * 2] ?? 0,
        ring[j * 2 + 1] ?? 0,
        ax,
        ay,
        bx,
        by,
      ),
    );
  }
  return best;
}

/** 0 when the rings touch or overlap; else the gap between them. */
export function ringDistance(a: readonly number[], b: readonly number[]): number {
  if (pointInRing(b, a[0] ?? 0, a[1] ?? 0) || pointInRing(a, b[0] ?? 0, b[1] ?? 0)) {
    return 0;
  }
  let best = Infinity;
  const n = b.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    best = Math.min(
      best,
      polygonSegmentDistance(a, b[i * 2] ?? 0, b[i * 2 + 1] ?? 0, b[j * 2] ?? 0, b[j * 2 + 1] ?? 0),
    );
  }
  return best;
}

/**
 * How far two rings reach into each other: the deepest vertex of either
 * inside the other, measured to the other's boundary. 0 when apart.
 */
export function penetration(a: readonly number[], b: readonly number[]): number {
  let depth = 0;
  for (const [ring, other] of [
    [a, b],
    [b, a],
  ] as const) {
    for (let i = 0; i < ring.length; i += 2) {
      const x = ring[i] ?? 0;
      const y = ring[i + 1] ?? 0;
      if (pointInRing(other, x, y)) {
        depth = Math.max(depth, boundaryDistance(other, x, y));
      }
    }
  }
  return depth;
}

export function boundaryDistance(ring: readonly number[], x: number, y: number): number {
  const n = ring.length / 2;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    best = Math.min(
      best,
      pointSegmentDistance(
        x,
        y,
        ring[i * 2] ?? 0,
        ring[i * 2 + 1] ?? 0,
        ring[j * 2] ?? 0,
        ring[j * 2 + 1] ?? 0,
      ),
    );
  }
  return best;
}

export function pointInRing(ring: readonly number[], x: number, y: number): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2] ?? 0;
    const yi = ring[i * 2 + 1] ?? 0;
    const xj = ring[j * 2] ?? 0;
    const yj = ring[j * 2 + 1] ?? 0;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function nodeAt(city: City, n: number): [number, number] {
  return [city.nodes.x[n] ?? 0, city.nodes.y[n] ?? 0];
}

export function inRange(i: number, count: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < count;
}

export function fmt(v: number): string {
  return Number.isFinite(v) ? v.toFixed(1) : String(v);
}
