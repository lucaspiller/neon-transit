import { describe, expect, test } from 'vitest';
import type { Command } from './commands.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, TEST_MAP_POPULATION } from './test-maps.ts';

const DEPOT: Command = { type: 'placeDepot', x: 175, y: 220 };

/** The grid run 600 ticks, `prepare` run between them, then the depot placed and 600 more. */
function placed(prepare: boolean): Simulation {
  // A city of its own, so neither run finds the other's work in the caches.
  const sim = new Simulation(TEST_MAPS.grid(), undefined, { population: TEST_MAP_POPULATION });
  const prep = prepare ? sim.prepare(DEPOT) : undefined;
  for (let i = 0; i < 600; i++) {
    sim.step();
    prep?.next();
  }
  expect(prep?.next().done ?? true).toBe(true);
  sim.enqueue({ tick: sim.tick, command: DEPOT });
  for (let i = 0; i < 600; i++) {
    sim.step();
  }
  return sim;
}

describe('Simulation.prepare', () => {
  test('a prepared edit runs on exactly as one that was not', () => {
    const plain = placed(false);
    const prepared = placed(true);
    expect(prepared.transit.depots).toHaveLength(1);
    expect(prepared.hash()).toBe(plain.hash());
  });

  test('a command that edits nothing has nothing to prepare', () => {
    const sim = new Simulation(TEST_MAPS.grid(), undefined, { population: 10 });
    expect(sim.prepare({ type: 'setLineHeadway', line: 0, headway: 100 }).next().done).toBe(true);
  });
});
