import type { BufferGeometry, Material } from 'three/webgpu';
import { InstancedMesh } from 'three/webgpu';

/**
 * Instances at which three stops keeping an InstancedMesh's matrices in a uniform buffer and
 * reads them as an instanced attribute instead: its uniform buffer limit, 64 KiB, holds
 * 1024 of the 64-byte matrices. Below that three writes the whole uniform buffer again every
 * time the mesh is drawn, in every pass and whether or not a matrix changed (a shadow-casting
 * forest or lamp group then uploads twice a frame, for nothing); an attribute goes up only when
 * its version changes.
 */
const ATTRIBUTE_FROM = 1025;

/**
 * An InstancedMesh for `count` instances that keeps its matrices out of a uniform buffer, so a
 * mesh that rarely changes costs no upload per draw. Pads the buffer (a few tens of kilobytes)
 * and draws `count`; `mesh.count` is `count` here, so bounds and draws ignore the padding.
 * Use it for static or rarely changed groups; a mesh that moves every frame is uploaded
 * either way.
 */
export function instancedMesh(
  geometry: BufferGeometry,
  material: Material | Material[],
  count: number,
): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, Math.max(count, ATTRIBUTE_FROM));
  mesh.count = count;
  return mesh;
}
