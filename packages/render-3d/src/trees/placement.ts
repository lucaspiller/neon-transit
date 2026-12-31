import type { PlantedTree, TreeSetting, Vec2 } from '@neon-transit/assets';
import { pickTree, Random, treeSize } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import {
  BlockKind,
  cityRoads,
  fromRoadLab,
  heightAt,
  polygonCount,
  polygonRange,
  SEA_LEVEL,
} from '@neon-transit/core';
import { fitLot } from '../fit.ts';
import { parkSites } from '../park-sites.ts';

/**
 * Trees on the ground nobody uses: the yards in the middle of blocks, the
 * strips left between a pavement and the lots behind it, and the open land
 * round the edges of the city. Parks and squares plant their own (see
 * parks/), so their ground is left alone.
 *
 * Nothing is stored. Every tree comes from the city itself (its seed, roads,
 * lots, blocks and terrain), so a save loads with the same trees it was made
 * with, and each building tile works out its own trees on whichever thread
 * builds it. Candidates sit on one jittered grid over the whole city, each
 * rolled from its grid cell alone, so a tree never depends on which tile asks
 * for it: tiles meet without seams or doubled trees.
 *
 * What a candidate needs to stand:
 * - off every road surface (carriageway, pavement, junction, bridge deck),
 *   its crown kept mostly off the carriageway, and well back from junctions
 *   so corners stay open to see round;
 * - clear of every building's footprint, and out of its front yard (the
 *   frontage's path and garden, between the front wall and the street), so
 *   on a lot only the back yard and the ground beside the building take one;
 * - out of market, airport, park and square blocks;
 * - on dry land, inside the city.
 * Then a slow noise field decides where woods gather and where the ground is
 * left as a clearing, and a rare roll puts a lone tree in the open. Back
 * yards get trees more often, in clumps, with plenty left bare.
 *
 * A tree in a lot's yard carries the lot, so it goes with the building when
 * a depot clears the lot (see HiddenLots).
 */

/** Side of a raster cell, metres. */
const CELL = 2;
/** Candidate grid spacing, metres: one roll per cell. */
const STEP = 4.5;
/** Farthest any rule looks from a candidate, metres. */
const REACH = 10;
/** Raster drawn this far past the tile, so a tree near the edge sees what's beyond it. */
const PAD = REACH + STEP * 3 + CELL * 3;
/** Kept this far inside the city's edge, metres. */
const CITY_MARGIN = 6;

/** What a raster cell holds: bits. */
const ROAD = 1;
const JUNCTION = 2;
const LOT = 4;
/** Park and square ground, market and airport blocks, outside the city. */
const KEEP_OUT = 8;
const WATER = 16;
/** A fitted building's footprint. */
const BUILT = 32;
/** Between a building's front wall and the street: its path and front garden. */
const FRONT = 64;

/** Each rule's clearance from what it keeps off, metres, plus a share of the crown. */
const ROAD_GAP = 1.2;
const ROAD_CROWN = 0.65;
/** Corners: no tree this close to a junction, so drivers see round it. */
const JUNCTION_GAP = 9;
const BUILT_GAP = 1;
const BUILT_CROWN = 0.6;
const FRONT_GAP = 0.5;
const FRONT_CROWN = 0.35;
/** A front yard reaches this far past the lot's edge toward the street, and either side of the wall. */
const FRONT_SPILL = 1;
const KEEP_OUT_GAP = 2.5;
const WATER_GAP = 2.5;
/** Trees a candidate tries for one that fits its spot. */
const FITS = 3;
/** A tree nearer a road than this is a verge tree. */
const VERGE = 9;
/** Ground this little above the sea is waterside. */
const WET_HEIGHT = 2.5;

