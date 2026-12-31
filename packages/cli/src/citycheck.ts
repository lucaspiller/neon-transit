// yarn citycheck [--seeds 200] [--from 1] [--jobs N] [--check <id>] [--timeout 20] [--verbose]
// Generates and validates many seeds in parallel: the plan's "test over 200 seeds".
// Road Lab's rule breaks are listed by seed and by message, with the nodes and
// roads they name in city coordinates; any one fails its seed.
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { CityCheck, CityProblem } from '@neon-transit/citygen';
import { CITY_CHECKS, generateCity, validateCity } from '@neon-transit/citygen';
import { formatTable, parseInteger, runMain, UserError, withUsage } from './common.ts';

const USAGE =
  'yarn citycheck [--seeds 200] [--from 1] [--jobs N] [--check <id>] [--timeout 20] [--verbose]';
/** Problems kept per check per seed; enough for --verbose. */
const PROBLEM_LIMIT = 5;
const VERBOSE_PROBLEMS = 5;
const FIRST_SEEDS = 5;
/** Seeds shown per Road Lab message. */
const EXAMPLES = 3;

interface Job {
  readonly checks: readonly CityCheck[] | undefined;
}

interface SeedResult {
  readonly seed: number;
  readonly generateMs: number;
  readonly checkMs: number;
  readonly lots: number;
  readonly edges: number;
  readonly districts: number;
  readonly problems: readonly CityProblem[];
  /** The generator threw: its first line. */
  readonly crash?: string;
}

/** Worker side: a seed number in, a result out, until the main thread closes the port. */
function serve(): void {
  const port = parentPort;
  if (port === null) {
    return;
  }
  const { checks } = workerData as Job;
  port.on('message', (seed: number) => {
    let result: SeedResult;
    const began = performance.now();
    try {
      const city = generateCity(seed);
      const generated = performance.now();
      const problems = validateCity(city, {
        limit: PROBLEM_LIMIT,
        ...(checks === undefined ? {} : { checks }),
      });
      result = {
        seed,
        generateMs: generated - began,
        checkMs: performance.now() - generated,
        lots: city.lots.block.length,
        edges: city.edges.from.length,
        districts: city.districts.name.length,
        problems,
      };
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      result = {
        seed,
        generateMs: performance.now() - began,
        checkMs: 0,
        lots: 0,
        edges: 0,
        districts: 0,
        problems: [],
        crash: text.split('\n').slice(0, 2).join(' '),
      };
    }
    port.postMessage(result);
  });
}

/**
 * Runs the seeds on `jobs` workers. A seed still running after `timeoutMs` is skipped: its worker
 * is stopped (generation can't be interrupted otherwise), a message printed, and a fresh worker
 * takes the next seed.
 */
async function runSeeds(
  seeds: number[],
  jobs: number,
  job: Job,
  timeoutMs: number,
): Promise<{ results: SeedResult[]; timedOut: number[] }> {
  const queue = [...seeds];
  const results: SeedResult[] = [];
  const timedOut: number[] = [];
  const workers = Array.from({ length: jobs }, async () => {
    let worker = new Worker(new URL(import.meta.url), { workerData: job });
    try {
      for (let seed = queue.shift(); seed !== undefined; seed = queue.shift()) {
        const sent = seed;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await new Promise<SeedResult | undefined>((resolve, reject) => {
          worker.once('message', resolve);
          worker.once('error', (error: Error) => {
            reject(new Error(`worker died on seed ${String(sent)}: ${error.message}`));
          });
          timer = setTimeout(() => {
            resolve(undefined);
          }, timeoutMs);
          worker.postMessage(sent);
        });
        clearTimeout(timer);
        worker.removeAllListeners('error');
        worker.removeAllListeners('message');
        if (result === undefined) {
          timedOut.push(sent);
          process.stderr.write(
            `seed ${String(sent)}: still running after ${String(timeoutMs / 1000)} s, skipped\n`,
          );
          await worker.terminate();
          worker = new Worker(new URL(import.meta.url), { workerData: job });
        } else {
          results.push(result);
        }
      }
    } finally {
      await worker.terminate();
    }
  });
  await Promise.all(workers);
  return {
    results: results.sort((a, b) => a.seed - b.seed),
    timedOut: timedOut.sort((a, b) => a - b),
  };
}

function stats(values: readonly number[]): {
  min: number;
  median: number;
  p95: number;
  max: number;
  avg: number;
} {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const sum = sorted.reduce((total, v) => total + v, 0);
  return {
    min: sorted[0] ?? 0,
    median: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1] ?? 0,
    avg: sorted.length === 0 ? 0 : sum / sorted.length,
  };
}

/** "node 938 (1444, 1614), road 12 (1460, 1600)". */
function formatPlaces(problem: CityProblem): string {
  return (problem.places ?? [])
    .map((p) => `${p.kind} ${String(p.id)} (${p.x.toFixed(0)}, ${p.y.toFixed(0)})`)
    .join(', ');
}

const roadLabProblems = (result: SeedResult): CityProblem[] =>
  result.problems.filter((p) => p.check === 'roadlab');

