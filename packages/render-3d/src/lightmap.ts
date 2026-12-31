import type { City } from '@neon-transit/core';
import { heightAt, WATER_SURFACE } from '@neon-transit/core';
import { DataUtils } from 'three/webgpu';
import type { Pool, PoolFace } from './lamps.ts';

/**
 * Every pool of lamp light baked into one texture over the whole city, so
 * the ground, the streets and the foot of every wall can look up how lit
 * they are. RGB is light (linear, HDR), A the ground height there, so a wall
 * can tell how far above the street it is. Pools follow the terrain exactly
 * this way, and thousands of them cost one texture read.
 */

export interface LightMap {
  /** Texels per side; texel (0, 0) is the south-west corner. */
  readonly size: number;
  /** RGBA, row by row from the south edge. */
  readonly data: Float32Array;
}

/** Texels per side: about 1.5 m each on a 3 km city. */
export const LIGHT_MAP_SIZE = 2048;

export function buildLightMap(city: City, pools: readonly Pool[], size = LIGHT_MAP_SIZE): LightMap {
  const map = groundLightMap(city, size);
  addPools(city, map, pools);
  return map;
}

/** A light map with no light yet, only the ground heights: what needs no lamps or buildings. */
export function groundLightMap(city: City, size = LIGHT_MAP_SIZE): LightMap {
  const data = new Float32Array(size * size * 4);
  const texel = city.size / size;
  for (let j = 0; j < size; j++) {
    const y = (j + 0.5) * texel;
    for (let i = 0; i < size; i++) {
      data[(j * size + i) * 4 + 3] = Math.max(heightAt(city, (i + 0.5) * texel, y), WATER_SURFACE);
    }
  }
  return { size, data };
}

/** A map's texels as half floats, for the texture. */
export function halfFloats(map: LightMap): Uint16Array {
  const half = new Uint16Array(map.data.length);
  for (let i = 0; i < half.length; i++) {
    half[i] = DataUtils.toHalfFloat(map.data[i] ?? 0);
  }
  return half;
}

/**
 * Adds pools of light to a map, in order. Given `half`, the map's texels as
 * half floats, it brings the ones it lights up to date there too.
 */
export function addPools(
  city: City,
  map: LightMap,
  pools: readonly Pool[],
  half?: Uint16Array,
): void {
  const { size, data } = map;
  const texel = city.size / size;
  for (const pool of pools) {
    if (pool.face !== undefined) {
      bakeFacePool(data, size, texel, pool, pool.face);
      continue;
    }
    const r = pool.radius;
    const i0 = Math.max(0, Math.floor((pool.x - r) / texel));
    const i1 = Math.min(size - 1, Math.ceil((pool.x + r) / texel));
    const j0 = Math.max(0, Math.floor((pool.y - r) / texel));
    const j1 = Math.min(size - 1, Math.ceil((pool.y + r) / texel));
    const [cr, cg, cb] = pool.color;
    for (let j = j0; j <= j1; j++) {
      const dy = (j + 0.5) * texel - pool.y;
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * texel - pool.x;
        const d = Math.hypot(dx, dy) / r;
        if (d >= 1) {
          continue;
        }
        // A soft-edged cone squared: bright under the lamp, gone at the rim.
        const s = 1 - d * d * (3 - 2 * d);
        const k = s * s;
        const at = (j * size + i) * 4;
        data[at] = (data[at] ?? 0) + cr * k;
        data[at + 1] = (data[at + 1] ?? 0) + cg * k;
        data[at + 2] = (data[at + 2] ?? 0) + cb * k;
      }
    }
  }
  softCeiling(data);
  if (half === undefined) {
    return;
  }
  // Again over each pool's square: a texel two pools light gets its sum either time.
  for (const pool of pools) {
    const r = pool.radius;
    const i0 = Math.max(0, Math.floor((pool.x - r) / texel));
    const i1 = Math.min(size - 1, Math.ceil((pool.x + r) / texel));
    const j0 = Math.max(0, Math.floor((pool.y - r) / texel));
    const j1 = Math.min(size - 1, Math.ceil((pool.y + r) / texel));
    for (let j = j0; j <= j1; j++) {
      for (let at = (j * size + i0) * 4; at <= (j * size + i1) * 4; at += 4) {
        half[at] = DataUtils.toHalfFloat(data[at] ?? 0);
        half[at + 1] = DataUtils.toHalfFloat(data[at + 1] ?? 0);
        half[at + 2] = DataUtils.toHalfFloat(data[at + 2] ?? 0);
      }
    }
  }
}

