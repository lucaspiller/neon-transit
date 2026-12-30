import { hashCity } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { generateCity } from './generate.ts';
import { validateCity } from './validate.ts';

/**
 * Pinned output for a spread of seeds (flat, hilly, the hardest to fill), so a change to the cities
 * is never a surprise. The cities aren't fixed: a change that makes different cities updates these
 * along with the goldens (see AGENTS.md).
 */
export const PINNED: Readonly<Record<number, string>> = {
  7: '536ffd4d',
  42: '56c82905',
  48: 'da670b64',
  125: 'd4fd806f',
  186: '020f5fbc',
};

/**
 * Generates each seed in turn, in one process, and checks its hash and that it passes every
 * check. The pins come from fresh processes, so state leaking from one call into the next (a
 * module-level cache, a shared RNG) changes a later seed's hash: give each file two seeds or more.
 * Seeds are split across files because Vitest runs files in parallel, the tests in one in turn.
 */
export function describePinned(seeds: readonly number[]): void {
  describe('generateCity', () => {
    test.each(seeds)('seed %i hashes to its pin and passes every check', (seed) => {
      const city = generateCity(seed);
      expect(hashCity(city)).toBe(PINNED[seed]);
      expect(validateCity(city)).toEqual([]);
    });
  });
}
