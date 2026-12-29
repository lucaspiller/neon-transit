// yarn bench [--seed N] [--population N] [--hours N]
// A fresh city at full population, run from midnight with an hourly line,
// checked against what 4x needs.
import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { buildRouteTable, Simulation } from '@neon-transit/sim';
import { parseInteger, runMain, withUsage } from './common.ts';
import { printRows, runTimed, summaryRows, TICKS_PER_SECOND_AT_4X } from './sim-report.ts';

const USAGE = 'yarn bench [--seed N] [--population N] [--hours N]';

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seed: { type: 'string', default: '7' },
        population: { type: 'string', default: '25000' },
        hours: { type: 'string', default: '24' },
      },
    }),
  );
  const seed = parseInteger('seed', values.seed, 0, 0xffffffff);
  const population = parseInteger('population', values.population, 0, 100_000);
  const hours = parseInteger('hours', values.hours, 1, 24 * 7);

  let began = performance.now();
  const city = generateCity(seed);
  const generateMs = performance.now() - began;
  began = performance.now();
  const sim = new Simulation(city, undefined, { population });
  const initMs = performance.now() - began;
  began = performance.now();
  buildRouteTable(sim.network, sim.walkTrees(), sim.zones, sim.currentRouteInputs);
  const routeMs = performance.now() - began;

  const start = { ...sim.statistics };
  const timing = runTimed(sim, hours * TICKS_PER_HOUR, 1);
  const verdict = timing.slowestTicksPerSecond >= TICKS_PER_SECOND_AT_4X ? 'ok' : 'TOO SLOW';
  printRows([
    ['seed', String(seed)],
    ['zones / nodes', `${String(sim.zones.count)} / ${String(sim.network.nodeCount)}`],
    ['generate ms', generateMs.toFixed(0)],
    ['init ms', initMs.toFixed(0)],
    ['route build ms', routeMs.toFixed(0)],
    ...summaryRows(sim, 0, start, timing),
    ['worst tick ms', timing.worstTickMs.toFixed(0)],
    [
      'slowest hour',
      `${timing.slowestTicksPerSecond.toFixed(0)} ticks/s (4x needs ${String(TICKS_PER_SECOND_AT_4X)}: ${verdict})`,
    ],
  ]);
  await Promise.resolve();
});
