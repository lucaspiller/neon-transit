import { readFile } from 'node:fs/promises';
import type { ReferenceCitySpec } from './cities.ts';
import type { DemTile } from './fetch.ts';
import { DEM_ZOOM } from './fetch.ts';
import type { Frame } from './geo.ts';
import { mercatorPixel, SAMPLES, SIZE, toLatLon, toLocal } from './geo.ts';
import type { OsmExtract, OsmShape } from './osm.ts';
import { decodePng } from './png.ts';

/** Height of land right at the water's edge, as in citygen's terrain. */
export const SHORE = 1.5;
/** Height given to every water sample. */
export const WATER = -3;
/** Subsamples per side in each grid cell, for the water mask. */
const SUB = 4;
/** A sample is water when at least this share of its cell is. */
const WATER_COVER = 0.35;
/** Water tags that are too small or artificial to be water in a city model. */
const SMALL_WATER = new Set([
  'basin',
  'fountain',
  'reflecting_pool',
  'wastewater',
  'pool',
  'swimming_pool',
]);

export interface TerrainResult {
  readonly heights: Float32Array;
  /** DEM height subtracted before adding SHORE: the typical shore height. */
  readonly level: number;
  readonly demMin: number;
  readonly demMax: number;
  readonly waterShare: number;
}

/**
 * The city's height grid: DEM heights sampled at the grid points, water from
 * OSM set to WATER, and land shifted so the shore sits at about SHORE.
 */
export async function buildTerrain(
  city: ReferenceCitySpec,
  tiles: readonly DemTile[],
  osm: OsmExtract,
): Promise<TerrainResult> {
  const dem = await sampleDem(city, tiles);
  const cover = waterCover(city, osm);
  const n = SAMPLES * SAMPLES;
  const water = new Uint8Array(n);
  let waterCount = 0;
  for (let k = 0; k < n; k++) {
    if ((cover[k] ?? 0) >= WATER_COVER) {
      water[k] = 1;
      waterCount++;
    }
  }
  // Typical shore height: the lower quartile of land samples next to water,
  // so one cliff or quay wall in the DEM doesn't lift the whole town.
  const shore: number[] = [];
  for (let j = 0; j < SAMPLES; j++) {
    for (let i = 0; i < SAMPLES; i++) {
      const k = j * SAMPLES + i;
      if (water[k] === 1) {
        continue;
      }
      const h = dem[k] ?? 0;
      const near =
        (i > 0 && water[k - 1] === 1) ||
        (i < SAMPLES - 1 && water[k + 1] === 1) ||
        (j > 0 && water[k - SAMPLES] === 1) ||
        (j < SAMPLES - 1 && water[k + SAMPLES] === 1);
      if (near) {
        shore.push(h);
      }
    }
  }
  shore.sort((a, b) => a - b);
  // Never above the lowest 5 % of land, or a pond on a hill would flatten
  // every valley below it.
  const land: number[] = [];
  for (let k = 0; k < n; k++) {
    if (water[k] === 0) {
      land.push(dem[k] ?? 0);
    }
  }
  land.sort((a, b) => a - b);
  const low = land[Math.floor(land.length / 20)] ?? 0;
  const level = Math.min(shore[Math.floor(shore.length / 4)] ?? Infinity, low);
  const heights = new Float32Array(n);
  let demMin = Infinity;
  let demMax = -Infinity;
  for (let k = 0; k < n; k++) {
    const h = dem[k] ?? 0;
    demMin = Math.min(demMin, h);
    demMax = Math.max(demMax, h);
    heights[k] = water[k] === 1 ? WATER : Math.round((Math.max(h - level, 0) + SHORE) * 10) / 10;
  }
  return { heights, level, demMin, demMax, waterShare: waterCount / n };
}

