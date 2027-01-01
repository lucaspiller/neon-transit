import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Command } from './commands.ts';
import type { Parking } from './parking.ts';
import { Space } from './parking.ts';
import { decodeSave, encodeSave } from './save.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, testMapOptions, testMapSimulation } from './test-maps.ts';
import { townTrack } from './town-map.ts';

function run(sim: Simulation, commands: readonly Command[]): void {
  for (const command of commands) {
    sim.enqueue({ tick: sim.tick, command });
  }
  sim.step();
}

const parkingOf = (sim: Simulation): Parking => (sim as unknown as { parking: Parking }).parking;

/** Spaces at a build-out, by what's in them. */
function closedSpaces(sim: Simulation): { closed: number; parked: number; other: number } {
  const p = parkingOf(sim);
  const count = { closed: 0, parked: 0, other: 0 };
  for (let i = 0; i < p.count; i++) {
    if (p.closedAt[i] !== 1) {
      continue;
    }
    const state = p.state[i];
    if (state === Space.closed) {
      count.closed++;
    } else if (state === Space.parked) {
      count.parked++;
    } else {
      count.other++;
    }
  }
  return count;
}

describe('stops close the kerb beside them to parking', () => {
  // At the morning rush the north street's kerbs are full of parked cars.
  const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
  sim.runUntil(7.5 * TICKS_PER_HOUR);

  test('a stop on a street with parking clears its stretch at once and gets a build-out', () => {
    run(sim, [{ type: 'placeStop', x: 175, y: 100, side: -1 }]);
    const count = closedSpaces(sim);
    // A bus and a taper each end: three spaces at least.
    expect(count.closed + count.other).toBeGreaterThanOrEqual(3);
    expect(count.parked).toBe(0);
    const stop = sim.transit.transitView().stops[0];
    expect(stop?.buildOut).not.toBeNull();
    expect((stop?.buildOut?.to ?? 0) - (stop?.buildOut?.from ?? 0)).toBeGreaterThan(12);
  });

  test('nobody parks there through the rush, and the cars that were leaving there go', () => {
    for (let k = 0; k < 120; k++) {
      sim.runUntil(sim.tick + 30);
      expect(closedSpaces(sim).parked).toBe(0);
    }
    expect(closedSpaces(sim).other).toBe(0);
  });

  test('saving and loading keeps the kerb closed and changes nothing', () => {
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const resumed = new Simulation(save.city, save.sim);
    expect(resumed.hash()).toBe(sim.hash());
    expect(closedSpaces(resumed)).toEqual(closedSpaces(sim));
  });

  test('taking the stop down opens the spaces again', () => {
    const id = sim.transit.transitView().stops[0]?.id ?? -1;
    run(sim, [{ type: 'removeStop', stop: id }]);
    expect(closedSpaces(sim)).toEqual({ closed: 0, parked: 0, other: 0 });
    const p = parkingOf(sim);
    expect(p.state.includes(Space.closed)).toBe(false);
  });

  test('a stop on a street without parking has no build-out', () => {
    run(sim, [{ type: 'placeStop', x: 170, y: 250, side: 1 }]);
    expect(sim.transit.transitView().stops.at(-1)?.buildOut).toBeNull();
    expect(closedSpaces(sim)).toEqual({ closed: 0, parked: 0, other: 0 });
  });
});

describe('island platforms', () => {
  test('a tram stop on the middle of a boulevard gets an island while its other track slot is free', () => {
    // A one-way tram loop north up the town's boulevard, in its middle's lane 3, and back down
    // the next street east; a stop on each.
    const sim = testMapSimulation('town', 200);
    const boulevard = 66;
    run(sim, [
      ...townTrack([
        [700, 400],
        [700, 550],
        [700, 700],
        [700, 850],
        [850, 850],
        [850, 700],
        [850, 550],
        [850, 400],
        [700, 400],
      ]),
      { type: 'placeStop', x: 700, y: 475, side: 1 },
      { type: 'placeStop', x: 850, y: 625, side: -1 },
      { type: 'placeDepot', x: 775, y: 890, mode: 'tram' },
      { type: 'createLine', stops: [0, 1], mode: 'tram' },
    ]);
    const island = (): unknown =>
      sim.transit.transitView().stops.find((s) => s.edge === boulevard)?.buildOut?.island;
    expect(island()).toBe(true);
    // Track the other way along the middle: no room left.
    run(sim, [{ type: 'layTrack', road: boulevard, lane: 2 }]);
    expect(island()).toBeUndefined();
  });
});
