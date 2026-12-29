import type { City } from '@neon-transit/core';
import { heightAt, WATER_SURFACE } from '@neon-transit/core';
import type { Pool } from './lamps.ts';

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
  const data = new Float32Array(size * size * 4);
  const texel = city.size / size;
  for (let j = 0; j < size; j++) {
    const y = (j + 0.5) * texel;
    for (let i = 0; i < size; i++) {
      data[(j * size + i) * 4 + 3] = Math.max(heightAt(city, (i + 0.5) * texel, y), WATER_SURFACE);
    }
  }
  for (const pool of pools) {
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
  return { size, data };
}
