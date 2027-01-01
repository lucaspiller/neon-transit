import type { City } from '@neon-transit/core';
import { StreetFlag } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Command } from './commands.ts';
import { Simulation } from './simulation.ts';
import { tinyCity } from './test-city.ts';
import { BusMode } from './transit.ts';
import { BUS_BODY } from './tuning.ts';

/** A straight street east along y = 60 in six 150 m blocks, with two lots north of the third block, side by side, big enough for a depot. */
function street(): City {
  const nodes: [number, number, number][] = Array.from({ length: 7 }, (_, i) => [
    75 + 150 * i,
    60,
    0,
  ]);
  return tinyCity(
    nodes,
    Array.from({ length: 6 }, (_, i) => ({ from: i, to: i + 1 })),
    [
      { x: 435, y: 10, front: 2, uses: { industry: 5 }, side: 30, sideY: 70 },
      { x: 465, y: 10, front: 2, uses: { industry: 5 }, side: 30, sideY: 70 },
    ],
  );
}

function run(sim: Simulation, commands: readonly Command[]): void {
  for (const command of commands) {
    sim.enqueue({ tick: sim.tick, command });
  }
  sim.step();
}

/** A line along the street from a depot with `count` buses, at `headway` seconds. */
function withLine(count: number, headway: number): Simulation {
  const sim = new Simulation(street(), undefined, { population: 0 });
  run(sim, [
    { type: 'placeStop', x: 150, y: 62, side: -1 },
    { type: 'placeStop', x: 900, y: 62, side: -1 },
    { type: 'placeDepot', x: 450, y: 10 },
    { type: 'buyBuses', depot: 0, count },
    { type: 'createLine', stops: [0, 1] },
    { type: 'setLineHeadway', line: 0, headway, periods: [headway, headway, headway, headway] },
  ]);
  return sim;
}

describe('buses on a depot road', () => {
  test('drive out of the shed along the depot road to the street, and back in', () => {
    const sim = withLine(1, 600);
    const depot = () => sim.output().transit.depots[0];
    const from = (
      out: { busX: ArrayLike<number>; busY: ArrayLike<number> },
      x: number | undefined,
      y: number | undefined,
    ): number => Math.hypot((out.busX[0] ?? 0) - (x ?? 0), (out.busY[0] ?? 0) - (y ?? 0));
    // Step to the first tick the bus is out: it comes off the end of the road, inside the shed.
    while (sim.output().busCount === 0) {
      sim.step();
    }
    const road = depot()?.road ?? -1;
    expect((sim.city.edges.flags[road] ?? 0) & StreetFlag.depot).toBe(StreetFlag.depot);
    expect(from(sim.output(), depot()?.endX, depot()?.endY)).toBeLessThan(8);
    // All of it, nose too, starts inside the shed: it drives out, not appears in the doorway.
    const shed = depot()?.shed;
    const out = sim.output();
    const middleOut =
      ((out.busX[0] ?? 0) - (shed?.x ?? 0)) * -(shed?.dx ?? 0) +
      ((out.busY[0] ?? 0) - (shed?.y ?? 0)) * -(shed?.dy ?? 0) -
      (shed?.depth ?? 0) / 2;
    expect(middleOut + BUS_BODY.front).toBeLessThan(-2);
    expect(middleOut - BUS_BODY.back).toBeGreaterThan(-(shed?.depth ?? 0));
    // It reaches the junction with the street, and is on its line.
    let atGate = false;
    for (let k = 0; k < 40 * 20 && !atGate; k++) {
      sim.step();
      atGate = from(sim.output(), depot()?.gateX, depot()?.gateY) < 8;
    }
    expect(atGate).toBe(true);
    expect(sim.output().busMode[0]).toBe(BusMode.out);
    sim.runUntil(sim.tick + 30 * 120);
    expect(sim.output().busMode[0]).toBe(BusMode.line);
    // Sent home, it drives back down the road and parks in the shed.
    run(sim, [
      { type: 'setLineDepot', line: 0, depot: 0 },
      { type: 'removeLine', line: 0 },
    ]);
    let last = sim.output();
    while (sim.output().busCount > 0) {
      last = sim.output();
      sim.step();
    }
    expect(from(last, depot()?.endX, depot()?.endY)).toBeLessThan(12);
    expect(depot()?.inDepot).toBe(1);
  });

  test('leaving one after another never stand on top of each other', () => {
    const sim = withLine(4, 40);
    let drawn = 0;
    for (let k = 0; k < 20 * 300; k++) {
      sim.step();
      const out = sim.output();
      drawn = Math.max(drawn, out.busCount);
      for (let a = 0; a < out.busCount; a++) {
        for (let b = a + 1; b < out.busCount; b++) {
          // Those on their way from the depot (the terminus turns two round together).
          if (out.busMode[a] !== BusMode.out || out.busMode[b] !== BusMode.out) {
            continue;
          }
          const gap = Math.hypot(
            (out.busX[a] ?? 0) - (out.busX[b] ?? 0),
            (out.busY[a] ?? 0) - (out.busY[b] ?? 0),
          );
          expect(gap).toBeGreaterThan(4);
        }
      }
    }
    expect(drawn).toBeGreaterThan(1);
  });
});
