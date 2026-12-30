import { Worker } from 'node:worker_threads';
import type { TestProject } from 'vitest/node';
import { SHARED_SEEDS } from '@neon-transit/citygen/test-cities.ts';

/** Vitest global setup: generates the shared test cities once, one worker thread per seed. */
export default async function setup(project: TestProject): Promise<void> {
  const url = new URL('./test-cities.worker.ts', import.meta.url);
  const encoded = await Promise.all(
    SHARED_SEEDS.map(
      async (seed) =>
        new Promise<string>((resolve, reject) => {
          const worker = new Worker(url, { workerData: seed });
          worker.once('message', resolve);
          worker.once('error', reject);
        }),
    ),
  );
  project.provide(
    'cities',
    Object.fromEntries(SHARED_SEEDS.map((seed, i) => [String(seed), encoded[i] ?? ''])),
  );
}
