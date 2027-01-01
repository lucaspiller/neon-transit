// yarn shot map <save> | --seed N [--overlay O] [--view x,y,span] [--time HH:MM] [--tick N] [--out <png>] [--size WxH]
// yarn shot city <save> | --seed N [--view overview] [--frames 120]
// yarn shot city <save> | --seed N | --map NAME --poses poses.json [--compare <worktree>]
// yarn shot play <save> | --map NAME | --seed N <script> [--detail full] [--size WxH] [--out <dir>] [--night | --day]
// yarn shot sheet [--seeds 1-20] [--tile 600] [--cols 5] [--overlay landuse] [--out <png>]
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { parseTimeOfDay } from '@neon-transit/core';
import {
  defaultSeedShotPath,
  defaultShotPath,
  displayPath,
  oneLine,
  parseOverlay,
  parseSeed,
  parseSize,
  parseTick,
  parseView,
  resolveFromCaller,
} from './args.ts';
import { withGamePage } from './harness.ts';
import { asset } from './asset.ts';
import { city } from './city.ts';
import { play } from './play.ts';
import { sheet } from './sheet.ts';

const USAGE = [
  'usage: yarn shot map <save> | --seed N [--overlay landuse|districts|plain|traffic|demand] [--view x,y,span]',
  '                     [--time HH:MM] [--tick N] [--out <png>] [--size WxH]',
  '       yarn shot sheet [--seeds 1-20] [--tile 600] [--cols 5] [--overlay landuse] [--out <png>]',
  '       yarn shot asset <name> [--seed N] [--sheet N | --seeds 1-20 | --turntable N | --views] [--view beauty]',
  '       yarn shot asset <name> --review [--details ultra,high] [--yaws 0,-35,35] [--headlight 0.3] [--out <dir>]',
  '       yarn shot city <save> | --seed N [--view overview|district|street|river|all] [--frames 120]',
  '       yarn shot city <save> | --seed N | --map NAME --poses poses.json [--compare <other worktree>] [--out <dir>]',
  '       yarn shot play <save> | --map NAME | --seed N <script> [--detail full] [--size WxH] [--out <dir>] [--night | --day]',
].join('\n');

async function map(args: string[]): Promise<void> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      seed: { type: 'string' },
      overlay: { type: 'string', default: 'landuse' },
      view: { type: 'string' },
      time: { type: 'string' },
      tick: { type: 'string' },
      out: { type: 'string' },
      size: { type: 'string', default: '1600x1200' },
    },
  });
  const [saveArg] = positionals;
  if (positionals.length > 1 || (saveArg === undefined) === (values.seed === undefined)) {
    throw new Error(USAGE);
  }
  const overlay = parseOverlay(values.overlay);
  const params: Record<string, string> = { overlay };
  if (values.view !== undefined) {
    params['view'] = parseView(values.view);
  }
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

  let source: { saveText: string } | { seed: number };
  let outPath: string;
  let sourceLine: string;
  if (saveArg === undefined) {
    const seed = parseSeed(values.seed ?? '');
    source = { seed };
    outPath = defaultSeedShotPath(seed, overlay);
    sourceLine = `seed     ${String(seed)}`;
  } else {
    const savePath = resolveFromCaller(saveArg);
    source = {
      saveText: await readFile(savePath, 'utf8').catch(() => {
        throw new Error(`Can't read save ${displayPath(savePath)}`);
      }),
    };
    outPath = defaultShotPath(savePath, values.time);
    sourceLine = `save     ${displayPath(savePath)}`;
  }
  if (values.out !== undefined) {
    outPath = resolveFromCaller(values.out);
  }
  await mkdir(dirname(outPath), { recursive: true });

  const { state, errors, hash } = await withGamePage(
    { ...source, params, width, height },
    async (game) => {
      await game.page.screenshot({ path: outPath });
      return { state: game.state, errors: game.errors, hash: await game.hash() };
    },
  );

  const city = state.city;
  const lines = [
    `png      ${displayPath(outPath)}`,
    `size     ${String(width)}x${String(height)}`,
    sourceLine,
    `overlay  ${overlay}`,
    ...(city === null
      ? []
      : [
          `city     ${String(city.nodes)} nodes, ${String(city.edges)} edges, ${String(city.blocks)} blocks, ${String(city.lots)} lots`,
          `district ${String(city.districts.length)}: ${city.districts.join(', ')}`,
          ...(city.generateMs === null ? [] : [`generate ${String(city.generateMs)} ms`]),
        ]),
    `clock    ${state.clock}`,
    `tick     ${String(state.tick)}`,
    `moving   ${String(state.moving.walking)} walking, ${String(state.moving.driving)} driving, ${String(state.moving.stuck)} stuck`,
    `hash     ${hash}`,
    `backend  ${state.backend}`,
    `errors   ${String(errors.length)}`,
    ...errors.slice(0, 3).map((error) => `  ${error.split('\n')[0] ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function main(): Promise<void> {
  const [kind, ...rest] = process.argv.slice(2);
  if (kind === 'map') {
    await map(rest);
  } else if (kind === 'sheet') {
    await sheet(rest);
  } else if (kind === 'asset') {
    await asset(rest);
  } else if (kind === 'city') {
    await city(rest);
  } else if (kind === 'play') {
    await play(rest);
  } else {
    throw new Error(USAGE);
  }
}

main().catch((error: unknown) => {
  const text = error instanceof Error ? error.message : String(error);
  // Usage is several lines; everything else keeps to its first.
  process.stderr.write(text.startsWith('usage:') ? `${text}\n` : `shot: ${oneLine(error)}\n`);
  process.exit(1);
});
