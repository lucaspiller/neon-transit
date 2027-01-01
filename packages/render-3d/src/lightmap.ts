import type { City } from '@neon-transit/core';
import { heightAt, WATER_SURFACE } from '@neon-transit/core';
import { DataUtils } from 'three/webgpu';
import type { Area } from './city-change.ts';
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
    for (let i = 0; i < size; i++) {
      data[(j * size + i) * 4 + 3] = groundAt(city, texel, i, j);
    }
  }
  return { size, data };
}

/** The ground height at texel (i, j), as a map's alpha holds it. */
function groundAt(city: City, texel: number, i: number, j: number): number {
  return Math.fround(Math.max(heightAt(city, (i + 0.5) * texel, (j + 0.5) * texel), WATER_SURFACE));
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
 * Adds pools of light to a map, in order, and rolls off where they stack (see softCeiling). The
 * game keeps only the map's half floats afterwards (halfFloats): rebakePools and AddedLight
 * change those, a window at a time.
 */
export function addPools(city: City, map: LightMap, pools: readonly Pool[]): void {
  const { size, data } = map;
  sumPools(city, { data, stride: size, i0: 0, j0: 0 }, size, pools);
  softCeiling(data);
}

/**
 * Bakes the pools again over `area` (an edit's, city metres) grown by the widest pool, from no
 * light, into `half` (a map of `size` texels a side, as halfFloats made it): pools only add
 * light, so the ground heights in alpha stay as they were. Exact where the pools that changed
 * lie inside `area`: one it didn't change lights the texels outside as it did. The map must hold
 * no AddedLight there.
 */
export function rebakePools(
  city: City,
  size: number,
  half: Uint16Array,
  pools: readonly Pool[],
  area: Area,
): void {
  const texel = city.size / size;
  const reach = pools.reduce((most, pool) => Math.max(most, pool.radius), 0);
  const clip: Clip = [
    Math.max(0, Math.floor((area[0] - reach) / texel)),
    Math.min(size - 1, Math.ceil((area[2] + reach) / texel)),
    Math.max(0, Math.floor((area[1] - reach) / texel)),
    Math.min(size - 1, Math.ceil((area[3] + reach) / texel)),
  ];
  const [i0, i1, j0, j1] = clip;
  const stride = i1 - i0 + 1;
  const window: Texels = { data: new Float32Array(stride * (j1 - j0 + 1) * 4), stride, i0, j0 };
  sumPools(city, window, size, pools, clip);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const at = ((j - j0) * stride + i - i0) * 4;
      cap(window.data, at);
      toHalf(window.data, at, half, (j * size + i) * 4);
    }
  }
}

/**
 * Light added to a map after it was baked and taken away again, for what is
 * built during play (a depot's floodlit yard): each set replaces the last.
 * It keeps the bake, so the map goes back to exactly that where a light goes.
 */
export class AddedLight {
  private readonly city: City;
  private readonly size: number;
  private readonly half: Uint16Array;
  /** The bake's half floats (RGB) at each texel a set has lit, kept the first time. */
  private readonly baked = new Map<number, Uint16Array>();
  private last: readonly Pool[] = [];

  /** `half`: the map's texels (`size` a side), once they hold every pool it is baked with. */
  constructor(city: City, size: number, half: Uint16Array) {
    this.city = city;
    this.size = size;
    this.half = half;
  }

