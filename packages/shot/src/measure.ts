// Timing and environment for `yarn shot city --poses ... --measure N`.
// Frame cost comes from cityPage.measureSync: frames drawn back to back, each
// waiting for the GPU (queue.onSubmittedWorkDone), so it is CPU plus GPU per
// frame, not pinned to vsync and not the (headless-broken) timestamp queries.
import { execFile } from 'node:child_process';
import { cpus, loadavg, totalmem } from 'node:os';
import { promisify } from 'node:util';
import type { Browser, Page } from 'playwright';
import { REPO_ROOT } from './args.ts';

const run = promisify(execFile);

/** What cityPage.measureSync returns (packages/game/src/city/main.ts). */
export interface SyncTiming {
  readonly frames: number;
  readonly cpuMs: readonly number[];
  readonly totalMs: readonly number[];
  readonly drawCalls: number;
  readonly triangles: number;
  readonly shadowCasters: number;
  readonly infoDrawCalls: number;
  readonly infoTriangles: number;
  readonly renderPasses: number;
}

export interface Stats {
  readonly mean: number;
  readonly p50: number;
  readonly p95: number;
  readonly min: number;
  readonly max: number;
  readonly stdev: number;
}

const round = (n: number, digits = 2): number => {
  const k = 10 ** digits;
  return Math.round(n * k) / k;
};

export function stats(values: readonly number[]): Stats {
  const sorted = [...values].sort((p, q) => p - q);
  const n = Math.max(1, sorted.length);
  const mean = sorted.reduce((sum, v) => sum + v, 0) / n;
  const variance = sorted.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n;
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * n))] ?? 0;
  return {
    mean: round(mean),
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    min: round(sorted[0] ?? 0),
    max: round(sorted[sorted.length - 1] ?? 0),
    stdev: round(Math.sqrt(variance)),
  };
}

/** One pose's measured frame cost. */
export interface PoseTiming {
  readonly frames: number;
  /** CPU plus GPU per frame, ms. */
  readonly totalMs: Stats;
  /** CPU submitting the frame, ms. */
  readonly cpuMs: Stats;
  /**
   * Draw calls and triangles the camera sees, counted from the scene graph
   * (visible meshes in the frustum, instances counted) for ONE pass over the
   * scene. The city's static parts are render bundles that renderer.info does
   * not count on replay, so info understates; both are kept.
   */
  readonly drawCalls: number;
  readonly triangles: number;
  /** Visible meshes that cast shadows: most a shadow pass could draw. */
  readonly shadowCasters: number;
  /** renderer.info after the last frame: only what was recorded, not replayed bundles. */
  readonly infoDrawCalls: number;
  readonly infoTriangles: number;
  /** renderer.info.render.frameCalls: render passes in the frame. */
  readonly renderPasses: number;
}

export async function measurePose(page: Page, frames: number, warmup: number): Promise<PoseTiming> {
  const t = await page.evaluate<SyncTiming>(
    `cityPage.measureSync(${String(frames)}, ${String(warmup)})`,
  );
  return {
    frames: t.frames,
    totalMs: stats(t.totalMs),
    cpuMs: stats(t.cpuMs),
    drawCalls: t.drawCalls,
    triangles: t.triangles,
    shadowCasters: t.shadowCasters,
    infoDrawCalls: t.infoDrawCalls,
    infoTriangles: t.infoTriangles,
    renderPasses: t.renderPasses,
  };
}

/** A table row for a pose's timing. */
export function timingLine(name: string, t: PoseTiming): string {
  const n = (v: number, width: number): string => v.toFixed(2).padStart(width);
  return [
    `time     ${name.padEnd(18)}`,
    `mean ${n(t.totalMs.mean, 6)} ms`,
    `p50 ${n(t.totalMs.p50, 6)}`,
    `p95 ${n(t.totalMs.p95, 6)}`,
    `max ${n(t.totalMs.max, 6)}`,
    `sd ${n(t.totalMs.stdev, 5)}`,
    `cpu ${n(t.cpuMs.mean, 5)}`,
    `draws ${String(t.drawCalls).padStart(5)} (casters ${String(t.shadowCasters)}, info ${String(t.infoDrawCalls)})`,
    `tris ${Math.round(t.triangles).toLocaleString('en')}`,
    `passes ${String(t.renderPasses)}`,
  ].join('  ');
}

