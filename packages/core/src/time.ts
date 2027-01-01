/**
 * The simulation clock. A game day lasts 45 real minutes at 1x, and the
 * simulation steps at a fixed rate in real seconds.
 */
export const TICKS_PER_SECOND = 20;
export const SECONDS_PER_TICK = 1 / TICKS_PER_SECOND;
export const REAL_SECONDS_PER_DAY = 45 * 60;
export const TICKS_PER_DAY = REAL_SECONDS_PER_DAY * TICKS_PER_SECOND;
export const TICKS_PER_HOUR = TICKS_PER_DAY / 24;
/** Game seconds that pass in one real second at 1x: 32. */
export const GAME_SECONDS_PER_SECOND = (24 * 60 * 60) / REAL_SECONDS_PER_DAY;

/** Real seconds that a number of game minutes take. */
export function gameMinutes(minutes: number): number {
  return (minutes * 60) / GAME_SECONDS_PER_SECOND;
}

/** A span of real seconds as game time, to the minute: "10 min", "1 h 30 min", "3 h". */
export function formatGameDuration(realSeconds: number): string {
  if (!Number.isFinite(realSeconds)) {
    return '–';
  }
  const minutes = Math.round((realSeconds * GAME_SECONDS_PER_SECOND) / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) {
    return `${String(m)} min`;
  }
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`;
}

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

/**
 * The day and night, game hours: a short late-autumn day with long twilights. Night until dawn
 * starts, then light till day; dusk from the afternoon into night. The game opens at 04:00 in
 * the dark, the morning rush comes in with the dawn, and the evening rush goes home under the
 * lamps.
 */
export const DAWN_FROM = 6;
export const DAY_FROM = 9;
export const DUSK_FROM = 15;
export const NIGHT_FROM = 18;

/**
 * 0 night to 1 day for a tick, dusk and dawn between: straight across each twilight. The view
 * turns this into a light level that falls by the same factor each step, so a straight ramp here
 * reads as a steady fall of light.
 */
export function daylightAt(tick: number): number {
  const hour = (((tick % TICKS_PER_DAY) + TICKS_PER_DAY) % TICKS_PER_DAY) / TICKS_PER_HOUR;
  if (hour < DAWN_FROM || hour >= NIGHT_FROM) {
    return 0;
  }
  if (hour < DAY_FROM) {
    return (hour - DAWN_FROM) / (DAY_FROM - DAWN_FROM);
  }
  if (hour < DUSK_FROM) {
    return 1;
  }
  return (NIGHT_FROM - hour) / (NIGHT_FROM - DUSK_FROM);
}
