import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import type { Node } from 'three/webgpu';
import { renderOutput } from 'three/tsl';

/**
 * How the city's edges are smoothed. WebGPU multisamples at 4 or not at all
 * (three rounds any other count down to none), so the choice is 4× MSAA in
 * the scene pass, a post pass over the finished frame (FXAA, SMAA), or none.
 */
export const ANTIALIAS = ['msaa', 'smaa', 'fxaa', 'off'] as const;
export type Antialias = (typeof ANTIALIAS)[number];

export const ANTIALIAS_LABELS: Readonly<Record<Antialias, string>> = {
  msaa: 'MSAA 4×',
  smaa: 'SMAA',
  fxaa: 'FXAA',
  off: 'Off',
};

/** ?aa=msaa|smaa|fxaa|off; MSAA when missing or unknown. */
export function parseAntialias(value: string | null): Antialias {
  return ANTIALIAS.find((mode) => mode === value) ?? 'msaa';
}

/** Samples the scene pass draws with for a mode. */
export function sceneSamples(mode: Antialias): number {
  return mode === 'msaa' ? 4 : 0;
}

/**
 * The pipeline's output for a mode: the post passes want the tone-mapped
 * sRGB frame, so they take the colour transform in and the pipeline's own
 * must be off (`transformed` false). MSAA and none leave it as it was.
 */
export function antialiased(
  color: Node<'vec4'>,
  mode: Antialias,
): { node: Node<'vec4'>; transformed: boolean } {
  if (mode === 'msaa' || mode === 'off') {
    return { node: color, transformed: true };
  }
  const frame = renderOutput(color);
  // TSL's typings build nodes as intersections, which these helpers' d.ts and this rule don't follow.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const node = (mode === 'smaa' ? smaa(frame) : fxaa(frame)) as unknown as Node<'vec4'>;
  return { node, transformed: false };
}