/** Road Lab problems by seed, then by message with a few places each, most common first. */
function roadLabReport(results: readonly SeedResult[]): string[] {
  const counts = results.map((r) => `${String(r.seed)}:${String(roadLabProblems(r).length)}`);
  const total = results.reduce((sum, r) => sum + roadLabProblems(r).length, 0);
  const lines = [`Road Lab problems per seed (${String(total)} in all)`, `  ${counts.join(' ')}`];
  const byMessage = new Map<string, { seed: number; problem: CityProblem }[]>();
  for (const result of results) {
    for (const problem of roadLabProblems(result)) {
      const list = byMessage.get(problem.message) ?? [];
      list.push({ seed: result.seed, problem });
      byMessage.set(problem.message, list);
    }
  }
  if (byMessage.size > 0) {
    lines.push('Road Lab problems by message');
  }
  for (const [message, list] of [...byMessage].sort((a, b) => b[1].length - a[1].length)) {
    const seeds = new Set(list.map((item) => item.seed));
    lines.push(`  ${String(list.length)} in ${String(seeds.size)} seeds: ${message}`);
    const shown = new Set<number>();
    for (const { seed, problem } of list) {
      if (!shown.has(seed) && shown.size < EXAMPLES) {
        shown.add(seed);
        lines.push(`    seed ${String(seed)}: ${formatPlaces(problem)}`);
      }
    }
  }
  return lines;
}

function formatProblem(problem: CityProblem): string {
  const at =
    problem.x === undefined || problem.y === undefined
      ? ''
      : ` (${problem.x.toFixed(0)}, ${problem.y.toFixed(0)})`;
  return `  ${problem.check}${at}: ${problem.message}`;
}

async function main(args: string[]): Promise<void> {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seeds: { type: 'string', default: '200' },
        from: { type: 'string', default: '1' },
        jobs: { type: 'string' },
        check: { type: 'string', multiple: true },
        timeout: { type: 'string', default: '20' },
        verbose: { type: 'boolean', default: false },
      },
    }),
  );
  const count = parseInteger('seeds', values.seeds, 1, 100_000);
  const from = parseInteger('from', values.from, 0, 0xffffffff - count + 1);
  const jobs = Math.min(
    count,
    values.jobs === undefined
      ? Math.max(1, availableParallelism() - 1)
      : parseInteger('jobs', values.jobs, 1, 256),
  );
  const checks = values.check?.map((id) => {
    if (!(CITY_CHECKS as readonly string[]).includes(id)) {
      throw new UserError(`unknown check "${id}"; checks: ${CITY_CHECKS.join(', ')}`);
    }
    return id as CityCheck;
  });

  const began = performance.now();
  const seeds = Array.from({ length: count }, (_, i) => from + i);
  const timeoutMs = parseInteger('timeout', values.timeout, 1, 86_400) * 1000;
  const { results, timedOut } = await runSeeds(seeds, jobs, { checks }, timeoutMs);
  const wall = performance.now() - began;

  const failing = results.filter((r) => r.problems.length > 0 || r.crash !== undefined);
  const rows: [string, string][] = [
    ['seeds', `${String(count)} (${String(from)}..${String(from + count - 1)})`],
    ['jobs', String(jobs)],
    ['failing', String(failing.length)],
  ];
  if (timedOut.length > 0) {
    rows.push(['timed out', seedList(timedOut)]);
  }
  const crashed = results.filter((r) => r.crash !== undefined).map((r) => r.seed);
  if (crashed.length > 0) {
    rows.push(['crash', seedList(crashed)]);
  }
  for (const check of CITY_CHECKS) {
    if (checks !== undefined && !checks.includes(check) && check !== 'references') {
      continue;
    }
    rows.push([
      check,
      seedList(results.filter((r) => r.problems.some((p) => p.check === check)).map((r) => r.seed)),
    ]);
  }
  const ran = results.filter((r) => r.crash === undefined);
  const ms = (values: number[]): string => {
    const s = stats(values);
    return `avg ${s.avg.toFixed(0)}  p95 ${s.p95.toFixed(0)}  max ${s.max.toFixed(0)}`;
  };
  const spread = (values: number[]): string => {
    const s = stats(values);
    return `min ${String(s.min)}  median ${String(s.median)}  max ${String(s.max)}`;
  };
  rows.push(
    ['generate ms', ms(ran.map((r) => r.generateMs))],
    ['check ms', ms(ran.map((r) => r.checkMs))],
    ['lots', spread(ran.map((r) => r.lots))],
    ['edges', spread(ran.map((r) => r.edges))],
    ['districts', spread(ran.map((r) => r.districts))],
    ['wall', `${(wall / 1000).toFixed(1)} s`],
  );
  const lines = [formatTable(rows)];
  if (checks === undefined || checks.includes('roadlab')) {
    lines.push(...roadLabReport(ran));
  }
  if (values.verbose) {
    for (const result of failing) {
      lines.push(`seed ${String(result.seed)}`);
      if (result.crash !== undefined) {
        lines.push(`  crash: ${result.crash}`);
      }
      // Every Road Lab problem, then the first few of the rest.
      const roadLab = roadLabProblems(result).sort((a, b) => a.message.localeCompare(b.message));
      lines.push(...roadLab.map((p) => `  roadlab: ${p.message} ${formatPlaces(p)}`));
      const others = result.problems.filter((p) => p.check !== 'roadlab');
      lines.push(...others.slice(0, VERBOSE_PROBLEMS).map(formatProblem));
      if (others.length > VERBOSE_PROBLEMS) {
        lines.push(`  ...`);
      }
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  if (failing.length > 0) {
    process.exitCode = 1;
  }
}

/** "3  4 17 22": how many seeds, then the first few. */
function seedList(seeds: readonly number[]): string {
  const first = seeds.slice(0, FIRST_SEEDS).join(' ');
  return seeds.length === 0
    ? '0'
    : `${String(seeds.length)}  ${first}${seeds.length > FIRST_SEEDS ? ' ...' : ''}`;
}

if (isMainThread) {
  runMain(main);
} else {
  serve();
}
