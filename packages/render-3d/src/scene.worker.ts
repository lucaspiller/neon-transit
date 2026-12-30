import type { LodDone, LodJob } from './lod.ts';
import type { FromSceneWorker, LayerJobs, PartDone, PartJobs, ToSceneWorker } from './parts.ts';
import { packedBuffers } from './pack.ts';
import { layerJobs, partJobs } from './parts.ts';
import { roadBuffers } from './roads.ts';

/**
 * Builds a city's scene: given the city, then job numbers for the parts it
 * loads with (buildPartsInWorkers), and after them finer levels near the
 * camera (LodWorkers). The same thread does both, so the finer levels start
 * with its code loaded and the city's roads already worked out.
 */
interface Scope {
  onmessage: ((event: MessageEvent<ToSceneWorker>) => void) | null;
  postMessage(message: FromSceneWorker, transfer: Transferable[]): void;
}

const scope = self as unknown as Scope;
let layers: LayerJobs | undefined;
let parts: PartJobs | undefined;

scope.onmessage = ({ data }) => {
  if ('city' in data) {
    layers = layerJobs(data.city);
    parts = partJobs(data.city, layers);
    return;
  }
  if (layers === undefined || parts === undefined) {
    throw new Error('Scene worker got a job before its city');
  }
  if ('part' in data) {
    const done = parts.build(data.part);
    scope.postMessage({ part: data.part, done }, partBuffers(done));
    return;
  }
  const done = buildLod(layers, data.lod);
  scope.postMessage({ lod: done }, lodBuffers(done));
};

function buildLod(layers: LayerJobs, job: LodJob): LodDone {
  if (job.kind === 'tile') {
    return { kind: 'tile', meshes: layers.tiles.buildAt(job.tile, job.detail) };
  }
  if (job.kind === 'terrain') {
    return { kind: 'terrain', chunk: layers.terrain.chunk(job.chunk, job.level) };
  }
  return { kind: 'road', block: layers.roads(job.level).build(job.i, job.j) };
}

/** Every typed array's buffer in a part, once each, to hand over rather than copy. */
function partBuffers(part: PartDone): ArrayBuffer[] {
  if (part.kind === 'terrain') {
    return viewBuffers(
      part.chunks.flatMap(({ positions, normals, uvs, index }) => [positions, normals, uvs, index]),
    );
  }
  if (part.kind === 'tile') {
    return packedBuffers(part.done.tile?.levels.flatMap((level) => [...level.values()]) ?? []);
  }
  return roadBuffers(part.block);
}

function lodBuffers(done: LodDone): ArrayBuffer[] {
  if (done.kind === 'tile') {
    return packedBuffers(done.meshes.values());
  }
  if (done.kind === 'road') {
    return roadBuffers(done.block);
  }
  const { positions, normals, uvs, index } = done.chunk;
  return viewBuffers([positions, normals, uvs, index]);
}

function viewBuffers(views: readonly ArrayBufferView[]): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const view of views) {
    if (view.buffer instanceof ArrayBuffer) {
      buffers.add(view.buffer);
    }
  }
  return [...buffers];
}
