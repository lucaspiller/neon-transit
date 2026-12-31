import { SECONDS_PER_TICK, TICKS_PER_HOUR } from '@neon-transit/core';
import { ALL_RED } from '@neon-transit/roadlab/priority.ts';
import { describe, expect, test } from 'vitest';
import type { StreetLanes } from './lanes.ts';
import { Turn } from './lanes.ts';
import { Light, MIN_WALK, lightOf, walkOf } from './signals.ts';
import { CitizenFlag } from './citizens.ts';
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
      clears: [0, 0],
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

  test("walkers' green ends its clearance before their traffic's red does, keeping MIN_WALK", () => {
    const plan = {
      node: 0,
      cycle: 41,
      offset: 0,
      starts: [0, 25],
      greens: [21, 12],
      arms: [0, 1],
      phases: [0, 1],
      clears: [0, 0],
    };
    // Phase 0 has plain red from 24 to 39: 15 seconds.
    const walk = (clear: number): number[] =>
      [20, 24, 28.9, 30.9, 31, 38.9].map((t) => walkOf(plan, 0, clear, t));
    const { green, red } = Light;
    expect(walk(0)).toEqual([red, green, green, green, green, green]);
    expect(walk(8)).toEqual([red, green, green, green, red, red]);
    // Longer than the red allows: still MIN_WALK of green.
    expect(walk(30)).toEqual([red, green, green, red, red, red]);
    expect(MIN_WALK).toBe(5);
  });

  test('on the grid, nobody drives into a junction past the all-red, cars wait at the lights, and some rush the amber', () => {
    const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
    const traffic = (sim as unknown as Inside).traffic;
    const lanes: StreetLanes = traffic.lanes;
    expect(lanes.signals.plans.length).toBeGreaterThan(0);
    let onRed = 0;
    let onAmber = 0;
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
          // The second of red all round is the slack for drivers who rushed an amber and just missed it.
          const red = (light: number): boolean => light === Light.red || light === Light.redAmber;
          if (
            red(lanes.signals.light(d, seconds)) &&
            red(lanes.signals.light(d, seconds - ALL_RED))
          ) {
            onRed++;
          }
          if (lanes.signals.light(d, seconds) === Light.amber) {
            onAmber++;
          }
        }
      }
    };
    sim.runUntil(Math.round(8.5 * TICKS_PER_HOUR));
    expect(held).toBeGreaterThan(0);
    expect(through).toBeGreaterThan(100);
    expect(onRed).toBe(0);
    expect(onAmber).toBeGreaterThan(30);
  }, 60_000);

  test('left turns on green wait inside the junction for oncoming traffic, holding none of it up', () => {
    const run = (creep: boolean): { waits: number; straightGiveWay: number } => {
      const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
      const traffic = (sim as unknown as Inside).traffic;
      const { signals } = traffic.lanes;
      if (!creep) {
        traffic.junctions.creep.enters = (): boolean => false;
        traffic.junctions.creep.holdAt = (): number => Infinity;
      }
      let waits = 0;
      let straightGiveWay = 0;
      const step = traffic.run.bind(traffic);
      traffic.run = (): void => {
        step();
        const seconds = traffic.tick * SECONDS_PER_TICK;
        for (let s = 0; s < traffic.count; s++) {
          const d = traffic.edge[s] ?? 0;
          const from = traffic.from[s] ?? -1;
          if ((traffic.along[s] ?? 0) < 0 && from >= 0) {
            if (traffic.junctions.creep.waiting(s, traffic.net.head[from] ?? 0)) {
              waits++;
            }
          } else if (
            traffic.outHeld[s] === Held.giveWay &&
            signals.light(d, seconds) === Light.green &&
            traffic.lanes.turnKind(d, traffic.next[s] ?? -1) === Turn.straight
          ) {
            straightGiveWay++;
          }
        }
      };
      sim.runUntil(Math.round(8.5 * TICKS_PER_HOUR));
      return { waits, straightGiveWay };
    };
    const on = run(true);
    const off = run(false);
    expect(off.waits).toBe(0);
    expect(on.waits).toBeGreaterThan(100);
    // Cars going straight giving way on green swing by a third either way with the crowd and the
    // lots, creeping or not: creeping mustn't add a lot of them.
    expect(on.straightGiveWay).toBeLessThanOrEqual(off.straightGiveWay * 1.5);
  }, 60_000);

  test('laid tram track gets the junctions it turns through lights, and trams keep to them', () => {
    const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
    const streets = new Set(
      (sim as unknown as Inside).traffic.lanes.signals.plans.map((p) => p.node),
    );
    for (const command of GRID_LINES) {
      sim.enqueue({ tick: sim.tick, command });
    }
    sim.step();
    // Placing the depots rebuilt the city, and its traffic with it.
    const traffic = (sim as unknown as Inside).traffic;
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

  test('walkers at the lights cross only while the traffic along their street has red', () => {
    const sim = new Simulation(TEST_MAPS.grid());
    const signals = (sim as unknown as Inside).traffic.lanes.signals;
    const ctz = sim.citizens;
    let waiting = new Uint8Array(ctz.count);
    let stepped = 0;
    let onRed = 0;
    while (sim.tick < Math.round(8.5 * TICKS_PER_HOUR)) {
      const seconds = sim.tick * SECONDS_PER_TICK;
      sim.step();
      const now = new Uint8Array(ctz.count);
      for (let c = 0; c < ctz.count; c++) {
        const hold = ctz.crossing[c] ?? 0;
        now[c] = hold !== 0 && ((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0 ? 1 : 0;
        const arm = hold >> 2;
        if (
          waiting[c] === 1 &&
          now[c] === 0 &&
          hold !== 0 &&
          (signals.planOf[arm ^ 1] ?? -1) >= 0
        ) {
          stepped++;
          if (signals.light(arm ^ 1, seconds) !== Light.red) {
            onRed++;
          }
        }
      }
      waiting = now;
    }
    expect(stepped).toBeGreaterThan(20);
    expect(onRed).toBe(0);
  }, 60_000);
});
