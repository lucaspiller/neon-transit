import { formatClock, TICKS_PER_HOUR, TICKS_PER_SECOND } from '@neon-transit/core';
import type { SimStats, Simulation } from '@neon-transit/sim';
import { formatTable } from './common.ts';

/** Ticks a second the sim must sustain at 4x. */
export const TICKS_PER_SECOND_AT_4X = 4 * TICKS_PER_SECOND;

export interface RunTiming {
  readonly wallMs: number;
  /** The slowest game hour's ticks a second (Infinity for a run shorter than an hour). */
  readonly slowestTicksPerSecond: number;
  /** The slowest single tick: route rebuilds land here. */
  readonly worstTickMs: number;
}

/**
 * Runs to `endTick`, timing every tick. With `everyHours` > 0, prints a
 * line of who's moving and how jammed the roads are at each step.
 */
export function runTimed(sim: Simulation, endTick: number, everyHours: number): RunTiming {
  const every = Math.max(1, Math.round(everyHours * TICKS_PER_HOUR));
  const header = ['clock', 'walking', 'driving', 'stuck', 'congestion', 'ticks/s'];
  if (everyHours > 0) {
    process.stdout.write(`${header.join('\t')}\n`);
  }
  let wallMs = 0;
  let worstTickMs = 0;
  let slowest = Infinity;
  let stretchMs = 0;
  let stretchTicks = 0;
  let lastRate = 0;
  while (sim.tick < endTick) {
    const began = performance.now();
    sim.step();
    const ms = performance.now() - began;
    wallMs += ms;
    stretchMs += ms;
    stretchTicks++;
    worstTickMs = Math.max(worstTickMs, ms);
    if (stretchTicks >= TICKS_PER_HOUR) {
      lastRate = (stretchTicks / stretchMs) * 1000;
      slowest = Math.min(slowest, lastRate);
      stretchMs = 0;
      stretchTicks = 0;
    }
    if (everyHours > 0 && (sim.tick % every === 0 || sim.tick === endTick)) {
      const c = sim.counts();
      const line = [
        formatClock(sim.tick),
        String(c.walking),
        String(c.driving),
        String(c.stuck),
        sim.congestion().toFixed(2),
        lastRate > 0 ? lastRate.toFixed(0) : '-',
      ];
      process.stdout.write(`${line.join('\t')}\n`);
    }
  }
  return { wallMs, slowestTicksPerSecond: slowest, worstTickMs };
}

/** What happened between `start` and now, as table rows. */
export function summaryRows(
  sim: Simulation,
  startTick: number,
  start: Readonly<SimStats>,
  timing: RunTiming,
): [string, string][] {
  const end = sim.statistics;
  const ticks = sim.tick - startTick;
  const days = ticks / (24 * TICKS_PER_HOUR);
  const trips = end.tripsStarted - start.tripsStarted;
  const walk = end.walkTrips - start.walkTrips;
  const drive = end.driveTrips - start.driveTrips;
  const done = end.tripsDone - start.tripsDone;
  const journey = done > 0 ? (end.journeyTicks - start.journeyTicks) / done : 0;
  const share = (n: number, of: number): string =>
    of > 0 ? `${((100 * n) / of).toFixed(0)}%` : '-';
  const c = sim.counts();
  return [
    ['start', formatClock(startTick)],
    ['end', formatClock(sim.tick)],
    ['citizens', String(sim.population)],
    ['trips', String(trips)],
    [
      'per citizen/day',
      days > 0 && sim.population > 0 ? (trips / sim.population / days).toFixed(2) : '-',
    ],
    ['walk / drive', `${share(walk, trips)} / ${share(drive, trips)}`],
    [
      'mean journey',
      `${(journey / TICKS_PER_HOUR).toFixed(1)} game h (${(journey / TICKS_PER_SECOND).toFixed(0)} real s)`,
    ],
    [
      'gave up in a jam',
      `${String(end.gaveUp - start.gaveUp)} (${share(end.gaveUp - start.gaveUp, drive)} of drives)`,
    ],
    [
      'cars in / out',
      `${String(end.carsSpawned - start.carsSpawned)} / ${String(end.carsDespawned - start.carsDespawned)}`,
    ],
    [
      'moving now',
      `${String(c.walking)} walking, ${String(c.driving)} driving (${String(c.stuck)} stuck)`,
    ],
    ['congestion', sim.congestion().toFixed(2)],
    ['route builds', String(end.routeBuilds - start.routeBuilds)],
    ['commands', String(end.commandsApplied - start.commandsApplied)],
    ['hash', sim.hash()],
    ['wall ms', timing.wallMs.toFixed(0)],
    ['ticks/s', timing.wallMs > 0 ? ((ticks / timing.wallMs) * 1000).toFixed(0) : '-'],
  ];
}

export function printRows(rows: readonly (readonly [string, string])[]): void {
  process.stdout.write(`${formatTable(rows)}\n`);
}
