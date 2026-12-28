import type { City } from '@neon-transit/core';

/** The terrain as an indexed grid, one vertex per height sample, z up. */
export interface TerrainMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** 0 to 1 across the city, for the ground texture. */
  readonly uvs: Float32Array;
  readonly index: Uint32Array;
}

export function buildTerrain(city: City): TerrainMesh {
  const n = city.terrain.samples;
  const h = city.terrain.heights;
  const step = city.size / (n - 1);
  const positions = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  const uvs = new Float32Array(n * n * 2);
  const at = (i: number, j: number): number =>
    h[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))] ?? 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const v = j * n + i;
      positions[v * 3] = i * step;
      positions[v * 3 + 1] = j * step;
      positions[v * 3 + 2] = at(i, j);
      const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * step);
      const dy = (at(i, j + 1) - at(i, j - 1)) / (2 * step);
      const l = Math.hypot(dx, dy, 1);
      normals[v * 3] = -dx / l;
      normals[v * 3 + 1] = -dy / l;
      normals[v * 3 + 2] = 1 / l;
      uvs[v * 2] = i / (n - 1);
      uvs[v * 2 + 1] = j / (n - 1);
    }
  }
  const index = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j + 1 < n; j++) {
    for (let i = 0; i + 1 < n; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = a + n;
      index.set([a, b, c, a, c, d], k);
      k += 6;
    }
  }
  return { positions, normals, uvs, index };
}
