// yarn shot city <save> | --seed N [--view overview|district|street|river|all]
//                                  [--size 1600x1000] [--scale 1] [--frames 120]
//                                  [--traffic N] [--car-lights 0|1] [--out <png>]
// yarn shot city <save> | --seed N | --map NAME --poses poses.json [--compare <worktree>] [--out <dir>]
// Renders the 3D city page (city.html) on WebGPU from a named camera preset,
// and times frames there. --view all puts every preset on one sheet.
// --traffic adds N made-up moving agents, to see what traffic costs.
// --car-lights 0 turns off headlights on the road, to see what they cost.
// --poses draws a list of cameras from one page load, and --compare draws
// them in another checkout too, before and after (see poses.ts).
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
import { runPoses } from './poses.ts';

export const CITY_VIEWS = [
  'overview',
  'district',
  'street',
  'river',
  'avenue',
  'avenue-street',
  'avenue-high',
  'avenue-close',
  'airport',
  'airport-close',
  'airport-top',
] as const;
/** What --view all shows: the original four, so full-city sheets stay as they were. */
const ALL_VIEWS = ['overview', 'district', 'street', 'river'] as const;
/** What --view avenues shows: one junction from the street, close up, 80 m and 220 m. */
const AVENUE_VIEWS = ['avenue-street', 'avenue-close', 'avenue', 'avenue-high'] as const;
// Generating the city and building Road Lab's roads for all of it takes a minute or two.
const READY_TIMEOUT_MS = 300_000;
const SHOT_SAVE = 'shot-city.json';

