import { sampleGrid, SEA_LEVEL } from '@neon-transit/core';

/** Terrain-derived lookups the later stages share. */
export interface Fields {
  readonly size: number;
  height(x: number, y: number): number;
  water(x: number, y: number): boolean;
  /** Grade (rise over run) of the ground at a point. */
  slope(x: number, y: number): number;
  /** Uphill gradient vector (metres per metre). */
  gradient(x: number, y: number): { gx: number; gy: number };
  /** Metres to the nearest water, 0 on water; capped at about 2 km. */
  waterDistance(x: number, y: number): number;
  /** Land held back from streets (the airport), more than `inset` metres inside. */
  reserved(x: number, y: number, inset?: number): boolean;
}

/** Grade above which land isn't built on: cliffs and steep parkland. */
export const MAX_BUILD_SLOPE = 0.2;

/**
 * `reserve` gives the signed distance outside held-back land (negative
 * inside); streets keep out of it.
 */
export function createFields(
  heights: Float32Array,
  samples: number,
  size: number,
  reserve?: (x: number, y: number) => number,
): Fields {
  const height = (x: number, y: number): number => sampleGrid(heights, samples, size, x, y);
  const eps = size / (samples - 1);
  const gradient = (x: number, y: number): { gx: number; gy: number } => ({
    gx: (height(x + eps, y) - height(x - eps, y)) / (2 * eps),
    gy: (height(x, y + eps) - height(x, y - eps)) / (2 * eps),
  });

  // Chamfer distance transform on a coarse grid.
  const n = 121;
  const cell = size / (n - 1);
  const dist = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      dist[j * n + i] = height(i * cell, j * cell) < SEA_LEVEL ? 0 : 1e9;
    }
  }
  const diag = cell * Math.SQRT2;
  const relax = (k: number, other: number, cost: number): void => {
    const d = (dist[other] ?? 1e9) + cost;
    if (d < (dist[k] ?? 0)) {
      dist[k] = d;
    }
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      if (i > 0) {
        relax(k, k - 1, cell);
      }
      if (j > 0) {
        relax(k, k - n, cell);
        if (i > 0) {
          relax(k, k - n - 1, diag);
        }
        if (i < n - 1) {
          relax(k, k - n + 1, diag);
        }
      }
    }
  }
  for (let j = n - 1; j >= 0; j--) {
    for (let i = n - 1; i >= 0; i--) {
      const k = j * n + i;
      if (i < n - 1) {
        relax(k, k + 1, cell);
      }
      if (j < n - 1) {
        relax(k, k + n, cell);
        if (i < n - 1) {
          relax(k, k + n + 1, diag);
        }
        if (i > 0) {
          relax(k, k + n - 1, diag);
        }
      }
    }
  }
  for (let k = 0; k < dist.length; k++) {
    dist[k] = Math.min(dist[k] ?? 0, 2000);
  }

  return {
    size,
    height,
    water: (x, y) => height(x, y) < SEA_LEVEL,
    slope: (x, y) => {
      const g = gradient(x, y);
      return Math.hypot(g.gx, g.gy);
    },
    gradient,
    waterDistance: (x, y) => sampleGrid(dist, n, size, x, y),
    reserved: (x, y, inset = 3) => reserve !== undefined && reserve(x, y) < -inset,
  };
}
