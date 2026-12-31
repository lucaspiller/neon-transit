import type { City } from '@neon-transit/core';
import { beforeAll, describe, expect, test } from 'vitest';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { TILE_SIZE } from '../buildings.ts';
import { allStreetThings } from './placement.ts';
import { createMaterials } from '@neon-transit/assets';
import { CafeCrowd, cafeSitters } from './sitters.ts';

let city: City;
beforeAll(() => {
  city = testCity(42);
}, 120_000);

describe('café sitters', () => {
  test('sit at some café tables, each on a chair facing its table, the same every time', () => {
    const tables = allStreetThings(city, TILE_SIZE).filter((t) => t.kind === 'cafeTable');
    const sitters = cafeSitters(city, TILE_SIZE);
    expect(sitters.length).toBeGreaterThan(tables.length * 0.3);
    expect(sitters.length).toBeLessThan(tables.length * 1.5);
    expect(cafeSitters(city, TILE_SIZE)).toEqual(sitters);
    for (const s of sitters) {
      const table = tables.find((t) => Math.hypot(t.x - s.x, t.y - s.y) < 0.85);
      expect(table).toBeDefined();
      if (table === undefined) {
        continue;
      }
      expect(s.z).toBe(table.z);
      // Facing the table: the heading points from the seat back to its middle.
      const toTable = Math.atan2(table.y - s.y, table.x - s.x);
      expect(
        Math.abs(Math.atan2(Math.sin(s.heading - toTable), Math.cos(s.heading - toTable))),
      ).toBeLessThan(0.01);
    }
  });

  test("leave with their café's terrace when a depot clears its lot", () => {
    const sitters = cafeSitters(city, TILE_SIZE);
    const lot = sitters[0]?.lot ?? -1;
    const there = sitters.filter((s) => s.lot === lot).length;
    expect(there).toBeGreaterThan(0);
    const crowd = new CafeCrowd(city, TILE_SIZE, createMaterials());
    expect(crowd.stats.people).toBe(sitters.length);
    crowd.setCleared([lot]);
    expect(crowd.stats.people).toBe(sitters.length - there);
    crowd.setCleared([]);
    expect(crowd.stats.people).toBe(sitters.length);
    crowd.dispose();
  });
});
