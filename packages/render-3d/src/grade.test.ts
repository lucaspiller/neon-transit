import { describe, expect, test } from 'vitest';
import { GRADE_BASE, measuredPitch, pitchOf } from './grade.ts';

describe('grade', () => {
  test('a vehicle tilts nose up climbing, nose down going down, level on the flat', () => {
    expect(measuredPitch(2, 0, 0.2, 0)).toBeCloseTo(Math.atan(0.1));
    expect(measuredPitch(0, -2, -0.2, -Math.PI / 2)).toBeCloseTo(-Math.atan(0.1));
    expect(measuredPitch(2, 0, 0, 0)).toBe(0);
  });

  test('reversing uphill still tilts nose down', () => {
    // Backing up 2 m and climbing 0.2: the road rises behind it.
    expect(measuredPitch(-2, 0, 0.2, 0)).toBeCloseTo(-Math.atan(0.1));
  });

  test('waits until it has gone far enough along, starts over after moving sideways', () => {
    expect(measuredPitch(GRADE_BASE / 2, 0, 1, 0)).toBeUndefined();
    expect(measuredPitch(0, 4 * GRADE_BASE, 1, 0)).toBeNaN();
  });

  test('a jump in height (onto a bridge) is not a road', () => {
    expect(pitchOf(10, 1)).toBeLessThan(0.31);
    expect(pitchOf(-10, 1)).toBeGreaterThan(-0.31);
  });
});
