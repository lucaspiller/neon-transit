import { generateCity } from '@neon-transit/citygen';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { StampedCommand } from './commands.ts';
import { decodeSave, encodeSave, SAVE_VERSION } from './save.ts';
import { Simulation } from './simulation.ts';

const city = generateCity(7);
const population = 3000;
const commands: StampedCommand[] = [
  { tick: 10, command: { type: 'closeStreet', x: 1500, y: 1500, closed: true } },
  { tick: 10, command: { type: 'closeStreet', x: 400, y: 2600, closed: true } },
  { tick: 1500, command: { type: 'closeStreet', x: 1500, y: 1500, closed: false } },
];
// Through the morning rush, so people are on the move.
const end = 8 * TICKS_PER_HOUR;

function fresh(): Simulation {
  const sim = new Simulation(city, undefined, { population });
  for (const command of commands) {
    sim.enqueue(command);
  }
  return sim;
}

function run(): Simulation {
  const sim = fresh();
  sim.runUntil(end);
  return sim;
}

/** Two full runs each; more than the default five seconds when the suite runs in parallel. */
const SLOW = 20_000;

describe('determinism', () => {
  test(
    'the same commands give the same state hash',
    () => {
      const first = run();
      expect(first.statistics.tripsStarted).toBeGreaterThan(population / 3);
      expect(first.statistics.driveTrips).toBeGreaterThan(0);
      expect(first.statistics.walkTrips).toBeGreaterThan(0);
      expect(run().hash()).toBe(first.hash());
    },
    SLOW,
  );

  test(
    'saving and loading mid-run changes nothing',
    () => {
      const straight = run();
      const sim = fresh();
      sim.runUntil(1000); // Before the last command, so it's still pending.
      const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
      const resumed = new Simulation(save.city, save.sim);
      expect(resumed.hash()).toBe(sim.hash());
      resumed.runUntil(end);
      expect(resumed.hash()).toBe(straight.hash());
    },
    SLOW,
  );

  test('a command changes the state from its tick on', () => {
    const sim = new Simulation(city, undefined, { population });
    sim.runUntil(100);
    const before = sim.hash();
    sim.enqueue({ tick: 100, command: { type: 'closeStreet', x: 1500, y: 1500, closed: true } });
    sim.step();
    expect(sim.statistics.commandsApplied).toBe(1);
    expect(sim.hash()).not.toBe(before);
  });

  test('a command for a past tick is refused', () => {
    const sim = new Simulation(city, undefined, { population: 0 });
    sim.runUntil(5);
    expect(() => {
      sim.enqueue({ tick: 4, command: { type: 'closeStreet', x: 0, y: 0, closed: true } });
    }).toThrow(/tick 4/);
  });
});

describe('people', () => {
  let ran: Simulation | undefined;
  const ranOnce = (): Simulation => (ran ??= run());

  test('everyone ends up somewhere and parked cars stay within the kerbs', () => {
    const sim = ranOnce();
    const counts = sim.counts();
    expect(counts.citizens).toBe(population);
    let spaces = 0;
    for (const s of sim.network.kerbSpaces) {
      spaces += s;
    }
    expect(counts.parked).toBeLessThanOrEqual(spaces);
    const output = sim.output();
    expect(output.agentCount).toBe(counts.walking + counts.driving);
    const ids = new Set<number>();
    for (let i = 0; i < output.agentCount; i++) {
      expect(output.agentX[i]).toBeGreaterThanOrEqual(-50);
      expect(output.agentX[i]).toBeLessThanOrEqual(city.size + 50);
      expect(Number.isFinite(output.agentZ[i])).toBe(true);
      expect(Math.abs(output.agentHeading[i] ?? 9)).toBeLessThanOrEqual(Math.fround(Math.PI));
      ids.add(output.agentId[i] ?? -1);
    }
    expect(ids.size).toBe(output.agentCount);
    expect(Math.min(...ids)).toBeGreaterThanOrEqual(0);
    expect(output.parkedPerEdge.reduce((sum, v) => sum + v, 0)).toBe(counts.parked);
  });

  test('no two drawn cars share a spot', () => {
    const output = ranOnce().output();
    const spots = new Set<string>();
    let cars = 0;
    for (let i = 0; i < output.agentCount; i++) {
      if (output.agentKind[i] === 1) {
        continue;
      }
      cars++;
      spots.add(`${String(output.agentX[i])},${String(output.agentY[i])}`);
    }
    expect(cars).toBeGreaterThan(0);
    expect(spots.size).toBe(cars);
  });
});

describe('saves', () => {
  test('round-trip the city and typed arrays exactly', () => {
    const text = encodeSave({
      city,
      sim: new Simulation(city, undefined, { population }).snapshot(),
    });
    const save = decodeSave(text);
    expect(save.city.nodes.x).toEqual(city.nodes.x);
    expect(save.city.terrain.heights).toBeInstanceOf(Float32Array);
    expect(save.city.lots.district).toBeInstanceOf(Int16Array);
    expect(encodeSave(save)).toBe(text);
  });

  test('refuse other versions', () => {
    const text = encodeSave({
      city,
      sim: new Simulation(city, undefined, { population: 0 }).snapshot(),
    });
    expect(() =>
      decodeSave(text.replace(`"version":${String(SAVE_VERSION)}`, '"version":99')),
    ).toThrow(/version 99/);
  });
});
