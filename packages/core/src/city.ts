/**
 * City data, as produced by citygen and stored in a save. Coordinates are
 * metres: x east, y north, origin at the south-west corner, z is height.
 */
export interface Terrain {
  /** Samples per side; the grid covers the whole city. */
  readonly samples: number;
  /** Heights in metres, row by row from the south edge. */
  readonly heights: Float32Array;
}

export interface StreetNodes {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
}

export interface StreetEdges {
  readonly from: Int32Array;
  readonly to: Int32Array;
}

export interface City {
  readonly seed: number;
  /** Side of the square city in metres. */
  readonly size: number;
  readonly terrain: Terrain;
  readonly nodes: StreetNodes;
  readonly edges: StreetEdges;
}

/** Height at a point, bilinear between terrain samples. */
export function heightAt(city: City, x: number, y: number): number {
  const { samples, heights } = city.terrain;
  const last = samples - 1;
  const gx = Math.min(Math.max((x / city.size) * last, 0), last);
  const gy = Math.min(Math.max((y / city.size) * last, 0), last);
  const x0 = Math.min(Math.floor(gx), last - 1);
  const y0 = Math.min(Math.floor(gy), last - 1);
  const fx = gx - x0;
  const fy = gy - y0;
  const at = (i: number, j: number): number => heights[j * samples + i] ?? 0;
  const south = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const north = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return south * (1 - fy) + north * fy;
}
