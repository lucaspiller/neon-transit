import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { depotOpenSpots } from './depot-junction.ts';
import { TEST_MAPS, testMapSimulation } from './test-maps.ts';

describe('the town', () => {
  test('has room for a depot on almost every street, and for tram depots in the yards', () => {
    const city = TEST_MAPS.town();
    const lots = city.lots.frontEdge.length;
    const bus = depotOpenSpots(city).length;
    const tram = depotOpenSpots(city, new Set(), 'tram').length;
    expect(bus / lots).toBeGreaterThan(0.85);
    expect(tram).toBeGreaterThanOrEqual(40);
  });

  test('townLines starts with its bus line and tram loop, and they carry people by 08:30', () => {
    const sim = testMapSimulation('townLines');
    sim.runUntil(8.5 * TICKS_PER_HOUR);
    const view = sim.transit.transitView();
    expect(view.depots.map((d) => d.mode).sort()).toEqual(['bus', 'tram']);
    expect(view.lines.map((l) => [l.mode, l.stops.length])).toEqual([
      ['tram', 7],
      ['bus', 8],
    ]);
    const out = sim.output();
    let riders = 0;
    for (let k = 0; k < out.busCount; k++) {
      riders += sim.ridersOn(out.busId[k] ?? -1).length;
    }
    expect(out.busCount).toBeGreaterThanOrEqual(6);
    expect(riders).toBeGreaterThan(0);
  });
});
