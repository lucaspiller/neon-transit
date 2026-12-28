/**
 * Seeded random numbers (sfc32). The whole state is 4 uint32 words in a
 * Uint32Array, so it can be copied into a save and restored exactly.
 */
export type RngState = Uint32Array;

export function createRng(seed: number): RngState {
  const state = new Uint32Array([0x9e3779b9, 0x243f6a88, 0xb7e15162, seed >>> 0]);
  // Mix the seed in before first use.
  for (let i = 0; i < 12; i++) {
    nextU32(state);
  }
  return state;
}

export function nextU32(state: RngState): number {
  const a = state[0] ?? 0;
  const b = state[1] ?? 0;
  const c = state[2] ?? 0;
  const d = state[3] ?? 0;
  const t = (((a + b) >>> 0) + d) >>> 0;
  state[3] = (d + 1) >>> 0;
  state[0] = b ^ (b >>> 9);
  state[1] = (c + (c << 3)) >>> 0;
  const rotated = (c << 21) | (c >>> 11);
  state[2] = (rotated + t) >>> 0;
  return t;
}

/** A float in [0, 1). */
export function nextFloat(state: RngState): number {
  return nextU32(state) / 4294967296;
}

/** An integer in [0, n). */
export function nextInt(state: RngState, n: number): number {
  return Math.floor(nextFloat(state) * n);
}

/** A float in [min, max). */
export function nextRange(state: RngState, min: number, max: number): number {
  return min + nextFloat(state) * (max - min);
}
