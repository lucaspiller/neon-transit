import { generateCity } from '@neon-transit/citygen';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Citizens } from './citizens.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import { Crossings, Half } from './crossings.ts';
import { Simulation } from './simulation.ts';

describe('crossings', () => {
  // Directed edges 0..7; a vehicle from 2 to 5 passes in of arm 3 and out of arm 5.
  test('a vehicle waits for walkers on the halves it drives over', () => {
    const x = new Crossings(8);
    expect(x.blocked(2, 5)).toBe(false);
    x.hold(4 * 3 + Half.out, 1);
    expect(x.blocked(2, 5)).toBe(false);
    x.hold(4 * 3 + Half.out, -1);
    x.hold(4 * 3 + Half.in, 1);
    expect(x.blocked(2, 5)).toBe(true);
    x.hold(4 * 3 + Half.in, -1);
    x.hold(4 * 5 + (Half.in | Half.out), 1);
    expect(x.blocked(2, 5)).toBe(true);
    // From the kerb there's no junction to drive through.
    expect(x.blocked(-1, 5)).toBe(false);
  });

  test('a walker steps out only once nothing drives over the arm', () => {
    const x = new Crossings(8);
    x.enter(2, 5);
    expect(x.free(3)).toBe(false);
    expect(x.free(5)).toBe(false);
    expect(x.free(2)).toBe(true);
    x.clear();
    expect(x.free(3)).toBe(true);
  });

  test('in a run, no vehicle drives over a half a walker is on, and both sides give way', () => {
    const sim = new Simulation(generateCity(7), undefined, { population: 2000 });
    const inside = sim as unknown as { citizens: Citizens };
    const ctz = inside.citizens;
    let stoppedAtKerb = 0;
    let onCrossing = 0;
    let conflicts = 0;
    const held = new Int32Array(4 * sim.network.edgeCount);
    sim.runUntil(7 * TICKS_PER_HOUR);
    while (sim.tick < 7.5 * TICKS_PER_HOUR) {
      sim.step();
      held.fill(0);
      for (let c = 0; c < ctz.count; c++) {
        const hold = ctz.crossing[c] ?? 0;
        if (ctz.phase[c] !== Phase.walk || hold === 0) continue;
        if (((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
          stoppedAtKerb++;
          continue;
        }
        onCrossing++;
        const arm = hold >> 2;
        if ((hold & Half.in) !== 0) held[2 * arm] = 1;
        if ((hold & Half.out) !== 0) held[2 * arm + 1] = 1;
      }
      for (let c = 0; c < ctz.count; c++) {
        const from = ctz.from[c] ?? -1;
        const to = ctz.edge[c] ?? -1;
        if (ctz.phase[c] !== Phase.drive || (ctz.along[c] ?? 0) >= 0 || from < 0 || to < 0) {
          continue;
        }
        if (held[2 * (from ^ 1)] === 1 || held[2 * to + 1] === 1) conflicts++;
      }
    }
    expect(stoppedAtKerb).toBeGreaterThan(0);
    expect(onCrossing).toBeGreaterThan(0);
    expect(conflicts).toBe(0);
  }, 120_000);
});
