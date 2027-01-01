import { describe, expect, test } from 'vitest';
import { writeMatrix } from './agent-math.ts';

describe('writeMatrix', () => {
  test('a lean puts the right side down and keeps the axes square', () => {
    const m = new Float32Array(16);
    // Facing +y (left is -x), nose up a little, leaning right.
    writeMatrix(m, 0, 0, 0, 0, Math.PI / 2, 0.05, 0.1);
    const left = [m[4] ?? 0, m[5] ?? 0, m[6] ?? 0];
    const up = [m[8] ?? 0, m[9] ?? 0, m[10] ?? 0];
    const forward = [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0];
    // The left side rises, the roof tips right (+x).
    expect(left[2]).toBeGreaterThan(0.09);
    expect(up[0]).toBeGreaterThan(0.09);
    expect(forward[2]).toBeCloseTo(Math.sin(0.05), 5);
    const dot = (a: number[], b: number[]): number =>
      a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);
    for (const axis of [left, up, forward]) {
      expect(dot(axis, axis)).toBeCloseTo(1, 5);
    }
    expect(dot(left, up)).toBeCloseTo(0, 5);
    expect(dot(left, forward)).toBeCloseTo(0, 5);
    expect(dot(up, forward)).toBeCloseTo(0, 5);
  });
});
