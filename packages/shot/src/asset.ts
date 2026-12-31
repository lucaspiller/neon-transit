// yarn shot asset <name> [--seed N] [--sheet N | --seeds 1-20 | --turntable N | --views | --grid]
//                        [--view beauty] [--tile 480] [--cols 5] [--pitch 25] [--yaw 0]
//                        [--distance M] [--day] [--type T] [--detail D] [--real] [--out <png>]
// yarn shot asset <name> --review [--seed N] [--type T] [--details a,b] [--yaws 0,-35,...]
//                                 [--headlight 0.3] [--tile 450] [--out <dir>]
// Renders a generator in the asset viewer (asset.html) on WebGPU: one tile,
// a contact sheet of seeds, a turntable of one seed, every debug view, or
// the viewer's grid: every detail level at night, by day and in --view
// (wireframe unless given); --real draws each lit level from the distance
// the city starts drawing it at. --review writes a whole art review from one
// page load (see review.ts).
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Page } from 'playwright';
import {
  displayPath,
  oneLine,
  parseSeed,
  parseSeeds,
  REPO_ROOT,
  resolveFromCaller,
} from './args.ts';
import type { Tile } from './compose.ts';
import { compose } from './compose.ts';
import { startHarness } from './harness.ts';
import { review } from './review.ts';

export const ASSET_VIEWS = [
  'beauty',
  'albedo',
  'emissive',
  'normals',
  'depth',
  'wireframe',
] as const;
const READY_TIMEOUT_MS = 30_000;

const USAGE = [
  'usage: yarn shot asset <name> [--seed N] [--sheet N | --seeds 1-20 | --turntable N | --views | --grid]',
  '                              [--view beauty|albedo|emissive|normals|depth|wireframe]',
  '                              [--tile 480] [--cols 5] [--pitch 25] [--yaw 0]',
  '                              [--distance M] [--day] [--type T] [--detail D] [--real] [--out <png>]',
  '       yarn shot asset <name> --review [--seed N] [--type T] [--details ultra,high]',
  '                              [--yaws 0,-35,35,-90,90,180] [--headlight 0.3] [--tile 450] [--out <dir>]',
].join('\n');

/** What the page's show() returns (see packages/game/src/asset/main.ts). */
interface ShowResult {
  readonly asset: string;
  readonly seed: number;
  readonly view: string;
  readonly triangles: number;
  readonly lights: number;
  readonly size: readonly [number, number, number];
  readonly generateMs: number;
}

interface Shot {
  readonly seed: number;
  readonly view: string;
  readonly yaw: number;
  readonly label: string;
}

