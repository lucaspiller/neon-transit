// yarn bench:game [--seed N] [--population N] [--save FILE] [--at 8,17.5] [--minutes N] [--speed N] [--bus-lines N] [--tram-lines N]
// Times what the game's sim worker does, not just the sim: it steps at the
// game speed and builds the drawn output once a frame (60 a second) when a
// tick has passed. For each window it reports step and output time, the
// fastest speed the worker can keep up, and the frame times at the chosen speed.
// With --bus-lines or --tram-lines, a transit network goes in at 05:00
// (or at once, from a save) as a busy player would build it.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { generateCity } from '@neon-transit/citygen';
import { formatClock, TICKS_PER_HOUR, TICKS_PER_SECOND } from '@neon-transit/core';
import type { SimOutput } from '@neon-transit/sim';
import { buildRouteTable, buildScenarioNetwork, decodeSave, Simulation } from '@neon-transit/sim';
import { parseInteger, runMain, UserError, withUsage } from './common.ts';

const USAGE =
  'yarn bench:game [--seed N] [--population N] [--save FILE] [--at 8,17.5] [--minutes N] [--speed N] [--bus-lines N] [--tram-lines N]';
/** When a generated city gets its network: before the morning rush. */
const NETWORK_HOUR = 5;
/** The worker posts output once per display frame. */
const FRAMES_PER_SECOND = 60;

interface Window {
  readonly clock: string;
  readonly people: number;
  /** Buses and trams drawn, at most. */
  readonly vehicles: number;
  readonly stepMs: number;
  readonly outputMs: number;
  readonly sustainable: number;
  readonly p95FrameMs: number;
  readonly worstFrameMs: number;
  readonly heapMb: number;
  /** The slowest step that rebuilt the route table, 0 for none. */
  readonly rebuildMs: number;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
}

