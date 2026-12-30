import type { City } from '@neon-transit/core';
import { cityRoads, toRoadLab } from '@neon-transit/core';
import type { Coat } from '@neon-transit/roadlab/draw.ts';
import { draw, layers } from '@neon-transit/roadlab/draw.ts';
import type { Elevation } from '@neon-transit/roadlab/elevation.ts';
import type { Layout } from '@neon-transit/roadlab/geometry.ts';
import { elevation, nodeKey, roadKey } from '@neon-transit/roadlab/elevation.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import type { Zone } from '@neon-transit/roadlab/roads3d.ts';
import { coatLevel, coatRegion, slab } from '@neon-transit/roadlab/roads3d.ts';

/**
 * The city's roads as Road Lab draws them: its coats (decks, piers, pavement,
 * asphalt, kerbs, paint) built into slabs over the road heights, then turned
 * from Road Lab's y-up frame (x, height, -north) into the city's z-up one.
 *
 * The city is cut into square chunks and each chunk's surfaces are drawn on
 * their own. That keeps the mesh builder's sloped boxes few per chunk (it
 * checks every box for every triangle) and gives three.js something to cull.
 */

/** Chunk side, metres. */
export const ROAD_CHUNK = 150;

/** Road chunks drawn together, per side: a level of detail per block. */
export const ROAD_BLOCK = 2;
/** Flat coats (paint) sit this far above the coat before them. Road Lab uses 1 cm. */
const FLAT_LIFT = 0.04;
/**
 * Least step the slabs are cut at on sloped ground, metres. Road Lab goes down
 * to 1.5 m so paint never sinks into the asphalt on a sharp crest; the game
 * lifts paint more and cuts coarser, or the city runs to tens of millions of
 * triangles.
 */
const MIN_STEP = 5;
/**
 * Decks only where a road stands this far above the ground somewhere: lower,
 * the earthworked ground fills up to it and hides the deck's walls anyway.
 */
const DECK_GAP = 1.5;

/**
 * How coarse each level of detail is, finest first; road-lod.ts picks one
 * per block by distance. Seen from afar a road needs neither its kerbs'
 * 15 cm walls nor paint's few-centimetre ones, nor a cut every 5 m on a
 * slope. Seed 1's roads: 10.5M triangles finest, 2.6M, then 1.4M. Coarser
 * steps than 4 times save little more (1.2M at 8), and simplifying the
 * outlines with Clipper adds triangles rather than saving them, and eats
 * thin paint.
 */
export interface RoadDetail {
  /** Times the cut steps on slopes and ramps (MIN_STEP and Road Lab's own). */
  readonly step: number;
  /** Walls lower than this go, metres: kerbs and paint, not decks or banks. */
  readonly wall: number;
}

export const ROAD_DETAIL: readonly RoadDetail[] = [
  { step: 1, wall: 0 },
  { step: 2, wall: 0.5 },
  { step: 4, wall: 0.5 },
];

/** One level of detail of a piece: plain triangles. */
export interface RoadMesh {
  /** City space, z up. */
  readonly positions: Float32Array;
  /** Grey multiplier per vertex: 1 on tops, darker on walls facing away from the light. */
  readonly shades: Float32Array;
}

export interface RoadPiece {
  /** Road Lab's coat id: deck, piers, pavement, asphalt, reservation, kerbs, markings. */
  readonly coat: string;
  /** Which chunk, row by row from the north-west: see ROAD_CHUNK. */
  readonly chunk: number;
  /** One per ROAD_DETAIL level, finest first; any may be empty. */
  readonly levels: readonly RoadMesh[];
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const boundsOf = (points: readonly Point[]): Bounds => {
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { minX, maxX, minY, maxY };
};

const meets = (a: Bounds, b: Bounds): boolean =>
  a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;

/** A field's sloped boxes by chunk-sized cell, so a coat checks the few near it. */
type SlopedGrid = (area: Bounds) => Elevation['sloped'];

function slopedGrid(field: Elevation): SlopedGrid {
  const cells = new Map<number, number[]>();
  const key = (x: number, y: number): number => x * 65_536 + y;
  const range = (min: number, max: number): [number, number] => [
    Math.floor(min / ROAD_CHUNK),
    Math.floor(max / ROAD_CHUNK),
  ];
  for (const [i, box] of field.sloped.entries()) {
    const [x0, x1] = range(box.minX, box.maxX);
    const [y0, y1] = range(box.minY, box.maxY);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const found = cells.get(key(x, y));
        if (found === undefined) {
          cells.set(key(x, y), [i]);
        } else {
          found.push(i);
        }
      }
    }
  }
  return (area) => {
    const [x0, x1] = range(area.minX, area.maxX);
    const [y0, y1] = range(area.minY, area.maxY);
    const found = new Set<number>();
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (const i of cells.get(key(x, y)) ?? []) {
          found.add(i);
        }
      }
    }
    // In the field's order, as a plain filter of them all would give.
    return [...found]
      .sort((a, b) => a - b)
      .flatMap((i) => {
        const box = field.sloped[i];
        return box !== undefined && meets(box, area) ? [box] : [];
      });
  };
}

