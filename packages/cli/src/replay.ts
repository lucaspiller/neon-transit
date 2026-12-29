import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { formatClock, formatGameDuration, TICKS_PER_HOUR } from '@neon-transit/core';
import type { SimStats, Simulation as Sim, TransitStats } from '@neon-transit/sim';
import { Simulation } from '@neon-transit/sim';
import {
  formatTable,
  parseInteger,
  resolveUserPath,
  runMain,
  UserError,
  withUsage,
  writeSave,
} from './common.ts';
import { readRecipe } from './fixture-recipes.ts';

const USAGE = 'yarn replay <recipe> [--days N] [--every H] [--out <save>]';

/**
 * Plays a fixture recipe's commands from midnight for days, ignoring its
 * hours, and prints a row per stretch: how people got about, how the buses
 * did, and the money. For checking the loop holds up past the first rush.
 */
runMain(async (args) => {
  const { values, positionals } = withUsage(USAGE, () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        days: { type: 'string', default: '1' },
        every: { type: 'string', default: '24' },
        out: { type: 'string' },
      },
    }),
  );
  const [name, ...extra] = positionals;
  if (name === undefined || extra.length > 0) {
    throw new UserError(`expected exactly one recipe name (in saves/fixtures)\nusage: ${USAGE}`);
  }
  const days = parseInteger('days', values.days, 1, 365);
  const every = parseInteger('every', values.every, 1, 24 * 365);
  const recipe = await readRecipe(name);
  const began = performance.now();
  const city = generateCity(recipe.seed);
  const sim = new Simulation(city, undefined, { population: recipe.population });
  for (const command of recipe.commands) {
    sim.enqueue(command);
  }

  const header = [
    'until',
    'trips',
    'walk',
    'drive',
    'bus',
    'boarded',
    'stranded',
    'fares',
    'running',
    'empty',
    'serviced',
    'cond',
    'money',
    'riding',
    'ms',
  ];
  process.stdout.write(`${columns(header)}\n`);
  let lastSim = { ...sim.statistics };
  let lastBus = { ...sim.transit.economy().stats };
  let lastMs = performance.now();
  const end = days * 24 * TICKS_PER_HOUR;
  const step = every * TICKS_PER_HOUR;
  while (sim.tick < end) {
    sim.runUntil(Math.min(sim.tick + step, end));
    const now = { ...sim.statistics };
    const bus = { ...sim.transit.economy().stats };
    const cells = row(sim, now, lastSim, bus, lastBus, performance.now() - lastMs);
    process.stdout.write(`${columns(cells)}\n`);
    lastSim = now;
    lastBus = bus;
    lastMs = performance.now();
  }
  process.stdout.write('\n');

  const { lines } = sim.transit.transitView();
  const summary: [string, string][] = [
    ['recipe', `${name} (seed ${String(recipe.seed)}, ${String(recipe.population)} citizens)`],
    ['clock', formatClock(sim.tick)],
    ...lines.map((l): [string, string] => [
      `line ${String(l.id + 1)}`,
      `${String(l.stops.length)} stops, has ${String(l.buses)} of ${String(l.needs)} buses, fare ${String(l.fare)}, every ${formatGameDuration(l.headway)}, round ${formatGameDuration(l.roundTrip)}`,
    ]),
    ...sim.transit
      .transitView()
      .depots.map((d): [string, string] => [
        `depot ${String(d.id + 1)}`,
        `${String(d.buses)} buses, ${String(d.inDepot)} in, ${String(d.spares)} spare, ${String(d.spaces)} spaces`,
      ]),
    ['hash', sim.hash()],
    ['wall', `${String(Math.round(performance.now() - began))} ms`],
  ];
  if (values.out !== undefined) {
    const path = resolveUserPath(values.out);
    const bytes = await writeSave(path, { city, sim: sim.snapshot() });
    summary.push(['saved', `${path} (${String(bytes)} bytes)`]);
  }
  process.stdout.write(`${formatTable(summary)}\n`);
});

function row(
  sim: Sim,
  now: Readonly<SimStats>,
  last: Readonly<SimStats>,
  bus: Readonly<TransitStats>,
  lastBus: Readonly<TransitStats>,
  ms: number,
): string[] {
  const trips = now.tripsStarted - last.tripsStarted;
  const share = (n: number): string => (trips > 0 ? `${((100 * n) / trips).toFixed(0)}%` : '-');
  const busTrips = bus.busTrips - lastBus.busTrips;
  return [
    formatClock(sim.tick),
    String(trips),
    share(now.walkTrips - last.walkTrips),
    share(now.driveTrips - last.driveTrips),
    share(busTrips),
    String(bus.boardings - lastBus.boardings),
    String(bus.stranded - lastBus.stranded),
    (bus.fareIncome - lastBus.fareIncome).toFixed(0),
    (bus.runningCosts - lastBus.runningCosts).toFixed(0),
    `${((bus.emptySeconds - lastBus.emptySeconds) / 60).toFixed(0)}m`,
    String(bus.serviced - lastBus.serviced),
    `${(100 * sim.transit.meanCondition()).toFixed(0)}%`,
    sim.transit.economy().money.toFixed(0),
    String(sim.counts().riding),
    ms.toFixed(0),
  ];
}

/** Cells right-aligned in columns wide enough for a day's numbers. */
function columns(cells: readonly string[]): string {
  return cells.map((cell, c) => cell.padStart(c === 0 ? 11 : 8)).join(' ');
}
