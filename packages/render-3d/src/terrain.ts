import type { City } from '@neon-transit/core';
import { groundCaps } from './floors.ts';
import type { TerrainGrid } from './parks/site.ts';
import { cityRoads } from '@neon-transit/core';
import { layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { earthworkArea, earthworkRows, groundSize } from '@neon-transit/roadlab/terrain3d.ts';

/**
 * The terrain as square chunks of an even grid, z up, earthworked to the
 * roads the way Road Lab does it: cut or filled to just under the asphalt,
 * banked back to the natural ground over a few metres. Water is Road Lab's
 * too: pushed down under the rivers so the roads bridge them.
 *
 * A chunk is built at one level of detail (TERRAIN_STEPS) at a time, with
 * only the vertices that level keeps, so the scene can build the coarse
 * levels with the city and the fine ones only for the chunks near the camera.
 * A skirt hangs from each chunk's edges, so the cracks between neighbours at
 * different levels show ground, not sky.
 */
export interface TerrainChunk {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** 0 to 1 across the city, for the ground texture. */
  readonly uvs: Float32Array;
  /** Its triangles, skirts included. */
  readonly index: Uint16Array;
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
 * on other threads. Chunks are numbered row by row, south first.
 */
export interface TerrainJobs {
  readonly count: number;
  /** Vertices across and along the whole grid. */
  readonly cols: number;
  readonly rows: number;
  /** A row of chunks at a level of TERRAIN_STEPS. */
  build(job: number, level: number): TerrainChunk[];
  /** One chunk, by number, at a level. */
  chunk(chunk: number, level: number): TerrainChunk;
}

/** What earthworking the city's ground needs, set up once per city. */
interface Earthworks {
  readonly terrain: Parameters<typeof earthworkRows>[0];
  readonly fields: Parameters<typeof earthworkRows>[1];
  readonly paved: Parameters<typeof earthworkRows>[2];
  readonly cols: number;
  readonly rows: number;
  readonly x0: number;
  /** Metres between the ground mesh's vertices. */
  readonly spacing: number;
}

const earthworksCache = new WeakMap<City, Earthworks>();

function cityEarthworks(city: City): Earthworks {
  const known = earthworksCache.get(city);
  if (known !== undefined) {
    return known;
  }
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
  const works = { terrain, fields, paved, cols, rows, x0: terrain.x0, spacing };
  earthworksCache.set(city, works);
  return works;
}

/**
 * Where the terrain mesh's vertices are, at every level: for laying things on
 * its own triangles. Cheap: no earthworks are worked out for it.
 */
export function terrainGrid(city: City): TerrainGrid {
  const terrain = cityRoads(city).network.terrain;
  if (terrain === undefined) {
    throw new Error('The city network has no terrain');
  }
  const { cols } = groundSize(terrain);
  const spacing = (terrain.spacing * (terrain.cols - 1)) / (cols - 1);
  return { x0: terrain.x0, y0: 0, spacing, steps: TERRAIN_STEPS };
}

/**
 * The ground's height as the terrain mesh has it (earthworked to the roads)
 * over a box of the city, bilinear between the mesh's vertices: for anything
 * laid on the ground near a road, where the natural ground (heightAt) can be
 * a metre off the cut or filled ground drawn. Outside the box, clamped to it.
 */
export function earthworkedGround(
  city: City,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
): (x: number, y: number) => number {
  const { terrain, fields, paved, cols, rows, x0, spacing } = cityEarthworks(city);
  const i0 = Math.max(0, Math.floor((bx0 - x0) / spacing) - 1);
  const i1 = Math.min(cols - 1, Math.ceil((bx1 - x0) / spacing) + 1);
  const j0 = Math.max(0, Math.floor(by0 / spacing) - 1);
  const j1 = Math.min(rows - 1, Math.ceil(by1 / spacing) + 1);
  // Road Lab's rows run south from the north edge; mesh row j is Road Lab's rows - 1 - j.
  const from = rows - 1 - j1;
  const to = rows - j0;
  const w = i1 + 1 - i0;
  // Only the roads near enough to bank the ground here: earthworking looks at every outline given.
  const reach = 30;
  const near = paved.filter((outline) => {
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of outline) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      // Road Lab's y runs south.
      minY = Math.min(minY, -p.y);
      maxY = Math.max(maxY, -p.y);
    }
    return maxX >= bx0 - reach && minX <= bx1 + reach && maxY >= by0 - reach && minY <= by1 + reach;
  });
  const heights = earthworkArea(terrain, fields, near, i0, i1 + 1, from, to);
  const caps = groundCaps(city);
  const at = (i: number, j: number): number => {
    const ci = Math.min(i1, Math.max(i0, i));
    const cj = Math.min(j1, Math.max(j0, j));
    return Math.min(heights[(rows - 1 - cj - from) * w + (ci - i0)] ?? 0, caps(ci, cj));
  };
  return (x, y) => {
    const gx = Math.min(i1, Math.max(i0, (x - x0) / spacing));
    const gy = Math.min(j1, Math.max(j0, y / spacing));
    const i = Math.min(i1 - 1, Math.floor(gx));
    const j = Math.min(j1 - 1, Math.floor(gy));
    const fx = gx - i;
    const fy = gy - j;
    const south = at(i, j) * (1 - fx) + at(i + 1, j) * fx;
    const north = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
    return south * (1 - fy) + north * fy;
  };
}

