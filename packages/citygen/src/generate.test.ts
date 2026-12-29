import { hashCity } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { generateCity } from './generate.ts';

describe('generateCity', () => {
  // Goldens pin the output across runs; this catches state leaking between
  // calls in one process (a module-level cache, a shared RNG).
  test('the same seed gives the same city, twice in a row', () => {
    const first = hashCity(generateCity(42));
    generateCity(7);
    expect(hashCity(generateCity(42))).toBe(first);
    expect(hashCity(generateCity(7))).not.toBe(first);
  });

  // Pinned output for a spread of seeds (flat, hilly, the hardest to fill),
  // so a speed-up can prove it changed nothing. A deliberate generator
  // change updates these along with the goldens.
  const PINNED: Record<number, string> = {
    7: 'edb39870',
    42: 'ba5951ec',
    48: '1074960a',
    125: '6ecd4d3e',
    186: '9eedf968',
  };
  test.each(Object.entries(PINNED))('seed %s hashes to %s', (seed, hash) => {
    expect(hashCity(generateCity(Number(seed)))).toBe(hash);
  });
});
