import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Citizens } from './citizens.ts';
import { Phase } from './citizens.ts';
import { depotJunction } from './depot-junction.ts';
import { removeLots } from './lot-removal.ts';
import { Simulation } from './simulation.ts';
import { setUpTestMap, TEST_MAPS, testMapOptions } from './test-maps.ts';

/** The grid map a little after the morning rush starts: everyone out and about. */
function busyGrid(): Simulation {
  const sim = setUpTestMap(
    new Simulation(TEST_MAPS.grid(), undefined, testMapOptions(undefined, 'grid')),
    'grid',
  );
  sim.runUntil(7.5 * TICKS_PER_HOUR);
  return sim;
}

/** Every lot a citizen has a place on: home, job, where they are, going, and going after. */
function placesOf(citizens: Citizens, c: number): number[] {
  return [citizens.home, citizens.work, citizens.lot, citizens.dest, citizens.after].map(
    (field) => field[c] ?? -1,
  );
}

describe('removeLots', () => {
  // A home lot and an office lot, both with people on them.
  const taken = [12, 41];

  test('leaves nobody with a place on a taken lot, and nobody lost', () => {
    const sim = busyGrid();
    const before = sim.snapshot();
    const lived = before.citizens.home.filter((h) => taken.includes(h)).length;
    expect(lived).toBeGreaterThan(0);
    const result = removeLots(sim.city, before, taken);
    const { citizens } = result.snapshot;
    expect(citizens.count).toBe(before.citizens.count);
    for (let c = 0; c < citizens.count; c++) {
      for (const lot of placesOf(citizens, c)) {
        expect(taken).not.toContain(lot);
      }
    }
    for (const use of ['homes', 'office', 'retail', 'industry'] as const) {
      for (const lot of taken) {
        expect(result.city.lots.uses[use][lot]).toBe(0);
      }
    }
  });

  test('gives people the use they had: homes stay homes, jobs stay jobs of their kind', () => {
    const sim = busyGrid();
    const before = sim.snapshot();
    const { citizens } = before;
    const result = removeLots(sim.city, before, taken);
    const after = result.snapshot.citizens;
    for (let c = 0; c < citizens.count; c++) {
      if (taken.includes(citizens.home[c] ?? -1)) {
        expect(result.city.lots.uses.homes[after.home[c] ?? -1]).toBeGreaterThan(0);
      } else {
        expect(after.home[c]).toBe(citizens.home[c]);
      }
      if (taken.includes(citizens.work[c] ?? -1)) {
        expect(after.job[c]).toBe(citizens.job[c]);
        expect(result.city.lots.uses.office[after.work[c] ?? -1]).toBeGreaterThan(0);
      }
    }
  });

  test('spreads them over several nearby lots, not all onto one', () => {
    const sim = busyGrid();
    const before = sim.snapshot();
    const after = removeLots(sim.city, before, [12]).snapshot.citizens;
    const homes = new Set<number>();
    for (let c = 0; c < after.count; c++) {
      if (before.citizens.home[c] === 12) {
        homes.add(after.home[c] ?? -1);
      }
    }
    expect(homes.size).toBeGreaterThan(1);
  });

  test('is the same every time, and leaves the city and snapshot it was given alone', () => {
    const sim = busyGrid();
    const snapshot = sim.snapshot();
    const homes = Int32Array.from(snapshot.citizens.home);
    const uses = Float32Array.from(sim.city.lots.uses.homes);
    const a = removeLots(sim.city, snapshot, taken);
    const b = removeLots(sim.city, snapshot, taken);
    expect(a.snapshot.citizens).toEqual(b.snapshot.citizens);
    expect(a.city.lots.uses).toEqual(b.city.lots.uses);
    expect(snapshot.citizens.home).toEqual(homes);
    expect(sim.city.lots.uses.homes).toEqual(uses);
  });

  test('with nothing to take, changes nothing', () => {
    const sim = busyGrid();
    const snapshot = sim.snapshot();
    const result = removeLots(sim.city, snapshot, []);
    expect(result.city).toBe(sim.city);
    expect(result.snapshot).toBe(snapshot);
  });

  test('a simulation built on the result runs an hour with everyone going on', () => {
    const sim = busyGrid();
    const people = sim.population;
    const result = removeLots(sim.city, sim.snapshot(), taken);
    const next = new Simulation(result.city, result.snapshot);
    next.runUntil(next.tick + TICKS_PER_HOUR);
    const { citizens } = next as unknown as { citizens: Citizens };
    expect(next.population).toBe(people);
    for (let c = 0; c < citizens.count; c++) {
      for (const lot of [citizens.home[c], citizens.work[c], citizens.dest[c]]) {
        expect(taken).not.toContain(lot);
      }
    }
    expect(next.counts().driving + next.counts().walking).toBeGreaterThan(0);
  });
});

describe('a depot placed on lots with people on them', () => {
  test('moves them off the lots: nobody keeps a home or job there, nobody is lost, and the run goes on', () => {
    const sim = busyGrid();
    const people = sim.population;
    const result = depotJunction(sim.city, 160, 195);
    if ('reason' in result) {
      throw new Error(result.reason);
    }
    const depotLots = result.junction.takenLots;
    expect(depotLots).toEqual([12, 14]);
    const { citizens: was } = sim as unknown as { citizens: Citizens };
    expect(was.home.filter((h) => depotLots.includes(h)).length).toBeGreaterThan(0);
    sim.editCity(result.city, result.junction);
    const { citizens } = sim as unknown as { citizens: Citizens };
    expect(sim.population).toBe(people);
    for (let c = 0; c < citizens.count; c++) {
      for (const lot of placesOf(citizens, c)) {
        expect(depotLots).not.toContain(lot);
      }
    }
    sim.runUntil(sim.tick + TICKS_PER_HOUR);
    expect(sim.population).toBe(people);
    for (let c = 0; c < citizens.count; c++) {
      expect(depotLots).not.toContain(citizens.home[c]);
      expect(depotLots).not.toContain(citizens.work[c]);
      expect(depotLots).not.toContain(citizens.dest[c]);
      if (citizens.phase[c] === Phase.at) {
        expect(depotLots).not.toContain(citizens.lot[c]);
      }
    }
  });
});