  /** Replaces the pools added last with these; true if any texel changed. */
  set(pools: readonly Pool[]): boolean {
    if (pools.length === 0 && this.last.length === 0) {
      return false;
    }
    const { size, half } = this;
    const texel = this.city.size / size;
    const gone = squares(this.last, size, texel);
    const lit = squares(pools, size, texel);
    // Each window of squares that overlap, on its own: yards far apart don't make one the size
    // of the city between them.
    for (const box of merged([...gone, ...lit])) {
      const [i0, i1, j0, j1] = box;
      const stride = i1 - i0 + 1;
      const window: Texels = { data: new Float32Array(stride * (j1 - j0 + 1) * 4), stride, i0, j0 };
      // 1 where the last set lit, 2 where this one does.
      const mark = new Uint8Array(stride * (j1 - j0 + 1));
      for (const [list, value] of [
        [gone, 1],
        [lit, 2],
      ] as const) {
        for (const [a0, a1, b0, b1] of list) {
          for (let j = Math.max(b0, j0); j <= Math.min(b1, j1); j++) {
            for (let i = Math.max(a0, i0); i <= Math.min(a1, i1); i++) {
              const w = (j - j0) * stride + i - i0;
              mark[w] = Math.max(mark[w] ?? 0, value);
            }
          }
        }
      }
      // The bake's light before the soft ceiling, under where this set lights.
      for (let w = 0; w < mark.length; w++) {
        if (mark[w] === 0) {
          continue;
        }
        const t = (j0 + Math.floor(w / stride)) * size + i0 + (w % stride);
        let bake = this.baked.get(t);
        if (bake === undefined) {
          bake = half.slice(t * 4, t * 4 + 3);
          this.baked.set(t, bake);
        }
        uncap(bake, window.data, w * 4);
      }
      sumPools(this.city, window, size, pools, box);
      for (let w = 0; w < mark.length; w++) {
        const t = (j0 + Math.floor(w / stride)) * size + i0 + (w % stride);
        if (mark[w] === 2) {
          cap(window.data, w * 4);
          toHalf(window.data, w * 4, half, t * 4);
        } else if (mark[w] === 1) {
          // Lit no more: exactly the bake.
          half.set(this.baked.get(t) ?? [], t * 4);
        }
      }
    }
    this.last = pools;
    return true;
  }
}

/** Boxes (as squares gives them) merged till none overlap another. */
function merged(boxes: readonly Clip[]): Clip[] {
  const out: [number, number, number, number][] = boxes.map(([a, b, c, d]) => [a, b, c, d]);
  for (let joined = true; joined;) {
    joined = false;
    for (let a = 0; a < out.length && !joined; a++) {
      for (let b = a + 1; b < out.length && !joined; b++) {
        const p = out[a];
        const q = out[b];
        if (p && q && p[0] <= q[1] && q[0] <= p[1] && p[2] <= q[3] && q[2] <= p[3]) {
          out[a] = [
            Math.min(p[0], q[0]),
            Math.max(p[1], q[1]),
            Math.min(p[2], q[2]),
            Math.max(p[3], q[3]),
          ];
          out.splice(b, 1);
          joined = true;
        }
      }
    }
  }
  return out;
}

/** RGB of `data` at `at`, as half floats into `half` at `to`. */
function toHalf(data: Float32Array, at: number, half: Uint16Array, to: number): void {
  half[to] = DataUtils.toHalfFloat(data[at] ?? 0);
  half[to + 1] = DataUtils.toHalfFloat(data[at + 1] ?? 0);
  half[to + 2] = DataUtils.toHalfFloat(data[at + 2] ?? 0);
}

/** Each pool's square of texels: i0, i1, j0, j1, inclusive. */
function squares(
  pools: readonly Pool[],
  size: number,
  texel: number,
): [number, number, number, number][] {
  return pools.map((pool) => {
    const r = pool.radius;
    return [
      Math.max(0, Math.floor((pool.x - r) / texel)),
      Math.min(size - 1, Math.ceil((pool.x + r) / texel)),
      Math.max(0, Math.floor((pool.y - r) / texel)),
      Math.min(size - 1, Math.ceil((pool.y + r) / texel)),
    ];
  });
}

/** Texels i0 to i1 and j0 to j1, inclusive. */
type Clip = readonly [number, number, number, number];

/**
 * Texels of a map, or of a window on one: texel (i, j) of the map is at
 * ((j - j0) * stride + i - i0) * 4 in `data`.
 */
