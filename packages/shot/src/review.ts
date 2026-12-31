// yarn shot asset <name> --review [--seed N] [--type T] [--details ultra,high]
//                                 [--yaws 0,-35,35,-90,90,180] [--headlight 0.3] [--tile 450] [--out <dir>]
// Everything an art review of one asset needs, from one page load: each detail
// level from every yaw and a low view, by day and at night, framed close and
// from the distance the city starts drawing that level, plus the next-nearer
// level at that distance (the pop at the switch). Every shot is cropped to
// the asset's projected bounds and scaled up to a tile, so far ones read.
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Page } from 'playwright';
import { displayPath, oneLine, parseSeed } from './args.ts';
import { openAssetViewer } from './asset.ts';
import type { Tile } from './compose.ts';
import { compose } from './compose.ts';
import { startHarness } from './harness.ts';

const VIEWPORT = { width: 1200, height: 900 };
/** Of the asset's on-screen size, on each side of a crop. */
const MARGIN = 0.08;
const LOW_PITCH = 8;
const PITCH = 25;
/** The yaw for the low view, the pop check and the overview. */
const THREE_QUARTER = -35;

export interface ReviewOptions {
  readonly name: string;
  readonly seed: number;
  readonly variant?: string;
  readonly details?: readonly string[];
  readonly yaws: readonly number[];
  readonly headlight?: number;
  readonly tile: { readonly width: number; readonly height: number };
  readonly out: string;
}

export function parseReviewArgs(args: readonly string[], cwd = process.cwd()): ReviewOptions {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      review: { type: 'boolean', default: true },
      seed: { type: 'string', default: '1' },
      type: { type: 'string' },
      details: { type: 'string' },
      yaws: { type: 'string', default: '0,-35,35,-90,90,180' },
      headlight: { type: 'string' },
      tile: { type: 'string', default: '450' },
      out: { type: 'string' },
    },
  });
  const [name] = positionals;
  if (name === undefined || positionals.length > 1) {
    throw new Error('usage: yarn shot asset <name> --review [--seed N] [--details a,b] ...');
  }
  const yaws = values.yaws.split(',').map(Number);
  if (yaws.length === 0 || yaws.some((y) => !Number.isFinite(y))) {
    throw new Error(`Bad --yaws "${values.yaws}" (expected degrees, comma separated)`);
  }
  const headlight = values.headlight === undefined ? undefined : Number(values.headlight);
  if (headlight !== undefined && !(headlight >= 0 && headlight <= 10)) {
    throw new Error(`Bad --headlight "${String(values.headlight)}" (expected 0 to 10)`);
  }
  const width = Number(values.tile);
  if (!Number.isInteger(width) || width < 100 || width > 2000) {
    throw new Error(`Bad --tile "${values.tile}" (expected 100 to 2000 pixels)`);
  }
  return {
    name,
    seed: parseSeed(values.seed),
    ...(values.type === undefined ? {} : { variant: values.type }),
    ...(values.details === undefined ? {} : { details: values.details.split(',') }),
    yaws,
    ...(headlight === undefined ? {} : { headlight }),
    tile: { width, height: Math.round((width * 2) / 3) },
    out: values.out === undefined ? `/tmp/review/${name}` : resolve(cwd, values.out),
  };
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface ShowResult {
  readonly triangles: number;
  readonly size: readonly [number, number, number];
  readonly distance: number;
  readonly bounds: Rect;
}

interface Generator {
  readonly name: string;
  readonly details?: readonly string[];
  readonly detailFrom?: readonly number[];
}

interface Shot {
  readonly level: string | undefined;
  readonly yaw: number;
  readonly pitch: number;
  readonly day: boolean;
  /** City distance in metres; close framing when not given. */
  readonly from?: number;
}

/** The asset's bounds plus a margin, inside the viewport. */
export function cropRect(bounds: Rect, view = VIEWPORT): Rect {
  const mx = bounds.width * MARGIN;
  const my = bounds.height * MARGIN;
  const x = Math.max(0, Math.floor(bounds.x - mx));
  const y = Math.max(0, Math.floor(bounds.y - my));
  const right = Math.min(view.width, Math.ceil(bounds.x + bounds.width + mx));
  const bottom = Math.min(view.height, Math.ceil(bounds.y + bounds.height + my));
  return { x, y, width: Math.max(4, right - x), height: Math.max(4, bottom - y) };
}

