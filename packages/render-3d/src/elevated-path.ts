/**
 * A smooth centreline for the elevated line, measured by distance along it.
 * City space, z up, metres. Pure maths, so tests can check the train and
 * the station without a renderer.
 */

export type XY = readonly [number, number];

export interface PathPoint {
  readonly x: number;
  readonly y: number;
  /** Unit direction of travel. */
  readonly dx: number;
  readonly dy: number;
}

/** Metres between samples of the smoothed line. */
const STEP = 0.5;

export class Centreline {
  /** Samples every STEP metres or so, with the distance at each. */
  private readonly xs: number[] = [];
  private readonly ys: number[] = [];
  private readonly ss: number[] = [];

  /**
   * Smooths `points` with a centripetal Catmull-Rom spline through every
   * point, so the line passes exactly where the caller put it.
   */
  constructor(points: readonly XY[]) {
    if (points.length < 2) {
      throw new Error('a centreline needs 2 points');
    }
    const at = (i: number): XY => points[Math.max(0, Math.min(points.length - 1, i))] ?? [0, 0];
    let s = 0;
    let px: number | undefined;
    let py = 0;
    const push = (x: number, y: number): void => {
      if (px !== undefined) {
        s += Math.hypot(x - px, y - py);
      }
      this.xs.push(x);
      this.ys.push(y);
      this.ss.push(s);
      px = x;
      py = y;
    };
    for (let i = 0; i + 1 < points.length; i++) {
      const p0 = i === 0 ? mirror(at(1), at(0)) : at(i - 1);
      const p1 = at(i);
      const p2 = at(i + 1);
      const p3 = i + 2 >= points.length ? mirror(at(i), at(i + 1)) : at(i + 2);
      const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / STEP));
      for (let k = i === 0 ? 0 : 1; k <= n; k++) {
        const [x, y] = catmullRom(p0, p1, p2, p3, k / n);
        push(x, y);
      }
    }
  }

  get length(): number {
    return this.ss[this.ss.length - 1] ?? 0;
  }

  /** The point `s` metres along, clamped to the ends. */
  at(s: number): PathPoint {
    const ss = this.ss;
    const clamped = Math.max(0, Math.min(this.length, s));
    let lo = 0;
    let hi = ss.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((ss[mid] ?? 0) <= clamped) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const s0 = ss[lo] ?? 0;
    const s1 = ss[hi] ?? 0;
    const t = s1 > s0 ? (clamped - s0) / (s1 - s0) : 0;
    const x0 = this.xs[lo] ?? 0;
    const y0 = this.ys[lo] ?? 0;
    const x1 = this.xs[hi] ?? 0;
    const y1 = this.ys[hi] ?? 0;
    const l = Math.hypot(x1 - x0, y1 - y0) || 1;
    return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, dx: (x1 - x0) / l, dy: (y1 - y0) / l };
  }

  /** The point `s` along, moved `offset` metres to the left of travel. */
  side(s: number, offset: number): XY {
    const p = this.at(s);
    return [p.x - p.dy * offset, p.y + p.dx * offset];
  }

  /** Distance along the line of the sample nearest (x, y). */
  nearest(x: number, y: number): number {
    let best = Infinity;
    let bestS = 0;
    for (let i = 0; i < this.xs.length; i++) {
      const d = ((this.xs[i] ?? 0) - x) ** 2 + ((this.ys[i] ?? 0) - y) ** 2;
      if (d < best) {
        best = d;
        bestS = this.ss[i] ?? 0;
      }
    }
    return bestS;
  }

  /** Turn per metre at `s`, radians: 0 on the straight. */
  curvature(s: number, span = 4): number {
    const a = this.at(s - span);
    const b = this.at(s + span);
    const turn = Math.atan2(a.dx * b.dy - a.dy * b.dx, a.dx * b.dx + a.dy * b.dy);
    return turn / (2 * span);
  }
}

function mirror(about: XY, p: XY): XY {
  return [2 * p[0] - about[0], 2 * p[1] - about[1]];
}

