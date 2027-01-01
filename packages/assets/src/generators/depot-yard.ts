/**
 * A depot's yard: what's left of its lots round the shed. Worn concrete,
 * cut open where the access road runs; along the street a low brick wall
 * with steel railings, gate piers with lamps either side of the road and a
 * gatehouse with a lit window just inside; and tall floodlight masts, whose
 * light the city bakes into its light map with the street lamps'. Pure, like
 * the shed: only triangles and lights.
 */
import type { LightSpec } from '../kit/build.ts';
import type { Vec3 } from '../kit/mesh.ts';
import { srgb } from '../palette.ts';
import { dressYard, PAVE_LIFT, penAt, slab } from './depot-furniture.ts';
import type { YardFrame } from './depot-furniture.ts';
import type { ShedParts } from './depot-shed.ts';
import { WINDOW } from './depot-shed.ts';
import { BRICK, PAVING, PIER, skin, STEEL, YARD_BRICK, YARD_STONE } from './depot-skin.ts';

/** The paving is cut into squares this wide at each level, so it follows the ground it lies on. */
const PAVE_CELL = [3, 6, 12, 24] as const;
const WALL_HEIGHT = 0.9;
const RAILING = 1.1;
/** The street wall is built in pieces up to this long, each following the ground under it. */
const WALL_PIECE = 5;
/** Metres between the railing's bars, close up. */
const BAR_GAP = 1.5;
/** Room left either side of the access road for the gate, metres past its kerbs. */
const GATE_ROOM = 1.2;
const MAST_HEIGHT = 13;
/** Masts stand at least this far apart. */
const MAST_SPACING = 20;

const FLOOD: Vec3 = srgb(0xffd8a8);
const LAMP: Vec3 = [1.4, 1.0, 0.55];

type Point = readonly [number, number];

/** The gate piers' brick, in the wall's own skin but a darker tone. */
const PIER_SKIN = skin(PIER, 'brick', 0, 12);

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
  /** The ground as it is drawn (earthworked to the roads), not the natural terrain. */
  readonly ground: (x: number, y: number) => number;
  /** The colour of the depot's neon, for its stop pole's sign. */
  readonly neon?: Vec3;
  /** The terrain mesh the ground is drawn as: its x origin and vertex spacing (it starts at y 0). */
  readonly mesh?: { readonly x0: number; readonly spacing: number };
}

/**
 * The yard's triangles at each of the shed's levels (SHED_LEVELS), and the lights it casts.
 * Full has every railing; medium the wall, gate and gatehouse without them; low the masses;
 * lowest just the concrete.
 */
