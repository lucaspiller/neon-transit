import type { LightSpec, MaterialName } from '@neon-transit/assets';
import { shapes, srgb } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, polygonCount } from '@neon-transit/core';
import type { Archetype } from './fit.ts';
import { buildLot, fitLot } from './fit.ts';
import type { PackedMesh } from './pack.ts';
import { BuildBatch } from './pack.ts';

/** Side of a building tile in metres: one merged mesh per material per tile. */
export const TILE_SIZE = 300;

/** Every building whose footprint centre falls in one square of the city. */
export interface BuildingTile {
  readonly ix: number;
  readonly iy: number;
  readonly meshes: ReadonlyMap<MaterialName, PackedMesh>;
  /** The buildings' own lights (shed door lamps and the like), city space. */
  readonly lights: readonly LightSpec[];
  readonly buildings: number;
  readonly triangles: number;
}

export interface BuildingStats {
  readonly buildings: number;
  readonly triangles: number;
  readonly byArchetype: Readonly<Record<Archetype, number>>;
}

/** Plinth colour: dark stone, under every building on a slope. */
const PLINTH = srgb(0x1e1c1b);

/**
 * Builds every lot's building, grouped into tiles. A building stands at the
 * highest ground under its corners, on a plinth down to the lowest, so on a
 * slope the street side steps down instead of the building sinking in.
 */
export function buildTiles(city: City, onTile?: (tile: BuildingTile) => void): BuildingStats {
  const cols = Math.ceil(city.size / TILE_SIZE);
  const byTile: number[][] = Array.from({ length: cols * cols }, () => []);
  const lots = polygonCount(city.lots.polygons);
  const fitted = [];
  for (let lot = 0; lot < lots; lot++) {
    const fit = fitLot(city, lot);
    if (fit === undefined) {
      continue;
    }
    const ix = Math.min(cols - 1, Math.max(0, Math.floor(fit.x / TILE_SIZE)));
    const iy = Math.min(cols - 1, Math.max(0, Math.floor(fit.y / TILE_SIZE)));
    byTile[iy * cols + ix]?.push(fitted.length);
    fitted.push(fit);
  }

  const byArchetype: Record<Archetype, number> = {
    house: 0,
    tenement: 0,
    midrise: 0,
    tower: 0,
    shed: 0,
  };
  let triangles = 0;
  for (let t = 0; t < byTile.length; t++) {
    const members = byTile[t] ?? [];
    if (members.length === 0) {
      continue;
    }
    const batch = new BuildBatch();
    for (const index of members) {
      const fit = fitted[index];
      if (fit === undefined) {
        continue;
      }
      let low = Infinity;
      let high = -Infinity;
      for (const [x, y] of fit.input.footprint) {
        const h = heightAt(city, x + fit.x, y + fit.y);
        low = Math.min(low, h);
        high = Math.max(high, h);
      }
      batch.add(buildLot(fit), fit.x, fit.y, high, fit.lot);
      if (high - low > 0.2) {
        const plinth = shapes.extrude(fit.input.footprint, high - low + 0.6, { color: PLINTH });
        batch.mesh('stone').add(plinth, fit.x, fit.y, low - 0.6, fit.lot);
      }
      byArchetype[fit.archetype]++;
    }
    triangles += batch.triangles;
    onTile?.({
      ix: t % cols,
      iy: Math.floor(t / cols),
      meshes: batch.pack(),
      lights: batch.lights,
      buildings: members.length,
      triangles: batch.triangles,
    });
  }
  return { buildings: fitted.length, triangles, byArchetype };
}
