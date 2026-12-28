// yarn determinism <save> [--hours N]
// The same save run to the same tick must hash the same in Node and in the
// browser's worker, or no test or screenshot can be trusted.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { formatClock, TICKS_PER_HOUR } from '@neon-transit/core';
import { decodeSave, Simulation } from '@neon-transit/sim';
import { displayPath, oneLine, resolveFromCaller } from './args.ts';
import { withGamePage } from './harness.ts';

const USAGE = 'usage: yarn determinism <save> [--hours N]';

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { hours: { type: 'string', default: '6' } },
  });
  const [saveArg] = positionals;
  const hours = Number(values.hours);
  if (saveArg === undefined || positionals.length > 1) {
    throw new Error(USAGE);
  }
  if (!Number.isFinite(hours) || hours < 0) {
    throw new Error(`Bad --hours "${values.hours}"`);
  }
  const savePath = resolveFromCaller(saveArg);
  const saveText = await readFile(savePath, 'utf8').catch(() => {
    throw new Error(`Can't read save ${displayPath(savePath)}`);
  });

  let nodeMs = performance.now();
  let save;
  try {
    save = decodeSave(saveText);
  } catch (error) {
    throw new Error(`Bad save ${displayPath(savePath)}: ${oneLine(error)}`, { cause: error });
  }
  const sim = new Simulation(save.city, save.sim);
  const start = sim.tick;
  const target = start + Math.round(hours * TICKS_PER_HOUR);
  sim.runUntil(target);
  const nodeHash = sim.hash();
  nodeMs = performance.now() - nodeMs;

  let browserMs = performance.now();
  const browser = await withGamePage(
    { saveText, params: { tick: String(target) }, width: 800, height: 600 },
    async (game) => ({ tick: game.state.tick, hash: await game.hash() }),
  );
  browserMs = performance.now() - browserMs;

  const pass = browser.tick === target && browser.hash === nodeHash;
  const lines = [
    `save     ${displayPath(savePath)}`,
    `from     tick ${String(start)} (${formatClock(start)})`,
    `to       tick ${String(target)} (${formatClock(target)})`,
    `node     ${nodeHash}  ${String(Math.round(nodeMs))} ms`,
    `browser  ${browser.hash}  ${String(Math.round(browserMs))} ms`,
    browser.tick === target
      ? pass
        ? 'PASS'
        : 'FAIL hashes differ'
      : `FAIL browser stopped at tick ${String(browser.tick)}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  if (!pass) {
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`determinism: ${oneLine(error)}\n`);
  process.exit(1);
});
