import { srgb } from '@neon-transit/assets';
import { fbm, mix } from './surroundings-noise.ts';

/**
 * The grass of the whole world, one look: the landscape round the city paints its meadow with
 * these, and the city's own lawns (gardens, parks, the ground at the city's edge) take the same
 * albedo, so the ground runs from one into the other with no seam. How it is shaded by night and
 * by day is in grass-look.ts. Pure numbers, so it can run on any thread.
 */

export const MEADOW = srgb(0x70844f);
export const MEADOW_DRY = srgb(0x8a8a58);

/** Metres a meadow's patches of light and dark, and its dry and fresh stretches, are wide. */
const PATCH = 380;
const DRY = 1500;

/** The albedo of meadow at a point, linear RGB: fresh green, dried towards straw, in patches. */
export function meadowAlbedo(seed: number, x: number, y: number): [number, number, number] {
  const patch = fbm(x / PATCH + 17, y / PATCH, seed + 7, 3) * 0.5 + 0.5;
  const dry = fbm(x / DRY - 3, y / DRY + 8, seed + 8, 2) * 0.5 + 0.5;
  const lift = 0.7 + 0.5 * patch;
  return [
    mix(MEADOW[0], MEADOW_DRY[0], dry) * lift,
    mix(MEADOW[1], MEADOW_DRY[1], dry) * lift,
    mix(MEADOW[2], MEADOW_DRY[2], dry) * lift,
  ];
}
