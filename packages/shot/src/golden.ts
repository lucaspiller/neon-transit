// yarn golden [name...] [--update]
// Rebuilds the fixtures and a few extra seeds, and compares each one's text
// summary and map PNG with the committed references in golden/. Does the same
// for each asset generator at seed 1, and for the 3D city of seed 1 from a
// few camera presets, both rendered on WebGPU. Prints only what changed;
// --update rewrites the references.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Recipe } from '@neon-transit/cli/fixture-recipes';
import { buildFixture, listRecipes, readRecipe } from '@neon-transit/cli/fixture-recipes';
import { LAND_USES } from '@neon-transit/core';
import { displayPath, oneLine, REPO_ROOT } from './args.ts';
import type { Harness } from './harness.ts';
import { openAssetViewer } from './asset.ts';
import { openCityPage } from './city.ts';
import { startHarness } from './harness.ts';

const USAGE = 'usage: yarn golden [name...] [--update]';
const GOLDEN_DIR = join(REPO_ROOT, 'golden');
const DIFF_DIR = join(REPO_ROOT, 'shots', 'golden');
/** Seeds checked besides the fixtures, as plain cities at midnight. */
const EXTRA_SEEDS = [1, 2, 3];
const WIDTH = 1200;
const HEIGHT = 900;
/** A pixel counts as changed when a channel differs by more than this (0-255). */
const CHANNEL_THRESHOLD = 24;
/** An image counts as changed when more than this share of pixels changed. */
const PIXEL_TOLERANCE = 0.005;

type Entry =
  | { readonly kind: 'city'; readonly name: string; readonly recipe: Recipe }
  | { readonly kind: 'asset'; readonly name: string; readonly asset: string }
  | {
      readonly kind: 'city3d';
      readonly name: string;
      readonly view: string;
      /** Made-up moving agents to draw. */
      readonly traffic: number;
    };

/** Asset generators checked at seed 1. Asset images come from WebGPU, so they are this machine's GPU. */
const ASSETS = ['tenement', 'midrise', 'tower', 'house', 'shed', 'bus', 'car', 'stop', 'lamp'];
/** 3D city presets, of seed 1's fixture city so the city comes from Node, like the maps. */
const CITY_3D_VIEWS = ['overview', 'district', 'street'];
const CITY_3D_SEED = 1;
/** The street preset again with made-up traffic: cars and walkers, seeded, caught mid-step. */
const CITY_3D_TRAFFIC = 20_000;
const CITY_3D_WIDTH = 1000;
const CITY_3D_HEIGHT = 625;
const ASSET_WIDTH = 800;
const ASSET_HEIGHT = 600;

/** What a run produced for one entry, ready to compare. */
interface Rendered {
  readonly summary: string;
  readonly png: Buffer;
  readonly errors: readonly string[];
}

