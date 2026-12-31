import { describe, expect, test } from 'vitest';
import type { City } from '@neon-transit/core';
import { depotJunction, TEST_MAPS } from '@neon-transit/sim';
import type { Area } from './city-change.ts';
import { areasMeet, changedArea, sameLand } from './city-change.ts';
import { TILE_SIZE, tileJobs } from './buildings.ts';
import { ROAD_BLOCK, ROAD_CHUNK, ROAD_DETAIL, roadBlockJobs } from './roads.ts';
import { TERRAIN_STEPS, terrainJobs } from './terrain.ts';

/** A built part as text, typed arrays hashed, to compare two builds. */
function signature(value: unknown): string {
  const hashes: number[] = [];
  const text = JSON.stringify(value, (_key, v: unknown) => {
    if (v instanceof Map) {
      return [...v.entries()];
    }
    if (ArrayBuffer.isView(v)) {
      const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      let h = 0;
      for (const b of bytes) {
        h = (Math.imul(h, 31) + b) | 0;
      }
      hashes.push(h);
      return v.byteLength;
    }
    return v;
  });
  return `${text}:${hashes.join(',')}`;
}

/** Every coarsest part that differs between the two cities, with the square it covers. */
function changedParts(before: City, after: City): { part: string; square: Area }[] {
  const out: { part: string; square: Area }[] = [];
  const level = TERRAIN_STEPS.length - 1;
  const [ta, tb] = [terrainJobs(before), terrainJobs(after)];
  for (let c = 0; c < ta.count; c++) {
    const a = ta.chunk(c, level);
    if (signature(a) !== signature(tb.chunk(c, level))) {
      const [x0, y0, , x1, y1] = a.box;
      out.push({ part: `terrain ${String(c)}`, square: [x0, y0, x1, y1] });
    }
  }
  const [la, lb] = [tileJobs(before), tileJobs(after)];
  const cols = Math.ceil(before.size / TILE_SIZE);
  for (let t = 0; t < la.count; t++) {
    if (signature(la.build(t)) !== signature(lb.build(t))) {
      const [ix, iy] = [t % cols, Math.floor(t / cols)];
      const square: Area = [
        ix * TILE_SIZE,
        iy * TILE_SIZE,
        (ix + 1) * TILE_SIZE,
        (iy + 1) * TILE_SIZE,
      ];
      out.push({ part: `tile ${String(t)}`, square });
    }
  }
  const coarse = ROAD_DETAIL[ROAD_DETAIL.length - 1];
  if (coarse === undefined) {
    throw new Error('No road details');
  }
  const [ra, rb] = [roadBlockJobs(before, coarse), roadBlockJobs(after, coarse)];
  const chunks = Math.ceil(before.size / ROAD_CHUNK);
  const span = ROAD_CHUNK * ROAD_BLOCK;
  for (let n = 0; n < ra.count; n++) {
    const [i, j] = [n % ra.side, Math.floor(n / ra.side)];
    if (signature(ra.build(i, j)) !== signature(rb.build(i, j))) {
      // Rows run south from the north edge.
      const top = (chunks - ROAD_BLOCK * j) * ROAD_CHUNK;
      out.push({
        part: `road ${String(i)},${String(j)}`,
        square: [i * span, top - span, i * span + span, top],
      });
    }
  }
  return out;
}

describe('changedArea', () => {
  test.each([
    ['grid', 180, 180],
    ['grid', 500, 300],
    ['stops', 260, 460],
  ] as const)('covers every part a depot on %s at %d,%d changes', (map, x, y) => {
    const before = TEST_MAPS[map]();
    const made = depotJunction(before, x, y);
    if ('reason' in made) {
      throw new Error(made.reason);
    }
    const after = made.city;
    expect(sameLand(before, structuredClone(after))).toBe(true);
    const area = changedArea(before, after);
    expect(area).toBeDefined();
    const changed = changedParts(before, after);
    expect(changed.length).toBeGreaterThan(0);
    const missed = changed.filter(({ square }) => area === undefined || !areasMeet(square, area));
    expect(missed).toEqual([]);
  });

  test('is nothing for the same city', () => {
    const city = TEST_MAPS.grid();
    expect(changedArea(city, city)).toBeUndefined();
  });
});
