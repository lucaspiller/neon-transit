export interface Point {
  x: number;
  y: number;
}
export type Curve = readonly [Point, Point, Point, Point];
export const point = (x: number, y: number): Point => ({ x, y });
export const add = (a: Point, b: Point): Point => point(a.x + b.x, a.y + b.y);
export const sub = (a: Point, b: Point): Point => point(a.x - b.x, a.y - b.y);
export const mul = (a: Point, s: number): Point => point(a.x * s, a.y * s);
export const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
export const length = (a: Point): number => Math.hypot(a.x, a.y);
// These are hot in layout: each builds only its result, with the arithmetic of the composed
// form (unit is mul by the inverse length, mix is a + (b - a) * t, offset adds normal * width).
export const unit = (a: Point): Point => {
  const k = 1 / (length(a) || 1);
  return point(a.x * k, a.y * k);
};
export const normal = (a: Point): Point => point(-a.y, a.x);
export const mix = (a: Point, b: Point, t: number): Point =>
  point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
export const offset = (p: Point, direction: Point, width: number): Point =>
  point(p.x + -direction.y * width, p.y + direction.x * width);

export function split([a, b, c, d]: Curve, t: number): [Curve, Curve] {
  const ab = mix(a, b, t);
  const bc = mix(b, c, t);
  const cd = mix(c, d, t);
  const left = mix(ab, bc, t);
  const right = mix(bc, cd, t);
  const mid = mix(left, right, t);
  return [
    [a, ab, left, mid],
    [mid, right, cd, d],
  ];
}

// The middle point and direction of split(curve, t), without building the two halves.
export function frame([a, b, c, d]: Curve, t: number): { p: Point; dir: Point } {
  const abx = a.x + (b.x - a.x) * t;
  const aby = a.y + (b.y - a.y) * t;
  const bcx = b.x + (c.x - b.x) * t;
  const bcy = b.y + (c.y - b.y) * t;
  const cdx = c.x + (d.x - c.x) * t;
  const cdy = c.y + (d.y - c.y) * t;
  const lx = abx + (bcx - abx) * t;
  const ly = aby + (bcy - aby) * t;
  const rx = bcx + (cdx - bcx) * t;
  const ry = bcy + (cdy - bcy) * t;
  const p = point(lx + (rx - lx) * t, ly + (ry - ly) * t);
  const dx = rx - lx;
  const dy = ry - ly;
  const k = 1 / (Math.hypot(dx, dy) || 1);
  return { p, dir: point(dx * k, dy * k) };
}

export interface Station {
  t: number;
  s: number;
  p: Point;
  dir: Point;
}

// Subdivide by the control polygon, not the chord, so tight turns get sampled too.
export function stations(curve: Curve, maxStep = 2): Station[] {
  const start = frame(curve, 0);
  const rows: Station[] = [{ t: 0, s: 0, p: start.p, dir: start.dir }];
  // The piece's control points come as scalars and are halved as split(piece, 0.5) would, so
  // the deep subdivision builds no curves.
  function walk(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    dx: number,
    dy: number,
    a: number,
    b: number,
    depth: number,
  ): void {
    if (
      depth < 14 &&
      Math.hypot(bx - ax, by - ay) + Math.hypot(cx - bx, cy - by) + Math.hypot(dx - cx, dy - cy) >
        maxStep
    ) {
      const abx = ax + (bx - ax) * 0.5;
      const aby = ay + (by - ay) * 0.5;
      const bcx = bx + (cx - bx) * 0.5;
      const bcy = by + (cy - by) * 0.5;
      const cdx = cx + (dx - cx) * 0.5;
      const cdy = cy + (dy - cy) * 0.5;
      const lx = abx + (bcx - abx) * 0.5;
      const ly = aby + (bcy - aby) * 0.5;
      const rx = bcx + (cdx - bcx) * 0.5;
      const ry = bcy + (cdy - bcy) * 0.5;
      const mx = lx + (rx - lx) * 0.5;
      const my = ly + (ry - ly) * 0.5;
      walk(ax, ay, abx, aby, lx, ly, mx, my, a, (a + b) / 2, depth + 1);
      walk(mx, my, rx, ry, cdx, cdy, dx, dy, (a + b) / 2, b, depth + 1);
    } else {
      const { p, dir } = frame(curve, b);
      const previous = required(rows[rows.length - 1]);
      rows.push({
        t: b,
        s: previous.s + Math.hypot(p.x - previous.p.x, p.y - previous.p.y),
        p,
        dir,
      });
    }
  }
  const [a, b, c, d] = curve;
  walk(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y, 0, 1, 0);
  return rows;
}

export function hasBendRadius([a, b, c, d]: Curve, radius: number): boolean {
  const ab = sub(b, a);
  const bc = sub(c, b);
  const cd = sub(d, c);
  for (let i = 0; i <= 64; i++) {
    const t = i / 64;
    const u = mix(mix(ab, bc, t), mix(bc, cd, t), t);
    const v = mix(sub(bc, ab), sub(cd, bc), t);
    const speed = length(u);
    if (speed < 1e-6 || 3 * speed ** 3 < 2 * radius * Math.abs(cross(u, v))) {
      return false;
    }
  }
  return true;
}

