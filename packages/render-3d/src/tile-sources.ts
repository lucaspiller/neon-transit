import type { Detail } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { airportSource } from './airport/source.ts';
import type { BuildBatch } from './pack.ts';
import { parkSites } from './park-sites.ts';
import type { ParkPlan } from './parks/index.ts';
import { buildPark, planPark } from './parks/index.ts';
import { streetLifeSources } from './street-life/source.ts';
import { treeSource } from './trees/source.ts';

/**
 * What a building tile draws besides its buildings: parks, trees outside them, and street life.
 * Each source says which of its things fall in a tile and adds them to the
 * tile's batch at a level of detail, so they ride everything a tile has: the
 * LOD workers, its box for culling and level choice, and its lights in the
 * light map. A source's geometry is in city space and on no lot.
 *
 * Sources are made in every thread that builds tiles (the scene workers and
 * the LOD workers), so their setup is paid for once per thread and must come
 * out the same on each.
 */
export interface TileSource {
  readonly name: string;
  /** How many things it has in tile `t` (row by row, `cols` across), for stats and to know a tile isn't empty. */
  count(t: number): number;
  /**
   * Adds tile `t`'s things to `batch`, at `detail`. They draw with the
   * frontages, solid when the buildings are see-through.
   */
  add(t: number, detail: Detail, batch: Pick<BuildBatch, 'add'>): void;
}

/** Every source for a city's tiles, `size` metres a side and `cols` across. */
export function tileSources(city: City, size: number, cols: number): TileSource[] {
  return [
    parkSource(city, size, cols),
    airportSource(city, size, cols),
    treeSource(city, size, cols),
    ...streetLifeSources(city, size, cols),
  ];
}

/** Which tile a point is in. */
function tileOf(x: number, y: number, size: number, cols: number): number {
  const ix = Math.min(cols - 1, Math.max(0, Math.floor(x / size)));
  const iy = Math.min(cols - 1, Math.max(0, Math.floor(y / size)));
  return iy * cols + ix;
}

/**
 * Parks and squares, each in the tile its ground's middle is in (a park is
 * smaller than a tile, so it never strays far past it). Laid out the first
 * time a tile wants it, and kept: the plan is the same at every level.
 */
function parkSource(city: City, size: number, cols: number): TileSource {
  const sites = parkSites(city);
  const byTile = new Map<number, number[]>();
  sites.forEach((site, i) => {
    let x = 0;
    let y = 0;
    for (const [px, py] of site.ring) {
      x += px;
      y += py;
    }
    const t = tileOf(x / site.ring.length, y / site.ring.length, size, cols);
    const list = byTile.get(t);
    if (list === undefined) {
      byTile.set(t, [i]);
    } else {
      list.push(i);
    }
  });
  const plans = new Map<number, ParkPlan>();
  const plan = (i: number): ParkPlan | undefined => {
    let known = plans.get(i);
    const site = sites[i];
    if (known === undefined && site !== undefined) {
      known = planPark(site);
      plans.set(i, known);
    }
    return known;
  };
  return {
    name: 'parks',
    count: (t) => byTile.get(t)?.length ?? 0,
    add: (t, detail, batch) => {
      for (const i of byTile.get(t) ?? []) {
        const p = plan(i);
        if (p !== undefined) {
          batch.add(buildPark(p, detail), 0, 0, 0);
        }
      }
    },
  };
}
