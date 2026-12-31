import { describe, expect, test } from 'vitest';
import { forecourtPaving, frontage, triangleCount } from '@neon-transit/assets';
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
    // Frontages are on lots; parks and trees share their solid set, on none.
    const onLots = (detail: 'full' | 'medium' | 'low' | 'lowest'): boolean =>
      Array.from({ length: jobs.count }, (_, t) => [...jobs.buildAt(t, detail)])
        .flat()
        .some(
          ([key, mesh]) => key.startsWith('front:') && (mesh.lots?.some((lot) => lot > 0) ?? false),
        );
    expect(onLots('full')).toBe(true);
    expect(onLots('medium')).toBe(true);
    // Far off, only forecourts' paving: broad and pale, it shows from any distance.
    expect(onLots('low')).toBe(true);
    expect(onLots('lowest')).toBe(true);
  });

  test('a forecourt is the same slabs at every level, a path has none far off', () => {
    let forecourts = 0;
    for (const fit of fits) {
      const front = fitFrontage(city, fit, 10);
      const far = front && forecourtPaving(front.input);
      if (front === undefined || far === undefined) {
        continue;
      }
      forecourts++;
      const near = frontage(front.input).parts.get('paving');
      expect(far.parts.get('paving')?.positions, `lot ${String(fit.lot)}`).toEqual(near?.positions);
      expect(far.parts.get('paving')?.colors).toEqual(near?.colors);
      expect(far.lights).toEqual([]);
    }
    expect(forecourts).toBeGreaterThan(0);
  });
});
