import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { RngState } from '@neon-transit/core';
import { nextFloat } from '@neon-transit/core';

/** 2D gradient noise in roughly [-1, 1], seeded from an rng. */
export type Noise2 = (x: number, y: number) => number;

export function createNoise(rng: RngState): Noise2 {
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(nextFloat(rng) * (i + 1));
    const t = p[i] ?? 0;
    p[i] = p[j] ?? 0;
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) {
    perm[i] = p[i & 255] ?? 0;
  }
  const gx = new Float64Array(256);
  const gy = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const a = (i / 256) * Math.PI * 2;
    gx[i] = PortableMath.cos(a);
    gy[i] = PortableMath.sin(a);
  }
  const grad = (h: number, x: number, y: number): number => (gx[h] ?? 0) * x + (gy[h] ?? 0) * y;
  const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const X = xi & 255;
    const Y = yi & 255;
    const h = (i: number, j: number): number => perm[(perm[X + i] ?? 0) + Y + j] ?? 0;
    const u = fade(xf);
    const v = fade(yf);
    const n00 = grad(h(0, 0), xf, yf);
    const n10 = grad(h(1, 0), xf - 1, yf);
    const n01 = grad(h(0, 1), xf, yf - 1);
    const n11 = grad(h(1, 1), xf - 1, yf - 1);
    const a = n00 + (n10 - n00) * u;
    const b = n01 + (n11 - n01) * u;
    return (a + (b - a) * v) * 1.41;
  };
}

/** Fractal sum of octaves, roughly [-1, 1]. */
export function fbm(noise: Noise2, x: number, y: number, octaves: number): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += noise(x * freq + o * 17.3, y * freq - o * 9.1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/** Ridged fractal noise in [0, 1]: sharp crests where the noise crosses 0. */
export function ridged(noise: Noise2, x: number, y: number, octaves: number): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(noise(x * freq + o * 31.7, y * freq + o * 5.3));
    sum += n * n * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum / norm;
}