/** Noise scales, metres: where woods gather, and the clumps inside them. */
const WOOD_SCALE = 110;
const CLUMP_SCALE = 32;
/** A lone tree's chance on open ground, where no wood is. */
const LONE = 0.05;
/** Best chance of a tree inside a wood. */
const WOOD = 0.85;
/** Verges get somewhat fewer: a strip reads better broken. */
const VERGE_SHARE = 0.75;
/** A back yard's chance of a tree: low where the clump noise is low, up to the high where it's high. */
const YARD_LOW = 0.04;
const YARD_HIGH = 0.5;

/** A candidate tree on the global grid, before the ground is checked. */
interface Candidate {
  readonly x: number;
  readonly y: number;
  /** Who wins when two are too close: the higher. */
  readonly rank: number;
  readonly roll: number;
  readonly seed: number;
}

/** A tree outside the parks, and the lot whose yard it stands in (-1 for none). */
export interface YardTree extends PlantedTree {
  readonly lot: number;
}

type Rings = readonly (readonly (readonly Vec2[])[])[];

interface Index {
  readonly cols: number;
  readonly tileSize: number;
  /** Per tile, the polygons that reach into its padded box. */
  readonly roads: Rings;
  readonly junctions: Rings;
  readonly lots: Rings;
  /** Per tile, the lot of each ring in `lots`. */
  readonly lotIds: readonly (readonly number[])[];
  readonly keepOut: Rings;
  readonly built: Rings;
  readonly fronts: Rings;
  readonly trees: Map<number, readonly YardTree[]>;
}

const cache = new WeakMap<City, Map<number, Index>>();

/**
 * The trees whose trunks stand in tile (ix, iy) of side `tileSize`, outside
 * parks and squares: same city, same trees, on any thread. Cached per city:
 * a City is never changed in place, so an edit (a road built or taken out, a
 * lot rezoned) comes as a new City and is planted afresh, its trees off the
 * new roads and buildings and back on the ground they freed.
 * Hand-built test maps (generator 0) get none: their bare ground is for
 * watching traffic and for fixed fixtures.
 */
export function treesInTile(
  city: City,
  ix: number,
  iy: number,
  tileSize: number,
): readonly YardTree[] {
  if (city.generator === 0) {
    return [];
  }
  const index = indexFor(city, tileSize);
  if (ix < 0 || iy < 0 || ix >= index.cols || iy >= index.cols) {
    return [];
  }
  const t = iy * index.cols + ix;
  let trees = index.trees.get(t);
  if (trees === undefined) {
    trees = plantTile(city, index, ix, iy);
    index.trees.set(t, trees);
  }
  return trees;
}

/** Every tree outside parks, tile by tile: for tests and counts. */
export function allTrees(city: City, tileSize: number): YardTree[] {
  const cols = Math.ceil(city.size / tileSize);
  const out: YardTree[] = [];
  for (let iy = 0; iy < cols; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      out.push(...treesInTile(city, ix, iy, tileSize));
    }
  }
  return out;
}

function indexFor(city: City, tileSize: number): Index {
  let bySize = cache.get(city);
  if (bySize === undefined) {
    bySize = new Map();
    cache.set(city, bySize);
  }
  let index = bySize.get(tileSize);
  if (index === undefined) {
    index = buildIndex(city, tileSize);
    bySize.set(tileSize, index);
  }
  return index;
}

