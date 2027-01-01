import { describe, expect, test } from 'vitest';
import type { ShedMesh, ShedParts } from './depot-shed.ts';
import { buildShed, DOOR_HEIGHT, letterable } from './depot-shed.ts';
import { buildYard } from './depot-yard.ts';

const LOOK = { mode: 'bus', district: 'Lower Fenwick', neon: [1, 0.2, 0.4], seed: 3 } as const;

function triangles(t: { readonly positions: readonly number[] }): [number, number, number][][] {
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

/** A shed's full level. */
function full(shed: ShedMesh): ShedParts {
  const [level] = shed.levels;
  if (level === undefined) {
    throw new Error('no levels');
  }
  return level;
}

describe('the depot shed', () => {
  test('puts its door on the front of the rectangle it is given, wherever that faces', () => {
    const fit = { halfLength: 15, halfWidth: 10, doorHalfWidth: 6, roadInside: 10 };
    // The shed's centre 15 m back from the door at (100, 215) on the road along +y.
    const along = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 }, LOOK);
    expect(along.doorX).toBeCloseTo(100);
    expect(along.doorY).toBeCloseTo(215);
    const across = buildShed(fit, { x: 100, y: 200, z: 5, ux: -1, uy: 0, base: 4 }, LOOK);
    expect(across.doorX).toBeCloseTo(85);
    expect(across.doorY).toBeCloseTo(200);
  });

  test('leaves the doorway open, on the drive, at the front', () => {
    const fit = { halfLength: 15, halfWidth: 10, doorHalfWidth: 6, roadInside: 10 };
    const shed = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 }, LOOK);
    // No body triangle has its centre in the door opening.
    const blocking = triangles(full(shed).walls).filter((t) => {
      const cx = t.reduce((s, p) => s + p[0], 0) / 3;
      const cy = t.reduce((s, p) => s + p[1], 0) / 3;
      const cz = t.reduce((s, p) => s + p[2], 0) / 3;
      return (
        Math.abs(cy - 215) < 0.01 &&
        Math.abs(cx - 100) < fit.doorHalfWidth - 0.3 &&
        cz > 5.2 &&
        cz < 5 + DOOR_HEIGHT - 0.1
      );
    });
    expect(blocking).toEqual([]);
    // The walls reach down to the lowest ground.
    const lowest = Math.min(
      ...triangles(full(shed).walls)
        .flat()
        .map((p) => p[2]),
    );
    expect(lowest).toBeLessThanOrEqual(4);
  });

  test('leaves the road bare of its floor where it runs on in through the door', () => {
    const fit = { halfLength: 15, halfWidth: 10, doorHalfWidth: 6, roadInside: 10 };
    const shed = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 }, LOOK);
    const floor = triangles(full(shed).walls).filter((t) =>
      t.every((p) => Math.abs(p[2] - 5.05) < 0.01),
    );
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
    // The door is at y = 215: the road is bare 5 m in, the bay's floor is there further in.
    expect(over(100, 210)).toBe(false);
    expect(over(100, 203)).toBe(true);
  });

  test('keeps a big depot with its yard under budget near, and lighter level by level', () => {
    // 40 m of frontage, 70 m deep: the shed on the back 60 m, the road in from the street at y = 0.
    const fit = { halfLength: 30, halfWidth: 18, doorHalfWidth: 6, roadInside: 10 };
    const place = { x: 20, y: 40, z: 0, ux: 0, uy: -1, base: 0 };
    const shed = buildShed(fit, place, LOOK);
    const lot = [
      [0, 0],
      [40, 0],
      [40, 70],
      [0, 70],
    ] as const;
    const lights = buildYard(
      {
        lots: [lot],
        outline: [
          [0, 0, 40, 0],
          [40, 0, 40, 70],
          [40, 70, 0, 70],
          [0, 70, 0, 0],
        ],
        gate: [20, 0],
        road: [0, 1],
        roadHalf: 6,
        shed: { x: 20, y: 40, ux: 0, uy: -1, halfLength: 30, halfWidth: 18 },
        ground: () => 0,
        // Paved as the terrain mesh is drawn, the most triangles the paving takes.
        mesh: { x0: 0, spacing: 3 },
      },
      shed.levels,
    );
    const drawn = (l: ShedParts): number =>
      l.walls.triangleCount + l.roof.triangleCount + l.glow.triangleCount;
    const near = drawn(full(shed));
    const counts = shed.levels.map(drawn);
    expect(near).toBeLessThan(6000);
    // Each level lighter than the one before, the furthest a few hundred triangles.
    for (const [k, n] of counts.slice(1).entries()) {
      expect(n).toBeLessThan(counts[k] ?? 0);
    }
    expect(counts.at(-1)).toBeLessThan(400);
    // Two gate lamps, the gatehouse's window and at least two masts.
    expect(lights.length).toBeGreaterThanOrEqual(5);
  });

  test('letters a district in the capitals it has', () => {
    expect(letterable('Św. Łucja-Górna')).toBe('SW LUCJA GORNA');
    expect(letterable('Lower Fenwick')).toBe('LOWER FENWICK');
  });
});