/**
 * A coat's level lifted onto the road heights, as Road Lab's `elevated` does,
 * but keeping only the sloped boxes that touch `area`.
 */
function lifted(
  coat: Coat,
  lift: number,
  field: Elevation,
  near: SlopedGrid,
  area: Bounds,
): { level: (p: Point) => readonly [number, number]; zone?: Zone } {
  const own = coatLevel(coat, lift);
  if (!field.raised) {
    return own;
  }
  const boxes = [
    ...(own.zone?.boxes.map((box) => ({ ...box, step: box.step ?? own.zone?.step ?? 2 })) ?? []),
    ...near(area).map((box) => ({ ...box, step: Math.max(MIN_STEP, box.step ?? 6) })),
  ];
  const level = (p: Point): readonly [number, number] => {
    const [base, top] = own.level(p);
    const h = field.at(p);
    return [Math.min(top + h, Math.max(field.ground(p), base + h)), top + h];
  };
  return boxes.length > 0 ? { level, zone: { boxes, step: 2 } } : { level };
}

/** A zone with every step `times` as long. */
const coarser = (zone: Zone | undefined, times: number): Zone | undefined =>
  zone === undefined || times === 1
    ? zone
    : {
        step: zone.step * times,
        boxes: zone.boxes.map((box) => ({ ...box, step: (box.step ?? zone.step) * times })),
      };

/**
 * Drops walls lower than `least`. A slab's walls come first, two triangles
 * per piece of outline, shaded below 1; its top follows, shaded 1.
 */
function lowWallsOff(solid: { positions: number[]; shades: number[] }, least: number): void {
  if (least <= 0) {
    return;
  }
  const { positions, shades } = solid;
  const keptPositions: number[] = [];
  const keptShades: number[] = [];
  let v = 0;
  // Positions are Road Lab's (x, height, -north); a piece is pb, qb, qt, pb, qt, pt.
  for (; v + 5 < shades.length / 3 && (shades[v * 3] ?? 1) < 1; v += 6) {
    const y = (k: number): number => positions[(v + k) * 3 + 1] ?? 0;
    if (Math.max(y(2) - y(1), y(5) - y(0)) >= least) {
      keptPositions.push(...positions.slice(v * 3, (v + 6) * 3));
      keptShades.push(...shades.slice(v * 3, (v + 6) * 3));
    }
  }
  solid.positions = [...keptPositions, ...positions.slice(v * 3)];
  solid.shades = [...keptShades, ...shades.slice(v * 3)];
}

/** Road Lab's slab, turned into the city's frame. */
function toCity(solid: { positions: number[]; shades: number[] }): RoadMesh {
  const count = solid.positions.length / 3;
  const positions = new Float32Array(count * 3);
  const shades = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    // Road Lab (x, height, -north) to city (x, north, height).
    positions[v * 3] = solid.positions[v * 3] ?? 0;
    positions[v * 3 + 1] = -(solid.positions[v * 3 + 2] ?? 0);
    positions[v * 3 + 2] = solid.positions[v * 3 + 1] ?? 0;
    shades[v] = solid.shades[v * 3] ?? 1;
  }
  return { positions, shades };
}

