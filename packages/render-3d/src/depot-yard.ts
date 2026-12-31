/**
 * A depot's yard: what's left of its lots round the shed. Worn concrete,
 * cut open where the access road runs; along the street a low brick wall
 * with steel railings, gate piers with lamps either side of the road and a
 * gatehouse with a lit window just inside; and tall floodlight masts, whose
 * light the city bakes into its light map with the street lamps'. Pure, like
 * the shed: only triangles and lights.
 */
import type { LightSpec, Vec3 } from '@neon-transit/assets';
import { srgb } from '@neon-transit/assets';
import type { ShedParts } from './depot-shed.ts';
import { BRICK, PALE, Pen, STEEL, WINDOW } from './depot-shed.ts';

/** How high the concrete lies over the ground: over the terrain's mesh, under nothing else. */
const CONCRETE_LIFT = 0.15;
/** The concrete is cut into triangles no longer than this, so it follows the ground. */
const CONCRETE_CELL = 6;
/** Far off, coarser: just fine enough that the shed's footprint can be left out. */
const FAR_CELL = 12;
const WALL_HEIGHT = 0.9;
const RAILING = 1.1;
/** Room left either side of the access road for the gate, metres past its kerbs. */
const GATE_ROOM = 1.2;
const MAST_HEIGHT = 13;
/** Masts stand at least this far apart. */
const MAST_SPACING = 20;

const CONCRETE = srgb(0x57534c);
const FLOOD: Vec3 = srgb(0xffd8a8);
const LAMP: Vec3 = [1.4, 1.0, 0.55];

type Point = readonly [number, number];

export interface YardInput {
  /** Each of the depot's lots, as its corners. */
  readonly lots: readonly (readonly Point[])[];
  /** Their outline (lotsOutline): segments ax, ay, bx, by. */
  readonly outline: readonly (readonly [number, number, number, number])[];
  /** Where the access road meets the street, and its unit direction in towards the shed. */
  readonly gate: Point;
  readonly road: Point;
  /** Half the access road's width, kerb to kerb. */
  readonly roadHalf: number;
  /** The shed: its centre, unit direction back to front, half its length and width. */
  readonly shed: {
    readonly x: number;
    readonly y: number;
    readonly ux: number;
    readonly uy: number;
    readonly halfLength: number;
    readonly halfWidth: number;
  };
  readonly ground: (x: number, y: number) => number;
}

