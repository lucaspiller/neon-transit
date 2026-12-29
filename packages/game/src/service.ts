import { formatGameDuration, gameMinutes } from '@neon-transit/core';
import type { Command, DepotView, LineView } from '@neon-transit/sim';
import { SERVICE_PERIOD_NAMES, targetHeadway, tuning } from '@neon-transit/sim';

const { MAX_HEADWAY, MIN_HEADWAY } = tuning;

/**
 * What the panels' buttons send: headways, home depots and the service
 * profile, worked out from what the sim last said. Pure, so it's tested
 * without a page.
 */

/** The waits a headway button steps through, game minutes. */
export const HEADWAY_LADDER_MINUTES = [10, 12, 15, 20, 30, 45, 60, 90, 120, 180, 240] as const;
/** The same, as real seconds the sim takes. */
export const HEADWAY_LADDER: readonly number[] = HEADWAY_LADDER_MINUTES.map(gameMinutes);
/** How far a profile button moves a factor; 0 is no service in that period. */
export const FACTOR_STEP = 0.25;
/** The biggest factor the profile allows. */
export const MAX_FACTOR = 6;

export type Periods = readonly [number, number, number, number];

/** A headway (real seconds) in game time, or "off" for 0 (no service). */
export function formatHeadway(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return seconds === 0 ? 'off' : '--';
  }
  return formatGameDuration(seconds);
}

/**
 * `steps` rungs up (longer waits) or down the ladder from `seconds`. A wait
 * between rungs snaps to the next rung the way it's stepped, so a button
 * never moves it the other way. Undefined past either end.
 */
export function stepLadder(seconds: number, steps: number): number | undefined {
  // Headways aren't whole seconds; a hair either side still counts as on a rung.
  const on = HEADWAY_LADDER.findIndex((r) => Math.abs(r - seconds) < 1e-6);
  let k: number;
  if (on >= 0) {
    k = on + steps;
  } else {
    // The first rung past it counts as one step.
    let above = HEADWAY_LADDER.findIndex((r) => r > seconds);
    if (above < 0) {
      above = HEADWAY_LADDER.length;
    }
    k = steps > 0 ? above + steps - 1 : above + steps;
  }
  return HEADWAY_LADDER[k];
}

/** Steps the base headway the profile stretches, keeping the line's own periods if it has them. */
export function stepBaseHeadway(line: LineView, steps: number): Command {
  const next = stepLadder(line.baseHeadway, steps) ?? line.baseHeadway;
  const headway = clamp(next, MIN_HEADWAY, MAX_HEADWAY);
  return { type: 'setLineHeadway', line: line.id, headway, periods: line.periods };
}

/**
 * Steps one of the line's own period headways. Down past the shortest
 * headway turns the period off; up from off starts it at the shortest.
 */
export function stepPeriodHeadway(line: LineView, period: number, steps: number): Command {
  const periods = [...(line.periods ?? [0, 0, 0, 0])] as [number, number, number, number];
  const now = periods[period] ?? 0;
  let next: number;
  if (now === 0) {
    next = steps > 0 ? MIN_HEADWAY : 0;
  } else {
    // Down off the bottom rung is off; up off the top stays at the top.
    next = stepLadder(now, steps) ?? (steps < 0 ? 0 : now);
  }
  periods[period] = next === 0 ? 0 : clamp(next, MIN_HEADWAY, MAX_HEADWAY);
  return { type: 'setLineHeadway', line: line.id, headway: line.baseHeadway, periods };
}

/**
 * Switches a line between following the city's profile and its own
 * periods. Going own starts from what the profile gives it now, so the
 * service doesn't change until a button is pressed.
 */
export function toggleOwnPeriods(line: LineView, profile: Periods): Command {
  if (line.periods !== null) {
    return { type: 'setLineHeadway', line: line.id, headway: line.baseHeadway, periods: null };
  }
  const own = SERVICE_PERIOD_NAMES.map((_, p) =>
    targetHeadway({ headway: line.baseHeadway, periods: null }, profile, p),
  ) as unknown as Periods;
  return { type: 'setLineHeadway', line: line.id, headway: line.baseHeadway, periods: own };
}

/** The line's home depot moved on to the next depot by id, round to the first; undefined with none to move to. */
export function nextDepot(line: LineView, depots: readonly DepotView[]): Command | undefined {
  const ids = depots.map((d) => d.id).sort((a, b) => a - b);
  const next = ids.find((id) => id > line.depot) ?? ids[0];
  return next === undefined || next === line.depot
    ? undefined
    : { type: 'setLineDepot', line: line.id, depot: next };
}

/** Steps one period's factor in the city's profile. */
export function stepProfile(profile: Periods, period: number, steps: number): Command {
  const factors = [...profile] as [number, number, number, number];
  factors[period] = clamp(
    Math.round(((factors[period] ?? 1) + steps * FACTOR_STEP) / FACTOR_STEP) * FACTOR_STEP,
    0,
    MAX_FACTOR,
  );
  return { type: 'setServiceProfile', factors };
}

/**
 * The line's buses in a sentence: what it needs and has, and whether its
 * depot is short of spares to make up the difference.
 */
export function fleetText(line: LineView, depot: DepotView | undefined): string {
  if (line.depot < 0 || depot === undefined) {
    return 'No depot: place one with the Depot tool (5)';
  }
  if (line.targetHeadway === 0) {
    return `No service now · ${String(line.buses)} out`;
  }
  const base = `Needs ${String(line.needs)}, has ${String(line.buses)}`;
  if (line.buses >= line.needs) {
    const spare = line.buses - line.needs;
    return spare > 0 ? `${base}, ${String(spare)} extra` : base;
  }
  return depot.spares > 0
    ? `${base} · ${String(depot.spares)} spare coming`
    : `${base} · short of buses: buy some at Depot ${String(depot.id + 1)}`;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}
