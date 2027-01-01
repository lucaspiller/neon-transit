import type { Vec2 } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import {
  BlockKind,
  cityRoads,
  fromRoadLab,
  heightAt,
  polygonRange,
  SEA_LEVEL,
} from '@neon-transit/core';
import type { ParkSite } from './parks/site.ts';
import { earthworkedGround, terrainGrid } from './terrain.ts';

/**
 * The ground of every park and square block, ready for the park generator:
 * one ring per block, off the roads. A block is a face of the street graph,
 * so its ring runs down the middle of the streets round it; the lots citygen
 * cuts in a park only cover a strip along its streets, and a square has none.
 * So the ground is found from the block itself: its face, a little grown so a
 * street that bows out doesn't leave a strip behind, rasterised at a metre,
 * less every Road Lab surface (carriageway and pavement) and the water, and
 * the biggest piece of what's left traced back into a ring.
 */

export type { ParkSite };

/** Side of a raster cell, metres. */
const CELL = 1;
/** How far past the face a park may reach, metres: streets bow out of their chords. */
const GROW = 5;
/** Kept between the park and the back of the pavement, in cells. */
const MARGIN_CELLS = 1;
/** How far a simplified ring may stray from the traced one, metres. */
const SIMPLIFY = 0.4;
/** Cells either side averaged when smoothing the traced outline. */
const SMOOTH = 2;
/** A street side this long gets a gate, metres. */
const GATE_SIDE = 30;
/** Gates closer than this are one, metres. */
const GATE_GAP = 40;
/** Pieces of ground smaller than this aren't a park, m². */
const MIN_AREA = 150;

const cache = new WeakMap<City, readonly ParkSite[]>();

/** Every park and square block's ground, in block order; cached per city. */
export function parkSites(city: City): readonly ParkSite[] {
  let sites = cache.get(city);
  if (sites === undefined) {
    sites = findSites(city);
    cache.set(city, sites);
  }
  return sites;
}

/** Is the lot in a park block (and so not built on)? */
export function isParkLot(city: City, lot: number): boolean {
  return city.blocks.kind[city.lots.block[lot] ?? -1] === BlockKind.park;
}

/** A per-block seed from the city seed and the block index. */
export function parkSeed(city: City, block: number): number {
  let h = Math.imul(city.seed ^ 0x2545f491, 0x9e3779b1) ^ Math.imul(block + 1, 0x85ebca6b);
  h ^= h >>> 16;
  h = Math.imul(h, 0x27d4eb2f);
  return ((h ^ (h >>> 15)) >>> 0) % 1_000_000;
}

interface Surface {
  readonly ring: readonly Vec2[];
  readonly box: readonly [number, number, number, number];
}

function findSites(city: City): ParkSite[] {
  const blocks: number[] = [];
  for (let b = 0; b < city.blocks.kind.length; b++) {
    const kind = city.blocks.kind[b];
    if (kind === BlockKind.park || kind === BlockKind.square) {
      blocks.push(b);
    }
  }
  if (blocks.length === 0) {
    return [];
  }
  const surfaces = roadSurfaces(city);
  const grid = terrainGrid(city);
  const out: ParkSite[] = [];
  for (const block of blocks) {
    const face = blockRing(city, block);
    const ring = siteRing(city, face, surfaces);
    if (ring === undefined) {
      continue;
    }
    const entrances = gates(face, ring);
    out.push({
      block,
      kind: city.blocks.kind[block] === BlockKind.park ? 'park' : 'square',
      seed: parkSeed(city, block),
      ring,
      heightAt: lazyGround(city, ring),
      terrain: grid,
      ...(entrances.length > 0 ? { entrances } : {}),
    });
  }
  return out;
}

/**
 * The site's ground as the terrain mesh draws it, earthworked to the roads
 * round it, so a lawn laid on it meets the kerb instead of floating over a
 * cutting or sinking into a bank. Worked out on first use: listing the sites
 * doesn't pay for it.
 */
function lazyGround(city: City, ring: readonly Vec2[]): (x: number, y: number) => number {
  let sample: ((x: number, y: number) => number) | undefined;
  return (x, y) => {
    if (sample === undefined) {
      const [x0, y0, x1, y1] = boxOf(ring);
      sample = earthworkedGround(city, x0, y0, x1, y1);
    }
    return sample(x, y);
  };
}