export function terrainJobs(city: City): TerrainJobs {
  const { terrain, fields, paved, cols, rows, x0, spacing } = cityEarthworks(city);
  // Held under the floors of the buildings on it.
  const caps = groundCaps(city);
  const across = Math.ceil((cols - 1) / CHUNK);
  // Per row of chunks, its ground heights: earthworking is most of the cost, and a
  // worker building one chunk at a time comes back to the same rows.
  const bands = new Map<number, (i: number, j: number) => number>();
  const band = (job: number): ((i: number, j: number) => number) => {
    const known = bands.get(job);
    if (known !== undefined) {
      return known;
    }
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
      return Math.min(heights[(rows - 1 - cj - from) * cols + ci] ?? 0, caps(ci, cj));
    };
    bands.set(job, at);
    return at;
  };
  const chunkAt = (job: number, c: number, level: number): TerrainChunk => {
    const at = band(job);
    const i0 = c * CHUNK;
    const j0 = job * CHUNK;
    return chunk(at, i0, Math.min(cols - 1, i0 + CHUNK), j0, Math.min(rows - 1, j0 + CHUNK), level);
  };
  const build = (job: number, level: number): TerrainChunk[] => {
    const chunks = Array.from({ length: across }, (_, c) => chunkAt(job, c, level));
    bands.delete(job);
    return chunks;
  };
  return {
    count: Math.ceil((rows - 1) / CHUNK),
    cols,
    rows,
    build,
    chunk: (n, level) => chunkAt(Math.floor(n / across), n % across, level),
  };

  function chunk(
    at: (i: number, j: number) => number,
    i0: number,
    i1: number,
    j0: number,
    j1: number,
    level: number,
  ): TerrainChunk {
    const step = TERRAIN_STEPS[level] ?? 1;
    const xs = samples(i1 - i0, step);
    const ys = samples(j1 - j0, step);
    const w = xs.length;
    const h = ys.length;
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
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        put(y * w + x, i0 + (xs[x] ?? 0), j0 + (ys[y] ?? 0), 0);
      }
    }
    const south = w * h;
    const north = south + w;
    const west = north + w;
    const east = west + h;
    for (let x = 0; x < w; x++) {
      put(south + x, i0 + (xs[x] ?? 0), j0, SKIRT);
      put(north + x, i0 + (xs[x] ?? 0), j1, SKIRT);
    }
    for (let y = 0; y < h; y++) {
      put(west + y, i0, j0 + (ys[y] ?? 0), SKIRT);
      put(east + y, i1, j0 + (ys[y] ?? 0), SKIRT);
    }
    const quads = (w - 1) * (h - 1);
    // Skirts both ways round: which side a crack shows depends on where it's seen from.
    const skirts = 2 * (w - 1) + 2 * (h - 1);
    const index = new Uint16Array((quads + skirts * 2) * 6);
    let k = 0;
    const quad = (a: number, b: number, c: number, d: number): void => {
      index.set([a, b, c, a, c, d], k);
      k += 6;
    };
    for (let y = 0; y + 1 < h; y++) {
      for (let x = 0; x + 1 < w; x++) {
        const a = y * w + x;
        const c = (y + 1) * w + x + 1;
        quad(a, a + 1, c, c - 1);
      }
    }
    {
      const ids = (n: number): number[] => Array.from({ length: n }, (_, q) => q);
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
      // At the finest level the land round the city starts from this mesh's own border vertices
      // (drawnEdge), so there is no crack to hide there, and a skirt on the border only shows as
      // a dark dotted line along it. Coarser levels have fewer vertices there: they keep theirs.
      const meets = level === 0;
      if (!(meets && j0 === 0)) {
        wall(
          (x) => x,
          (x) => south + x,
          ids(w),
        );
      }
      if (!(meets && j1 === rows - 1)) {
        wall(
          (x) => (h - 1) * w + x,
          (x) => north + x,
          ids(w),
        );
      }
      if (!(meets && i0 === 0)) {
        wall(
          (y) => y * w,
          (y) => west + y,
          ids(h),
        );
      }
      if (!(meets && i1 === cols - 1)) {
        wall(
          (y) => y * w + w - 1,
          (y) => east + y,
          ids(h),
        );
      }
    }
    return { positions, normals, uvs, index: index.subarray(0, k), box };
  }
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

