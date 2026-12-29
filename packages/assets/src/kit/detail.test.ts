import { expect, test } from 'vitest';
import {
  atDetail,
  PIXELS_PER_METRE_AT_1M,
  shows,
  showsGlow,
  sides,
  visibleUntil,
} from './detail.ts';

test('a 4K screen at 45 degrees gives about 2600 px per metre at 1 m, so 4 px reach 650 x size', () => {
  expect(PIXELS_PER_METRE_AT_1M).toBeCloseTo(2607, 0);
  expect(visibleUntil(1)).toBeCloseTo(652, 0);
});

test('each level keeps parts down to the size that covers 4 px where it starts', () => {
  expect(atDetail('full', () => shows(0.001))).toBe(true);
  expect(atDetail('medium', () => [shows(0.16), shows(0.14)])).toEqual([true, false]);
  expect(atDetail('low', () => [shows(0.62), shows(0.6)])).toEqual([true, false]);
  expect(atDetail('lowest', () => [shows(1.85), shows(1.8)])).toEqual([true, false]);
  // Bloom spreads a lit part, so it stays longer than an unlit one of its size.
  expect(atDetail('lowest', () => [shows(1), showsGlow(1, 1)])).toEqual([false, true]);
});

test('round shapes get as many sides as their bulge shows, at least 4', () => {
  expect(atDetail('full', () => sides(12, 0.1))).toBe(12);
  expect(atDetail('medium', () => sides(12, 1))).toBe(6);
  expect(atDetail('lowest', () => sides(12, 1))).toBe(4);
  expect(atDetail('lowest', () => sides(16, 20))).toBeGreaterThan(4);
});
