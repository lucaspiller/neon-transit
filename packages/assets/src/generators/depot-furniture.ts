/**
 * What stands on a depot yard's paving: stone kerbs along the access road,
 * bollards either side of the gate, planters with shrubs by the street wall,
 * a bench and a bin, a stop pole by the gate and a lamp or two along the
 * drive. Drawn at the yard's own levels: the bench, bin and shrubs go first,
 * then the kerbs and bollards, and the lamps stay to the low level.
 */
import type { LightSpec } from '../kit/build.ts';
import type { MeshData, Vec3 } from '../kit/mesh.ts';
import { srgb } from '../palette.ts';
import type { P3 } from './depot-pen.ts';
import { Pen } from './depot-pen.ts';
import { PALE, STEEL, YARD_STONE } from './depot-skin.ts';

type Point = readonly [number, number];

/** How high the paving lies over the ground at each level (see depot-yard.ts). */
export const PAVE_LIFT = [0.1, 0.15, 0.5, 0.7] as const;

const LAMP: Vec3 = [1.4, 1.0, 0.55];
const SOIL = srgb(0x2e241c);
const TIMBER = srgb(0x5a4330);
const BIN = srgb(0x2c3a33);
const SHRUBS = [srgb(0x3d5a34), srgb(0x486b3a), srgb(0x34502e)] as const;
/** Kerbs stand this far over the paving, and are this wide. */
const KERB_HIGH = 0.12;
const KERB_WIDE = 0.22;
/** Lamp posts stand this high, and bollards. */
const POST = 4.2;
const BOLLARD = 0.85;

/** A pen at (x, y) whose along runs (dx, dy), its z the city's. */
export function penAt(mesh: MeshData, x: number, y: number, dx: number, dy: number): Pen {
  return new Pen(mesh, (a, c, z) => [x + dx * a - dy * c, y + dy * a + dx * c, z]);
}

/** The parts of a level's yard that things are drawn into. */
export interface YardParts {
  readonly walls: MeshData;
  readonly glow: MeshData;
}

/** The yard as things are placed in it: along the road from the gate (a), across it to the left (c). */
export interface YardFrame {
  readonly gate: Point;
  readonly road: Point;
  readonly roadHalf: number;
  /** Where along the road the street wall stands. */
  readonly front: number;
  /** Where along the road the shed's door is. */
  readonly door: number;
  readonly ground: (x: number, y: number) => number;
  /** Whether a footprint of half-size `r` at (a, c) is in the lots and clear of the shed. */
  readonly clear: (a: number, c: number, r: number) => boolean;
  /** The gatehouse, if there is one: the side it is on and its box. */
  readonly gatehouse?: {
    readonly a0: number;
    readonly a1: number;
    readonly c0: number;
    readonly c1: number;
  };
  /** The stop pole's sign: the depot's neon. */
  readonly neon: Vec3;
}

/**
 * A slab along the frame's a from `a0` to `a1`, c0 to c1 across, `height` thick, its foot
 * `zA` at a0 and `zB` at a1: a box sheared to follow a slope, so a kerb or wall sits on
 * the ground the whole way along.
 */
export function slab(
  pen: Pen,
  colour: Parameters<Pen['face']>[0],
  [a0, a1]: readonly [number, number],
  [c0, c1]: readonly [number, number],
  [zA, zB]: readonly [number, number],
  height: number,
): void {
  const [da, dc, dz] = [a1 - a0, c1 - c0, zB - zA];
  pen.face(colour, [a1, c0, zB], [0, dc, 0], [0, 0, height]);
  pen.face(colour, [a0, c1, zA], [0, -dc, 0], [0, 0, height]);
  pen.face(colour, [a1, c1, zB], [-da, 0, -dz], [0, 0, height]);
  pen.face(colour, [a0, c0, zA], [da, 0, dz], [0, 0, height]);
  pen.face(colour, [a0, c0, zA + height], [da, 0, dz], [0, dc, 0]);
}

/** A low shrub: an octahedron `r` wide and `h` high, its foot at `z`. */
function shrub(
  pen: Pen,
  colour: Vec3,
  a: number,
  c: number,
  z: number,
  r: number,
  h: number,
): void {
  const top: P3 = [a, c, z + h];
  const low: P3 = [a, c, z + h * 0.2];
  const ring: P3[] = [
    [a + r, c, z + h * 0.45],
    [a, c + r, z + h * 0.45],
    [a - r, c, z + h * 0.45],
    [a, c - r, z + h * 0.45],
  ];
  for (let i = 0; i < 4; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % 4];
    if (p !== undefined && q !== undefined) {
      pen.tri(colour, p, q, top);
      pen.tri(colour, q, p, low);
    }
  }
}

