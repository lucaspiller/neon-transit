import { describe, expect, test } from 'vitest';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, testMapOptions } from './test-maps.ts';

// Ways traffic used to lock up for good, a test each: on the grid test map where it shows there.
// On it, edge 7 is the 1.5 m stub from junction 9 to node 12: directed 14 goes 9 to 12, 15 comes back.

interface Inside {
  traffic: {
    yieldsTo(
      s: number,
      d: number,
      n: number,
      t: number,
      a: number,
      b: number,
      inside: boolean,
    ): boolean;
  };
}

function grid(): Inside {
  return new Simulation(TEST_MAPS.grid(), undefined, testMapOptions()) as unknown as Inside;
}

describe('jams clear', () => {
  test('a car leaving a stub does not wait for one in the junction going onto that stub', () => {
    const inside = grid();
    const t = inside.traffic;
    // s from the stub (15) into junction 9, turning left onto 27; t in the junction from the west (12), straight on.
    // Onto the stub, t is nowhere s goes: waiting for it, with t waiting on s to clear the stub, locked both.
    expect(t.yieldsTo(0, 15, 27, 1, 12, 14, true)).toBe(false);
    // Into the same street as s, it still is.
    expect(t.yieldsTo(0, 15, 27, 1, 12, 27, true)).toBe(true);
  });
});
