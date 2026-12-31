import { CONNECTOR_STEP } from './lanes.ts';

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
  let inside = false;
  const { xs, ys } = q;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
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
