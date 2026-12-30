/** Small 2D geometry helpers. Polygons are flat [x0, y0, x1, y1, ...] arrays. */
import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';

export type Ring = number[];

export function signedArea(ring: Ring): number {
  let sum = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum +=
      (ring[i * 2] ?? 0) * (ring[j * 2 + 1] ?? 0) - (ring[j * 2] ?? 0) * (ring[i * 2 + 1] ?? 0);
  }
  return sum / 2;
}

export function centroid(ring: Ring): { x: number; y: number } {
  let cx = 0;
  let cy = 0;
  let a = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = ring[i * 2] ?? 0;
    const y0 = ring[i * 2 + 1] ?? 0;
    const x1 = ring[j * 2] ?? 0;
    const y1 = ring[j * 2 + 1] ?? 0;
    const cross = x0 * y1 - x1 * y0;
    a += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(a) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx += ring[i * 2] ?? 0;
      sy += ring[i * 2 + 1] ?? 0;
    }
    return { x: sx / Math.max(n, 1), y: sy / Math.max(n, 1) };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

export function pointInRing(ring: Ring, x: number, y: number): boolean {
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

/**
 * Where segment a-b crosses segment c-d, as the parameter t along a-b and u
 * along c-d, or undefined if they don't cross (parallel counts as no).
 */
export function segmentIntersection(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): { t: number; u: number } | undefined {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-12) {
    return undefined;
  }
  const qx = cx - ax;
  const qy = cy - ay;
  const t = (qx * sy - qy * sx) / denom;
  const u = (qx * ry - qy * rx) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) {
    return undefined;
  }
  return { t, u };
}

/** Closest point on segment a-b to p: parameter t and squared distance. */
export function projectToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { t: number; d2: number; x: number; y: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 < 1e-12 ? 0 : Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / len2, 0), 1);
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { t, d2: (px - x) ** 2 + (py - y) ** 2, x, y };
}

/**
 * Keeps the part of a convex polygon on the left of the directed line
 * through (ax, ay) with direction (dx, dy). Sutherland-Hodgman, one plane.
 */
export function clipHalfPlane(ring: Ring, ax: number, ay: number, dx: number, dy: number): Ring {
  const out: Ring = [];
  const n = ring.length / 2;
  const side = (x: number, y: number): number => dx * (y - ay) - dy * (x - ax);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = ring[i * 2] ?? 0;
    const y0 = ring[i * 2 + 1] ?? 0;
    const x1 = ring[j * 2] ?? 0;
    const y1 = ring[j * 2 + 1] ?? 0;
    const s0 = side(x0, y0);
    const s1 = side(x1, y1);
    if (s0 >= 0) {
      out.push(x0, y0);
    }
    if (s0 >= 0 !== s1 >= 0) {
      const t = s0 / (s0 - s1);
      out.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
    }
  }
  return out;
}

/** Separating axis test for 2 convex polygons; touching edges don't count. */
export function convexOverlap(a: Ring, b: Ring, tolerance = 0.05): boolean {
  return !hasSeparatingAxis(a, b, tolerance) && !hasSeparatingAxis(b, a, tolerance);
}

function hasSeparatingAxis(a: Ring, b: Ring, tolerance: number): boolean {
  const n = a.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ex = (a[j * 2] ?? 0) - (a[i * 2] ?? 0);
    const ey = (a[j * 2 + 1] ?? 0) - (a[i * 2 + 1] ?? 0);
    const len = Math.hypot(ex, ey);
    if (len < 1e-9) {
      continue;
    }
    const nx = -ey / len;
    const ny = ex / len;
    let minA = Infinity;
    let maxA = -Infinity;
    for (let k = 0; k < a.length; k += 2) {
      const p = (a[k] ?? 0) * nx + (a[k + 1] ?? 0) * ny;
      minA = Math.min(minA, p);
      maxA = Math.max(maxA, p);
    }
    let minB = Infinity;
    let maxB = -Infinity;
    for (let k = 0; k < b.length; k += 2) {
      const p = (b[k] ?? 0) * nx + (b[k + 1] ?? 0) * ny;
      minB = Math.min(minB, p);
      maxB = Math.max(maxB, p);
    }
    if (maxA <= minB + tolerance || maxB <= minA + tolerance) {
      return true;
    }
  }
  return false;
}

export function ringBounds(ring: Ring): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < ring.length; k += 2) {
    minX = Math.min(minX, ring[k] ?? 0);
    maxX = Math.max(maxX, ring[k] ?? 0);
    minY = Math.min(minY, ring[k + 1] ?? 0);
    maxY = Math.max(maxY, ring[k + 1] ?? 0);
  }
  return { minX, minY, maxX, maxY };
}

/** Smallest interior angle in radians at any vertex of a ring. */
export function minAngle(ring: Ring): number {
  const n = ring.length / 2;
  let best = Math.PI;
  for (let i = 0; i < n; i++) {
    const p = (i + n - 1) % n;
    const q = (i + 1) % n;
    const ax = (ring[p * 2] ?? 0) - (ring[i * 2] ?? 0);
    const ay = (ring[p * 2 + 1] ?? 0) - (ring[i * 2 + 1] ?? 0);
    const bx = (ring[q * 2] ?? 0) - (ring[i * 2] ?? 0);
    const by = (ring[q * 2 + 1] ?? 0) - (ring[i * 2 + 1] ?? 0);
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-9 || lb < 1e-9) {
      continue;
    }
    const cos = Math.min(Math.max((ax * bx + ay * by) / (la * lb), -1), 1);
    best = Math.min(best, PortableMath.acos(cos));
  }
  return best;
}

/** Drops vertices closer than `epsilon` to the previous one and collinear ones. */
export function simplifyRing(ring: Ring, epsilon = 0.3): Ring {
  let out: Ring = [];
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2] ?? 0;
    const y = ring[i * 2 + 1] ?? 0;
    const m = out.length;
    if (m >= 2 && Math.hypot(x - (out[m - 2] ?? 0), y - (out[m - 1] ?? 0)) < epsilon) {
      continue;
    }
    out.push(x, y);
  }
  if (
    out.length >= 4 &&
    Math.hypot(
      (out[0] ?? 0) - (out[out.length - 2] ?? 0),
      (out[1] ?? 0) - (out[out.length - 1] ?? 0),
    ) < epsilon
  ) {
    out = out.slice(0, -2);
  }
  // Collinear removal.
  let changed = true;
  while (changed && out.length > 6) {
    changed = false;
    const m = out.length / 2;
    for (let i = 0; i < m; i++) {
      const p = (i + m - 1) % m;
      const q = (i + 1) % m;
      const ax = out[p * 2] ?? 0;
      const ay = out[p * 2 + 1] ?? 0;
      const bx = out[i * 2] ?? 0;
      const by = out[i * 2 + 1] ?? 0;
      const cx = out[q * 2] ?? 0;
      const cy = out[q * 2 + 1] ?? 0;
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(cx - ax, cy - ay);
      if (len > 1e-9 && Math.abs(cross) / len < epsilon * 0.2) {
        out.splice(i * 2, 2);
        changed = true;
        break;
      }
    }
  }
  return out;
}
