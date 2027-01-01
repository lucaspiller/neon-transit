/**
 * City data, as produced by citygen and stored in a save. Coordinates are
 * metres: x east, y north, origin at the south-west corner, z is height.
 * Everything is flat typed arrays, one per field, so a save is mostly bytes
 * and a later port to another language is mechanical.
 */

import type { RoadType } from '@neon-transit/roadlab/network.ts';
import { types, verge } from '@neon-transit/roadlab/network.ts';
export interface Terrain {
  /** Samples per side; the grid covers the whole city. */
  readonly samples: number;
  /** Heights in metres, row by row from the south edge. Below SEA_LEVEL is water. */
  readonly heights: Float32Array;
}

/** Ground below this height is water: sea, river or lake. */
export const SEA_LEVEL = 0;
/**
 * The water as drawn, metres: below SEA_LEVEL so a road built down to the
 * shore stays dry. Generation and the sim keep SEA_LEVEL.
 */
export const WATER_SURFACE = SEA_LEVEL - 5;

export interface StreetNodes {
  readonly x: Float64Array;
  readonly y: Float64Array;
  /** Height of the street surface: the ground, or the deck on a bridge. */
  readonly z: Float64Array;
}

/**
 * Street kinds, stored in StreetEdges.kind. Each is a Road Lab road type, named the same, and
 * Road Lab's table says how wide it is and how many lanes it has.
 */
export const StreetKind = {
  lane: 0,
  street: 1,
  avenue: 2,
  boulevard: 3,
  sixLane: 4,
} as const;
export type StreetKind = (typeof StreetKind)[keyof typeof StreetKind];
export const STREET_KIND_NAMES = ['lane', 'street', 'avenue', 'boulevard', 'sixLane'] as const;
/**
 * The Road Lab road type of each street kind. A street's kind gives its carriageway, the same for
 * every street of that kind; `roadType` gives its pavement too.
 */
export const ROAD_TYPE: Readonly<Record<StreetKind, RoadType>> = STREET_KIND_NAMES;

/**
 * The Road Lab road type of a street of this kind and StreetFlag bits: a street with
 * `oldPavement` is an old street, a narrower pavement on the same carriageway.
 */
export function roadType(kind: number, flags: number): RoadType {
  if ((flags & StreetFlag.path) !== 0) return 'path';
  if (kind === StreetKind.street && (flags & StreetFlag.oldPavement) !== 0) return 'oldStreet';
  return ROAD_TYPE[kind as StreetKind];
}

/** Width in metres, kerb to kerb plus the pavements either side. */
const fullWidth = (type: RoadType): number => 2 * (types[type].half + verge(type));
/** Width in metres by kind, at the pavement streets of that kind have outside the old town. */
export const STREET_WIDTH: Readonly<Record<StreetKind, number>> = {
  0: fullWidth('lane'),
  1: fullWidth('street'),
  2: fullWidth('avenue'),
  3: fullWidth('boulevard'),
  4: fullWidth('sixLane'),
};
/** Width in metres of a street of this kind and StreetFlag bits, kerb to kerb plus its pavements. */
export function streetWidth(kind: number, flags: number): number {
  return (flags & StreetFlag.path) !== 0
    ? STREET_WIDTH[kind as StreetKind]
    : fullWidth(roadType(kind, flags));
}

/** Metres from a street's centre line to its kerb, by kind: half the carriageway. */
export const KERB_HALF: Readonly<Record<StreetKind, number>> = {
  0: types.lane.half,
  1: types.street.half,
  2: types.avenue.half,
  3: types.boulevard.half,
  4: types.sixLane.half,
};

/** Metres from a street's centre line to the middle of its pavements, where people walk and wait. */
export const PAVEMENT_CENTRE: Readonly<Record<StreetKind, number>> = {
  0: pavementCentre('lane'),
  1: pavementCentre('street'),
  2: pavementCentre('avenue'),
  3: pavementCentre('boulevard'),
  4: pavementCentre('sixLane'),
};
function pavementCentre(type: RoadType): number {
  return types[type].half + verge(type) / 2;
}
/** PAVEMENT_CENTRE for a street of this kind and StreetFlag bits. */
export function pavementCentreOf(kind: number, flags: number): number {
  return (flags & StreetFlag.path) !== 0
    ? PAVEMENT_CENTRE[kind as StreetKind]
    : pavementCentre(roadType(kind, flags));
}

