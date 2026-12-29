import type { City } from '@neon-transit/core';
import type { TileJobs } from './buildings.ts';
import { tileJobs } from './buildings.ts';
import type { FromLodWorker, LodDone, LodJob, ToLodWorker } from './lod.ts';
import { packedBuffers } from './pack.ts';
import type { RoadJobs, RoadPiece } from './roads.ts';
import { ROAD_BLOCK, ROAD_CHUNK, ROAD_DETAIL, roadJobs } from './roads.ts';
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
const roads = new Map<number, RoadJobs>();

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
    jobs = roadJobs(city, ROAD_DETAIL.slice(job.level, job.level + 1));
    roads.set(job.level, jobs);
  }
  // The block's chunks, on every layer: as roadJobs numbers them, layer by layer.
  const side = Math.ceil(city.size / ROAD_CHUNK);
  const chunks = side * side;
  const pieces: RoadPiece[] = [];
  for (let layer = 0; layer * chunks < jobs.count; layer++) {
    for (let cj = job.j * ROAD_BLOCK; cj < Math.min(side, (job.j + 1) * ROAD_BLOCK); cj++) {
      for (let ci = job.i * ROAD_BLOCK; ci < Math.min(side, (job.i + 1) * ROAD_BLOCK); ci++) {
        pieces.push(...jobs.build(layer * chunks + cj * side + ci));
      }
    }
  }
  return { kind: 'road', pieces };
}

function buffersOf(done: LodDone): ArrayBuffer[] {
  if (done.kind === 'tile') {
    return packedBuffers(done.meshes.values());
  }
  const views: ArrayBufferView[] =
    done.kind === 'terrain'
      ? [done.chunk.positions, done.chunk.normals, done.chunk.uvs, done.chunk.index]
      : done.pieces.flatMap((piece) => piece.levels.flatMap((m) => [m.positions, m.shades]));
  const buffers = new Set<ArrayBuffer>();
  for (const view of views) {
    if (view.buffer instanceof ArrayBuffer) {
      buffers.add(view.buffer);
    }
  }
  return [...buffers];
}
