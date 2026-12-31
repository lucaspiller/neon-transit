import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { START_WARM_UP_TICKS } from './sim-start.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, testMapOptions } from './test-maps.ts';

const city = TEST_MAPS.grid();
const options = testMapOptions();
const noon = 12 * TICKS_PER_HOUR;

function movingAt(sim: Simulation): number {
  const c = sim.counts();
  return c.walking + c.driving + c.stuck;
}

describe('starting part way through the day', () => {
  test('begins at the tick, with people away from home where their plan has them', () => {
    const sim = new Simulation(city, undefined, { ...options, startTick: noon });
    expect(sim.tick).toBe(noon);
    const fresh = new Simulation(city, undefined, options);
    expect(fresh.counts().atHome).toBe(fresh.counts().citizens);
    // By noon some are at work or out, not all home.
    expect(sim.counts().atHome).toBeLessThan(sim.counts().citizens);
  });

  test('has the roads about as full as a real run, after the warm-up', () => {
    const real = new Simulation(city, undefined, options);
    real.runUntil(noon);
    const started = new Simulation(city, undefined, {
      ...options,
      startTick: noon - START_WARM_UP_TICKS,
    });
    started.runUntil(noon);
    expect(started.tick).toBe(noon);
    expect(movingAt(real)).toBeGreaterThan(0);
    expect(movingAt(started)).toBeGreaterThan(movingAt(real) * 0.4);
    expect(movingAt(started)).toBeLessThan(movingAt(real) * 2.5);
  });

  test('is the same run each time', () => {
    const run = (): string => {
      const sim = new Simulation(city, undefined, { ...options, startTick: noon });
      sim.runUntil(noon + 400);
      return sim.hash();
    };
    expect(run()).toBe(run());
  });

  test('is a plain start when it is 0 or left out, so the usual hashes stay', () => {
    const plain = new Simulation(city, undefined, options);
    const zero = new Simulation(city, undefined, { ...options, startTick: 0 });
    plain.runUntil(3 * TICKS_PER_HOUR);
    zero.runUntil(3 * TICKS_PER_HOUR);
    expect(zero.hash()).toBe(plain.hash());
  });
});
