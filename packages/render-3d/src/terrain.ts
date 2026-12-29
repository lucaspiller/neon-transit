import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import { layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { earthworks } from '@neon-transit/roadlab/terrain3d.ts';

/**
 * The terrain as an indexed grid, z up, earthworked to the roads the way
 * Road Lab does it: cut or filled to just under the asphalt, banked back to
 * the natural ground over a few metres. Water is Road Lab's too: pushed down
 * under the rivers so the roads bridge them.
 */
export interface TerrainMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** 0 to 1 across the city, for the ground texture. */
  readonly uvs: Float32Array;
  readonly index: Uint32Array;
}

export function buildTerrain(city: City): TerrainMesh {
  const { network, layout } = cityRoads(city);
  const terrain = network.terrain;
  if (terrain === undefined) {
    throw new Error('The city network has no terrain');
  }
  const layered = layout.layers.size > 0;
  const fields = layers(layout).map((level) => elevation(network, layout, layered ? level : -1));
  const paved = [...layout.streets, ...layout.junctions, ...layout.bends, ...layout.transitions];
  const ground = earthworks(
    terrain,
    fields,
    paved.map(({ pavement }) => pavement),
  );
  const { cols, rows, heights } = ground;
  const spacing = (terrain.spacing * (terrain.cols - 1)) / (cols - 1);
  // Road Lab's rows run south from the north edge; the mesh's run north from the south.
  const at = (i: number, j: number): number => {
    const ci = Math.min(cols - 1, Math.max(0, i));
    const cj = Math.min(rows - 1, Math.max(0, j));
    return heights[(rows - 1 - cj) * cols + ci] ?? 0;
  };
  const positions = new Float32Array(cols * rows * 3);
  const normals = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const v = j * cols + i;
      positions[v * 3] = ground.x0 + i * spacing;
      positions[v * 3 + 1] = j * spacing;
      positions[v * 3 + 2] = at(i, j);
      const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * spacing);
      const dy = (at(i, j + 1) - at(i, j - 1)) / (2 * spacing);
      const l = Math.hypot(dx, dy, 1);
      normals[v * 3] = -dx / l;
      normals[v * 3 + 1] = -dy / l;
      normals[v * 3 + 2] = 1 / l;
      uvs[v * 2] = i / (cols - 1);
      uvs[v * 2 + 1] = j / (rows - 1);
    }
  }
  const index = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let k = 0;
  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < cols; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols + 1;
      const d = a + cols;
      index.set([a, b, c, a, c, d], k);
      k += 6;
    }
  }
  return { positions, normals, uvs, index };
}
