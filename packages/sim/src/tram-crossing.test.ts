import { TICKS_PER_HOUR } from '@neon-transit/core';
import { expect, test } from 'vitest';
import { AgentKind } from './sim-output.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, setUpTestMap, testMapOptions } from './test-maps.ts';
import { TRAM_CARS } from './tuning.ts';

/** Half length and half width, metres, of a tram car and of a car, for telling when they overlap. */
const TRAM_HALF = { long: 3.8, wide: 1.15 };
const CAR_HALF = { long: 2.1, wide: 0.85 };

test('cars turning in a junction give way to a tram on its rails instead of driving into it', () => {
  const sim = setUpTestMap(
    new Simulation(TEST_MAPS.townLines(), undefined, testMapOptions(undefined, 'townLines')),
    'townLines',
  );
  sim.runUntil(7 * TICKS_PER_HOUR);
  const hits = new Set<string>();
  while (sim.tick < 8 * TICKS_PER_HOUR) {
    sim.step();
    if (sim.tick % 2 !== 0) {
      continue;
    }
    const o = sim.output();
    for (let b = 0; b < o.busCount; b++) {
      if (o.busTram[b] !== 1) {
        continue;
      }
      for (let c = 0; c < TRAM_CARS; c++) {
        const k = 4 * (b * TRAM_CARS + c);
        const tx = o.tramCars[k] ?? 0;
        const ty = o.tramCars[k + 1] ?? 0;
        const h = o.tramCars[k + 3] ?? 0;
        for (let a = 0; a < o.agentCount; a++) {
          const kind = o.agentKind[a];
          if (kind !== AgentKind.car && kind !== AgentKind.stuckCar) {
            continue;
          }
          const dx = (o.agentX[a] ?? 0) - tx;
          const dy = (o.agentY[a] ?? 0) - ty;
          if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
            continue;
          }
          const g = o.agentHeading[a] ?? 0;
          // Separating axes: apart along any of the four, they don't touch.
          const apart = (ax: number, ay: number): boolean => {
            const reach = (angle: number, half: { long: number; wide: number }): number =>
              half.long * Math.abs(Math.cos(angle) * ax + Math.sin(angle) * ay) +
              half.wide * Math.abs(-Math.sin(angle) * ax + Math.cos(angle) * ay);
            return Math.abs(dx * ax + dy * ay) > reach(h, TRAM_HALF) + reach(g, CAR_HALF);
          };
          const axes = [h, h + Math.PI / 2, g, g + Math.PI / 2];
          if (!axes.some((t) => apart(Math.cos(t), Math.sin(t)))) {
            hits.add(`car ${String(o.agentId[a])} and tram ${String(b)}`);
          }
        }
      }
    }
  }
  expect([...hits]).toEqual([]);
  expect(sim.output().busCount).toBeGreaterThan(0);
}, 60_000);
