// yarn shot sheet [--seeds 1-20] [--tile 600] [--cols 5] [--overlay landuse] [--out <png>]
// A contact sheet: one map tile per seed, captioned, in one PNG.
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import {
  defaultSheetPath,
  displayPath,
  oneLine,
  parseOverlay,
  parseSeeds,
  resolveFromCaller,
} from './args.ts';
import type { CitySummary, Harness } from './harness.ts';
import { startHarness } from './harness.ts';

/** Pages rendering at once; each generates its city in its own worker. */
const PARALLEL = 4;
const GAP = 12;
const CAPTION = 22;
const BACKGROUND = '#04040a';

interface Tile {
  readonly seed: number;
  readonly png?: Buffer;
  readonly city?: CitySummary;
  readonly error?: string;
}

export async function sheet(args: string[]): Promise<void> {
  const started = performance.now();
  const { values } = parseArgs({
    args,
    allowPositionals: false,
    options: {
      seeds: { type: 'string', default: '1-20' },
      tile: { type: 'string', default: '600' },
      cols: { type: 'string', default: '5' },
      overlay: { type: 'string', default: 'landuse' },
      out: { type: 'string' },
    },
  });
  const seeds = parseSeeds(values.seeds);
  const tile = Number(values.tile);
  const cols = Number(values.cols);
  if (!Number.isInteger(tile) || tile < 100 || tile > 2000) {
    throw new Error(`Bad --tile "${values.tile}" (expected 100 to 2000 pixels)`);
  }
  if (!Number.isInteger(cols) || cols < 1 || cols > 20) {
    throw new Error(`Bad --cols "${values.cols}" (expected 1 to 20)`);
  }
  const overlay = parseOverlay(values.overlay);
  const outPath =
    values.out === undefined
      ? defaultSheetPath(values.seeds, overlay)
      : resolveFromCaller(values.out);
  await mkdir(dirname(outPath), { recursive: true });

  const rows = Math.ceil(seeds.length / cols);
  const width = Math.min(cols, seeds.length) * (tile + GAP) + GAP;
  // Header, then the grid with its padding and gaps.
  const height = GAP + CAPTION + rows * (tile + CAPTION + GAP) + GAP;

  const harness = await startHarness();
  const tiles: Tile[] = [];
  try {
    const queue = [...seeds];
    const worker = async (): Promise<void> => {
      for (let seed = queue.shift(); seed !== undefined; seed = queue.shift()) {
        tiles.push(await renderTile(harness, seed, tile, overlay));
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, seeds.length) }, worker));
    tiles.sort((a, b) => seeds.indexOf(a.seed) - seeds.indexOf(b.seed));

    const page = await harness.browser.newPage({ viewport: { width, height } });
    await page.setContent(sheetHtml(tiles, { tile, cols, overlay, seedsText: values.seeds }));
    await page.waitForFunction('[...document.images].every((image) => image.complete)');
    await page.screenshot({ path: outPath, fullPage: true });
    await page.close();
  } finally {
    await harness.close();
  }

  const cities = tiles.flatMap((t) => (t.city === undefined ? [] : [t.city]));
  const lots = cities.map((c) => c.lots).sort((a, b) => a - b);
  const generate = cities.map((c) => c.generateMs ?? 0).sort((a, b) => a - b);
  const failed = tiles.filter((t) => t.error !== undefined);
  const lines = [
    `png      ${displayPath(outPath)}`,
    `size     ${String(width)}x${String(height)}`,
    `seeds    ${values.seeds} (${String(seeds.length)})`,
    `overlay  ${overlay}`,
    `lots     min ${String(lots[0] ?? 0)}  median ${String(median(lots))}  max ${String(lots.at(-1) ?? 0)}`,
    `generate median ${String(median(generate))} ms  max ${String(generate.at(-1) ?? 0)} ms`,
    `errors   ${String(failed.length)}`,
    ...failed.slice(0, 5).map((t) => `  seed ${String(t.seed)}: ${t.error ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

async function renderTile(
  harness: Harness,
  seed: number,
  size: number,
  overlay: string,
): Promise<Tile> {
  try {
    const game = await harness.open({ seed, params: { overlay }, width: size, height: size });
    try {
      const png = await game.page.screenshot();
      if (game.errors.length > 0) {
        return { seed, png, error: game.errors[0]?.split('\n')[0] ?? 'console error' };
      }
      return game.state.city === null ? { seed, png } : { seed, png, city: game.state.city };
    } finally {
      await game.page.close();
    }
  } catch (error) {
    return { seed, error: oneLine(error) };
  }
}

function median(sorted: readonly number[]): number {
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function sheetHtml(
  tiles: readonly Tile[],
  options: { tile: number; cols: number; overlay: string; seedsText: string },
): string {
  const escape = (text: string): string =>
    text.replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`);
  const generator = tiles.find((t) => t.city !== undefined)?.city?.generator;
  const cells = tiles.map((t) => {
    const image =
      t.png === undefined
        ? `<div class="missing">${escape(t.error ?? 'no image')}</div>`
        : `<img src="data:image/png;base64,${t.png.toString('base64')}">`;
    const c = t.city;
    const parts = [`<b>seed ${String(t.seed)}</b>`];
    if (c !== undefined) {
      parts.push(
        `${c.lots.toLocaleString('en')} lots`,
        `${String(c.districts.length)} districts`,
        `${String(c.generateMs ?? 0)} ms`,
      );
    }
    if (t.error !== undefined) {
      parts.push(`<span class="bad">${escape(t.error)}</span>`);
    }
    const caption = parts.join(' · ');
    return `<figure>${image}<figcaption>${caption}</figcaption></figure>`;
  });
  return `<!doctype html><html><head><style>
    body { margin: 0; background: ${BACKGROUND}; color: #b8fbff;
      font: 13px ui-monospace, 'SF Mono', Menlo, monospace; }
    header { height: ${String(CAPTION)}px; padding: ${String(GAP)}px ${String(GAP)}px 0;
      color: #ff2bd6; letter-spacing: 0.2em; text-transform: uppercase; }
    main { display: grid; grid-template-columns: repeat(${String(options.cols)}, ${String(options.tile)}px);
      gap: ${String(GAP)}px; padding: ${String(GAP)}px; }
    figure { margin: 0; }
    img, .missing { display: block; width: ${String(options.tile)}px; height: ${String(options.tile)}px; }
    .missing { display: grid; place-items: center; color: #ff2bd6; border: 1px solid #ff2bd6; }
    figcaption { height: ${String(CAPTION)}px; line-height: ${String(CAPTION)}px; color: rgb(184 251 255 / 75%);
      white-space: nowrap; overflow: hidden; }
    b { color: #e6faff; font-weight: 600; }
    .bad { color: #ff2bd6; }
  </style></head><body>
    <header>Neon Transit · citygen v${String(generator ?? '?')} · seeds ${escape(options.seedsText)} · ${escape(options.overlay)}</header>
    <main>${cells.join('')}</main>
  </body></html>`;
}
