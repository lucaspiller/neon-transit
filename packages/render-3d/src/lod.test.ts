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

  test("an edit's jobs go first, and a level built before the edit is dropped", () => {
    vi.stubGlobal('Worker', FakeWorker);
    const worker = new FakeWorker();
    const workers = new LodWorkers({} as City, [worker as unknown as Worker], 1);
    const made: number[] = [];
    const units = new LodUnits(
      new Object3D(),
      {
        from: [0, 100],
        make: (_u, level) => {
          made.push(level);
          return new Object3D();
        },
      },
      workers,
    );
    const coarse = new Object3D();
    units.add(
      [0, 0, 0, 1, 1, 1],
      [undefined, coarse],
      (level) => ({ kind: 'terrain', chunk: 0, level }),
      7,
    );
    expect(units.find(7)).toBe(0);
    units.update([0, 0, 0]);
    workers.dispatch();
    expect(worker.sent).toEqual([{ lod: { kind: 'terrain', chunk: 0, level: 0 } }]);

    // The city is edited while the fine level builds: the edit's job waits for the worker.
    const edited = new Object3D();
    void workers.run({ kind: 'terrain', chunk: 0, level: 1 });
    units.replace(0, [0, 0, 0, 1, 1, 1], [undefined, edited]);
    expect(coarse.parent).toBeNull();
    expect(edited.visible).toBe(true);
    worker.onmessage?.({ data: { lod: { kind: 'terrain', chunk: {} }, bytes: 0 } });
    // The edit's job went next; the old city's fine level isn't made once let in.
    expect(worker.sent.at(-1)).toEqual({ lod: { kind: 'terrain', chunk: 0, level: 1 } });
    workers.dispatch();
    expect(made).toEqual([]);
  });

  test('levels that come back are let in nearest first, a few megabytes a frame', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const pool = [new FakeWorker(), new FakeWorker(), new FakeWorker()];
    const workers = new LodWorkers({} as City, pool as unknown as Worker[], 3);
    const made: number[] = [];
    const units = new LodUnits(
      new Object3D(),
      {
        from: [0, 1000],
        make: (u) => {
          made.push(u);
          return new Object3D();
        },
      },
      workers,
    );
    for (const x of [0, 200, 400]) {
      units.add([x, 0, 0, x + 1, 1, 1], [undefined, new Object3D()], () => ({
        kind: 'terrain',
        chunk: x,
        level: 0,
      }));
    }
    units.update([0, 0, 0]);
    workers.dispatch();
    // Back farthest first, each 5 MB: held till the next frame, then the nearest alone.
    const reply = (worker: FakeWorker | undefined): void => {
      worker?.onmessage?.({ data: { lod: { kind: 'terrain', chunk: {} }, bytes: 5_000_000 } });
    };
    const byChunk = (chunk: number): FakeWorker | undefined =>
      pool.find((w) => JSON.stringify(w.sent.at(-1)).includes(`"chunk":${String(chunk)},`));
    reply(byChunk(400));
    reply(byChunk(200));
    reply(byChunk(0));
    expect(made).toEqual([]);
    expect(workers.settled).toBe(false);
    workers.dispatch();
    expect(made).toEqual([0]);
    workers.dispatch();
    expect(made).toEqual([0, 1]);
    workers.dispatch();
    expect(made).toEqual([0, 1, 2]);
    expect(workers.settled).toBe(true);
  });

  test("prepare builds the nearest units' missing levels at once, and keeps them", async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const worker = new FakeWorker();
    const workers = new LodWorkers({} as City, [worker as unknown as Worker], 1);
    const units = new LodUnits(
      new Object3D(),
      { from: [0, 100, 400], make: () => new Object3D() },
      workers,
    );
    for (const x of [0, 1000]) {
      units.add([x, 0, 0, x + 1, 1, 1], [undefined, undefined, new Object3D()], (level) => ({
        kind: 'terrain',
        chunk: x,
        level,
      }));
    }
    const preparing = units.prepare([0, 0, 0], 1);
    // The nearest unit's two finer levels, one after another on the one worker.
    for (let level = 0; level < 2; level++) {
      expect(worker.sent.at(-1)).toEqual({ lod: { kind: 'terrain', chunk: 0, level } });
      worker.onmessage?.({ data: { lod: { kind: 'terrain', chunk: {} }, bytes: 0 } });
    }
    const made = await preparing;
    expect(made).toHaveLength(2);
    expect(made.every((object) => !object.visible && object.parent !== null)).toBe(true);
    expect(worker.sent).toHaveLength(2);
    // Built already: the camera coming near asks for nothing.
    units.update([0, 0, 0]);
    workers.dispatch();
    expect(worker.sent).toHaveLength(2);
  });
});
