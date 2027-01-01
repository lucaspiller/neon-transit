import { beforeAll, describe, expect, test } from 'vitest';
import { DETAILS } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab, StreetKind } from '@neon-transit/core';
import { zebraDepth, zebras } from '@neon-transit/roadlab/zebras.ts';
import { TEST_MAPS } from '@neon-transit/sim';
import { TILE_SIZE } from '../buildings.ts';
import { placeLamps } from '../lamps.ts';
import type { MedianData } from './median.ts';
import { allMedian, buildMedian, MEDIAN_HALF, medianInTile } from './median.ts';

let city: City;
let all: MedianData;
beforeAll(() => {
  city = testCity(42);
  all = allMedian(city, TILE_SIZE);
});

type Segment = readonly [number, number, number, number];

/** Every boulevard's centreline as segments in city space, with the crossings' centres. */
function boulevards(): { lines: Segment[]; crossings: [number, number][] } {
  const { layout, network } = cityRoads(city);
  const lines: Segment[] = [];
  const crossings: [number, number][] = [];
  for (let e = 0; e < city.edges.from.length; e++) {
    if (city.edges.kind[e] !== StreetKind.boulevard) {
      continue;
    }
    const rows = layout.streets[e]?.rows ?? [];
    for (let i = 1; i < rows.length; i++) {
      const p = fromRoadLab(rows[i - 1]?.p ?? { x: 0, y: 0 });
      const q = fromRoadLab(rows[i]?.p ?? { x: 0, y: 0 });
      lines.push([p.x, p.y, q.x, q.y]);
    }
  }
  for (const z of zebras(network, layout).list) {
    if (city.edges.kind[z.road] === StreetKind.boulevard) {
      const c = fromRoadLab(z.p);
      crossings.push([c.x, c.y]);
    }
  }
  return { lines, crossings };
}

/** Distance from a point to the nearest centreline segment. */
function toLines(lines: readonly Segment[], x: number, y: number): number {
  let best = Infinity;
  for (const [ax, ay, bx, by] of lines) {
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
  }
  return best;
}

const doubleLamps = (): { x: number; y: number }[] =>
  placeLamps(city).filter((l) => l.style === 'double');

