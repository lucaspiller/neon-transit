import {
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  RepeatWrapping,
  RGBAFormat,
} from 'three';
import type { Node } from 'three/webgpu';
import { float, fract, texture, vec2 } from 'three/tsl';

type Float = Node<'float'>;

/** Noise cells across the texture before it repeats, and texels a cell. */
const PERIOD = 32;
const TEXELS_A_CELL = 8;
const SIZE = PERIOD * TEXELS_A_CELL;
/** MaterialX's scale for 3D Perlin noise, so the texture spans about what mx_noise_float does. */
const SCALE = 0.982;

/**
 * Improved Perlin noise in 3D, tiling every PERIOD cells in x and y: the same gradients,
 * fade and scale as three's mx_noise_float, over a permutation table of its own.
 */
function perlin(perm: Uint8Array, x: number, y: number, z: number): number {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  const Z = Math.floor(z);
  const fx = x - X;
  const fy = y - Y;
  const fz = z - Z;
  const at = (i: number, j: number, k: number): number =>
    perm[
      ((perm[((perm[i & (PERIOD - 1) & 255] ?? 0) + (j & (PERIOD - 1))) & 255] ?? 0) + k) & 255
    ] ?? 0;
  const grad = (h: number, gx: number, gy: number, gz: number): number => {
    const b = h & 15;
    const u = b < 8 ? gx : gy;
    const v = b < 4 ? gy : b === 12 || b === 14 ? gx : gz;
    return ((b & 1) === 0 ? u : -u) + ((b & 2) === 0 ? v : -v);
  };
  const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  const u = fade(fx);
  const v = fade(fy);
  const w = fade(fz);
  const corner = (i: number, j: number, k: number): number =>
    grad(at(X + i, Y + j, Z + k), fx - i, fy - j, fz - k);
  return (
    SCALE *
    lerp(
      lerp(lerp(corner(0, 0, 0), corner(1, 0, 0), u), lerp(corner(0, 1, 0), corner(1, 1, 0), u), v),
      lerp(lerp(corner(0, 0, 1), corner(1, 0, 1), u), lerp(corner(0, 1, 1), corner(1, 1, 1), u), v),
      w,
    )
  );
}

/** A shuffle of 0 to 255 from a fixed seed, so the texture is the same every run. */
function permutation(seed: number): Uint8Array {
  const perm = new Uint8Array(256).map((_, i) => i);
  let s = seed;
  for (let i = 255; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const t = perm[i] ?? 0;
    perm[i] = perm[j] ?? 0;
    perm[j] = t;
  }
  return perm;
}

let made: DataTexture | undefined;

/**
 * Four unrelated fields of Perlin noise, one a channel, as a tiling half-float texture: a
 * slice of 3D noise each, so each spans what mx_noise_float does, at one texture read.
 */
export function noiseTexture(): DataTexture {
  if (made !== undefined) {
    return made;
  }
  const data = new Uint16Array(SIZE * SIZE * 4);
  for (let c = 0; c < 4; c++) {
    const perm = permutation(7919 * (c + 1));
    const z = 0.37 + c * 0.29;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const n = perlin(perm, x / TEXELS_A_CELL, y / TEXELS_A_CELL, z);
        data[(y * SIZE + x) * 4 + c] = DataUtils.toHalfFloat(n);
      }
    }
  }
  const t = new DataTexture(data, SIZE, SIZE, RGBAFormat, HalfFloatType);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  made = t;
  return t;
}

/**
 * The noise texture at `p` (in noise cells, as mx_noise_float takes them), moved by `seed` to a
 * place of its own, so calls with different seeds don't match. One read, at mip 0, so it works in
 * branches too. It repeats every PERIOD cells.
 */
function read(p: Node<'vec2'>, seed: Float | number): Node<'vec4'> {
  const s = typeof seed === 'number' ? float(seed) : seed;
  const shift = fract(s.mul(vec2(0.1313, 0.2171))).mul(PERIOD);
  // A texel's value is the noise at its corner: half a texel on, the two line up.
  const at = p
    .add(shift)
    .div(PERIOD)
    .add(vec2(0.5 / SIZE, 0.5 / SIZE));
  return texture(noiseTexture(), at).level(float(0));
}

/** Perlin noise about -1 to 1 at `p`: a cheap stand-in for mx_noise_float(vec3(p, seed)). */
export function flatNoise(p: Node<'vec2'>, seed: Float | number): Float {
  return read(p, seed).x;
}

/** Two unrelated fields of it at `p`: for mx_noise_vec3(vec3(p, seed)).xy. */
export function flatNoise2(p: Node<'vec2'>, seed: Float | number): Node<'vec2'> {
  return read(p, seed).yz;
}
