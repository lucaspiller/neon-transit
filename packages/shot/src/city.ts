// yarn shot city <save> | --seed N [--view overview|district|street|river|all]
//                                  [--size 1600x1000] [--scale 1] [--frames 120]
//                                  [--traffic N] [--car-lights 0|1] [--out <png>]
// Renders the 3D city page (city.html) on WebGPU from a named camera preset,
// and times frames there. --view all puts every preset on one sheet.
// --traffic adds N made-up moving agents, to see what traffic costs.
// --car-lights 0 turns off headlights on the road, to see what they cost.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Page } from 'playwright';
import {
  displayPath,
  oneLine,
  parseSeed,
  parseSize,
  REPO_ROOT,
  resolveFromCaller,
} from './args.ts';
import type { Tile } from './compose.ts';
import { compose } from './compose.ts';
import { startHarness } from './harness.ts';

export const CITY_VIEWS = ['overview', 'district', 'street', 'river'] as const;
// Generating the city and building Road Lab's roads for all of it takes a minute or two.
const READY_TIMEOUT_MS = 300_000;
const SHOT_SAVE = 'shot-city.json';

const USAGE = [
  'usage: yarn shot city <save> | --seed N [--view overview|district|street|river|all]',
  '                                        [--size 1600x1000] [--scale 1] [--frames 120]',
  '                                        [--traffic N] [--car-lights 0|1] [--night] [--solid]',
  '                                        [--out <png>]',
].join('\n');

/** What the page reports (see packages/game/src/city/main.ts). */
interface CityInfo {
  readonly backend: string;
  readonly stats: {
    readonly buildings: { buildings: number; byArchetype: Record<string, number> };
    readonly tiles: number;
    readonly lamps: number;
    readonly pools: number;
    readonly lightMapMs: number;
    readonly triangles: number;
    readonly drawables: number;
    readonly buildMs: number;
  };
  readonly city: { seed: number; size: number; generateMs: number | null; loadMs: number };
  readonly agents: { cars: number; walkers: number; dropped: number };
}

interface FrameTiming {
  readonly frames: number;
  readonly meanMs: number;
  readonly p95Ms: number;
  readonly fps: number;
  readonly cpuMs: number;
  readonly gpuMs: number | null;
  readonly gpuP95Ms: number | null;
  readonly carLightGpuMs: number;
  readonly shownTriangles: number;
  readonly shownRoadTriangles: number;
  readonly drawnTriangles: number;
}

export interface CitySource {
  readonly saveText?: string;
  readonly seed?: number;
  /** Made-up moving agents (city.html?traffic=N). */
  readonly traffic?: number;
  /** False turns car light on the road off (city.html?carlights=0). */
  readonly carLights?: boolean;
  /** At night rather than by day (city.html?night=1). */
  readonly night?: boolean;
  /** Solid buildings rather than see-through ones (city.html?solid=1). */
  readonly solid?: boolean;
}

/**
 * Opens city.html on a save or a seed with no HUD, waits for it, and refuses
 * anything but WebGPU: a WebGL fallback would be judging a different renderer.
 */
export async function openCityPage(
  page: Page,
  base: string,
  source: CitySource,
  view: string,
): Promise<CityInfo> {
  const query = new URLSearchParams({ hud: '0', view });
  if (source.traffic !== undefined && source.traffic > 0) {
    query.set('traffic', String(source.traffic));
  }
  if (source.carLights === false) {
    query.set('carlights', '0');
  }
  if (source.night === true) {
    query.set('night', '1');
  }
  if (source.solid === true) {
    query.set('solid', '1');
  }
  if (source.saveText !== undefined) {
    const { saveText } = source;
    await page.route(`**/saves/${SHOT_SAVE}`, async (route) =>
      route.fulfill({ body: saveText, contentType: 'application/json' }),
    );
    query.set('save', SHOT_SAVE);
  } else {
    query.set('seed', String(source.seed ?? 1));
  }
  await page.goto(`${base}city.html?${query.toString()}`);
  await page
    .waitForFunction(
      `document.documentElement.dataset.ready === 'true' || document.documentElement.dataset.error !== undefined`,
      undefined,
      { timeout: READY_TIMEOUT_MS },
    )
    .catch(() => {
      throw new Error(`City page not ready after ${String(READY_TIMEOUT_MS / 1000)} s`);
    });
  const pageError = await page.evaluate<string | undefined>(
    'document.documentElement.dataset.error',
  );
  if (pageError !== undefined) {
    throw new Error(`City page error: ${pageError}`);
  }
  const info = await page.evaluate<CityInfo>(
    '({ backend: cityPage.backend, stats: cityPage.stats, city: cityPage.city, agents: cityPage.agents })',
  );
  if (info.backend !== 'webgpu') {
    throw new Error(
      `City page got the ${info.backend} backend, not WebGPU; refusing to judge a different renderer`,
    );
  }
  return info;
}

