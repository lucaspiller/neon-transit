import { expect, test } from 'vitest';
import {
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
