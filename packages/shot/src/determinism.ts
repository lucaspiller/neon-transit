// yarn determinism <save> [--hours N]
// The same save run to the same tick must hash the same in Node and in the
// browser's worker, or no test or screenshot can be trusted. So must the city
// generated from the save's seed, as the game makes a new one.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { formatClock, hashCity, TICKS_PER_HOUR } from '@neon-transit/core';
import { decodeSave, Simulation } from '@neon-transit/sim';
import { displayPath, oneLine, REPO_ROOT, resolveFromCaller } from './args.ts';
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
  const seed = save.city.seed;
  const nodeCity = hashCity(generateCity(seed));

  let browserMs = performance.now();
  const browser = await withGamePage(
    { saveText, params: { tick: String(target) }, width: 800, height: 600 },
    async (game) => ({
      tick: game.state.tick,
      hash: await game.hash(),
      // Through the page's dev server, as the worker loads them.
      city: await game.page.evaluate<string, readonly [string, number]>(
        async ([root, s]) => {
          const citygen = (await import(`/@fs${root}packages/citygen/src/generate.ts`)) as {
            generateCity: typeof generateCity;
          };
          const core = (await import(`/@fs${root}packages/core/src/index.ts`)) as {
            hashCity: typeof hashCity;
          };
          return core.hashCity(citygen.generateCity(s));
        },
        [REPO_ROOT, seed],
      ),
    }),
  );
  browserMs = performance.now() - browserMs;

  const pass = browser.tick === target && browser.hash === nodeHash && browser.city === nodeCity;
  const lines = [
    `save     ${displayPath(savePath)}`,
    `from     tick ${String(start)} (${formatClock(start)})`,
    `to       tick ${String(target)} (${formatClock(target)})`,
    `node     ${nodeHash}  ${String(Math.round(nodeMs))} ms`,
    `browser  ${browser.hash}  ${String(Math.round(browserMs))} ms`,
    `city     seed ${String(seed)}: node ${nodeCity}, browser ${browser.city}`,
    browser.tick === target
      ? pass
        ? 'PASS'
        : browser.hash === nodeHash
          ? 'FAIL cities differ'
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
