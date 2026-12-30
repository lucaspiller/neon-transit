import { afterEach, describe, expect, test, vi } from 'vitest';
import type { City } from '@neon-transit/core';
import { Object3D } from 'three/webgpu';
import { LodUnits, LodWorkers } from './lod.ts';

/** A stand-in worker: remembers what it was sent, and fails when told. */
class FakeWorker {
  onerror: ((event: { message: string }) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly sent: unknown[] = [];
  postMessage(message: unknown): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.sent.length = 0;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('LodWorkers', () => {
  test('a job the worker throws on is let go, not asked again, and counted', () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const worker = new FakeWorker();
    const workers = new LodWorkers({} as City, [worker as unknown as Worker], 1);
    const units = new LodUnits(new Object3D(), { from: [0, 100], make: () => undefined }, workers);
    // Built coarse only; the fine level is for a worker.
    units.add([0, 0, 0, 1, 1, 1], [undefined, new Object3D()], (level) => ({
      kind: 'terrain',
      chunk: 0,
      level,
    }));

    units.update([0, 0, 0]);
    workers.dispatch();
    expect(worker.sent).toHaveLength(1);
    expect(workers.settled).toBe(false);

    worker.onerror?.({ message: 'boom' });
    expect(workers.settled).toBe(true);
    expect(workers.failed).toBe(1);

    // The coarse level stands in for good: nothing offered again.
    units.update([0, 0, 0]);
    workers.dispatch();
    expect(worker.sent).toHaveLength(1);
    expect(workers.settled).toBe(true);
  });
});
