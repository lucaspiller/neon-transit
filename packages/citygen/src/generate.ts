import type { City } from '@neon-transit/core';
import { createRng, LAND_USES } from '@neon-transit/core';
import { generateTerrain } from './terrain.ts';

/** Bump when a change to citygen changes the output for the same seed. */
export const CITYGEN_VERSION = 1;
export const CITY_SIZE = 3000;
export const TERRAIN_SAMPLES = 257;

/** Seed in, city out. Deterministic for a given seed and CITYGEN_VERSION. */
export function generateCity(seed: number): City {
  const rng = createRng(seed);
  const terrain = generateTerrain(rng, CITY_SIZE, TERRAIN_SAMPLES);
  const emptyPolygons = {
    start: new Int32Array(1),
    x: new Float64Array(0),
    y: new Float64Array(0),
  };
  // shortcut: streets, blocks, lots and districts are being built; this
  // stub returns terrain only so the map and tools can be wired up.
  return {
    seed,
    generator: CITYGEN_VERSION,
    size: CITY_SIZE,
    terrain: { samples: terrain.samples, heights: terrain.heights },
    centres: {
      x: new Float64Array(0),
      y: new Float64Array(0),
      age: new Float32Array(0),
      style: new Uint8Array(0),
    },
    nodes: { x: new Float64Array(0), y: new Float64Array(0), z: new Float64Array(0) },
    edges: {
      from: new Int32Array(0),
      to: new Int32Array(0),
      kind: new Uint8Array(0),
      flags: new Uint8Array(0),
    },
    blocks: { polygons: emptyPolygons, kind: new Uint8Array(0), district: new Int16Array(0) },
    lots: {
      polygons: emptyPolygons,
      block: new Int32Array(0),
      frontEdge: new Int32Array(0),
      district: new Int16Array(0),
      density: new Float32Array(0),
      accessibility: new Float32Array(0),
      uses: Object.fromEntries(LAND_USES.map((u) => [u, new Float32Array(0)])) as City['lots']['uses'],
    },
    districts: { name: [], labelX: new Float64Array(0), labelY: new Float64Array(0) },
  };
}