/** Every chunk at a level of TERRAIN_STEPS, in chunk order. */
export function buildTerrain(city: City, level = 0): TerrainChunk[] {
  const jobs = terrainJobs(city);
  return Array.from({ length: jobs.count }, (_, job) => jobs.build(job, level)).flat();
}

/** Vertices along a side of the blocks drawnGround works the ground out in. */
const BLOCK = 8;

interface Drawn {
  readonly ground: (x: number, y: number) => number;
  /** The mesh's vertex (i, j) height, j counting north: clamped to the grid. */
  readonly at: (i: number, j: number) => number;
  readonly cols: number;
  readonly rows: number;
  readonly x0: number;
  readonly spacing: number;
}

const drawn = new WeakMap<City, Drawn>();

/**
 * The ground's height where the terrain mesh draws it, city metres: the
 * natural ground earthworked to the roads, which near a street can be a
 * metre or more off heightAt. Read off the finest level's triangles, so
 * things laid on it sit on what shows. Works the ground out a block at a
 * time as it's asked for, and keeps it.
 */
export function drawnGround(city: City): (x: number, y: number) => number {
  return drawnTerrain(city).ground;
}

/** Where the drawn mesh's vertices are: its x origin and the metres between them (y starts at 0). */
export function drawnMesh(city: City): { x0: number; spacing: number } {
  const { x0, spacing } = drawnTerrain(city);
  return { x0, spacing };
}

/** One side of the terrain mesh's border: its vertices at the finest level, with their normals. */
export interface DrawnEdgeSide {
  /** Where along the side each vertex is, city metres, south to north or west to east. */
  readonly t: Float64Array;
  readonly z: Float64Array;
  /** x, y, z of each vertex's normal, as the mesh has it. */
  readonly normals: Float32Array;
}

const edges = new WeakMap<City, readonly DrawnEdgeSide[]>();

/**
 * The terrain mesh's border at its finest level, as the four sides (west, east, south, north):
 * every vertex's height and normal exactly as the chunks have them, for the land round the city
 * to start from.
 */
