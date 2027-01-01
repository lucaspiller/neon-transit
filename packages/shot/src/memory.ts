import { execFileSync } from 'node:child_process';
import type { CDPSession, Page } from 'playwright';

interface HeapUsage {
  readonly usedSize: number;
  /** Bytes outside the heap: array buffers (typed arrays) and the like. */
  readonly backingStorageSize: number;
}

interface Attached {
  readonly sessionId: string;
  readonly targetInfo: { readonly type: string; readonly url: string };
}

const MB = 1024 * 1024;

/** The largest parts of the 3D scene listed. */
const SCENE_PARTS = 12;

/** A part of the 3D scene, as neonTransit.sceneMemory() gives it (see render-3d's sceneMemory). */
interface SceneMemoryRow {
  readonly name: string;
  readonly objects: number;
  readonly geometryBytes: number;
}

const mb = (bytes: number): string => `${(bytes / MB).toFixed(0).padStart(5)} MB`;

/**
 * Sends `method` to a worker through the page's session (workers have no session of their own
 * in Playwright): the old, unflattened way, a message wrapped in another.
 */
class WorkerCalls {
  private next = 1;
  private readonly waiting = new Map<number, (result: unknown) => void>();

  private readonly session: CDPSession;

  constructor(session: CDPSession) {
    this.session = session;
    session.on('Target.receivedMessageFromTarget', (event: { message: string }) => {
      const message = JSON.parse(event.message) as { id?: number; result?: unknown };
      if (message.id !== undefined) {
        this.waiting.get(message.id)?.(message.result);
        this.waiting.delete(message.id);
      }
    });
  }

  async call<T>(sessionId: string, method: string): Promise<T> {
    const id = this.next++;
    const answer = new Promise<T>((resolve) => {
      this.waiting.set(id, (result) => {
        resolve(result as T);
      });
    });
    await this.session.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id, method }),
    });
    return answer;
  }
}

/** The name a worker goes by: its script's, without the path and query. */
function workerName(url: string): string {
  return (url.split('/').pop() ?? url).split('?')[0]?.replace(/\.worker\.\w+$/, '') ?? url;
}

/**
 * What the page holds in memory after a garbage collection: per thread (the page and each
 * worker) its JS heap and the buffers outside it (typed arrays), and per Chrome process its
 * resident memory (the GPU process holds what the page has uploaded). Lines for the output.
 */
export async function measureMemory(page: Page): Promise<string[]> {
  const session = await page.context().newCDPSession(page);
  const workers: Attached[] = [];
  session.on('Target.attachedToTarget', (event: Attached) => {
    workers.push(event);
  });
  const calls = new WorkerCalls(session);
  // Already-running workers are attached (and reported) before this returns.
  await session.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: false,
  });
  const rows: [string, HeapUsage][] = [];
  await session.send('HeapProfiler.collectGarbage');
  rows.push(['page', await session.send('Runtime.getHeapUsage')]);
  for (const worker of workers.filter((w) => w.targetInfo.type === 'worker')) {
    await calls.call(worker.sessionId, 'HeapProfiler.collectGarbage');
    rows.push([
      workerName(worker.targetInfo.url),
      await calls.call<HeapUsage>(worker.sessionId, 'Runtime.getHeapUsage'),
    ]);
  }
  await session.send('Target.setAutoAttach', {
    autoAttach: false,
    waitForDebuggerOnStart: false,
  });
  await session.detach();

  const lines = rows.map(
    ([name, usage]) =>
      `  ${name.padEnd(14)} heap ${mb(usage.usedSize)}  buffers ${mb(usage.backingStorageSize)}`,
  );
  const heap = rows.reduce((sum, [, u]) => sum + u.usedSize, 0);
  const buffers = rows.reduce((sum, [, u]) => sum + u.backingStorageSize, 0);
  lines.push(`  ${'all threads'.padEnd(14)} heap ${mb(heap)}  buffers ${mb(buffers)}`);

  const parts = await page.evaluate<SceneMemoryRow[]>('neonTransit.sceneMemory()');
  const total = parts.reduce((sum, p) => sum + p.geometryBytes, 0);
  if (parts.length > 0) {
    lines.push(`  3D scene arrays ${mb(total)}, the largest:`);
  }
  for (const part of parts.slice(0, SCENE_PARTS)) {
    lines.push(`    ${mb(part.geometryBytes)}  ${part.name} (${String(part.objects)})`);
  }

  const browser = page.context().browser();
  if (browser !== null) {
    const system = await browser.newBrowserCDPSession();
    const { processInfo } = (await system.send('SystemInfo.getProcessInfo')) as {
      processInfo: { type: string; id: number }[];
    };
    await system.detach();
    const resident = new Map<string, number>();
    for (const { type, id } of processInfo) {
      // ps gives kilobytes; a process gone since is left out.
      let kb: number;
      try {
        kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(id)], { encoding: 'utf8' }));
      } catch {
        continue;
      }
      const name = type === 'renderer' ? 'renderers' : (type.split('.').pop() ?? type);
      resident.set(name, (resident.get(name) ?? 0) + kb * 1024);
    }
    for (const [name, bytes] of [...resident].sort((a, b) => b[1] - a[1])) {
      lines.push(`  ${name.padEnd(14)} resident ${mb(bytes)}`);
    }
  }
  return lines;
}
