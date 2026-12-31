import { SECONDS_PER_TICK, TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { StreetLanes } from './lanes.ts';
import { Light, lightOf } from './signals.ts';
import { Simulation } from './simulation.ts';
import { GRID_LINES, TEST_MAPS, testMapOptions } from './test-maps.ts';
import { Held, VehicleKind } from './traffic-shared.ts';
import type { Traffic } from './traffic.ts';

interface Inside {
  traffic: Traffic;
}

describe('traffic lights', () => {
  test('each phase gets green, then amber, then red, once a cycle', () => {
    const plan = {
      node: 0,
      cycle: 41,
      offset: 0,
      starts: [0, 25],
      greens: [21, 12],
      arms: [0, 1],
      phases: [0, 1],
    };
    const at = (phase: number, t: number): number => lightOf(plan, phase, t);
    expect([
      at(0, 0),
      at(0, 20.9),
      at(0, 21),
      at(0, 23.9),
      at(0, 24),
      at(0, 38.9),
      at(0, 39),
    ]).toEqual([
      Light.green,
      Light.green,
      Light.amber,
      Light.amber,
      Light.red,
      Light.red,
      Light.redAmber,
    ]);
    expect([
      at(1, 22.9),
      at(1, 23),
      at(1, 25),
      at(1, 36.9),
      at(1, 37),
      at(1, 40),
      at(1, 41),
    ]).toEqual([
      Light.red,
      Light.redAmber,
      Light.green,
      Light.green,
      Light.amber,
      Light.red,
      Light.red,
    ]);
    // Never two phases green at once.
    for (let t = 0; t < 2 * plan.cycle; t += 0.25) {
      expect(at(0, t) === Light.green && at(1, t) === Light.green).toBe(false);
    }
  });

  test('on the grid, nobody drives into a junction on red, and cars do wait at the lights', () => {
    const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
    const traffic = (sim as unknown as Inside).traffic;
    const lanes: StreetLanes = traffic.lanes;
    expect(lanes.signals.plans.length).toBeGreaterThan(0);
    let onRed = 0;
    let through = 0;
    let held = 0;
    const run = traffic.run.bind(traffic);
    traffic.run = (): void => {
      run();
      const seconds = traffic.tick * SECONDS_PER_TICK;
      for (let s = 0; s < traffic.count; s++) {
        const d = traffic.edge[s] ?? 0;
        if ((lanes.signals.planOf[d] ?? -1) < 0) {
          continue;
        }
        if (traffic.outHeld[s] === Held.signal) {
          held++;
        }
        if (traffic.outEdge[s] !== d) {
          through++;
          const shown = lanes.signals.light(d, seconds);
          if (shown === Light.red || shown === Light.redAmber) {
            onRed++;
          }
        }
      }
    };
    sim.runUntil(Math.round(8.5 * TICKS_PER_HOUR));
    expect(held).toBeGreaterThan(0);
    expect(through).toBeGreaterThan(100);
    expect(onRed).toBe(0);
  }, 60_000);

  test('laid tram track gets the junctions it turns through lights, and trams keep to them', () => {
    const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
    const traffic = (sim as unknown as Inside).traffic;
    const streets = new Set(traffic.lanes.signals.plans.map((p) => p.node));
    for (const command of GRID_LINES) {
      sim.enqueue({ tick: sim.tick, command });
    }
    sim.step();
    const signals = traffic.signals;
    const nodes = signals.plans.map((p) => p.node);
    expect(nodes.filter((n) => !streets.has(n))).not.toEqual([]);
    expect([...streets].every((n) => nodes.includes(n))).toBe(true);
    let trams = 0;
    let onRed = 0;
    let held = 0;
    const run = traffic.run.bind(traffic);
    traffic.run = (): void => {
      run();
      const seconds = traffic.tick * SECONDS_PER_TICK;
      for (let s = 0; s < traffic.count; s++) {
        const d = traffic.edge[s] ?? 0;
        if (traffic.kind[s] !== VehicleKind.tram || (signals.planOf[d] ?? -1) < 0) {
          continue;
        }
        if (traffic.outHeld[s] === Held.signal) {
          held++;
        }
        if (traffic.outEdge[s] !== d) {
          trams++;
          const shown = signals.light(d, seconds);
          if (shown === Light.red || shown === Light.redAmber) {
            onRed++;
          }
        }
      }
    };
    sim.runUntil(Math.round(8.5 * TICKS_PER_HOUR));
    expect(trams).toBeGreaterThan(10);
    expect(held).toBeGreaterThan(0);
    expect(onRed).toBe(0);
  }, 60_000);
});
