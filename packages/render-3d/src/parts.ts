import type { City } from '@neon-transit/core';
import type { BuildingStats, BuildingTile, TileDone } from './buildings.ts';
import { tileJobs, tileStats } from './buildings.ts';
import type { RoadBlock } from './roads.ts';
import { ROAD_DETAIL, roadBlockJobs } from './roads.ts';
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
  /** Blocks with roads, at the coarsest level only, row by row from the north-west. */
  readonly roads: readonly RoadBlock[];
}

/**
 * The jobs, numbered: each row of terrain chunks, then each building tile, then
 * each road block.
 */
export interface PartJobs {
  readonly count: number;
  build(job: number): PartDone;
  /** Every job number, in the order to hand them out: the longest kind (roads) first. */
  readonly order: readonly number[];
}

export type PartDone =
  | { readonly kind: 'terrain'; readonly chunks: readonly TerrainChunk[] }
  | { readonly kind: 'tile'; readonly done: TileDone }
  | { readonly kind: 'roads'; readonly block: RoadBlock | undefined };

export function partJobs(city: City): PartJobs & { readonly buildings: number } {
  const terrain = terrainJobs(city);
  const tiles = tileJobs(city);
  // Only the coarsest levels: the finer ones are built near the camera (LodWorkers).
  const coarsest = ROAD_DETAIL[ROAD_DETAIL.length - 1];
  if (coarsest === undefined) {
    throw new Error('No road detail levels');
  }
  const roads = roadBlockJobs(city, coarsest);
  const before = terrain.count + tiles.count;
  const build = (job: number): PartDone => {
    if (job < terrain.count) {
      return { kind: 'terrain', chunks: terrain.build(job, TERRAIN_STEPS.length - 1) };
    }
    if (job < before) {
      return { kind: 'tile', done: tiles.build(job - terrain.count) };
    }
    const block = job - before;
    return {
      kind: 'roads',
      block: roads.build(block % roads.side, Math.floor(block / roads.side)),
    };
  };
  const count = before + roads.count;
  // Long jobs first, so the last to finish are short ones and no thread waits on another.
  const order = Array.from({ length: count }, (_, job) => (job + before) % count);
  return { count, buildings: tiles.buildings, build, order };
}

/** Puts finished jobs, in job order, together into the scene's parts. */
function assemble(buildings: number, done: readonly PartDone[]): SceneParts {
  const terrain: TerrainChunk[] = [];
  const tiles: TileDone[] = [];
  const roads: RoadBlock[] = [];
  for (const part of done) {
    if (part.kind === 'terrain') {
      terrain.push(...part.chunks);
    } else if (part.kind === 'tile') {
      tiles.push(part.done);
    } else if (part.block !== undefined) {
      roads.push(part.block);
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
        const job = jobs.order[next++];
        if (job !== undefined) {
          worker.postMessage({ job } satisfies ToPartWorker);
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
