import { describe, expect, test } from 'vitest';
import type { Citizens } from './citizens.ts';
import type { Crossings } from './crossings.ts';
import type { Parking } from './parking.ts';
import { Space } from './parking.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, testMapOptions } from './test-maps.ts';
import { CAR_BODY } from './tuning.ts';

// Ways traffic used to lock up for good, a test each: on the grid test map where it shows there.
// On it, edge 7 is the 1.5 m stub from junction 9 to node 12: directed 14 goes 9 to 12, 15 comes back.

interface Inside {
  citizens: Citizens;
  parking: Parking;
  crossings: Crossings;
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
  lookForSpace(c: number, e: number, last: boolean): void;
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

  test('a car never makes for a parking goal past the stop line', () => {
    const inside = grid();
    const p = inside.parking;
    const ctz = inside.citizens;
    const c = 0;
    let past = 0;
    for (let i = 0; i < p.state.length; i++) {
      const e = p.edge[i] ?? 0;
      const gate = inside.crossings.gate(e, CAR_BODY);
      if ((p.along[i] ?? 0) + CAR_BODY.front + 4 < gate) continue;
      past++;
      // The only space free on its street, the street the car aims for, the car just into it.
      const saved = p.state.slice();
      for (let j = p.start[e] ?? 0; j < (p.start[e + 1] ?? 0); j++) p.state[j] = Space.parked;
      p.state[i] = Space.empty;
      ctz.aim[c] = e + 1;
      ctz.along[c] = -20;
      ctz.speed[c] = 0;
      ctz.goal[c] = 0;
      ctz.space[c] = 0;
      inside.lookForSpace(c, e, true);
      const goal = ctz.goal.at(c) ?? 0;
      if (goal !== 0) {
        expect(goal).toBeLessThanOrEqual(gate);
        expect(goal).toBeGreaterThanOrEqual((p.along[i] ?? 0) + CAR_BODY.front);
      }
      p.state.set(saved);
    }
    expect(past).toBeGreaterThan(0);
  });
});