export function buildYard(input: YardInput, levels: readonly ShedParts[]): LightSpec[] {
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
  // A convex piece cut into the convex parts of it not under the shed, just inside its walls.
  const aroundShed = (piece: readonly Point[]): Point[][] => {
    const { shed } = input;
    const [L, W] = [shed.halfLength - 0.3, shed.halfWidth - 0.3];
    const a = (x: number, y: number): number => (x - shed.x) * shed.ux + (y - shed.y) * shed.uy;
    const c = (x: number, y: number): number => -(x - shed.x) * shed.uy + (y - shed.y) * shed.ux;
    const beside = clip(
      clip(piece, (x, y) => L - a(x, y)),
      (x, y) => a(x, y) + L,
    );
    return [
      clip(piece, (x, y) => a(x, y) - L),
      clip(piece, (x, y) => -L - a(x, y)),
      clip(beside, (x, y) => c(x, y) - W),
      clip(beside, (x, y) => -W - c(x, y)),
    ].filter((part) => part.length >= 3);
  };
  const inLots = (x: number, y: number): boolean => input.lots.some((ring) => inside(ring, x, y));

  // Paving over every lot, either side of the road, not under the shed.
  for (const ring of input.lots) {
    const ccw = area(ring) > 0 ? ring : [...ring].reverse();
    for (const sign of [1, -1]) {
      const piece = clip(ccw, (x, y) => sign * across(x, y) - roadHalf);
      for (const part of aroundShed(piece)) {
        levels.forEach((parts, level) => {
          pave(parts, part, ground, level, road, input.mesh);
        });
      }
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
      levels.forEach((parts, level) => {
        // In pieces that step with the ground; low, one piece a run.
        const pieces =
          level < 2 ? Math.ceil((r1 - r0) / (level === 0 ? WALL_PIECE : 2 * WALL_PIECE)) : 1;
        for (let i = 0; i < pieces; i++) {
          const s0 = r0 + ((r1 - r0) * i) / pieces;
          const s1 = r0 + ((r1 - r0) * (i + 1)) / pieces;
          wallPiece(parts, level, [ox + dx * s0, oy + dy * s0], [dx, dy], s1 - s0, ground);
        }
      });
    }
  }

  // The gate piers, a lamp on each.
  for (const [x, y] of gateEnds) {
    const z = ground(x, y);
    levels.forEach((parts, level) => {
      const pen = penAt(parts.walls, x, y, rx, ry);
      if (level <= 2) {
        pen.box(level <= 1 ? PIER_SKIN : PIER, -0.45, 0.45, -0.45, 0.45, z - 0.3, z + 2.6);
      }
      if (level <= 1) {
        pen.box(YARD_STONE, -0.55, 0.55, -0.55, 0.55, z + 2.6, z + 2.85);
      }
      if (level <= 2) {
        penAt(parts.glow, x, y, rx, ry).box(LAMP, -0.18, 0.18, -0.18, 0.18, z + 2.85, z + 3.25);
      }
    });
    lights.push({ position: [x, y, z + 3.1], color: LAMP, intensity: 60, range: 8 });
  }

  // The gatehouse, beside the road just in from the wall, on whichever side has room.
  let gatehouse: YardFrame['gatehouse'];
  for (const side of [-1, 1]) {
    const [a0, a1] = [front + 1, front + 4.2];
    const [c0, c1] =
      side < 0 ? [-roadHalf - 5.2, -roadHalf - 2.2] : [roadHalf + 2.2, roadHalf + 5.2];
    const corners = [a0, a1].flatMap((a) =>
      [c0, c1].map((c) => [gate[0] + rx * a + nx * c, gate[1] + ry * a + ny * c] as const),
    );
    if (!corners.every(([x, y]) => inLots(x, y) && !underShed(x, y, 0.6))) {
      continue;
    }
    const z = Math.min(...corners.map(([x, y]) => ground(x, y)));
    const zTop = Math.max(...corners.map(([x, y]) => ground(x, y))) + 3;
    const roadSide = side < 0 ? c1 : c0;
    const out = side < 0 ? 0.04 : -0.04;
    const sill = zTop - 2;
    // Gone furthest off.
    gatehouse = { a0, a1, c0, c1 };
    levels.slice(0, 3).forEach((parts, level) => {
      const stone = penAt(parts.walls, gate[0], gate[1], rx, ry);
      stone.box(level <= 1 ? YARD_BRICK : BRICK, a0, a1, c0, c1, z - 0.3, zTop);
      if (level <= 1) {
        stone.box(YARD_STONE, a0 - 0.3, a1 + 0.3, c0 - 0.3, c1 + 0.3, zTop, zTop + 0.25);
      }
      // Lit windows onto the road and onto the street.
      const glow = penAt(parts.glow, gate[0], gate[1], rx, ry);
      if (side < 0) {
        glow.face(WINDOW, [a1 - 0.6, roadSide + out, sill], [-(a1 - a0 - 1.2), 0, 0], [0, 0, 1.1]);
      } else {
        glow.face(WINDOW, [a0 + 0.6, roadSide + out, sill], [a1 - a0 - 1.2, 0, 0], [0, 0, 1.1]);
      }
      glow.face(WINDOW, [a0 - 0.04, c1 - 0.6, sill], [0, -(c1 - c0 - 1.2), 0], [0, 0, 1.1]);
    });
    const [wx, wy] = [
      gate[0] + (rx * (a0 + a1)) / 2 + nx * roadSide,
      gate[1] + (ry * (a0 + a1)) / 2 + ny * roadSide,
    ];
    lights.push({ position: [wx, wy, sill + 0.5], color: WINDOW, intensity: 40, range: 6 });
    break;
  }

  // Kerbs, bollards, planters, a bench, a stop pole and lamps.
  const door = along(
    input.shed.x + input.shed.ux * input.shed.halfLength,
    input.shed.y + input.shed.uy * input.shed.halfLength,
  );
  dressYard(
    levels,
    {
      gate,
      road,
      roadHalf,
      front,
      door,
      ground,
      clear: (a, c, r) =>
        Math.abs(c) > roadHalf + 0.3 &&
        [-r, r].every((da) =>
          [-r, r].every((dc) => {
            const x = gate[0] + rx * (a + da) + nx * (c + dc);
            const y = gate[1] + ry * (a + da) + ny * (c + dc);
            return inLots(x, y) && !underShed(x, y, 0.6);
          }),
        ),
      ...(gatehouse === undefined ? {} : { gatehouse }),
      neon: input.neon ?? [1, 0.25, 0.45],
    },
    lights,
  );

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
      if (
        !underShed(p[0], p[1], 1.5) &&
        Math.abs(across(p[0], p[1])) > roadHalf + 2 &&
        inLots(p[0], p[1])
      ) {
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
    levels.forEach((parts, level) => {
      const stone = penAt(parts.walls, x, y, fx, fy);
      if (level <= 2) {
        stone.box(STEEL, -0.18, 0.18, -0.18, 0.18, z - 0.3, top);
      }
      if (level <= 1) {
        stone.box(STEEL, 0.1, 0.7, -0.9, 0.9, top - 0.1, top + 0.3);
      }
      if (level > 2) {
        return;
      }
      const glow = penAt(parts.glow, x, y, fx, fy);
      // The lamps' faces: down, and tilted in towards the yard.
      glow.face(FLOOD, [0.1, -0.85, top - 0.12], [0, 1.7, 0], [0.6, 0, 0]);
      glow.face(FLOOD, [0.72, -0.85, top - 0.05], [0, 1.7, 0], [0, 0, 0.3]);
    });
    lights.push({
      position: [x + fx * 5, y + fy * 5, top],
      color: FLOOD,
      intensity: 400,
      range: 30,
    });
  }
  return lights;
}

