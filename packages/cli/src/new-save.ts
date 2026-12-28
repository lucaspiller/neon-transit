import { parseArgs } from 'node:util';
import { generatePlaceholderCity } from '@neon-transit/citygen';
import { formatClock, nextTickAtTimeOfDay, parseTimeOfDay } from '@neon-transit/core';
import { MAX_PROBES_PER_COMMAND, Simulation } from '@neon-transit/sim';
import {
  formatTable,
  parseInteger,
  resolveUserPath,
  runMain,
  UserError,
  withUsage,
  writeSave,
} from './common.ts';

const USAGE = 'yarn new-save <out.json> [--seed N] [--probes N] [--time HH:MM]';

runMain(async (args) => {
  const { values, positionals } = withUsage(USAGE, () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        seed: { type: 'string', default: '42' },
        probes: { type: 'string', default: '200' },
        time: { type: 'string', default: '06:00' },
      },
    }),
  );
  const [out, ...extra] = positionals;
  if (out === undefined || extra.length > 0) {
    throw new UserError(`expected exactly one output path\nusage: ${USAGE}`);
  }
  const seed = parseInteger('seed', values.seed, 0, 0xffffffff);
  const probes = parseInteger('probes', values.probes, 0, MAX_PROBES_PER_COMMAND);
  const timeOfDay = parseTimeOfDay(values.time);
  if (timeOfDay === undefined) {
    throw new UserError(`--time must be HH:MM, got "${values.time}"`);
  }

  const city = generatePlaceholderCity(seed);
  const sim = new Simulation(city);
  // Near the middle; the sim snaps to the nearest street node.
  sim.enqueue({
    tick: 0,
    command: { type: 'spawnProbes', x: city.size / 2, y: city.size / 2, count: probes },
  });
  sim.runUntil(nextTickAtTimeOfDay(0, timeOfDay));

  const path = resolveUserPath(out);
  const bytes = await writeSave(path, { city, sim: sim.snapshot() });
  process.stdout.write(
    `${formatTable([
      ['save', path],
      ['seed', String(seed)],
      ['clock', formatClock(sim.tick)],
      ['probes', String(sim.probeCount)],
      ['hash', sim.hash()],
      ['bytes', String(bytes)],
    ])}\n`,
  );
});
