// yarn golden [name...] [--update]
// Rebuilds the fixtures and a few extra seeds, and compares each one's text
// summary and map PNG with the committed references in golden/. Prints only
// what changed; --update rewrites the references.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Recipe } from '@neon-transit/cli/fixture-recipes';
import { buildFixture, listRecipes, readRecipe } from '@neon-transit/cli/fixture-recipes';
import { LAND_USES } from '@neon-transit/core';
import { displayPath, oneLine, REPO_ROOT } from './args.ts';
import type { Harness } from './harness.ts';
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

interface Entry {
  readonly name: string;
  readonly recipe: Recipe;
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
    all.push({ name, recipe: await readRecipe(name) });
  }
  for (const seed of EXTRA_SEEDS) {
    all.push({ name: `seed-${String(seed)}`, recipe: { seed, hours: 0, commands: [] } });
  }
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
  const harness = await startHarness();
  try {
    for (const entry of entries) {
      const found = await runEntry(harness, entry, values.update);
      changes += found.length;
      lines.push(...found);
    }
  } finally {
    await harness.close();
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

/** Builds one entry, compares it, and returns a line per change. */
async function runEntry(harness: Harness, entry: Entry, update: boolean): Promise<string[]> {
  const fixture = buildFixture(entry.recipe);
  const summary = summarise(entry, fixture);
  const textPath = join(GOLDEN_DIR, `${entry.name}.txt`);
  const pngPath = join(GOLDEN_DIR, `${entry.name}.png`);
  const out: string[] = [];

  const oldText = await readFile(textPath, 'utf8').catch(() => undefined);
  if (oldText === undefined) {
    out.push(`${entry.name}  new summary`);
  } else {
    const fields = diffFields(oldText, summary);
    if (fields.length > 0) {
      out.push(`${entry.name}  ${fields.join(', ')}`);
    }
  }

  const game = await harness.open({
    saveText: fixture.text,
    params: {},
    width: WIDTH,
    height: HEIGHT,
  });
  let png: Buffer;
  try {
    png = await game.page.screenshot();
    for (const error of game.errors.slice(0, 3)) {
      out.push(`${entry.name}  page error: ${error.split('\n')[0] ?? ''}`);
    }
  } finally {
    await game.page.close();
  }

  const oldPng = await readFile(pngPath).catch(() => undefined);
  if (oldPng === undefined) {
    out.push(`${entry.name}  new image`);
  } else {
    const diff = await compareImages(harness, oldPng, png);
    const share = diff.changed / Math.max(1, diff.total);
    if (diff.sizeMismatch || share > PIXEL_TOLERANCE) {
      const diffPath = join(DIFF_DIR, `${entry.name}-diff.png`);
      await mkdir(DIFF_DIR, { recursive: true });
      if (diff.diff !== '') {
        await writeFile(diffPath, Buffer.from(diff.diff, 'base64'));
      }
      out.push(
        diff.sizeMismatch
          ? `${entry.name}  image size changed`
          : `${entry.name}  image ${(share * 100).toFixed(2)}% (${displayPath(diffPath)})`,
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
function summarise(entry: Entry, fixture: ReturnType<typeof buildFixture>): string {
  const { city } = fixture.save;
  const rows: [string, string][] = [
    ['seed', String(entry.recipe.seed)],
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
