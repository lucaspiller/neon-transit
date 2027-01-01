import { BufferAttribute, BufferGeometry } from 'three/webgpu';
import type { PackedMesh } from './pack.ts';

/** A packed mesh as geometry for the city's materials. */
export function packedGeometry(packed: PackedMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(packed.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(packed.normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(packed.uvs, 2));
  geometry.setAttribute('color', new BufferAttribute(packed.colors, 3));
  // Every mesh in the city's materials has one, since the overlay reads it.
  const vertices = packed.positions.length / 3;
  geometry.setAttribute('lot', new BufferAttribute(packed.lots ?? new Float32Array(vertices), 1));
  // The walls' heights for the baked occlusion (zeros, read as open, where there are none).
  // Unorm16, so the shader gets height / OCC_RANGE.
  geometry.setAttribute(
    'occ',
    new BufferAttribute(packed.occ ?? new Uint16Array(vertices * 2), 2, true),
  );
  if (packed.facade !== undefined && packed.windows !== undefined) {
    geometry.setAttribute('facade', new BufferAttribute(packed.facade, 4));
    geometry.setAttribute('windows', new BufferAttribute(packed.windows, 4));
  }
  geometry.computeBoundingSphere();
  return geometry;
}
