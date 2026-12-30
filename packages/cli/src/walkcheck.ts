// yarn walkcheck [--seed N | --map NAME] [--population N] [--from H] [--to H] [--every MINUTES] [--show N]
// Where walkers are drawn: samples the sim's output over a stretch of the
// day and sorts every walker into pavement, road (outside a crossing), their
// own lot, or open ground, by phase, so walking off the pavements shows up.
import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import type { City } from '@neon-transit/core';
import { cityRoads, polygonRange, TICKS_PER_HOUR } from '@neon-transit/core';
import {
  AgentKind,
  isTestMap,
  Phase,
  Simulation,
  TEST_MAP_POPULATION,
  TEST_MAPS,
  testMapOptions,
} from '@neon-transit/sim';
import { parseInteger, runMain, withUsage } from './common.ts';

const USAGE =
  'yarn walkcheck [--seed N | --map NAME] [--population N] [--from H] [--to H] [--every MINUTES] [--show N]';

type Ring = { x: number; y: number }[];

/** Polygons bucketed on a grid, for point-in-polygon lookups. */
class Buckets {
  private readonly cells = new Map<number, number[]>();
  readonly rings: Ring[] = [];
  readonly tags: number[] = [];
  private readonly size: number;
  constructor(size: number) {
    this.size = size;
  }
  add(ring: Ring, tag = -1): void {
    if (ring.length < 3) return;
    const i = this.rings.length;
    this.rings.push(ring);
    this.tags.push(tag);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of ring) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    for (let cx = Math.floor(x0 / this.size); cx <= Math.floor(x1 / this.size); cx++) {
      for (let cy = Math.floor(y0 / this.size); cy <= Math.floor(y1 / this.size); cy++) {
        const key = cx * 100_003 + cy;
        let list = this.cells.get(key);
        if (list === undefined) this.cells.set(key, (list = []));
        list.push(i);
      }
    }
  }
  /** Tags of the polygons containing (x, y). */
  at(x: number, y: number): number[] {
    const key = Math.floor(x / this.size) * 100_003 + Math.floor(y / this.size);
    const out: number[] = [];
    for (const i of this.cells.get(key) ?? []) {
      if (inside(x, y, this.rings[i] ?? [])) out.push(this.tags[i] ?? -1);
    }
    return out;
  }
}

function inside(x: number, y: number, ring: Ring): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i] ?? { x: 0, y: 0 };
    const b = ring[j] ?? { x: 0, y: 0 };
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

