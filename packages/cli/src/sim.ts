import { parseArgs } from 'node:util';
import { formatClock, TICKS_PER_HOUR } from '@neon-transit/core';
import { Simulation } from '@neon-transit/sim';
import {
  formatTable,
  parseInteger,
  readSave,
  resolveUserPath,
  runMain,
  UserError,
  withUsage,
  writeSave,
} from './common.ts';

const USAGE = 'yarn sim <save> [--hours N] [--out <save>]';

runMain(async (args) => {
  const { values, positionals } = withUsage(USAGE, () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        hours: { type: 'string', default: '6' },
        out: { type: 'string' },
      },
    }),
  );
  const [input, ...extra] = positionals;
  if (input === undefined || extra.length > 0) {
    throw new UserError(`expected exactly one save path\nusage: ${USAGE}`);
  }
  const hours = parseInteger('hours', values.hours, 0, 24 * 365);

  const save = await readSave(resolveUserPath(input));
  const sim = new Simulation(save.city, save.sim);
  const startTick = sim.tick;
  const start = { ...sim.statistics };
  const began = performance.now();
  sim.runUntil(startTick + hours * TICKS_PER_HOUR);
  const wallMs = performance.now() - began;
  const ticks = sim.tick - startTick;
  const end = sim.statistics;

  // Ridership, mode share, journey time, income and stranded passengers join this table
  // as G2/G3 add citizens and buses.
  const rows: [string, string][] = [
    ['start', formatClock(startTick)],
    ['end', formatClock(sim.tick)],
    ['ticks', String(ticks)],
    ['probes', String(sim.probeCount)],
    ['probe km', ((end.distance - start.distance) / 1000).toFixed(1)],
    ['commands', String(end.commandsApplied - start.commandsApplied)],
    ['hash', sim.hash()],
    ['wall ms', wallMs.toFixed(0)],
    ['ticks/s', wallMs > 0 ? ((ticks / wallMs) * 1000).toFixed(0) : '-'],
  ];
  if (values.out !== undefined) {
    const path = resolveUserPath(values.out);
    const bytes = await writeSave(path, { city: save.city, sim: sim.snapshot() });
    rows.push(['saved', `${path} (${String(bytes)} bytes)`]);
  }
  process.stdout.write(`${formatTable(rows)}\n`);
});