/** Buckets every polygon a tree must keep off by the tiles its box reaches. */
function buildIndex(city: City, tileSize: number): Index {
  const cols = Math.ceil(city.size / tileSize);
  const buckets = (): (readonly Vec2[])[][] => Array.from({ length: cols * cols }, () => []);
  const roads = buckets();
  const junctions = buckets();
  const lots = buckets();
  const lotIds: number[][] = Array.from({ length: cols * cols }, () => []);
  const keepOut = buckets();
  const built = buckets();
  const fronts = buckets();
  const put = (into: (readonly Vec2[])[][], ring: readonly Vec2[], id?: number): void => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const [x, y] of ring) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    const i0 = Math.max(0, Math.floor((x0 - PAD) / tileSize));
    const i1 = Math.min(cols - 1, Math.floor((x1 + PAD) / tileSize));
    const j0 = Math.max(0, Math.floor((y0 - PAD) / tileSize));
    const j1 = Math.min(cols - 1, Math.floor((y1 + PAD) / tileSize));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        into[j * cols + i]?.push(ring);
        if (id !== undefined) {
          lotIds[j * cols + i]?.push(id);
        }
      }
    }
  };
  // A piece's pavement ring is its whole outline, carriageway and all.
  const { layout } = cityRoads(city);
  for (const piece of [...layout.streets, ...layout.bends, ...layout.transitions]) {
    putRoad(roads, piece.pavement);
  }
  for (const piece of layout.junctions) {
    putRoad(roads, piece.pavement);
    putRoad(junctions, piece.pavement);
  }
  function putRoad(into: (readonly Vec2[])[][], points: readonly { x: number; y: number }[]): void {
    if (points.length >= 3) {
      put(
        into,
        points.map((p): Vec2 => {
          const q = fromRoadLab(p);
          return [q.x, q.y];
        }),
      );
    }
  }
  const lotCount = polygonCount(city.lots.polygons);
  for (let lot = 0; lot < lotCount; lot++) {
    const ring = ringOf(city.lots.polygons, lot);
    put(lots, ring, lot);
    // The building as tileJobs fits it, and its front yard: from the front
    // wall out past the lot's edge toward the street, a little wider than the wall.
    const fit = fitLot(city, lot);
    if (fit === undefined) {
      continue;
    }
    const { footprint, front } = fit.input;
    put(
      built,
      footprint.map(([x, y]): Vec2 => [x + fit.x, y + fit.y]),
    );
    const [ax, ay] = footprint[front] ?? [0, 0];
    const [bx, by] = footprint[(front + 1) % footprint.length] ?? [0, 0];
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 1e-6) {
      continue;
    }
    // Footprints are counter-clockwise: outward is the edge turned clockwise.
    const ux = (bx - ax) / length;
    const uy = (by - ay) / length;
    const nx = uy;
    const ny = -ux;
    const x0 = ax + fit.x - ux * FRONT_SPILL;
    const y0 = ay + fit.y - uy * FRONT_SPILL;
    const x1 = bx + fit.x + ux * FRONT_SPILL;
    const y1 = by + fit.y + uy * FRONT_SPILL;
    let depth = 0;
    for (const [x, y] of ring) {
      depth = Math.max(depth, (x - x0) * nx + (y - y0) * ny);
    }
    const out = depth + FRONT_SPILL;
    put(fronts, [
      [x0, y0],
      [x1, y1],
      [x1 + nx * out, y1 + ny * out],
      [x0 + nx * out, y0 + ny * out],
    ]);
  }
  const blockCount = polygonCount(city.blocks.polygons);
  for (let block = 0; block < blockCount; block++) {
    if (city.blocks.kind[block] !== BlockKind.built) {
      put(keepOut, ringOf(city.blocks.polygons, block));
    }
  }
  // Park ground reaches a little past its block, into the streets' bows.
  for (const site of parkSites(city)) {
    put(keepOut, site.ring);
  }
  return {
    cols,
    tileSize,
    roads,
    junctions,
    lots,
    lotIds,
    keepOut,
    built,
    fronts,
    trees: new Map(),
  };
}

function ringOf(polygons: City['lots']['polygons'], i: number): Vec2[] {
  const [begin, end] = polygonRange(polygons, i);
  const ring: Vec2[] = [];
  for (let k = begin; k < end; k++) {
    ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
  }
  return ring;
}

