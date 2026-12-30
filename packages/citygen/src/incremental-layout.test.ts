import { cityNetwork } from '@neon-transit/core';
import { checkEdits, crop } from '@neon-transit/roadlab/edits.testing.ts';
import { describe, expect, it } from 'vitest';
import { SHARED_SEEDS, testCity } from './test-cities.ts';

// A city laid out again after random edits, with what the last layout found kept in a memo,
// matches the city laid out from scratch. A corner of each city is small enough to check after
// every edit; one whole city, which takes a quarter of a second to lay out from scratch, is
// checked after a few edits.
describe('a city laid out again after edits', () => {
  it.each(SHARED_SEEDS)('matches a layout from scratch, city %i cropped', (seed) => {
    const network = cityNetwork(testCity(seed));
    const xs = network.nodes.map((node) => node.x);
    const ys = network.nodes.map((node) => node.y);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const corner = crop(network, [x - 300, y - 300, x + 300, y + 300]);
    expect(checkEdits(corner, 25, seed)).toBe(25);
  });

  it('matches a layout from scratch, city 42 whole', () => {
    expect(checkEdits(cityNetwork(testCity(42)), 4, 42, 4)).toBe(4);
  });
});