/** The yard's triangles in the shed's two levels of detail, and the lights it casts. */
export function buildYard(input: YardInput, near: ShedParts, far: ShedParts): LightSpec[] {
  const lights: LightSpec[] = [];
  const { gate, road, roadHalf, ground } = input;
  const [rx, ry] = road;
  // Across the road, to its left.
  const [nx, ny] = [-ry, rx];
  const across = (x: number, y: number): number => (x - gate[0]) * nx + (y - gate[1]) * ny;
  const along = (x: number, y: number): number => (x - gate[0]) * rx + (y - gate[1]) * ry;
  const underShed = (x: number, y: number, margin: number): boolean => {
    const { shed } = input;
    const a = (x - shed.x) * shed.ux + (y - shed.y) * shed.uy;
    const c = -(x - shed.x) * shed.uy + (y - shed.y) * shed.ux;
    return Math.abs(a) < shed.halfLength + margin && Math.abs(c) < shed.halfWidth + margin;
  };
  const inLots = (x: number, y: number): boolean => input.lots.some((ring) => inside(ring, x, y));

  // Concrete over every lot, either side of the road, not under the shed.
  for (const ring of input.lots) {
    const ccw = area(ring) > 0 ? ring : [...ring].reverse();
    for (const sign of [1, -1]) {
      const piece = clip(ccw, (x, y) => sign * across(x, y) - roadHalf);
      concrete(near, piece, ground, CONCRETE_CELL, (x, y) => underShed(x, y, -0.3));
      concrete(far, piece, ground, FAR_CELL, (x, y) => underShed(x, y, -0.3));
    }
  }

  // The wall along the street: the outline's sides nearest it.
  const ends = input.outline.flatMap(([ax, ay, bx, by]) => [along(ax, ay), along(bx, by)]);
  const front = Math.min(...ends);
  const gateEnds: Point[] = [];
  for (const [ax, ay, bx, by] of input.outline) {
    if (along(ax, ay) > front + 1.5 || along(bx, by) > front + 1.5) {
      continue;
    }
    const length = Math.hypot(bx - ax, by - ay);
    const [dx, dy] = [(bx - ax) / length, (by - ay) / length];
    // Set in a little from the lot's edge, on the yard's side.
    const inward = -dy * rx + dx * ry > 0 ? 1 : -1;
    const [ox, oy] = [ax - dy * inward * 0.35, ay + dx * inward * 0.35];
    // Where it meets the road it stops: the gate.
    const t0 = (x: number): number => across(ox + dx * x, oy + dy * x);
    const rate = t0(1) - t0(0);
    const runs: [number, number][] = [];
    const gap = roadHalf + GATE_ROOM;
    if (Math.abs(rate) < 1e-6) {
      runs.push([0, length]);
    } else {
      const g0 = (-gap - t0(0)) / rate;
      const g1 = (gap - t0(0)) / rate;
      const [lo, hi] = [Math.min(g0, g1), Math.max(g0, g1)];
      runs.push([0, Math.min(length, lo)], [Math.max(0, hi), length]);
      for (const g of [lo, hi]) {
        if (g > 0 && g < length) {
          gateEnds.push([ox + dx * g, oy + dy * g]);
        }
      }
    }
    for (const [r0, r1] of runs) {
      const pieces = Math.ceil((r1 - r0) / 5);
      for (let i = 0; i < pieces; i++) {
        const s0 = r0 + ((r1 - r0) * i) / pieces;
        const s1 = r0 + ((r1 - r0) * (i + 1)) / pieces;
        wallPiece(near, [ox + dx * s0, oy + dy * s0], [dx, dy], s1 - s0, ground);
      }
    }
  }

  // The gate piers, a lamp on each.
  for (const [x, y] of gateEnds) {
    const z = ground(x, y);
    const pen = penAt(near.stone, x, y, rx, ry);
    pen.box(BRICK, -0.45, 0.45, -0.45, 0.45, z - 0.3, z + 2.6);
    pen.box(PALE, -0.55, 0.55, -0.55, 0.55, z + 2.6, z + 2.85);
    penAt(near.glow, x, y, rx, ry).box(LAMP, -0.18, 0.18, -0.18, 0.18, z + 2.85, z + 3.25);
    lights.push({ position: [x, y, z + 3.1], color: LAMP, intensity: 60, range: 8 });
  }

  // The gatehouse, beside the road just in from the wall, on whichever side has room.
  for (const side of [-1, 1]) {
    const [a0, a1] = [front + 1, front + 4.2];
    const [c0, c1] = side < 0 ? [-roadHalf - 5.2, -roadHalf - 2.2] : [roadHalf + 2.2, roadHalf + 5.2];
    const corners = [a0, a1].flatMap((a) =>
      [c0, c1].map((c) => [gate[0] + rx * a + nx * c, gate[1] + ry * a + ny * c] as const),
    );
    if (!corners.every(([x, y]) => inLots(x, y) && !underShed(x, y, 0.6))) {
      continue;
    }
    const z = Math.min(...corners.map(([x, y]) => ground(x, y)));
    const zTop = Math.max(...corners.map(([x, y]) => ground(x, y))) + 3;
    const stone = penAt(near.stone, gate[0], gate[1], rx, ry);
    stone.box(BRICK, a0, a1, c0, c1, z - 0.3, zTop);
    stone.box(PALE, a0 - 0.3, a1 + 0.3, c0 - 0.3, c1 + 0.3, zTop, zTop + 0.25);
    // Lit windows onto the road and onto the street.
    const glow = penAt(near.glow, gate[0], gate[1], rx, ry);
    const roadSide = side < 0 ? c1 : c0;
    const out = side < 0 ? 0.04 : -0.04;
    const sill = zTop - 2;
    if (side < 0) {
      glow.face(WINDOW, [a1 - 0.6, roadSide + out, sill], [-(a1 - a0 - 1.2), 0, 0], [0, 0, 1.1]);
    } else {
      glow.face(WINDOW, [a0 + 0.6, roadSide + out, sill], [a1 - a0 - 1.2, 0, 0], [0, 0, 1.1]);
    }
    glow.face(WINDOW, [a0 - 0.04, c1 - 0.6, sill], [0, -(c1 - c0 - 1.2), 0], [0, 0, 1.1]);
    const [wx, wy] = [gate[0] + rx * (a0 + a1) / 2 + nx * roadSide, gate[1] + ry * (a0 + a1) / 2 + ny * roadSide];
    lights.push({ position: [wx, wy, sill + 0.5], color: WINDOW, intensity: 40, range: 6 });
    break;
  }

  // Floodlight masts at the yard's corners, off the road and clear of the shed, far apart.
  const [mx, my] = centroid(input.lots.flat());
  const spots: Point[] = [];
  for (const [ax, ay, bx, by] of input.outline) {
    for (const [x, y] of [
      [ax, ay],
      [bx, by],
    ] as const) {
      const k = 2.5 / (Math.hypot(mx - x, my - y) || 1);
      const p: Point = [x + (mx - x) * k, y + (my - y) * k];
      if (!underShed(p[0], p[1], 1.5) && Math.abs(across(p[0], p[1])) > roadHalf + 2 && inLots(p[0], p[1])) {
        spots.push(p);
      }
    }
  }
  const masts: Point[] = [];
  const first = [...spots].sort((p, q) => along(p[0], p[1]) - along(q[0], q[1]))[0];
  if (first !== undefined) {
    masts.push(first);
  }
  while (masts.length < 3) {
    let best: Point | undefined;
    let bestGap = MAST_SPACING;
    for (const p of spots) {
      const gap = Math.min(...masts.map((m) => Math.hypot(m[0] - p[0], m[1] - p[1])));
      if (gap > bestGap) {
        [best, bestGap] = [p, gap];
      }
    }
    if (best === undefined) {
      break;
    }
    masts.push(best);
  }
  for (const [x, y] of masts) {
    const z = ground(x, y);
    // Facing in over the yard.
    const len = Math.hypot(mx - x, my - y) || 1;
    const [fx, fy] = [(mx - x) / len, (my - y) / len];
    const top = z + MAST_HEIGHT;
    const stone = penAt(near.stone, x, y, fx, fy);
    stone.box(STEEL, -0.18, 0.18, -0.18, 0.18, z - 0.3, top);
    stone.box(STEEL, 0.1, 0.7, -0.9, 0.9, top - 0.1, top + 0.3);
    const glow = penAt(near.glow, x, y, fx, fy);
    // The lamps' faces: down, and tilted in towards the yard.
    glow.face(FLOOD, [0.1, -0.85, top - 0.12], [0, 1.7, 0], [0.6, 0, 0]);
    glow.face(FLOOD, [0.72, -0.85, top - 0.05], [0, 1.7, 0], [0, 0, 0.3]);
    lights.push({ position: [x + fx * 5, y + fy * 5, top], color: FLOOD, intensity: 400, range: 30 });
  }
  return lights;
}

