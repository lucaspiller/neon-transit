import { parseArgs } from 'node:util';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { Simulation } from '@neon-transit/sim';
import {
  parseInteger,
  readSave,
  resolveUserPath,
  runMain,
  UserError,
  withUsage,
  writeSave,
} from './common.ts';
import { printRows, runTimed, summaryRows } from './sim-report.ts';

const USAGE = 'yarn sim <save> [--hours N] [--every H] [--out <save>]';

runMain(async (args) => {
  const { values, positionals } = withUsage(USAGE, () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        hours: { type: 'string', default: '6' },
        every: { type: 'string', default: '0' },
        out: { type: 'string' },
      },
    }),
  );
  const [input, ...extra] = positionals;
  if (input === undefined || extra.length > 0) {
    throw new UserError(`expected exactly one save path\nusage: ${USAGE}`);
  }
  const hours = parseInteger('hours', values.hours, 0, 24 * 365);
  const every = parseInteger('every', values.every, 0, 24 * 365);

  const save = await readSave(resolveUserPath(input));
  const sim = new Simulation(save.city, save.sim);
  const startTick = sim.tick;
  const start = { ...sim.statistics };
  const timing = runTimed(sim, startTick + hours * TICKS_PER_HOUR, every);
  const rows = summaryRows(sim, startTick, start, timing);
  if (values.out !== undefined) {
    const path = resolveUserPath(values.out);
    const bytes = await writeSave(path, { city: save.city, sim: sim.snapshot() });
    rows.push(['saved', `${path} (${String(bytes)} bytes)`]);
  }
  printRows(rows);
});
