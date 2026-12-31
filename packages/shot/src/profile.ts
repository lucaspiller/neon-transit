import { writeFile } from 'node:fs/promises';
import type { Page } from 'playwright';

/** A V8 CPU profile, as Chrome's Profiler gives it (open it in DevTools' Performance panel). */
export interface CpuProfile {
  readonly nodes: readonly {
    readonly id: number;
    readonly callFrame: { functionName: string; url: string; lineNumber: number };
    readonly children?: readonly number[];
  }[];
  readonly startTime: number;
  readonly endTime: number;
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}

/** Microseconds between samples: fine enough for frames, small enough to keep the file light. */
const SAMPLE_US = 200;

/** A stopped profile, and with a trace, the summary of its main thread's longest tasks. */
export interface ProfileResult {
  readonly profile: CpuProfile;
  readonly trace: string[] | undefined;
}

/** What a trace records: the timeline (tasks, frames, messages), GPU work and V8's. */
const TRACE_CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'toplevel',
  'v8',
  'gpu',
];

/**
 * Starts profiling the page's main thread (not its workers), with `trace` a Chrome trace of
 * every thread too; the function it returns stops, writing the trace to the path it is given.
 */
export async function startProfile(
  page: Page,
  trace: boolean,
): Promise<(tracePath?: string) => Promise<ProfileResult>> {
  const browser = page.context().browser();
  const session = await page.context().newCDPSession(page);
  await session.send('Profiler.enable');
  await session.send('Profiler.setSamplingInterval', { interval: SAMPLE_US });
  await session.send('Profiler.start');
  const tracing = trace && browser !== null;
  if (tracing) {
    await browser.startTracing(page, { categories: TRACE_CATEGORIES });
  }
  return async (tracePath) => {
    const { profile } = await session.send('Profiler.stop');
    await session.detach();
    let summary: string[] | undefined;
    if (tracing && tracePath !== undefined) {
      const text = (await browser.stopTracing()).toString('utf8');
      await writeFile(tracePath, text);
      summary = traceSummary(JSON.parse(text) as TraceFile);
    }
    return { profile: profile as unknown as CpuProfile, trace: summary };
  };
}

interface TraceEvent {
  readonly ph: string;
  readonly name: string;
  readonly pid: number;
  readonly tid: number;
  readonly ts: number;
  readonly dur?: number;
  readonly args?: { readonly name?: string; readonly data?: { readonly functionName?: string } };
}

type TraceFile = { readonly traceEvents: readonly TraceEvent[] } | readonly TraceEvent[];

/** Tasks on the page's main thread longer than this, in ms, go in the summary. */
const LONG_TASK_MS = 50;

/**
 * The main thread's long tasks by what ran deepest in them that took most of the task (a
 * frame's commit waiting on the GPU, a worker's message, a timer), summed: what blocked it.
 */
export function traceSummary(file: TraceFile, count = 12): string[] {
  const events = 'traceEvents' in file ? file.traceEvents : file;
  const main = events.find(
    (e) => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain',
  );
  if (main === undefined) {
    return ['  no renderer main thread in the trace'];
  }
  const slices = events
    .filter((e) => e.pid === main.pid && e.tid === main.tid && e.ph === 'X' && e.dur !== undefined)
    .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  const tasks = new Map<string, { ms: number; count: number }>();
  let busy = 0;
  for (let i = 0; i < slices.length; i++) {
    const task = slices[i];
    if (task?.name !== 'RunTask' || (task.dur ?? 0) < LONG_TASK_MS * 1000) {
      continue;
    }
    const end = task.ts + (task.dur ?? 0);
    // The deepest slice inside it that still takes most of it.
    let what = task.name;
    for (let j = i + 1; j < slices.length; j++) {
      const inner = slices[j];
      if (inner === undefined || inner.ts >= end) {
        break;
      }
      if ((inner.dur ?? 0) >= (task.dur ?? 0) * 0.6) {
        // A script's slice names its function.
        const fn = inner.args?.data?.functionName;
        what = fn === undefined || fn === '' ? inner.name : `${inner.name} ${fn}`;
      }
    }
    const ms = (task.dur ?? 0) / 1000;
    busy += ms;
    const known = tasks.get(what) ?? { ms: 0, count: 0 };
    tasks.set(what, { ms: known.ms + ms, count: known.count + 1 });
  }
  return [
    `  main-thread tasks over ${String(LONG_TASK_MS)} ms: ${busy.toFixed(0)} ms`,
    ...[...tasks]
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, count)
      .map(
        ([name, { ms, count: n }]) =>
          `  ${ms.toFixed(0).padStart(6)} ms  ${String(n).padStart(4)}×  ${name}`,
      ),
  ];
}

/**
 * The functions that took the most time, `count` of each: by their own time, and by their
 * time with all they called. A line is milliseconds, share of the profile, name and place.
 */
export function profileSummary(profile: CpuProfile, count = 15): string[] {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map<number, number>();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) {
      parent.set(child, node.id);
    }
  }
  const name = (id: number): string => {
    const frame = byId.get(id)?.callFrame;
    if (frame === undefined) {
      return '?';
    }
    const file = frame.url.split('/').slice(-2).join('/').replace(/\?.*$/, '');
    return `${frame.functionName || '(anonymous)'} ${file}:${String(frame.lineNumber + 1)}`;
  };
  const own = new Map<string, number>();
  const within = new Map<string, number>();
  let all = 0;
  profile.samples.forEach((id, i) => {
    const us = profile.timeDeltas[i] ?? 0;
    all += us;
    own.set(name(id), (own.get(name(id)) ?? 0) + us);
    // Once per function on the stack, however deep it recurses.
    const seen = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const key = name(at);
      if (!seen.has(key)) {
        seen.add(key);
        within.set(key, (within.get(key) ?? 0) + us);
      }
    }
  });
  const top = (times: Map<string, number>): string[] =>
    [...times]
      .filter(([key]) => !key.startsWith('(root)'))
      .sort((a, b) => b[1] - a[1])
      .slice(0, count)
      .map(
        ([key, us]) =>
          `  ${(us / 1000).toFixed(0).padStart(6)} ms ${((100 * us) / Math.max(1, all)).toFixed(1).padStart(5)}%  ${key}`,
      );
  return [
    `profile  ${(all / 1000).toFixed(0)} ms sampled`,
    ' own time',
    ...top(own),
    ' with what it called',
    ...top(within),
  ];
}
