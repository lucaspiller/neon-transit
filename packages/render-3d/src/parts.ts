import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import type { BuildingStats, BuildingTile, TileDone, TileJobs } from './buildings.ts';
import { tileJobs, tileStats } from './buildings.ts';
import type { RoadBlock, RoadBlockJobs } from './roads.ts';
import { ROAD_DETAIL, roadBlockJobs } from './roads.ts';
import type { TerrainChunk, TerrainJobs } from './terrain.ts';
import type { LodDone, LodJob } from './lod.ts';
import { LAWN_MASK_SIZE, lawnMask } from './lawn-mask.ts';
import { placeLamps } from './lamps.ts';
import { placeTrafficLights } from './traffic-lights/placement.ts';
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

/**
 * Each layer's jobs for one city, every level: what a scene worker builds
 * from, both the parts and the finer levels after them.
 */
export interface LayerJobs {
  readonly terrain: TerrainJobs;
  readonly tiles: TileJobs;
  readonly city: City;
  /** Road blocks at a level of ROAD_DETAIL, set up when first asked for. */
  roads(level: number): RoadBlockJobs;
}

export function layerJobs(city: City): LayerJobs {
  const terrain = terrainJobs(city);
  const tiles = tileJobs(city);
  const roads = new Map<number, RoadBlockJobs>();
  return {
    terrain,
    tiles,
    city,
    roads(level) {
      let jobs = roads.get(level);
      if (jobs === undefined) {
        const detail = ROAD_DETAIL[level];
        if (detail === undefined) {
          throw new Error(`No road detail level ${String(level)}`);
        }
        jobs = roadBlockJobs(city, detail);
        roads.set(level, jobs);
      }
      return jobs;
    },
  };
}

export function partJobs(
  city: City,
  layers = layerJobs(city),
): PartJobs & { readonly buildings: number } {
  const { terrain, tiles } = layers;
  // Only the coarsest levels: the finer ones are built near the camera (LodWorkers).
  const roads = layers.roads(ROAD_DETAIL.length - 1);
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

/** Builds a level of detail, or an edit's tile, from a city's layer jobs. */
export function buildLod(layers: LayerJobs, job: LodJob): LodDone {
  if (job.kind === 'tile') {
    return { kind: 'tile', meshes: layers.tiles.buildAt(job.tile, job.detail) };
  }
  if (job.kind === 'tilePart') {
    return { kind: 'tilePart', done: layers.tiles.build(job.tile) };
  }
  if (job.kind === 'terrain') {
    return { kind: 'terrain', chunk: layers.terrain.chunk(job.chunk, job.level) };
  }
  if (job.kind === 'street') {
    return {
      kind: 'street',
      lamps: placeLamps(layers.city),
      lights: placeTrafficLights(layers.city, job.track),
    };
  }
  if (job.kind === 'lawns') {
    return { kind: 'lawns', texels: lawnMask(layers.city, LAWN_MASK_SIZE, job.at) };
  }
  return { kind: 'road', block: layers.roads(job.level).build(job.i, job.j) };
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

/**
 * What the page tells a scene worker: the city once, then a finer level at a
 * time. With the city comes `queue` when it is to build the parts first.
 */
export type ToSceneWorker =
  { readonly city: City; readonly queue?: MessagePort } | { readonly lod: LodJob };

/** From a scene worker: how many parts there are, once set up; then each part, or a finer level. */
export type FromSceneWorker =
  | { readonly count: number; readonly buildings: number }
  | { readonly part: number; readonly done: PartDone }
  /** `bytes`: what its arrays hold, for the page's upload budget. */
  | { readonly lod: LodDone; readonly bytes: number };

/** Worker threads started before the city came, waiting for it, and the queue they'll share. */
const waiting: Worker[] = [];
let waitingQueue: Worker | undefined;

/**
 * Starts the scene's worker threads before there is a city to give them, so
 * they have loaded their code by the time it comes. A thread starts only
 * once the page's own thread is free for a moment, so starting them early
 * also keeps them from waiting behind whatever the page does with the city.
 */
export function startSceneWorkers(threads = defaultThreads()): void {
  if (typeof Worker === 'undefined') {
    return;
  }
  waitingQueue ??= newQueueWorker();
  while (waiting.length < threads) {
    waiting.push(newSceneWorker());
  }
}

/** The parts, and the threads that built them: they have the city, for its finer levels. */
export interface BuiltParts {
  readonly parts: SceneParts;
  readonly workers: readonly Worker[];
}

/**
 * Builds the parts on worker threads, so the page stays free meanwhile.
 * Each worker takes the next job from a queue as it finishes one: the queue
 * is a thread of its own, so a worker gets its next job straight away even
 * when the page's thread is busy. Builds them here when there are no workers
 * (Node, tests).
 */
export async function buildPartsInWorkers(
  city: City,
  threads = defaultThreads(),
): Promise<BuiltParts> {
  if (typeof Worker === 'undefined' || threads < 1) {
    return { parts: buildParts(city), workers: [] };
  }
  const workers = waiting.splice(0, threads);
  while (workers.length < threads) {
    workers.push(newSceneWorker());
  }
  const queue = waitingQueue ?? newQueueWorker();
  waitingQueue = undefined;
  const channels = workers.map(() => new MessageChannel());
  const ends = channels.map(({ port1 }) => port1);
  queue.postMessage(ends, ends);
  workers.forEach((worker, w) => {
    const end = channels[w]?.port2;
    if (end !== undefined) {
      worker.postMessage({ city, queue: end } satisfies ToSceneWorker, [end]);
    }
  });
  // The page needs the city's roads too (the lamps, the ground under things):
  // it works them out while the workers build.
  cityRoads(city);
  const done: PartDone[] = [];
  let buildings = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      let count: number | undefined;
      let finished = 0;
      for (const worker of workers) {
        worker.onerror = (event) => {
          reject(new Error(`Scene worker failed: ${event.message}`));
        };
        worker.onmessage = ({ data }: MessageEvent<FromSceneWorker>) => {
          if ('count' in data) {
            count = data.count;
            buildings = data.buildings;
          } else if ('part' in data) {
            done[data.part] = data.done;
            finished++;
          }
          if (finished === count) {
            resolve();
          }
        };
      }
    });
  } catch (error) {
    for (const worker of workers) {
      worker.terminate();
    }
    throw error;
  } finally {
    queue.terminate();
  }
  for (const worker of workers) {
    worker.onmessage = null;
    worker.onerror = null;
  }
  return { parts: assemble(buildings, done), workers };
}

/** A scene worker thread: give it the city first (ToSceneWorker). */
export const newSceneWorker = (): Worker =>
  new Worker(new URL('./scene.worker.ts', import.meta.url), { type: 'module' });

/** The parts' queue: give it a port per scene worker (queue.worker.ts). */
const newQueueWorker = (): Worker =>
  new Worker(new URL('./queue.worker.ts', import.meta.url), { type: 'module' });

function defaultThreads(): number {
  const cores = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency;
  return Math.max(1, Math.min(6, cores - 1));
}
