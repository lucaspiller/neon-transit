// yarn probe [--seed N | --map NAME] [--population N] [--hour H] [--edges a,b]
// Debugging traffic: runs a city (or a test map, see TEST_MAPS in the sim)
// to an hour, then lists every car on the given streets, both directions.
import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { isTestMap, Phase, Simulation, TEST_MAP_POPULATION, TEST_MAPS } from '@neon-transit/sim';
import { parseInteger, runMain, withUsage } from './common.ts';

const USAGE = 'yarn probe [--seed N | --map NAME] [--population N] [--hour H] [--edges a,b]';

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seed: { type: 'string', default: '42' },
        map: { type: 'string' },
        population: { type: 'string' },
        hour: { type: 'string', default: '8' },
        edges: { type: 'string', default: '' },
      },
    }),
  );
  const seed = parseInteger('seed', values.seed, 0, 0xffffffff);
  const population =
    values.population === undefined
      ? undefined
      : parseInteger('population', values.population, 0, 100_000);
  const hour = Number(values.hour);
  const roads = values.edges === '' ? [] : values.edges.split(',').map(Number);
  const map = values.map;
  if (map !== undefined && !isTestMap(map)) {
    throw new Error(`--map must be one of ${Object.keys(TEST_MAPS).join(', ')}`);
  }
  const sim =
    map === undefined
      ? new Simulation(generateCity(seed), undefined, { population: population ?? 25_000 })
      : new Simulation(TEST_MAPS[map](), undefined, {
          population: population ?? TEST_MAP_POPULATION,
        });
  sim.runUntil(Math.round(hour * TICKS_PER_HOUR));
  // Internals, for debugging only.
  const ctz = (
    sim as unknown as { citizens: Record<string, ArrayLike<number>> & { count: number } }
  ).citizens;
  const field = (name: string, c: number): number => ctz[name]?.[c] ?? 0;
  for (const road of roads) {
    for (const d of [2 * road, 2 * road + 1]) {
      process.stdout.write(`\nedge ${String(d)} (road ${String(road)})\n`);
      for (let c = 0; c < ctz.count; c++) {
        if (field('edge', c) !== d || field('phase', c) !== Phase.drive) {
          continue;
        }
        process.stdout.write(
          `  car ${String(c)} along ${field('along', c).toFixed(1)} from ${String(field('from', c))} waited ${String(field('wait', c))} ticks\n`,
        );
      }
    }
  }
  await Promise.resolve();
});