/**
 * A run of the street wall from `start` along `dir`: brick, a stone coping, railings over it.
 * It follows the ground from one end to the other. Medium (level 1) drops the railings; low,
 * the coping too; lowest has no wall.
 */
function wallPiece(
  parts: ShedParts,
  level: number,
  start: Point,
  dir: Point,
  length: number,
  ground: (x: number, y: number) => number,
): void {
  if (length < 0.3 || level > 2) {
    return;
  }
  const [x, y] = start;
  const [dx, dy] = dir;
  const zA = ground(x, y);
  const zB = ground(x + dx * length, y + dy * length);
  const pen = penAt(parts.walls, x, y, dx, dy);
  // The brick from under the ground to the wall's height, a little longer than the run so runs meet.
  slab(
    pen,
    level <= 1 ? YARD_BRICK : BRICK,
    [0, length],
    [-0.2, 0.2],
    [zA - 0.3, zB - 0.3],
    WALL_HEIGHT + 0.3,
  );
  if (level > 1) {
    return;
  }
  slab(
    pen,
    YARD_STONE,
    [-0.02, length + 0.02],
    [-0.25, 0.25],
    [zA + WALL_HEIGHT, zB + WALL_HEIGHT],
    0.1,
  );
  if (level > 0) {
    return;
  }
  // The railing: a top rail and bars, each a strip seen from both sides.
  const rise = (zB - zA) / length;
  const strip = (a: number, z: number, wide: number, high: number): void => {
    const foot = zA + WALL_HEIGHT + 0.1 + z + rise * (a - wide / 2);
    const dz = rise * wide;
    pen.face(STEEL, [a - wide / 2, 0, foot], [wide, 0, dz], [0, 0, high]);
    pen.face(STEEL, [a + wide / 2, 0, foot + dz], [-wide, 0, -dz], [0, 0, high]);
  };
  strip(length / 2, RAILING - 0.08, length, 0.08);
  const bars = Math.max(1, Math.round(length / BAR_GAP));
  for (let i = 0; i <= bars; i++) {
    strip((length * i) / bars, 0, i % 4 === 0 ? 0.1 : 0.04, RAILING - 0.08);
  }
}

/**
 * Paving over a convex piece of lot. Near (levels 0 and 1, as far as the terrain is drawn at its finest) it is cut to the terrain mesh's own
 * triangles (`mesh`: its origin and spacing, each cell split corner to corner as the mesh is),
 * every corner PAVE_LIFT over the ground there, so it lies a hand over the drawn ground and no
 * earth shows through. Further off the terrain is coarser than that, so the paving is in squares
 * of PAVE_CELL[level] aligned with the road and lifted higher. The flagstones' uvs are metres.
 */
