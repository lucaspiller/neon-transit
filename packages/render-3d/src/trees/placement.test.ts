import { beforeAll, describe, expect, test } from 'vitest';
import type { PlantedTree, Vec2 } from '@neon-transit/assets';
import { treeSize } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { City } from '@neon-transit/core';
import {
  BlockKind,
  cityRoads,
  fromRoadLab,
  heightAt,
  polygonCount,
  polygonRange,
  SEA_LEVEL,
} from '@neon-transit/core';
import { TEST_MAPS } from '@neon-transit/sim';
import { TILE_SIZE } from '../buildings.ts';
import { parkSites } from '../park-sites.ts';
import { BuildBatch } from '../pack.ts';
import { allTrees, treesInTile } from './placement.ts';
import { treeSource } from './source.ts';

let city: City;
let trees: PlantedTree[];
beforeAll(() => {
  city = testCity(42);
  trees = allTrees(city, TILE_SIZE);
});

const key = (t: PlantedTree): string =>
  `${t.x.toFixed(3)},${t.y.toFixed(3)},${t.species},${t.height.toFixed(3)},${String(t.seed)}`;

describe('trees outside parks', () => {
  test('plant a few thousand trees on a generated city, of several species', () => {
    expect(trees.length).toBeGreaterThan(1500);
    expect(trees.length).toBeLessThan(15000);
    expect(new Set(trees.map((t) => t.species)).size).toBeGreaterThan(3);
    for (const t of trees) {
      expect(t.z).toBeCloseTo(heightAt(city, t.x, t.y), 6);
    }
  });

  test('are the same for the same city, loaded again', () => {
    const again = allTrees(testCity(42), TILE_SIZE);
    expect(again.map(key)).toEqual(trees.map(key));
  });

  test("don't depend on how the city is cut into tiles", () => {
    const other = allTrees(city, 230).map(key).sort();
    expect(other).toEqual(trees.map(key).sort());
  });

  test('stand in their own tile', () => {
    const t = treesInTile(city, 4, 5, TILE_SIZE);
    for (const tree of t) {
      expect(Math.floor(tree.x / TILE_SIZE)).toBe(4);
      expect(Math.floor(tree.y / TILE_SIZE)).toBe(5);
    }
  });

  test('keep off roads, junction corners, lots, parks, squares, markets, the airport and water', () => {
    const { layout } = cityRoads(city);
    const toCity = (points: readonly { x: number; y: number }[]): Vec2[] =>
      points.map((p): Vec2 => {
        const q = fromRoadLab(p);
        return [q.x, q.y];
      });
    const roads = [...layout.streets, ...layout.bends, ...layout.transitions, ...layout.junctions]
      .map((piece) => toCity(piece.pavement))
      .filter((ring) => ring.length >= 3);
    const junctions = layout.junctions
      .map((piece) => toCity(piece.pavement))
      .filter((ring) => ring.length >= 3);
    const lots = rings(city.lots.polygons);
    const blocks = rings(city.blocks.polygons);
    const keepOut = [
      ...blocks.filter((_, b) => city.blocks.kind[b] !== BlockKind.built),
      ...parkSites(city).map((s) => s.ring),
    ];
    const grid = new Grid([...roads, ...junctions, ...lots, ...keepOut]);
    const junctionSet = new Set<readonly Vec2[]>(junctions);
    const lotSet = new Set<readonly Vec2[]>(lots);
    const roadSet = new Set<readonly Vec2[]>(roads);
    for (const t of trees) {
      expect(heightAt(city, t.x, t.y)).toBeGreaterThanOrEqual(SEA_LEVEL);
      for (const ring of grid.near(t.x, t.y)) {
        const inside = contains(ring, t.x, t.y);
        expect(inside, `tree at ${t.x.toFixed(1)}, ${t.y.toFixed(1)}`).toBe(false);
        const d = edgeDistance(ring, t.x, t.y);
        if (junctionSet.has(ring)) {
          expect(d).toBeGreaterThanOrEqual(9);
        } else if (roadSet.has(ring)) {
          expect(d).toBeGreaterThanOrEqual(1.2 + 0.65 * treeSize(t).crownRadius);
        } else if (lotSet.has(ring)) {
          expect(d).toBeGreaterThanOrEqual(0.8 + 0.45 * treeSize(t).crownRadius);
        } else {
          expect(d).toBeGreaterThanOrEqual(2.5 + treeSize(t).crownRadius);
        }
      }
    }
  });

  test('stand apart enough that no two crowns merge into one', () => {
    const sorted = [...trees].sort((a, b) => a.x - b.x);
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      if (a === undefined) continue;
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (b === undefined || b.x - a.x > 9) break;
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        if (d < 9) {
          const apart = 0.8 * (treeSize(a).crownRadius + treeSize(b).crownRadius);
          expect(d).toBeGreaterThanOrEqual(Math.min(apart, 9) - 1e-9);
        }
      }
    }
  });

  test("ride a building tile's batch, cheap at the lowest level and on no lot", () => {
    const cols = Math.ceil(city.size / TILE_SIZE);
    const source = treeSource(city, TILE_SIZE, cols);
    let busiest = 0;
    for (let t = 0; t < cols * cols; t++) {
      if (source.count(t) > source.count(busiest)) busiest = t;
    }
    const n = source.count(busiest);
    expect(n).toBeGreaterThan(0);
    const lowest = new BuildBatch();
    source.add(busiest, 'lowest', lowest);
    expect(lowest.triangles).toBe(8 * n);
    const full = new BuildBatch();
    source.add(busiest, 'full', full);
    expect(full.triangles).toBeGreaterThan(lowest.triangles);
    expect(full.lights).toEqual([]);
    for (const mesh of full.pack().values()) {
      expect(mesh.lots?.every((lot) => lot === 0) ?? true).toBe(true);
    }
  });

  test('leave the hand-built test maps bare', () => {
    expect(allTrees(TEST_MAPS.grid(), TILE_SIZE)).toEqual([]);
  });
});

function rings(polygons: City['lots']['polygons']): Vec2[][] {
  const out: Vec2[][] = [];
  for (let i = 0; i < polygonCount(polygons); i++) {
    const [begin, end] = polygonRange(polygons, i);
    const ring: Vec2[] = [];
    for (let k = begin; k < end; k++) {
      ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
    }
    out.push(ring);
  }
  return out;
}

/** Rings bucketed by 50 m cells their box (grown by 20 m) reaches. */
class Grid {
  private readonly cells = new Map<number, (readonly Vec2[])[]>();

  constructor(all: readonly (readonly Vec2[])[]) {
    for (const ring of all) {
      const xs = ring.map((p) => p[0]);
      const ys = ring.map((p) => p[1]);
      for (let j = cell(Math.min(...ys) - 20); j <= cell(Math.max(...ys) + 20); j++) {
        for (let i = cell(Math.min(...xs) - 20); i <= cell(Math.max(...xs) + 20); i++) {
          const k = j * 10000 + i;
          const list = this.cells.get(k) ?? [];
          list.push(ring);
          this.cells.set(k, list);
        }
      }
    }
  }

  near(x: number, y: number): readonly (readonly Vec2[])[] {
    return this.cells.get(cell(y) * 10000 + cell(x)) ?? [];
  }
}

function cell(v: number): number {
  return Math.floor(v / 50);
}

function contains(ring: readonly Vec2[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] ?? [0, 0];
    const [xj, yj] = ring[j] ?? [0, 0];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function edgeDistance(ring: readonly Vec2[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}