/** A cheap hash in 0..1 of two numbers, so shrubs differ but stay put. */
function roll(a: number, b: number): number {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Puts the yard's furniture on the levels: `levels[k]` is level k (0 full), and a level
 * past what a thing is drawn at goes without it. Adds the lights its lamps cast.
 */
export function dressYard(
  levels: readonly YardParts[],
  frame: YardFrame,
  lights: LightSpec[],
): void {
  const { gate, road, roadHalf, front, door, ground, clear, gatehouse } = frame;
  const [rx, ry] = road;
  const xy = (a: number, c: number): Point => [
    gate[0] + rx * a - ry * c,
    gate[1] + ry * a + rx * c,
  ];
  const zAt = (a: number, c: number): number => ground(...xy(a, c));
  const each = (upTo: number, draw: (walls: Pen, glow: Pen, level: number) => void): void => {
    levels.slice(0, upTo + 1).forEach((parts, level) => {
      draw(
        penAt(parts.walls, gate[0], gate[1], rx, ry),
        penAt(parts.glow, gate[0], gate[1], rx, ry),
        level,
      );
    });
  };
  const free = (a: number, c: number, r: number): boolean => {
    const house = gatehouse;
    const inHouse =
      house !== undefined &&
      a + r > house.a0 - 0.4 &&
      a - r < house.a1 + 0.4 &&
      c + r > house.c0 - 0.4 &&
      c - r < house.c1 + 0.4;
    return !inHouse && clear(a, c, r);
  };

  // Kerbs along both edges of the drive, from the wall to the shed's door.
  const [k0, k1] = [front + 0.4, door - 0.4];
  for (const side of [-1, 1]) {
    const [c0, c1] = [roadHalf + 0.02, roadHalf + 0.02 + KERB_WIDE];
    const across: [number, number] = side < 0 ? [-c1, -c0] : [c0, c1];
    each(1, (walls, _glow, level) => {
      const pieces = Math.max(1, Math.ceil((k1 - k0) / (level === 0 ? 4 : 8)));
      for (let i = 0; i < pieces; i++) {
        const a0 = k0 + ((k1 - k0) * i) / pieces;
        const a1 = k0 + ((k1 - k0) * (i + 1)) / pieces;
        const [zA, zB] = [zAt(a0, side * c1), zAt(a1, side * c1)];
        const lift = PAVE_LIFT[level] ?? 0.1;
        slab(walls, YARD_STONE, [a0, a1], across, [zA - 0.05, zB - 0.05], lift + KERB_HIGH + 0.05);
      }
    });
  }

  // Bollards either side of the drive, just in from the gate.
  for (const side of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      const [a, c] = [front + 1.5 + 2.4 * k, side * (roadHalf + 0.75)];
      if (!free(a, c, 0.2)) {
        continue;
      }
      const z = zAt(a, c);
      each(1, (walls, glow, level) => {
        const top = z + (PAVE_LIFT[level] ?? 0.1) + BOLLARD;
        walls.box(STEEL, a - 0.11, a + 0.11, c - 0.11, c + 0.11, z - 0.1, top);
        if (level === 0) {
          walls.box(PALE, a - 0.13, a + 0.13, c - 0.13, c + 0.13, top, top + 0.07);
          // A band of reflector at the height of a headlamp.
          glow.box(
            [0.5, 0.42, 0.2],
            a - 0.115,
            a + 0.115,
            c - 0.115,
            c + 0.115,
            top - 0.3,
            top - 0.24,
          );
        }
      });
    }
  }

  // Planters by the street wall, a little in from the pavement.
  for (const side of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      const [a, c] = [front + 1.1, side * (roadHalf + 4.6 + 5 * k)];
      if (!free(a, c, 1.1)) {
        continue;
      }
      const z = zAt(a, c);
      const top = z + 0.62;
      const picks = [roll(a, c), roll(c, a)] as const;
      each(1, (walls, _glow, level) => {
        walls.box(YARD_STONE, a - 0.4, a + 0.4, c - 1, c + 1, z - 0.12, top);
        walls.box(SOIL, a - 0.33, a + 0.33, c - 0.93, c + 0.93, top, top + 0.03);
        if (level === 0) {
          picks.forEach((pick, i) => {
            const green = SHRUBS[Math.floor(pick * SHRUBS.length)] ?? SHRUBS[0];
            shrub(
              walls,
              green,
              a,
              c + (i === 0 ? -0.45 : 0.45),
              top,
              0.42 + pick * 0.14,
              0.6 + pick * 0.3,
            );
          });
        }
      });
    }
  }

  // A bench and a bin on the side of the drive without the gatehouse.
  for (const side of gatehouse !== undefined && gatehouse.c0 > 0 ? [-1, 1] : [1, -1]) {
    const [a, c] = [front + 6.4, side * (roadHalf + 2.6)];
    if (!free(a, c, 1) || !free(a + 1.6, c, 0.4)) {
      continue;
    }
    const z = zAt(a, c) + PAVE_LIFT[0];
    each(1, (walls) => {
      // Two stone ends, a timber seat and back, facing the drive.
      for (const end of [-0.7, 0.7]) {
        walls.box(
          YARD_STONE,
          a + end - 0.07,
          a + end + 0.07,
          c - 0.22,
          c + 0.22,
          z - 0.2,
          z + 0.42,
        );
      }
      walls.box(TIMBER, a - 0.85, a + 0.85, c - 0.24, c + 0.24, z + 0.42, z + 0.47);
      walls.box(
        TIMBER,
        a - 0.85,
        a + 0.85,
        c + side * 0.22 - 0.02,
        c + side * 0.22 + 0.02,
        z + 0.47,
        z + 0.85,
      );
    });
    const bin = a + 1.6;
    each(1, (walls) => {
      walls.box(BIN, bin - 0.2, bin + 0.2, c - 0.2, c + 0.2, z - 0.15, z + 0.85);
      walls.box(STEEL, bin - 0.23, bin + 0.23, c - 0.23, c + 0.23, z + 0.85, z + 0.92);
    });
    break;
  }

  // The stop pole inside the wall, on the side without the gatehouse, its sign to the street.
  const poleSide = gatehouse !== undefined && gatehouse.c0 > 0 ? -1 : 1;
  const [pa, pc] = [front + 0.95, poleSide * (roadHalf + 1.95)];
  if (free(pa, pc, 0.3)) {
    const z = zAt(pa, pc);
    each(1, (walls, glow) => {
      walls.box(STEEL, pa - 0.04, pa + 0.04, pc - 0.04, pc + 0.04, z - 0.1, z + 2.6);
      walls.box(PALE, pa - 0.03, pa + 0.03, pc - 0.32, pc + 0.32, z + 1.95, z + 2.62);
      // The sign's lit face, in the depot's neon, and a band of white under it.
      glow.face(frame.neon, [pa - 0.04, pc + 0.27, z + 2.32], [0, -0.54, 0], [0, 0, 0.26]);
      glow.face([0.9, 0.9, 0.85], [pa - 0.04, pc + 0.27, z + 2.02], [0, -0.54, 0], [0, 0, 0.24]);
    });
  }

  // Two lamps along the drive, on alternate sides, clear of the shed's door, the head over the drive.
  [11, 21].forEach((along, k) => {
    const side = k % 2 === 0 ? 1 : -1;
    const [a, c] = [front + along, side * (roadHalf + 0.9)];
    if (!free(a, c, 0.4) || a > door - 2) {
      return;
    }
    const z = zAt(a, c);
    const head = c - side * 0.6;
    levels.slice(0, 3).forEach((parts, level) => {
      const walls = penAt(parts.walls, gate[0], gate[1], rx, ry);
      const glow = penAt(parts.glow, gate[0], gate[1], rx, ry);
      walls.box(STEEL, a - 0.06, a + 0.06, c - 0.06, c + 0.06, z - 0.1, z + POST);
      if (level <= 1) {
        const [c0, c1] = [Math.min(c, head) - 0.04, Math.max(c, head) + 0.04];
        walls.box(STEEL, a - 0.04, a + 0.04, c0, c1, z + POST - 0.08, z + POST);
      }
      glow.box(LAMP, a - 0.2, a + 0.2, head - 0.12, head + 0.12, z + POST - 0.16, z + POST - 0.1);
    });
    const [x, y] = xy(a, head);
    lights.push({ position: [x, y, z + POST - 0.3], color: LAMP, intensity: 70, range: 11 });
  });
}