/** Keeps a deck's walls and drops its top, which the pavement and asphalt cover. */
function wallsOnly(solid: { positions: number[]; shades: number[] }): void {
  const positions: number[] = [];
  const shades: number[] = [];
  for (let v = 0; v < solid.shades.length; v += 9) {
    if ((solid.shades[v] ?? 1) < 1) {
      for (let k = 0; k < 9; k++) {
        positions.push(solid.positions[v + k] ?? 0);
        shades.push(solid.shades[v + k] ?? 0);
      }
    }
  }
  solid.positions = positions;
  solid.shades = shades;
}

/**
 * The city's roads as separate jobs, one per layer and chunk, so they can be
 * built in any order or on other threads. Their pieces, put together in job
 * order, are exactly what `buildRoads` gives.
 */
export interface RoadJobs {
  readonly count: number;
  build(job: number): RoadPiece[];
}

/**
 * The keys of the road surfaces in each chunk (see ROAD_CHUNK), row by row from
 * the north-west: each surface goes in the chunk its outline's middle falls in.
 */
export function roadChunks(city: City, layout: Layout): Set<string>[] {
  const chunkOf = new Map<string, number>();
  const side = Math.ceil(city.size / ROAD_CHUNK);
  const place = (key: string, outline: readonly Point[]): void => {
    const b = boundsOf(outline);
    const i = Math.min(side - 1, Math.max(0, Math.floor((b.minX + b.maxX) / 2 / ROAD_CHUNK)));
    const j = Math.min(
      side - 1,
      Math.max(0, Math.floor((b.minY + b.maxY) / 2 / ROAD_CHUNK) + side),
    );
    chunkOf.set(key, j * side + i);
  };
  for (const [road, street] of layout.streets.entries()) {
    place(roadKey(road), street.pavement);
  }
  for (const surface of [...layout.junctions, ...layout.bends, ...layout.transitions]) {
    if (!chunkOf.has(nodeKey(surface.node))) {
      place(nodeKey(surface.node), surface.pavement);
    }
  }
  const keysIn = Array.from({ length: side * side }, () => new Set<string>());
  for (const [key, chunk] of chunkOf) {
    keysIn[chunk]?.add(key);
  }
  return keysIn;
}

export function roadJobs(city: City, detail = ROAD_DETAIL): RoadJobs {
  const { network, layout } = cityRoads(city);
  const keysIn = roadChunks(city, layout);
  const layered = layout.layers.size > 0;
  const levels = layers(layout);
  const chunks = keysIn.length;
  const grids = new Map<number, SlopedGrid>();
  const build = (job: number): RoadPiece[] => {
    const level = levels[Math.floor(job / chunks)] ?? 0;
    const chunk = job % chunks;
    const field = elevation(network, layout, layered ? level : -1);
    let near = grids.get(level);
    if (near === undefined) {
      near = slopedGrid(field);
      grids.set(level, near);
    }
    const pieces: RoadPiece[] = [];
    const coats = draw(network, layout, layered ? level : undefined, keysIn[chunk] ?? new Set());
    let flats = 0;
    for (const coat of coats) {
      const flat = (coat.top ?? 0) - (coat.base ?? 0) <= 1e-3;
      if (flat) {
        flats++;
      }
      const deck = coat.id === 'deck';
      const fills = deck
        ? coat.fills.filter((polygon) =>
            polygon.some((p) => field.at(p) - field.ground(p) > DECK_GAP),
          )
        : coat.fills;
      if (fills.length === 0 && coat.strokes.length === 0) {
        continue;
      }
      const region = coatRegion({ ...coat, fills });
      if (region.length === 0) {
        continue;
      }
      const area = boundsOf(region.flat());
      const { level: at, zone } = lifted(coat, flat ? flats * FLAT_LIFT : 0, field, near, area);
      const levels = detail.map(({ step, wall }) => {
        const solid = slab(region, at, coarser(zone, step));
        if (deck) {
          wallsOnly(solid);
        }
        lowWallsOff(solid, wall);
        return toCity(solid);
      });
      if (levels.every((mesh) => mesh.shades.length === 0)) {
        continue;
      }
      pieces.push({ coat: coat.id, chunk, levels });
    }
    return pieces;
  };
  return { count: levels.length * chunks, build };
}