export async function asset(args: string[]): Promise<void> {
  if (args.includes('--review')) {
    await review(args);
    return;
  }
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      seed: { type: 'string', default: '1' },
      sheet: { type: 'string' },
      seeds: { type: 'string' },
      turntable: { type: 'string' },
      views: { type: 'boolean', default: false },
      view: { type: 'string', default: 'beauty' },
      tile: { type: 'string' },
      cols: { type: 'string' },
      pitch: { type: 'string', default: '25' },
      yaw: { type: 'string', default: '0' },
      distance: { type: 'string' },
      day: { type: 'boolean', default: false },
      type: { type: 'string' },
      detail: { type: 'string' },
      grid: { type: 'boolean', default: false },
      real: { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const [name] = positionals;
  const modes = [values.sheet, values.seeds, values.turntable].filter((v) => v !== undefined);
  const flags = (values.views ? 1 : 0) + (values.grid ? 1 : 0);
  if (name === undefined || positionals.length > 1 || modes.length + flags > 1) {
    throw new Error(USAGE);
  }
  if (!(ASSET_VIEWS as readonly string[]).includes(values.view)) {
    throw new Error(`Bad --view "${values.view}" (expected ${ASSET_VIEWS.join(', ')})`);
  }
  const pitch = Number(values.pitch);
  if (!Number.isFinite(pitch) || pitch < -10 || pitch > 90) {
    throw new Error(`Bad --pitch "${values.pitch}" (expected -10 to 90 degrees)`);
  }
  const baseYaw = Number(values.yaw);
  if (!Number.isFinite(baseYaw)) {
    throw new Error(`Bad --yaw "${values.yaw}" (expected degrees)`);
  }
  const distance = values.distance === undefined ? undefined : Number(values.distance);
  if (distance !== undefined && !(distance > 0 && distance <= 1500)) {
    throw new Error(`Bad --distance "${String(values.distance)}" (expected 1 to 1500 metres)`);
  }
  const seed = parseSeed(values.seed);
  const view = values.view;
  const extra = {
    ...(values.type === undefined ? {} : { variant: values.type }),
    ...(values.detail === undefined ? {} : { detail: values.detail }),
  };
  if (values.grid) {
    await gridShot(
      name,
      {
        asset: name,
        seed,
        view: view === 'beauty' ? 'wireframe' : view,
        yaw: baseYaw,
        pitch,
        ...(distance === undefined ? {} : { distance }),
        grid: true,
        real: values.real,
        ...extra,
      },
      values.out,
      started,
    );
    return;
  }

  let shots: Shot[];
  let mode: string;
  if (values.sheet !== undefined || values.seeds !== undefined) {
    const seeds = parseSeeds(
      values.seeds ?? `1-${String(countArg(values.sheet ?? '', '--sheet'))}`,
    );
    shots = seeds.map((s) => ({ seed: s, view, yaw: 0, label: `seed ${String(s)}` }));
    mode = `sheet ${values.seeds ?? `1-${values.sheet ?? ''}`}`;
  } else if (values.turntable !== undefined) {
    const count = countArg(values.turntable, '--turntable');
    shots = Array.from({ length: count }, (_, i) => {
      const yaw = Math.round((i * 360) / count);
      return { seed, view, yaw, label: `${String(yaw)}°` };
    });
    mode = `turntable ${String(count)}`;
  } else if (values.views) {
    shots = ASSET_VIEWS.map((v) => ({ seed, view: v, yaw: 0, label: v }));
    mode = 'views';
  } else {
    shots = [{ seed, view, yaw: 0, label: `seed ${String(seed)}` }];
    mode = 'single';
  }

  const single = shots.length === 1;
  const tile = values.tile === undefined ? (single ? 1000 : 480) : Number(values.tile);
  const cols =
    values.cols === undefined
      ? Math.min(shots.length, single ? 1 : values.views ? 3 : 5)
      : Number(values.cols);
  if (!Number.isInteger(tile) || tile < 100 || tile > 2000) {
    throw new Error(`Bad --tile "${String(values.tile)}" (expected 100 to 2000 pixels)`);
  }
  if (!Number.isInteger(cols) || cols < 1 || cols > 20) {
    throw new Error(`Bad --cols "${String(values.cols)}" (expected 1 to 20)`);
  }
  const suffix = mode === 'single' ? `-${String(seed)}` : `-${mode.split(' ')[0] ?? ''}`;
  const viewSuffix = view === 'beauty' || values.views ? '' : `-${view}`;
  const outPath =
    values.out === undefined
      ? resolve(REPO_ROOT, 'shots', `asset-${name}${suffix}${viewSuffix}.png`)
      : resolveFromCaller(values.out);
  await mkdir(dirname(outPath), { recursive: true });

  const harness = await startHarness({ webgpu: true });
  const tiles: Tile[] = [];
  const results: ShowResult[] = [];
  const errors: string[] = [];
  let backend: string;
  let size: { width: number; height: number };
  try {
    // Tiles are 4:3 landscape at most, square for sheets.
    const height = single ? Math.round(tile * 0.75) : tile;
    const page = await harness.browser.newPage({ viewport: { width: tile, height } });
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));
    backend = await openAssetViewer(page, harness.base);
    if (backend !== 'webgpu') {
      throw new Error(
        `Asset page got the ${backend} backend, not WebGPU; refusing to judge a different renderer`,
      );
    }
    const known = await page.evaluate<string[]>('assetPage.generators.map((g) => g.name)');
    if (!known.includes(name)) {
      throw new Error(`Unknown asset "${name}" (known: ${known.join(', ')})`);
    }
    for (const shot of shots) {
      try {
        const request = JSON.stringify({
          asset: name,
          seed: shot.seed,
          view: shot.view,
          yaw: baseYaw + shot.yaw,
          pitch,
          ...(distance === undefined ? {} : { distance }),
          day: values.day,
          ...extra,
        });
        const result = await page.evaluate<ShowResult>(`assetPage.show(${request})`);
        results.push(result);
        const png = await page.screenshot();
        const parts = [
          `<b>${escape(shot.label)}</b>`,
          `${result.triangles.toLocaleString('en')} tris`,
          `${result.size.join('×')} m`,
        ];
        tiles.push({ png, caption: parts.join(' · ') });
      } catch (error) {
        tiles.push({ caption: `<b>${escape(shot.label)}</b>`, error: oneLine(error) });
      }
    }
    await page.close();
    size = await compose(harness.browser, outPath, tiles, {
      title: [
        'Neon Transit',
        `asset ${name}`,
        mode,
        ...(view === 'beauty' || values.views ? [] : [view]),
      ].join(' · '),
      width: tile,
      height,
      cols,
    });
  } finally {
    await harness.close();
  }

  const tris = results.map((r) => r.triangles).sort((a, b) => a - b);
  const failed = tiles.filter((t) => t.error !== undefined);
  const first = results[0];
  const lines = [
    `png      ${displayPath(outPath)}`,
    `size     ${String(size.width)}x${String(size.height)}`,
    `asset    ${name} (${mode})`,
    `view     ${values.views ? ASSET_VIEWS.join(', ') : view}`,
    `tris     min ${String(tris[0] ?? 0)}  median ${String(tris[Math.floor(tris.length / 2)] ?? 0)}  max ${String(tris.at(-1) ?? 0)}`,
    ...(single && first !== undefined
      ? [
          `bounds   ${first.size.join(' x ')} m`,
          `lights   ${String(first.lights)}`,
          `generate ${String(first.generateMs)} ms`,
        ]
      : []),
    `backend  ${backend}`,
    `errors   ${String(failed.length + errors.length)}`,
    ...failed.slice(0, 3).map((t) => `  ${t.error ?? ''}`),
    ...errors.slice(0, 3).map((e) => `  ${e.split('\n')[0] ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  if (failed.length + errors.length > 0) {
    process.exitCode = 1;
  }
}

/**
 * One picture of the viewer's grid: every detail level as a row, drawn at
 * night, by day and in the request's view, from one camera.
 */
async function gridShot(
  name: string,
  request: Record<string, unknown>,
  out: string | undefined,
  started: number,
): Promise<void> {
  const outPath =
    out === undefined
      ? resolve(REPO_ROOT, 'shots', `asset-${name}-grid.png`)
      : resolveFromCaller(out);
  await mkdir(dirname(outPath), { recursive: true });
  const harness = await startHarness({ webgpu: true });
  const errors: string[] = [];
  let result: ShowResult & { readonly cells: readonly GridCell[] };
  let backend: string;
  try {
    const page = await harness.browser.newPage({ viewport: { width: 1200, height: 1000 } });
    page.on('pageerror', (error) => errors.push(error.message));
    backend = await openAssetViewer(page, harness.base);
    result = await page.evaluate(`assetPage.show(${JSON.stringify(request)})`);
    await page.screenshot({ path: outPath });
    await page.close();
  } finally {
    await harness.close();
  }
  const rows = new Map<string, number>();
  for (const cell of result.cells) {
    rows.set(cell.detail ?? name, cell.triangles);
  }
  const lines = [
    `png      ${displayPath(outPath)}`,
    `asset    ${name} (grid)`,
    `looks    ${[...new Set(result.cells.map((c) => c.look))].join(', ')}`,
    ...[...rows].map(([level, tris]) => `tris     ${level.padEnd(9)}${String(tris)}`),
    `backend  ${backend}`,
    `errors   ${String(errors.length)}`,
    ...errors.slice(0, 3).map((e) => `  ${e.split('\n')[0] ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  if (errors.length > 0) {
    process.exitCode = 1;
  }
}

interface GridCell {
  readonly detail?: string;
  readonly look: string;
  readonly triangles: number;
}

/** Opens asset.html with no HUD, waits for it, and returns its backend. */
export async function openAssetViewer(page: Page, base: string): Promise<string> {
  await page.goto(`${base}asset.html?hud=0`);
  await page
    .waitForFunction(
      `document.documentElement.dataset.ready === 'true' || document.documentElement.dataset.error !== undefined`,
      undefined,
      { timeout: READY_TIMEOUT_MS },
    )
    .catch(() => {
      throw new Error(`Asset page not ready after ${String(READY_TIMEOUT_MS / 1000)} s`);
    });
  const pageError = await page.evaluate<string | undefined>(
    'document.documentElement.dataset.error',
  );
  if (pageError !== undefined) {
    throw new Error(`Asset page error: ${pageError}`);
  }
  return page.evaluate<string>('assetPage.backend');
}

function countArg(text: string, flag: string): number {
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < 1 || n > 100) {
    throw new Error(`Bad ${flag} "${text}" (expected 1 to 100)`);
  }
  return n;
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`);
}