/** A pen at (x, y) whose along runs (dx, dy), its z the city's. */
function penAt(mesh: ShedParts['stone'], x: number, y: number, dx: number, dy: number): Pen {
  return new Pen(mesh, (a, c, z) => [x + dx * a - dy * c, y + dy * a + dx * c, z]);
}

/** A run of the street wall from `start` along `dir`: brick, a stone coping, railings over it. */
function wallPiece(
  parts: ShedParts,
  start: Point,
  dir: Point,
  length: number,
  ground: (x: number, y: number) => number,
): void {
  if (length < 0.3) {
    return;
  }
  const [x, y] = start;
  const [dx, dy] = dir;
  const z0 = Math.min(ground(x, y), ground(x + dx * length, y + dy * length));
  const top = Math.max(ground(x, y), ground(x + dx * length, y + dy * length)) + WALL_HEIGHT;
  const pen = penAt(parts.stone, x, y, dx, dy);
  pen.box(BRICK, 0, length, -0.2, 0.2, z0 - 0.3, top);
  pen.box(PALE, 0, length, -0.25, 0.25, top, top + 0.1);
  const rail = top + 0.1;
  pen.box(STEEL, 0, length, -0.03, 0.03, rail + RAILING - 0.06, rail + RAILING);
  const posts = Math.max(1, Math.round(length / 2.5));
  for (let i = 0; i <= posts; i++) {
    const a = (length * i) / posts;
    pen.box(STEEL, a - 0.04, a + 0.04, -0.04, 0.04, rail, rail + RAILING);
  }
  // The bars between: thin, seen from both sides.
  const bars = Math.floor(length / 0.5);
  for (let i = 1; i < bars; i++) {
    const a = (length * i) / bars;
    pen.face(STEEL, [a - 0.02, 0, rail], [0.04, 0, 0], [0, 0, RAILING - 0.06]);
    pen.face(STEEL, [a + 0.02, 0, rail], [-0.04, 0, 0], [0, 0, RAILING - 0.06]);
  }
}

