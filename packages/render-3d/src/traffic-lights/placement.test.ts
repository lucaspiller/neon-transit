import { GRID_LINES, Simulation, TEST_MAPS, testMapOptions } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import { binSources } from '../wet.ts';
import { Shape, placeTrafficLights } from './placement.ts';
import { signalSources } from './reflect.ts';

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

  test('every head reflects on the wet roads: the shortlists leave out dark sources', () => {
    const sources = signalSources(lights);
    const { slots } = binSources(sources, city.size);
    const listed = new Set(Array.from(slots, (k) => k - 1).filter((k) => k >= 0));
    expect(listed.size).toBe(sources.length);
  });

  test('gives walkers a head at each kerb of every signalled crossing, facing the other', () => {
    const { walkers } = lights;
    expect(walkers.length).toBeGreaterThan(0);
    expect(walkers.length % 2).toBe(0);
    for (let k = 0; k < walkers.length; k += 2) {
      const [a, b] = [walkers[k], walkers[k + 1]];
      if (a === undefined || b === undefined) throw new Error('unpaired');
      const across = Math.hypot(b.x - a.x, b.y - a.y);
      expect(across).toBeGreaterThan(4);
      expect(across).toBeLessThan(40);
      // Each lens faces local +y, turned by its rotation: toward the other head.
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        const look =
          (-Math.sin(from.rotation) * (to.x - from.x) + Math.cos(from.rotation) * (to.y - from.y)) /
          across;
        expect(look).toBeGreaterThan(0.9);
      }
      expect(a.shape).toBe(Shape.walk);
    }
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
