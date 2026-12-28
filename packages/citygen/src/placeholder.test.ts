import { describe, expect, test } from 'vitest';
import { generatePlaceholderCity } from './placeholder.ts';

describe('placeholder city', () => {
  test('the same seed gives the same city', () => {
    expect(generatePlaceholderCity(3)).toEqual(generatePlaceholderCity(3));
    expect(generatePlaceholderCity(3).nodes.x).not.toEqual(generatePlaceholderCity(4).nodes.x);
  });

  test('every street node is inside the city', () => {
    const city = generatePlaceholderCity(11);
    for (const v of [...city.nodes.x, ...city.nodes.y]) {
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(city.size);
    }
  });
});
