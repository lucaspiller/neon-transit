import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { heightAt } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { createLandscape } from './surroundings-field.ts';
import { createForest } from './surroundings-trees.ts';
import { createVillages } from './surroundings-villages.ts';

const city = testCity(1);
const land = createLandscape(city);

describe('surroundings', () => {
  test("the land meets the city: its height at the edge is the city's own", () => {
    for (let t = 0; t <= city.size; t += city.size / 12) {
      for (const [x, y] of [
        [t, 0],
        [t, city.size],
        [0, t],
        [city.size, t],
      ] as const) {
        expect(land.height(x, y)).toBeCloseTo(heightAt(city, x, y), 5);
      }
    }
  });

  test('is the same every time and rises to hills far out', () => {
    const again = createLandscape(city);
    let high = -Infinity;
    for (let a = 0; a < 40; a++) {
      const x = city.size / 2 + Math.cos(a) * 6500;
      const y = city.size / 2 + Math.sin(a) * 6500;
      expect(again.height(x, y)).toBe(land.height(x, y));
      high = Math.max(high, land.height(x, y));
    }
    expect(high).toBeGreaterThan(80);
  });

  test('the forest is a handful of draws and well under the triangle budget', () => {
    const forest = createForest(land, city.seed & 0xffff, city.size, {} as never);
    expect(forest.stats.draws).toBeLessThanOrEqual(24);
    expect(forest.stats.triangles).toBeGreaterThan(0);
    expect(forest.stats.triangles).toBeLessThan(300_000);
    forest.dispose();
  });

  test('villages stand on dry land away from the city, and are hidden by day', () => {
    const villages = createVillages(land, city.seed & 0xffff, city.size);
    for (const [x, y] of villages.centres) {
      expect(land.outside(x, y)).toBeGreaterThan(600);
      expect(land.height(x, y)).toBeGreaterThan(0);
    }
    villages.setDay(true);
    expect(villages.root.visible).toBe(false);
    villages.dispose();
  });
});
