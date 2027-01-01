import { findGenerator } from '@neon-transit/assets';
import { describe, expect, it } from 'vitest';
import { ROAD_DETAIL_FROM } from './road-lod.ts';
import { SHADOW_REACH } from './sun-shadow.ts';
import { TERRAIN_DETAIL_FROM } from './terrain-lod.ts';

// The levels that don't receive the sun's shadow (building-layer, road-lod, road-far, terrain-lod)
// start where it has faded out, so dropping its shader code from them changes nothing seen.
describe('levels without the sun shadow', () => {
  it('start at or past its reach', () => {
    expect(findGenerator('tenement')?.detailFrom?.[2]).toBeGreaterThanOrEqual(SHADOW_REACH);
    expect(ROAD_DETAIL_FROM.at(-1)).toBeGreaterThanOrEqual(SHADOW_REACH);
    expect(TERRAIN_DETAIL_FROM[1]).toBeGreaterThanOrEqual(SHADOW_REACH);
  });
});
