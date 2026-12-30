import type { City } from '@neon-transit/core';
import { inject } from 'vitest';
import { decodeCity } from './city-codec.ts';
import { generateCity } from './generate.ts';

/**
 * Seeds the suite's global setup generates once, in parallel, for every test file to share.
 * Generating a city takes seconds; most test files only need one of these.
 */
export const SHARED_SEEDS = [1, 7, 42] as const;
export type SharedSeed = (typeof SHARED_SEEDS)[number];

declare module 'vitest' {
  export interface ProvidedContext {
    /** Encoded cities by seed, from `encodeCity`. */
    cities: Record<string, string>;
  }
}

/**
 * The city `generateCity(seed)` gives, without generating it again: a fresh copy each call, so a
 * test may change it. Falls back to generating when the global setup didn't run.
 */
export function testCity(seed: SharedSeed): City {
  const encoded = inject('cities')[String(seed)];
  return encoded === undefined ? generateCity(seed) : decodeCity(encoded);
}
