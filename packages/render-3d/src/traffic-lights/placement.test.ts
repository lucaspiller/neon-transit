import { GRID_LINES, Simulation, TEST_MAPS, testMapOptions } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import { Shape, placeTrafficLights } from './placement.ts';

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

  test('with tram track, lights the junctions the sim does then and gives the track tram heads', () => {
    const sim = new Simulation(city, undefined, testMapOptions());
    for (const command of GRID_LINES) {
      sim.enqueue({ tick: sim.tick, command });
    }
    sim.step();
    const { track, signals } = sim.transit;
    expect(track.links.length).toBeGreaterThan(0);
    const tram = placeTrafficLights(city, track);
    const sorted = (nodes: number[]): number[] => nodes.sort((a, b) => a - b);
    expect(sorted(tram.plans.map((p) => p.node))).toEqual(sorted(signals.plans.map((p) => p.node)));
    expect(tram.plans.length).toBeGreaterThan(lights.plans.length);
    expect(lights.heads.some((h) => h.shape === Shape.tram)).toBe(false);
    expect(tram.heads.filter((h) => h.shape === Shape.tram).length).toBeGreaterThan(0);
  });
});