async function sh(command: string, args: string[]): Promise<string | null> {
  try {
    return (await run(command, args, { cwd: REPO_ROOT, timeout: 20_000 })).stdout.trim();
  } catch {
    return null;
  }
}

/** Hardware, browser and settings behind a set of timings. */
export interface Environment {
  readonly date: string;
  readonly cpu: string | null;
  readonly cores: number;
  readonly memoryGb: number;
  readonly os: string | null;
  readonly gpu: unknown;
  readonly webgpuAdapter: unknown;
  readonly browser: string;
  readonly launchArgs: readonly string[];
  readonly viewport: { width: number; height: number; deviceScaleFactor: number };
  readonly node: string;
  readonly commit: string | null;
  /** Files changed in the checkout, so a number can be traced to its code. */
  readonly dirtyFiles: readonly string[];
  /** Other work on the machine competes for the GPU; 1-minute load average before and after. */
  readonly loadBefore: number;
  loadAfter?: number;
  readonly settings: Readonly<Record<string, unknown>>;
}

/** Reads the environment; call once the page is open (for the adapter). */
export async function environment(
  browser: Browser,
  page: Page,
  launchArgs: readonly string[],
  settings: Readonly<Record<string, unknown>>,
  viewport: { width: number; height: number; deviceScaleFactor: number },
): Promise<Environment> {
  const [cpu, os, displays, commit, status] = await Promise.all([
    sh('sysctl', ['-n', 'machdep.cpu.brand_string']),
    sh('sw_vers', ['-productVersion']),
    sh('system_profiler', ['SPDisplaysDataType', '-json']),
    sh('git', ['rev-parse', 'HEAD']),
    sh('git', ['status', '--porcelain']),
  ]);
  const gpu = ((): unknown => {
    try {
      const list = (
        JSON.parse(displays ?? '{}') as { SPDisplaysDataType?: Record<string, unknown>[] }
      ).SPDisplaysDataType;
      return list?.map((g) => ({
        name: g['sppci_model'],
        cores: g['sppci_cores'],
        vendor: g['spdisplays_vendor'],
        metal: g['spdisplays_mtlgpufamilysupport'],
      }));
    } catch {
      return null;
    }
  })();
  const webgpuAdapter = await page.evaluate<unknown>(
    `(async () => {
      const a = await navigator.gpu.requestAdapter();
      if (a === null) return null;
      const { vendor, architecture, device, description } = a.info;
      return { vendor, architecture, device, description, features: [...a.features].length };
    })()`,
  );
  return {
    date: new Date().toISOString(),
    cpu,
    cores: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    os: os === null ? null : `macOS ${os}`,
    gpu,
    webgpuAdapter,
    browser: `Chromium ${browser.version()} (Playwright channel chromium, headless)`,
    launchArgs,
    viewport,
    node: process.version,
    commit,
    dirtyFiles: (status ?? '').split('\n').filter((l) => l !== ''),
    loadBefore: round(loadavg()[0] ?? 0),
    settings,
  };
}

export function environmentLines(env: Environment): string[] {
  return [
    `machine  ${env.cpu ?? '?'} · ${String(env.cores)} cores · ${String(env.memoryGb)} GB · ${env.os ?? '?'}`,
    `gpu      ${JSON.stringify(env.gpu)} · adapter ${JSON.stringify(env.webgpuAdapter)}`,
    `browser  ${env.browser} · args ${env.launchArgs.join(' ') || '(none)'}`,
    `viewport ${String(env.viewport.width)}x${String(env.viewport.height)} @${String(env.viewport.deviceScaleFactor)}x · load ${String(env.loadBefore)}`,
    `commit   ${env.commit?.slice(0, 10) ?? '?'}${env.dirtyFiles.length > 0 ? ` + ${String(env.dirtyFiles.length)} changed files` : ''}`,
  ];
}
