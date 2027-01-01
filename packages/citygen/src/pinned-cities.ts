import { hashCity, type City } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { generateCity } from './generate.ts';
import { testCity } from './test-cities.ts';
import { validateCity } from './validate.ts';

/**
 * Pinned output for a spread of seeds (flat, hilly, the hardest to fill), so a change to the cities
 * is never a surprise. The cities aren't fixed: a change that makes different cities updates these
 * along with the goldens (see AGENTS.md).
 */
export const PINNED: Readonly<Record<number, string>> = {
  7: '0361813a',
  42: 'b4e8ffad',
  48: '4a2e9b8c',
  125: '27d45f23',
  186: '7c041b33',
};

/** Seeds the global setup already generates, in fresh worker threads: checked from there. */
const SHARED_PINNED = [7, 42] as const;
/**
 * Seeds each file generates itself, in turn in one process. The pins come from fresh processes, so
 * state leaking from one call into the next (a module-level cache, a shared RNG) changes a later
 * seed's hash: the first file generates two seeds or more, so that shows up there. Seeds are split
 * across files because Vitest runs files in parallel, the tests in one in turn.
 */
export const GENERATED_PINNED = { first: [48, 125], second: [186] } as const;

/** Hashes a city against its pin and runs every check on it. */
function checkPinned(seed: number, city: City): void {
  expect(hashCity(city)).toBe(PINNED[seed]);
  expect(validateCity(city)).toEqual([]);
}

/** Generates each seed in turn, in one process, and checks its hash and that it passes every check. */
export function describePinned(seeds: readonly number[]): void {
  describe('generateCity', () => {
    test.each(seeds)('seed %i hashes to its pin and passes every check', (seed) => {
      checkPinned(seed, generateCity(seed));
    });
  });
}

/** The same checks on the cities the global setup generated, without generating them again. */
export function describePinnedShared(): void {
  describe('shared test cities', () => {
    test.each(SHARED_PINNED)('seed %i hashes to its pin and passes every check', (seed) => {
      checkPinned(seed, testCity(seed));
    });
  });
}

/** Every pinned seed is checked by one of the files, and only once. */
export function checkedSeeds(): number[] {
  return [...SHARED_PINNED, ...GENERATED_PINNED.first, ...GENERATED_PINNED.second].sort(
    (a, b) => a - b,
  );
}
