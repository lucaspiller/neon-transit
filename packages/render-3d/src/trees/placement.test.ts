import { beforeAll, describe, expect, test } from 'vitest';
import type { PlantedTree, Vec2 } from '@neon-transit/assets';
import { polygon } from '@neon-transit/assets';
import { treeSize } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { City } from '@neon-transit/core';
import {
  BlockKind,
  cityRoads,
  LAND_USES,
  STREET_WIDTH,
  StreetKind,
  fromRoadLab,
  heightAt,
  polygonCount,
  polygonRange,
  SEA_LEVEL,
} from '@neon-transit/core';
import { TEST_MAPS } from '@neon-transit/sim';
import { TILE_SIZE } from '../buildings.ts';
import { fitLot } from '../fit.ts';
import { parkSites } from '../park-sites.ts';
import { BuildBatch } from '../pack.ts';
import type { YardTree } from './placement.ts';
import { allTrees, treesInTile } from './placement.ts';
import { treeSource } from './source.ts';

let city: City;
let trees: YardTree[];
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

  test('keep off roads, junction corners, buildings, parks, squares, markets, the airport and water', () => {
    expectClear(city, trees);
  });

  test('in a lot, stand in its back yard or beside the building, never in front of it', () => {
    const lots = rings(city.lots.polygons);
    const inYards = trees.filter((t) => t.lot >= 0);
    expect(inYards.length).toBeGreaterThan(trees.length / 4);
    for (const t of inYards) {
      const where = `tree at ${t.x.toFixed(1)}, ${t.y.toFixed(1)} in lot ${String(t.lot)}`;
      expect(contains(lots[t.lot] ?? [], t.x, t.y), where).toBe(true);
      const fit = fitLot(city, t.lot);
      if (fit === undefined) continue;
      const { footprint, front } = fit.input;
      const [ax, ay] = footprint[front] ?? [0, 0];
      const [bx, by] = footprint[(front + 1) % footprint.length] ?? [0, 0];
      const [nx, ny] = polygon.edgeNormal(footprint, front);
      const length = Math.hypot(bx - ax, by - ay);
      const along = ((t.x - fit.x - ax) * (bx - ax) + (t.y - fit.y - ay) * (by - ay)) / length;
      const out = (t.x - fit.x - ax) * nx + (t.y - fit.y - ay) * ny;
      if (along > -1 && along < length + 1) {
        expect(out, where).toBeLessThan(0);
      }
    }
    // Trees outside any lot carry none.
    for (const t of trees.filter((tree) => tree.lot < 0).slice(0, 500)) {
      for (const ring of lots) {
        if (contains(ring, t.x, t.y)) {
          expect(edgeDistance(ring, t.x, t.y)).toBeLessThan(2 * Math.SQRT2 + 1e-9);
        }
      }
    }
  });

  test('plant most roomy back yards and leave some bare, as clearings', () => {
    const planted = new Set(trees.map((t) => t.lot));
    const lots = rings(city.lots.polygons);
    let roomy = 0;
    let bare = 0;
    for (let lot = 0; lot < polygonCount(city.lots.polygons); lot++) {
      const fit = fitLot(city, lot);
      if (fit === undefined) continue;
      const ring = lots[lot] ?? [];
      const spare =
        Math.abs(polygon.signedArea(ring)) - Math.abs(polygon.signedArea(fit.input.footprint));
      if (spare > 400) {
        roomy++;
        if (!planted.has(lot)) bare++;
      }
    }
    expect(roomy).toBeGreaterThan(100);
    expect(bare / roomy).toBeGreaterThan(1 / 8);
    expect(bare / roomy).toBeLessThan(1 / 2);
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

  test("ride a building tile's batch, cheap at the lowest level, on their yard's lot", () => {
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
    // A kite each, but a bare winter tree is only its trunk's stem, at every level.
    const bare = treesInTile(city, busiest % cols, Math.floor(busiest / cols), TILE_SIZE).filter(
      (t) => t.foliage === 0,
    ).length;
    expect(bare).toBeGreaterThan(0);
    expect(lowest.triangles).toBe(8 * (n - bare) + 6 * bare);
    const full = new BuildBatch();
    source.add(busiest, 'full', full);
    expect(full.triangles).toBeGreaterThan(lowest.triangles);
    expect(full.lights).toEqual([]);
    const theirs = new Set([
      0,
      ...treesInTile(city, busiest % cols, Math.floor(busiest / cols), TILE_SIZE).map(
        (t) => t.lot + 1,
      ),
    ]);
    expect(theirs.size).toBeGreaterThan(1);
    for (const mesh of full.pack().values()) {
      expect(mesh.lots?.every((lot) => theirs.has(lot)) ?? true).toBe(true);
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

describe('trees after the city is edited', () => {
  // The city is never changed in place: an edit (Road Lab, a save) is a new
  // City, and everything placement reads is cached by the City it came from.
  // So one city with four edits, far apart: a road through a wood, a lane
  // taken out of one, a lot's building cleared, another lot built denser.
  let sites: Sites;
  let before: Map<number, readonly YardTree[]>;
  let after: Map<number, readonly YardTree[]>;
  let changed: City;
  const cols = (c: City) => Math.ceil(c.size / TILE_SIZE);
  beforeAll(() => {
    sites = pickSites(city, trees);
    changed = edited(city, sites);
    before = new Map();
    after = new Map();
    for (const t of sites.tiles) {
      const ix = t % cols(city);
      const iy = Math.floor(t / cols(city));
      before.set(t, treesInTile(city, ix, iy, TILE_SIZE));
      after.set(t, treesInTile(changed, ix, iy, TILE_SIZE));
    }
  });
  const all = (by: Map<number, readonly YardTree[]>) => [...by.values()].flat();

  test('keep clear of the new road and the new building', () => {
    expectClear(changed, all(after));
    const [a, b] = sites.road;
    const onRoad = (t: PlantedTree) =>
      alongside(a, b, t.x, t.y, STREET_WIDTH[StreetKind.street] / 2);
    expect(all(before).filter(onRoad).length).toBeGreaterThan(2);
    expect(all(after).filter(onRoad)).toEqual([]);
    const grown = fitLot(changed, sites.dense);
    const was = fitLot(city, sites.dense);
    expect(Math.abs(polygon.signedArea(grown?.input.footprint ?? []))).toBeGreaterThan(
      Math.abs(polygon.signedArea(was?.input.footprint ?? [])),
    );
  });

  test('plant the ground a removed road and a cleared building leave', () => {
    const [a, b] = sites.gone;
    const onOldRoad = (t: PlantedTree) => alongside(a, b, t.x, t.y, sites.goneHalf - 0.5);
    expect(all(before).filter(onOldRoad)).toEqual([]);
    expect(all(after).filter(onOldRoad).length).toBeGreaterThan(0);
    expect(fitLot(changed, sites.clear)).toBeUndefined();
    const footprint = placed(city, sites.clear);
    const inOldBuilding = (t: PlantedTree) => contains(footprint, t.x, t.y);
    expect(all(before).filter(inOldBuilding)).toEqual([]);
    expect(all(after).filter(inOldBuilding).length).toBeGreaterThan(0);
  });

  test('leave the trees away from the edits as they were', () => {
    const far = (t: PlantedTree) => sites.near(t.x, t.y) > 40;
    expect(all(after).filter(far).map(key)).toEqual(all(before).filter(far).map(key));
    expect(all(after).filter(far).length).toBeGreaterThan(200);
  });

  test('are the same for the same edits, made again', () => {
    const again = edited(testCity(42), sites);
    for (const t of sites.tiles) {
      const ix = t % cols(city);
      const iy = Math.floor(t / cols(city));
      expect(treesInTile(again, ix, iy, TILE_SIZE).map(key)).toEqual((after.get(t) ?? []).map(key));
    }
  });
});

interface Sites {
  /** A street to add, end to end. */
  readonly road: readonly [Vec2, Vec2];
  /** The street edge to take out, its ends, and half its width. */
  readonly remove: number;
  readonly gone: readonly [Vec2, Vec2];
  readonly goneHalf: number;
  /** A lot whose building goes, and one built denser. */
  readonly clear: number;
  readonly dense: number;
  /** The tiles round them all. */
  readonly tiles: readonly number[];
  /** Metres from a point to the nearest edit. */
  readonly near: (x: number, y: number) => number;
}

/** Sites in seed 42's woods and suburbs where each edit changes trees, at least 150 m apart. */
function pickSites(city: City, trees: readonly YardTree[]): Sites {
  const wild = trees.filter((t) => t.lot < 0);
  const crowd = (x: number, y: number, r: number) =>
    wild.filter((t) => Math.hypot(t.x - x, t.y - y) < r).length;
  const taken: Vec2[] = [];
  const free = (x: number, y: number) =>
    taken.every(([px, py]) => Math.hypot(px - x, py - y) > 150);
  // The road: through the thickest wood.
  let best = wild[0];
  let most = -1;
  for (const t of wild.filter((_, i) => i % 3 === 0)) {
    const n = crowd(t.x, t.y, 25);
    if (n > most) {
      most = n;
      best = t;
    }
  }
  const cx = best?.x ?? 0;
  const cy = best?.y ?? 0;
  const road: [Vec2, Vec2] = [
    [cx - 35, cy],
    [cx + 35, cy],
  ];
  taken.push([cx, cy]);
  // The lane to take out: in a wood, nothing fronting it.
  const fronted = new Set(city.lots.frontEdge);
  const end = (e: number, which: 'from' | 'to'): Vec2 => {
    const n = city.edges[which][e] ?? 0;
    return [city.nodes.x[n] ?? 0, city.nodes.y[n] ?? 0];
  };
  let remove = -1;
  most = -1;
  for (let e = 0; e < city.edges.from.length; e++) {
    const [ax, ay] = end(e, 'from');
    const [bx, by] = end(e, 'to');
    const length = Math.hypot(bx - ax, by - ay);
    if (fronted.has(e) || (city.edges.flags[e] ?? 0) !== 0 || length < 40 || length > 150) continue;
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    if (!free(mx, my)) continue;
    const n = crowd(mx, my, 30);
    if (n > most) {
      most = n;
      remove = e;
    }
  }
  const gone: [Vec2, Vec2] = [end(remove, 'from'), end(remove, 'to')];
  taken.push([(gone[0][0] + gone[1][0]) / 2, (gone[0][1] + gone[1][1]) / 2]);
  const kind = (city.edges.kind[remove] ?? 0) as StreetKind;
  const goneHalf = STREET_WIDTH[kind] / 2;
  // The lots: the biggest building among the lots with yard trees, and the smallest.
  const byLot = new Map<number, number>();
  for (const t of trees) if (t.lot >= 0) byLot.set(t.lot, (byLot.get(t.lot) ?? 0) + 1);
  const lots = [...byLot]
    .filter(([, n]) => n >= 3)
    .map(([lot]) => ({ lot, area: Math.abs(polygon.signedArea(placed(city, lot))) }))
    .filter(({ area }) => area > 0)
    .sort((p, q) => q.area - p.area);
  const centre = (lot: number): Vec2 => {
    const ring = placed(city, lot);
    return [
      ring.reduce((s, p) => s + p[0], 0) / ring.length,
      ring.reduce((s, p) => s + p[1], 0) / ring.length,
    ];
  };
  const clear = lots.find(({ lot }) => free(...centre(lot)))?.lot ?? -1;
  taken.push(centre(clear));
  const dense = [...lots].reverse().find(({ lot }) => free(...centre(lot)))?.lot ?? -1;
  taken.push(centre(dense));
  const lotRings = rings(city.lots.polygons);
  const near = (x: number, y: number): number => {
    const toLot = (lot: number) => {
      const ring = lotRings[lot] ?? [];
      return contains(ring, x, y) ? 0 : edgeDistance(ring, x, y);
    };
    return Math.min(
      segmentDistance(road[0], road[1], x, y),
      segmentDistance(gone[0], gone[1], x, y),
      toLot(clear),
      toLot(dense),
    );
  };
  const n = Math.ceil(city.size / TILE_SIZE);
  const tiles = new Set<number>();
  for (const [x, y] of [...road, ...gone, ...taken]) {
    const ix = Math.floor(x / TILE_SIZE);
    const iy = Math.floor(y / TILE_SIZE);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if (ix + di >= 0 && iy + dj >= 0 && ix + di < n && iy + dj < n)
          tiles.add((iy + dj) * n + ix + di);
      }
    }
  }
  return {
    road,
    remove,
    gone,
    goneHalf,
    clear,
    dense,
    tiles: [...tiles].sort((p, q) => p - q),
    near,
  };
}

/** A copy of the city with the sites' edits made: a new City, as an edit gives. */
function edited(base: City, sites: Sites): City {
  const n = base.nodes.x.length;
  const [[ax, ay], [bx, by]] = sites.road;
  const nodes = {
    x: Float64Array.from([...base.nodes.x, ax, bx]),
    y: Float64Array.from([...base.nodes.y, ay, by]),
    z: Float64Array.from([...base.nodes.z, heightAt(base, ax, ay), heightAt(base, bx, by)]),
  };
  const keep = (_: number, e: number) => e !== sites.remove;
  const edges = {
    from: Int32Array.from([...base.edges.from.filter(keep), n]),
    to: Int32Array.from([...base.edges.to.filter(keep), n + 1]),
    kind: Uint8Array.from([...base.edges.kind.filter(keep), StreetKind.street]),
    flags: Uint8Array.from([...base.edges.flags.filter(keep), 0]),
  };
  const frontEdge = base.lots.frontEdge.map((e) =>
    e === sites.remove ? -1 : e > sites.remove ? e - 1 : e,
  );
  const uses = Object.fromEntries(
    LAND_USES.map((use) => {
      const values = Float32Array.from(base.lots.uses[use]);
      values[sites.clear] = 0;
      values[sites.dense] = use === 'office' ? 2000 : 0;
      return [use, values];
    }),
  ) as Record<(typeof LAND_USES)[number], Float32Array>;
  const density = Float32Array.from(base.lots.density);
  density[sites.dense] = 1;
  return { ...base, nodes, edges, lots: { ...base.lots, frontEdge, density, uses } };
}

/** A lot's fitted footprint where it stands, empty if it has no building. */
function placed(city: City, lot: number): Vec2[] {
  const fit = fitLot(city, lot);
  return fit === undefined ? [] : fit.input.footprint.map(([x, y]): Vec2 => [x + fit.x, y + fit.y]);
}

/** Whether (x, y) is within `half` metres of the line a-b, between its ends: on a straight road's strip. */
function alongside(a: Vec2, b: Vec2, x: number, y: number, half: number): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const along = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy);
  return along >= 0 && along <= 1 && segmentDistance(a, b, x, y) < half;
}

function segmentDistance(a: Vec2, b: Vec2, x: number, y: number): number {
  return edgeDistance([a, b], x, y);
}

/** Every tree off roads, junction corners, buildings, non-built blocks, park sites and water, by its rule's clearance. */
function expectClear(city: City, trees: readonly PlantedTree[]): void {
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
  const lots: Vec2[][] = [];
  for (let lot = 0; lot < polygonCount(city.lots.polygons); lot++) {
    const fit = fitLot(city, lot);
    if (fit !== undefined) {
      lots.push(fit.input.footprint.map(([x, y]): Vec2 => [x + fit.x, y + fit.y]));
    }
  }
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
        expect(d).toBeGreaterThanOrEqual(1 + 0.6 * treeSize(t).crownRadius);
      } else {
        expect(d).toBeGreaterThanOrEqual(2.5 + treeSize(t).crownRadius);
      }
    }
  }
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