/** Light past KNEE (brightest channel, linear) rolls off towards CEILING, hue kept. */
const KNEE = 0.45;
const CEILING = 0.9;

/**
 * Where pools stack (a shop's room, its fascia and a lamp), their sum blew the pavement out to
 * white: roll each texel's light off past KNEE so it stays the colour of what lights it. Meant
 * for one call of addPools over the whole set of pools, since a second would roll off again.
 */
function softCeiling(data: Float32Array): void {
  for (let at = 0; at < data.length; at += 4) {
    const r = data[at] ?? 0;
    const g = data[at + 1] ?? 0;
    const b = data[at + 2] ?? 0;
    const peak = Math.max(r, g, b);
    if (peak <= KNEE) {
      continue;
    }
    const over = peak - KNEE;
    const k = (KNEE + over / (1 + over / (CEILING - KNEE))) / peak;
    data[at] = r * k;
    data[at + 1] = g * k;
    data[at + 2] = b * k;
  }
}

/**
 * Mounting heights under this are taken as this: a shop window's light
 * spreads over the pavement rather than burning a line at its foot, and the
 * map's 1.5 m texels couldn't draw a narrower pool anyway.
 */
const LOWEST_FACE = 4.5;

/**
 * A lit face's pool: what a small flat source facing (nx, ny, nz) gives the
 * ground, cos at the face times cos at the ground over distance squared,
 * nothing behind the face, and faded to zero at the pool's radius. Its
 * colour is the face's intensity times SIGN_SPILL, so it peaks at about
 * colour x 0.33 / h^2, h^2 / 3 out from the wall at mounting height h.
 */
function bakeFacePool(
  data: Float32Array,
  size: number,
  texel: number,
  pool: Pool,
  face: PoolFace,
): void {
  const r = pool.radius;
  // Ground under the face: the bake already holds it in alpha.
  const ci = Math.min(size - 1, Math.max(0, Math.floor(pool.x / texel)));
  const cj = Math.min(size - 1, Math.max(0, Math.floor(pool.y / texel)));
  const ground = data[(cj * size + ci) * 4 + 3] ?? 0;
  const h = Math.max(LOWEST_FACE, face.z - ground);
  const i0 = Math.max(0, Math.floor((pool.x - r) / texel));
  const i1 = Math.min(size - 1, Math.ceil((pool.x + r) / texel));
  const j0 = Math.max(0, Math.floor((pool.y - r) / texel));
  const j1 = Math.min(size - 1, Math.ceil((pool.y + r) / texel));
  const [cr, cg, cb] = pool.color;
  for (let j = j0; j <= j1; j++) {
    const dy = (j + 0.5) * texel - pool.y;
    for (let i = i0; i <= i1; i++) {
      const dx = (i + 0.5) * texel - pool.x;
      const flat = dx * dx + dy * dy;
      if (flat >= r * r) {
        continue;
      }
      const d2 = flat + h * h;
      const d = Math.sqrt(d2);
      // Toward the ground point from the face, dotted with its normal.
      const out = (dx * face.nx + dy * face.ny - h * face.nz) / d;
      if (out <= 0) {
        continue;
      }
      const edge = 1 - flat / (r * r);
      const k = ((out * h) / d / d2) * edge * edge;
      const at = (j * size + i) * 4;
      data[at] = (data[at] ?? 0) + cr * k;
      data[at + 1] = (data[at + 1] ?? 0) + cg * k;
      data[at + 2] = (data[at + 2] ?? 0) + cb * k;
    }
  }
}
