// yarn bench:roads [--seeds 1,7,42] [--city N] [--runs N] [--only generate,layout,edit] [--json]
// What the road work costs: generateCity stage by stage, one layout of a whole city's streets,
// and an editor edit (move a junction, add a road, remove one) laid out again on a whole city.
// Every figure is the best and the median of --runs runs.
import { cpus, loadavg } from 'node:os';
import { parseArgs } from 'node:util';
import type { CityTimings } from '@neon-transit/citygen';
import { CITY_SIZE, generateCity, setTimingsSink } from '@neon-transit/citygen';
import { cityNetwork, toRoadLab } from '@neon-transit/core';
import { layout } from '@neon-transit/roadlab/geometry.ts';
import type { Layout, Problem } from '@neon-transit/roadlab/geometry.ts';
import { add, length, mix, mul, normal, sub, unit } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import { layoutMemo } from '@neon-transit/roadlab/memo.ts';
import { addRoad, moveNode, removeRoad } from '@neon-transit/roadlab/network.ts';
import type { Network, RoadType, Target } from '@neon-transit/roadlab/network.ts';
import { parseInteger, runMain, UserError, withUsage } from './common.ts';

const USAGE =
  'yarn bench:roads [--seeds 1,7,42] [--city N] [--runs N] [--only generate,layout,edit] [--json]';
const SECTIONS = ['generate', 'layout', 'edit'] as const;
type Section = (typeof SECTIONS)[number];

/** An editor edit, described so a strategy can apply it its own way. */
type Edit =
  | { readonly kind: 'moveNode'; readonly node: number; readonly to: Point }
  | {
      readonly kind: 'addRoad';
      readonly start: Target;
      readonly end: Target;
      readonly type: RoadType;
    }
  | { readonly kind: 'removeRoad'; readonly road: number };

function applyEdit(network: Network, edit: Edit): Network {
  switch (edit.kind) {
    case 'moveNode':
      return moveNode(network, edit.node, edit.to);
    case 'addRoad':
      return addRoad(network, edit.start, edit.end, edit.type);
    case 'removeRoad':
      return removeRoad(network, edit.road);
  }
}

/**
 * A way of laying out the network after an edit, one row per edit in the table. `prepare` gets
 * the network before the edit and is not timed: whatever it keeps from it (a warm memo, an old
 * layout) is what the edit may reuse. The step it returns is timed, and applies the edit and lays
 * the result out, as the editor does on each change. A new way to do it (an incremental layout)
 * is one more entry in STRATEGIES.
 */
interface Strategy {
  readonly name: string;
  prepare(before: Network): (edit: Edit) => Layout;
}

const tolerant = (network: Network, memo?: ReturnType<typeof layoutMemo>): Layout =>
  layout(network, { problems: [], ...(memo !== undefined && { memo }) });

const STRATEGIES: readonly Strategy[] = [
  { name: 'cold', prepare: (before) => (edit) => tolerant(applyEdit(before, edit)) },
  {
    name: 'warm memo',
    prepare: (before) => {
      const memo = layoutMemo();
      tolerant(before, memo);
      return (edit) => tolerant(applyEdit(before, edit), memo);
    },
  },
];

interface Stat {
  readonly best: number;
  readonly median: number;
}