/** Runs `ticks` from now as the worker would at `speed`, timing each frame. */
function timeWindow(sim: Simulation, ticks: number, speed: number): Window {
  const clock = formatClock(sim.tick);
  const ticksPerFrame = (speed * TICKS_PER_SECOND) / FRAMES_PER_SECOND;
  const end = sim.tick + ticks;
  let scratch: SimOutput | undefined;
  let owed = 0;
  let stepMs = 0;
  let steps = 0;
  let outputMs = 0;
  let outputs = 0;
  let people = 0;
  let vehicles = 0;
  let rebuildMs = 0;
  const frames: number[] = [];
  while (sim.tick < end) {
    const frameBegan = performance.now();
    owed += ticksPerFrame;
    // Like the worker, a frame without a whole tick owed does nothing.
    if (owed < 1) {
      continue;
    }
    while (owed >= 1 && sim.tick < end) {
      const builds = sim.statistics.routeBuilds;
      const began = performance.now();
      sim.step();
      const ms = performance.now() - began;
      stepMs += ms;
      if (sim.statistics.routeBuilds !== builds) {
        rebuildMs = Math.max(rebuildMs, ms);
      }
      steps++;
      owed--;
    }
    const began = performance.now();
    scratch = sim.output(scratch);
    outputMs += performance.now() - began;
    outputs++;
    people = Math.max(people, scratch.agentCount);
    vehicles = Math.max(vehicles, scratch.busCount);
    frames.push(performance.now() - frameBegan);
  }
  const perStep = stepMs / Math.max(1, steps);
  const perOutput = outputMs / Math.max(1, outputs);
  // Each real second holds speed * 20 steps, and an output per frame that had
  // a step: one per tick up to 3x, then one per frame.
  const busy = (x: number): number =>
    x * TICKS_PER_SECOND * perStep + Math.min(FRAMES_PER_SECOND, x * TICKS_PER_SECOND) * perOutput;
  let sustainable = 0;
  while (sustainable < 64 && busy(sustainable + 0.1) <= 1000) {
    sustainable += 0.1;
  }
  return {
    clock,
    people,
    vehicles,
    stepMs: perStep,
    outputMs: perOutput,
    sustainable,
    p95FrameMs: percentile(frames, 0.95),
    worstFrameMs: Math.max(...frames),
    heapMb: process.memoryUsage().heapUsed / 2 ** 20,
    rebuildMs,
  };
}

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        seed: { type: 'string', default: '7' },
        population: { type: 'string', default: '25000' },
        save: { type: 'string' },
        at: { type: 'string', default: '8,17.5' },
        minutes: { type: 'string', default: '30' },
        speed: { type: 'string', default: '4' },
        'bus-lines': { type: 'string', default: '0' },
        'tram-lines': { type: 'string', default: '0' },
      },
    }),
  );
  const seed = parseInteger('seed', values.seed, 0, 0xffffffff);
  const population = parseInteger('population', values.population, 0, 100_000);
  const minutes = parseInteger('minutes', values.minutes, 1, 24 * 60);
  const speed = parseInteger('speed', values.speed, 1, 64);
  const busLines = parseInteger('bus-lines', values['bus-lines'], 0, 50);
  const tramLines = parseInteger('tram-lines', values['tram-lines'], 0, 20);
  const hours = values.at.split(',').map(Number);
  if (hours.some((h) => !Number.isFinite(h) || h < 0)) {
    throw new UserError(`--at ${values.at} must be game hours, like 8,17.5`);
  }

  let sim: Simulation;
  if (values.save === undefined) {
    sim = new Simulation(generateCity(seed), undefined, { population });
  } else {
    const save = decodeSave(readFileSync(values.save, 'utf8'));
    sim = new Simulation(save.city, save.sim);
  }
  // As the worker does on load, before anyone presses play.
  let began = performance.now();
  sim.output();
  const firstOutputMs = performance.now() - began;
  began = performance.now();
  buildRouteTable(sim.network, sim.walkTrees(), sim.zones, sim.currentRouteInputs);
  const routeMs = performance.now() - began;

  const day = 24 * TICKS_PER_HOUR;
  let network = '';
  if (busLines > 0 || tramLines > 0) {
    if (values.save === undefined) {
      sim.runUntil(Math.round(NETWORK_HOUR * TICKS_PER_HOUR));
    }
    const made = buildScenarioNetwork(sim, { busLines, tramLines });
    network = `, ${String(made.busLines)} bus and ${String(made.tramLines)} tram lines from ${formatClock(sim.tick)}`;
  }
  const windows: Window[] = [];
  for (const hour of hours) {
    // From a save, an hour already behind it means the next day's.
    let target = Math.floor(sim.tick / day) * day + Math.round(hour * TICKS_PER_HOUR);
    if (target < sim.tick) {
      target += day;
    }
    while (sim.tick < target) {
      sim.step();
    }
    windows.push(timeWindow(sim, Math.round((minutes / 60) * TICKS_PER_HOUR), speed));
  }

  process.stdout.write(
    `first output ${firstOutputMs.toFixed(0)} ms, route build ${routeMs.toFixed(0)} ms, frames at ${String(speed)}x${network}\n`,
  );
  const header = [
    'clock',
    'drawn',
    'vehicles',
    'step ms',
    'output ms',
    'max speed',
    'p95 frame',
    'worst frame',
    'rebuild',
    'heap MB',
  ];
  const rows = windows.map((w) => [
    w.clock,
    String(w.people),
    String(w.vehicles),
    w.stepMs.toFixed(2),
    w.outputMs.toFixed(2),
    `${w.sustainable.toFixed(1)}x`,
    w.p95FrameMs.toFixed(1),
    w.worstFrameMs.toFixed(1),
    w.rebuildMs > 0 ? w.rebuildMs.toFixed(0) : '-',
    w.heapMb.toFixed(0),
  ]);
  const table = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...table.map((row) => (row[i] ?? '').length)));
  for (const row of table) {
    process.stdout.write(`${row.map((cell, i) => cell.padStart(widths[i] ?? 0)).join('  ')}\n`);
  }
  await Promise.resolve();
});
