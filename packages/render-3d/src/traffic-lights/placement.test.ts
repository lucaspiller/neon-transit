import { cityRoads, fromRoadLab } from '@neon-transit/core';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { carriageHalf } from '@neon-transit/roadlab/network.ts';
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

  test('on a generated city, no light pole stands in a carriageway', () => {
    const generated = testCity(42);
    const { network, layout } = cityRoads(generated);
    // Each road's carriageway (between its mouths) as points, bucketed by 16 m cell.
    const cells = new Map<string, { x: number; y: number; half: number }[]>();
    const key = (x: number, y: number): string =>
      `${String(Math.floor(x / 16))}:${String(Math.floor(y / 16))}`;
    network.roads.forEach((road, r) => {
      const rows = layout.streets[r]?.rows ?? [];
      const [lo, hi] = [rows[0]?.s ?? 0, rows.at(-1)?.s ?? 0];
      for (const st of layout.samples[r] ?? []) {
        if (st.s >= lo && st.s <= hi) {
          const p = fromRoadLab(st.p);
          const list = cells.get(key(p.x, p.y)) ?? [];
          list.push({ ...p, half: carriageHalf(road.type) });
          cells.set(key(p.x, p.y), list);
        }
      }
    });
    const inRoad = (x: number, y: number): boolean => {
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const p of cells.get(key(x + 16 * i, y + 16 * j)) ?? []) {
            if (Math.hypot(p.x - x, p.y - y) < p.half - 1) return true;
          }
        }
      }
      return false;
    };
    // Frame posts are taller: a boulevard's stands in its middle on purpose.
    const poles = placeTrafficLights(generated).masts.filter((m) => m.height < 4);
    expect(poles.length).toBeGreaterThan(100);
    expect(
      poles.filter((m) => inRoad(m.x, m.y)).map((m) => [Math.round(m.x), Math.round(m.y)]),
    ).toEqual([]);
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
    // Placing the depots split streets: the city the sim has now.
    const tram = placeTrafficLights(sim.city, track);
    const sorted = (nodes: number[]): number[] => nodes.sort((a, b) => a - b);
    expect(sorted(tram.plans.map((p) => p.node))).toEqual(sorted(signals.plans.map((p) => p.node)));
    expect(tram.plans.length).toBeGreaterThan(lights.plans.length);
    expect(lights.heads.some((h) => h.shape === Shape.tram)).toBe(false);
    expect(tram.heads.filter((h) => h.shape === Shape.tram).length).toBeGreaterThan(0);
  });
});