export function drawnEdge(city: City): readonly DrawnEdgeSide[] {
  const known = edges.get(city);
  if (known !== undefined) {
    return known;
  }
  const { at, cols, rows, x0, spacing } = drawnTerrain(city);
  const side = (
    n: number,
    vertex: (k: number) => [number, number],
    along: 0 | 1,
  ): DrawnEdgeSide => {
    const t = new Float64Array(n);
    const z = new Float64Array(n);
    const normals = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      const [i, j] = vertex(k);
      t[k] = along === 0 ? x0 + i * spacing : j * spacing;
      z[k] = at(i, j);
      // As a chunk's vertices have it: a central difference, clamped at the grid's edge.
      const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * spacing);
      const dy = (at(i, j + 1) - at(i, j - 1)) / (2 * spacing);
      const l = Math.hypot(dx, dy, 1);
      normals[k * 3] = -dx / l;
      normals[k * 3 + 1] = -dy / l;
      normals[k * 3 + 2] = 1 / l;
    }
    return { t, z, normals };
  };
  const out = [
    side(rows, (k) => [0, k], 1),
    side(rows, (k) => [cols - 1, k], 1),
    side(cols, (k) => [k, 0], 0),
    side(cols, (k) => [k, rows - 1], 0),
  ];
  edges.set(city, out);
  return out;
}

function drawnTerrain(city: City): Drawn {
  const known = drawn.get(city);
  if (known !== undefined) {
    return known;
  }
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
  // Each outline's box, so a block only hands on the outlines near it.
  const boxes = paved.map((outline) => {
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const q of outline) {
      minX = Math.min(minX, q.x);
      maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y);
      maxY = Math.max(maxY, q.y);
    }
    return { minX, maxX, minY, maxY };
  });
  // Further than the earthworks look from a block, with room to spare.
  const reach = 20 * spacing;
  const blocks = new Map<number, Float32Array>();
  // Held under the floors of the buildings on it.
  const caps = groundCaps(city);
  // The mesh's vertex (i, j), j counting north; Road Lab's rows run south.
  const at = (i: number, j: number): number => {
    const ci = Math.min(cols - 1, Math.max(0, i));
    const r = rows - 1 - Math.min(rows - 1, Math.max(0, j));
    const bi = Math.floor(ci / BLOCK);
    const bj = Math.floor(r / BLOCK);
    const key = bj * Math.ceil(cols / BLOCK) + bi;
    const left = bi * BLOCK;
    const from = bj * BLOCK;
    const right = Math.min(cols, left + BLOCK);
    let block = blocks.get(key);
    if (block === undefined) {
      const to = Math.min(rows, from + BLOCK);
      const [bx0, bx1] = [x0 + left * spacing - reach, x0 + right * spacing + reach];
      const [by0, by1] = [terrain.y0 + from * spacing - reach, terrain.y0 + to * spacing + reach];
      const near = paved.filter((_, k) => {
        const box = boxes[k];
        return (
          box !== undefined &&
          box.maxX >= bx0 &&
          box.minX <= bx1 &&
          box.maxY >= by0 &&
          box.minY <= by1
        );
      });
      block = earthworkArea(terrain, fields, near, left, right, from, to);
      blocks.set(key, block);
    }
    return Math.min(
      block[(r - from) * (right - left) + ci - left] ?? 0,
      caps(ci, Math.min(rows - 1, Math.max(0, j))),
    );
  };
  const ground = (x: number, y: number): number => {
    const fx = (x - x0) / spacing;
    const fy = y / spacing;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const u = fx - i;
    const v = fy - j;
    // Each cell is two triangles split corner (i, j) to (i + 1, j + 1).
    const a = at(i, j);
    const c = at(i + 1, j + 1);
    return u >= v
      ? a + (at(i + 1, j) - a) * u + (c - at(i + 1, j)) * v
      : a + (at(i, j + 1) - a) * v + (c - at(i, j + 1)) * u;
  };
  const made = { ground, at, cols, rows, x0, spacing };
  drawn.set(city, made);
  return made;
}