/** Bit flags in StreetEdges.flags. */
export const StreetFlag = {
  /** Crosses water on its own level; ends on land at both ends. */
  bridge: 1,
  /**
   * A pedestrian path, often steps up a slope: walking only, across its whole width. No cars
   * drive or park on it; Road Lab lays it out as its 'path' type, all pavement.
   */
  path: 2,
  /** Too narrow for articulated buses. */
  narrow: 4,
  /**
   * A depot's access road: a short dead end from a street into the depot's lot. Buses and trams
   * drive it, but there is no kerb parking on it, no lot fronts it and cars never head for it.
   */
  depot: 8,
  /**
   * The narrow pavement of the old town (Road Lab's old street): on a street, 1.8 m instead of
   * 2.2 m behind each kerb. Other kinds keep their own pavement. Set on streets grown in the old
   * town and on streets that had no room for the wider one.
   */
  oldPavement: 16,
} as const;

export interface StreetEdges {
  readonly from: Int32Array;
  readonly to: Int32Array;
  /** A StreetKind per edge. */
  readonly kind: Uint8Array;
  /** StreetFlag bits per edge. */
  readonly flags: Uint8Array;
}

/**
 * Simple polygons in one flat list: polygon i has the vertices from start[i]
 * to start[i + 1] - 1, counter-clockwise, not closed (the last vertex joins
 * the first).
 */
export interface Polygons {
  readonly start: Int32Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
}

/** What a block is used for. Stored in Blocks.kind. */
export const BlockKind = {
  /** Built up around its edges with lots. */
  built: 0,
  square: 1,
  park: 2,
  market: 3,
  /** The airport: perimeter lots round the open runway field. */
  airport: 4,
} as const;
export type BlockKind = (typeof BlockKind)[keyof typeof BlockKind];
export const BLOCK_KIND_NAMES = ['built', 'square', 'park', 'market', 'airport'] as const;

/** Faces of the street graph, bridges left out. */
export interface Blocks {
  readonly polygons: Polygons;
  /** A BlockKind per block. */
  readonly kind: Uint8Array;
  /** District index per block. */
  readonly district: Int16Array;
}

/**
 * Capacity per use on each lot. Homes count residents; the job uses count
 * workplaces (school: pupils and staff); retail and leisure count visitors
 * at once.
 */
export const LAND_USES = ['homes', 'office', 'industry', 'school', 'retail', 'leisure'] as const;
export type LandUse = (typeof LAND_USES)[number];

export interface Lots {
  readonly polygons: Polygons;
  readonly block: Int32Array;
  /** The street edge the lot fronts onto. */
  readonly frontEdge: Int32Array;
  readonly district: Int16Array;
  /** 0 (village) to 1 (old core tower block). */
  readonly density: Float32Array;
  /** 0 to 1: how central and passed-by the lot is in the street graph. */
  readonly accessibility: Float32Array;
  readonly uses: Readonly<Record<LandUse, Float32Array>>;
}

export interface Districts {
  readonly name: readonly string[];
  /** Where the name goes on the map. */
  readonly labelX: Float64Array;
  readonly labelY: Float64Array;
}

/** Street styles of growth centres. Stored in Centres.style. */
export const CentreStyle = {
  /** Tangled medieval lanes around squares. */
  medieval: 0,
  /** Bent streets of a later quarter. */
  quarter: 1,
  /** Streets that follow the contours of a hill. */
  hillside: 2,
} as const;

export interface Centres {
  readonly x: Float64Array;
  readonly y: Float64Array;
  /** 0 for the old core; later centres are younger, up to 1. */
  readonly age: Float32Array;
  readonly style: Uint8Array;
}

export interface City {
  readonly seed: number;
  /** citygen's version; the same seed and version give the same city. */
  readonly generator: number;
  /** Side of the square city in metres. */
  readonly size: number;
  readonly terrain: Terrain;
  readonly centres: Centres;
  readonly nodes: StreetNodes;
  readonly edges: StreetEdges;
  readonly blocks: Blocks;
  readonly lots: Lots;
  readonly districts: Districts;
}

