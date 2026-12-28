import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { formatClock, nextTickAtTimeOfDay, parseTimeOfDay } from '@neon-transit/core';
import { Simulation, tuning } from '@neon-transit/sim';
import {
  formatTable,
  parseInteger,
  resolveUserPath,
  runMain,
  UserError,
  withUsage,
  writeSave,
} from './common.ts';

const USAGE = 'yarn new-save <out.json> [--seed N] [--population N] [--time HH:MM]';

runMain(async (args) => {
  const { values, positionals } = withUsage(USAGE, () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        seed: { type: 'string', default: '42' },
        population: { type: 'string', default: String(tuning.DEFAULT_POPULATION) },
        time: { type: 'string', default: '06:00' },
      },
    }),
  );
  const [out, ...extra] = positionals;
  if (out === undefined || extra.length > 0) {
    throw new UserError(`expected exactly one output path\nusage: ${USAGE}`);
  }
  const seed = parseInteger('seed', values.seed, 0, 0xffffffff);
  const population = parseInteger('population', values.population, 0, 100_000);
  const timeOfDay = parseTimeOfDay(values.time);
  if (timeOfDay === undefined) {
    throw new UserError(`--time must be HH:MM, got "${values.time}"`);
  }

  const city = generateCity(seed);
  const sim = new Simulation(city, undefined, { population });
  sim.runUntil(nextTickAtTimeOfDay(0, timeOfDay));

  const path = resolveUserPath(out);
  const bytes = await writeSave(path, { city, sim: sim.snapshot() });
  const counts = sim.counts();
  process.stdout.write(
    `${formatTable([
      ['save', path],
      ['seed', String(seed)],
      ['clock', formatClock(sim.tick)],
      ['citizens', String(sim.population)],
      ['moving', `${String(counts.walking)} walking, ${String(counts.driving)} driving`],
      ['hash', sim.hash()],
      ['bytes', String(bytes)],
    ])}\n`,
  );
});
