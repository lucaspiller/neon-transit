import type {
  AssetBuild,
  Detail,
  FrontageInput,
  LightSpec,
  MaterialName,
} from '@neon-transit/assets';
import {
  atDetail,
  doorSteps,
  doorStepCount,
  forecourtPaving,
  frontage,
  MeshData,
  place,
  polygon,
  shapes,
  srgb,
} from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { polygonCount } from '@neon-transit/core';
import type { Archetype, FittedLot } from './fit.ts';
import { PAVING_PALE } from './paving-pale.ts';
import { buildLot } from './fit.ts';
import { cityFits, cornerRange, footprintRing, lotFloor } from './floors.ts';
import { fitFrontage } from './frontage.ts';
import { fitGarden } from './gardens.ts';
import { flushFloor } from './front-station.ts';
import type { PackedMesh, TileMesh } from './pack.ts';
import { BuildBatch } from './pack.ts';
import { drawnGround } from './terrain.ts';
import { tileSources } from './tile-sources.ts';

/** Side of a building tile in metres: one merged mesh per material per tile. */
export const TILE_SIZE = 300;

/**
 * The levels each tile is built at with the city, nearest first. Medium and
 * full cost 3 and 5 times low and are only seen near the camera, so they are
 * built later, for the tiles the camera comes near (LazyTiles).
 */
export const TILE_DETAILS: readonly Detail[] = ['lowest'];

/**
 * Every building whose footprint centre falls in one square of the city,
 * and what else the tile sources put there (parks, trees).
 */
export interface BuildingTile {
  readonly ix: number;
  readonly iy: number;
  /** Per level of TILE_DETAILS, one mesh per material. */
  readonly levels: readonly ReadonlyMap<TileMesh, PackedMesh>[];
  /** Round the buildings, city space: min x, y, z, then max x, y, z. */
  readonly box: readonly number[];
  /** The buildings' own lights (shed door lamps and the like), city space. */
  readonly lights: readonly LightSpec[];
  readonly buildings: number;
  /** Per tile source, how many of its things the tile has. */
  readonly extras: Readonly<Record<string, number>>;
  /** At the nearest level. */
  readonly triangles: number;
}

export interface BuildingStats {
  readonly buildings: number;
  readonly triangles: number;
  readonly byArchetype: Readonly<Record<Archetype, number>>;
  /** Per tile source, how many things it drew (parks, trees). */
  readonly extras: Readonly<Record<string, number>>;
}

/** Plinth colour: dark stone, under every building on a slope. */
const PLINTH = srgb(0x1e1c1b);

/** One tile's buildings, and how many of each kind it holds. */
export interface TileDone {
  readonly tile?: BuildingTile;
  readonly byArchetype: Readonly<Record<Archetype, number>>;
}

/**
 * The buildings as separate jobs, one per tile, so they can be built in any
 * order or on other threads. `buildTiles` is these jobs in order.
 */
export interface TileJobs {
  readonly count: number;
  /** Lots with a building. */
  readonly buildings: number;
  build(job: number): TileDone;
  /** One tile's meshes at one level, for levels built later (full, near the camera). */
  buildAt(job: number, detail: Detail): ReadonlyMap<TileMesh, PackedMesh>;
}

const noneYet = (): Record<Archetype, number> => ({
  house: 0,
  tenement: 0,
  midrise: 0,
  tower: 0,
  shed: 0,
  terminal: 0,
});

