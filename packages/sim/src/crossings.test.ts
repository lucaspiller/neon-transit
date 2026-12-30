import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Citizens } from './citizens.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import { Crossings, Half } from './crossings.ts';
import { streetLanes } from './lanes.ts';
import { Simulation } from './simulation.ts';
import { tinyCity } from './test-city.ts';
import { TEST_MAP_POPULATION, TEST_MAPS } from './test-maps.ts';
import { CAR_BODY } from './tuning.ts';

// A crossroads: node 0 in the middle, edge i from it out to node i + 1, so
// directed edge 2i leaves the middle and 2i + 1 comes into it.
const crossroads = tinyCity(
  [
    [0, 0],
    [200, 0],
    [0, 200],
    [-200, 0],
    [0, -200],
  ],
  [0, 1, 2, 3].map((i) => ({ from: 0, to: i + 1 })),
  [],
);

describe('crossings', () => {
  // From 1 (in along edge 0) to 2 (out along edge 1): the in half of arm 0, then the out half of arm 2.
  test('a vehicle waits for walkers on the halves it drives over', () => {
    const x = new Crossings(streetLanes(crossroads));
    expect(x.blockedIn(1)).toBe(false);
    x.hold(4 * 0 + Half.out, 1);
    expect(x.blockedIn(1)).toBe(false);
    x.hold(4 * 0 + Half.in, 1);
    expect(x.blockedIn(1)).toBe(true);
    expect(x.blockedOut(2)).toBe(false);
    x.hold(4 * 2 + Half.in, 1);
    expect(x.blockedOut(2)).toBe(false);
    x.hold(4 * 2 + Half.out, 1);
    expect(x.blockedOut(2)).toBe(true);
    // From the kerb there's no crossing behind.
    expect(x.blockedIn(-1)).toBe(false);
  });

  test('a turning car stops short of the zebra it turns over, inside the junction', () => {
    const lanes = streetLanes(crossroads);
    const x = new Crossings(lanes);
    const wait = x.waitAt(2, CAR_BODY);
    expect(wait).toBeLessThan(0);
    expect(x.waitsInside(2, -lanes.laneLength(1), CAR_BODY)).toBe(true);
    // Its front at the wait is a stop gap short of the zebra.
    expect((lanes.laneFromNode[2] ?? 0) + wait + CAR_BODY.front).toBeLessThan(
      lanes.crossNear[2] ?? 0,
    );
  });

  test('a walker steps out only once nothing drives over the arm', () => {
    const x = new Crossings(streetLanes(crossroads));
    // Just through the gate from 1 onto 2: over arm 0's crossing, short of arm 2's.
    x.occupy(1, 2, -100, 10, CAR_BODY);
    expect(x.free(0)).toBe(false);
    expect(x.free(2)).toBe(true);
    x.clear();
    expect(x.free(0)).toBe(true);
  });

  test('in a run, walkers cross only on zebras, no vehicle drives over a half a walker is on', () => {
    const sim = new Simulation(TEST_MAPS.grid(), undefined, {
      population: TEST_MAP_POPULATION,
    });
    const inside = sim as unknown as {
      citizens: Citizens;
      crossings: Crossings;
      driving: { carConnector: (c: number, from: number, to: number) => { length: number } };
    };
    const ctz = inside.citizens;
    const ways = sim.walkways();
    let stoppedAtKerb = 0;
    let onCrossing = 0;
    let offZebra = 0;
    let conflicts = 0;
    const held = new Int32Array(4 * sim.network.edgeCount);
    sim.runUntil(7 * TICKS_PER_HOUR);
    while (sim.tick < 7.5 * TICKS_PER_HOUR) {
      sim.step();
      held.fill(0);
      for (let c = 0; c < ctz.count; c++) {
        const hold = ctz.crossing[c] ?? 0;
        if (ctz.phase[c] !== Phase.walk || hold === 0) continue;
        const arm = hold >> 2;
        const node = sim.network.tail[arm] ?? 0;
        if (ways.crossable[(ways.armStart[node] ?? 0) + (ways.armIndex[arm] ?? 0)] !== 1) {
          offZebra++;
        }
        if (((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
          stoppedAtKerb++;
          continue;
        }
        onCrossing++;
        if ((hold & Half.in) !== 0) held[2 * arm] = 1;
        if ((hold & Half.out) !== 0) held[2 * arm + 1] = 1;
      }
      for (let c = 0; c < ctz.count; c++) {
        const from = ctz.from[c] ?? -1;
        const to = ctz.edge[c] ?? -1;
        if (ctz.phase[c] !== Phase.drive || from < 0 || to < 0 || from === to) continue;
        const connector = inside.driving.carConnector(c, from, to).length;
        const bits = inside.crossings.over(from, to, ctz.along[c] ?? 0, connector, CAR_BODY);
        if ((bits & Half.in) !== 0 && held[2 * (from ^ 1)] === 1) conflicts++;
        if ((bits & Half.out) !== 0 && held[2 * to + 1] === 1) conflicts++;
      }
    }
    expect(stoppedAtKerb).toBeGreaterThan(0);
    expect(onCrossing).toBeGreaterThan(0);
    expect(offZebra).toBe(0);
    expect(conflicts).toBe(0);
  });
});
