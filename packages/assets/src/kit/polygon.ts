/**
 * 2D polygons in the ground plane: x east, y north, metres. A polygon is a
 * list of points without the closing repeat; the kit keeps them
 * counter-clockwise.
 */
export type Vec2 = readonly [number, number];
export type Polygon = readonly Vec2[];

function at(polygon: Polygon, i: number): Vec2 {
  const n = polygon.length;
  const point = polygon[((i % n) + n) % n];
  if (point === undefined) {
    throw new Error('Empty polygon');
  }
  return point;
}

/** Signed area: positive when counter-clockwise. */
export function signedArea(polygon: Polygon): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [ax, ay] = at(polygon, i);
    const [bx, by] = at(polygon, i + 1);
    sum += ax * by - bx * ay;
  }
  return sum / 2;
}

export function ccw(polygon: Polygon): Polygon {
  return signedArea(polygon) < 0 ? [...polygon].reverse() : polygon;
}

export function edgeLength(polygon: Polygon, i: number): number {
  const [ax, ay] = at(polygon, i);
  const [bx, by] = at(polygon, i + 1);
  return Math.hypot(bx - ax, by - ay);
}

export function perimeter(polygon: Polygon): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    sum += edgeLength(polygon, i);
  }
  return sum;
}

/** Area-weighted centroid. */
export function centroid(polygon: Polygon): Vec2 {
  let cx = 0;
  let cy = 0;
  let a = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [ax, ay] = at(polygon, i);
    const [bx, by] = at(polygon, i + 1);
    const cross = ax * by - bx * ay;
    a += cross;
    cx += (ax + bx) * cross;
    cy += (ay + by) * cross;
  }
  if (Math.abs(a) < 1e-9) {
    return at(polygon, 0);
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/** Unit outward normal of edge i of a counter-clockwise polygon. */
export function edgeNormal(polygon: Polygon, i: number): Vec2 {
  const [ax, ay] = at(polygon, i);
  const [bx, by] = at(polygon, i + 1);
  const length = Math.hypot(bx - ax, by - ay) || 1;
  return [(by - ay) / length, -(bx - ax) / length];
}

/** The point a share `t` along edge i. */
export function alongEdge(polygon: Polygon, i: number, t: number): Vec2 {
  const [ax, ay] = at(polygon, i);
  const [bx, by] = at(polygon, i + 1);
  return [ax + (bx - ax) * t, ay + (by - ay) * t];
}

/**
 * Moves every edge of a counter-clockwise polygon inward by `distance`
 * (outward when negative). Corners are mitred, with the mitre capped so a
 * sharp corner doesn't shoot off. Good for the mildly concave lots citygen
 * makes; it doesn't resolve edges that collapse, so keep the distance well
 * under half the polygon's narrowest width.
 */
export function inset(polygon: Polygon, distance: number): Polygon {
  const out: Vec2[] = [];
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const [px, py] = at(polygon, i);
    const [ax, ay] = edgeNormal(polygon, i - 1);
    const [bx, by] = edgeNormal(polygon, i);
    let mx = ax + bx;
    let my = ay + by;
    const ml = Math.hypot(mx, my);
    if (ml < 1e-6) {
      mx = bx;
      my = by;
    } else {
      mx /= ml;
      my /= ml;
    }
    // Mitre length grows as 1/cos(half angle); cap at 3x.
    const cos = Math.max(mx * bx + my * by, 1 / 3);
    const d = distance / cos;
    out.push([px - mx * d, py - my * d]);
  }
  return out;
}

/**
 * Cleans an outline for building on: drops repeated and nearly repeated
 * corners (edges under `minEdge`), corners where the outline runs on nearly
 * straight, and needle spikes where it doubles back. Every one of those
 * gives an edge normal that points anywhere, and insets (eaves, cornices,
 * ridges) shoot off along it. Keeps at least 3 corners.
 */
export function simplify(polygon: Polygon, minEdge = 0.6): Polygon {
  const STRAIGHT = Math.cos((6 * Math.PI) / 180);
  const SPIKE = -Math.cos((20 * Math.PI) / 180);
  const out = [...polygon];
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const [ax, ay] = at(out, i - 1 + out.length);
      const [px, py] = at(out, i);
      const [bx, by] = at(out, i + 1);
      const l1 = Math.hypot(px - ax, py - ay);
      const l2 = Math.hypot(bx - px, by - py);
      const cos =
        l1 > 0 && l2 > 0 ? ((px - ax) * (bx - px) + (py - ay) * (by - py)) / (l1 * l2) : 1;
      if (l2 < minEdge || cos > STRAIGHT || cos < SPIKE) {
        out.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return out;
}

export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export function bounds(polygon: Polygon): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of polygon) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

/** A rectangle w by h centred on the origin, counter-clockwise. */
export function rect(w: number, h: number, cx = 0, cy = 0): Polygon {
  return [
    [cx - w / 2, cy - h / 2],
    [cx + w / 2, cy - h / 2],
    [cx + w / 2, cy + h / 2],
    [cx - w / 2, cy + h / 2],
  ];
}

/** A rectangle with its corners cut off by `c`, counter-clockwise. */
export function chamferRect(w: number, h: number, c: number): Polygon {
  const x = w / 2;
  const y = h / 2;
  const k = Math.min(c, x * 0.9, y * 0.9);
  return [
    [-x + k, -y],
    [x - k, -y],
    [x, -y + k],
    [x, y - k],
    [x - k, y],
    [-x + k, y],
    [-x, y - k],
    [-x, -y + k],
  ];
}

/** A rectangle with rounded corners of radius r, `steps` segments per corner. */
export function roundRect(w: number, h: number, r: number, steps = 4): Polygon {
  const x = w / 2;
  const y = h / 2;
  const k = Math.min(r, x * 0.99, y * 0.99);
  const out: Vec2[] = [];
  const corners: [number, number, number][] = [
    [x - k, -y + k, -Math.PI / 2],
    [x - k, y - k, 0],
    [-x + k, y - k, Math.PI / 2],
    [-x + k, -y + k, Math.PI],
  ];
  for (const [cx, cy, start] of corners) {
    for (let s = 0; s <= steps; s++) {
      const a = start + (s / steps) * (Math.PI / 2);
      out.push([cx + Math.cos(a) * k, cy + Math.sin(a) * k]);
    }
  }
  return out;
}

/** A regular polygon (a circle when n is large) of radius r. */
export function circle(r: number, n = 16): Polygon {
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return out;
}

/** Shortest edge length, for sliver checks. */
export function shortestEdge(polygon: Polygon): number {
  let min = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    min = Math.min(min, edgeLength(polygon, i));
  }
  return min;
}

/** Whether a point is inside (even-odd rule). */
export function contains(polygon: Polygon, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = at(polygon, i);
    const [xj, yj] = at(polygon, j);
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