export async function city(args: string[]): Promise<void> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      seed: { type: 'string' },
      view: { type: 'string', default: 'overview' },
      size: { type: 'string', default: '1600x1000' },
      frames: { type: 'string', default: '120' },
      scale: { type: 'string', default: '1' },
      traffic: { type: 'string', default: '0' },
      'car-lights': { type: 'string', default: '1' },
      night: { type: 'boolean', default: false },
      solid: { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const [saveArg] = positionals;
  if (positionals.length > 1 || (saveArg === undefined) === (values.seed === undefined)) {
    throw new Error(USAGE);
  }
  const views =
    values.view === 'all' ? [...CITY_VIEWS] : CITY_VIEWS.filter((v) => v === values.view);
  if (views.length === 0) {
    throw new Error(`Bad --view "${values.view}" (expected ${CITY_VIEWS.join(', ')} or all)`);
  }
  const frames = Number(values.frames);
  if (!Number.isInteger(frames) || frames < 0 || frames > 2000) {
    throw new Error(`Bad --frames "${values.frames}" (expected 0 to 2000)`);
  }
  const { width, height } = parseSize(values.size);
  // Device pixel ratio: 2 times a Retina screen's frame cost, and its sharpness.
  const scale = Number(values.scale);
  if (!(scale >= 1 && scale <= 3)) {
    throw new Error(`Bad --scale "${values.scale}" (expected 1 to 3)`);
  }

  const traffic = Number(values.traffic);
  if (!Number.isInteger(traffic) || traffic < 0 || traffic > 100_000) {
    throw new Error(`Bad --traffic "${values.traffic}" (expected 0 to 100000)`);
  }

  const carLights = values['car-lights'] !== '0';
  const { night, solid } = values;
  let source: CitySource;
  let name: string;
  let sourceLine: string;
  if (saveArg === undefined) {
    const seed = parseSeed(values.seed ?? '');
    source = { seed, traffic, carLights, night, solid };
    name = `seed-${String(seed)}`;
    sourceLine = `seed     ${String(seed)}`;
  } else {
    const savePath = resolveFromCaller(saveArg);
    source = {
      saveText: await readFile(savePath, 'utf8').catch(() => {
        throw new Error(`Can't read save ${displayPath(savePath)}`);
      }),
      traffic,
      carLights,
      night,
      solid,
    };
    name = basename(savePath).replace(/\.json$/, '');
    sourceLine = `save     ${displayPath(savePath)}`;
  }
  const outPath =
    values.out === undefined
      ? resolve(REPO_ROOT, 'shots', `city-${name}-${values.view}.png`)
      : resolveFromCaller(values.out);
  await mkdir(dirname(outPath), { recursive: true });

  const harness = await startHarness({ webgpu: true });
  const errors: string[] = [];
  const timings: { view: string; timing: FrameTiming }[] = [];
  let info: CityInfo;
  let size = { width, height };
  try {
    const sheet = views.length > 1;
    const tileWidth = sheet ? Math.round(width / 2) : width;
    const tileHeight = sheet ? Math.round(height / 2) : height;
    const page = await harness.browser.newPage({
      viewport: { width: tileWidth, height: tileHeight },
      deviceScaleFactor: scale,
    });
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));
    info = await openCityPage(page, harness.base, source, views[0] ?? 'overview');
    const tiles: Tile[] = [];
    for (const view of views) {
      try {
        await page.evaluate(`cityPage.show(${JSON.stringify(view)})`);
        const png = await page.screenshot();
        if (frames > 0) {
          const timing = await page.evaluate<FrameTiming>(`cityPage.measure(${String(frames)})`);
          timings.push({ view, timing });
        }
        tiles.push({ png, caption: `<b>${view}</b>` });
      } catch (error) {
        tiles.push({ caption: `<b>${view}</b>`, error: oneLine(error) });
        errors.push(oneLine(error));
      }
    }
    await page.close();
    if (sheet) {
      size = await compose(harness.browser, outPath, tiles, {
        title: ['Neon Transit', `city ${name}`, 'views'].join(' · '),
        width: tileWidth,
        height: tileHeight,
        cols: 2,
      });
    } else {
      const png = tiles[0]?.png;
      if (png === undefined) {
        throw new Error(tiles[0]?.error ?? 'No picture');
      }
      await writeFile(outPath, png);
    }
  } finally {
    await harness.close();
  }

  const s = info.stats;
  const archetypes = Object.entries(s.buildings.byArchetype)
    .map(([k, v]) => `${k} ${String(v)}`)
    .join(', ');
  const lines = [
    `png      ${displayPath(outPath)}`,
    `size     ${String(size.width)}x${String(size.height)}`,
    sourceLine,
    `view     ${views.join(', ')}${scale === 1 ? '' : ` at ${String(scale)}x`}`,
    `city     ${String(info.city.size)} m, ${String(s.buildings.buildings)} buildings (${archetypes})`,
    `scene    ${s.triangles.toLocaleString('en')} tris, ${String(s.drawables)} draws, ${String(s.tiles)} tiles, ${String(s.lamps)} lamps, ${String(s.pools)} pools`,
    ...(traffic > 0
      ? [
          `traffic  ${String(info.agents.cars)} cars, ${String(info.agents.walkers)} walkers${info.agents.dropped > 0 ? `, ${String(info.agents.dropped)} dropped` : ''}`,
        ]
      : []),
    `build    ${String(s.buildMs)} ms (light map ${String(s.lightMapMs)} ms, load ${String(info.city.loadMs)} ms${info.city.generateMs === null ? '' : `, generate ${String(info.city.generateMs)} ms`})`,
    ...timings.map(
      ({ view, timing: t }) =>
        `frames   ${view.padEnd(9)} ${String(t.fps)} fps, mean ${String(t.meanMs)} ms, p95 ${String(t.p95Ms)} ms, cpu ${String(t.cpuMs)} ms, gpu ${t.gpuMs === null ? 'n/a' : `${String(t.gpuMs)} ms (p95 ${String(t.gpuP95Ms)}, car lights ${String(t.carLightGpuMs)})`}, shown ${t.shownTriangles.toLocaleString('en')} tris (roads ${t.shownRoadTriangles.toLocaleString('en')}), drawn ${t.drawnTriangles.toLocaleString('en')} (${String(t.frames)})`,
    ),
    `backend  ${info.backend}`,
    `errors   ${String(errors.length)}`,
    ...errors.slice(0, 3).map((e) => `  ${e.split('\n')[0] ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  if (errors.length > 0) {
    process.exitCode = 1;
  }
}
