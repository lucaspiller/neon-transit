import { describe, expect, test } from 'vitest';
import type { City } from './city.ts';
import { LAND_USES } from './city.ts';
import { hashCity } from './city-hash.ts';

function tinyCity(names: string[]): City {
  const polygons = { start: new Int32Array(1), x: new Float64Array(0), y: new Float64Array(0) };
  return {
    seed: 1,
    generator: 1,
    size: 100,
    terrain: { samples: 2, heights: new Float32Array(4) },
    centres: {
      x: new Float64Array(0),
      y: new Float64Array(0),
      age: new Float32Array(0),
      style: new Uint8Array(0),
    },
    nodes: { x: Float64Array.of(1, 2), y: Float64Array.of(3, 4), z: new Float64Array(2) },
    edges: {
      from: Int32Array.of(0),
      to: Int32Array.of(1),
      kind: new Uint8Array(1),
      flags: new Uint8Array(1),
    },
    blocks: { polygons, kind: new Uint8Array(0), district: new Int16Array(0) },
    lots: {
      polygons,
      block: new Int32Array(0),
      frontEdge: new Int32Array(0),
      district: new Int16Array(0),
      density: new Float32Array(0),
      accessibility: new Float32Array(0),
      uses: Object.fromEntries(
        LAND_USES.map((use) => [use, new Float32Array(0)]),
      ) as City['lots']['uses'],
    },
    districts: {
      name: names,
      labelX: new Float64Array(names.length),
      labelY: new Float64Array(names.length),
    },
  };
}

describe('hashCity', () => {
  test('same city, same hash; any field changes it', () => {
    const base = hashCity(tinyCity(['Hafen']));
    expect(hashCity(tinyCity(['Hafen']))).toBe(base);
    expect(hashCity(tinyCity(['Hafem']))).not.toBe(base);
    const moved = tinyCity(['Hafen']);
    moved.nodes.y[1] = 5;
    expect(hashCity(moved)).not.toBe(base);
  });
});
