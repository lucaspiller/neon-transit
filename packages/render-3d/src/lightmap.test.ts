import { describe, expect, test } from 'vitest';
import { TEST_MAPS } from '@neon-transit/sim';
import type { Area } from './city-change.ts';
import type { Pool } from './lamps.ts';
import { addPools, AddedLight, groundLightMap, halfFloats, rebakePools } from './lightmap.ts';

const city = TEST_MAPS.grid();
const SIZE = 256;

/** Lamps every 37 m along a diagonal, and a lit face, as a city's would be. */
function poolsOf(extra: readonly Pool[]): Pool[] {
  const pools: Pool[] = [];
  for (let d = 10; d < city.size; d += 37) {
    pools.push({ x: d, y: d * 0.8, radius: 14, color: [0.6, 0.5, 0.3] });
  }
  pools.push({
    x: city.size / 2,
    y: city.size / 3,
    radius: 20,
    color: [3, 1, 2],
    face: { z: 8, nx: 0, ny: 1, nz: 0 },
  });
  return [...pools, ...extra];
}

describe('rebakePools', () => {
  test('lights the map as a whole bake does when only pools in the area changed', () => {
    const area: Area = [city.size * 0.4, city.size * 0.3, city.size * 0.55, city.size * 0.5];
    const inside = (x: number, y: number): Pool => ({ x, y, radius: 12, color: [2, 2, 1] });
    const before = poolsOf([inside(city.size * 0.45, city.size * 0.4)]);
    const after = poolsOf([inside(city.size * 0.5, city.size * 0.35)]);

    const whole = groundLightMap(city, SIZE);
    addPools(city, whole, after);
    const wholeHalf = halfFloats(whole);

    const map = groundLightMap(city, SIZE);
    addPools(city, map, before);
    const half = halfFloats(map);
    const lit = half.slice();
    rebakePools(city, SIZE, half, after, area);

    expect(half).not.toEqual(lit);
    expect(half).toEqual(wholeHalf);
  });
});

describe('AddedLight', () => {
  test('goes back to the bake when its lights go, and swaps one set for another', () => {
    const yard = (x: number): Pool => ({ x, y: city.size * 0.4, radius: 16, color: [4, 3, 2] });
    const map = groundLightMap(city, SIZE);
    addPools(city, map, poolsOf([]));
    const half = halfFloats(map);
    const bake = half.slice();
    const added = new AddedLight(city, SIZE, half);

    expect(added.set([yard(city.size * 0.45)])).toBe(true);
    expect(half).not.toEqual(bake);
    added.set([yard(city.size * 0.5)]);
    added.set([]);
    expect(half).toEqual(bake);
    // Yards far apart, each lit in its own window.
    added.set([yard(city.size * 0.1), yard(city.size * 0.9)]);
    expect(half).not.toEqual(bake);
    added.set([]);
    expect(half).toEqual(bake);
  });
});