/** One coat of a road block at one level: its pieces put together, ready to draw. */
export interface RoadCoatMesh {
  readonly coat: string;
  /** City space, z up. */
  readonly positions: Float32Array;
  readonly shades: Float32Array;
  /** From roadNormals, over the whole block, so tops shade smoothly across its chunks. */
  readonly normals: Float32Array;
}

/** A block of ROAD_BLOCK × ROAD_BLOCK chunks at one level: a mesh per coat. */
export interface RoadBlock {
  /** Column and row of blocks, from the north-west. */
  readonly i: number;
  readonly j: number;
  /** In the order each coat first comes in the block's pieces. */
  readonly coats: readonly RoadCoatMesh[];
  /** Min x, y, z, max x, y, z over every coat, city space. */
  readonly box: readonly number[];
  readonly triangles: number;
}

/**
 * The city's roads at one level of detail as jobs a block each, numbered row
 * by row from the north-west. The merging and normals happen in the job, so
 * a worker can do them and the page only hands the arrays to the GPU.
 */
export interface RoadBlockJobs {
  /** Blocks across the city, per side. */
  readonly side: number;
  readonly count: number;
  /** Undefined for a block with no roads. */
  build(i: number, j: number): RoadBlock | undefined;
}

export function roadBlockJobs(city: City, detail: RoadDetail): RoadBlockJobs {
  const jobs = roadJobs(city, [detail]);
  const chunkSide = Math.ceil(city.size / ROAD_CHUNK);
  const chunks = chunkSide * chunkSide;
  const side = Math.ceil(chunkSide / ROAD_BLOCK);
  const build = (i: number, j: number): RoadBlock | undefined => {
    // The block's chunks, on every layer: as roadJobs numbers them, layer by layer.
    const pieces: RoadPiece[] = [];
    for (let layer = 0; layer * chunks < jobs.count; layer++) {
      for (let cj = j * ROAD_BLOCK; cj < Math.min(chunkSide, (j + 1) * ROAD_BLOCK); cj++) {
        for (let ci = i * ROAD_BLOCK; ci < Math.min(chunkSide, (i + 1) * ROAD_BLOCK); ci++) {
          pieces.push(...jobs.build(layer * chunks + cj * chunkSide + ci));
        }
      }
    }
    return mergeBlock(i, j, pieces);
  };
  return { side, count: side * side, build };
}

/** A block's arrays' buffers, to hand over from a worker rather than copy. */
export function roadBuffers(block: RoadBlock | undefined): ArrayBuffer[] {
  const buffers: ArrayBuffer[] = [];
  for (const { positions, shades, normals } of block?.coats ?? []) {
    for (const view of [positions, shades, normals]) {
      if (view.buffer instanceof ArrayBuffer) {
        buffers.push(view.buffer);
      }
    }
  }
  return buffers;
}

/** A block's pieces (their first level) put together a coat at a time. */
export function mergeBlock(
  i: number,
  j: number,
  pieces: readonly RoadPiece[],
): RoadBlock | undefined {
  const byCoat = new Map<string, RoadMesh[]>();
  for (const piece of pieces) {
    const mesh = piece.levels[0];
    if (mesh === undefined) {
      continue;
    }
    const list = byCoat.get(piece.coat);
    if (list === undefined) {
      byCoat.set(piece.coat, [mesh]);
    } else {
      list.push(mesh);
    }
  }
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let triangles = 0;
  const coats: RoadCoatMesh[] = [];
  for (const [coat, meshes] of byCoat) {
    const positions = new Float32Array(meshes.reduce((n, m) => n + m.positions.length, 0));
    if (positions.length === 0) {
      continue;
    }
    const shades = new Float32Array(positions.length / 3);
    let at = 0;
    for (const mesh of meshes) {
      positions.set(mesh.positions, at * 3);
      shades.set(mesh.shades, at);
      at += mesh.shades.length;
    }
    for (let v = 0; v < positions.length; v += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const p = positions[v + axis] ?? 0;
        box[axis] = Math.min(box[axis] ?? p, p);
        box[axis + 3] = Math.max(box[axis + 3] ?? p, p);
      }
    }
    triangles += shades.length / 3;
    coats.push({ coat, positions, shades, normals: roadNormals(positions) });
  }
  return coats.length === 0 ? undefined : { i, j, coats, box, triangles };
}

