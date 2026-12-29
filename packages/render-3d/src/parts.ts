import type { City } from '@neon-transit/core';
import type { BuildingStats, BuildingTile, TileDone } from './buildings.ts';
import { tileJobs, tileStats } from './buildings.ts';
import type { RoadPiece } from './roads.ts';
import { ROAD_DETAIL, roadJobs } from './roads.ts';
import type { TerrainChunk } from './terrain.ts';
import { TERRAIN_STEPS, terrainJobs } from './terrain.ts';

/**
 * The slow parts of a city scene as plain data: the ground, the buildings and
 * the roads. Built on worker threads in the page and here in Node; either way
 * they come out the same.
 */
export interface SceneParts {
  /** At the coarsest level, in the order `buildTerrain` gives. */
  readonly terrain: readonly TerrainChunk[];
  /** Tiles with buildings, in tile order. */
  readonly tiles: readonly BuildingTile[];
  readonly buildings: BuildingStats;
  /** At the coarsest level only, in the order `buildRoads` gives. */
  readonly roads: readonly RoadPiece[];
}

/**
 * The jobs, numbered: each row of terrain chunks, then each building tile, then
 * each road chunk.
 */
export interface PartJobs {
  readonly count: number;
  build(job: number): PartDone;
}

export type PartDone =
  | { readonly kind: 'terrain'; readonly chunks: readonly TerrainChunk[] }
  | { readonly kind: 'tile'; readonly done: TileDone }
  | { readonly kind: 'roads'; readonly pieces: readonly RoadPiece[] };

export function partJobs(city: City): PartJobs & { readonly buildings: number } {
  const terrain = terrainJobs(city);
  const tiles = tileJobs(city);
  // Only the coarsest levels: the finer ones are built near the camera (LodWorkers).
  const roads = roadJobs(city, ROAD_DETAIL.slice(-1));
  const build = (job: number): PartDone => {
    if (job < terrain.count) {
      return { kind: 'terrain', chunks: terrain.build(job, TERRAIN_STEPS.length - 1) };
    }
    if (job < terrain.count + tiles.count) {
      return { kind: 'tile', done: tiles.build(job - terrain.count) };
    }
    return { kind: 'roads', pieces: roads.build(job - terrain.count - tiles.count) };
  };
  return {
    count: terrain.count + tiles.count + roads.count,
    buildings: tiles.buildings,
    build,
  };
}

/** Puts finished jobs, in job order, together into the scene's parts. */
function assemble(buildings: number, done: readonly PartDone[]): SceneParts {
  const terrain: TerrainChunk[] = [];
  const tiles: TileDone[] = [];
  const roads: RoadPiece[] = [];
  for (const part of done) {
    if (part.kind === 'terrain') {
      terrain.push(...part.chunks);
    } else if (part.kind === 'tile') {
      tiles.push(part.done);
    } else {
      roads.push(...part.pieces);
    }
  }
  return {
    terrain,
    tiles: tiles.flatMap(({ tile }) => (tile === undefined ? [] : [tile])),
    buildings: tileStats(buildings, tiles),
    roads,
  };
}

/** Builds the parts here, one job after another. */
export function buildParts(city: City): SceneParts {
  const jobs = partJobs(city);
  const done: PartDone[] = [];
  for (let job = 0; job < jobs.count; job++) {
    done.push(jobs.build(job));
  }
  return assemble(jobs.buildings, done);
}

/** What the page tells a worker: the city once, then a job number at a time. */
export type ToPartWorker = { readonly city: City } | { readonly job: number };

/** A finished job, from a worker. */
export interface FromPartWorker {
  readonly job: number;
  readonly part: PartDone;
}

/**
 * Builds the parts on worker threads, handing each worker the next job as it
 * finishes one, so the page stays free meanwhile. Builds them here when there
 * are no workers (Node, tests).
 */
export async function buildPartsInWorkers(
  city: City,
  threads = defaultThreads(),
): Promise<SceneParts> {
  if (typeof Worker === 'undefined' || threads < 1) {
    return buildParts(city);
  }
  // The workers first: they load and set up while the page counts the jobs.
  const workers = Array.from({ length: threads }, newWorker);
  for (const worker of workers) {
    worker.postMessage({ city } satisfies ToPartWorker);
  }
  const jobs = partJobs(city);
  const done: PartDone[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      let next = 0;
      let finished = 0;
      const give = (worker: Worker): void => {
        if (next < jobs.count) {
          worker.postMessage({ job: next++ } satisfies ToPartWorker);
        }
      };
      for (const worker of workers) {
        worker.onerror = (event) => {
          reject(new Error(`Scene worker failed: ${event.message}`));
        };
        worker.onmessage = ({ data }: MessageEvent<FromPartWorker>) => {
          done[data.job] = data.part;
          finished++;
          if (finished === jobs.count) {
            resolve();
          } else {
            give(worker);
          }
        };
        // One at a time: a second in hand would wait behind a long first one.
        give(worker);
      }
    });
  } finally {
    for (const worker of workers) {
      worker.terminate();
    }
  }
  return assemble(jobs.buildings, done);
}

const newWorker = (): Worker =>
  new Worker(new URL('./parts.worker.ts', import.meta.url), { type: 'module' });

function defaultThreads(): number {
  const cores = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency;
  return Math.max(1, Math.min(6, cores - 1));
}
