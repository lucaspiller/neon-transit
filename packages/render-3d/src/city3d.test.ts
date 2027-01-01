import { beforeAll, describe, expect, test } from 'vitest';
import {
  atDetail,
  faceLight,
  polygon,
  triangleCount,
  sizeOf,
  tenement,
} from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { City } from '@neon-transit/core';
import { polygonCount } from '@neon-transit/core';
import { buildTiles, TILE_SIZE } from './buildings.ts';
import { buildLot, chooseArchetype, fitLot, lotRing, lotSeed } from './fit.ts';
import { lampPools, lightPools, placeLamps, signSources } from './lamps.ts';
import { buildLightMap } from './lightmap.ts';
import { ROAD_DETAIL, roadJobs } from './roads.ts';
import { TERRAIN_STEPS, terrainJobs } from './terrain.ts';

let city: City;
beforeAll(() => {
  city = testCity(1);
});

describe('fitting lots', () => {
  test('archetypes follow use, density and plot shape', () => {
    expect(chooseArchetype('industry', 0.9, 2000, 40)).toBe('shed');
    expect(chooseArchetype('office', 0.95, 800, 30)).toBe('tower');
    expect(chooseArchetype('office', 0.95, 300, 12)).toBe('midrise');
    expect(chooseArchetype('homes', 0.2, 400, 20)).toBe('house');
    expect(chooseArchetype('homes', 0.7, 200, 10)).toBe('tenement');
    expect(chooseArchetype('homes', 0.7, 900, 30)).toBe('midrise');
  });

  test('every footprint sits inside its lot, faces a real edge and is counter-clockwise', () => {
    const lots = polygonCount(city.lots.polygons);
    let fitted = 0;
    for (let lot = 0; lot < lots; lot += 7) {
      const fit = fitLot(city, lot);
      if (fit === undefined) {
        continue;
      }
      fitted++;
      const ring = lotRing(city, lot);
      const { footprint, front } = fit.input;
      expect(polygon.signedArea(footprint)).toBeGreaterThan(0);
      expect(front).toBeGreaterThanOrEqual(0);
      expect(front).toBeLessThan(footprint.length);
      // Inset footprints of convex lots: every corner inside, with a hair of slack.
      for (const [x, y] of footprint) {
        const inside = polygon.contains(polygon.inset(ring, -0.01), x + fit.x, y + fit.y);
        expect(inside, `lot ${String(lot)} corner ${String(x)}, ${String(y)}`).toBe(true);
      }
    }
    expect(fitted).toBeGreaterThan(500);
  });

  test('a lot always gets the same building', () => {
    const fit = fitLot(city, 42);
    expect(fit).toEqual(fitLot(city, 42));
    if (fit !== undefined) {
      expect(triangleCount(buildLot(fit))).toBe(triangleCount(buildLot(fit)));
    }
    expect(lotSeed(city, 1)).toBe(lotSeed(city, 1));
    expect(lotSeed(city, 1)).not.toBe(lotSeed(city, 2));
  });

  test('low detail keeps the outline and loses triangles', () => {
    const input = fitLot(city, 42)?.input;
    expect(input).toBeDefined();
    if (input === undefined) {
      return;
    }
    const full = tenement(input);
    const low = atDetail('medium', () => tenement(input));
    expect(triangleCount(low)).toBeLessThan(triangleCount(full));
    // Within a shop step's depth: a 12 cm ledge at the door goes at 100 m.
    for (const [axis, size] of sizeOf(low).entries()) {
      expect(size).toBeCloseTo(sizeOf(full)[axis] ?? 0, 0);
    }
  });
});

describe('city geometry', () => {
  test('buildings tile the city, each lot once, within budget', () => {
    let buildings = 0;
    let tiles = 0;
    const cols = Math.ceil(city.size / TILE_SIZE);
    const stats = buildTiles(city, (tile) => {
      tiles++;
      buildings += tile.buildings;
      expect(tile.ix).toBeLessThan(cols);
      expect(tile.iy).toBeLessThan(cols);
      for (const mesh of tile.levels.flatMap((level) => [...level.values()])) {
        expect(mesh.positions.length % 9).toBe(0);
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
      }
    });
    expect(buildings).toBe(stats.buildings);
    expect(tiles).toBeGreaterThan(20);
    // 5k buildings in about 4M triangles; a runaway generator shows up here.
    expect(stats.triangles / stats.buildings).toBeLessThan(1200);
  }, 30_000);

  test('roads and terrain are well-formed meshes', () => {
    // One set of jobs for every level: they share the earthworked ground, which is most of the cost.
    const jobs = terrainJobs(city);
    const levels = TERRAIN_STEPS.map((_, level) =>
      Array.from({ length: jobs.count }, (_, job) => jobs.build(job, level)).flat(),
    );
    expect(levels[0]?.length).toBeGreaterThan(1);
    levels.forEach((terrain, level) => {
      expect(terrain.length).toBe(levels[0]?.length);
      terrain.forEach((chunk, c) => {
        const vertices = chunk.positions.length / 3;
        expect(chunk.index.length % 3).toBe(0);
        expect(chunk.index.every((i) => i < vertices)).toBe(true);
        expect(chunk.positions.every(Number.isFinite)).toBe(true);
        // Each coarser level has fewer triangles and vertices.
        const finer = levels[level - 1]?.[c];
        if (finer !== undefined) {
          expect(chunk.index.length).toBeLessThan(finer.index.length);
          expect(chunk.positions.length).toBeLessThan(finer.positions.length);
        }
      });
    });
  });

  test('road coats are plain finite triangles at every level, fewer as they coarsen', () => {
    // Every fifth chunk: all of them take about 15 s, and a fifth still spans the whole city.
    const jobs = roadJobs(city);
    const totals = ROAD_DETAIL.map(() => 0);
    let pieces = 0;
    for (let job = 0; job < jobs.count; job += 5) {
      for (const piece of jobs.build(job)) {
        pieces++;
        expect(piece.levels.length).toBe(ROAD_DETAIL.length);
        piece.levels.forEach(({ positions, shades }, level) => {
          expect(positions.length % 9).toBe(0);
          expect(shades.length * 3).toBe(positions.length);
          expect(positions.every(Number.isFinite)).toBe(true);
          totals[level] = (totals[level] ?? 0) + shades.length / 3;
        });
      }
    }
    expect(pieces).toBeGreaterThan(200);
    for (let level = 1; level < totals.length; level++) {
      expect(totals[level]).toBeLessThan((totals[level - 1] ?? 0) * 0.7);
    }
  });

  test('lamps stand along the streets, inside the city', () => {
    const lamps = placeLamps(city);
    expect(lamps.length).toBeGreaterThan(1000);
    for (const lamp of lamps) {
      // Edge streets run along the border; a lamp may stand a pavement past it.
      expect(lamp.x).toBeGreaterThan(-5);
      expect(lamp.x).toBeLessThan(city.size + 5);
      expect(lamp.y).toBeGreaterThan(-5);
      expect(lamp.y).toBeLessThan(city.size + 5);
      expect(Number.isFinite(lamp.z)).toBe(true);
    }
    // Old-core lanterns are all sodium.
    expect(lamps.filter((l) => l.style === 'lantern').every((l) => l.sodium)).toBe(true);
  });
});

