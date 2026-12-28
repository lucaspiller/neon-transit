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