function blockRing(city: City, block: number): Vec2[] {
  const { polygons } = city.blocks;
  const [begin, end] = polygonRange(polygons, block);
  const ring: Vec2[] = [];
  for (let k = begin; k < end; k++) {
    ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
  }
  return area(ring) < 0 ? ring.reverse() : ring;
}

/** Every Road Lab surface (streets, bends, transitions, junctions) in city metres. */
function roadSurfaces(city: City): Surface[] {
  const { layout } = cityRoads(city);
  const out: Surface[] = [];
  const add = (points: readonly { x: number; y: number }[]): void => {
    if (points.length < 3) {
      return;
    }
    const ring = points.map((p): Vec2 => {
      const q = fromRoadLab(p);
      return [q.x, q.y];
    });
    out.push({ ring, box: boxOf(ring) });
  };
  for (const street of layout.streets) {
    add(street.pavement);
    add(street.asphalt);
  }
  for (const piece of [...layout.bends, ...layout.transitions, ...layout.junctions]) {
    add(piece.pavement);
    add(piece.asphalt);
  }
  return out;
}

/**
 * Every Road Lab surface in city metres: the one definition of where the road
 * is, for anything that must keep off it (parks, trees).
 */
export function roadSurfaceRings(city: City): readonly (readonly Vec2[])[] {
  return roadSurfaces(city).map((s) => s.ring);
}

function boxOf(ring: readonly Vec2[]): [number, number, number, number] {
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
  return [x0, y0, x1, y1];
}

/** The signed area of a ring, positive counter-clockwise. */
function area(ring: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    s += ax * by - bx * ay;
  }
  return s / 2;
}

/** A raster over a box: one byte per CELL-sized cell, row by row from the south-west. */
class Raster {
  readonly cells: Uint8Array;
  readonly x0: number;
  readonly y0: number;
  readonly cols: number;
  readonly rows: number;

  constructor(x0: number, y0: number, cols: number, rows: number) {
    this.x0 = x0;
    this.y0 = y0;
    this.cols = cols;
    this.rows = rows;
    this.cells = new Uint8Array(cols * rows);
  }

  /** Sets `value` in every cell whose centre is inside `ring` (even-odd), by scanlines. */
  fill(ring: readonly Vec2[], value: number): void {
    const n = ring.length;
    const xs: number[] = [];
    for (let j = 0; j < this.rows; j++) {
      const y = this.y0 + (j + 0.5) * CELL;
      xs.length = 0;
      for (let i = 0; i < n; i++) {
        const [ax, ay] = ring[i] ?? [0, 0];
        const [bx, by] = ring[(i + 1) % n] ?? [0, 0];
        if (ay > y !== by > y) {
          xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
        }
      }
      if (xs.length < 2) {
        continue;
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil(((xs[k] ?? 0) - this.x0) / CELL - 0.5));
        const i1 = Math.min(this.cols - 1, Math.floor(((xs[k + 1] ?? 0) - this.x0) / CELL - 0.5));
        for (let i = i0; i <= i1; i++) {
          this.cells[j * this.cols + i] = value;
        }
      }
    }
  }

  /**
   * Sets `value` in every cell the ring's outline passes through, so a sliver too thin to cover
   * any cell's centre (a pavement's pointed end) still counts.
   */
  outline(ring: readonly Vec2[], value: number): void {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = ring[i] ?? [0, 0];
      const [bx, by] = ring[(i + 1) % n] ?? [0, 0];
      const steps = Math.max(1, Math.ceil((2 * Math.hypot(bx - ax, by - ay)) / CELL));
      for (let s = 0; s <= steps; s++) {
        const col = Math.floor((ax + ((bx - ax) * s) / steps - this.x0) / CELL);
        const row = Math.floor((ay + ((by - ay) * s) / steps - this.y0) / CELL);
        if (col >= 0 && col < this.cols && row >= 0 && row < this.rows) {
          this.cells[row * this.cols + col] = value;
        }
      }
    }
  }
}

const FREE = 1;
const ROAD = 2;