export function atDistance(curve: Curve, rows: Station[], s: number): Station {
  let a = 0;
  let b = rows.length - 1;
  while (b - a > 1) {
    const mid = (a + b) >> 1;
    if (required(rows[mid]).s < s) {
      a = mid;
    } else {
      b = mid;
    }
  }
  const before = required(rows[a]);
  const after = required(rows[b]);
  const t =
    before.t +
    (after.t - before.t) * Math.max(0, Math.min(1, (s - before.s) / (after.s - before.s || 1)));
  const { p, dir } = frame(curve, t);
  return { s, t, p, dir };
}

export function nearest(rows: Station[], p: Point): { t: number; distance: number } {
  let best = { t: 0, distance: Infinity };
  for (let i = 1; i < rows.length; i++) {
    const a = required(rows[i - 1]);
    const b = required(rows[i]);
    const ab = sub(b.p, a.p);
    const f = Math.max(0, Math.min(1, dot(sub(p, a.p), ab) / (dot(ab, ab) || 1)));
    const distance = length(sub(p, mix(a.p, b.p, f)));
    if (distance < best.distance) {
      best = { t: a.t + f * (b.t - a.t), distance };
    }
  }
  return best;
}

const epsilon = 1e-5;
// Strictly either side of zero, by more than the tolerance.
const opposite = (u: number, v: number): boolean =>
  (u > epsilon && v < -epsilon) || (v > epsilon && u < -epsilon);

// Segments ab and cd cross at a point inside both.
function crosses(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const abx = bx - ax;
  const aby = by - ay;
  const cdx = dx - cx;
  const cdy = dy - cy;
  return (
    opposite(abx * (cy - ay) - aby * (cx - ax), abx * (dy - ay) - aby * (dx - ax)) &&
    opposite(cdx * (ay - cy) - cdy * (ax - cx), cdx * (by - cy) - cdy * (bx - cx))
  );
}

type Bounds = readonly [number, number, number, number];
const meets = (a: Bounds, b: Bounds): boolean =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const boundsOf = (poly: Point[]): Bounds => {
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let bottom = -Infinity;
  for (const { x, y } of poly) {
    l = Math.min(l, x);
    t = Math.min(t, y);
    r = Math.max(r, x);
    bottom = Math.max(bottom, y);
  }
  return [l, t, r, bottom];
};

// The box round each edge of a polygon, from vertex i to the next, as [left, top, right, bottom]
// in four entries from 4i.
function edgeBounds(poly: Point[]): Float64Array {
  const n = poly.length;
  const boxes = new Float64Array(4 * n);
  for (let i = 0; i < n; i++) {
    const a = required(poly[i]);
    const b = required(poly[(i + 1) % n]);
    boxes[4 * i] = Math.min(a.x, b.x);
    boxes[4 * i + 1] = Math.min(a.y, b.y);
    boxes[4 * i + 2] = Math.max(a.x, b.x);
    boxes[4 * i + 3] = Math.max(a.y, b.y);
  }
  return boxes;
}

// The edge boxes of the polygon simple() is looking at, kept to be filled again.
let edgeBoxes = new Float64Array(256);

// Whether no two edges of the polygon cross. A small polygon compares every pair of edges whose
// boxes meet; a larger one sweeps them along its longer side, so only edges whose boxes overlap
// there get compared: a long street running north to south has every edge at much the same x.
export function simple(poly: Point[]): boolean {
  const n = poly.length;
  if (edgeBoxes.length < 4 * n) edgeBoxes = new Float64Array(8 * n);
  const boxes = edgeBoxes;
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = required(poly[i]);
    const b = required(poly[i + 1 === n ? 0 : i + 1]);
    boxes[4 * i] = Math.min(a.x, b.x);
    boxes[4 * i + 1] = Math.min(a.y, b.y);
    boxes[4 * i + 2] = Math.max(a.x, b.x);
    boxes[4 * i + 3] = Math.max(a.y, b.y);
    l = Math.min(l, a.x);
    t = Math.min(t, a.y);
    r = Math.max(r, a.x);
    bottom = Math.max(bottom, a.y);
  }
  // Edges i and j, i < j, that aren't neighbours, cross.
  const cross = (i: number, j: number): boolean => {
    if (j - i < 2 || (i === 0 && j === n - 1)) return false;
    if (!(
      (boxes[4 * i] ?? 0) <= (boxes[4 * j + 2] ?? 0) &&
      (boxes[4 * j] ?? 0) <= (boxes[4 * i + 2] ?? 0) &&
      (boxes[4 * i + 1] ?? 0) <= (boxes[4 * j + 3] ?? 0) &&
      (boxes[4 * j + 1] ?? 0) <= (boxes[4 * i + 3] ?? 0)
    )) {
      return false;
    }
    const a = required(poly[i]);
    const b = required(poly[i + 1]);
    const c = required(poly[j]);
    const d = required(poly[j + 1 === n ? 0 : j + 1]);
    return crosses(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y);
  };
  if (n <= 48) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (cross(i, j)) return false;
      }
    }
    return true;
  }
  const o = r - l >= bottom - t ? 0 : 1;
  const order: number[] = [];
  for (let i = 0; i < n; i++) order.push(i);
  order.sort((i, j) => (boxes[4 * i + o] ?? 0) - (boxes[4 * j + o] ?? 0));
  for (let k = 0; k < n; k++) {
    const i = order[k] ?? 0;
    const end = boxes[4 * i + o + 2] ?? 0;
    for (let m = k + 1; m < n; m++) {
      const j = order[m] ?? 0;
      if ((boxes[4 * j + o] ?? 0) > end) break;
      if (i < j ? cross(i, j) : cross(j, i)) return false;
    }
  }
  return true;
}

