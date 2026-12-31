import { beforeAll, describe, expect, test } from 'vitest';
import { DETAILS, polygon } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { City } from '@neon-transit/core';
import { BlockKind, dominantUse, polygonCount } from '@neon-transit/core';
import { tileJobs, TILE_SIZE } from './buildings.ts';
import { fitLot } from './fit.ts';
import { isParkLot, parkSites, roadSurfaceRings } from './park-sites.ts';
import { terrainJobs } from './terrain.ts';
import { tileSources } from './tile-sources.ts';

let city: City;
beforeAll(() => {
  city = testCity(42);
});

describe('park sites', () => {
  test('one per park and square block, counter-clockwise, the same on a fresh load', () => {
    const sites = parkSites(city);
    const blocks: number[] = [];
    city.blocks.kind.forEach((kind, b) => {
      if (kind === BlockKind.park || kind === BlockKind.square) {
        blocks.push(b);
      }
    });
    expect(sites.map((s) => s.block)).toEqual(blocks);
    expect(sites.filter((s) => s.kind === 'park').length).toBeGreaterThan(10);
    for (const site of sites) {
      expect(polygon.signedArea(site.ring)).toBeGreaterThan(150);
      expect(site.kind).toBe(city.blocks.kind[site.block] === BlockKind.park ? 'park' : 'square');
    }
    const again = parkSites(testCity(42));
    expect(again.map((s) => [s.block, s.seed, s.ring, s.entrances])).toEqual(
      sites.map((s) => [s.block, s.seed, s.ring, s.entrances]),
    );
  });

  test('keep off every road: no point of a ring or its inside is on a carriageway or pavement', () => {
    const roads = roadSurfaceRings(city).map((ring) => ({ ring, box: polygon.bounds(ring) }));
    const onRoad = (x: number, y: number): boolean =>
      roads.some(
        ({ ring, box }) =>
          x >= box.minX &&
          x <= box.maxX &&
          y >= box.minY &&
          y <= box.maxY &&
          polygon.contains(ring, x, y),
      );
    let checked = 0;
    for (const site of parkSites(city)) {
      const { ring } = site;
      for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i] ?? [0, 0];
        const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
        const n = Math.ceil(Math.hypot(bx - ax, by - ay));
        for (let k = 0; k < n; k++) {
          expect(onRoad(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n)).toBe(false);
          checked++;
        }
      }
      const box = polygon.bounds(ring);
      for (let y = box.minY; y < box.maxY; y += 4) {
        for (let x = box.minX; x < box.maxX; x += 4) {
          if (polygon.contains(ring, x, y)) {
            expect(onRoad(x, y)).toBe(false);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000);
  });

  test('lie on the ground the terrain mesh draws, earthworks and all', () => {
    const jobs = terrainJobs(city);
    const site = parkSites(city).find((s) => s.kind === 'park') ?? parkSites(city)[0];
    if (site === undefined) {
      throw new Error('seed 42 has no parks');
    }
    const box = polygon.bounds(site.ring);
    let compared = 0;
    for (let n = 0; n < jobs.count * jobs.count; n++) {
      const chunk = jobs.chunk(n, 0);
      const [x0, y0, , x1, y1] = chunk.box;
      if (x1 < box.minX || x0 > box.maxX || y1 < box.minY || y0 > box.maxY) {
        continue;
      }
      const p = chunk.positions;
      for (let v = 0; v < p.length; v += 3) {
        const x = p[v] ?? 0;
        const y = p[v + 1] ?? 0;
        if (polygon.contains(site.ring, x, y)) {
          expect(Math.abs(site.heightAt(x, y) - (p[v + 2] ?? 0))).toBeLessThan(1e-3);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(100);
    // And on its grid: the finest chunk's vertices are where the site's grid says.
    const grid = site.terrain;
    const first = jobs.chunk(0, 0).positions;
    expect(grid).toBeDefined();
    expect(Math.abs((((first[0] ?? 0) - (grid?.x0 ?? 0)) / (grid?.spacing ?? 1)) % 1)).toBeLessThan(
      1e-6,
    );
    expect(Math.abs((((first[1] ?? 0) - (grid?.y0 ?? 0)) / (grid?.spacing ?? 1)) % 1)).toBeLessThan(
      1e-6,
    );
  }, 30_000);
});

describe('park lots', () => {
  test('get no building, and every other lot is fitted as before', () => {
    let park = 0;
    let other = 0;
    let fittedOther = 0;
    for (let lot = 0; lot < polygonCount(city.lots.polygons); lot++) {
      if (isParkLot(city, lot)) {
        park++;
        expect(fitLot(city, lot)).toBeUndefined();
      } else if (dominantUse(city.lots, lot) !== undefined) {
        other++;
        fittedOther += fitLot(city, lot) === undefined ? 0 : 1;
      }
    }
    // Seed 42 has about a hundred lots in its parks; they used to be drawn as houses.
    expect(park).toBeGreaterThan(50);
    // Only slivers go unbuilt elsewhere.
    expect(fittedOther / other).toBeGreaterThan(0.97);
  });
});

describe('parks in the building tiles', () => {
  test('every site lands in exactly one tile, drawn at every level with the same lights', () => {
    const cols = Math.ceil(city.size / TILE_SIZE);
    const [parks] = tileSources(city, TILE_SIZE, cols);
    let total = 0;
    for (let t = 0; t < cols * cols; t++) {
      total += parks?.count(t) ?? 0;
    }
    expect(total).toBe(parkSites(city).length);

    // The tile with the most parks: built with the city, so it carries their lamps' light.
    let busiest = 0;
    for (let t = 0; t < cols * cols; t++) {
      if ((parks?.count(t) ?? 0) > (parks?.count(busiest) ?? 0)) {
        busiest = t;
      }
    }
    const jobs = tileJobs(city);
    const done = jobs.build(busiest);
    expect(done.tile?.extras['parks']).toBe(parks?.count(busiest));
    expect(done.tile?.lights.length).toBeGreaterThan(0);
    // Finer levels cost more, and none is empty.
    const triangles = DETAILS.map((detail) => {
      let sum = 0;
      for (const mesh of jobs.buildAt(busiest, detail).values()) {
        sum += mesh.positions.length / 9;
      }
      return sum;
    });
    for (let level = 1; level < triangles.length; level++) {
      expect(triangles[level]).toBeLessThan(triangles[level - 1] ?? 0);
    }
  }, 60_000);
});