/** The block's ground as a ring, or undefined when too little is left. */
function siteRing(
  city: City,
  face: readonly Vec2[],
  surfaces: readonly Surface[],
): Vec2[] | undefined {
  const [fx0, fy0, fx1, fy1] = boxOf(face);
  const pad = GROW + 2;
  const x0 = Math.floor(fx0 - pad);
  const y0 = Math.floor(fy0 - pad);
  const cols = Math.ceil((fx1 + pad - x0) / CELL);
  const rows = Math.ceil((fy1 + pad - y0) / CELL);
  const raster = new Raster(x0, y0, cols, rows);
  const { cells } = raster;
  // The face, grown by GROW: inside it, or that close to one of its edges.
  raster.fill(face, FREE);
  growInto(raster, face);
  // Less the roads, with a margin, and the water.
  const road = new Raster(x0, y0, cols, rows);
  const x1 = x0 + cols * CELL;
  const y1 = y0 + rows * CELL;
  for (const s of surfaces) {
    const [sx0, sy0, sx1, sy1] = s.box;
    if (sx1 >= x0 && sx0 <= x1 && sy1 >= y0 && sy0 <= y1) {
      road.fill(s.ring, ROAD);
      road.outline(s.ring, ROAD);
    }
  }
  const roadMask = dilate(road.cells, cols, rows, MARGIN_CELLS);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      if (cells[k] !== FREE) {
        continue;
      }
      const x = x0 + (i + 0.5) * CELL;
      const y = y0 + (j + 0.5) * CELL;
      if (roadMask[k] !== 0 || heightAt(city, x, y) < SEA_LEVEL) {
        cells[k] = 0;
      }
    }
  }
  // The biggest piece, holes filled.
  const piece = biggestPiece(cells, cols, rows);
  if (piece === undefined || piece.size * CELL * CELL < MIN_AREA) {
    return undefined;
  }
  fillHoles(piece.mask, cols, rows);
  const traced = trace(piece.mask, cols, rows).map(([i, j]): Vec2 => [
    x0 + i * CELL,
    y0 + j * CELL,
  ]);
  const ring = simplifyRing(smooth(traced), SIMPLIFY);
  return ring.length >= 3 && area(ring) >= MIN_AREA ? ring : undefined;
}

/** Marks free every cell within GROW of the face's edges. */
function growInto(raster: Raster, face: readonly Vec2[]): void {
  const { x0, y0, cols, rows, cells } = raster;
  const n = face.length;
  for (let e = 0; e < n; e++) {
    const [ax, ay] = face[e] ?? [0, 0];
    const [bx, by] = face[(e + 1) % n] ?? [0, 0];
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - GROW - x0) / CELL));
    const i1 = Math.min(cols - 1, Math.ceil((Math.max(ax, bx) + GROW - x0) / CELL));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - GROW - y0) / CELL));
    const j1 = Math.min(rows - 1, Math.ceil((Math.max(ay, by) + GROW - y0) / CELL));
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1;
    for (let j = j0; j <= j1; j++) {
      const y = y0 + (j + 0.5) * CELL;
      for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * CELL;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
        if (Math.hypot(x - ax - t * dx, y - ay - t * dy) <= GROW) {
          cells[j * cols + i] = FREE;
        }
      }
    }
  }
}

/** A mask grown by `r` cells (square neighbourhood). */
function dilate(mask: Uint8Array, cols: number, rows: number, r: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (mask[j * cols + i] === 0) {
        continue;
      }
      for (let dj = -r; dj <= r; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= rows) {
          continue;
        }
        for (let di = -r; di <= r; di++) {
          const ii = i + di;
          if (ii >= 0 && ii < cols) {
            out[jj * cols + ii] = 1;
          }
        }
      }
    }
  }
  return out;
}

