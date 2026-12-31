import type { Polygon, Vec2 } from '@neon-transit/assets';
import { polygon } from '@neon-transit/assets';
import { within } from './ground.ts';

/**
 * Reading a park's outline: points inside it and their slope, where its
 * entrances are when the city gives none, and where a path comes in.
 */

/** Points inside the ring on a grid `step` apart, at least a metre in. */
export function interior(ring: Polygon, step: number): Vec2[] {
  const box = polygon.bounds(ring);
  const out: Vec2[] = [];
  for (let y = box.minY + step / 2; y < box.maxY; y += step) {
    for (let x = box.minX + step / 2; x < box.maxX; x += step) {
      if (within(ring, x, y, 1)) {
        out.push([x, y]);
      }
    }
  }
  if (out.length === 0) {
    out.push(polygon.centroid(ring));
  }
  return out;
}

export function meanSlope(
  points: readonly Vec2[],
  height: (x: number, y: number) => number,
): number {
  let sum = 0;
  for (const [x, y] of points) {
    const gx = (height(x + 2, y) - height(x - 2, y)) / 4;
    const gy = (height(x, y + 2) - height(x, y - 2)) / 4;
    sum += Math.hypot(gx, gy);
  }
  return points.length > 0 ? sum / points.length : 0;
}

/** Where paths come in when the city gives none: the middles of the longest edges, spread round. */
export function guessEntrances(ring: Polygon, area: number): Vec2[] {
  const wanted = area < 5000 ? 2 : area < 15_000 ? 3 : 4;
  const candidates: { p: Vec2; length: number }[] = [];
  for (let i = 0; i < ring.length; i++) {
    const length = polygon.edgeLength(ring, i);
    if (length >= 12) {
      candidates.push({ p: polygon.alongEdge(ring, i, 0.5), length });
    }
  }
  candidates.sort((a, b) => b.length - a.length);
  const out: Vec2[] = [];
  const first = candidates[0];
  if (first !== undefined) {
    out.push(first.p);
  }
  // Farthest point sampling: each next entrance as far as can be from those taken.
  while (out.length < wanted) {
    let best: Vec2 | undefined;
    let bestD = 0;
    for (const { p } of candidates) {
      const d = Math.min(...out.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best === undefined || bestD < 20) {
      break;
    }
    out.push(best);
  }
  return out;
}

/** Up to `wanted` of the points, spread as far apart as they go. */
export function spread(points: readonly Vec2[], wanted: number): Vec2[] {
  const out: Vec2[] = [];
  const first = points[0];
  if (first === undefined) {
    return out;
  }
  out.push(first);
  while (out.length < wanted) {
    let best: Vec2 | undefined;
    let bestD = 25;
    for (const p of points) {
      const d = Math.min(...out.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best === undefined) {
      break;
    }
    out.push(best);
  }
  return out;
}

/**
 * The first stretch of a path in from an entrance on the ring: straight in,
 * square to the edge, so its corners stay inside. [on the edge, 4 m in], or
 * undefined if the edge there is too short for it.
 */
export function entry(ring: Polygon, e: Vec2, width: number): [Vec2, Vec2] | undefined {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(
      0,
      Math.min(1, ((e[0] - ax) * dx + (e[1] - ay) * dy) / (dx * dx + dy * dy || 1)),
    );
    const d = Math.hypot(e[0] - ax - t * dx, e[1] - ay - t * dy);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const [nx, ny] = polygon.edgeNormal(ring, best);
  const length = polygon.edgeLength(ring, best);
  const [ax, ay] = ring[best] ?? [0, 0];
  const [bx, by] = ring[(best + 1) % ring.length] ?? [0, 0];
  const ux = (bx - ax) / (length || 1);
  const uy = (by - ay) / (length || 1);
  // Slide along the edge so the path's sides are on it, with a little to spare.
  const half = width / 2 + 0.3;
  let t = (e[0] - ax) * ux + (e[1] - ay) * uy;
  if (length < half * 2 + 0.5) {
    return undefined;
  }
  t = Math.max(half + 0.2, Math.min(length - half - 0.2, t));
  const ox = ax + ux * t;
  const oy = ay + uy * t;
  // In by a few centimetres, so the strip's end is on the ring, not past it.
  const a: Vec2 = [ox - nx * 0.15, oy - ny * 0.15];
  const b: Vec2 = [ox - nx * (width / 2 + 3.5), oy - ny * (width / 2 + 3.5)];
  for (const [px, py] of [
    [a[0] + ux * half, a[1] + uy * half],
    [a[0] - ux * half, a[1] - uy * half],
  ] as const) {
    if (!polygon.contains(ring, px, py)) {
      return undefined;
    }
  }
  if (!within(ring, b[0], b[1], width / 2 + 0.3)) {
    return undefined;
  }
  return [a, b];
}

/** The point `s` metres round the ring, with the outward normal of its edge. */
export function atPerimeter(
  ring: Polygon,
  s: number,
): { x: number; y: number; nx: number; ny: number } | undefined {
  let left = s;
  for (let i = 0; i < ring.length; i++) {
    const length = polygon.edgeLength(ring, i);
    if (left <= length) {
      const [x, y] = polygon.alongEdge(ring, i, length > 0 ? left / length : 0);
      const [nx, ny] = polygon.edgeNormal(ring, i);
      return { x, y, nx, ny };
    }
    left -= length;
  }
  return undefined;
}
