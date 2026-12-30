// yarn ridership [--seed N | --map NAME] [--line] [--hour H] [--population N] [--headway MIN] [--spacing M] [--buses N] [--tram] [--trams N]
// Tuning transit: runs the morning, optionally with a bus line on the
// busiest commute corridor (on a test map: along the map), and prints how
// trips went by straight-line distance, cars on the road and stuck by hour,
// boardings, and people who gave up at a stop.
import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { formatTimeOfDay, TICKS_PER_HOUR } from '@neon-transit/core';
import type { TripRecord } from '@neon-transit/sim';
import {
  busiestCommute,
  corridorLine,
  corridorTram,
  isTestMap,
  mapEnds,
  Simulation,
  TEST_MAPS,
  testMapOptions,
  TripLog,
  TripWay,
} from '@neon-transit/sim';
import { parseInteger, runMain, withUsage } from './common.ts';

const USAGE =
  'yarn ridership [--seed N | --map NAME] [--line] [--hour H] [--population N] [--headway MIN] [--spacing M] [--buses N] [--tram] [--trams N]';
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/** When the line goes in and the counting starts. */
const FROM_HOUR = 5;
/** Straight-line distance bands, metres. */
const BANDS = [0, 300, 600, 1000, 1500, 2200, Infinity];

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seed: { type: 'string', default: '42' },
        map: { type: 'string' },
        line: { type: 'boolean', default: false },
        hour: { type: 'string', default: '10' },
        population: { type: 'string' },
        headway: { type: 'string', default: '10' },
        spacing: { type: 'string', default: '350' },
        buses: { type: 'string', default: '40' },
        tram: { type: 'boolean', default: false },
        trams: { type: 'string', default: '20' },
      },
    }),
  );
  const map = values.map;
  if (map !== undefined && !isTestMap(map)) {
    throw new Error(`--map must be one of ${Object.keys(TEST_MAPS).join(', ')}`);
  }
  const population =
    values.population === undefined
      ? undefined
      : parseInteger('population', values.population, 0, 100_000);
  const hour = Number(values.hour);
  if (!(hour > FROM_HOUR && hour <= 24)) {
    throw new Error(`--hour must be after ${String(FROM_HOUR)} and at most 24`);
  }
  const seed = parseInteger('seed', values.seed, 0, 0xffffffff);
  const sim =
    map === undefined
      ? new Simulation(generateCity(seed), undefined, { population: population ?? 20_000 })
      : new Simulation(TEST_MAPS[map](), undefined, testMapOptions(population, map));
  say(
    `${map === undefined ? `seed ${String(seed)}` : `${map} map`}, ${String(sim.population)} people`,
  );
  const log = new TripLog(sim);
  log.runUntil(Math.round(FROM_HOUR * TICKS_PER_HOUR));

  let busStops = 0;
  if (values.line) {
    const { west, east } = mapEnds(sim);
    const ends = map === undefined ? busiestCommute(sim) : { from: west, to: east, commuters: -1 };
    const commands = corridorLine(sim, ends.from, ends.to, {
      spacing: Number(values.spacing),
      headway: Number(values.headway),
      buses: parseInteger('buses', values.buses, 1, 1000),
    });
    commands.forEach((command, i) => {
      sim.enqueue({ tick: sim.tick + 1 + i, command });
    });
    busStops = commands.filter((c) => c.type === 'placeStop').length;
    const stops = busStops / 2;
    const a = sim.zones.centre(ends.from);
    const b = sim.zones.centre(ends.to);
    const between = ends.commuters >= 0 ? `, ${String(ends.commuters)} commuters between them` : '';
    say(
      `line: zone ${String(ends.from)} (${xy(a)}) to zone ${String(ends.to)} (${xy(b)})${between}, ` +
        `${String(stops)} stops each way, every ${values.headway} game min, ${values.buses} buses`,
    );
  }
  if (values.tram) {
    if (map !== 'corridor') {
      throw new Error('--tram is laid for the corridor map only');
    }
    const before = values.line ? { stops: busStops, depots: 1, lines: 1 } : { stops: 0, depots: 0, lines: 0 };
    const commands = corridorTram(sim, {
      headway: Number(values.headway),
      trams: parseInteger('trams', values.trams, 1, 1000),
      spacing: Number(values.spacing),
      after: before,
    });
    const from = sim.tick + 100;
    commands.forEach((command, i) => {
      sim.enqueue({ tick: from + i, command });
    });
    const stops = commands.filter((c) => c.type === 'placeStop').length / 2;
    say(`tram: along the boulevard, ${String(stops)} stops each way, every ${values.headway} game min, ${values.trams} trams`);
  }

  log.runUntil(sim.tick + 200);
  for (const n of sim.output().notices) say(`notice: ${JSON.stringify(n)}`);
  say('');
  say('hour   driving  stuck  walking  waiting  riding   trips  boardings  bus trips  gave up');
  let last = { trips: log.trips.length, ...sim.transit.economy().stats };
  for (let h = FROM_HOUR + 1; h <= Math.ceil(hour); h++) {
    log.runUntil(Math.round(Math.min(h, hour) * TICKS_PER_HOUR));
    const c = sim.counts();
    const now = { trips: log.trips.length, ...sim.transit.economy().stats };
    say(
      [
        formatTimeOfDay(sim.tick).padEnd(5),
        pad(c.driving, 9),
        pad(c.stuck, 6),
        pad(c.walking, 8),
        pad(c.waiting, 8),
        pad(c.riding, 7),
        pad(now.trips - last.trips, 7),
        pad(now.boardings - last.boardings, 10),
        pad(now.busTrips - last.busTrips, 10),
        pad(now.stranded - last.stranded, 8),
      ].join(' '),
    );
    last = now;
  }

  const trips = log.trips.filter((t) => t.start >= FROM_HOUR * TICKS_PER_HOUR);
  say('');
  say(
    `how trips went, set off ${formatTimeOfDay(FROM_HOUR * TICKS_PER_HOUR)} to ${formatTimeOfDay(sim.tick)}, by straight-line distance`,
  );
  say('distance        trips   walk    car    bus  bus, walked');
  for (let i = 0; i + 1 < BANDS.length; i++) {
    const lo = BANDS[i] ?? 0;
    const hi = BANDS[i + 1] ?? Infinity;
    const band = trips.filter((t) => t.distance >= lo && t.distance < hi);
    say(shareRow(`${String(lo)}${hi === Infinity ? '+ m' : `-${String(hi)} m`}`, band));
  }
  say(shareRow('all', trips));
  if (values.line || values.tram) {
    say(
      shareRow(
        'with a transit way',
        trips.filter((t) => t.served),
      ),
    );
  }
  const stats = sim.transit.economy().stats;
  say('');
  say(
    `since the start: ${String(stats.boardings)} boardings, ${String(stats.busTrips)} bus trips, ` +
      `${String(stats.stranded)} gave up at a stop`,
  );
  await Promise.resolve();
});

function pad(n: number, width: number): string {
  return String(n).padStart(width);
}

function xy(p: { x: number; y: number }): string {
  return `${String(Math.round(p.x))}, ${String(Math.round(p.y))}`;
}

/** A row of shares of each way for some trips. */
function shareRow(name: string, trips: readonly TripRecord[]): string {
  const count = (way: TripWay): string => {
    const n = trips.filter((t) => t.way === way).length;
    return trips.length > 0 ? `${((100 * n) / trips.length).toFixed(0)}%` : '-';
  };
  return [
    name.padEnd(14),
    pad(trips.length, 7),
    count(TripWay.walk).padStart(6),
    count(TripWay.drive).padStart(6),
    count(TripWay.bus).padStart(6),
    count(TripWay.busWalked).padStart(12),
  ].join(' ');
}
