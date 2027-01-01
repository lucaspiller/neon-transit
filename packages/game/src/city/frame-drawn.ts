/** Draw calls and triangles one frame sent to the GPU, after culling. */
export interface FrameDrawn {
  /** The scene and its post-processing. */
  readonly drawCalls: number;
  readonly triangles: number;
  /** The car light map, drawn first. */
  readonly lightDrawCalls: number;
  readonly lightTriangles: number;
}

/** A render scale kept between a quarter and full size. */
export function clampScale(scale: number): number {
  return Number.isFinite(scale) ? Math.min(1, Math.max(0.25, scale)) : 1;
}