export function tileJobs(city: City): TileJobs {
  const cols = Math.ceil(city.size / TILE_SIZE);
  const byTile: number[][] = Array.from({ length: cols * cols }, () => []);
  const lots = polygonCount(city.lots.polygons);
  const fitted: FittedLot[] = [];
  const fits = cityFits(city);
  for (let lot = 0; lot < lots; lot++) {
    const fit = fits[lot];
    if (fit === undefined) {
      continue;
    }
    const ix = Math.min(cols - 1, Math.max(0, Math.floor(fit.x / TILE_SIZE)));
    const iy = Math.min(cols - 1, Math.max(0, Math.floor(fit.y / TILE_SIZE)));
    byTile[iy * cols + ix]?.push(fitted.length);
    fitted.push(fit);
  }
  const sources = tileSources(city, TILE_SIZE, cols);
  const ground = drawnGround(city);
  const batchesAt = (t: number, details: readonly Detail[], byArchetype = noneYet()) => {
    const batches = details.map(() => new BuildBatch());
    for (const index of byTile[t] ?? []) {
      const fit = fitted[index];
      if (fit === undefined) {
        continue;
      }
      // Standing as high as the highest ground under it, or level with the pavement where its front is up against it.
      const floor = lotFloor(city, fit);
      const { low: lowest } = cornerRange(city, fit);
      let low = lowest;
      for (const [x, y] of footprintRing(fit)) {
        low = Math.min(low, ground(x, y));
      }
      const plinth =
        floor - low > 0.2
          ? shapes.extrude(fit.input.footprint, floor - low + 0.6, { color: PLINTH })
          : undefined;
      const front = fitFrontage(city, fit, floor);
      const steps = flushSteps(city, fit);
      details.forEach((detail, level) => {
        const batch = batches[level];
        batch?.add(buildLot(fit, detail), fit.x, fit.y, floor, fit.lot);
        if (plinth !== undefined) {
          batch?.mesh('stone').add(plinth, fit.x, fit.y, low - 0.6, fit.lot);
        }
        if (steps !== undefined && FRONTAGE_DETAILS.has(detail)) {
          batch?.add(turned(steps.build, steps.rotation), steps.x, steps.y, floor, fit.lot, true);
        }
        const plot = FRONTAGE_DETAILS.has(detail)
          ? atDetail(detail, () => fitGarden(city, fit, floor, ground))
          : undefined;
        if (plot !== undefined) {
          batch?.add(plot, fit.x, fit.y, floor, fit.lot, true);
        }
        if (front !== undefined) {
          // Far off, only a forecourt's paving: a yard is a pale slab beside the street at any distance.
          const built = FRONTAGE_DETAILS.has(detail)
            ? atDetail(detail, () => frontage(front.input))
            : farForecourt(front.input);
          if (built !== undefined) {
            batch?.add(turned(built, front.rotation), front.x, front.y, front.z, fit.lot, true);
          }
        }
      });
      byArchetype[fit.archetype]++;
    }
    for (const source of sources) {
      details.forEach((detail, level) => {
        const batch = batches[level];
        if (batch !== undefined) {
          // Into the frontages' set: ground and trees stay solid when the buildings go see-through.
          source.add(t, detail, {
            add: (build, x, y, z, lot) => {
              batch.add(build, x, y, z, lot, true);
            },
          });
        }
      });
    }
    return batches;
  };
  const build = (t: number): TileDone => {
    const byArchetype = noneYet();
    const members = byTile[t] ?? [];
    const extras: Record<string, number> = {};
    let others = 0;
    for (const source of sources) {
      const n = source.count(t);
      extras[source.name] = n;
      others += n;
    }
    if (members.length === 0 && others === 0) {
      return { byArchetype };
    }
    const batches = batchesAt(t, TILE_DETAILS, byArchetype);
    const levels = batches.map((batch) => batch.pack());
    const tile: BuildingTile = {
      ix: t % cols,
      iy: Math.floor(t / cols),
      levels,
      box: boundsOf(levels[0]?.values() ?? []),
      // Every level has the same lights: none are left out below full.
      lights: batches[0]?.lights ?? [],
      buildings: members.length,
      extras,
      triangles: batches[0]?.triangles ?? 0,
    };
    return { tile, byArchetype };
  };
  const buildAt = (t: number, detail: Detail) =>
    batchesAt(t, [detail])[0]?.pack() ?? new Map<TileMesh, PackedMesh>();
  return { count: cols * cols, buildings: fitted.length, build, buildAt };
}

/**
 * The levels that draw whole frontages: paths and gardens are low and small, so
 * from the low level's distance (400 m) they're not worth their triangles
 * or the draw calls of their own materials. Forecourts' paving is, being broad
 * and pale, and is all those levels keep of them.
 */
const FRONTAGE_DETAILS: ReadonlySet<Detail> = new Set(['full', 'medium']);

