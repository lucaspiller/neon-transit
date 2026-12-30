import { describe, expect, test } from 'vitest';
import { frontage, triangleCount } from '@neon-transit/assets';
import { polygonCount } from '@neon-transit/core';
import { Simulation, TEST_MAPS } from '@neon-transit/sim';
import { tileJobs } from './buildings.ts';
import { fitLot } from './fit.ts';
import { fitFrontage } from './frontage.ts';

const city = TEST_MAPS.grid();
const { zones } = new Simulation(city, undefined, { population: 0 });

describe('frontages', () => {
  const lots = Array.from({ length: polygonCount(city.lots.polygons) }, (_, lot) => lot);
  const fits = lots.flatMap((lot) => {
    const fit = fitLot(city, lot);
    return fit === undefined ? [] : [fit];
  });

  test('every house set back from its street gets a path', () => {
    const houses = fits.filter((fit) => fit.archetype === 'house');
    expect(houses.length).toBeGreaterThan(0);
    for (const fit of houses) {
      expect(fitFrontage(city, fit, 10), `lot ${String(fit.lot)}`).toBeDefined();
    }
  });

  test("paths start at the door the simulation's walkers use", () => {
    for (const fit of fits) {
      const front = fitFrontage(city, fit, 10);
      if (front === undefined) {
        continue;
      }
      // The sim's door is just inside the lot's front; the path starts on the wall.
      const gap = Math.hypot(
        front.x - (zones.doorX[fit.lot] ?? 0),
        front.y - (zones.doorY[fit.lot] ?? 0),
      );
      expect(gap, `lot ${String(fit.lot)}`).toBeLessThan(1.5);
    }
  });

  test('builds paving for every fitted frontage', () => {
    for (const fit of fits) {
      const front = fitFrontage(city, fit, 10);
      if (front !== undefined) {
        expect(triangleCount(frontage(front.input))).toBeGreaterThan(0);
      }
    }
  });

  test('only the nearer tile levels draw them', () => {
    const jobs = tileJobs(city);
    const keys = (detail: 'full' | 'medium' | 'low' | 'lowest'): string[] =>
      Array.from({ length: jobs.count }, (_, t) => [...jobs.buildAt(t, detail).keys()]).flat();
    expect(keys('full').some((key) => key.startsWith('front:'))).toBe(true);
    expect(keys('medium').some((key) => key.startsWith('front:'))).toBe(true);
    expect(keys('low').some((key) => key.startsWith('front:'))).toBe(false);
    expect(keys('lowest').some((key) => key.startsWith('front:'))).toBe(false);
  });
});
