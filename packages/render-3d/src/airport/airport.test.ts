import { describe, expect, test } from 'vitest';
import { DETAILS, polygon, triangleCount } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { Vec2 } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { polygonRange } from '@neon-transit/core';
import { buildAirfield } from './build.ts';
import { airfield, toWorld } from './layout.ts';

function ring(polygons: City['lots']['polygons'], i: number): Vec2[] {
  const [begin, end] = polygonRange(polygons, i);
  const out: Vec2[] = [];
  for (let k = begin; k < end; k++) {
    out.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
  }
  return out;
}

describe('airfield', () => {
  for (const seed of [42, 7, 1] as const) {
    test(`seed ${String(seed)}: runway, apron and aircraft sit in the field, clear of every lot`, () => {
      const city = testCity(seed);
      const field = airfield(city);
      expect(field).toBeDefined();
      if (field === undefined) {
        return;
      }
      const block = ring(city.blocks.polygons, field.block);
      const lots: Vec2[][] = [];
      city.lots.block.forEach((b, l) => {
        if (b === field.block) {
          lots.push(ring(city.lots.polygons, l));
        }
      });
      const clear = (a: number, b: number): void => {
        const [x, y] = toWorld(field, a, b);
        expect(polygon.contains(block, x, y)).toBe(true);
        for (const lot of lots) {
          expect(polygon.contains(lot, x, y)).toBe(false);
        }
      };
      const { runway, apron, parallel } = field;
      expect(runway.a1 - runway.a0).toBeGreaterThan(150);
      for (const a of [runway.a0, runway.a1, (runway.a0 + runway.a1) / 2]) {
        for (const s of [-1, 1]) {
          clear(a, runway.b + (s * runway.width) / 2);
        }
      }
      if (apron !== undefined) {
        for (const a of [apron.a0, apron.a1]) {
          for (const b of [apron.b0, apron.b1]) {
            clear(a, b);
          }
        }
      }
      const fc = field.forecourt;
      if (seed === 42) {
        // The forecourt reaches the terminal lot's edge: paved at its far edge, lot a metre on.
        expect(fc).toBeDefined();
      }
      if (fc !== undefined) {
        for (let a = fc.a0; a <= fc.a1; a += 4) {
          const p = fc.b1 + fc.slope * (a - fc.a0);
          clear(a, p);
          const [x, y] = toWorld(field, a, p + 1);
          expect(lots.some((lot) => polygon.contains(lot, x, y))).toBe(true);
        }
      }
      if (parallel !== undefined) {
        for (const a of [parallel.a0, parallel.a1]) {
          for (const s of [-1, 1]) {
            clear(a, parallel.b + (s * parallel.width) / 2);
          }
        }
      }
      for (const plane of field.aircraft) {
        for (const [da, db] of [
          [-14, -14],
          [14, -14],
          [14, 14],
          [-14, 14],
          [0, 15],
        ] as const) {
          clear(plane.a + da, plane.b + db);
        }
      }
      // Same again on a second call.
      expect(airfield(city)).toEqual(field);
    });
  }

  test('triangles per level', () => {
    const field = airfield(testCity(42));
    expect(field).toBeDefined();
    if (field === undefined) {
      return;
    }
    const counts = DETAILS.map((d) => triangleCount(buildAirfield(field, 0, d)));
    expect(counts[3]).toBeLessThan(800);
    expect(counts[0]).toBeLessThan(6000);
    expect(counts[3]).toBeLessThan(counts[0] ?? 0);
  });
});