function surfaces(city: City): { asphalt: Buckets; pavement: Buckets; lots: Buckets } {
  const { layout } = cityRoads(city);
  const asphalt = new Buckets(20);
  const pavement = new Buckets(20);
  const flip = (ring: { x: number; y: number }[]): Ring => ring.map((p) => ({ x: p.x, y: -p.y }));
  for (const s of [
    ...layout.streets,
    ...layout.junctions,
    ...layout.bends,
    ...layout.transitions,
  ]) {
    asphalt.add(flip(s.asphalt));
    pavement.add(flip(s.pavement));
  }
  const lots = new Buckets(20);
  const { polygons } = city.lots;
  for (let l = 0; l < city.lots.block.length; l++) {
    const [begin, end] = polygonRange(polygons, l);
    const ring: Ring = [];
    for (let k = begin; k < end; k++) ring.push({ x: polygons.x[k] ?? 0, y: polygons.y[k] ?? 0 });
    lots.add(ring, l);
  }
  return { asphalt, pavement, lots };
}

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seed: { type: 'string', default: '42' },
        map: { type: 'string' },
        population: { type: 'string' },
        from: { type: 'string', default: '7' },
        to: { type: 'string', default: '9' },
        every: { type: 'string', default: '2' },
        show: { type: 'string', default: '5' },
      },
    }),
  );
  const map = values.map;
  if (map !== undefined && !isTestMap(map)) {
    throw new Error(`--map must be one of ${Object.keys(TEST_MAPS).join(', ')}`);
  }
  const population =
    values.population === undefined
      ? undefined
      : parseInteger('population', values.population, 0, 100_000);
  const city =
    map === undefined
      ? generateCity(parseInteger('seed', values.seed, 0, 0xffffffff))
      : TEST_MAPS[map]();
  // On a test map most people drive (see testMapOptions), so car legs show up too.
  const sim = new Simulation(
    city,
    undefined,
    map === undefined
      ? { population: population ?? 10_000 }
      : testMapOptions(population ?? TEST_MAP_POPULATION),
  );
  const { asphalt, pavement, lots } = surfaces(city);
  const ctz = (
    sim as unknown as { citizens: Record<string, ArrayLike<number>> & { count: number } }
  ).citizens;
  const field = (name: string, c: number): number => ctz[name]?.[c] ?? 0;
  const phaseName = (c: number): string => {
    const p = field('phase', c);
    const name = Object.entries(Phase).find(([, v]) => v === p)?.[0] ?? String(p);
    const mode = field('mode', c) === 1 ? ' (driver)' : '';
    return (p === Phase.walk && field('edge', c) < 0 ? 'walk@node' : name) + mode;
  };
  // The straight path from a lot's door to its front pavement, across any front yard.
  const inner = sim as unknown as {
    zones: { doorX: Float64Array; doorY: Float64Array; frontState: Int32Array };
    frontPoint(lot: number): { x: number; y: number };
  };
  const onFrontPath = (c: number, x: number, y: number): boolean => {
    const phase = field('phase', c);
    if (phase !== Phase.doorOut && phase !== Phase.doorIn) return false;
    const lot = phase === Phase.doorOut ? field('lot', c) : field('dest', c);
    if ((inner.zones.frontState[lot] ?? -1) < 0) return false;
    const ax = inner.zones.doorX[lot] ?? 0;
    const ay = inner.zones.doorY[lot] ?? 0;
    const b = inner.frontPoint(lot);
    const dx = b.x - ax;
    const dy = b.y - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy) < 1;
  };
  const counts = new Map<string, number>();
  const examples = new Map<string, string[]>();
  const show = Number(values.show);
  const step = Math.max(1, Math.round((Number(values.every) * TICKS_PER_HOUR) / 60));
  let samples = 0;
  for (
    let t = Math.round(Number(values.from) * TICKS_PER_HOUR);
    t <= Number(values.to) * TICKS_PER_HOUR;
    t += step
  ) {
    sim.runUntil(t);
    const out = sim.output();
    for (let i = 0; i < out.agentCount; i++) {
      const kind = out.agentKind[i];
      if (kind !== AgentKind.walker) continue;
      samples++;
      const x = out.agentX[i] ?? 0;
      const y = out.agentY[i] ?? 0;
      const c = out.agentId[i] ?? 0;
      let where: string;
      if (asphalt.at(x, y).length > 0) {
        where = field('crossing', c) !== 0 ? 'crossing' : 'ROAD';
      } else if (pavement.at(x, y).length > 0) {
        where = 'pavement';
      } else if (onFrontPath(c, x, y)) {
        where = 'frontpath';
      } else {
        const own = new Set([field('lot', c), field('dest', c)]);
        where = lots.at(x, y).some((l) => own.has(l)) ? 'own lot' : 'OFF';
      }
      const key = `${where.padEnd(9)} ${phaseName(c)}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (where === 'ROAD' || where === 'OFF') {
        const list = examples.get(key) ?? [];
        if (list.length < show) {
          list.push(
            `c${String(c)} at (${x.toFixed(1)}, ${y.toFixed(1)}) edge ${String(field('edge', c))} node ${String(field('node', c))} flags ${String(field('flags', c))} mode ${String(field('mode', c))} lot ${String(field('lot', c))} dest ${String(field('dest', c))}`,
          );
          examples.set(key, list);
        }
      }
    }
  }
  let report = `${String(samples)} walker samples\n`;
  for (const [key, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    report += `  ${key.padEnd(24)} ${String(n).padStart(7)}  ${((100 * n) / Math.max(samples, 1)).toFixed(2)}%\n`;
  }
  for (const [key, list] of examples) {
    report += `\n${key}\n${list.map((s) => `  ${s}`).join('\n')}\n`;
  }
  await new Promise<void>((done) => {
    process.stdout.write(report, () => {
      done();
    });
  });
});