interface Texels {
  readonly data: Float32Array;
  readonly stride: number;
  readonly i0: number;
  readonly j0: number;
}

/**
 * Adds pools' light to the texels of a map `size` a side (those of `clip` only, given it, which
 * must lie inside `texels`), before any ceiling.
 */
function sumPools(
  city: City,
  texels: Texels,
  size: number,
  pools: readonly Pool[],
  clip: Clip = [0, size - 1, 0, size - 1],
): void {
  const { data, stride } = texels;
  const texel = city.size / size;
  for (const pool of pools) {
    const [[a0, a1, b0, b1] = [0, -1, 0, -1]] = squares([pool], size, texel);
    const i0 = Math.max(a0, clip[0]);
    const i1 = Math.min(a1, clip[1]);
    const j0 = Math.max(b0, clip[2]);
    const j1 = Math.min(b1, clip[3]);
    if (i0 > i1 || j0 > j1) {
      continue;
    }
    if (pool.face !== undefined) {
      bakeFacePool(city, texels, size, pool, pool.face, [i0, i1, j0, j1]);
      continue;
    }
    const r = pool.radius;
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
        const at = ((j - texels.j0) * stride + i - texels.i0) * 4;
        data[at] = (data[at] ?? 0) + cr * k;
        data[at + 1] = (data[at + 1] ?? 0) + cg * k;
        data[at + 2] = (data[at + 2] ?? 0) + cb * k;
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
    cap(data, at);
  }
}

/** One texel's light rolled off past KNEE. */
function cap(data: Float32Array, at: number): void {
  const r = data[at] ?? 0;
  const g = data[at + 1] ?? 0;
  const b = data[at + 2] ?? 0;
  const peak = Math.max(r, g, b);
  if (peak <= KNEE) {
    return;
  }
  const over = peak - KNEE;
  const k = (KNEE + over / (1 + over / (CEILING - KNEE))) / peak;
  data[at] = r * k;
  data[at + 1] = g * k;
  data[at + 2] = b * k;
}

/** Into `data` at `at`, the light `from` (RGB half floats) as it was before cap rolled it off. */
function uncap(from: Uint16Array, data: Float32Array, at: number): void {
  const r = DataUtils.fromHalfFloat(from[0] ?? 0);
  const g = DataUtils.fromHalfFloat(from[1] ?? 0);
  const b = DataUtils.fromHalfFloat(from[2] ?? 0);
  const peak = Math.max(r, g, b);
  // cap's roll-off, undone: rolled = KNEE + over / (1 + over / span).
  const span = CEILING - KNEE;
  const rolled = Math.min(peak - KNEE, span * 0.999);
  const k = peak <= KNEE ? 1 : (KNEE + rolled / (1 - rolled / span)) / peak;
  data[at] = r * k;
  data[at + 1] = g * k;
  data[at + 2] = b * k;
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
  city: City,
  texels: Texels,
  size: number,
  pool: Pool,
  face: PoolFace,
  [i0, i1, j0, j1]: Clip,
): void {
  const { data, stride } = texels;
  const texel = city.size / size;
  const r = pool.radius;
  // Ground under the face: its texel's alpha, as groundLightMap works it out (that texel may lie
  // outside a window).
  const ci = Math.min(size - 1, Math.max(0, Math.floor(pool.x / texel)));
  const cj = Math.min(size - 1, Math.max(0, Math.floor(pool.y / texel)));
  const ground = groundAt(city, texel, ci, cj);
  const h = Math.max(LOWEST_FACE, face.z - ground);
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
      const at = ((j - texels.j0) * stride + i - texels.i0) * 4;
      data[at] = (data[at] ?? 0) + cr * k;
      data[at + 1] = (data[at + 1] ?? 0) + cg * k;
      data[at + 2] = (data[at + 2] ?? 0) + cb * k;
    }
  }
}