function insideAt(px: number, py: number, poly: Point[]): boolean {
  let hit = false;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const u = required(poly[i]);
    const v = required(poly[(i + 1) % n]);
    const ux = px - u.x;
    const uy = py - u.y;
    if (
      Math.abs((v.x - u.x) * uy - (v.y - u.y) * ux) < epsilon &&
      ux * (px - v.x) + uy * (py - v.y) <= epsilon
    ) {
      return false;
    }
    if (u.y > py !== v.y > py && px < u.x + ((v.x - u.x) * (py - u.y)) / (v.y - u.y)) {
      hit = !hit;
    }
  }
  return hit;
}

export function inside(p: Point, poly: Point[]): boolean {
  return insideAt(p.x, p.y, poly);
}

export function overlaps(a: Point[], b: Point[]): boolean {
  const boxA = boundsOf(a);
  const boxB = boundsOf(b);
  if (!meets(boxA, boxB)) return false;
  const [bl, bt, br, bb] = boxB;
  const nearB = (x: number, y: number): boolean => x >= bl && x <= br && y >= bt && y <= bb;
  const edgesB = edgeBounds(b);
  const na = a.length;
  const nb = b.length;
  for (let i = 0; i < na; i++) {
    const p = required(a[i]);
    const q = required(a[(i + 1) % na]);
    const l = Math.min(p.x, q.x);
    const t = Math.min(p.y, q.y);
    const r = Math.max(p.x, q.x);
    const bottom = Math.max(p.y, q.y);
    if (!(l <= br && bl <= r && t <= bb && bt <= bottom)) continue;
    const mx = p.x + (q.x - p.x) * 0.5;
    const my = p.y + (q.y - p.y) * 0.5;
    if ((nearB(p.x, p.y) && insideAt(p.x, p.y, b)) || (nearB(mx, my) && insideAt(mx, my, b))) {
      return true;
    }
    for (let j = 0; j < nb; j++) {
      if (!(
        l <= (edgesB[4 * j + 2] ?? 0) &&
        (edgesB[4 * j] ?? 0) <= r &&
        t <= (edgesB[4 * j + 3] ?? 0) &&
        (edgesB[4 * j + 1] ?? 0) <= bottom
      )) {
        continue;
      }
      const u = required(b[j]);
      const v = required(b[(j + 1) % nb]);
      if (crosses(p.x, p.y, q.x, q.y, u.x, u.y, v.x, v.y)) return true;
    }
  }
  const [al, at, ar, ab] = boxA;
  const nearA = (x: number, y: number): boolean => x >= al && x <= ar && y >= at && y <= ab;
  for (let i = 0; i < nb; i++) {
    const p = required(b[i]);
    if (!nearA(p.x, p.y)) continue;
    const q = required(b[(i + 1) % nb]);
    const mx = p.x + (q.x - p.x) * 0.5;
    const my = p.y + (q.y - p.y) * 0.5;
    if (insideAt(p.x, p.y, a) || (nearA(mx, my) && insideAt(mx, my, a))) return true;
  }
  return false;
}

export function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) {
    throw new Error('Missing road editor data.');
  }
  return value;
}

// Splits a polyline into dashes measured along it, so a dash carries on around a corner.
export function dashes(points: Point[], dash: number, gap: number, offset: number): Point[][] {
  const period = dash + gap;
  if (dash <= 0 || gap <= 0) return [points];
  const out: Point[][] = [];
  let current: Point[] | undefined;
  let phase = ((offset % period) + period) % period;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a === undefined || b === undefined) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const at = (d: number): Point => {
      const t = length === 0 ? 0 : d / length;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    };
    let pos = 0;
    while (pos < length) {
      const on = phase < dash;
      const step = Math.min((on ? dash : period) - phase, length - pos);
      if (on) {
        current ??= [at(pos)];
        current.push(at(pos + step));
      }
      pos += step;
      phase += step;
      if (on && phase >= dash && current !== undefined) {
        out.push(current);
        current = undefined;
      }
      if (phase >= period) phase -= period;
    }
  }
  if (current !== undefined && current.length > 1) out.push(current);
  return out;
}