const USAGE = [
  'usage: yarn shot city <save> | --seed N | --map NAME',
  '         [--view overview|district|street|river|avenue|avenue-close|avenue-street|avenue-high|airport|airport-close|airport-top|all|avenues]',
  '         [--size 1600x1000] [--scale 1] [--frames 120] [--samples 1]',
  '         [--traffic N] [--traffic-steps N] [--car-lights 0|1] [--night] [--solid]',
  '         [--wet 0..1] [--reflect 0|1] [--moving-lights 0|1] [--signs off|spill|reflect]',
  '         [--elevated 0|1] [--train still|run|<seconds>]',
  '         [--exposure N] [--bloom 0|1] [--daylight 0..1] [--moon 0..1] [--glow N] [--out <png>]',
  '         [--poses poses.json [--compare <other worktree>] [--out <dir>] [--only a,b]',
  '            [--measure N [--warmup 10]] [--motion STEPS]',
  '            [--ab "pass map:2048 taps:1 ao cast:forest shadow" [--ab-pairs 10]]]',
  '  poses.json: [{ name, eye: [x,y,z], target: [x,y,z], hour?: 0..24, time?: "HH:MM", night?: bool,',
  '  daylight?: 0..1, path?: { keys: [{eye, target}, ...], steps?: N } }] in city metres, z up.',
  '  hour/time set daylight and sun (night before 07:00 and from 19:00); night/daylight win.',
  '  --measure N times N frames per pose two ways: pipelined, as the game draws (rAF, no GPU',
  '  wait per frame, the queue drained at the end; the PIPELINED ms is the frame cost to quote),',
  '  then synced, each frame waiting for the GPU (CPU+GPU ms per frame, a breakdown that reads',
  '  well above the game), with draw calls and triangles. --motion STEPS steps a pan, zoom in and',
  "  zoom out (STEPS frames each, or the pose's own path), timing each frame and measuring shimmer",
  '  between frames. Both write timings.json with the hardware and browser beside the PNGs. --ab',
  '  flips each debug-panel setting on and off every 30 frames in one page (same machine load for',
  '  both sides) and writes ab.jsonl: time each with cpu, see measure-ab.ts.',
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
  /** Solid buildings (city.html?solid=1; also the default now, see-through is ?solid=0). */
  readonly solid?: boolean;
  /** A hand-built test map (TEST_MAPS in the sim) instead of a save or seed (city.html?map=). */
  readonly map?: string;
  /** Extra city.html parameters passed through as they are (wet, reflect, elevated...). */
  readonly extra?: Readonly<Record<string, string>>;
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
  for (const [key, value] of Object.entries(source.extra ?? {})) {
    query.set(key, value);
  }
  if (source.map !== undefined) {
    query.set('map', source.map);
  } else if (source.saveText !== undefined) {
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
      map: { type: 'string' },
      samples: { type: 'string', default: '1' },
      'traffic-steps': { type: 'string' },
      wet: { type: 'string' },
      reflect: { type: 'string' },
      'moving-lights': { type: 'string' },
      elevated: { type: 'string' },
      signs: { type: 'string' },
      train: { type: 'string' },
      exposure: { type: 'string' },
      bloom: { type: 'string' },
      view: { type: 'string', default: 'overview' },
      size: { type: 'string', default: '1600x1000' },
      frames: { type: 'string', default: '120' },
      scale: { type: 'string', default: '1' },
      traffic: { type: 'string', default: '0' },
      'car-lights': { type: 'string', default: '1' },
      night: { type: 'boolean', default: false },
      solid: { type: 'boolean', default: false },
      poses: { type: 'string' },
      only: { type: 'string' },
      measure: { type: 'string' },
      warmup: { type: 'string', default: '10' },
      ab: { type: 'string' },
      'ab-pairs': { type: 'string', default: '10' },
      motion: { type: 'string' },
      compare: { type: 'string' },
      out: { type: 'string' },
      'car-finish': { type: 'string' },
      daylight: { type: 'string' },
      moon: { type: 'string' },
      glow: { type: 'string' },
    },
  });
  const [saveArg] = positionals;
  const sources = [saveArg, values.seed, values.map].filter((v) => v !== undefined).length;
  if (positionals.length > 1 || sources !== 1) {
    throw new Error(USAGE);
  }
  const views: string[] =
    values.view === 'all'
      ? [...ALL_VIEWS]
      : values.view === 'avenues'
        ? [...AVENUE_VIEWS]
        : CITY_VIEWS.filter((v) => v === values.view);
  if (views.length === 0) {
    throw new Error(
      `Bad --view "${values.view}" (expected ${CITY_VIEWS.join(', ')}, all or avenues)`,
    );
  }
  const samples = Number(values.samples);
  if (!Number.isInteger(samples) || samples < 1 || samples > 10) {
    throw new Error(`Bad --samples "${values.samples}" (expected 1 to 10)`);
  }
  // Passed to city.html as they are; it checks them.
  const extra: Record<string, string> = {};
  for (const [flag, param] of [
    ['traffic-steps', 'trafficsteps'],
    ['wet', 'wet'],
    ['reflect', 'reflect'],
    ['moving-lights', 'movinglights'],
    ['elevated', 'elevated'],
    ['signs', 'signs'],
    ['train', 'train'],
    ['exposure', 'exposure'],
    ['bloom', 'bloom'],
    ['car-finish', 'carfinish'],
    ['daylight', 'daylight'],
    ['moon', 'moon'],
    ['glow', 'glow'],
  ] as const) {
    const value = values[flag];
    if (value !== undefined) {
      extra[param] = value;
    }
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
  if (values.map !== undefined) {
    source = { map: values.map, traffic, carLights, night, solid, extra };
    name = `map-${values.map}`;
    sourceLine = `map      ${values.map}`;
  } else if (saveArg === undefined) {
    const seed = parseSeed(values.seed ?? '');
    source = { seed, traffic, carLights, night, solid, extra };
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
      extra,
    };
    name = basename(savePath).replace(/\.json$/, '');
    sourceLine = `save     ${displayPath(savePath)}`;
  }
  if (values.poses !== undefined) {
    const out =
      values.out === undefined
        ? resolve(REPO_ROOT, 'shots', `city-${name}-poses`)
        : resolveFromCaller(values.out);
    await mkdir(out, { recursive: true });
    const count = (
      flag: 'measure' | 'motion' | 'warmup',
      min: number,
      max: number,
    ): number | undefined => {
      const text = values[flag];
      if (text === undefined) {
        return undefined;
      }
      const n = Number(text);
      if (!Number.isInteger(n) || n < min || n > max) {
        throw new Error(`Bad --${flag} "${text}" (expected ${String(min)} to ${String(max)})`);
      }
      return n;
    };
    const measure = count('measure', 1, 5000);
    const motion = count('motion', 2, 200);
    const warmup = count('warmup', 0, 500);
    const run = await runPoses({
      source,
      name,
      posesPath: resolveFromCaller(values.poses),
      ...(values.compare === undefined ? {} : { compare: resolveFromCaller(values.compare) }),
      out,
      width,
      height,
      scale,
      ...(values.only === undefined ? {} : { only: values.only.split(',') }),
      ...(measure === undefined ? {} : { measure }),
      ...(warmup === undefined ? {} : { warmup }),
      ...(values.ab === undefined
        ? {}
        : {
            ab: values.ab.split(' ').filter((a) => a !== ''),
            abPairs: Number(values['ab-pairs']),
          }),
      ...(motion === undefined ? {} : { motion }),
      settings: { traffic, carLights, night, solid, ...extra },
    });
    process.stdout.write(
      `${[sourceLine, ...run.lines, `wall     ${String(Math.round(performance.now() - started))} ms`].join('\n')}\n`,
    );
    if (run.failed) {
      process.exitCode = 1;
    }
    return;
  }
  if (values.compare !== undefined) {
    throw new Error('--compare needs --poses');
  }
  const outPath =
    values.out === undefined
      ? resolve(REPO_ROOT, 'shots', `city-${name}-${values.view}.png`)
      : resolveFromCaller(values.out);
  await mkdir(dirname(outPath), { recursive: true });

  const harness = await startHarness({ webgpu: true });
  const errors: string[] = [];
  const timings: { view: string; timing: FrameTiming }[] = [];
  const poses: { view: string; eye: number[]; target: number[] }[] = [];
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
        const shown = await page.evaluate<{ eye: number[]; target: number[] }>(
          `cityPage.show(${JSON.stringify(view)})`,
        );
        poses.push({ view, eye: shown.eye, target: shown.target });
        const png = await page.screenshot();
        for (let s = 0; s < (frames > 0 ? samples : 0); s++) {
          const timing = await page.evaluate<FrameTiming>(`cityPage.measure(${String(frames)})`);
          timings.push({ view, timing });
          // Back to the still pose, so every sample starts from the same frame.
          await page.evaluate(`cityPage.show(${JSON.stringify(view)})`);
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
        `frames   ${view.padEnd(13)} ${String(t.fps)} fps, mean ${String(t.meanMs)} ms, p95 ${String(t.p95Ms)} ms, cpu ${String(t.cpuMs)} ms, gpu ${t.gpuMs === null ? 'n/a' : `${String(t.gpuMs)} ms (p95 ${String(t.gpuP95Ms)}, car lights ${String(t.carLightGpuMs)})`}, shown ${t.shownTriangles.toLocaleString('en')} tris (roads ${t.shownRoadTriangles.toLocaleString('en')}), drawn ${t.drawnTriangles.toLocaleString('en')} (${String(t.frames)})`,
    ),
    ...poses.map(
      ({ view, eye, target }) =>
        `pose     ${view.padEnd(13)} eye ${eye.map((n) => n.toFixed(1)).join(',')} target ${target.map((n) => n.toFixed(1)).join(',')}`,
    ),
    ...(Object.keys(extra).length > 0
      ? [
          `params   ${Object.entries(extra)
            .map(([k, v]) => `${k}=${v}`)
            .join(' ')}`,
        ]
      : []),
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
