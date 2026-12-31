import { tuning } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import type { Triangles } from './depot-shed.ts';
import {
  buildShed,
  DOOR_HEIGHT,
  DOOR_WIDTH,
  fitShed,
  SHED_MARGIN,
  SHED_MIN_HALF_LENGTH,
} from './depot-shed.ts';

/** A 50 by 40 lot round the origin, the street along y = 25. */
const LOT: [number, number][] = [
  [-20, -25],
  [20, -25],
  [20, 25],
  [-20, 25],
];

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
  test('stands on the door and fills the lot behind it, keeping its margin', () => {
    // The door at (0, -10) on the road along +y into the lot; u points out through the door.
    const fit = fitShed(LOT, 0, -10, 0, -1);
    expect(fit.halfLength).toBeCloseTo((35 - SHED_MARGIN) / 2);
    expect(fit.halfWidth).toBeCloseTo(Math.min(20 - SHED_MARGIN, 18));
  });

  test('turns with the road and is never shorter than a bus plus a little', () => {
    const across = fitShed(LOT, -10, 0, -1, 0);
    expect(across.halfLength).toBeCloseTo((30 - SHED_MARGIN) / 2);
    const tiny: [number, number][] = [
      [-5, -5],
      [5, -5],
      [5, 5],
      [-5, 5],
    ];
    expect(fitShed(tiny, 0, -5, 0, -1).halfLength).toBe(SHED_MIN_HALF_LENGTH);
    expect(2 * SHED_MIN_HALF_LENGTH).toBe(tuning.DEPOT_SHED_DEPTH);
    expect(tuning.DEPOT_SHED_DEPTH).toBeGreaterThanOrEqual(
      tuning.BUS_BODY.front + tuning.BUS_BODY.back,
    );
  });

  test('keeps a diamond lot\u2019s corners in', () => {
    const diamond: [number, number][] = [
      [0, -40],
      [40, 0],
      [0, 40],
      [-40, 0],
    ];
    const fit = fitShed(diamond, 0, -20, 0, -1);
    // Every corner of the box, the shed's centre 20 + halfLength from the door's side, is inside |x| + |y| <= 40.
    const centre = -20 + fit.halfLength;
    expect(Math.abs(centre) + fit.halfLength + fit.halfWidth).toBeLessThanOrEqual(40);
  });

  test('leaves the doorway open, on the drive, at the front', () => {
    const fit = { halfLength: 15, halfWidth: 10 };
    const shed = buildShed(fit, { x: 100, y: 200, z: 5, ux: 0, uy: 1, base: 4 });
    expect(shed.doorX).toBeCloseTo(100);
    expect(shed.doorY).toBeCloseTo(215);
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