/** One tile's trees. */
function plantTile(city: City, index: Index, ix: number, iy: number): YardTree[] {
  const t = iy * index.cols + ix;
  const size = index.tileSize;
  const tx0 = ix * size;
  const ty0 = iy * size;
  const raster = new Raster(tx0 - PAD, ty0 - PAD, Math.ceil((size + 2 * PAD) / CELL));
  raster.mark(city);
  for (const ring of index.keepOut[t] ?? []) {
    raster.fill(ring, KEEP_OUT);
  }
  const lotIds = index.lotIds[t] ?? [];
  (index.lots[t] ?? []).forEach((ring, k) => {
    raster.fill(ring, LOT, lotIds[k]);
  });
  for (const ring of index.fronts[t] ?? []) {
    raster.fill(ring, FRONT);
  }
  for (const ring of index.built[t] ?? []) {
    raster.fill(ring, BUILT);
  }
  for (const ring of index.roads[t] ?? []) {
    raster.fill(ring, ROAD);
  }
  for (const ring of index.junctions[t] ?? []) {
    raster.fill(ring, JUNCTION);
  }
  // Candidates in the tile and a ring of grid cells round it, which may
  // crowd out a tree just inside.
  const g0 = Math.floor(tx0 / STEP) - 2;
  const g1 = Math.ceil((tx0 + size) / STEP) + 2;
  const h0 = Math.floor(ty0 / STEP) - 2;
  const h1 = Math.ceil((ty0 + size) / STEP) + 2;
  const w = g1 - g0 + 1;
  const standing: (Standing | undefined)[] = [];
  for (let gj = h0; gj <= h1; gj++) {
    for (let gi = g0; gi <= g1; gi++) {
      standing.push(stand(city, raster, candidate(city.seed, gi, gj)));
    }
  }
  const trees: YardTree[] = [];
  for (let gj = h0 + 2; gj <= h1 - 2; gj++) {
    for (let gi = g0 + 2; gi <= g1 - 2; gi++) {
      const here = standing[(gj - h0) * w + (gi - g0)];
      if (here === undefined) {
        continue;
      }
      if (here.x < tx0 || here.x >= tx0 + size || here.y < ty0 || here.y >= ty0 + size) {
        continue;
      }
      if (crowded(here, standing, gi - g0, gj - h0, w)) {
        continue;
      }
      trees.push({
        ...here.spec,
        x: here.x,
        y: here.y,
        z: heightAt(city, here.x, here.y),
        lot: here.lot < 0 ? -1 : lotUnder(index, t, here),
      });
    }
  }
  return trees;
}

/**
 * The lot a yard tree's trunk stands in, exactly: the raster's guess is a
 * cell's, which may be the next lot's at an edge. -1 for none.
 */
function lotUnder(index: Index, t: number, tree: Standing): number {
  const lots = index.lots[t] ?? [];
  const ids = index.lotIds[t] ?? [];
  const guess = ids.indexOf(tree.lot);
  if (guess >= 0 && inside(lots[guess] ?? [], tree.x, tree.y)) {
    return tree.lot;
  }
  for (let k = 0; k < lots.length; k++) {
    if (inside(lots[k] ?? [], tree.x, tree.y)) {
      return ids[k] ?? -1;
    }
  }
  return -1;
}

/** Even-odd point in polygon. */
function inside(ring: readonly Vec2[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] ?? [0, 0];
    const [xj, yj] = ring[j] ?? [0, 0];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      hit = !hit;
    }
  }
  return hit;
}

interface Standing {
  readonly x: number;
  readonly y: number;
  readonly rank: number;
  readonly crown: number;
  readonly spec: ReturnType<typeof pickTree>;
  readonly lot: number;
}

/** A tree loses to a higher-ranked one standing so close their crowns would merge into one. */
function crowded(
  here: Standing,
  standing: readonly (Standing | undefined)[],
  ci: number,
  cj: number,
  w: number,
): boolean {
  for (let dj = -2; dj <= 2; dj++) {
    for (let di = -2; di <= 2; di++) {
      if (di === 0 && dj === 0) {
        continue;
      }
      const other = standing[(cj + dj) * w + (ci + di)];
      if (other === undefined || other.rank <= here.rank) {
        continue;
      }
      const apart = 0.8 * (here.crown + other.crown);
      if (Math.hypot(other.x - here.x, other.y - here.y) < apart) {
        return true;
      }
    }
  }
  return false;
}

