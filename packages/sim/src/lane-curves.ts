import { CONNECTOR_STEP } from './lanes.ts';
import { WAITING_CAR } from './lane-shared.ts';
import type { LanePlace } from './lane-shared.ts';
import { lerp } from './lane-route.ts';

export interface Asphalt {
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/** Whether (px, py) is inside ring q (even-odd). */
/** Whether a point is inside the box `length` by `width` metres either side of a spot, facing its way. */
export function inBox(
  at: { x: number; y: number; dx: number; dy: number },
  length: number,
  width: number,
  px: number,
  py: number,
): boolean {
  const ex = px - at.x;
  const ey = py - at.y;
  return Math.abs(ex * at.dx + ey * at.dy) <= length && Math.abs(ey * at.dx - ex * at.dy) <= width;
}

export function inRing(q: Asphalt, px: number, py: number): boolean {
  if (px < q.minX || px > q.maxX || py < q.minY || py > q.maxY) {
    return false;
  }
  // Only the edges spanning py's band can cross its row (even-odd doesn't care in what order).
  const bands = bandsOf(q);
  const count = bands.start.length - 1;
  const band = Math.min(count - 1, Math.floor((py - q.minY) * bands.scale));
  let inside = false;
  const { xs, ys } = q;
  const last = xs.length - 1;
  for (let k = bands.start[band] ?? 0, end = bands.start[band + 1] ?? 0; k < end; k++) {
    const i = bands.edge[k] ?? 0;
    const j = i === 0 ? last : i - 1;
    const yi = ys[i] ?? 0;
    const yj = ys[j] ?? 0;
    if (yi > py !== yj > py) {
      const xi = xs[i] ?? 0;
      const xj = xs[j] ?? 0;
      if (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/** A ring's edges (by the index of their second end) in bands across y, about RING_BAND edges to a band. */
interface Bands {
  readonly start: Int32Array;
  readonly edge: Int32Array;
  /** Bands per metre of y. */
  readonly scale: number;
}

const RING_BAND = 8;
const ringBands = new WeakMap<Asphalt, Bands>();

function bandsOf(q: Asphalt): Bands {
  const known = ringBands.get(q);
  if (known !== undefined) {
    return known;
  }
  const { ys } = q;
  const n = ys.length;
  const count = Math.max(1, Math.ceil(n / RING_BAND));
  const height = q.maxY - q.minY;
  const scale = height > 0 ? count / height : 0;
  const bandAt = (y: number): number =>
    Math.min(count - 1, Math.max(0, Math.floor((y - q.minY) * scale)));
  const start = new Int32Array(count + 1);
  const span = (i: number): [number, number] => {
    const yi = ys[i] ?? 0;
    const yj = ys[i === 0 ? n - 1 : i - 1] ?? 0;
    return [bandAt(Math.min(yi, yj)), bandAt(Math.max(yi, yj))];
  };
  for (let i = 0; i < n; i++) {
    const [lo, hi] = span(i);
    for (let b = lo; b <= hi; b++) {
      start[b + 1] = (start[b + 1] ?? 0) + 1;
    }
  }
  for (let b = 0; b < count; b++) {
    start[b + 1] = (start[b + 1] ?? 0) + (start[b] ?? 0);
  }
  const fill = start.slice(0, count);
  const edge = new Int32Array(start[count] ?? 0);
  for (let i = 0; i < n; i++) {
    const [lo, hi] = span(i);
    for (let b = lo; b <= hi; b++) {
      edge[fill[b] ?? 0] = i;
      fill[b] = (fill[b] ?? 0) + 1;
    }
  }
  const bands = { start, edge, scale };
  ringBands.set(q, bands);
  return bands;
}

/** A straight piece, f from 0 to 1. */
export function line(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): (f: number) => [number, number] {
  return (f) => [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
}

/** A cubic Bézier piece, f from 0 to 1. */
export function cubic(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): (f: number) => [number, number] {
  return (f) => {
    const v = 1 - f;
    return [
      v * v * v * x0 + 3 * v * v * f * x1 + 3 * v * f * f * x2 + f * f * f * x3,
      v * v * v * y0 + 3 * v * v * f * y1 + 3 * v * f * f * y2 + f * f * f * y3,
    ];
  };
}

/** Pieces joined end to end, sampled about every CONNECTOR_STEP metres (each piece's length guessed from a coarse pass). */
export function sampled(pieces: readonly ((f: number) => [number, number])[]): {
  x: Float64Array;
  y: Float64Array;
  s: Float64Array;
} {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const piece of pieces) {
    let rough = 0;
    let [px, py] = piece(0);
    for (let k = 1; k <= 8; k++) {
      const [qx, qy] = piece(k / 8);
      rough += Math.hypot(qx - px, qy - py);
      px = qx;
      py = qy;
    }
    if (rough < 1e-6) {
      continue;
    }
    const steps = Math.max(2, Math.ceil(rough / CONNECTOR_STEP));
    for (let k = xs.length === 0 ? 0 : 1; k <= steps; k++) {
      const [qx, qy] = piece(k / steps);
      xs.push(qx);
      ys.push(qy);
    }
  }
  if (xs.length === 0) {
    const [qx, qy] = pieces[0]?.(0) ?? [0, 0];
    xs.push(qx, qx);
    ys.push(qy, qy);
  }
  const s = new Float64Array(xs.length);
  for (let i = 1; i < xs.length; i++) {
    s[i] =
      (s[i - 1] ?? 0) +
      Math.hypot((xs[i] ?? 0) - (xs[i - 1] ?? 0), (ys[i] ?? 0) - (ys[i - 1] ?? 0));
  }
  return { x: Float64Array.from(xs), y: Float64Array.from(ys), s };
}

/** A box's corners, as multiples of its half length and half width. */
const CORNERS = [
  [1, 1],
  [1, -1],
  [-1, -1],
  [-1, 1],
] as const;
/** The body that must stay on the asphalt through a turn, metres: a bus's half length and width, and half its wheelbase. */
export const TURN_BUS = { length: 6, width: 1.25, axles: 3 } as const;

/**
 * Metres of a sampled path from a to b along which a bus on it (TURN_BUS,
 * standing on its axles as place puts it) is off the asphalt (`near`, when
 * there is any: `asphalt`) or touching a car `waiting` at a stop line, by
 * the share of its body that is. Once `enough` it stops counting (it only adds up).
 */
export function offRoad(
  path: { x: Float64Array; y: Float64Array; s: Float64Array },
  a: LanePlace,
  b: LanePlace,
  near: readonly Asphalt[],
  waiting: readonly LanePlace[],
  asphalt: boolean,
  enough = Infinity,
): number {
  const { x, y, s } = path;
  const last = s.length - 1;
  const total = s[last] ?? 0;
  // A point `u` metres along the path, on along the lanes either side of it, into atX, atY.
  let k = 0;
  let atX = 0;
  let atY = 0;
  const at = (u: number): void => {
    if (u <= 0) {
      atX = a.x + a.dx * u;
      atY = a.y + a.dy * u;
      return;
    }
    if (u >= total) {
      atX = b.x + b.dx * (u - total);
      atY = b.y + b.dy * (u - total);
      return;
    }
    while (k > 0 && (s[k] ?? 0) > u) {
      k--;
    }
    while (k < last - 1 && (s[k + 1] ?? 0) < u) {
      k++;
    }
    const s0 = s[k] ?? 0;
    const f = (u - s0) / Math.max((s[k + 1] ?? 0) - s0, 1e-9);
    atX = lerp(x[k] ?? 0, x[k + 1] ?? 0, f);
    atY = lerp(y[k] ?? 0, y[k + 1] ?? 0, f);
  };
  // The ring the last point was in: the next is most likely in it too.
  let hit = 0;
  const onAsphalt = (px: number, py: number): boolean => {
    if (inRing(near[hit] ?? EMPTY_RING, px, py)) {
      return true;
    }
    for (let r = 0; r < near.length; r++) {
      if (r !== hit && inRing(near[r] ?? EMPTY_RING, px, py)) {
        hit = r;
        return true;
      }
    }
    return false;
  };
  const { length, width, axles } = TURN_BUS;
  let off = 0;
  for (let i = 1; i <= last; i++) {
    const u = s[i] ?? 0;
    at(u + axles);
    const fx = atX;
    const fy = atY;
    at(u - axles);
    const bx = atX;
    const by = atY;
    const n = Math.hypot(fx - bx, fy - by) || 1;
    const dx = (fx - bx) / n;
    const dy = (fy - by) / n;
    const cx = (fx + bx) / 2;
    const cy = (fy + by) / 2;
    const step = u - (s[i - 1] ?? 0);
    if (off >= enough) {
      return off;
    }
    // Its corners and points along its sides, which a kerb's corner can poke into.
    for (let l = -length; l <= length; l += length / 2) {
      for (let side = 0; side < 2; side++) {
        const w = side === 0 ? width : -width;
        const px = cx + dx * l - dy * w;
        const py = cy + dy * l + dx * w;
        if (asphalt && !onAsphalt(px, py)) {
          off += step / 10;
        }
        for (const car of waiting) {
          if (inBox(car, WAITING_CAR.length, WAITING_CAR.width, px, py)) {
            off += step / 10;
            break;
          }
        }
      }
    }
    // And a waiting car's corners, which can poke into its side.
    for (const car of waiting) {
      for (const [l, w] of CORNERS) {
        const px = car.x + car.dx * l * WAITING_CAR.length - car.dy * w * WAITING_CAR.width;
        const py = car.y + car.dy * l * WAITING_CAR.length + car.dx * w * WAITING_CAR.width;
        if (inBox({ x: cx, y: cy, dx, dy }, length, width, px, py)) {
          off += step / 10;
        }
      }
    }
  }
  return off;
}

const EMPTY_RING: Asphalt = {
  xs: new Float64Array(0),
  ys: new Float64Array(0),
  minX: Infinity,
  maxX: -Infinity,
  minY: Infinity,
  maxY: -Infinity,
};
