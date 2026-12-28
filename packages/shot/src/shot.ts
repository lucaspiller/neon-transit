// yarn shot map <save> [--time HH:MM] [--tick N] [--out <png>] [--size WxH]
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { parseTimeOfDay } from '@neon-transit/core';
import {
  defaultShotPath,
  displayPath,
  oneLine,
  parseSize,
  parseTick,
  resolveFromCaller,
} from './args.ts';
import { withGamePage } from './harness.ts';

const USAGE = 'usage: yarn shot map <save> [--time HH:MM] [--tick N] [--out <png>] [--size WxH]';

async function main(): Promise<void> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      time: { type: 'string' },
      tick: { type: 'string' },
      out: { type: 'string' },
      size: { type: 'string', default: '1600x1200' },
    },
  });
  const [kind, saveArg] = positionals;
  if (kind !== 'map' || saveArg === undefined || positionals.length > 2) {
    throw new Error(USAGE);
  }
  const params: Record<string, string> = {};
  if (values.time !== undefined) {
    if (parseTimeOfDay(values.time) === undefined) {
      throw new Error(`Bad --time "${values.time}" (expected HH:MM)`);
    }
    params['time'] = values.time;
  }
  if (values.tick !== undefined) {
    params['tick'] = String(parseTick(values.tick));
  }
  const { width, height } = parseSize(values.size);
  const savePath = resolveFromCaller(saveArg);
  const outPath =
    values.out === undefined
      ? defaultShotPath(savePath, values.time)
      : resolveFromCaller(values.out);
  const saveText = await readFile(savePath, 'utf8').catch(() => {
    throw new Error(`Can't read save ${displayPath(savePath)}`);
  });
  await mkdir(dirname(outPath), { recursive: true });

  const { state, errors, hash } = await withGamePage(
    { saveText, params, width, height },
    async (game) => {
      await game.page.screenshot({ path: outPath });
      return { state: game.state, errors: game.errors, hash: await game.hash() };
    },
  );

  const lines = [
    `png      ${displayPath(outPath)}`,
    `size     ${String(width)}x${String(height)}`,
    `save     ${displayPath(savePath)}`,
    `clock    ${state.clock}`,
    `tick     ${String(state.tick)}`,
    `probes   ${String(state.probes)}`,
    `hash     ${hash}`,
    `backend  ${state.backend}`,
    `errors   ${String(errors.length)}`,
    ...errors.slice(0, 3).map((error) => `  ${error.split('\n')[0] ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`shot: ${oneLine(error)}\n`);
  process.exit(1);
});