function stat(samples: readonly number[]): Stat {
  const sorted = samples.toSorted((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median =
    sorted.length % 2 === 1
      ? (sorted[mid] ?? 0)
      : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  return { best: sorted[0] ?? 0, median };
}

/** Runs `setup` untimed and the step it returns timed, `runs` times. */
function measure(runs: number, setup: () => () => unknown): Stat {
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const step = setup();
    const began = performance.now();
    step();
    samples.push(performance.now() - began);
  }
  return stat(samples);
}

/**
 * The edits, picked the same way from any city: the junction nearest the middle moves 4 m, a
 * 25 m street branches off the middle of a road at least 60 m long, the nearest one where that
 * breaks no rule (`fits`), and one road at the junction whose other end is a junction too goes.
 */
function edits(network: Network, fits: (edit: Edit) => boolean): { name: string; edit: Edit }[] {
  const middle = toRoadLab(CITY_SIZE / 2, CITY_SIZE / 2);
  const degree = new Int32Array(network.nodes.length);
  for (const road of network.roads) {
    degree[road.a] = (degree[road.a] ?? 0) + 1;
    degree[road.b] = (degree[road.b] ?? 0) + 1;
  }
  const nodeAt = (id: number): Point => network.nodes[id] ?? { x: 0, y: 0 };
  const away = (p: Point): number => length(sub(p, middle));
  let junction = -1;
  network.nodes.forEach((node, id) => {
    if ((degree[id] ?? 0) >= 3 && (junction < 0 || away(node) < away(nodeAt(junction)))) {
      junction = id;
    }
  });
  const branches = network.roads
    .flatMap((road, id) => {
      const a = nodeAt(road.a);
      const b = nodeAt(road.b);
      const mid = mix(a, b, 0.5);
      const side = normal(unit(sub(b, a)));
      return road.type !== 'rail' && length(sub(b, a)) >= 60
        ? [1, -1].map((s) => ({ id, mid, end: add(mid, mul(side, 25 * s)) }))
        : [];
    })
    .sort((p, q) => away(p.mid) - away(q.mid) || p.id - q.id)
    .slice(0, 40)
    .map(({ id, mid, end }) => ({
      id,
      edit: {
        kind: 'addRoad',
        start: { p: mid, edge: { road: id, t: 0.5 } },
        end: { p: end },
        type: 'street',
      } satisfies Edit,
    }));
  const branch = branches.find(({ edit }) => fits(edit));
  const cut = network.roads.findIndex(
    (road) =>
      (road.a === junction && (degree[road.b] ?? 0) >= 3) ||
      (road.b === junction && (degree[road.a] ?? 0) >= 3),
  );
  if (junction < 0 || branch === undefined || cut < 0) {
    throw new UserError('This city has no junction, road to branch off or road to remove');
  }
  return [
    {
      name: `move junction ${String(junction)}`,
      edit: { kind: 'moveNode', node: junction, to: add(nodeAt(junction), { x: 4, y: 3 }) },
    },
    { name: `add road off ${String(branch.id)}`, edit: branch.edit },
    { name: `remove road ${String(cut)}`, edit: { kind: 'removeRoad', road: cut } },
  ];
}

interface Row {
  readonly section: Section;
  readonly name: string;
  readonly ms: Stat;
  readonly note?: string;
}

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seeds: { type: 'string', default: '1,7,42' },
        city: { type: 'string', default: '7' },
        runs: { type: 'string', default: '3' },
        only: { type: 'string', default: SECTIONS.join(',') },
        json: { type: 'boolean', default: false },
      },
    }),
  );
  const seeds = values.seeds.split(',').map((s) => parseInteger('seeds', s, 0, 0xffffffff));
  const citySeed = parseInteger('city', values.city, 0, 0xffffffff);
  const runs = parseInteger('runs', values.runs, 1, 1000);
  const only = values.only.split(',');
  for (const section of only) {
    if (!SECTIONS.includes(section as Section)) {
      throw new UserError(`--only takes ${SECTIONS.join(', ')}\nusage: ${USAGE}`);
    }
  }
  const rows: Row[] = [];
  const counts: Record<string, Record<string, number>> = {};

  if (only.includes('generate')) {
    for (const seed of seeds) {
      const timings: CityTimings[] = [];
      setTimingsSink((t) => timings.push(t));
      for (let i = 0; i < runs; i++) {
        generateCity(seed);
      }
      setTimingsSink(undefined);
      const first = timings[0];
      counts[String(seed)] = first?.counts ?? {};
      rows.push({
        section: 'generate',
        name: `seed ${String(seed)} total`,
        ms: stat(timings.map((t) => t.ms)),
      });
      for (const name of Object.keys(first?.stages ?? {})) {
        rows.push({
          section: 'generate',
          name: `seed ${String(seed)} ${name}`,
          ms: stat(timings.map((t) => t.stages[name] ?? 0)),
        });
      }
    }
  }

  if (only.includes('layout') || only.includes('edit')) {
    const city = generateCity(citySeed);
    const network = cityNetwork(city);
    const problems: Problem[] = [];
    layout(network, { problems });
    const size = `${String(network.roads.length)} roads, ${String(network.nodes.length)} nodes`;
    if (only.includes('layout')) {
      rows.push({
        section: 'layout',
        name: `city ${String(citySeed)} cold`,
        ms: measure(runs, () => () => tolerant(network)),
        note: `${size}, ${String(problems.length)} problems`,
      });
      rows.push({
        section: 'layout',
        name: `city ${String(citySeed)} warm memo`,
        ms: measure(runs, () => {
          const memo = layoutMemo();
          tolerant(network, memo);
          return () => tolerant(network, memo);
        }),
      });
    }
    if (only.includes('edit')) {
      const problemsAfter = (edit: Edit): number => {
        const after: Problem[] = [];
        layout(applyEdit(network, edit), { problems: after });
        return after.length;
      };
      const fits = (edit: Edit): boolean => problemsAfter(edit) <= problems.length;
      for (const { name, edit } of edits(network, fits)) {
        const note = `${String(problemsAfter(edit) - problems.length)} new problems`;
        for (const strategy of STRATEGIES) {
          rows.push({
            section: 'edit',
            name: `${name} ${strategy.name}`,
            ms: measure(runs, () => {
              const step = strategy.prepare(network);
              return () => step(edit);
            }),
            note,
          });
        }
      }
    }
  }

  const machine = {
    cpu: cpus()[0]?.model ?? '',
    load: loadavg().map((l) => Math.round(l * 100) / 100),
    node: process.version,
  };
  if (values.json) {
    process.stdout.write(`${JSON.stringify({ machine, runs, citySeed, rows, counts })}\n`);
  } else {
    const ms = (n: number): string => n.toFixed(1).padStart(8);
    const width = Math.max(...rows.map((r) => r.section.length + r.name.length + 1));
    const lines = [
      `${machine.cpu}, node ${machine.node}, load ${machine.load.join(' ')}, best/median of ${String(runs)}`,
      `${''.padEnd(width)}  ${'best ms'.padStart(8)}  ${'median'.padStart(8)}`,
      ...rows.map(
        (r) =>
          `${`${r.section} ${r.name}`.padEnd(width)}  ${ms(r.ms.best)}  ${ms(r.ms.median)}${r.note === undefined ? '' : `  ${r.note}`}`,
      ),
      ...Object.entries(counts).map(
        ([seed, c]) =>
          `seed ${seed}: ${Object.entries(c)
            .map(([k, v]) => `${k} ${String(v)}`)
            .join(', ')}`,
      ),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  await Promise.resolve();
});
