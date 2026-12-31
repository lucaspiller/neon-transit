import { describe, expect, test } from 'vitest';
import type { Triangles } from './depot-shed.ts';
import { buildShed, DOOR_HEIGHT, DOOR_WIDTH } from './depot-shed.ts';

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
    const fit = { halfLength: 15, halfWidth: 10 };
    // The shed's centre 15 m back from the door at (100, 215) on the road along +y.
    const along = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 });
    expect(along.doorX).toBeCloseTo(100);
    expect(along.doorY).toBeCloseTo(215);
    const across = buildShed(fit, { x: 100, y: 200, z: 5, ux: -1, uy: 0, base: 4 });
    expect(across.doorX).toBeCloseTo(85);
    expect(across.doorY).toBeCloseTo(200);
  });

  test('leaves the doorway open, on the drive, at the front', () => {
    const fit = { halfLength: 15, halfWidth: 10 };
    const shed = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 });
    // No body triangle has its centre in the door opening.
    const blocking = triangles(shed.body).filter((t) => {
      const cx = t.reduce((s, p) => s + p[0], 0) / 3;
      const cy = t.reduce((s, p) => s + p[1], 0) / 3;
      const cz = t.reduce((s, p) => s + p[2], 0) / 3;
      return (
        Math.abs(cy - 215) < 0.01 &&
        Math.abs(cx - 100) < DOOR_WIDTH / 2 - 0.1 &&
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
});
