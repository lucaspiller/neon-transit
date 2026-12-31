import { beforeAll, describe, expect, test } from 'vitest';
import type { Vec2 } from '@neon-transit/assets';
import { polygon } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab, heightAt, polygonCount, ROAD_TYPE } from '@neon-transit/core';
import { types } from '@neon-transit/roadlab/network.ts';
import { TEST_MAPS } from '@neon-transit/sim';
import { fitLot, lotRing } from '../fit.ts';
import { fitFrontage } from '../frontage.ts';
import { parkSites } from '../park-sites.ts';
import { allStreetThings, streetThingsInTile } from './placement.ts';
import type { StreetThing } from './types.ts';
import { STREET_THING_KINDS } from './types.ts';

const TILE = 128;

let city: City;
let things: StreetThing[];
let seconds: number;
beforeAll(() => {
  city = testCity(42);
  const start = performance.now();
  things = allStreetThings(city, TILE);
  seconds = (performance.now() - start) / 1000;
}, 120_000);

/** Things within `r` metres of a point, by a coarse grid built on first use. */
const grid = new Map<number, StreetThing[]>();
function near(x: number, y: number, r: number): StreetThing[] {
  if (grid.size === 0) {
    for (const t of things) {
      const key = Math.floor(t.y / 16) * 4096 + Math.floor(t.x / 16);
      grid.set(key, [...(grid.get(key) ?? []), t]);
    }
  }
  const out: StreetThing[] = [];
  for (let j = Math.floor((y - r) / 16); j <= Math.floor((y + r) / 16); j++) {
    for (let i = Math.floor((x - r) / 16); i <= Math.floor((x + r) / 16); i++) {
      out.push(...(grid.get(j * 4096 + i) ?? []));
    }
  }
  return out;
}

const count = (kind: StreetThing['kind']): number => things.filter((t) => t.kind === kind).length;

/** Every k-th thing, so the brute-force checks below stay quick. */
const sample = (every: number): StreetThing[] => things.filter((_, i) => i % every === 0);

