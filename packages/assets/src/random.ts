import type { RngState } from '@neon-transit/core';
import { createRng, nextFloat, nextInt, nextRange } from '@neon-transit/core';

/** A seeded random source for generators, with the helpers they keep needing. */
export class Random {
  private readonly state: RngState;

  constructor(seed: number) {
    this.state = createRng(seed);
  }

  float(): number {
    return nextFloat(this.state);
  }

  range(min: number, max: number): number {
    return nextRange(this.state, min, max);
  }

  /** An integer from min to max inclusive. */
  int(min: number, max: number): number {
    return min + nextInt(this.state, max - min + 1);
  }

  chance(p: number): boolean {
    return nextFloat(this.state) < p;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[nextInt(this.state, items.length)];
    if (item === undefined) {
      throw new Error('pick from an empty list');
    }
    return item;
  }

  /** A whole-number seed for a shader or a child generator. */
  seed(): number {
    return nextInt(this.state, 1000);
  }
}
