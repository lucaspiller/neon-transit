import { describe, expect, it } from 'vitest';
import { areaD } from '@countertype/clipper2-ts';
import { dashes, point } from './math.ts';
import type { Point } from './math.ts';
import { coatRegion, triangulate } from './roads3d.ts';
import touching from './roads3d.touching.json' with { type: 'json' };

const total = (paths: ReturnType<typeof coatRegion>): number =>
  paths.reduce((sum, path) => sum + Math.abs(areaD(path)), 0);

// The area the triangles of a region's top cover; more than the region's own when any lie across
// a hole or a gap.
function covered(region: Point[][]): number {
  const triangles = triangulate(region);
  let sum = 0;
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => triangles[i + k] ?? point(0, 0));
    if (a !== undefined && b !== undefined && c !== undefined) {
      sum += Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
    }
  }
  return sum;
}

describe('road meshes', () => {
  it('dashes along the line and carries a dash around a corner', () => {
    const straight = dashes([point(0, 0), point(12, 0)], 2, 4, 0);
    expect(straight.map((d) => d.map(({ x }) => x))).toEqual([
      [0, 2],
      [6, 8],
    ]);
    const corner = dashes([point(0, 0), point(1, 0), point(1, 5)], 2, 4, 0);
    expect(corner[0]).toEqual([point(0, 0), point(1, 0), point(1, 1)]);
  });

  it('cuts paint out of the geometry instead of masking it on screen', () => {
    const paint = {
      id: 'markings',
      color: '#fff',
      fills: [],
      strokes: [{ points: [point(0, 0), point(10, 0)], width: 0.2 }],
    };
    expect(total(coatRegion(paint))).toBeCloseTo(2, 3);
    const crossing = [point(4, -1), point(6, -1), point(6, 1), point(4, 1)];
    expect(total(coatRegion({ ...paint, cut: [crossing] }))).toBeCloseTo(1.6, 3);
    // Winding doesn't matter: a clockwise fill still counts as paint.
    expect(
      total(coatRegion({ ...paint, strokes: [], fills: [crossing.toReversed()] })),
    ).toBeCloseTo(4, 3);
  });

  // Real outlines from seed 42's demo save, cut off at their road chunks, where earcut used to
  // lay pavement over the asphalt.
  const ring = (flat: number[]): Point[] =>
    Array.from({ length: flat.length / 2 }, (_, i) =>
      point(flat[i * 2] ?? 0, flat[i * 2 + 1] ?? 0),
    );

  it('keeps the top off a hole that touches the outline', () => {
    // Street 1403: the asphalt hole runs up to the pavement's ends.
    const outline = ring(touching.outline);
    const hole = ring(touching.hole);
    expect(covered([outline, hole])).toBeCloseTo(
      Math.abs(areaD(outline)) - Math.abs(areaD(hole)),
      1,
    );
  });

  it('keeps the top inside an outline that touches itself', () => {
    const outline = ring(touching.self);
    expect(covered([outline])).toBeCloseTo(Math.abs(areaD(outline)), 1);
  });
});