/** The largest 4-connected piece of FREE cells, as its own mask. */
function biggestPiece(
  cells: Uint8Array,
  cols: number,
  rows: number,
): { mask: Uint8Array; size: number } | undefined {
  const label = new Int32Array(cells.length);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  const stack: number[] = [];
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] !== FREE || label[start] !== 0) {
      continue;
    }
    next++;
    let size = 0;
    label[start] = next;
    stack.push(start);
    while (stack.length > 0) {
      const k = stack.pop() ?? 0;
      size++;
      const i = k % cols;
      const j = (k - i) / cols;
      const visit = (kk: number): void => {
        if (cells[kk] === FREE && label[kk] === 0) {
          label[kk] = next;
          stack.push(kk);
        }
      };
      if (i > 0) visit(k - 1);
      if (i < cols - 1) visit(k + 1);
      if (j > 0) visit(k - cols);
      if (j < rows - 1) visit(k + cols);
    }
    if (size > bestSize) {
      bestSize = size;
      best = next;
    }
  }
  if (best === 0) {
    return undefined;
  }
  const mask = new Uint8Array(cells.length);
  for (let k = 0; k < cells.length; k++) {
    mask[k] = label[k] === best ? 1 : 0;
  }
  return { mask, size: bestSize };
}

/** Fills every empty cell the outside can't reach (8-connected), so the piece has no holes. */
function fillHoles(mask: Uint8Array, cols: number, rows: number): void {
  const outside = new Uint8Array(mask.length);
  const stack: number[] = [];
  const seed = (k: number): void => {
    if (mask[k] === 0 && outside[k] === 0) {
      outside[k] = 1;
      stack.push(k);
    }
  };
  for (let i = 0; i < cols; i++) {
    seed(i);
    seed((rows - 1) * cols + i);
  }
  for (let j = 0; j < rows; j++) {
    seed(j * cols);
    seed(j * cols + cols - 1);
  }
  while (stack.length > 0) {
    const k = stack.pop() ?? 0;
    const i = k % cols;
    const j = (k - i) / cols;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const ii = i + di;
        const jj = j + dj;
        if ((di !== 0 || dj !== 0) && ii >= 0 && jj >= 0 && ii < cols && jj < rows) {
          seed(jj * cols + ii);
        }
      }
    }
  }
  for (let k = 0; k < mask.length; k++) {
    if (outside[k] === 0) {
      mask[k] = 1;
    }
  }
}

/**
 * The outline of a mask's cells as a counter-clockwise loop of cell corners
 * (in cell units), collinear corners dropped: the longest loop, the piece's
 * outer edge.
 */
function trace(mask: Uint8Array, cols: number, rows: number): [number, number][] {
  const at = (i: number, j: number): boolean =>
    i >= 0 && j >= 0 && i < cols && j < rows && mask[j * cols + i] === 1;
  // Directed edges with the piece on their left, keyed by start corner.
  const W = cols + 1;
  const out = new Map<number, number[]>();
  const push = (a: number, b: number): void => {
    const list = out.get(a);
    if (list === undefined) {
      out.set(a, [b]);
    } else {
      list.push(b);
    }
  };
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (!at(i, j)) {
        continue;
      }
      const c = (ii: number, jj: number): number => jj * W + ii;
      if (!at(i, j - 1)) push(c(i, j), c(i + 1, j));
      if (!at(i + 1, j)) push(c(i + 1, j), c(i + 1, j + 1));
      if (!at(i, j + 1)) push(c(i + 1, j + 1), c(i, j + 1));
      if (!at(i - 1, j)) push(c(i, j + 1), c(i, j));
    }
  }
  let best: number[] = [];
  while (out.size > 0) {
    const [start] = out.keys();
    if (start === undefined) {
      break;
    }
    const loop: number[] = [start];
    let prev = start;
    let current = takeEdge(out, start, undefined, W);
    while (current !== undefined && current !== start) {
      loop.push(current);
      const next = takeEdge(out, current, prev, W);
      prev = current;
      current = next;
    }
    if (loop.length > best.length) {
      best = loop;
    }
  }
  const corners = best.map((k): [number, number] => [k % W, Math.floor(k / W)]);
  return dropCollinear(corners);
}

/** Takes an edge out of `from`; at a pinch, the one turning right of the way in. */
function takeEdge(
  edges: Map<number, number[]>,
  from: number,
  prev: number | undefined,
  W: number,
): number | undefined {
  const list = edges.get(from);
  if (list === undefined || list.length === 0) {
    return undefined;
  }
  let pick = 0;
  if (list.length > 1 && prev !== undefined) {
    const ix = (from % W) - (prev % W);
    const iy = Math.floor(from / W) - Math.floor(prev / W);
    // Right turn: cross(in, out) < 0.
    const found = list.findIndex((to) => {
      const ox = (to % W) - (from % W);
      const oy = Math.floor(to / W) - Math.floor(from / W);
      return ix * oy - iy * ox < 0;
    });
    pick = Math.max(0, found);
  }
  const [to] = list.splice(pick, 1);
  if (list.length === 0) {
    edges.delete(from);
  }
  return to;
}

