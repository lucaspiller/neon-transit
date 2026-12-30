import { describe, expect, test } from 'vitest';
import { cityRoads } from '@neon-transit/core';
import { draw } from '@neon-transit/roadlab/draw.ts';
import { coatRegion, triangulate } from '@neon-transit/roadlab/roads3d.ts';
import { decodeSave } from '@neon-transit/sim';
import { roadChunks, roadNormals } from './roads.ts';
import demo from '../../../saves/demo.json' with { type: 'json' };

/** Normal of corner `v`, rounded so tests compare plainly. */
const normalAt = (normals: Float32Array, v: number): number[] =>
  [0, 1, 2].map((k) => Math.round((normals[v * 3 + k] ?? 0) * 1000) / 1000);

describe('roadNormals', () => {
  // Two tops meeting along x = 1: flat on the left, rising 10% on the right.
  // The left one is wound the other way round, as Road Lab's slabs can be.
  const positions = new Float32Array([
    // Left, clockwise from above.
    0, 0, 0, 1, 1, 0, 1, 0, 0,
    // Right, anticlockwise from above.
    1, 0, 0, 2, 0, 0.1, 1, 1, 0,
    // A wall standing on the right top's far edge.
    2, 0, 0.1, 2, 1, 0.1, 2, 0, 1,
  ]);
  const normals = roadNormals(positions);

  test('tops share one normal at a shared corner, keeping their own side', () => {
    const left = normalAt(normals, 1);
    const right = normalAt(normals, 5);
    expect(right[2]).toBeGreaterThan(0);
    expect(left).toEqual(right.map((n) => -n));
    // Between the two faces' tilts, not either one's.
    expect(right[0]).toBeLessThan(0);
    expect(right[0]).toBeGreaterThan(-0.0995);
  });

  test('walls keep their flat normal', () => {
    expect(normalAt(normals, 6).map(Math.abs)).toEqual([1, 0, 0]);
  });
});

describe('road tops', () => {
  // Cut into chunks, pavement outlines touch themselves and asphalt holes touch the outline
  // where a chunk ends; earcut once laid pavement over the asphalt there (53 tops on seed 42).
  test("every chunk's tops cover exactly their outline in the demo save (seed 42)", () => {
    const { city } = decodeSave(JSON.stringify(demo));
    const { network, layout } = cityRoads(city);
    const wrong: string[] = [];
    for (const [chunk, keys] of roadChunks(city, layout).entries()) {
      if (keys.size === 0) {
        continue;
      }
      for (const coat of draw(network, layout, undefined, keys)) {
        const region = coatRegion(coat);
        // Outlines and holes wind opposite ways, so the signed sum is the area between them.
        const want = Math.abs(
          region.reduce(
            (sum, ring) =>
              sum +
              ring.reduce((s, p, i) => {
                const q = ring[(i + 1) % ring.length] ?? p;
                return s + (p.x * q.y - q.x * p.y) / 2;
              }, 0),
            0,
          ),
        );
        const triangles = triangulate(region);
        let got = 0;
        for (let i = 0; i + 2 < triangles.length; i += 3) {
          const [a, b, c] = [0, 1, 2].map((k) => triangles[i + k] ?? { x: 0, y: 0 });
          if (a !== undefined && b !== undefined && c !== undefined) {
            got += Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
          }
        }
        if (Math.abs(got - want) > 1e-3 * want + 0.5) {
          wrong.push(`chunk ${String(chunk)} ${coat.id}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
