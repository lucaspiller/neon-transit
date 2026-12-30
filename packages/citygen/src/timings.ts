/**
 * Where generating a city spends its time: milliseconds per stage and counts of the work done
 * (layouts, fix rounds, problems). Off unless CITYGEN_TIMINGS=1 in Node, or a sink is set; when
 * off, a stage or count is one check of a variable, with no clock read and nothing allocated. It
 * never touches the random numbers or the city.
 */

export interface CityTimings {
  readonly seed: number;
  /** The whole of generateCity, milliseconds. */
  ms: number;
  /** Milliseconds per stage, in the order the stages first ran. */
  readonly stages: Record<string, number>;
  readonly counts: Record<string, number>;
}

/** The clock, and process and console as far as they exist: a browser has no process. */
const host = globalThis as unknown as {
  readonly performance: { now(): number };
  readonly process?: { readonly env?: Readonly<Record<string, string | undefined>> };
  readonly console?: { error(line: string): void };
};

/** With CITYGEN_TIMINGS=1 every city prints one JSON line to stderr. */
const fromEnv = host.process?.env?.['CITYGEN_TIMINGS'] === '1';
let sink: ((timings: CityTimings) => void) | undefined = fromEnv
  ? (timings) => host.console?.error(JSON.stringify(timings))
  : undefined;
let current: CityTimings | undefined;
let began = 0;
let last = 0;

/** Sends every city's timings to `to` instead, or turns timings off with undefined. */
export function setTimingsSink(to: ((timings: CityTimings) => void) | undefined): void {
  sink = to;
}

export function startTimings(seed: number): void {
  if (sink === undefined) {
    return;
  }
  current = { seed, ms: 0, stages: {}, counts: {} };
  began = last = host.performance.now();
}

/** Ends the stage called `name` here: the time since the last stage ended is added to it. */
export function stage(name: string): void {
  if (current === undefined) {
    return;
  }
  const now = host.performance.now();
  current.stages[name] = (current.stages[name] ?? 0) + now - last;
  last = now;
}

export function count(name: string, by = 1): void {
  if (current === undefined) {
    return;
  }
  current.counts[name] = (current.counts[name] ?? 0) + by;
}

export function endTimings(): void {
  if (current === undefined) {
    return;
  }
  current.ms = host.performance.now() - began;
  const done = current;
  current = undefined;
  sink?.(done);
}
