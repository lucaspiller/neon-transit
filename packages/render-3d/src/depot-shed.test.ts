import { describe, expect, test } from 'vitest';
import type { Triangles } from './depot-shed.ts';
import { buildShed, DOOR_HEIGHT } from './depot-shed.ts';

function triangles(t: Triangles): [number, number, number][][] {
  const out: [number, number, number][][] = [];
  for (let i = 0; i < t.positions.length; i += 9) {
    const p = t.positions;
    out.push([
      [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0],
      [p[i + 3] ?? 0, p[i + 4] ?? 0, p[i + 5] ?? 0],
      [p[i + 6] ?? 0, p[i + 7] ?? 0, p[i + 8] ?? 0],
    ]);
  }
  return out;
}

describe('the depot shed', () => {
  test('puts its door on the front of the rectangle it is given, wherever that faces', () => {
    const fit = { halfLength: 15, halfWidth: 10, doorHalfWidth: 6, roadInside: 10 };
    // The shed's centre 15 m back from the door at (100, 215) on the road along +y.
    const along = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 });
    expect(along.doorX).toBeCloseTo(100);
    expect(along.doorY).toBeCloseTo(215);
    const across = buildShed(fit, { x: 100, y: 200, z: 5, ux: -1, uy: 0, base: 4 });
    expect(across.doorX).toBeCloseTo(85);
    expect(across.doorY).toBeCloseTo(200);
  });

  test('leaves the doorway open, on the drive, at the front', () => {
    const fit = { halfLength: 15, halfWidth: 10, doorHalfWidth: 6, roadInside: 10 };
    const shed = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 });
    // No body triangle has its centre in the door opening.
    const blocking = triangles(shed.body).filter((t) => {
      const cx = t.reduce((s, p) => s + p[0], 0) / 3;
      const cy = t.reduce((s, p) => s + p[1], 0) / 3;
      const cz = t.reduce((s, p) => s + p[2], 0) / 3;
      return (
        Math.abs(cy - 215) < 0.01 &&
        Math.abs(cx - 100) < fit.doorHalfWidth - 0.1 &&
        cz > 5.2 &&
        cz < 5 + DOOR_HEIGHT - 0.1
      );
    });
    expect(blocking).toEqual([]);
    // The walls reach down to the lowest ground.
    const lowest = Math.min(
      ...triangles(shed.body)
        .flat()
        .map((p) => p[2]),
    );
    expect(lowest).toBeLessThanOrEqual(4);
  });

  test('leaves the road bare of its floor where it runs on in through the door', () => {
    const fit = { halfLength: 15, halfWidth: 10, doorHalfWidth: 6, roadInside: 10 };
    const shed = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 });
    const floor = triangles(shed.body).filter((t) => t.every((p) => Math.abs(p[2] - 5.05) < 0.01));
    const over = (x: number, y: number): boolean =>
      floor.some((t) => {
        const [a, b, c] = t.map((p) => [p[0], p[1]] as const);
        if (a === undefined || b === undefined || c === undefined) {
          return false;
        }
        const s = (p: readonly number[], q: readonly number[]): number =>
          ((q[0] ?? 0) - (p[0] ?? 0)) * (y - (p[1] ?? 0)) -
          ((q[1] ?? 0) - (p[1] ?? 0)) * (x - (p[0] ?? 0));
        const [d1, d2, d3] = [s(a, b), s(b, c), s(c, a)];
        return (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0);
      });
    // The door is at y = 215: the road is bare 5 m in, the floor is there beside it and further in.
    expect(over(100, 210)).toBe(false);
    expect(over(108, 210)).toBe(true);
    expect(over(100, 200)).toBe(true);
  });
});
