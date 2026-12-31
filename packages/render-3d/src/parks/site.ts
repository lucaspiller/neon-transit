import type { Vec2 } from '@neon-transit/assets';

/**
 * A park or square as the city hands it to the park generator: one block's
 * open ground, already clear of carriageways and pavements. Everything the
 * generator places stays inside `ring`.
 */
export interface ParkSite {
  /** The city block it fills. */
  readonly block: number;
  /** The block's kind in the city: parks get planted, squares get paved. */
  readonly kind: 'park' | 'square';
  /** Stable per block, so a park looks the same every load and on every thread. */
  readonly seed: number;
  /** Counter-clockwise, city metres. May be concave, with dozens of corners. */
  readonly ring: readonly Vec2[];
  /** Ground height at a point, metres. */
  readonly heightAt: (x: number, y: number) => number;
  /** Points on the ring facing a street, where paths come in. */
  readonly entrances?: readonly Vec2[];
  /**
   * The terrain mesh's grid, if `heightAt` samples it: where its vertex
   * (0, 0) is and how far apart its finest vertices are, metres. With it the
   * park's ground is laid on the mesh's own triangles, so the terrain can't
   * show through between them.
   */
  readonly terrain?: TerrainGrid;
}

/** A terrain mesh's grid: vertices at (x0 + i * spacing, y0 + j * spacing), each quad split south-west to north-east. */
export interface TerrainGrid {
  readonly x0: number;
  readonly y0: number;
  readonly spacing: number;
  /** Vertices each level of detail keeps, every nth: finest first. */
  readonly steps: readonly number[];
}

/**
 * What a site becomes, from its kind, size and slope:
 *
 * - `square`: paved, a rim of trees with benches between, kiosks and people.
 * - `green`: a neighbourhood lawn with a few paths meeting at a small round.
 * - `park`: a large park: paths between one or two hubs, clumps of trees
 *   and open meadows, a fountain, lamps along the paths.
 * - `wooded`: a steep slope, thickly planted, one path through it.
 */
export type ParkStyle = 'square' | 'green' | 'park' | 'wooded';