/**
 * The traced outline with its staircase ironed out: resampled every cell and
 * averaged over a few cells either side, twice. Moves it at most about half a
 * cell, inside the margin kept off the pavement.
 */
function smooth(ring: readonly Vec2[]): Vec2[] {
  let points: Vec2[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % n] ?? [0, 0];
    const steps = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / CELL));
    for (let s = 0; s < steps; s++) {
      points.push([ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps]);
    }
  }
  const m = points.length;
  for (let pass = 0; pass < 2; pass++) {
    const next: Vec2[] = [];
    for (let i = 0; i < m; i++) {
      let x = 0;
      let y = 0;
      for (let d = -SMOOTH; d <= SMOOTH; d++) {
        const [px, py] = points[(i + d + m) % m] ?? [0, 0];
        x += px;
        y += py;
      }
      next.push([x / (2 * SMOOTH + 1), y / (2 * SMOOTH + 1)]);
    }
    points = next;
  }
  return points;
}

function dropCollinear(ring: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [px, py] = ring[(i + n - 1) % n] ?? [0, 0];
    const [x, y] = ring[i] ?? [0, 0];
    const [qx, qy] = ring[(i + 1) % n] ?? [0, 0];
    if ((x - px) * (qy - y) - (y - py) * (qx - x) !== 0) {
      out.push([x, y]);
    }
  }
  return out;
}

/** Douglas-Peucker on a closed ring: split at two far-apart corners, simplify each half. */
export function simplifyRing(ring: readonly Vec2[], tolerance: number): Vec2[] {
  const n = ring.length;
  if (n <= 4) {
    return ring.slice();
  }
  // The corner farthest from the first, and the first: the two halves' ends.
  const [ax, ay] = ring[0] ?? [0, 0];
  let far = 0;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const [x, y] = ring[i] ?? [0, 0];
    const d = Math.hypot(x - ax, y - ay);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[far] = 1;
  const stack: [number, number][] = [
    [0, far],
    [far, n],
  ];
  const p = (i: number): Vec2 => ring[i % n] ?? [0, 0];
  while (stack.length > 0) {
    const [a, b] = stack.pop() ?? [0, 0];
    if (b - a < 2) {
      continue;
    }
    const [x0, y0] = p(a);
    const [x1, y1] = p(b);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    let worst = -1;
    let worstD = tolerance;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = p(i);
      const d = Math.abs((x - x0) * dy - (y - y0) * dx) / len;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return ring.filter((_, i) => keep[i] === 1);
}

/** A gate per street side of the face long enough for one: where its middle meets the ring. */
function gates(face: readonly Vec2[], ring: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  const n = face.length;
  for (let e = 0; e < n; e++) {
    const [ax, ay] = face[e] ?? [0, 0];
    const [bx, by] = face[(e + 1) % n] ?? [0, 0];
    if (Math.hypot(bx - ax, by - ay) < GATE_SIDE) {
      continue;
    }
    const gate = nearestOnRing(ring, (ax + bx) / 2, (ay + by) / 2);
    if (out.every(([x, y]) => Math.hypot(x - gate[0], y - gate[1]) >= GATE_GAP)) {
      out.push(gate);
    }
  }
  return out;
}

function nearestOnRing(ring: readonly Vec2[], px: number, py: number): Vec2 {
  let best: Vec2 = ring[0] ?? [px, py];
  let bestD = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(
      0,
      Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)),
    );
    const x = ax + t * dx;
    const y = ay + t * dy;
    const d = Math.hypot(px - x, py - y);
    if (d < bestD) {
      bestD = d;
      best = [x, y];
    }
  }
  return best;
}

/** How many blocks of each kind are sites, for stats. */
export function siteCount(city: City): { readonly park: number; readonly square: number } {
  let park = 0;
  let square = 0;
  for (const site of parkSites(city)) {
    if (site.kind === 'park') {
      park++;
    } else {
      square++;
    }
  }
  return { park, square };
}
