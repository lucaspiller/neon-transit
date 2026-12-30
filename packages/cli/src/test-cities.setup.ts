import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { TestProject } from 'vitest/node';
import { SHARED_SEEDS } from '@neon-transit/citygen/test-cities.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
/** Inside node_modules, which git ignores. */
const cacheDir = join(root, 'node_modules/.cache/neon-transit/test-cities');
/** What a city is worked out from: the generator, Road Lab and core, and the codec and worker here. */
const sources = ['packages/citygen/src', 'packages/roadlab/src', 'packages/core/src'];
const extras = [
  'packages/cli/src/test-cities.worker.ts',
  'packages/cli/src/test-cities.setup.ts',
  'yarn.lock',
];

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
    )
    .sort();
}

/** Hash of every file a city depends on, so any source change gives a different key. */
function sourceHash(): string {
  const hash = createHash('sha256');
  hash.update(`${process.version}\0${SHARED_SEEDS.join(',')}\0`);
  const files = [
    ...sources.flatMap((dir) => filesUnder(join(root, dir))),
    ...extras.map((f) => join(root, f)),
  ];
  for (const file of files) {
    hash.update(`${file.slice(root.length)}\0`);
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

async function generate(seed: number): Promise<string> {
  const url = new URL('./test-cities.worker.ts', import.meta.url);
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(url, { workerData: seed });
    worker.once('message', resolve);
    worker.once('error', reject);
  });
}

function read(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Vitest global setup: gives every test file the shared test cities, one worker thread per seed.
 * Cities are kept on disk under a hash of the sources they come from, so they're only generated
 * again after one of those changes; a changed source is a different key, never a stale city.
 */
export default async function setup(project: TestProject): Promise<void> {
  const key = sourceHash();
  const dir = join(cacheDir, key);
  mkdirSync(dir, { recursive: true });
  const encoded = await Promise.all(
    SHARED_SEEDS.map(async (seed) => {
      const file = join(dir, `${String(seed)}.json`);
      const known = read(file);
      if (known !== undefined && known !== '') {
        return known;
      }
      const city = await generate(seed);
      // Written under a temporary name then moved, so a run beside this one never reads half a file.
      const temporary = `${file}.${String(process.pid)}.tmp`;
      writeFileSync(temporary, city);
      renameSync(temporary, file);
      return city;
    }),
  );
  // Caches of earlier sources are of no use again.
  for (const old of readdirSync(cacheDir)) {
    if (old !== key) {
      rmSync(join(cacheDir, old), { recursive: true, force: true });
    }
  }
  project.provide(
    'cities',
    Object.fromEntries(SHARED_SEEDS.map((seed, i) => [String(seed), encoded[i] ?? ''])),
  );
}
