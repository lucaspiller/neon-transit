import type { BufferAttribute, Mesh } from 'three/webgpu';

/** What the renderer's backend keeps per attribute: its GPU buffer once uploaded. */
interface Backend {
  get(attribute: object): { buffer?: unknown; bufferGPU?: unknown };
}

const NO_OP = (): void => undefined;

/**
 * Lets go of `mesh`'s vertex and index arrays, but those named in `keep`, as soon as each is
 * on the GPU: a static mesh is drawn from there, and the arrays are only a copy (hundreds of
 * MB for the city's roads). What reads a mesh on the CPU (picking reads position, index and
 * lot) must keep what it reads. Each attribute keeps its count and its array's type, which is
 * all the renderer asks of it after the upload; the bounding sphere must be worked out before.
 * Only for geometry never written again: a released array can't be updated.
 */
export function releaseAfterUpload(mesh: Mesh, keep: readonly string[] = []): void {
  const { geometry } = mesh;
  const pending = new Map<string, BufferAttribute>();
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (!keep.includes(name) && !('isInterleavedBufferAttribute' in attribute)) {
      pending.set(name, attribute);
    }
  }
  if (geometry.index !== null && !keep.includes('index')) {
    pending.set('index', geometry.index);
  }
  if (pending.size === 0) {
    return;
  }
  // Checked after each draw: a pass may upload only some (a depth pass only position).
  mesh.onAfterRender = (renderer) => {
    const backend = (renderer as unknown as { backend: Backend }).backend;
    for (const [name, attribute] of pending) {
      const data = backend.get(attribute);
      if (data.buffer !== undefined || data.bufferGPU !== undefined) {
        attribute.array = new (
          attribute.array.constructor as new (length: number) => typeof attribute.array
        )(0);
        pending.delete(name);
      }
    }
    if (pending.size === 0) {
      mesh.onAfterRender = NO_OP;
    }
  };
}