/** The candidate of global grid cell (gi, gj): from the seed and the cell alone. */
function candidate(seed: number, gi: number, gj: number): Candidate {
  const h = hash3(seed, gi, gj);
  return {
    x: (gi + 0.1 + 0.8 * unit(h)) * STEP,
    y: (gj + 0.1 + 0.8 * unit(mix(h, 1))) * STEP,
    rank: unit(mix(h, 2)),
    roll: unit(mix(h, 3)),
    seed: mix(h, 4) % 1_000_000,
  };
}

/** The candidate's tree, if the ground lets it stand and the woods want one there. */
function stand(city: City, raster: Raster, c: Candidate): Standing | undefined {
  const { x, y } = c;
  if (x < CITY_MARGIN || y < CITY_MARGIN || x > city.size - CITY_MARGIN) {
    return undefined;
  }
  if (y > city.size - CITY_MARGIN) {
    return undefined;
  }
  // Cheap rolls first: most candidates fall on a building or a road, or outside any wood.
  const bits = raster.under(x, y);
  const yard = bits === LOT;
  const wood = yard
    ? Math.max(chance(city.seed, x, y), yardChance(city.seed, x, y))
    : chance(city.seed, x, y);
  if (c.roll >= wood || (bits !== 0 && !yard)) {
    return undefined;
  }
  const near = raster.nearest(x, y);
  if (near.junction < JUNCTION_GAP || near.water < WATER_GAP || near.keepOut < KEEP_OUT_GAP) {
    return undefined;
  }
  if (near.road < VERGE && c.roll >= wood * VERGE_SHARE) {
    return undefined;
  }
  const ground = heightAt(city, x, y);
  const setting: TreeSetting =
    near.water < REACH || ground < SEA_LEVEL + WET_HEIGHT
      ? 'wet'
      : near.road < VERGE || yard
        ? 'street'
        : 'wild';
  // A tight spot takes a smaller tree: a few tries from the candidate's own stream.
  const random = new Random(c.seed);
  for (let tries = 0; tries < FITS; tries++) {
    const spec = pickTree(random, setting);
    const crown = treeSize(spec).crownRadius;
    if (
      near.road >= ROAD_GAP + ROAD_CROWN * crown &&
      near.built >= BUILT_GAP + BUILT_CROWN * crown &&
      near.front >= FRONT_GAP + FRONT_CROWN * crown &&
      near.keepOut >= KEEP_OUT_GAP + crown
    ) {
      return { x, y, rank: c.rank, crown, spec, lot: yard ? raster.lotAt(x, y) : -1 };
    }
  }
  return undefined;
}

/**
 * How much the woods want a tree at (x, y), 0 to WOOD: a slow field of woods
 * and clearings, broken into clumps, with a floor of lone trees.
 */
function chance(seed: number, x: number, y: number): number {
  const wood = valueNoise(seed ^ 0x5bd1e995, x / WOOD_SCALE, y / WOOD_SCALE);
  const clump = valueNoise(seed ^ 0x1b873593, x / CLUMP_SCALE, y / CLUMP_SCALE);
  const field = smooth((wood * 0.7 + clump * 0.3 - 0.5) / 0.18);
  return LONE + (WOOD - LONE) * field;
}

/** How much a back yard wants a tree at (x, y): clumps of yards with trees, others bare. */
function yardChance(seed: number, x: number, y: number): number {
  const clump = valueNoise(seed ^ 0x68e31da4, x / CLUMP_SCALE, y / CLUMP_SCALE);
  return YARD_LOW + (YARD_HIGH - YARD_LOW) * smooth((clump - 0.35) / 0.35);
}

