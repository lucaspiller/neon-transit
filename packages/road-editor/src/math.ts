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
export const unit = (a: Point): Point => mul(a, 1 / (length(a) || 1));
export const normal = (a: Point): Point => point(-a.y, a.x);
export const mix = (a: Point, b: Point, t: number): Point => add(a, mul(sub(b, a), t));
export const offset = (p: Point, direction: Point, width: number): Point =>
  add(p, mul(normal(direction), width));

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

export function frame(curve: Curve, t: number): { p: Point; dir: Point } {
  const [left, right] = split(curve, t);
  return { p: left[3], dir: unit(sub(right[1], left[2])) };
}

export interface Station {
  t: number;
  s: number;
  p: Point;
  dir: Point;
}

// Subdivide by the control polygon, not the chord, so tight turns get sampled too.
export function stations(curve: Curve, maxStep = 2): Station[] {
  const rows: Station[] = [{ t: 0, s: 0, ...frame(curve, 0) }];
  function walk(piece: Curve, a: number, b: number, depth: number): void {
    if (
      depth < 14 &&
      length(sub(piece[1], piece[0])) +
        length(sub(piece[2], piece[1])) +
        length(sub(piece[3], piece[2])) >
        maxStep
    ) {
      const [left, right] = split(piece, 0.5);
      walk(left, a, (a + b) / 2, depth + 1);
      walk(right, (a + b) / 2, b, depth + 1);
    } else {
      const f = frame(curve, b);
      const previous = required(rows[rows.length - 1]);
      rows.push({ t: b, s: previous.s + length(sub(f.p, previous.p)), ...f });
    }
  }
  walk(curve, 0, 1, 0);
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
  return { s, t, ...frame(curve, t) };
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
function crosses(a: Point, b: Point, c: Point, d: Point): boolean {
  const ab = sub(b, a);
  const cd = sub(d, c);
  const opposite = (u: number, v: number): boolean =>
    (u > epsilon && v < -epsilon) || (v > epsilon && u < -epsilon);
  return (
    opposite(cross(ab, sub(c, a)), cross(ab, sub(d, a))) &&
    opposite(cross(cd, sub(a, c)), cross(cd, sub(b, c)))
  );
}

type Bounds = readonly [number, number, number, number];
const edgeBounds = (poly: Point[]): Bounds[] =>
  poly.map((a, i) => {
    const b = required(poly[(i + 1) % poly.length]);
    return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
  });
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

// Sweeps the edges left to right, so only edges whose boxes overlap get compared.
export function simple(poly: Point[]): boolean {
  const n = poly.length;
  const boxes = edgeBounds(poly);
  const order = boxes
    .map((_, i) => i)
    .sort((i, j) => required(boxes[i])[0] - required(boxes[j])[0]);
  for (let k = 0; k < n; k++) {
    const i = required(order[k]);
    const box = required(boxes[i]);
    for (let m = k + 1; m < n; m++) {
      const j = required(order[m]);
      const other = required(boxes[j]);
      if (other[0] > box[2]) break;
      const [lo, hi] = i < j ? [i, j] : [j, i];
      if (hi - lo < 2 || (lo === 0 && hi === n - 1) || !meets(box, other)) continue;
      if (
        crosses(
          required(poly[lo]),
          required(poly[(lo + 1) % n]),
          required(poly[hi]),
          required(poly[(hi + 1) % n]),
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

export function inside(p: Point, poly: Point[]): boolean {
  let hit = false;
  for (let i = 0; i < poly.length; i++) {
    const u = required(poly[i]);
    const v = required(poly[(i + 1) % poly.length]);
    const uv = sub(v, u);
    if (Math.abs(cross(uv, sub(p, u))) < epsilon && dot(sub(p, u), sub(p, v)) <= epsilon) {
      return false;
    }
    if (u.y > p.y !== v.y > p.y && p.x < u.x + ((v.x - u.x) * (p.y - u.y)) / (v.y - u.y)) {
      hit = !hit;
    }
  }
  return hit;
}

export function overlaps(a: Point[], b: Point[]): boolean {
  const boxA = boundsOf(a);
  const boxB = boundsOf(b);
  if (!meets(boxA, boxB)) return false;
  const near = (p: Point, box: Bounds): boolean =>
    p.x >= box[0] && p.x <= box[2] && p.y >= box[1] && p.y <= box[3];
  const edgesB = edgeBounds(b);
  return (
    a.some((p, i) => {
      const q = required(a[(i + 1) % a.length]);
      const mid = mix(p, q, 0.5);
      const edge: Bounds = [
        Math.min(p.x, q.x),
        Math.min(p.y, q.y),
        Math.max(p.x, q.x),
        Math.max(p.y, q.y),
      ];
      if (!meets(edge, boxB)) return false;
      return (
        (near(p, boxB) && inside(p, b)) ||
        (near(mid, boxB) && inside(mid, b)) ||
        b.some(
          (u, j) =>
            meets(edge, required(edgesB[j])) && crosses(p, q, u, required(b[(j + 1) % b.length])),
        )
      );
    }) ||
    b.some((p, i) => {
      if (!near(p, boxA)) return false;
      const mid = mix(p, required(b[(i + 1) % b.length]), 0.5);
      return inside(p, a) || (near(mid, boxA) && inside(mid, a));
    })
  );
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