function pave(
  parts: ShedParts,
  piece: readonly Point[],
  ground: (x: number, y: number) => number,
  level: number,
  dir: Point,
  mesh: YardInput['mesh'],
): void {
  const lift = PAVE_LIFT[level] ?? 0.7;
  const at = ([x, y]: Point): Vec3 => [x, y, ground(x, y) + lift];
  const lay = (ring: readonly Point[]): void => {
    const [p0, ...rest] = ring;
    for (let k = 0; p0 !== undefined && k + 1 < rest.length; k++) {
      const p1 = rest[k];
      const p2 = rest[k + 1];
      if (p1 !== undefined && p2 !== undefined) {
        // Near, flagstones from the paving shader; further off a plain colour in the walls'.
        // Each corner takes the ground's own slope, so a hillside yard shades as one surface and
        // not as a scatter of triangles.
        const out = level <= 1 ? parts.paving : parts.walls;
        for (const p of [p0, p1, p2]) {
          out.vertex(at(p), slope(ground, p), p, PAVING);
        }
      }
    }
  };
  if (level <= 1 && mesh !== undefined) {
    const { x0, spacing } = mesh;
    const [xa, xb] = extent(piece, (x) => x);
    const [ya, yb] = extent(piece, (_, y) => y);
    for (let j = Math.floor(ya / spacing); j * spacing < yb; j++) {
      for (let i = Math.floor((xa - x0) / spacing); x0 + i * spacing < xb; i++) {
        const [cx, cy] = [x0 + i * spacing, j * spacing];
        const cell = [
          (x: number) => x - cx,
          (x: number) => cx + spacing - x,
          (_: number, y: number) => y - cy,
          (_: number, y: number) => cy + spacing - y,
        ].reduce((ring, keep) => (ring.length < 3 ? ring : clip(ring, keep)), piece as Point[]);
        if (cell.length < 3) {
          continue;
        }
        // The cell's two triangles, split from its south-west corner to its north-east one.
        lay(clip(cell, (x, y) => x - cx - (y - cy)));
        lay(clip(cell, (x, y) => y - cy - (x - cx)));
      }
    }
    return;
  }
  const cell = PAVE_CELL[level] ?? 24;
  const along = (x: number, y: number): number => x * dir[0] + y * dir[1];
  const across = (x: number, y: number): number => -x * dir[1] + y * dir[0];
  const [l0, l1] = extent(piece, along);
  const [c0, c1] = extent(piece, across);
  const rows = Math.max(1, Math.ceil((l1 - l0) / cell));
  const cols = Math.max(1, Math.ceil((c1 - c0) / cell));
  for (let i = 0; i < rows; i++) {
    const [a0, a1] = [l0 + ((l1 - l0) * i) / rows, l0 + ((l1 - l0) * (i + 1)) / rows];
    const strip = clip(
      clip(piece, (x, y) => along(x, y) - a0),
      (x, y) => a1 - along(x, y),
    );
    if (strip.length < 3) {
      continue;
    }
    for (let j = 0; j < cols; j++) {
      const [b0, b1] = [c0 + ((c1 - c0) * j) / cols, c0 + ((c1 - c0) * (j + 1)) / cols];
      lay(
        clip(
          clip(strip, (x, y) => across(x, y) - b0),
          (x, y) => b1 - across(x, y),
        ),
      );
    }
  }
}

/** The unit normal of the ground at a point, from its slope over 4 m either side. */
function slope(ground: (x: number, y: number) => number, [x, y]: Point): Vec3 {
  const d = 4;
  const gx = (ground(x + d, y) - ground(x - d, y)) / (2 * d);
  const gy = (ground(x, y + d) - ground(x, y - d)) / (2 * d);
  const n = Math.hypot(gx, gy, 1);
  return [-gx / n, -gy / n, 1 / n];
}

/** The least and most of `of` over a ring's corners. */
function extent(ring: readonly Point[], of: (x: number, y: number) => number): [number, number] {
  const spans = ring.map(([x, y]) => of(x, y));
  return [Math.min(...spans), Math.max(...spans)];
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
