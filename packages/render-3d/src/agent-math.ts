import type { InstancedBufferAttribute } from 'three/webgpu';

// Small helpers for agents.ts: model sizes, instance uploads, hashing, easing and instance matrices.

/** Bumper to bumper along x, for a model facing +x centred on the origin. */
export function lengthOf(parts: Iterable<{ readonly positions: ArrayLike<number> }>): number {
  let front = 0;
  let back = 0;
  for (const part of parts) {
    for (let i = 0; i < part.positions.length; i += 3) {
      const x = part.positions[i] ?? 0;
      front = Math.max(front, x);
      back = Math.min(back, x);
    }
  }
  return front - back;
}

/** Uploads the first `count` floats of an instance buffer this frame. */
export function upload(buffer: InstancedBufferAttribute | undefined, count: number): void {
  if (buffer === undefined) {
    return;
  }
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, count);
  buffer.needsUpdate = true;
}

/** 0 to 1 from an agent id, the same every frame. */
export function hashId(id: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4_294_967_296;
}

export function fract1(x: number): number {
  return x - Math.floor(x);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The short way round. */
export function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
  return a + d * t;
}

/**
 * A turn about z by `heading`, a tilt nose up by `pitch`, a lean right side
 * down by `roll`, then a move: column-major, as Three stores it.
 */
export function writeMatrix(
  out: Float32Array | ArrayLike<number>,
  index: number,
  x: number,
  y: number,
  z: number,
  heading: number,
  pitch: number,
  roll: number,
  scale = 1,
): void {
  const m = out as Float32Array;
  const o = index * 16;
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  // Before the lean: left is level, up is tilted back by the pitch.
  const lx = -s;
  const ly = c;
  const ux = -c * sp;
  const uy = -s * sp;
  const uz = cp;
  // Columns: forward (tilted nose up by pitch), left and up (turned about it by roll); forward and left scaled.
  m[o] = scale * c * cp;
  m[o + 1] = scale * s * cp;
  m[o + 2] = scale * sp;
  m[o + 3] = 0;
  m[o + 4] = scale * (lx * cr + ux * sr);
  m[o + 5] = scale * (ly * cr + uy * sr);
  m[o + 6] = scale * uz * sr;
  m[o + 7] = 0;
  m[o + 8] = ux * cr - lx * sr;
  m[o + 9] = uy * cr - ly * sr;
  m[o + 10] = uz * cr;
  m[o + 11] = 0;
  m[o + 12] = x;
  m[o + 13] = y;
  m[o + 14] = z;
  m[o + 15] = 1;
}