/** Centripetal Catmull-Rom between p1 and p2, t from 0 to 1. */
function catmullRom(p0: XY, p1: XY, p2: XY, p3: XY, t: number): XY {
  const knot = (a: XY, b: XY): number =>
    Math.max(1e-4, Math.hypot(b[0] - a[0], b[1] - a[1]) ** 0.5);
  const t0 = 0;
  const t1 = t0 + knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  const u = t1 + (t2 - t1) * t;
  const lerp = (a: XY, b: XY, ta: number, tb: number): XY => {
    const k = (u - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  };
  const a1 = lerp(p0, p1, t0, t1);
  const a2 = lerp(p1, p2, t1, t2);
  const a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, t0, t2);
  const b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
}

/** Where a train is: the distance its front has run along the line, and which way it faces. */
export interface TrainState {
  /** Metres along the line of the train's leading end. */
  readonly front: number;
  /** 1 runs toward the line's end, -1 toward its start. */
  readonly direction: 1 | -1;
  /** False between runs, when it is off the line. */
  readonly shown: boolean;
}

export interface Timetable {
  /** Line length, metres. */
  readonly length: number;
  /** Metres along the line of the platform's middle. */
  readonly stop: number;
  /** Train length, metres. */
  readonly train: number;
  /** Cruising speed, m/s. */
  readonly speed: number;
  /** Braking and starting, m/s². */
  readonly accel: number;
  /** Seconds standing at the platform. */
  readonly dwell: number;
  /** Seconds from one train to the next. */
  readonly headway: number;
  /** 1 runs from the start to the end, -1 back. */
  readonly direction: 1 | -1;
  /** Seconds added to the clock, so 2 trains don't meet in the station. */
  readonly offset?: number;
}

/**
 * Distance travelled `t` seconds after starting toward a stop `d` metres
 * off: cruise in, brake to the stop, wait, then start off again and cruise.
 */
function runDistance(t: number, d: number, tt: Timetable): number {
  const v = tt.speed;
  const a = tt.accel;
  const brake = (v * v) / (2 * a);
  const tBrake = v / a;
  const cruise = Math.max(0, d - brake);
  const tCruise = cruise / v;
  if (t < tCruise) {
    return t * v;
  }
  if (t < tCruise + tBrake) {
    const u = t - tCruise;
    return cruise + v * u - 0.5 * a * u * u;
  }
  if (t < tCruise + tBrake + tt.dwell) {
    return d;
  }
  const u = t - tCruise - tBrake - tt.dwell;
  if (u < tBrake) {
    return d + 0.5 * a * u * u;
  }
  return d + brake + (u - tBrake) * v;
}

/**
 * Where a train on this timetable is at `seconds`: deterministic in the
 * clock alone, so a still at a fixed time is the same every run.
 */
export function trainAt(seconds: number, tt: Timetable): TrainState {
  const local = (((seconds + (tt.offset ?? 0)) % tt.headway) + tt.headway) % tt.headway;
  // The train's front starts at the line's beginning (seen in its own direction) and stops
  // with its middle at the platform's middle.
  const stopAlong = tt.direction === 1 ? tt.stop : tt.length - tt.stop;
  const d = stopAlong + tt.train / 2;
  const run = runDistance(local, d, tt);
  const travelled = Math.min(run, tt.length + tt.train);
  const front = tt.direction === 1 ? travelled : tt.length - travelled;
  return { front, direction: tt.direction, shown: run < tt.length + tt.train };
}

/** Seconds into a headway when the train first stands at the platform. */
export function arrivalTime(tt: Timetable): number {
  const stopAlong = tt.direction === 1 ? tt.stop : tt.length - tt.stop;
  const d = stopAlong + tt.train / 2;
  const brake = (tt.speed * tt.speed) / (2 * tt.accel);
  return Math.max(0, d - brake) / tt.speed + tt.speed / tt.accel - (tt.offset ?? 0);
}
