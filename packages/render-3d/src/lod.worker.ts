import type { City } from '@neon-transit/core';
import type { TileJobs } from './buildings.ts';
import { tileJobs } from './buildings.ts';
import type { FromLodWorker, LodDone, LodJob, ToLodWorker } from './lod.ts';
import { packedBuffers } from './pack.ts';
import type { RoadBlockJobs } from './roads.ts';
import { ROAD_DETAIL, roadBlockJobs, roadBuffers } from './roads.ts';
import type { TerrainJobs } from './terrain.ts';
import { terrainJobs } from './terrain.ts';

/** Builds levels of detail for LodWorkers: given the city, then a job at a time. */
interface Scope {
  onmessage: ((event: MessageEvent<ToLodWorker>) => void) | null;
  postMessage(message: FromLodWorker, transfer: Transferable[]): void;
}

const scope = self as unknown as Scope;
let city: City | undefined;
// Each set up when first needed: a worker may never be asked for some.
let tiles: TileJobs | undefined;
let terrain: TerrainJobs | undefined;
const roads = new Map<number, RoadBlockJobs>();

scope.onmessage = ({ data }) => {
  if ('city' in data) {
    city = data.city;
    return;
  }
  if (city === undefined) {
    throw new Error('Detail worker got a job before its city');
  }
  const done = build(city, data.job);
  scope.postMessage({ done }, buffersOf(done));
};

function build(city: City, job: LodJob): LodDone {
  if (job.kind === 'tile') {
    tiles ??= tileJobs(city);
    return { kind: 'tile', meshes: tiles.buildAt(job.tile, job.detail) };
  }
  if (job.kind === 'terrain') {
    terrain ??= terrainJobs(city);
    return { kind: 'terrain', chunk: terrain.chunk(job.chunk, job.level) };
  }
  let jobs = roads.get(job.level);
  if (jobs === undefined) {
    const detail = ROAD_DETAIL[job.level];
    if (detail === undefined) {
      throw new Error(`No road detail level ${String(job.level)}`);
    }
    jobs = roadBlockJobs(city, detail);
    roads.set(job.level, jobs);
  }
  return { kind: 'road', block: jobs.build(job.i, job.j) };
}

function buffersOf(done: LodDone): ArrayBuffer[] {
  if (done.kind === 'tile') {
    return packedBuffers(done.meshes.values());
  }
  if (done.kind === 'road') {
    return roadBuffers(done.block);
  }
  const views: ArrayBufferView[] = [
    done.chunk.positions,
    done.chunk.normals,
    done.chunk.uvs,
    done.chunk.index,
  ];
  const buffers = new Set<ArrayBuffer>();
  for (const view of views) {
    if (view.buffer instanceof ArrayBuffer) {
      buffers.add(view.buffer);
    }
  }
  return [...buffers];
}
