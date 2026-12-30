import { describe, expect, test } from 'vitest';
import { Random } from '@neon-transit/assets';
import { figure, MODEL_HEIGHT, personLooks, stretchedZ, walkerModel } from './person.ts';

describe('person', () => {
  test("a walker stretched to its height is the station's figure for the same seed", () => {
    const { mesh, coatVertices } = walkerModel('near');
    for (let seed = 0; seed < 50; seed++) {
      const person = figure(new Random(seed), false).parts.get('paint');
      const looks = personLooks(new Random(seed));
      expect(person?.vertexCount).toBe(mesh.vertexCount);
      const k = looks.height / MODEL_HEIGHT;
      for (let v = 0; v < mesh.vertexCount; v++) {
        expect(mesh.positions[v * 3]).toBeCloseTo(person?.positions[v * 3] ?? Number.NaN, 5);
        expect(mesh.positions[v * 3 + 1]).toBeCloseTo(
          person?.positions[v * 3 + 1] ?? Number.NaN,
          5,
        );
        expect(stretchedZ(mesh.positions[v * 3 + 2] ?? 0, k)).toBeCloseTo(
          person?.positions[v * 3 + 2] ?? Number.NaN,
          5,
        );
        for (let c = 0; c < 3; c++) {
          // The coat is white, for the walker's colour to multiply; the head is as built.
          const tint = v < coatVertices ? (looks.coat[c] ?? 0) : 1;
          expect((mesh.colors[v * 3 + c] ?? 0) * tint).toBeCloseTo(
            person?.colors[v * 3 + c] ?? Number.NaN,
            6,
          );
        }
      }
    }
  });

  test('the far walker keeps the outline in fewer triangles', () => {
    const near = walkerModel('near').mesh;
    const far = walkerModel('far').mesh;
    expect(far.triangleCount).toBeLessThan(near.triangleCount / 2);
    const top = (positions: ArrayLike<number>): number =>
      Math.max(...Array.from(positions).filter((_, i) => i % 3 === 2));
    expect(top(far.positions)).toBeCloseTo(top(near.positions), 6);
  });
});