interface ImageDiff {
  readonly changed: number;
  readonly total: number;
  /** Base64 PNG: changed pixels red over a dimmed reference; empty when nothing changed. */
  readonly diff: string;
  readonly sizeMismatch: boolean;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { update: { type: 'boolean', default: false } },
  });
  const all: Entry[] = [];
  for (const name of await listRecipes()) {
    all.push({ kind: 'city', name, recipe: await readRecipe(name) });
  }
  for (const seed of EXTRA_SEEDS) {
    all.push({
      kind: 'city',
      name: `seed-${String(seed)}`,
      recipe: { seed, hours: 0, commands: [] },
    });
  }
  for (const asset of ASSETS) {
    all.push({ kind: 'asset', name: `asset-${asset}`, asset });
  }
  for (const view of CITY_3D_VIEWS) {
    all.push({ kind: 'city3d', name: `city3d-${view}`, view, traffic: 0 });
  }
  all.push({ kind: 'city3d', name: 'city3d-traffic', view: 'street', traffic: CITY_3D_TRAFFIC });
  const unknown = positionals.filter((name) => !all.some((entry) => entry.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown golden ${unknown.join(', ')} (known: ${all.map((e) => e.name).join(', ')})\n${USAGE}`,
    );
  }
  const entries =
    positionals.length === 0 ? all : all.filter((entry) => positionals.includes(entry.name));

  await mkdir(GOLDEN_DIR, { recursive: true });
  const started = performance.now();
  const lines: string[] = [];
  let changes = 0;
  // Maps use the headless shell; assets and the 3D city need a real GPU adapter for WebGPU.
  for (const gpu of [false, true]) {
    const batch = entries.filter((entry) => (entry.kind !== 'city') === gpu);
    if (batch.length === 0) {
      continue;
    }
    const harness = await startHarness({ webgpu: gpu });
    try {
      for (const entry of batch) {
        let rendered: Rendered;
        switch (entry.kind) {
          case 'city':
            rendered = await renderCity(harness, entry.recipe);
            break;
          case 'asset':
            rendered = await renderAsset(harness, entry.asset);
            break;
          case 'city3d':
            rendered = await renderCity3d(harness, entry.view, entry.traffic);
            break;
        }
        const found = await compareEntry(harness, entry.name, rendered, values.update);
        changes += found.length;
        lines.push(...found);
      }
    } finally {
      await harness.close();
    }
  }
  if (changes === 0) {
    lines.push(`unchanged ${String(entries.length)}`);
  } else if (values.update) {
    lines.push(`updated   ${displayPath(GOLDEN_DIR)} (${String(entries.length)} references)`);
  }
  lines.push(`wall      ${String(Math.round(performance.now() - started))} ms`);
  process.stdout.write(`${lines.join('\n')}\n`);
  if (changes > 0 && !values.update) {
    process.exit(1);
  }
}

/** Builds a city fixture and renders its map. */
async function renderCity(harness: Harness, recipe: Recipe): Promise<Rendered> {
  const fixture = buildFixture(recipe);
  const game = await harness.open({
    saveText: fixture.text,
    params: {},
    width: WIDTH,
    height: HEIGHT,
  });
  try {
    const png = await game.page.screenshot();
    return { summary: summarise(recipe, fixture), png, errors: game.errors };
  } finally {
    await game.page.close();
  }
}

/** Renders one asset generator at seed 1 in the asset viewer. */
async function renderAsset(harness: Harness, asset: string): Promise<Rendered> {
  const page = await harness.browser.newPage({
    viewport: { width: ASSET_WIDTH, height: ASSET_HEIGHT },
  });
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const backend = await openAssetViewer(page, harness.base);
    if (backend !== 'webgpu') {
      throw new Error(`Asset page got the ${backend} backend, not WebGPU`);
    }
    const request = JSON.stringify({ asset, seed: 1 });
    const result = await page.evaluate<{ summary: string }>(`assetPage.show(${request})`);
    const png = await page.screenshot();
    return { summary: result.summary, png, errors };
  } finally {
    await page.close();
  }
}

/** Compares one entry with its references and returns a line per change. */
async function compareEntry(
  harness: Harness,
  name: string,
  rendered: Rendered,
  update: boolean,
): Promise<string[]> {
  const { summary, png } = rendered;
  const textPath = join(GOLDEN_DIR, `${name}.txt`);
  const pngPath = join(GOLDEN_DIR, `${name}.png`);
  const out: string[] = [];

  const oldText = await readFile(textPath, 'utf8').catch(() => undefined);
  if (oldText === undefined) {
    out.push(`${name}  new summary`);
  } else {
    const fields = diffFields(oldText, summary);
    if (fields.length > 0) {
      out.push(`${name}  ${fields.join(', ')}`);
    }
  }
  for (const error of rendered.errors.slice(0, 3)) {
    out.push(`${name}  page error: ${error.split('\n')[0] ?? ''}`);
  }

  const oldPng = await readFile(pngPath).catch(() => undefined);
  if (oldPng === undefined) {
    out.push(`${name}  new image`);
  } else {
    const diff = await compareImages(harness, oldPng, png);
    const share = diff.changed / Math.max(1, diff.total);
    if (diff.sizeMismatch || share > PIXEL_TOLERANCE) {
      const diffPath = join(DIFF_DIR, `${name}-diff.png`);
      await mkdir(DIFF_DIR, { recursive: true });
      if (diff.diff !== '') {
        await writeFile(diffPath, Buffer.from(diff.diff, 'base64'));
      }
      out.push(
        diff.sizeMismatch
          ? `${name}  image size changed`
          : `${name}  image ${(share * 100).toFixed(2)}% (${displayPath(diffPath)})`,
      );
    }
  }

  if (update) {
    await writeFile(textPath, summary);
    await writeFile(pngPath, png);
  }
  return out;
}

/** The fixed-format text reference: what the city and the sim came out as. */
let city3dSave: string | undefined;

/** Renders seed 1's fixture city in 3D from one camera preset. */
async function renderCity3d(harness: Harness, view: string, traffic: number): Promise<Rendered> {
  city3dSave ??= buildFixture({ seed: CITY_3D_SEED, hours: 0, commands: [] }).text;
  const page = await harness.browser.newPage({
    viewport: { width: CITY_3D_WIDTH, height: CITY_3D_HEIGHT },
  });
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const info = await openCityPage(
      page,
      harness.base,
      { saveText: city3dSave, traffic, night: true, solid: true },
      view,
    );
    await page.evaluate(`cityPage.show(${JSON.stringify(view)})`);
    const png = await page.screenshot();
    const s = info.stats;
    const rows: [string, string][] = [
      ['seed', String(CITY_3D_SEED)],
      ['view', view],
      ['buildings', String(s.buildings.buildings)],
      ...Object.entries(s.buildings.byArchetype).map(([k, v]): [string, string] => [k, String(v)]),
      ['triangles', String(s.triangles)],
      ['draws', String(s.drawables)],
      ['tiles', String(s.tiles)],
      ['lamps', String(s.lamps)],
      ['pools', String(s.pools)],
      ...(traffic > 0
        ? [
            ['cars', String(info.agents.cars)] as [string, string],
            ['walkers', String(info.agents.walkers)] as [string, string],
          ]
        : []),
    ];
    const width = Math.max(...rows.map(([label]) => label.length));
    const summary = `${rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join('\n')}\n`;
    return { summary, png, errors };
  } finally {
    await page.close();
  }
}

function summarise(recipe: Recipe, fixture: ReturnType<typeof buildFixture>): string {
  const { city } = fixture.save;
  const rows: [string, string][] = [
    ['seed', String(recipe.seed)],
    ['generator', String(city.generator)],
    ['city', fixture.cityHash],
    ['nodes', String(city.nodes.x.length)],
    ['edges', String(city.edges.from.length)],
    ['blocks', String(city.blocks.kind.length)],
    ['lots', String(city.lots.block.length)],
    ['districts', String(city.districts.name.length)],
  ];
  for (const use of LAND_USES) {
    const total = city.lots.uses[use].reduce((sum, v) => sum + v, 0);
    rows.push([use, String(Math.round(total))]);
  }
  rows.push(['clock', fixture.clock], ['sim', fixture.simHash]);
  const width = Math.max(...rows.map(([label]) => label.length));
  return `${rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join('\n')}\n`;
}

/** "lots 4100 → 4230" for each field whose value changed, added or went. */
function diffFields(oldText: string, newText: string): string[] {
  const parse = (text: string): Map<string, string> =>
    new Map(
      text
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => {
          const match = /^(\S+)\s+(.*)$/.exec(line);
          return [match?.[1] ?? line, match?.[2] ?? ''];
        }),
    );
  const before = parse(oldText);
  const after = parse(newText);
  const changed: string[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(key) ?? '-';
    const b = after.get(key) ?? '-';
    if (a !== b) {
      changed.push(`${key} ${a} → ${b}`);
    }
  }
  return changed;
}

/**
 * Compares two PNGs in the browser, so no image library is needed: both are
 * drawn into canvases and compared pixel by pixel.
 */
async function compareImages(harness: Harness, before: Buffer, after: Buffer): Promise<ImageDiff> {
  const page = await harness.browser.newPage();
  try {
    const args = JSON.stringify({
      a: before.toString('base64'),
      b: after.toString('base64'),
      threshold: CHANNEL_THRESHOLD,
    });
    // A string, not a function: this package has no DOM types.
    return await page.evaluate<ImageDiff>(`(${COMPARE_SOURCE})(${args})`);
  } finally {
    await page.close();
  }
}

const COMPARE_SOURCE = `async ({ a, b, threshold }) => {
  const load = async (base64) =>
    createImageBitmap(await (await fetch('data:image/png;base64,' + base64)).blob());
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  if (ia.width !== ib.width || ia.height !== ib.height) {
    return { changed: 0, total: 0, diff: '', sizeMismatch: true };
  }
  const width = ia.width;
  const height = ia.height;
  const pixels = (image) => {
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, width, height).data;
  };
  const pa = pixels(ia);
  const pb = pixels(ib);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  const out = context.createImageData(width, height);
  let changed = 0;
  for (let i = 0; i < pa.length; i += 4) {
    const d = Math.max(
      Math.abs(pa[i] - pb[i]),
      Math.abs(pa[i + 1] - pb[i + 1]),
      Math.abs(pa[i + 2] - pb[i + 2]),
      Math.abs(pa[i + 3] - pb[i + 3]),
    );
    if (d > threshold) {
      changed++;
      out.data[i] = 255;
      out.data[i + 1] = 0;
      out.data[i + 2] = 0;
    } else {
      const grey = (pa[i] + pa[i + 1] + pa[i + 2]) / 6;
      out.data[i] = grey;
      out.data[i + 1] = grey;
      out.data[i + 2] = grey;
    }
    out.data[i + 3] = 255;
  }
  let diff = '';
  if (changed > 0) {
    context.putImageData(out, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const url = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });
    diff = url.slice(url.indexOf(',') + 1);
  }
  return { changed, total: width * height, diff, sizeMismatch: false };
}`;

main().catch((error: unknown) => {
  process.stderr.write(`golden: ${oneLine(error)}\n`);
  process.exit(1);
});