/** DEM heights at the grid points, bilinear between tile pixels. */
async function sampleDem(city: Frame, tiles: readonly DemTile[]): Promise<Float32Array> {
  const pixels = new Map<string, Float32Array>();
  for (const tile of tiles) {
    const png = decodePng(await readFile(tile.path));
    if (png.width !== 256 || png.height !== 256) {
      throw new Error(`${tile.path}: expected a 256 px tile`);
    }
    const h = new Float32Array(256 * 256);
    for (let p = 0; p < h.length; p++) {
      // Terrarium: metres = R * 256 + G + B / 256 - 32768.
      const r = png.data[p * 4] ?? 0;
      const g = png.data[p * 4 + 1] ?? 0;
      const b = png.data[p * 4 + 2] ?? 0;
      h[p] = r * 256 + g + b / 256 - 32768;
    }
    pixels.set(`${String(tile.x)}-${String(tile.y)}`, h);
  }
  const at = (px: number, py: number): number => {
    const tile = pixels.get(`${String(Math.floor(px / 256))}-${String(Math.floor(py / 256))}`);
    if (tile === undefined) {
      throw new Error(`DEM pixel ${String(px)},${String(py)} outside the fetched tiles`);
    }
    return tile[(py % 256) * 256 + (px % 256)] ?? 0;
  };
  const step = SIZE / (SAMPLES - 1);
  const heights = new Float32Array(SAMPLES * SAMPLES);
  for (let j = 0; j < SAMPLES; j++) {
    for (let i = 0; i < SAMPLES; i++) {
      const [lat, lon] = toLatLon(city, i * step, j * step);
      const [mx, my] = mercatorPixel(lat, lon, DEM_ZOOM);
      // Pixel centres sit at +0.5.
      const fx = mx - 0.5;
      const fy = my - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
      const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
      heights[j * SAMPLES + i] = top * (1 - ty) + bottom * ty;
    }
  }
  return heights;
}

/** Share of each grid cell (SUB × SUB points) that is water: OSM water areas or sea. */
function waterCover(frame: Frame, osm: OsmExtract): Float32Array {
  const fine = SAMPLES * SUB;
  const step = SIZE / (SAMPLES - 1);
  const fineX = (f: number): number => ((f + 0.5) / SUB - 0.5) * step;
  const mask = new Uint8Array(fine * fine);
  for (const shape of osm.water) {
    if (isWaterArea(shape)) {
      fillEvenOdd(mask, fine, fineX, localLines(frame, shape));
    }
  }
  const coast = osm.water.filter((s) => s.tags['natural'] === 'coastline');
  if (coast.length > 0) {
    markSea(mask, fine, fineX, step, coastSegments(frame, coast));
  }
  const cover = new Float32Array(SAMPLES * SAMPLES);
  for (let fy = 0; fy < fine; fy++) {
    for (let fx = 0; fx < fine; fx++) {
      if (mask[fy * fine + fx] === 1) {
        const k = Math.floor(fy / SUB) * SAMPLES + Math.floor(fx / SUB);
        cover[k] = (cover[k] ?? 0) + 1 / (SUB * SUB);
      }
    }
  }
  return cover;
}

function isWaterArea(shape: OsmShape): boolean {
  const t = shape.tags;
  if (t['natural'] === 'coastline') {
    return false;
  }
  if (SMALL_WATER.has(t['water'] ?? '') || t['covered'] === 'yes') {
    return false;
  }
  if (t['tunnel'] !== undefined || t['location'] === 'underground') {
    return false;
  }
  return t['natural'] === 'water' || t['waterway'] === 'riverbank' || t['waterway'] === 'dock';
}

function localLines(frame: Frame, shape: OsmShape): Float64Array[] {
  return shape.lines.map((line) => {
    const out = new Float64Array(line.length * 2);
    line.forEach((p, i) => {
      const [x, y] = toLocal(frame, p.lat, p.lon);
      out[i * 2] = x;
      out[i * 2 + 1] = y;
    });
    return out;
  });
}

/**
 * Marks fine points inside one shape by even-odd over all its rings' edges,
 * so outer and inner rings (islands) work even when a ring is split across
 * several member ways.
 */
function fillEvenOdd(
  mask: Uint8Array,
  fine: number,
  fineX: (f: number) => number,
  lines: readonly Float64Array[],
): void {
  // Inverse of fineX: the first fine column at or right of x.
  const step = fineX(SUB) - fineX(0);
  const firstAt = (x: number): number =>
    Math.max(0, Math.ceil((x / step + 0.5) * SUB - 0.5 - 1e-9));
  const xs: number[] = [];
  for (let fy = 0; fy < fine; fy++) {
    const y = fineX(fy);
    xs.length = 0;
    for (const line of lines) {
      for (let p = 0; p + 3 < line.length; p += 2) {
        const ay = line[p + 1] ?? 0;
        const by = line[p + 3] ?? 0;
        if (ay <= y !== by <= y) {
          const ax = line[p] ?? 0;
          const bx = line[p + 2] ?? 0;
          xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
        }
      }
    }
    if (xs.length < 2) {
      continue;
    }
    xs.sort((a, b) => a - b);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const from = xs[s] ?? 0;
      const to = xs[s + 1] ?? 0;
      for (let fx = firstAt(from); fx < Math.min(fine, firstAt(to)); fx++) {
        mask[fy * fine + fx] = 1;
      }
    }
  }
}

interface Segments {
  readonly ax: number[];
  readonly ay: number[];
  readonly bx: number[];
  readonly by: number[];
  /** Index of the segment before and after (across ways), or -1. */
  readonly prev: number[];
  readonly next: number[];
}