export async function review(args: readonly string[]): Promise<void> {
  const started = performance.now();
  const options = parseReviewArgs(args);
  await mkdir(options.out, { recursive: true });
  const harness = await startHarness({ webgpu: true });
  const errors: string[] = [];
  const files: string[] = [];
  const levels = new Map<string, ShowResult>();
  let renders = 0;
  try {
    const page = await harness.browser.newPage({ viewport: VIEWPORT });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        errors.push(m.text());
      }
    });
    page.on('pageerror', (e) => errors.push(e.message));
    const backend = await openAssetViewer(page, harness.base);
    if (backend !== 'webgpu') {
      throw new Error(`Asset page got the ${backend} backend, not WebGPU`);
    }
    const generators = await page.evaluate<Generator[]>('assetPage.generators');
    const generator = generators.find((g) => g.name === options.name);
    if (generator === undefined) {
      const known = generators.map((g) => g.name).join(', ');
      throw new Error(`Unknown asset "${options.name}" (known: ${known})`);
    }
    const all: readonly (string | undefined)[] = generator.details ?? [undefined];
    const wanted = options.details;
    const bad = wanted?.filter((d) => !all.includes(d));
    if (bad !== undefined && bad.length > 0) {
      throw new Error(`Unknown --details ${bad.join(', ')} (known: ${all.join(', ')})`);
    }
    const chosen = all.filter(
      (d) => wanted === undefined || (d !== undefined && wanted.includes(d)),
    );
    const fromOf = (level: string | undefined): number =>
      generator.detailFrom?.[all.indexOf(level)] ?? 0;

    const shoot = async (shot: Shot): Promise<Tile> => {
      const label = `<b>${shot.level ?? options.name}</b> · ${shot.day ? 'day' : 'night'}`;
      try {
        const result = await show(page, options, shot);
        renders++;
        if (shot.level !== undefined && !levels.has(shot.level)) {
          levels.set(shot.level, result);
        } else if (shot.level === undefined && !levels.has('')) {
          levels.set('', result);
        }
        const png = await page.screenshot({ clip: cropRect(result.bounds) });
        const how = shot.from === undefined ? 'close' : 'city';
        const caption = [
          label,
          `${String(shot.yaw)}°/${String(shot.pitch)}°`,
          `${how} ${result.distance.toFixed(shot.from === undefined ? 1 : 0)} m`,
          `${result.triangles.toLocaleString('en')} tris`,
        ].join(' · ');
        return { png, caption, ...(shot.from === undefined ? {} : { pixelated: true }) };
      } catch (error) {
        return { caption: label, error: oneLine(error) };
      }
    };
    const views = [
      ...options.yaws.map((yaw) => ({ yaw, pitch: PITCH })),
      { yaw: THREE_QUARTER, pitch: LOW_PITCH },
    ];
    const write = async (file: string, title: string, tiles: Tile[], cols: number) => {
      const path = join(options.out, file);
      await compose(harness.browser, path, tiles, {
        title: `${options.name} #${String(options.seed)} · ${title}`,
        ...options.tile,
        cols,
      });
      files.push(path);
    };

    const overview: Tile[] = [];
    const pops: Tile[] = [];
    for (const level of chosen) {
      const from = fromOf(level);
      for (const day of [true, false]) {
        const close: Tile[] = [];
        const far: Tile[] = [];
        for (const view of views) {
          close.push(await shoot({ level, ...view, day }));
          if (from > 0) {
            far.push(await shoot({ level, ...view, day, from }));
          }
        }
        const look = day ? 'day' : 'night';
        await write(
          `${level ?? options.name}-${look}.png`,
          `${level ?? ''} ${look}`,
          [...close, ...far],
          views.length,
        );
        const at = views.findIndex((v) => v.yaw === THREE_QUARTER && v.pitch === PITCH);
        const pick = (tiles: Tile[]): Tile =>
          tiles[Math.max(0, at)] ?? {
            caption: `<b>${level ?? ''}</b> · ${look}`,
            error: 'drawn from 0 m',
          };
        overview.push(pick(close), pick(far));
      }
      // The pop: the next-nearer level at the distance this one takes over.
      const nearer = all[all.indexOf(level) - 1];
      if (from > 0 && nearer !== undefined) {
        for (const day of [true, false]) {
          for (const shown of [nearer, level]) {
            pops.push(await shoot({ level: shown, yaw: THREE_QUARTER, pitch: PITCH, day, from }));
          }
        }
      }
    }
    if (pops.length > 0) {
      await write('pop.png', 'pop at each switch: nearer | level, day then night', pops, 4);
    }
    await write('all.png', 'overview: close day, city day, close night, city night', overview, 4);
    await page.close();
  } finally {
    await harness.close();
  }

  const lines = [
    `asset    ${options.name} #${String(options.seed)} (review, ${String(renders)} renders)`,
    ...[...levels].map(
      ([level, r]) =>
        `level    ${(level || '-').padEnd(9)}${String(r.triangles).padStart(8)} tris  ${r.size.join(' x ')} m`,
    ),
    ...files.map((f) => `png      ${displayPath(f)}`),
    `errors   ${String(errors.length)}`,
    ...errors.slice(0, 3).map((e) => `  ${e.split('\n')[0] ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  if (errors.length > 0) {
    process.exitCode = 1;
  }
}

async function show(page: Page, options: ReviewOptions, shot: Shot): Promise<ShowResult> {
  const request = {
    asset: options.name,
    seed: options.seed,
    yaw: shot.yaw,
    pitch: shot.pitch,
    day: shot.day,
    ...(options.variant === undefined ? {} : { variant: options.variant }),
    ...(shot.level === undefined ? {} : { detail: shot.level }),
    ...(shot.from === undefined ? {} : { cityDistance: shot.from }),
    ...(options.headlight === undefined ? {} : { lightScale: options.headlight }),
  };
  return page.evaluate<ShowResult>(`assetPage.show(${JSON.stringify(request)})`);
}
