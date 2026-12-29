import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import { layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { earthworkRows, groundSize } from '@neon-transit/roadlab/terrain3d.ts';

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

/** Mesh rows per terrain job. */
const BAND = 96;

/**
 * The terrain as separate jobs, one per band of mesh rows, so they can be
 * built on other threads. Each gives its rows' vertices and the triangles that
 * start on them; `joinTerrain` puts them together in job order.
 */
export interface TerrainJobs {
  readonly count: number;
  /** Vertices across and along the mesh. */
  readonly cols: number;
  readonly rows: number;
  build(job: number): TerrainMesh;
}

export function terrainJobs(city: City): TerrainJobs {
  const { network, layout } = cityRoads(city);
  const terrain = network.terrain;
  if (terrain === undefined) {
    throw new Error('The city network has no terrain');
  }
  const layered = layout.layers.size > 0;
  const fields = layers(layout).map((level) => elevation(network, layout, layered ? level : -1));
  const paved = [
    ...layout.streets,
    ...layout.junctions,
    ...layout.bends,
    ...layout.transitions,
  ].map(({ pavement }) => pavement);
  const { cols, rows } = groundSize(terrain);
  const spacing = (terrain.spacing * (terrain.cols - 1)) / (cols - 1);
  const build = (job: number): TerrainMesh => {
    // This band's mesh rows, and the ground rows they and their neighbours stand on. Road Lab's
    // rows run south from the north edge; the mesh's run north from the south.
    const j0 = job * BAND;
    const j1 = Math.min(rows, j0 + BAND);
    const from = Math.max(0, rows - 1 - j1);
    const to = Math.min(rows, rows - j0 + 1);
    const heights = earthworkRows(terrain, fields, paved, from, to);
    const at = (i: number, j: number): number => {
      const ci = Math.min(cols - 1, Math.max(0, i));
      const cj = Math.min(rows - 1, Math.max(0, j));
      return heights[(rows - 1 - cj - from) * cols + ci] ?? 0;
    };
    const n = (j1 - j0) * cols;
    const positions = new Float32Array(n * 3);
    const normals = new Float32Array(n * 3);
    const uvs = new Float32Array(n * 2);
    for (let j = j0; j < j1; j++) {
      for (let i = 0; i < cols; i++) {
        const v = (j - j0) * cols + i;
        positions[v * 3] = terrain.x0 + i * spacing;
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
    const quads = Math.max(0, Math.min(j1, rows - 1) - j0) * (cols - 1);
    const index = new Uint32Array(quads * 6);
    let k = 0;
    for (let j = j0; j < j1 && j + 1 < rows; j++) {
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
  };
  return { count: Math.ceil(rows / BAND), cols, rows, build };
}

/** The bands, in job order, as one mesh. */
export function joinTerrain(bands: readonly TerrainMesh[]): TerrainMesh {
  const join = <T extends Float32Array | Uint32Array>(
    make: (length: number) => T,
    part: (band: TerrainMesh) => T,
  ): T => {
    const out = make(bands.reduce((sum, band) => sum + part(band).length, 0));
    let at = 0;
    for (const band of bands) {
      out.set(part(band), at);
      at += part(band).length;
    }
    return out;
  };
  const floats = (n: number): Float32Array => new Float32Array(n);
  return {
    positions: join(floats, (band) => band.positions),
    normals: join(floats, (band) => band.normals),
    uvs: join(floats, (band) => band.uvs),
    index: join(
      (n) => new Uint32Array(n),
      (band) => band.index,
    ),
  };
}

export function buildTerrain(city: City): TerrainMesh {
  const jobs = terrainJobs(city);
  return joinTerrain(Array.from({ length: jobs.count }, (_, job) => jobs.build(job)));
}
