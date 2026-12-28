/**
 * The simulation clock. A game day lasts 45 real minutes at 1x, and the
 * simulation steps at a fixed rate in real seconds.
 */
export const TICKS_PER_SECOND = 20;
export const SECONDS_PER_TICK = 1 / TICKS_PER_SECOND;
export const REAL_SECONDS_PER_DAY = 45 * 60;
export const TICKS_PER_DAY = REAL_SECONDS_PER_DAY * TICKS_PER_SECOND;
export const TICKS_PER_HOUR = TICKS_PER_DAY / 24;

/** "Day 1 08:00" for a tick counted from midnight of day 1. */
export function formatClock(tick: number): string {
  const day = Math.floor(tick / TICKS_PER_DAY) + 1;
  return `Day ${String(day)} ${formatTimeOfDay(tick)}`;
}

/** "08:00" for a tick. */
export function formatTimeOfDay(tick: number): string {
  // Multiply before dividing: ticks per minute is 8.33..., and dividing by it first rounds 08:00 down to 07:59.
  const minutes = Math.floor(((tick % TICKS_PER_DAY) * 60) / TICKS_PER_HOUR);
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Ticks after midnight for "HH:MM", or undefined if it doesn't parse. */
export function parseTimeOfDay(text: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    return undefined;
  }
  // The first tick that falls in that minute.
  return Math.ceil(((hours * 60 + minutes) * TICKS_PER_HOUR) / 60);
}

/** The first tick at or after `fromTick` that falls on the given time of day. */
export function nextTickAtTimeOfDay(fromTick: number, timeOfDay: number): number {
  const dayStart = fromTick - (fromTick % TICKS_PER_DAY);
  const candidate = dayStart + timeOfDay;
  return candidate >= fromTick ? candidate : candidate + TICKS_PER_DAY;
}
