import { describe, expect, it } from 'vitest';
import { areaD } from '@countertype/clipper2-ts';
import { dashes, point } from './math.ts';
import type { Point } from './math.ts';
import { coatRegion, triangulate } from './roads3d.ts';
import touching from './roads3d.touching.json' with { type: 'json' };

const total = (paths: ReturnType<typeof coatRegion>): number =>
  paths.reduce((sum, path) => sum + Math.abs(areaD(path)), 0);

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

  it('keeps the top off a hole that touches the outline', () => {
    // Seed 42's street 1403 cut off at its chunk: the asphalt hole runs up to the pavement's ends,
    // and earcut used to lay pavement right across it.
    const ring = (flat: number[]): Point[] =>
      Array.from({ length: flat.length / 2 }, (_, i) =>
        point(flat[i * 2] ?? 0, flat[i * 2 + 1] ?? 0),
      );
    const region = [ring(touching.outline), ring(touching.hole)];
    const triangles = triangulate(region);
    let covered = 0;
    for (let i = 0; i + 2 < triangles.length; i += 3) {
      const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]].map(
        (p) => p ?? point(0, 0),
      );
      if (a !== undefined && b !== undefined && c !== undefined) {
        covered += Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
      }
    }
    const [outline = [], hole = []] = region;
    expect(covered).toBeCloseTo(Math.abs(Math.abs(areaD(outline)) - Math.abs(areaD(hole))), 1);
  });
});
