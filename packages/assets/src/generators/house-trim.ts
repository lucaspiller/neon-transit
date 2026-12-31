import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import { edgeLength } from '../kit/polygon.ts';
import { edgeFrame } from '../kit/build.ts';
import { shows, showsGlow, showsLine } from '../kit/detail.ts';
import { box, tube, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import type { Random } from '../random.ts';
import type { AssetBuilder } from './building.ts';

/**
 * What dresses a house's front beyond its walls: the entrance (a painted
 * door, a canopy over it with a downlight, a fanlight, the number), balconies
 * with their flower boxes, and a fascia round the eaves. Each is a few
 * boxes, and none shows from far: `shows` leaves them for the levels near
 * the camera.
 */

/** Brick and render for walls: [colour, share of houses], read with `wallLook`. */
const BRICK = [0x7a3b2a, 0x6e3a2e, 0x84452f, 0x5c3428, 0x8c5a3a, 0x8f7a4a];
const RENDER = [0x6e6558, 0x786c58, 0x5f6e63, 0x7c5e4a, 0x5c6672, 0x6f695c];
/** Front doors: red, green, blue, black, mustard. */
const DOORS = [0x7a1f1c, 0x1f4a2e, 0x1c3550, 0x1a1412, 0x8a6a1c, 0x3a2a4a];
const BLOOMS = [0xd1488a, 0xe8e0d0, 0x9a62d0, 0xe06a4a, 0xf0c04a];
const LEAF = [0x1d3519, 0x22401c, 0x29461f];

/** A wall's style (1 brick, 2 render) and colour. */
export function wallLook(random: Random): { style: 1 | 2; color: Vec3 } {
  const brick = random.chance(0.6);
  const color = srgb(random.pick(brick ? BRICK : RENDER));
  return { style: brick ? 1 : 2, color: scale(color, random.range(0.85, 1.12)) };
}

/** Frame for a part `x` metres along from the point `t` along edge `front` (x runs back toward the edge's start). */
function frameOf(lot: Polygon, front: number, t: number) {
  const length = edgeLength(lot, front);
  return (x: number, z: number, out: number) =>
    edgeFrame(lot, front, Math.min(1, Math.max(0, t - x / length)), z, out);
}

/** The door's frame and the things round it, at `t` along edge `front` of `lot`. */
export function entrance(
  b: AssetBuilder,
  lot: Polygon,
  front: number,
  t: number,
  random: Random,
  leaf = true,
): void {
  const at = frameOf(lot, front, t);
  const here = (z: number, out: number) => at(0, z, out);
  const door: Paint = { color: srgb(random.pick(DOORS)) };
  if (leaf && shows(1)) {
    b.add('metal', box(1, 0.08, 2.1, door), here(0, 0));
  }
  if (!shows(0.2)) {
    return;
  }
  // A canopy on slim posts-free brackets, with a downlight under it.
  const canopy: Paint = { color: srgb(random.pick([0x1d2024, 0x2a2e33, 0x8a8478])) };
  b.add('metal', box(1.7, 0.95, 0.09, canopy), here(2.28, 0.48));
  if (showsGlow(0.9, 0.5)) {
    b.add('glow', box(0.9, 0.5, 0.02, { color: light(HEX.sodium, 2.1) }), here(2.26, 0.5));
  }
  // Light through the glass over the door.
  if (showsGlow(0.7, 0.3)) {
    b.add('glow', box(0.7, 0.03, 0.3, { color: light(0xffb060, 1.5) }), here(1.85, 0.05));
  }
  // The number, beside the door.
  if (showsGlow(0.16, 0.12)) {
    b.add('glow', box(0.16, 0.02, 0.12, { color: light(0xffd08a, 1.7) }), here(1.45, 0.05));
    b.add('metal', box(0.2, 0.02, 0.16, { color: srgb(0x15171a) }), here(1.43, 0.04));
  }
}

/**
 * A balcony on the front at floor `level` (1 is the first floor up), a bay
 * wide: slab, rails, and a flower box along the front of it.
 */
export function balcony(
  b: AssetBuilder,
  lot: Polygon,
  front: number,
  t: number,
  level: number,
  floorH: number,
  wide: number,
  random: Random,
): void {
  if (!shows(0.5)) {
    return;
  }
  const z = level * floorH;
  const at = frameOf(lot, front, t);
  const here = (dz: number, out: number) => at(0, z + dz, out);
  const depth = 0.95;
  const slab: Paint = { color: srgb(random.pick([0x4a4640, 0x5a5650, 0x3a3836])) };
  b.add('stone', box(wide, depth, 0.14, slab), here(-0.12, depth / 2));
  const rail: Paint = { color: srgb(random.pick([0x1a1c20, 0x2a2e33, 0xa9a39a])) };
  // Rails on three sides: a top bar and a bottom bar, posts at the corners.
  if (showsLine(0.04)) {
    b.add('metal', box(wide, 0.04, 0.04, rail), here(0.98, depth));
    b.add('metal', box(wide, 0.04, 0.04, rail), here(0.35, depth));
    for (const side of [-1, 1]) {
      const x = (side * (wide - 0.04)) / 2;
      b.add('metal', box(0.04, depth, 0.04, rail), at(x, z + 0.98, depth / 2));
      b.add('metal', box(0.04, 0.04, 1.0, rail), at(x, z, depth));
      b.add('metal', box(0.04, 0.04, 1.0, rail), at(x, z, 0.02));
    }
  }
  // The flower box: a trough on the rail, leaves heaped and blooms on top.
  if (shows(0.25)) {
    const trough: Paint = { color: srgb(random.pick([0x4a3a2a, 0x2f3a30, 0x5a4a3a])) };
    b.add('stone', box(wide - 0.1, 0.24, 0.22, trough), here(0.8, depth - 0.14));
    b.add(
      'stone',
      box(wide - 0.16, 0.3, 0.16, { color: scale(srgb(random.pick(LEAF)), 1.2) }),
      here(1.0, depth - 0.14),
    );
    const colors = [random.pick(BLOOMS), random.pick(BLOOMS)];
    const blooms = Math.max(3, Math.round(wide * 3));
    for (let i = 0; i < blooms; i++) {
      const x = ((i + 0.5) / blooms - 0.5) * (wide - 0.3) + random.range(-0.05, 0.05);
      const size = random.range(0.1, 0.17);
      const color = scale(srgb(random.pick(colors)), random.range(0.85, 1.15));
      b.add(
        'stone',
        box(size, size, size * 0.8, { color }),
        at(x, z + 1.12 + random.range(0, 0.06), depth - 0.14 + random.range(-0.06, 0.06)),
      );
    }
  }
}

/** A fascia round the eaves, `top` high: a board that makes the roof's edge read. */
export function fascia(b: AssetBuilder, eaves: Polygon, top: number, color: Vec3): void {
  if (!shows(0.15)) {
    return;
  }
  b.add('paint', walls(eaves, top - 0.2, top + 0.06, { color }));
}

/**
 * A bike leaning on the wall `x` metres along from the door at `t` on edge
 * `front`: two wheels and a frame as thin tubes, so a few triangles, and
 * gone from the levels past where a wheel's width shows.
 */
export function bike(
  b: AssetBuilder,
  lot: Polygon,
  front: number,
  t: number,
  x: number,
  random: Random,
): void {
  if (!showsLine(0.04)) {
    return;
  }
  const at = frameOf(lot, front, t);
  const paint: Paint = { color: srgb(random.pick([0x1a1c20, 0x7a1f1c, 0x1c3550, 0x2a5a3a])) };
  const tyre: Paint = { color: srgb(0x15171a) };
  const spin = (cx: number): Vec3[] =>
    Array.from({ length: 13 }, (_, i): Vec3 => {
      const a = (i / 12) * Math.PI * 2;
      return [cx + Math.cos(a) * 0.33, 0, 0.35 + Math.sin(a) * 0.33];
    });
  const put = (mesh: ReturnType<typeof tube>, paintAs: 'metal' | 'rubber'): void => {
    b.add(paintAs, mesh, at(x, 0, 0.35));
  };
  put(tube(spin(-0.45), 0.025, tyre, 4), 'rubber');
  put(tube(spin(0.45), 0.025, tyre, 4), 'rubber');
  // Rear hub, pedals, saddle, bars and front hub.
  const frame: Vec3[][] = [
    [
      [-0.45, 0, 0.35],
      [-0.05, 0, 0.3],
      [0.2, 0, 0.85],
      [-0.2, 0, 0.8],
      [-0.45, 0, 0.35],
    ],
    [
      [-0.05, 0, 0.3],
      [0.2, 0, 0.85],
      [0.42, 0, 1.0],
    ],
    [
      [0.2, 0, 0.85],
      [0.45, 0, 0.35],
    ],
  ];
  for (const path of frame) {
    put(tube(path, 0.02, paint, 4), 'metal');
  }
}