/**
 * A forecourt's paving as the far levels draw it: in the roof's material, which the tile
 * already has a mesh of (so no draw of its own) and which is the paving's less its flags,
 * lifted by the paving's night pale (see PAVING_PALE) since the roof material has none.
 */
function farForecourt(input: FrontageInput): AssetBuild | undefined {
  const paving = forecourtPaving(input)?.parts.get('paving');
  if (paving === undefined) {
    return undefined;
  }
  const roof = new MeshData();
  roof.append(paving);
  for (let i = 0; i < roof.colors.length; i++) {
    roof.colors[i] = (roof.colors[i] ?? 0) * PAVING_PALE;
  }
  return { parts: new Map([['roof', roof]]), lights: [] };
}

/** Clear width of the steps up to a shop door, metres. */
const STEPS_WIDTH = 1.6;
/** Steps up to a door this far over the pavement outside, and no less. */
const STEPS_FROM = 0.2;

/**
 * The steps up to the door of a building whose front is up against the
 * pavement (flushFloor) where its floor is more than STEPS_FROM over the
 * pavement at the door: stone blocks out from the middle of the front wall.
 */
function flushSteps(
  city: City,
  fit: FittedLot,
): { build: AssetBuild; x: number; y: number; rotation: number } | undefined {
  const flush = flushFloor(city, fit);
  const rise = flush === undefined ? 0 : flush.floor - flush.door;
  if (rise <= STEPS_FROM || doorStepCount(rise) < 2) {
    return undefined;
  }
  const { footprint, front } = fit.input;
  const ring = footprintRing(fit);
  const a = ring[front] ?? [0, 0];
  const b = ring[(front + 1) % footprint.length] ?? a;
  const [nx, ny] = polygon.edgeNormal(ring, front);
  return {
    build: doorSteps({ rise, width: STEPS_WIDTH }),
    x: (a[0] + b[0]) / 2,
    y: (a[1] + b[1]) / 2,
    rotation: Math.atan2(-nx, ny),
  };
}

/** A build turned `rotation` radians about z. */
function turned(build: AssetBuild, rotation: number): AssetBuild {
  const matrix = place(0, 0, 0, rotation);
  const parts = new Map<MaterialName, MeshData>();
  for (const [material, mesh] of build.parts) {
    const copy = new MeshData();
    copy.append(mesh, matrix);
    parts.set(material, copy);
  }
  return { parts, lights: [] };
}

/** The box round some meshes: min x, y, z, then max x, y, z. */
function boundsOf(meshes: Iterable<PackedMesh>): number[] {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const { positions } of meshes) {
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const v = positions[i + axis] ?? 0;
        box[axis] = Math.min(box[axis] ?? v, v);
        box[axis + 3] = Math.max(box[axis + 3] ?? v, v);
      }
    }
  }
  return box;
}

/** The tiles' stats, from their jobs. */
export function tileStats(buildings: number, done: readonly TileDone[]): BuildingStats {
  const byArchetype = noneYet();
  const extras: Record<string, number> = {};
  let triangles = 0;
  for (const { tile, byArchetype: counts } of done) {
    triangles += tile?.triangles ?? 0;
    for (const [name, n] of Object.entries(tile?.extras ?? {})) {
      extras[name] = (extras[name] ?? 0) + n;
    }
    for (const kind of Object.keys(byArchetype) as Archetype[]) {
      byArchetype[kind] += counts[kind];
    }
  }
  return { buildings, triangles, byArchetype, extras };
}

/**
 * Builds every lot's building, grouped into tiles. A building stands at the
 * highest ground under its corners, on a plinth down to the lowest, so on a
 * slope the street side steps down instead of the building sinking in.
 */
export function buildTiles(city: City, onTile?: (tile: BuildingTile) => void): BuildingStats {
  const jobs = tileJobs(city);
  const done: TileDone[] = [];
  for (let t = 0; t < jobs.count; t++) {
    const result = jobs.build(t);
    done.push(result);
    if (result.tile !== undefined) {
      onTile?.(result.tile);
    }
  }
  return tileStats(jobs.buildings, done);
}
