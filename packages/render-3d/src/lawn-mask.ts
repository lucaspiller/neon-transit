import { polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { cityFits, footprintRing } from './floors.ts';
import type { FittedLot } from './fit.ts';
import { lotRing } from './fit.ts';

/**
 * Where the ground is lawn: the gardens of houses and homes blocks, which
 * the ground's material paints green. A mask over the whole city rather than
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

/** One byte a texel, 255 on a lawn, rows from the south edge. */
export function lawnMask(city: City, size = LAWN_MASK_SIZE): Uint8Array {
  const data = new Uint8Array(size * size);
  const texel = city.size / size;
  for (const fit of cityFits(city)) {
    if (fit === undefined || !hasLawn(fit)) {
      continue;
    }
    const lot = polygon.inset(polygon.ccw(lotRing(city, fit.lot)), EDGE);
    if (lot.length < 3) {
      continue;
    }
    const walls = polygon.inset(footprintRing(fit), -WALLS);
    const box = polygon.bounds(lot);
    const i0 = Math.max(0, Math.floor(box.minX / texel));
    const i1 = Math.min(size - 1, Math.ceil(box.maxX / texel));
    const j0 = Math.max(0, Math.floor(box.minY / texel));
    const j1 = Math.min(size - 1, Math.ceil(box.maxY / texel));
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * texel;
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * texel;
        if (polygon.contains(lot, x, y) && !polygon.contains(walls, x, y)) {
          data[j * size + i] = 255;
        }
      }
    }
  }
  return data;
}
