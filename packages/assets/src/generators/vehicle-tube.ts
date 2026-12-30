import type { MeshData, Paint, Vec3 } from '../kit/mesh.ts';
import { tube } from '../kit/shapes.ts';

/** Correct the shared tube helper's reversed second triangle in every quad. */
export function solidTube(
  path: readonly Vec3[],
  radius: number,
  paint: Paint,
  segments: number,
): MeshData {
  const mesh = tube(path, radius, paint, segments);
  for (let first = 0; first < mesh.vertexCount; first += 6) {
    for (const [values, size] of [
      [mesh.positions, 3],
      [mesh.normals, 3],
      [mesh.uvs, 2],
      [mesh.colors, 3],
      [mesh.facade, 4],
      [mesh.windows, 4],
    ] as const) {
      for (let k = 0; k < size; k++) {
        const a = (first + 4) * size + k;
        const b = (first + 5) * size + k;
        const value = values[a] ?? 0;
        values[a] = values[b] ?? 0;
        values[b] = value;
      }
    }
  }
  return mesh;
}
