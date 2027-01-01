import { expect, test } from 'vitest';
import {
  daylightAt,
  formatClock,
  formatTimeOfDay,
  nextTickAtTimeOfDay,
  parseTimeOfDay,
  TICKS_PER_DAY,
} from './time.ts';

test('every minute of the day round-trips through parse and format', () => {
  for (let minute = 0; minute < 24 * 60; minute++) {
    const text = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    expect(formatTimeOfDay(parseTimeOfDay(text) ?? -1)).toBe(text);
  }
});

test('clock and next time of day', () => {
  expect(formatClock(TICKS_PER_DAY + TICKS_PER_DAY / 3)).toBe('Day 2 08:00');
  expect(parseTimeOfDay('24:00')).toBeUndefined();
  const eight = parseTimeOfDay('08:00') ?? 0;
  expect(nextTickAtTimeOfDay(eight, eight)).toBe(eight);
  expect(nextTickAtTimeOfDay(eight + 1, eight)).toBe(TICKS_PER_DAY + eight);
});

test('night till 06:00, day 09:00 to 15:00, night from 18:00, straight between', () => {
  const at = (text: string, day = 0): number =>
    daylightAt(day * TICKS_PER_DAY + (parseTimeOfDay(text) ?? -1));
  expect(at('04:00')).toBe(0);
  expect(at('06:00')).toBeCloseTo(0, 3);
  expect(at('07:30')).toBeCloseTo(0.5, 3);
  expect(at('09:00')).toBeCloseTo(1, 3);
  expect(at('12:00')).toBe(1);
  expect(at('16:30')).toBeCloseTo(0.5, 3);
  expect(at('18:00')).toBe(0);
  expect(at('23:59', 2)).toBe(0);
  expect(at('07:30', 3)).toBeCloseTo(0.5, 3);
});
