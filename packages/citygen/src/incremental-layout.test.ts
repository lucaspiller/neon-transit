import { cityNetwork } from '@neon-transit/core';
import { checkEdits, crop } from '@neon-transit/roadlab/edits.testing.ts';
import { describe, expect, it } from 'vitest';
import { SHARED_SEEDS, testCity } from './test-cities.ts';

// A city laid out again after random edits, with what the last layout found kept in a memo,
// matches the city laid out from scratch: whole, and a corner of it small enough to edit a lot.
describe.each(SHARED_SEEDS)('city %i laid out again after edits', (seed) => {
  const network = cityNetwork(testCity(seed));
  it('matches a layout from scratch, whole', () => {
    expect(checkEdits(network, 3, seed)).toBe(3);
  });
  it('matches a layout from scratch, cropped', () => {
    const xs = network.nodes.map((node) => node.x);
    const ys = network.nodes.map((node) => node.y);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const corner = crop(network, [x - 300, y - 300, x + 300, y + 300]);
    expect(checkEdits(corner, 30, seed)).toBe(30);
  });
});
