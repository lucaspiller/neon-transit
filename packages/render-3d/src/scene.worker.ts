import type { LodDone } from './lod.ts';
import type { FromSceneWorker, LayerJobs, PartDone, PartJobs, ToSceneWorker } from './parts.ts';
import { packedBuffers } from './pack.ts';
import { buildLod, layerJobs, partJobs } from './parts.ts';
import { roadBuffers } from './roads.ts';
import { PointMemo } from '@neon-transit/roadlab/elevation-layers.ts';

/**
 * Builds a city's scene: given the city, the parts it loads with
 * (buildPartsInWorkers), taken from a queue, and after them finer levels
 * near the camera (LodWorkers). The same thread does both, so the finer
 * levels start with its code loaded and the city's roads already worked out.
 */
interface Scope {
  onmessage: ((event: MessageEvent<ToSceneWorker>) => void) | null;
  postMessage(message: FromSceneWorker, transfer: Transferable[]): void;
}

const scope = self as unknown as Scope;
let layers: LayerJobs | undefined;

/** Seconds without a job after which the thread lets go of its height memos. */
const IDLE_SECONDS = 3;
let idle: ReturnType<typeof setTimeout> | undefined;

/** After each job: once no other comes for a while, empty the memos (PointMemo.trimAll). */
function rest(): void {
  clearTimeout(idle);
  idle = setTimeout(() => {
    PointMemo.trimAll();
  }, IDLE_SECONDS * 1000);
}

scope.onmessage = ({ data }) => {
  if ('city' in data) {
    layers = layerJobs(data.city);
    // Without a queue, an edited city: only finer levels and an edit's parts come.
    if (data.queue !== undefined) {
      const parts = partJobs(data.city, layers);
      scope.postMessage({ count: parts.count, buildings: parts.buildings }, []);
      takeParts(parts, data.queue);
    }
    return;
  }
  if (layers === undefined) {
    throw new Error('Scene worker got a job before its city');
  }
  const done = buildLod(layers, data.lod);
  const buffers = lodBuffers(done);
  const bytes = buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
  scope.postMessage({ lod: done, bytes }, buffers);
  rest();
};

/** Builds the part the queue gives, and asks for another, till they run out. */
function takeParts(parts: PartJobs, queue: MessagePort): void {
  queue.onmessage = ({ data }: MessageEvent<number>) => {
    const part = parts.order[data];
    if (part === undefined) {
      queue.close();
      return;
    }
    const done = parts.build(part);
    scope.postMessage({ part, done }, partBuffers(done));
    queue.postMessage(null);
    rest();
  };
  queue.postMessage(null);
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
  if (done.kind === 'tilePart') {
    return partBuffers({ kind: 'tile', done: done.done });
  }
  if (done.kind === 'road') {
    return roadBuffers(done.block);
  }
  if (done.kind === 'lawns') {
    return viewBuffers([done.texels]);
  }
  if (done.kind === 'street') {
    return [];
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
