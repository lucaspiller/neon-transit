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
});
