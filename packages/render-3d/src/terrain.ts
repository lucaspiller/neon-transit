import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import { layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { earthworkRows, groundSize } from '@neon-transit/roadlab/terrain3d.ts';

/**
 * The terrain as square chunks of an even grid, z up, earthworked to the
 * roads the way Road Lab does it: cut or filled to just under the asphalt,
 * banked back to the natural ground over a few metres. Water is Road Lab's
 * too: pushed down under the rivers so the roads bridge them.
 *
 * Each chunk has its own vertices and one index per level of detail
 * (TERRAIN_STEPS), so the scene can draw a distant chunk with every 2nd,
 * 4th or 8th vertex. A skirt hangs from each chunk's edges, so the cracks
 * between neighbours at different levels show ground, not sky.
 */
export interface TerrainChunk {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** 0 to 1 across the city, for the ground texture. */
  readonly uvs: Float32Array;
  /** Triangles per level of TERRAIN_STEPS, finest first, skirts included. */
  readonly levels: readonly Uint16Array[];
  /** Bounding box, city metres: min x, y, z, then max x, y, z. */
  readonly box: readonly [number, number, number, number, number, number];
}

/** Grid cells along a chunk's side: a multiple of every step, and few enough for 16-bit indices. */
const CHUNK = 128;

/** Vertices each level of detail keeps, every nth along both axes: finest first. */
export const TERRAIN_STEPS: readonly number[] = [1, 2, 4, 8];

/** How far a skirt hangs below its chunk's edge, metres: deeper than the cracks it hides. */
const SKIRT = 4;

/**
 * The terrain as separate jobs, one per row of chunks, so they can be built
 * on other threads.
 */
export interface TerrainJobs {
  readonly count: number;
  /** Vertices across and along the whole grid. */
  readonly cols: number;
  readonly rows: number;
  build(job: number): TerrainChunk[];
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
  const { x0 } = terrain;
  const spacing = (terrain.spacing * (terrain.cols - 1)) / (cols - 1);
  const build = (job: number): TerrainChunk[] => {
    // This row of chunks' vertex rows, and the ground rows they and their neighbours stand on.
    // Road Lab's rows run south from the north edge; the mesh's run north from the south.
    const j0 = job * CHUNK;
    const j1 = Math.min(rows - 1, j0 + CHUNK);
    const from = Math.max(0, rows - 2 - j1);
    const to = Math.min(rows, rows - j0 + 1);
    const heights = earthworkRows(terrain, fields, paved, from, to);
    const at = (i: number, j: number): number => {
      const ci = Math.min(cols - 1, Math.max(0, i));
      const cj = Math.min(rows - 1, Math.max(0, j));
      return heights[(rows - 1 - cj - from) * cols + ci] ?? 0;
    };
    const chunks: TerrainChunk[] = [];
    for (let i0 = 0; i0 < cols - 1; i0 += CHUNK) {
      chunks.push(chunk(i0, Math.min(cols - 1, i0 + CHUNK), j0, j1));
    }
    return chunks;

    function chunk(i0: number, i1: number, j0: number, j1: number): TerrainChunk {
      const w = i1 - i0 + 1;
      const h = j1 - j0 + 1;
      // The grid, then a skirt vertex under each edge vertex: south, north, west, east.
      const edges = 2 * w + 2 * h;
      const n = w * h + edges;
      const positions = new Float32Array(n * 3);
      const normals = new Float32Array(n * 3);
      const uvs = new Float32Array(n * 2);
      const box: [number, number, number, number, number, number] = [
        x0 + i0 * spacing,
        j0 * spacing,
        Infinity,
        x0 + i1 * spacing,
        j1 * spacing,
        -Infinity,
      ];
      const put = (v: number, i: number, j: number, drop: number): void => {
        const z = at(i, j);
        positions[v * 3] = x0 + i * spacing;
        positions[v * 3 + 1] = j * spacing;
        positions[v * 3 + 2] = z - drop;
        const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * spacing);
        const dy = (at(i, j + 1) - at(i, j - 1)) / (2 * spacing);
        const l = Math.hypot(dx, dy, 1);
        normals[v * 3] = -dx / l;
        normals[v * 3 + 1] = -dy / l;
        normals[v * 3 + 2] = 1 / l;
        uvs[v * 2] = i / (cols - 1);
        uvs[v * 2 + 1] = j / (rows - 1);
        box[2] = Math.min(box[2], z - drop);
        box[5] = Math.max(box[5], z);
      };
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          put(j * w + i, i0 + i, j0 + j, 0);
        }
      }
      const south = w * h;
      const north = south + w;
      const west = north + w;
      const east = west + h;
      for (let i = 0; i < w; i++) {
        put(south + i, i0 + i, j0, SKIRT);
        put(north + i, i0 + i, j1, SKIRT);
      }
      for (let j = 0; j < h; j++) {
        put(west + j, i0, j0 + j, SKIRT);
        put(east + j, i1, j0 + j, SKIRT);
      }
      const levels = TERRAIN_STEPS.map((step) => {
        const xs = samples(w - 1, step);
        const ys = samples(h - 1, step);
        const quads = (xs.length - 1) * (ys.length - 1);
        // Skirts both ways round: which side a crack shows depends on where it's seen from.
        const skirts = 2 * (xs.length - 1) + 2 * (ys.length - 1);
        const index = new Uint16Array((quads + skirts * 2) * 6);
        let k = 0;
        const quad = (a: number, b: number, c: number, d: number): void => {
          index.set([a, b, c, a, c, d], k);
          k += 6;
        };
        for (let y = 0; y + 1 < ys.length; y++) {
          for (let x = 0; x + 1 < xs.length; x++) {
            const a = (ys[y] ?? 0) * w + (xs[x] ?? 0);
            const c = (ys[y + 1] ?? 0) * w + (xs[x + 1] ?? 0);
            quad(a, a + (xs[x + 1] ?? 0) - (xs[x] ?? 0), c, c - (xs[x + 1] ?? 0) + (xs[x] ?? 0));
          }
        }
        const wall = (
          top: (s: number) => number,
          under: (s: number) => number,
          s: readonly number[],
        ): void => {
          for (let q = 0; q + 1 < s.length; q++) {
            const p0 = s[q] ?? 0;
            const p1 = s[q + 1] ?? 0;
            quad(top(p0), top(p1), under(p1), under(p0));
            quad(top(p1), top(p0), under(p0), under(p1));
          }
        };
        wall(
          (x) => x,
          (x) => south + x,
          xs,
        );
        wall(
          (x) => (h - 1) * w + x,
          (x) => north + x,
          xs,
        );
        wall(
          (y) => y * w,
          (y) => west + y,
          ys,
        );
        wall(
          (y) => y * w + w - 1,
          (y) => east + y,
          ys,
        );
        return index;
      });
      return { positions, normals, uvs, levels, box };
    }
  };
  return { count: Math.ceil((rows - 1) / CHUNK), cols, rows, build };
}

/** 0, step, 2 step... up to `cells`, which is always in, so a short last chunk still meets its edge. */
function samples(cells: number, step: number): number[] {
  const out: number[] = [];
  for (let p = 0; p < cells; p += step) {
    out.push(p);
  }
  out.push(cells);
  return out;
}

export function buildTerrain(city: City): TerrainChunk[] {
  const jobs = terrainJobs(city);
  return Array.from({ length: jobs.count }, (_, job) => jobs.build(job)).flat();
}
