import { Simulation, TEST_MAPS, testMapOptions } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import { placeTrafficLights } from './placement.ts';

describe('traffic light placement', () => {
  const city = TEST_MAPS.grid();
  const lights = placeTrafficLights(city);

  test('lights only the junctions the sim signals, each from every arm', () => {
    const sim = new Simulation(city, undefined, testMapOptions());
    const signalled = sim.network.lanes.signals.plans.map((p) => p.node).sort((a, b) => a - b);
    expect(signalled.length).toBeGreaterThan(0);
    expect(lights.plans.map((p) => p.node).sort((a, b) => a - b)).toEqual(signalled);
    lights.plans.forEach((plan, i) => {
      const heads = lights.heads.filter((h) => h.plan === i);
      const x = city.nodes.x[plan.node] ?? 0;
      const y = city.nodes.y[plan.node] ?? 0;
      // Every approach has a head, all of them at the junction.
      expect(new Set(heads.map((h) => h.phase)).size).toBe(new Set(plan.phases).size);
      for (const h of heads) {
        expect(Math.hypot(h.x - x, h.y - y)).toBeLessThan(40);
      }
    });
  });

  test('is the same every time', () => {
    expect(placeTrafficLights(TEST_MAPS.grid())).toEqual(lights);
  });
});