/** Height at a point, bilinear between terrain samples. */
export function heightAt(city: Pick<City, 'size' | 'terrain'>, x: number, y: number): number {
  return sampleGrid(city.terrain.heights, city.terrain.samples, city.size, x, y);
}

export function isWater(city: Pick<City, 'size' | 'terrain'>, x: number, y: number): boolean {
  return heightAt(city, x, y) < SEA_LEVEL;
}

/** Bilinear sample of a square grid covering [0, size] on both axes. */
export function sampleGrid(
  grid: Float32Array,
  samples: number,
  size: number,
  x: number,
  y: number,
): number {
  const last = samples - 1;
  const gx = Math.min(Math.max((x / size) * last, 0), last);
  const gy = Math.min(Math.max((y / size) * last, 0), last);
  const x0 = Math.min(Math.floor(gx), last - 1);
  const y0 = Math.min(Math.floor(gy), last - 1);
  const fx = gx - x0;
  const fy = gy - y0;
  const at = (i: number, j: number): number => grid[j * samples + i] ?? 0;
  const south = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const north = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return south * (1 - fy) + north * fy;
}

export function polygonCount(polygons: Polygons): number {
  return polygons.start.length - 1;
}

/** Vertex range [begin, end) of polygon i. */
export function polygonRange(polygons: Polygons, i: number): [number, number] {
  return [polygons.start[i] ?? 0, polygons.start[i + 1] ?? 0];
}

/** Use with the largest capacity on a lot, or undefined for an empty lot. */
export function dominantUse(lots: Lots, lot: number): LandUse | undefined {
  let best: LandUse | undefined;
  let bestValue = 0;
  for (const use of LAND_USES) {
    const value = lots.uses[use][lot] ?? 0;
    if (value > bestValue) {
      bestValue = value;
      best = use;
    }
  }
  return best;
}

/** Below this density a lot of homes or shops is a house on its own plot (see the renderer's archetypes). */
export const HOUSE_DENSITY = 0.4;

/**
 * How far a lot's building stands back from the lot's street side, metres:
 * houses behind a front garden, offices behind a forecourt, sheds behind a
 * yard; terraces and blocks build up to the pavement. At most a third of
 * `depth`, the lot's depth from that side, so the building keeps most of the
 * lot. The 3D view puts the front wall here and the simulation the door.
 */
export function frontSetback(lots: Lots, lot: number, seed: number, depth: number): number {
  const use = dominantUse(lots, lot);
  const density = lots.density[lot] ?? 0;
  // A steady pick per lot, 0 to 1.
  let h = Math.imul(seed ^ 0x2545f491, 0x9e3779b1) ^ Math.imul(lot + 7, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  const pick = ((h ^ (h >>> 12)) >>> 0) / 0x1_0000_0000;
  let want = 0;
  if (use === 'industry') {
    want = 6 + pick * 6;
  } else if (use === 'office') {
    want = 3 + pick * 4;
  } else if (use !== undefined && density < HOUSE_DENSITY) {
    want = 3.5 + pick * 4;
  }
  return Math.min(want, depth / 3);
}

/**
 * A square grid of cells from (0, 0), row by row from the south: 1 where
 * a lot's centre falls in the cell. Overlays use it to leave empty land and
 * water untinted.
 */
export function lotCells(city: City, cols: number, cellSize: number): Uint8Array<ArrayBuffer> {
  const built = new Uint8Array(cols * cols);
  const { polygons } = city.lots;
  const lots = polygonCount(polygons);
  for (let lot = 0; lot < lots; lot++) {
    const [start, end] = polygonRange(polygons, lot);
    let sx = 0;
    let sy = 0;
    for (let k = start; k < end; k++) {
      sx += polygons.x[k] ?? 0;
      sy += polygons.y[k] ?? 0;
    }
    const n = Math.max(1, end - start);
    const i = Math.floor(sx / n / cellSize);
    const j = Math.floor(sy / n / cellSize);
    if (i >= 0 && j >= 0 && i < cols && j < cols) {
      built[j * cols + i] = 1;
    }
  }
  return built;
}
