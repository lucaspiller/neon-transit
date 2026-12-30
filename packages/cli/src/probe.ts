// yarn probe [--seed N] [--population N] [--hour H] [--edges a,b]
// Debugging traffic: runs a city to an hour, then lists every car on the
// given streets (both directions) with why it's held, and checks that
// indicators point the way cars then turn.
import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { TICKS_PER_HOUR, TICKS_PER_SECOND } from '@neon-transit/core';
import { Held, isTestMap, Simulation, TEST_MAPS, testMapOptions } from '@neon-transit/sim';
import { parseInteger, runMain, withUsage } from './common.ts';

const USAGE = 'yarn probe [--seed N | --map NAME] [--population N] [--hour H] [--edges a,b]';
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const HELD = Object.fromEntries(Object.entries(Held).map(([k, v]) => [v, k]));

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seed: { type: 'string', default: '42' },
        population: { type: 'string', default: '25000' },
        hour: { type: 'string', default: '8' },
        edges: { type: 'string', default: '' },
        map: { type: 'string' },
      },
    }),
  );
  const seed = parseInteger('seed', values.seed, 0, 0xffffffff);
  const population = parseInteger('population', values.population, 0, 100_000);
  const hour = Number(values.hour);
  const roads = values.edges === '' ? [] : values.edges.split(',').map(Number);
  const map = values.map;
  if (map !== undefined && !isTestMap(map)) {
    throw new Error(`--map must be one of ${Object.keys(TEST_MAPS).join(', ')}`);
  }
  const sim =
    map === undefined
      ? new Simulation(generateCity(seed), undefined, { population })
      : new Simulation(
          TEST_MAPS[map](),
          undefined,
          testMapOptions(values.population === '25000' ? undefined : population, map),
        );
  // Internals, for debugging only.
  const s = sim as unknown as {
    citizens: Record<string, ArrayLike<number>> & { count: number };
    carSlot: Int32Array;
    traffic: Record<string, ArrayLike<number>>;
    network: { lanes: { laneLength(d: number): number; lanes(d: number): number } };
  };
  const end = Math.round(hour * TICKS_PER_HOUR);
  // Indicators: a car showing one, and where it heads 4 s later.
  const look = 4 * TICKS_PER_SECOND;
  let agree = 0;
  let disagree = 0;
  const pending = new Map<number, { sign: number; h: number; tick: number }>();
  const examples: string[] = [];
  // Lane changes: which side a car moving over drifts to, 1.5 s on.
  const shifts = new Map<number, { sign: number; x: number; y: number; h: number; tick: number }>();
  let shiftAgree = 0;
  let shiftDisagree = 0;
  const ctz0 = s.citizens;
  sim.runUntil(end - 20 * look);
  while (sim.tick < end) {
    sim.step();
    if (sim.tick % 5 !== 0) {
      continue;
    }
    const out = sim.output();
    for (let i = 0; i < out.agentCount; i++) {
      const id = out.agentId[i] ?? 0;
      const h = out.agentHeading[i] ?? 0;
      const sig = out.agentSignal[i] ?? 0;
      const p = pending.get(id);
      if (p !== undefined && sim.tick - p.tick >= look) {
        pending.delete(id);
        const turn = Math.atan2(Math.sin(h - p.h), Math.cos(h - p.h));
        if (Math.abs(turn) > 0.5) {
          // Positive: anticlockwise, which the renderer draws as a left turn.
          if (Math.sign(turn) === p.sign) {
            agree++;
          } else {
            disagree++;
            if (examples.length < 8) {
              const c = id;
              examples.push(
                `car ${String(c)} indicated ${p.sign > 0 ? 'left' : 'right'}, turned ${turn.toFixed(2)} rad; edge ${String(s.citizens['edge']?.[c])}`,
              );
            }
          }
        }
      }
      const sh = shifts.get(id);
      if (sh !== undefined && sim.tick - sh.tick >= 30) {
        shifts.delete(id);
        const dx = (out.agentX[i] ?? 0) - sh.x;
        const dy = (out.agentY[i] ?? 0) - sh.y;
        const side = Math.cos(sh.h) * dy - Math.sin(sh.h) * dx;
        if (Math.abs(side) > 0.3) {
          if (Math.sign(side) === sh.sign) {
            shiftAgree++;
          } else {
            shiftDisagree++;
          }
        }
      }
      const c = id;
      if (
        sh === undefined &&
        (sig & 6) !== 0 &&
        ctz0['phase']?.[c] === 3 &&
        ctz0['lane']?.[c] !== ctz0['laneTo']?.[c] &&
        (ctz0['lane']?.[c] ?? -1) >= 0
      ) {
        shifts.set(id, {
          sign: (sig & 2) !== 0 ? 1 : -1,
          x: out.agentX[i] ?? 0,
          y: out.agentY[i] ?? 0,
          h,
          tick: sim.tick,
        });
      }
      if (p === undefined && (sig & 6) !== 0 && h !== 0) {
        pending.set(id, { sign: (sig & 2) !== 0 ? 1 : -1, h, tick: sim.tick });
      }
    }
  }
  say(`indicators: ${String(agree)} agree with the turn, ${String(disagree)} don't`);
  say(
    `lane changes: ${String(shiftAgree)} drift the way they indicate, ${String(shiftDisagree)} don't`,
  );
  for (const e of examples) {
    say(`  ${e}`);
  }
  const t = s.traffic;
  const ctz = s.citizens;
  const lanes = s.network.lanes;
  for (const road of roads) {
    for (const d of [2 * road, 2 * road + 1]) {
      say(
        `\nedge ${String(d)} (road ${String(road)}): lane length ${lanes.laneLength(d).toFixed(1)}, ${String(lanes.lanes(d))} lanes`,
      );
      for (let c = 0; c < ctz.count; c++) {
        if (ctz['edge']?.[c] !== d || ctz['phase']?.[c] !== 3) {
          continue;
        }
        const slot = s.carSlot[c] ?? -1;
        const f = (name: string): string => (slot >= 0 ? String(t[name]?.[slot]) : '?');
        say(
          `  car ${String(c)} along ${(ctz['along']?.[c] ?? 0).toFixed(1)} v ${(ctz['speed']?.[c] ?? 0).toFixed(2)} lane ${String(ctz['lane']?.[c])}->${String(ctz['laneTo']?.[c])} next ${f('next')} mask ${f('mask')} want ${f('want')} waited ${f('waited')} held ${slot >= 0 ? (HELD[t['outHeld']?.[slot] ?? 0] ?? '?') : '?'}`,
        );
      }
    }
  }
  await Promise.resolve();
});
