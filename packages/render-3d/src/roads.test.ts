import { describe, expect, test } from 'vitest';
import { roadNormals } from './roads.ts';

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
