import { generatePlaceholderCity } from '@neon-transit/citygen';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { StampedCommand } from './commands.ts';
import { decodeSave, encodeSave } from './save.ts';
import { Simulation } from './simulation.ts';

const city = generatePlaceholderCity(7);
const commands: StampedCommand[] = [
  { tick: 0, command: { type: 'spawnProbes', x: 1500, y: 1500, count: 50 } },
  { tick: 10, command: { type: 'spawnProbes', x: 400, y: 2600, count: 30 } },
  { tick: 10, command: { type: 'spawnProbes', x: 2600, y: 400, count: 30 } },
  { tick: 600, command: { type: 'spawnProbes', x: 1500, y: 300, count: 100 } },
];
const end = 2 * TICKS_PER_HOUR;

function run(): Simulation {
  const sim = new Simulation(city);
  for (const command of commands) {
    sim.enqueue(command);
  }
  sim.runUntil(end);
  return sim;
}

describe('determinism', () => {
  test('the same commands give the same state hash', () => {
    const first = run();
    expect(first.probeCount).toBe(210);
    expect(run().hash()).toBe(first.hash());
  });

  test('saving and loading mid-run changes nothing', () => {
    const straight = run();

    const sim = new Simulation(city);
    for (const command of commands) {
      sim.enqueue(command);
    }
    sim.runUntil(500); // Before the last command, so it's still pending.
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const resumed = new Simulation(save.city, save.sim);
    resumed.runUntil(end);

    expect(resumed.hash()).toBe(straight.hash());
  });

  test('a command changes the state from its tick on', () => {
    const sim = new Simulation(city);
    sim.runUntil(100);
    const before = sim.hash();
    sim.enqueue({ tick: 100, command: { type: 'spawnProbes', x: 1500, y: 1500, count: 1 } });
    sim.step();
    expect(sim.probeCount).toBe(1);
    expect(sim.hash()).not.toBe(before);
  });

  test('a command for a past tick is refused', () => {
    const sim = new Simulation(city);
    sim.runUntil(5);
    expect(() => {
      sim.enqueue({ tick: 4, command: { type: 'spawnProbes', x: 0, y: 0, count: 1 } });
    }).toThrow(/tick 4/);
  });
});

describe('saves', () => {
  test('round-trip the city and typed arrays exactly', () => {
    const text = encodeSave({ city, sim: run().snapshot() });
    const save = decodeSave(text);
    expect(save.city.nodes.x).toEqual(city.nodes.x);
    expect(save.city.terrain.heights).toBeInstanceOf(Float32Array);
    expect(encodeSave(save)).toBe(text);
  });

  test('refuse other versions', () => {
    const text = encodeSave({ city, sim: new Simulation(city).snapshot() });
    expect(() => decodeSave(text.replace('"version":1', '"version":99'))).toThrow(/version 99/);
  });
});
