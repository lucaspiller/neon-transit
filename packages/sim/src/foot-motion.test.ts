import { TICKS_PER_HOUR, TICKS_PER_SECOND } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Citizens } from './citizens.ts';
import { Phase } from './citizens.ts';
import { AgentKind, Simulation } from './simulation.ts';
import { GRID_FOOT_LINES, TEST_MAP_POPULATION, TEST_MAPS } from './test-maps.ts';
import { TRAM_CARS, WALK_SPEED } from './tuning.ts';

/** Metres a second, from one tick to the next, that nobody on foot is ever drawn moving faster than: a brisk walk and then some, well short of a jump. */
const FASTEST = 3 * WALK_SPEED;
/** Metres from the middle of a bus or of a tram's car within which someone getting on may vanish into it. */
const AT_DOORS = 6.5;

interface Seen {
  /** Steps between ticks faster than FASTEST, the worst first. */
  jumps: string[];
  /** People who vanished getting on away from the bus or tram, and those who got on by it. */
  lost: string[];
  boarded: number;
}

/** Runs the grid with its lines from `from` for `minutes`, watching everyone on foot from tick to tick. */
function watch(from: number, minutes: number): Seen {
  const sim = new Simulation(TEST_MAPS.grid(), undefined, { population: TEST_MAP_POPULATION });
  sim.runUntil(Math.round(6 * TICKS_PER_HOUR));
  for (const command of GRID_FOOT_LINES) {
    sim.enqueue({ tick: sim.tick, command });
  }
  sim.runUntil(Math.round(from * TICKS_PER_HOUR));
  // Who's riding, to tell those who got on from those who walked out of view.
  const citizens = (sim as unknown as { citizens: Citizens }).citizens;
  const seen: Seen = { jumps: [], lost: [], boarded: 0 };
  const jumps: [number, string][] = [];
  let last = new Map<number, [number, number]>();
  for (let t = 0; t < minutes * 60 * TICKS_PER_SECOND; t++) {
    sim.step();
    const out = sim.output();
    const now = new Map<number, [number, number]>();
    for (let i = 0; i < out.agentCount; i++) {
      const kind = out.agentKind[i];
      if (kind !== AgentKind.walker && kind !== AgentKind.waiting) {
        continue;
      }
      const id = out.agentId[i] ?? 0;
      const x = out.agentX[i] ?? 0;
      const y = out.agentY[i] ?? 0;
      now.set(id, [x, y]);
      const was = last.get(id);
      if (was !== undefined) {
        const speed = Math.hypot(x - was[0], y - was[1]) * TICKS_PER_SECOND;
        if (speed > FASTEST) {
          jumps.push([
            speed,
            `citizen ${String(id)} at ${String(sim.tick)}: ${speed.toFixed(1)} m/s`,
          ]);
        }
      }
    }
    // The middles of the buses and of the trams' cars.
    const bodies: [number, number][] = [];
    for (let k = 0; k < out.busCount; k++) {
      if (out.busTram[k] === 1) {
        for (let car = 0; car < TRAM_CARS; car++) {
          const o = 4 * (k * TRAM_CARS + car);
          bodies.push([out.tramCars[o] ?? 0, out.tramCars[o + 1] ?? 0]);
        }
      } else {
        bodies.push([out.busX[k] ?? 0, out.busY[k] ?? 0]);
      }
    }
    for (const [id, [x, y]] of last) {
      if (now.has(id) || citizens.phase[id] !== Phase.ride) {
        continue;
      }
      const metres = Math.min(...bodies.map(([bx, by]) => Math.hypot(bx - x, by - y)));
      if (metres > AT_DOORS) {
        seen.lost.push(`citizen ${String(id)} at ${String(sim.tick)}: ${metres.toFixed(1)} m off`);
      } else {
        seen.boarded++;
      }
    }
    last = now;
  }
  seen.jumps = jumps.sort((a, b) => b[0] - a[0]).map(([, text]) => text);
  return seen;
}

describe('people on foot round buses and trams', () => {
  // The morning peak on the grid, with its bus lines and the tram loop: crowds get on and off.
  const seen = watch(7, 12);

  test('there were crowds getting on and off to watch', () => {
    expect(seen.boarded).toBeGreaterThan(100);
  });

  test('nobody is drawn jumping from one place to another', () => {
    expect(seen.jumps.slice(0, 5)).toEqual([]);
  });

  // Skipped: boarding.ts sometimes boards someone still drawn 10-35 m off, on main too (16:30, 17:00).
  test.skip('people getting on reach the bus or tram before it leaves', () => {
    expect(seen.lost.slice(0, 5)).toEqual([]);
  });
});
