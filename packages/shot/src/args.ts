import { basename, extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** Yarn runs scripts from the root; INIT_CWD is where the person typed the command. */
export const CALLER_CWD = process.env['INIT_CWD'] ?? process.cwd();

export function resolveFromCaller(path: string): string {
  return resolve(CALLER_CWD, path);
}

/** Relative to the caller when inside it, so printed paths stay short. */
export function displayPath(path: string): string {
  const rel = relative(CALLER_CWD, path);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? path : rel;
}

export function parseSize(text: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(text);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  if (match === null || width < 1 || height < 1 || width > 8192 || height > 8192) {
    throw new Error(`Bad --size "${text}" (expected WxH, e.g. 1600x1200)`);
  }
  return { width, height };
}

export function parseTick(text: string): number {
  const tick = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(tick)) {
    throw new Error(`Bad --tick "${text}" (expected a whole number)`);
  }
  return tick;
}

/** shots/map-<save>[-HHMM].png under the repo root. */
export function defaultShotPath(savePath: string, time: string | undefined): string {
  const name = basename(savePath, extname(savePath));
  const suffix = time === undefined ? '' : `-${time.replace(':', '').padStart(4, '0')}`;
  return resolve(REPO_ROOT, 'shots', `map-${name}${suffix}.png`);
}

/** First line only: Playwright errors carry multi-line call logs. */
export function oneLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split('\n')[0]?.trim() ?? text;
}

export function parseSeed(text: string): number {
  const seed = Number(text);
  if (!/^\d+$/.test(text) || seed > 0xffffffff) {
    throw new Error(`Bad --seed "${text}" (expected a whole number below 2^32)`);
  }
  return seed;
}

/** "1-20", "3,7,9" or a mix ("1-5,9"), in order, without repeats. */
export function parseSeeds(text: string): number[] {
  const seeds: number[] = [];
  for (const part of text.split(',')) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    const first = Number(match?.[1]);
    const last = match?.[2] === undefined ? first : Number(match[2]);
    if (match === null || last < first || last - first >= 1000 || last > 0xffffffff) {
      throw new Error(`Bad --seeds "${text}" (expected e.g. 1-20 or 3,7,9)`);
    }
    for (let seed = first; seed <= last; seed++) {
      if (!seeds.includes(seed)) {
        seeds.push(seed);
      }
    }
  }
  return seeds;
}

/** shots/map-seed-<N>[-<overlay>].png under the repo root; landuse is the default. */
export function defaultSeedShotPath(seed: number, overlay: string): string {
  const suffix = overlay === 'landuse' ? '' : `-${overlay}`;
  return resolve(REPO_ROOT, 'shots', `map-seed-${String(seed)}${suffix}.png`);
}

/** shots/sheet-<seeds>[-<overlay>].png under the repo root. */
export function defaultSheetPath(seedsText: string, overlay: string): string {
  const suffix = overlay === 'landuse' ? '' : `-${overlay}`;
  return resolve(REPO_ROOT, 'shots', `sheet-${seedsText.replaceAll(',', '_')}${suffix}.png`);
}

export const OVERLAYS = ['landuse', 'districts', 'plain', 'traffic', 'demand'] as const;

export function parseOverlay(text: string): string {
  if (!(OVERLAYS as readonly string[]).includes(text)) {
    throw new Error(`Bad --overlay "${text}" (expected ${OVERLAYS.join(', ')})`);
  }
  return text;
}

/** x,y,span in metres: where the map looks and how much it shows. */
export function parseView(text: string): string {
  const parts = text.split(',').map(Number);
  if (parts.length !== 3 || !parts.every(Number.isFinite) || (parts[2] ?? 0) <= 0) {
    throw new Error(`Bad --view "${text}" (expected x,y,span in metres, e.g. 1500,1500,600)`);
  }
  return text;
}