describe('street thing placement', () => {
  test('places a few thousand things, each kind in a sane number', () => {
    expect(things.length).toBeGreaterThan(2000);
    expect(things.length).toBeLessThan(15_000);
    for (const kind of STREET_THING_KINDS) {
      expect(count(kind), kind).toBeGreaterThan(20);
    }
    // Parasols stand over tables, so never outnumber them.
    expect(count('parasol')).toBeLessThanOrEqual(count('cafeTable'));
    // Tables are thinned: well under a table for every shop.
    expect(count('cafeTable')).toBeLessThan(polygonCount(city.lots.polygons) / 2);
  });

  test('places a whole city in a few seconds at most', () => {
    expect(seconds).toBeLessThan(6);
  });

  test('is deterministic', () => {
    const again = allStreetThings(testCity(42), TILE);
    expect(again).toEqual(things);
  });

  test('does not depend on how the city is cut into tiles', () => {
    const key = (t: StreetThing): string => `${t.kind}:${t.x.toFixed(3)},${t.y.toFixed(3)}`;
    const coarse = allStreetThings(city, 256).map(key).sort();
    const fine = allStreetThings(city, 64).map(key).sort();
    expect(fine).toEqual(coarse);
    expect(coarse).toEqual(things.map(key).sort());
  });

  test('every thing is in the tile of its foot, once', () => {
    const cols = Math.ceil(city.size / TILE);
    let total = 0;
    for (let iy = 0; iy < cols; iy++) {
      for (let ix = 0; ix < cols; ix++) {
        for (const t of streetThingsInTile(city, ix, iy, TILE)) {
          expect(Math.floor(t.x / TILE)).toBe(ix);
          expect(Math.floor(t.y / TILE)).toBe(iy);
          total++;
        }
      }
    }
    expect(total).toBe(things.length);
    expect(streetThingsInTile(city, -1, 0, TILE)).toEqual([]);
    expect(streetThingsInTile(city, cols, 0, TILE)).toEqual([]);
  });

  test('hand-built maps get nothing', () => {
    const grid = TEST_MAPS.grid();
    expect(allStreetThings(grid, TILE)).toEqual([]);
    expect(streetThingsInTile(grid, 0, 0, TILE)).toEqual([]);
  });

  test('stands on the ground at a sane height, facing any way', () => {
    for (const t of things) {
      expect(Number.isFinite(t.x + t.y + t.z + t.turn + t.seed)).toBe(true);
      expect(t.z).toBeGreaterThan(-5);
      expect(t.z).toBeLessThan(200);
    }
  });

  test('nothing stands on a carriageway', () => {
    const { layout } = cityRoads(city);
    // Street segments by 32 m cell, with the half width of their street.
    const cell = 32;
    const grid = new Map<number, { a: Vec2; b: Vec2; half: number }[]>();
    layout.streets.forEach((street, e) => {
      const half = types[ROAD_TYPE[(city.edges.kind[e] ?? 0) as 0]].half;
      for (let i = 1; i < street.rows.length; i++) {
        const a = fromRoadLab(street.rows[i - 1]?.p ?? { x: 0, y: 0 });
        const b = fromRoadLab(street.rows[i]?.p ?? a);
        const x0 = Math.floor(Math.min(a.x, b.x) / cell);
        const x1 = Math.floor(Math.max(a.x, b.x) / cell);
        const y0 = Math.floor(Math.min(a.y, b.y) / cell);
        const y1 = Math.floor(Math.max(a.y, b.y) / cell);
        for (let j = y0; j <= y1; j++) {
          for (let k = x0; k <= x1; k++) {
            const list = grid.get(j * 4096 + k) ?? [];
            list.push({ a: [a.x, a.y], b: [b.x, b.y], half });
            grid.set(j * 4096 + k, list);
          }
        }
      }
    });
    for (const t of things) {
      const near = grid.get(Math.floor(t.y / cell) * 4096 + Math.floor(t.x / cell)) ?? [];
      for (const { a, b, half } of near) {
        const d = segmentDistance(t.x, t.y, a[0], a[1], b[0], b[1]);
        // A little slack: the road's edge is not exactly the centre line's offset on a bend.
        expect(d, `${t.kind} at ${t.x.toFixed(1)},${t.y.toFixed(1)}`).toBeGreaterThan(half - 0.3);
      }
    }
  });

  test('nothing stands in a park or square', () => {
    const rings = parkSites(city).map((site) => site.ring);
    for (const t of things) {
      for (const ring of rings) {
        expect(
          polygon.contains(ring, t.x, t.y),
          `${t.kind} at ${t.x.toFixed(1)},${t.y.toFixed(1)}`,
        ).toBe(false);
      }
    }
  });

  test('street furniture is on no lot, terrace things are on their own lot', () => {
    const rings = new Map<number, Vec2[]>();
    const ring = (lot: number): Vec2[] => {
      let r = rings.get(lot);
      if (r === undefined) {
        r = lotRing(city, lot);
        rings.set(lot, r);
      }
      return r;
    };
    const lots = polygonCount(city.lots.polygons);
    const boxes = Array.from({ length: lots }, (_, lot) => polygon.bounds(ring(lot)));
    for (const t of sample(3)) {
      const on: number[] = [];
      for (let lot = 0; lot < lots; lot++) {
        const b = boxes[lot] ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
        if (
          t.x >= b.minX &&
          t.x <= b.maxX &&
          t.y >= b.minY &&
          t.y <= b.maxY &&
          polygon.contains(ring(lot), t.x, t.y)
        ) {
          on.push(lot);
        }
      }
      if (t.lot === -1) {
        expect(on, `${t.kind} at ${t.x.toFixed(1)},${t.y.toFixed(1)}`).toEqual([]);
      } else {
        expect(on.every((lot) => lot === t.lot)).toBe(true);
      }
    }
  });

  test('terrace things stand at shops, outside their building', () => {
    const terrace = things.filter((t) => t.lot >= 0);
    expect(terrace.length).toBeGreaterThan(200);
    const kinds = new Set(terrace.map((t) => t.kind));
    expect([...kinds].sort()).toEqual(['aBoard', 'cafeTable', 'parasol']);
    for (const t of terrace) {
      expect(city.lots.uses.retail[t.lot] ?? 0).toBeGreaterThan(0);
      const fit = fitLot(city, t.lot);
      expect(['midrise', 'tenement']).toContain(fit?.archetype);
      const footprint = (fit?.input.footprint ?? []).map(([x, y]): Vec2 => [
        x + (fit?.x ?? 0),
        y + (fit?.y ?? 0),
      ]);
      expect(polygon.contains(footprint, t.x, t.y)).toBe(false);
    }
  });

  test('keeps every front path clear, steps and landing included', () => {
    // A path follows the street, so it may run skewed to the wall: check the fitted one.
    const width = { house: 1.2, tenement: 1.8, midrise: 2.4, tower: 3, shed: 3 };
    let paths = 0;
    const lots = polygonCount(city.lots.polygons);
    for (let lot = 0; lot < lots; lot += 3) {
      const fit = fitLot(city, lot);
      if (fit === undefined) {
        continue;
      }
      let high = -Infinity;
      for (const [x, y] of fit.input.footprint) {
        high = Math.max(high, heightAt(city, x + fit.x, y + fit.y));
      }
      const front = fitFrontage(city, fit, high);
      if (front === undefined) {
        continue;
      }
      paths++;
      const dx = -Math.sin(front.rotation);
      const dy = Math.cos(front.rotation);
      const half = width[front.input.style] / 2 + 0.25;
      for (const t of near(front.x, front.y, front.input.length + 4)) {
        if (t.kind === 'aBoard' || t.kind === 'parasol') {
          continue;
        }
        const d = segmentDistance(
          t.x,
          t.y,
          front.x,
          front.y,
          front.x + dx * front.input.length,
          front.y + dy * front.input.length,
        );
        expect(
          d,
          `${t.kind} at ${t.x.toFixed(1)},${t.y.toFixed(1)} by lot ${String(lot)}`,
        ).toBeGreaterThan(half);
      }
    }
    expect(paths).toBeGreaterThan(200);
  });

  test('tables seat 2 or 4, and each parasol stands over a table', () => {
    const tables = new Set<string>();
    for (const t of things) {
      if (t.kind === 'cafeTable') {
        expect([2, 4]).toContain(t.size);
        tables.add(`${t.x.toFixed(1)},${t.y.toFixed(1)}`);
      }
    }
    for (const t of things) {
      if (t.kind === 'parasol') {
        expect(tables.has(`${t.x.toFixed(1)},${t.y.toFixed(1)}`)).toBe(true);
      }
    }
  });

  test('keeps things apart', () => {
    const seen = new Map<number, StreetThing[]>();
    for (const t of things) {
      if (t.kind === 'parasol') {
        continue;
      }
      const key = Math.floor(t.y / 4) * 4096 + Math.floor(t.x / 4);
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          for (const o of seen.get(key + j * 4096 + i) ?? []) {
            expect(Math.hypot(t.x - o.x, t.y - o.y), `${t.kind} on ${o.kind}`).toBeGreaterThan(
              0.25,
            );
          }
        }
      }
      const list = seen.get(key);
      if (list === undefined) {
        seen.set(key, [t]);
      } else {
        list.push(t);
      }
    }
  });

  test('busy and quiet quarters differ: things are not spread evenly', () => {
    const cells = new Map<number, number>();
    for (const t of things) {
      const key = Math.floor(t.y / 100) * 100 + Math.floor(t.x / 100);
      cells.set(key, (cells.get(key) ?? 0) + 1);
    }
    const counts = [...cells.values()].sort((a, b) => a - b);
    const low = counts[Math.floor(counts.length * 0.2)] ?? 0;
    const high = counts[Math.floor(counts.length * 0.8)] ?? 0;
    expect(high).toBeGreaterThan(low * 1.3);
  });
});

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const sx = bx - ax;
  const sy = by - ay;
  const span = sx * sx + sy * sy;
  const t = span > 0 ? Math.min(1, Math.max(0, ((px - ax) * sx + (py - ay) * sy) / span)) : 0;
  return Math.hypot(px - (ax + sx * t), py - (ay + sy * t));
}
