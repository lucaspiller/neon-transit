import { polygon } from '@neon-transit/assets';
import type { Vec2 } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { Area } from './city-change.ts';
import { cityFits, footprintRing } from './floors.ts';
import type { FittedLot } from './fit.ts';
import { lotRing } from './fit.ts';
import { meadowAlbedo } from './grass.ts';
import { parkSites } from './park-sites.ts';

/**
 * Where the ground is lawn: the gardens of houses and homes blocks, and the
 * parks' grass, which the ground's material paints as the landscape paints
 * its meadow (grass.ts). A mask over the whole city rather than
 * geometry, so the lawns follow the terrain exactly, cost no triangles and
 * look the same at every level of detail.
 */

/** Texels per side: about 1.5 m each on a 3 km city, as the light map's. */
export const LAWN_MASK_SIZE = 2048;
/** Metres a lawn stops short of its lot's edge, off the kerb and the neighbour's fence. */
const EDGE = 0.4;
/** Metres a lawn stops short of the walls: a path round the house, planting beds. */
const WALLS = 0.55;

/** Does this lot's land have a garden: a house's, or a block of homes without shops. */
function hasLawn(fit: FittedLot): boolean {
  if (fit.archetype === 'house') {
    return true;
  }
  return (
    (fit.archetype === 'tenement' || fit.archetype === 'midrise') &&
    fit.input.use === 'homes' &&
    !fit.input.retail
  );
}

/** A rectangle of a mask's texels: its first column and row, and how many of each. */
export interface TexelWindow {
  readonly i: number;
  readonly j: number;
  readonly w: number;
  readonly h: number;
}

/** The texels of a `size` mask over a city `citySize` metres across that `area` reaches. */
export function texelWindow(area: Area, citySize: number, size = LAWN_MASK_SIZE): TexelWindow {
  const texel = citySize / size;
  const i = Math.max(0, Math.floor(area[0] / texel));
  const j = Math.max(0, Math.floor(area[1] / texel));
  return {
    i,
    j,
    w: Math.max(0, Math.min(size, Math.ceil(area[2] / texel)) - i),
    h: Math.max(0, Math.min(size, Math.ceil(area[3] / texel)) - j),
  };
}

/** Copies a window's texels, as lawnMask gives them, into a whole `size` mask. */
export function putWindow(
  mask: Uint8Array,
  size: number,
  at: TexelWindow,
  texels: Uint8Array,
): void {
  for (let row = 0; row < at.h; row++) {
    mask.set(texels.subarray(row * at.w, (row + 1) * at.w), (at.j + row) * size + at.i);
  }
}

/**
 * One byte a texel, 255 on a lawn, rows from the south edge: the whole mask, or only the texels
 * of `at` (an edit's), `at.w` a row.
 */
export function lawnMask(
  city: City,
  size = LAWN_MASK_SIZE,
  at: TexelWindow = { i: 0, j: 0, w: size, h: size },
): Uint8Array {
  const data = new Uint8Array(at.w * at.h);
  const texel = city.size / size;
  const fill = (ring: readonly Vec2[], lawn: (x: number, y: number) => boolean): void => {
    const box = polygon.bounds(ring);
    const i0 = Math.max(at.i, Math.floor(box.minX / texel));
    const i1 = Math.min(at.i + at.w - 1, Math.ceil(box.maxX / texel));
    const j0 = Math.max(at.j, Math.floor(box.minY / texel));
    const j1 = Math.min(at.j + at.h - 1, Math.ceil(box.maxY / texel));
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * texel;
      for (let i = i0; i <= i1; i++) {
        if (lawn((i + 0.5) * texel, y)) {
          data[(j - at.j) * at.w + (i - at.i)] = 255;
        }
      }
    }
  };
  for (const fit of cityFits(city)) {
    if (fit === undefined || !hasLawn(fit)) {
      continue;
    }
    const lot = polygon.inset(polygon.ccw(lotRing(city, fit.lot)), EDGE);
    if (lot.length < 3) {
      continue;
    }
    const walls = polygon.inset(footprintRing(fit), -WALLS);
    fill(lot, (x, y) => polygon.contains(lot, x, y) && !polygon.contains(walls, x, y));
  }
  // Parks: their whole ground, under the paths, trees and benches they lay on it.
  for (const site of parkSites(city)) {
    if (site.kind === 'park') {
      fill(site.ring, (x, y) => polygon.contains(site.ring, x, y));
    }
  }
  return data;
}

/** Texels per side of the meadow map: its patches are hundreds of metres wide. */
export const MEADOW_MAP_SIZE = 128;

/** The meadow's albedo over the city, linear RGBA a texel, rows from the south edge. */
export function meadowMap(city: City, size = MEADOW_MAP_SIZE): Float32Array {
  const data = new Float32Array(size * size * 4);
  const seed = city.seed & 0xffff;
  const texel = city.size / size;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const [r, g, b] = meadowAlbedo(seed, (i + 0.5) * texel, (j + 0.5) * texel);
      data.set([r, g, b, 1], (j * size + i) * 4);
    }
  }
  return data;
}