function smooth(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/** Smooth value noise in 0..1 on a unit lattice. */
function valueNoise(seed: number, x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = unit(hash3(seed, i, j));
  const b = unit(hash3(seed, i + 1, j));
  const c = unit(hash3(seed, i, j + 1));
  const d = unit(hash3(seed, i + 1, j + 1));
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function hash3(seed: number, i: number, j: number): number {
  let h = Math.imul(seed ^ 0x2c1b3c6d, 0x9e3779b1);
  h ^= Math.imul(i | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= Math.imul(j | 0, 0x27d4eb2f);
  return mix(h, 0);
}

function mix(h: number, salt: number): number {
  let v = (h ^ Math.imul(salt + 1, 0x165667b1)) >>> 0;
  v = Math.imul(v ^ (v >>> 16), 0x7feb352d);
  v = Math.imul(v ^ (v >>> 15), 0x846ca68b);
  return (v ^ (v >>> 16)) >>> 0;
}

function unit(h: number): number {
  return h / 4294967296;
}

/** How far each kind of ground is from a point, metres, up to REACH. */
interface Near {
  readonly road: number;
  readonly junction: number;
  readonly keepOut: number;
  readonly water: number;
  readonly built: number;
  readonly front: number;
}

/** Offsets of every cell that may hold ground within REACH of a point in the middle cell. */
const DISK: readonly (readonly [number, number])[] = (() => {
  const r = Math.ceil(REACH / CELL) + 1;
  const cells: [number, number][] = [];
  for (let dj = -r; dj <= r; dj++) {
    for (let di = -r; di <= r; di++) {
      if (
        Math.hypot(Math.max(0, Math.abs(di) - 1), Math.max(0, Math.abs(dj) - 1)) * CELL <=
        REACH
      ) {
        cells.push([di, dj]);
      }
    }
  }
  return cells;
})();

/** A square raster of ground bits round one tile, CELL metres a cell. */
class Raster {
  private readonly cells: Uint8Array;
  /** The lot each cell is in, -1 for none: the last one filled. */
  private readonly lots: Int32Array;
  private readonly x0: number;
  private readonly y0: number;
  private readonly side: number;

  constructor(x0: number, y0: number, side: number) {
    this.x0 = x0;
    this.y0 = y0;
    this.side = side;
    this.cells = new Uint8Array(side * side);
    this.lots = new Int32Array(side * side).fill(-1);
  }

  /** Water and the ground beyond the city's edge, cell by cell. */
  mark(city: City): void {
    const { side, cells } = this;
    for (let j = 0; j < side; j++) {
      const y = this.y0 + (j + 0.5) * CELL;
      for (let i = 0; i < side; i++) {
        const x = this.x0 + (i + 0.5) * CELL;
        if (x < 0 || y < 0 || x > city.size || y > city.size) {
          cells[j * side + i] = KEEP_OUT;
        } else if (heightAt(city, x, y) < SEA_LEVEL) {
          cells[j * side + i] = WATER;
        }
      }
    }
  }

  /**
   * Adds `bit` to every cell the ring touches: its centre inside (even-odd,
   * by scanlines), or the ring's edge passing through it, so a thin strip of
   * road still shows. `lot`: the cells inside are that lot's.
   */
  fill(ring: readonly Vec2[], bit: number, lot?: number): void {
    const { side, cells } = this;
    const n = ring.length;
    let ymin = Infinity;
    let ymax = -Infinity;
    for (const [, y] of ring) {
      ymin = Math.min(ymin, y);
      ymax = Math.max(ymax, y);
    }
    const j0 = Math.max(0, Math.floor((ymin - this.y0) / CELL));
    const j1 = Math.min(side - 1, Math.floor((ymax - this.y0) / CELL));
    if (j1 < j0) {
      return;
    }
    // Each edge's crossings of the row centres it spans, row by row.
    const rows: number[][] = Array.from({ length: j1 - j0 + 1 }, () => []);
    for (let e = 0; e < n; e++) {
      const [ax, ay] = ring[e] ?? [0, 0];
      const [bx, by] = ring[(e + 1) % n] ?? [0, 0];
      if (ay === by) {
        continue;
      }
      const lo = Math.max(j0, Math.ceil((Math.min(ay, by) - this.y0) / CELL - 0.5));
      const hi = Math.min(j1, Math.floor((Math.max(ay, by) - this.y0) / CELL - 0.5));
      for (let j = lo; j <= hi; j++) {
        const y = this.y0 + (j + 0.5) * CELL;
        if (ay > y !== by > y) {
          rows[j - j0]?.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
        }
      }
    }
    for (let j = j0; j <= j1; j++) {
      const xs = rows[j - j0] ?? [];
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.floor(((xs[k] ?? 0) - this.x0) / CELL));
        const i1 = Math.min(side - 1, Math.floor(((xs[k + 1] ?? 0) - this.x0) / CELL));
        for (let i = i0; i <= i1; i++) {
          cells[j * side + i] = (cells[j * side + i] ?? 0) | bit;
          if (lot !== undefined) {
            this.lots[j * side + i] = lot;
          }
        }
      }
    }
    // The outline itself, sampled at half a cell.
    for (let e = 0; e < n; e++) {
      const [ax, ay] = ring[e] ?? [0, 0];
      const [bx, by] = ring[(e + 1) % n] ?? [0, 0];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL / 2)));
      for (let s = 0; s <= steps; s++) {
        const i = Math.floor((ax + ((bx - ax) * s) / steps - this.x0) / CELL);
        const j = Math.floor((ay + ((by - ay) * s) / steps - this.y0) / CELL);
        if (i >= 0 && j >= 0 && i < side && j < side) {
          cells[j * side + i] = (cells[j * side + i] ?? 0) | bit;
        }
      }
    }
  }

  /** What the cell under (x, y) holds: 0 for open ground. */
  under(x: number, y: number): number {
    const i = Math.floor((x - this.x0) / CELL);
    const j = Math.floor((y - this.y0) / CELL);
    const { side } = this;
    return i < 0 || j < 0 || i >= side || j >= side ? KEEP_OUT : (this.cells[j * side + i] ?? 0);
  }

  /** The lot under (x, y), -1 for none. */
  lotAt(x: number, y: number): number {
    const i = Math.floor((x - this.x0) / CELL);
    const j = Math.floor((y - this.y0) / CELL);
    const { side } = this;
    return i < 0 || j < 0 || i >= side || j >= side ? -1 : (this.lots[j * side + i] ?? -1);
  }

  /** How far each kind of ground is from (x, y), from the near side of its cell. */
  nearest(x: number, y: number): Near {
    const ci = Math.floor((x - this.x0) / CELL);
    const cj = Math.floor((y - this.y0) / CELL);
    const { side, cells } = this;
    let road = REACH;
    let junction = REACH;
    let keepOut = REACH;
    let water = REACH;
    let built = REACH;
    let front = REACH;
    for (const [di, dj] of DISK) {
      const i = ci + di;
      const j = cj + dj;
      const bits = i < 0 || j < 0 || i >= side || j >= side ? KEEP_OUT : (cells[j * side + i] ?? 0);
      if (bits === 0) {
        continue;
      }
      // From the point to the nearest corner or side of the cell: its contents may be anywhere in it.
      const cx = this.x0 + i * CELL;
      const cy = this.y0 + j * CELL;
      const at = Math.hypot(Math.max(0, cx - x, x - cx - CELL), Math.max(0, cy - y, y - cy - CELL));
      if (bits & ROAD) road = Math.min(road, at);
      if (bits & JUNCTION) junction = Math.min(junction, at);
      if (bits & BUILT) built = Math.min(built, at);
      if (bits & FRONT) front = Math.min(front, at);
      if (bits & KEEP_OUT) keepOut = Math.min(keepOut, at);
      if (bits & WATER) water = Math.min(water, at);
    }
    return { road, junction, keepOut, water, built, front };
  }
}