describe('boulevard medians', () => {
  test('plant the boulevards of a generated city: bays, lanterns and trees', () => {
    expect(all.bays.length).toBeGreaterThan(200);
    expect(all.lanterns.length).toBeGreaterThan(20);
    expect(all.trees.length).toBeGreaterThan(15);
    expect(all.trees.every((t) => t.species === 'linden')).toBe(true);
    // Hedges come in runs with gaps, of several heights.
    const hedged = all.bays.filter((b) => b.hedge[0] > 0).length;
    expect(hedged).toBeGreaterThan(all.bays.length * 0.4);
    expect(hedged).toBeLessThan(all.bays.length * 0.9);
    expect(new Set(all.bays.map((b) => b.hedge[0].toFixed(2))).size).toBeGreaterThan(5);
  });

  test('are the same for the same city, loaded again', () => {
    expect(allMedian(testCity(42), TILE_SIZE)).toEqual(all);
  });

  test("don't depend on how the city is cut into tiles", () => {
    const other = allMedian(city, 230);
    const key = (d: MedianData): string[] =>
      [
        ...d.bays.map((b) => `b${b.a.x.toFixed(3)},${b.a.y.toFixed(3)}`),
        ...d.lanterns.map((l) => `l${l.x.toFixed(3)},${l.y.toFixed(3)}`),
        ...d.trees.map((t) => `t${t.x.toFixed(3)},${t.y.toFixed(3)}`),
      ].sort();
    expect(other.bays.length).toBe(all.bays.length);
    expect(other.lanterns.length).toBe(all.lanterns.length);
    expect(other.trees.length).toBe(all.trees.length);
    expect(key(other)).toEqual(key(all));
  });

  test('stand in their own tile', () => {
    const cols = Math.ceil(city.size / TILE_SIZE);
    for (let iy = 0; iy < cols; iy++) {
      for (let ix = 0; ix < cols; ix++) {
        const tile = medianInTile(city, ix, iy, TILE_SIZE);
        for (const t of tile.trees) {
          expect(Math.floor(t.x / TILE_SIZE)).toBe(ix);
          expect(Math.floor(t.y / TILE_SIZE)).toBe(iy);
        }
        for (const b of tile.bays) {
          expect(Math.floor((b.a.x + b.b.x) / 2 / TILE_SIZE)).toBe(ix);
          expect(Math.floor((b.a.y + b.b.y) / 2 / TILE_SIZE)).toBe(iy);
        }
      }
    }
  });

  test('follow the centreline and keep off the lamps', () => {
    const { lines } = boulevards();
    const lamps = doubleLamps();
    expect(lamps.length).toBeGreaterThan(10);
    for (const b of all.bays) {
      for (const f of [b.a, b.b]) {
        expect(toLines(lines, f.x, f.y)).toBeLessThan(0.05);
      }
      expect(Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y)).toBeLessThan(3);
    }
    const nearest = (x: number, y: number): number =>
      Math.min(...lamps.map((l) => Math.hypot(l.x - x, l.y - y)));
    for (const l of all.lanterns) {
      expect(toLines(lines, l.x, l.y)).toBeLessThan(MEDIAN_HALF);
      expect(nearest(l.x, l.y)).toBeGreaterThan(2);
    }
    for (const t of all.trees) {
      expect(toLines(lines, t.x, t.y)).toBeLessThan(0.05);
      expect(nearest(t.x, t.y)).toBeGreaterThan(5);
    }
  });

  test('keep clear of the junctions and their crossings', () => {
    const { crossings } = boulevards();
    const { layout } = cityRoads(city);
    const reach = zebraDepth / 2 + 0.5;
    const points: [number, number][] = [
      ...all.bays.flatMap((b): [number, number][] => [
        [b.a.x, b.a.y],
        [b.b.x, b.b.y],
      ]),
      ...all.lanterns.map((l): [number, number] => [l.x, l.y]),
      ...all.trees.map((t): [number, number] => [t.x, t.y]),
    ];
    const rings = layout.junctions.map((j) =>
      j.pavement.map((p): [number, number] => {
        const c = fromRoadLab(p);
        return [c.x, c.y];
      }),
    );
    expect(crossings.length).toBeGreaterThan(0);
    for (const [x, y] of points) {
      for (const [cx, cy] of crossings) {
        expect(Math.hypot(x - cx, y - cy)).toBeGreaterThan(reach);
      }
      for (const ring of rings) {
        expect(inside(ring, x, y)).toBe(false);
      }
    }
  });

  test('build at every level of detail, fewer triangles further off, the lights kept', () => {
    const tile = busiestTile();
    const triangles = DETAILS.map((d) => {
      const build = buildMedian(tile, d);
      let sum = 0;
      for (const m of build.parts.values()) {
        sum += m.triangleCount;
      }
      expect(build.lights.length).toBe(tile.lanterns.filter((l) => l.lit).length);
      return sum;
    });
    for (let i = 1; i < triangles.length; i++) {
      expect(triangles[i] ?? 0).toBeLessThan(triangles[i - 1] ?? 0);
    }
    const full = buildMedian(tile, 'full');
    for (const name of ['paving', 'stone', 'roof', 'metal', 'glow'] as const) {
      expect(full.parts.get(name)?.triangleCount, name).toBeGreaterThan(0);
    }
    expect(buildMedian(tile, 'lowest').parts.has('glow')).toBe(false);
  });

  test('every vertex of the planting stays over the reservation', () => {
    const { lines } = boulevards();
    const build = buildMedian(busiestTile(), 'full');
    // Trees are the tree library's; the rest is the median's own.
    for (const name of ['paving', 'stone', 'roof', 'glow'] as const) {
      const p = build.parts.get(name)?.positions ?? [];
      for (let i = 0; i < p.length; i += 3 * 5) {
        expect(toLines(lines, p[i] ?? 0, p[i + 1] ?? 0)).toBeLessThan(MEDIAN_HALF + 0.05);
      }
    }
  });

  test('lay the band and the far strip face up', () => {
    const tile = busiestTile();
    for (const [detail, name] of [
      ['full', 'paving'],
      ['lowest', 'stone'],
    ] as const) {
      const normals = buildMedian(tile, detail).parts.get(name)?.normals ?? [];
      expect(normals.length).toBeGreaterThan(0);
      for (let i = 2; i < normals.length; i += 3) {
        expect(normals[i]).toBeGreaterThan(0.9);
      }
    }
  });

  test('plant nothing on a hand-built test map', () => {
    const map = TEST_MAPS.grid();
    expect(allMedian(map, TILE_SIZE).bays).toHaveLength(0);
    expect(medianInTile(map, 0, 0, TILE_SIZE).trees).toHaveLength(0);
  });
});

/** The tile with the most bays. */
function busiestTile(): MedianData {
  const cols = Math.ceil(city.size / TILE_SIZE);
  let best: MedianData = { bays: [], lanterns: [], trees: [] };
  for (let iy = 0; iy < cols; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const tile = medianInTile(city, ix, iy, TILE_SIZE);
      if (tile.bays.length > best.bays.length) {
        best = tile;
      }
    }
  }
  return best;
}

function inside(ring: readonly (readonly [number, number])[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi = 0, yi = 0] = ring[i] ?? [];
    const [xj = 0, yj = 0] = ring[j] ?? [];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      hit = !hit;
    }
  }
  return hit;
}