/** Concrete over a convex piece of lot, in triangles no longer than `cell`, but where `skip`. */
function concrete(
  parts: ShedParts,
  piece: readonly Point[],
  ground: (x: number, y: number) => number,
  cell: number,
  skip: (x: number, y: number) => boolean,
): void {
  const lift = cell > CONCRETE_CELL ? CONCRETE_LIFT * 2 : CONCRETE_LIFT;
  const at = (x: number, y: number): Vec3 => [x, y, ground(x, y) + lift];
  const [p0] = piece;
  for (let i = 1; p0 !== undefined && i + 1 < piece.length; i++) {
    const p1 = piece[i];
    const p2 = piece[i + 1];
    if (p1 === undefined || p2 === undefined) {
      continue;
    }
    const longest = Math.max(dist(p0, p1), dist(p1, p2), dist(p2, p0));
    const n = Math.max(1, Math.ceil(longest / cell));
    // Barycentric grid: n rows, each split into upright and upside-down triangles.
    const point = (i1: number, i2: number): Point => [
      p0[0] + ((p1[0] - p0[0]) * i1 + (p2[0] - p0[0]) * i2) / n,
      p0[1] + ((p1[1] - p0[1]) * i1 + (p2[1] - p0[1]) * i2) / n,
    ];
    for (let i1 = 0; i1 < n; i1++) {
      for (let i2 = 0; i1 + i2 < n; i2++) {
        const tris: Point[][] = [[point(i1, i2), point(i1 + 1, i2), point(i1, i2 + 1)]];
        if (i1 + i2 + 1 < n) {
          tris.push([point(i1 + 1, i2), point(i1 + 1, i2 + 1), point(i1, i2 + 1)]);
        }
        for (const [a, b, c] of tris) {
          if (a === undefined || b === undefined || c === undefined) {
            continue;
          }
          if (skip((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3)) {
            continue;
          }
          parts.stone.tri(at(...a), at(...b), at(...c), { color: CONCRETE }, [
            [a[0], a[1]],
            [b[0], b[1]],
            [c[0], c[1]],
          ]);
        }
      }
    }
  }
}

/** The part of a convex polygon where `keep` is at least 0 (Sutherland-Hodgman against a line). */
function clip(ring: readonly Point[], keep: (x: number, y: number) => number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    if (p === undefined || q === undefined) {
      continue;
    }
    const kp = keep(p[0], p[1]);
    const kq = keep(q[0], q[1]);
    if (kp >= 0) {
      out.push(p);
    }
    if (kp >= 0 !== kq >= 0) {
      const t = kp / (kp - kq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

function area(ring: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    if (p !== undefined && q !== undefined) {
      sum += p[0] * q[1] - q[0] * p[1];
    }
  }
  return sum / 2;
}

function inside(ring: readonly Point[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p = ring[i];
    const q = ring[j];
    if (p !== undefined && q !== undefined && p[1] > y !== q[1] > y) {
      if (x < ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]) + p[0]) {
        hit = !hit;
      }
    }
  }
  return hit;
}

function centroid(points: readonly Point[]): Point {
  const n = Math.max(1, points.length);
  return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
}

function dist(p: Point, q: Point): number {
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
}