describe('light map', () => {
  test('a pool is brightest under its lamp and gone past its rim', () => {
    const flat: City = {
      ...city,
      size: 100,
      terrain: { samples: 2, heights: new Float32Array([5, 5, 5, 5]) },
    };
    // Under the soft ceiling's knee, so the pool's own shape shows.
    const map = buildLightMap(flat, [{ x: 50, y: 50, radius: 10, color: [0.4, 0.2, 0.1] }], 100);
    const at = (x: number, y: number, c: number): number =>
      map.data[(Math.floor(y) * map.size + Math.floor(x)) * 4 + c] ?? NaN;
    expect(at(50, 50, 0)).toBeGreaterThan(0.36);
    expect(at(50, 50, 1)).toBeCloseTo(at(50, 50, 0) / 2, 5);
    expect(at(55, 50, 0)).toBeLessThan(at(50, 50, 0));
    expect(at(61, 50, 0)).toBe(0);
    expect(at(10, 10, 3)).toBe(5);
  });

  test('stacked pools roll off under a ceiling and keep their colour', () => {
    const flat: City = {
      ...city,
      size: 100,
      terrain: { samples: 2, heights: new Float32Array([5, 5, 5, 5]) },
    };
    const pool = { x: 50, y: 50, radius: 10, color: [1, 0.5, 0.25] as [number, number, number] };
    const one = buildLightMap(flat, [pool], 100);
    const three = buildLightMap(flat, [pool, pool, pool], 100);
    const at = (map: { data: Float32Array; size: number }, c: number): number =>
      map.data[(50 * map.size + 50) * 4 + c] ?? NaN;
    // More light is still brighter, but never past the ceiling, so it never blows to white.
    expect(at(three, 0)).toBeGreaterThan(at(one, 0));
    expect(at(three, 0)).toBeLessThan(0.9);
    expect(at(three, 1)).toBeCloseTo(at(three, 0) / 2, 5);
    expect(at(three, 2)).toBeCloseTo(at(three, 0) / 4, 5);
  });

  test('a sign lights the ground in front of it, never behind, dimmer mounted higher', () => {
    const flat: City = {
      ...city,
      size: 100,
      terrain: { samples: 2, heights: new Float32Array([5, 5, 5, 5]) },
    };
    // A red sign at (50, 50), 4 m up, facing +x; another facing -x 20 m up.
    const low = faceLight([50, 50, 9], [1, 0, 0], 2, 0.5, [1, 0, 0], 5);
    const high = faceLight([50, 50, 25], [-1, 0, 0], 2, 0.5, [0, 0, 1], 5);
    const map = buildLightMap(flat, lightPools([low, high]), 100);
    const at = (x: number, y: number, c: number): number =>
      map.data[(Math.floor(y) * map.size + Math.floor(x)) * 4 + c] ?? NaN;
    // In front of the low one: red, peaking a couple of metres out.
    expect(at(52, 50, 0)).toBeGreaterThan(at(57, 50, 0));
    expect(at(52, 50, 0)).toBeGreaterThan(at(50, 50, 0));
    // Behind it, none of its red.
    expect(at(47, 50, 0)).toBe(0);
    expect(at(44, 50, 0)).toBe(0);
    // The high one faces the other way: blue only behind the low one, and dimmer.
    expect(at(55, 50, 2)).toBe(0);
    expect(at(45, 50, 2)).toBeGreaterThan(0);
    const peak = (c: number): number => Math.max(...map.data.filter((_, i) => i % 4 === c));
    expect(peak(2)).toBeLessThan(peak(0) / 5);
    // Off, no sign light at all; still a source for reflections.
    expect(lightPools([low, high], { signs: false })).toHaveLength(0);
    const [source] = signSources([low]);
    expect(source?.nx).toBe(1);
    expect(source?.radiance[0]).toBeCloseTo(5 * 0.36, 5);
  });

  test('every lamp throws a pool', () => {
    const lamps = placeLamps(city);
    const heads = lamps.reduce((n, l) => n + (l.style === 'double' ? 2 : 1), 0);
    expect(lampPools(lamps)).toHaveLength(heads);
  });
});