/** Coastline segments near the square, linked end to start. */
function coastSegments(frame: Frame, coast: readonly OsmShape[]): Segments {
  const reach = 1500;
  const s: Segments = { ax: [], ay: [], bx: [], by: [], prev: [], next: [] };
  for (const shape of coast) {
    for (const line of localLines(frame, shape)) {
      for (let p = 0; p + 3 < line.length; p += 2) {
        const ax = line[p] ?? 0;
        const ay = line[p + 1] ?? 0;
        const bx = line[p + 2] ?? 0;
        const by = line[p + 3] ?? 0;
        if (
          Math.max(ax, bx) < -reach ||
          Math.min(ax, bx) > SIZE + reach ||
          Math.max(ay, by) < -reach ||
          Math.min(ay, by) > SIZE + reach
        ) {
          continue;
        }
        s.ax.push(ax);
        s.ay.push(ay);
        s.bx.push(bx);
        s.by.push(by);
      }
    }
  }
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  for (let i = 0; i < s.ax.length; i++) {
    starts.set(`${String(s.ax[i])},${String(s.ay[i])}`, i);
    ends.set(`${String(s.bx[i])},${String(s.by[i])}`, i);
  }
  for (let i = 0; i < s.ax.length; i++) {
    s.next.push(starts.get(`${String(s.bx[i])},${String(s.by[i])}`) ?? -1);
    s.prev.push(ends.get(`${String(s.ax[i])},${String(s.ay[i])}`) ?? -1);
  }
  return s;
}

/**
 * Sea is on the right of a coastline (OSM draws land on the left). Each point
 * takes the side of its nearest coastline segment; at a shared vertex the
 * turn decides: after a right turn a point is at sea only if right of both
 * segments, after a left turn if right of either.
 * shortcut: brute force over the segments near the square. Points are tested
 * per grid sample, and per subsample only within 2 cells of the coast.
 */
function markSea(
  mask: Uint8Array,
  fine: number,
  fineX: (f: number) => number,
  step: number,
  s: Segments,
): void {
  const count = s.ax.length;
  if (count === 0) {
    return;
  }
  const sideOf = (i: number, x: number, y: number): number => {
    const ax = s.ax[i] ?? 0;
    const ay = s.ay[i] ?? 0;
    return ((s.bx[i] ?? 0) - ax) * (y - ay) - ((s.by[i] ?? 0) - ay) * (x - ax);
  };
  const test = (x: number, y: number): { sea: boolean; distance: number } => {
    let best = Infinity;
    let bestSeg = 0;
    let bestT = 0;
    for (let i = 0; i < count; i++) {
      const ax = s.ax[i] ?? 0;
      const ay = s.ay[i] ?? 0;
      const dx = (s.bx[i] ?? 0) - ax;
      const dy = (s.by[i] ?? 0) - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
      const ex = ax + t * dx - x;
      const ey = ay + t * dy - y;
      const d = ex * ex + ey * ey;
      if (d < best) {
        best = d;
        bestSeg = i;
        bestT = t;
      }
    }
    let incoming = bestSeg;
    let outgoing = bestSeg;
    if (bestT === 0) {
      incoming = s.prev[bestSeg] ?? -1;
    } else if (bestT === 1) {
      outgoing = s.next[bestSeg] ?? -1;
    }
    if (incoming < 0 || outgoing < 0 || incoming === outgoing) {
      const seg = incoming < 0 ? outgoing : incoming;
      return { sea: sideOf(seg, x, y) < 0, distance: Math.sqrt(best) };
    }
    const turn =
      ((s.bx[incoming] ?? 0) - (s.ax[incoming] ?? 0)) *
        ((s.by[outgoing] ?? 0) - (s.ay[outgoing] ?? 0)) -
      ((s.by[incoming] ?? 0) - (s.ay[incoming] ?? 0)) *
        ((s.bx[outgoing] ?? 0) - (s.ax[outgoing] ?? 0));
    const rightIn = sideOf(incoming, x, y) < 0;
    const rightOut = sideOf(outgoing, x, y) < 0;
    return { sea: turn < 0 ? rightIn && rightOut : rightIn || rightOut, distance: Math.sqrt(best) };
  };
  for (let j = 0; j < SAMPLES; j++) {
    for (let i = 0; i < SAMPLES; i++) {
      const centre = test(i * step, j * step);
      const near = centre.distance < 2 * step;
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const fx = i * SUB + sx;
          const fy = j * SUB + sy;
          const sea = near ? test(fineX(fx), fineX(fy)).sea : centre.sea;
          if (sea) {
            mask[fy * fine + fx] = 1;
          }
        }
      }
    }
  }
}
