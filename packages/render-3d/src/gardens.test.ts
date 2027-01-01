import { beforeAll, describe, expect, test } from 'vitest';
import { atDetail, polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { TEST_MAPS } from '@neon-transit/sim';
import { cityFits, lotFloor } from './floors.ts';
import { lotRing } from './fit.ts';
import { fitGarden } from './gardens.ts';
import { LAWN_MASK_SIZE, lawnMask, putWindow, texelWindow } from './lawn-mask.ts';

// A test map with houses, homes blocks with and without shops, and a tenement, in a second.
let city: City;
beforeAll(() => {
  city = TEST_MAPS.nightAvenue();
});

describe('gardens', () => {
  test('stay inside their lots, and only houses and homes blocks have them', () => {
    let gardens = 0;
    for (const fit of cityFits(city)) {
      if (fit === undefined) {
        continue;
      }
      const plot = fitGarden(city, fit, lotFloor(city, fit), () => lotFloor(city, fit));
      const homes = fit.input.use === 'homes' && !fit.input.retail;
      expect(plot !== undefined).toBe(
        fit.archetype === 'house' || (homes && ['tenement', 'midrise'].includes(fit.archetype)),
      );
      if (plot === undefined) {
        continue;
      }
      gardens++;
      const ring = polygon.inset(polygon.ccw(lotRing(city, fit.lot)), -0.5);
      for (const mesh of plot.parts.values()) {
        for (let i = 0; i < mesh.positions.length; i += 3) {
          const x = (mesh.positions[i] ?? 0) + fit.x;
          const y = (mesh.positions[i + 1] ?? 0) + fit.y;
          expect(polygon.contains(ring, x, y)).toBe(true);
        }
      }
    }
    expect(gardens).toBeGreaterThan(0);
  });

  test('have a hedge, shrubs or lamps at the full level', () => {
    const fit = cityFits(city).find((f) => f?.archetype === 'house');
    expect(fit).toBeDefined();
    if (fit === undefined) {
      return;
    }
    const size = (detail: string) =>
      atDetail(detail, () => fitGarden(city, fit, 0, () => 0))?.parts.size ?? 0;
    expect(size('full')).toBeGreaterThan(0);
  });

  test('the lawn mask marks some of the city and not all of it', () => {
    const mask = lawnMask(city);
    const lawn = mask.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
    expect(lawn).toBeGreaterThan(0);
    expect(lawn).toBeLessThan((LAWN_MASK_SIZE * LAWN_MASK_SIZE) / 2);
  });

  test("a window of the lawn mask is the whole mask's texels there", () => {
    const size = 256;
    const whole = lawnMask(city, size);
    const at = texelWindow(
      [city.size * 0.2, city.size * 0.3, city.size * 0.7, city.size * 0.6],
      city.size,
      size,
    );
    const patched = whole.slice();
    patched.fill(0);
    putWindow(patched, size, at, lawnMask(city, size, at));
    let lawn = 0;
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const inside = i >= at.i && i < at.i + at.w && j >= at.j && j < at.j + at.h;
        const v = patched[j * size + i] ?? 0;
        expect(v).toBe(inside ? whole[j * size + i] : 0);
        lawn += v > 0 ? 1 : 0;
      }
    }
    expect(lawn).toBeGreaterThan(0);
  });
});
