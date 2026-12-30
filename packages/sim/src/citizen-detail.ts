import { TICKS_PER_DAY } from '@neon-transit/core';
import type { JourneyBreakdown } from './choice.ts';
import { journeyBreakdown } from './choice.ts';
import type { Citizens } from './citizens.ts';
import { CitizenFlag } from './citizens.ts';
import { shiftWindows } from './planner.ts';
import type { RouteTable } from './router.ts';
import type { Window } from './tuning.ts';
import type { Zones } from './zones.ts';

/**
 * Everything the person panel shows about one citizen, read from the
 * simulation when asked (the `citizen` worker call). Lots, stops, lines and
 * buses are ids; -1 for none.
 */
export interface CitizenDetail {
  readonly citizen: number;
  /** A Phase, the trip's Mode and its CitizenFlag bits. */
  readonly phase: number;
  readonly mode: number;
  readonly flags: number;
  readonly home: number;
  /** -1 with no job. */
  readonly work: number;
  /** A Job; for industry, 0 early shift and 1 late. */
  readonly job: number;
  readonly shift: number;
  /** The lot they're at, or left from on the current trip, and the Activity there. */
  readonly lot: number;
  readonly activity: number;
  /** Where the current or next trip goes and why (an Activity), and where they go after an errand. */
  readonly dest: number;
  readonly purpose: number;
  readonly after: number;
  /** At a lot: the tick they set off on the next trip. */
  readonly departTick: number;
  /** On a trip: the tick it began. */
  readonly tripStart: number;
  /** Walking to or waiting at `stop`, for `line`; riding `bus` to `alight`. Stale outside those. */
  readonly stop: number;
  readonly line: number;
  readonly alight: number;
  readonly bus: number;
  /** Walking to a stop, not to the destination. */
  readonly toStop: boolean;
  /** Whether they can drive; if not they walk or take transit. */
  readonly drives: boolean;
  /** Their job's day: when they arrive and when they leave, game hours; null with no job. */
  readonly hours: { readonly start: Window; readonly end: Window } | null;
  /** Today's day number (from 0) and the last day each part of the day was decided. */
  readonly today: number;
  readonly errandDay: number;
  readonly nightDay: number;
  /** The current or next trip, as the route table in use prices it; null with no trip to make. */
  readonly journey: JourneyBreakdown | null;
}

/** Reads citizen `c` for the person panel; changes nothing. */
export function citizenDetail(
  ctz: Citizens,
  zones: Zones,
  routes: RouteTable,
  walkCost: number,
  c: number,
  tick: number,
): CitizenDetail {
  const lot = ctz.lot[c] ?? 0;
  const dest = ctz.dest[c] ?? 0;
  const work = ctz.work[c] ?? -1;
  const flags = ctz.flags[c] ?? 0;
  return {
    citizen: c,
    phase: ctz.phase[c] ?? 0,
    mode: ctz.mode[c] ?? 0,
    flags,
    home: ctz.home[c] ?? 0,
    work,
    job: ctz.job[c] ?? 0,
    shift: ctz.shift[c] ?? 0,
    lot,
    activity: ctz.activity[c] ?? 0,
    dest,
    purpose: ctz.purpose[c] ?? 0,
    after: ctz.after[c] ?? 0,
    departTick: ctz.wake[c] ?? 0,
    tripStart: ctz.tripStart[c] ?? 0,
    stop: ctz.stop[c] ?? -1,
    line: ctz.line[c] ?? -1,
    alight: ctz.alight[c] ?? -1,
    bus: ctz.bus[c] ?? -1,
    toStop: (flags & CitizenFlag.toStop) !== 0,
    drives: ctz.drives[c] === 1,
    hours: work < 0 ? null : shiftWindows(ctz.job[c] ?? 0, ctz.shift[c] ?? 0),
    today: Math.floor(tick / TICKS_PER_DAY),
    errandDay: ctz.errandDay[c] ?? -1,
    nightDay: ctz.nightDay[c] ?? -1,
    journey:
      lot === dest
        ? null
        : journeyBreakdown(routes, zones, lot, dest, walkCost, ctz.drives[c] === 1),
  };
}