/** Every chunk's coats, built. */
export function buildRoads(city: City, detail = ROAD_DETAIL): RoadPiece[] {
  const jobs = roadJobs(city, detail);
  const pieces: RoadPiece[] = [];
  for (let job = 0; job < jobs.count; job++) {
    pieces.push(...jobs.build(job));
  }
  return pieces;
}

/** Faces tilted less than this (cosine of 30°) count as tops and are smoothed together. */
const TOP = Math.cos(Math.PI / 6);

/**
 * Normals for a coat's plain triangles. Tops get one normal per corner,
 * averaged over every top meeting there, so a bent junction surface or a crest
 * shades smoothly instead of showing each triangle; walls keep their own flat
 * normal for a sharp edge. Road Lab's slabs don't keep one winding and the
 * material draws both sides, which flips a normal on the far side, so each
 * corner's normal keeps its face's sign.
 */
export function roadNormals(positions: Float32Array): Float32Array {
  const count = positions.length / 3;
  const normals = new Float32Array(count * 3);
  // One slot per corner position, rounded to 1/32 m and packed in one number.
  const slots = new Map<number, number>();
  const sums: number[] = [];
  const slot = new Int32Array(count).fill(-1);
  const q = (n: number, bits: number): number =>
    Math.min(2 ** bits - 1, Math.max(0, Math.round(n * 32) + 2 ** (bits - 1)));
  const keyOf = (v: number): number =>
    (q(positions[v * 3] ?? 0, 18) * 2 ** 18 + q(positions[v * 3 + 1] ?? 0, 18)) * 2 ** 16 +
    q(positions[v * 3 + 2] ?? 0, 16);
  for (let v = 0; v + 2 < count; v += 3) {
    const ax = positions[v * 3] ?? 0;
    const ay = positions[v * 3 + 1] ?? 0;
    const az = positions[v * 3 + 2] ?? 0;
    const ux = (positions[v * 3 + 3] ?? 0) - ax;
    const uy = (positions[v * 3 + 4] ?? 0) - ay;
    const uz = (positions[v * 3 + 5] ?? 0) - az;
    const wx = (positions[v * 3 + 6] ?? 0) - ax;
    const wy = (positions[v * 3 + 7] ?? 0) - ay;
    const wz = (positions[v * 3 + 8] ?? 0) - az;
    // Twice the area along the normal: bigger faces weigh more.
    const nx = uy * wz - uz * wy;
    const ny = uz * wx - ux * wz;
    const nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz);
    if (l === 0) {
      continue;
    }
    for (let k = 0; k < 3; k++) {
      normals[(v + k) * 3] = nx / l;
      normals[(v + k) * 3 + 1] = ny / l;
      normals[(v + k) * 3 + 2] = nz / l;
    }
    if (Math.abs(nz) < TOP * l) {
      continue;
    }
    const up = nz < 0 ? -1 : 1;
    for (let k = 0; k < 3; k++) {
      const key = keyOf(v + k);
      let at = slots.get(key);
      if (at === undefined) {
        at = sums.length;
        slots.set(key, at);
        sums.push(0, 0, 0);
      }
      slot[v + k] = at;
      sums[at] = (sums[at] ?? 0) + nx * up;
      sums[at + 1] = (sums[at + 1] ?? 0) + ny * up;
      sums[at + 2] = (sums[at + 2] ?? 0) + nz * up;
    }
  }
  for (let v = 0; v < count; v++) {
    const at = slot[v] ?? -1;
    if (at < 0) {
      continue;
    }
    const x = sums[at] ?? 0;
    const y = sums[at + 1] ?? 0;
    const z = sums[at + 2] ?? 1;
    const up = (normals[v * 3 + 2] ?? 0) < 0 ? -1 : 1;
    const l = Math.hypot(x, y, z) * up;
    normals[v * 3] = x / l;
    normals[v * 3 + 1] = y / l;
    normals[v * 3 + 2] = z / l;
  }
  return normals;
}

/**
 * Height of the topmost road surface at a city point, or undefined off the
 * roads: for picking and placing things on bridges as well as streets.
 */
export function roadSurface(city: City, x: number, y: number): number | undefined {
  const { network, layout } = cityRoads(city);
  return elevation(network, layout).surface(toRoadLab(x, y));
}
