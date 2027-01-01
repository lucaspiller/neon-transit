import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { describe, expect, test } from 'vitest';
import type { Citizens } from './citizens.ts';
import { Phase } from './citizens.ts';
import type { Crossings } from './crossings.ts';
import type { Parking } from './parking.ts';
import { Space } from './parking.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, testMapOptions } from './test-maps.ts';
import { CAR_BODY } from './tuning.ts';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { Held } from './traffic-shared.ts';
import type { Traffic } from './traffic.ts';

// Ways traffic used to lock up for good, a test each: on the grid test map where it shows there.
// On it, edge 7 is the 1.5 m stub from junction 9 to node 12: directed 14 goes 9 to 12, 15 comes back.

interface Inside {
  citizens: Citizens;
  parking: Parking;
  crossings: Crossings;
  traffic: {
    yieldsTo(
      s: number,
      d: number,
      n: number,
      t: number,
      a: number,
      b: number,
      inside: boolean,
    ): boolean;
  };
  driving: {
    lookForSpace(c: number, e: number, last: boolean): void;
    aimForSpace(c: number, e: number): void;
    wayOn(c: number, e: number): number;
    freeSpaces(d: number): number;
  };
}

function grid(): Inside {
  return new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
}

describe('jams clear', () => {
  test('a car leaving a stub does not wait for one in the junction going onto that stub', () => {
    const inside = grid();
    const t = inside.traffic;
    // s from the stub (15) into junction 9, turning left onto 27; t in the junction from the west (12), straight on.
    // Onto the stub, t is nowhere s goes: waiting for it, with t waiting on s to clear the stub, locked both.
    expect(t.yieldsTo(0, 15, 27, 1, 12, 14, true)).toBe(false);
    // Into the same street as s, it still is.
    expect(t.yieldsTo(0, 15, 27, 1, 12, 27, true)).toBe(true);
  });

  test('a car never makes for a parking goal past the stop line', () => {
    const inside = grid();
    const p = inside.parking;
    const ctz = inside.citizens;
    const c = 0;
    let past = 0;
    for (let i = 0; i < p.state.length; i++) {
      const e = p.edge[i] ?? 0;
      const gate = inside.crossings.gate(e, CAR_BODY);
      if ((p.along[i] ?? 0) + CAR_BODY.front + 4 < gate) continue;
      past++;
      // The only space free on its street, the street the car aims for, the car just into it.
      const saved = p.state.slice();
      for (let j = p.start[e] ?? 0; j < (p.start[e + 1] ?? 0); j++) p.state[j] = Space.parked;
      p.state[i] = Space.empty;
      ctz.aim[c] = e + 1;
      ctz.along[c] = -20;
      ctz.speed[c] = 0;
      ctz.goal[c] = 0;
      ctz.space[c] = 0;
      inside.driving.lookForSpace(c, e, true);
      const goal = ctz.goal.at(c) ?? 0;
      if (goal !== 0) {
        expect(goal).toBeLessThanOrEqual(gate);
        expect(goal).toBeGreaterThanOrEqual((p.along[i] ?? 0) + CAR_BODY.front);
      }
      p.state.set(saved);
    }
    expect(past).toBeGreaterThan(0);
  });

  test('a car aiming for the far side of the street it is on finds its way round to it', () => {
    // Needs real streets: on the grid any way back comes round right. Heading for the street's
    // end node, half of these drove past it in the wrong direction for good, its way in a U-turn there.
    const sim = new Simulation(testCity(42), undefined, { population: 100 });
    const inside = sim as unknown as Inside;
    const net = sim.network;
    const ctz = inside.citizens;
    const p = inside.parking;
    let tried = 0;
    let lost = 0;
    for (let aim = 0; aim < net.carSpeed.length; aim += 7) {
      const tail = net.tail[aim] ?? 0;
      if (
        (net.carSpeed[aim] ?? 0) <= 0 ||
        (net.carSpeed[aim ^ 1] ?? 0) <= 0 ||
        p.start[aim] === p.start[aim + 1] ||
        (sim.zones.nodeZone[tail] ?? -1) < 0
      ) {
        continue;
      }
      tried++;
      ctz.aim[0] = aim + 1;
      let at = aim ^ 1;
      for (let k = 0; k < 40 && at !== aim && at >= 0; k++) {
        at = inside.driving.wayOn(0, at);
      }
      if (at !== aim) lost++;
    }
    expect(tried).toBeGreaterThan(100);
    expect(lost).toBe(0);
  });

  test('drivers looking for a space spread over streets with room, not all onto the nearest', () => {
    const inside = grid();
    const ctz = inside.citizens;
    const dest = ctz.dest[0] ?? 0;
    const aims = new Map<number, number>();
    for (let c = 0; c < 60; c++) {
      ctz.phase[c] = Phase.drive;
      ctz.dest[c] = dest;
      ctz.aim[c] = 0;
      inside.driving.aimForSpace(c, 0);
      const aim = (ctz.aim[c] ?? 0) - 1;
      aims.set(aim, (aims.get(aim) ?? 0) + 1);
    }
    expect(aims.size).toBeGreaterThan(1);
    for (const [aim, count] of aims) {
      expect(count).toBeLessThanOrEqual(inside.driving.freeSpaces(aim));
    }
  });
});

describe('bends', () => {
  test('a car standing at the line before a bend has no room to pull further round it', () => {
    // A bend is no junction: a driver pulls round it up to the queue, or up to the junction
    // after, rather than waiting at the line for the street beyond to clear. On short links either
    // side of a bend they used to, holding up everyone behind (and, inside a junction, across).
    const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
    const w = (sim as unknown as { traffic: Traffic }).traffic;
    const lanes = w.lanes;
    let held = 0;
    let free = 0;
    const run = w.run.bind(w);
    w.run = (): void => {
      run();
      for (let s = 0; s < w.count; s++) {
        const d = w.edge[s] ?? 0;
        const n = w.next[s] ?? -1;
        if (w.outHeld[s] !== Held.noRoom || (w.along[s] ?? 0) < 0 || (w.speed[s] ?? 0) > 0.1) {
          continue;
        }
        if (n < 0 || w.junctions.bendInto(n) < 0) continue;
        held++;
        // How far its front could go: to the back of whoever stands last on n, less a gap, or
        // n's line, whichever is nearer; in n's emptiest lane.
        let reach = -Infinity;
        for (let r = 0; r < lanes.lanes(n); r++) {
          const key = lanes.key(n, r);
          let to = lanes.laneLength(n);
          if (w.ahead.isTouched(key)) {
            const e = w.ahead.endOf(key) - 1;
            const l = w.entrySlot[e] ?? 0;
            // Pulling away: it goes next tick.
            if ((w.speed[l] ?? 0) > 0.1) continue;
            to = Math.min(to, (w.entryPos[e] ?? 0) - (w.back[l] ?? 0) - 1.5);
          }
          reach = Math.max(reach, to);
        }
        const further =
          lanes.laneLength(d) -
          (w.along[s] ?? 0) -
          (w.front[s] ?? 0) +
          (lanes.laneFromNode[d ^ 1] ?? 0) +
          (lanes.laneFromNode[n] ?? 0) +
          reach;
        if (further > 5) free++;
      }
    };
    sim.runUntil(Math.round(8.5 * TICKS_PER_HOUR));
    expect(held).toBeGreaterThan(100);
    expect(free).toBe(0);
  }, 60_000);
});

describe('short links', () => {
  test('a car that has waited pulls into the end of its turn that no one else crosses', () => {
    // A short link after a junction (Road Lab trims streets hard at odd-angled junctions) holds
    // less than a car, so the driver used to wait at the line for the street beyond to clear.
    const held = (free: boolean): number => {
      const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
      const w = (sim as unknown as { traffic: Traffic }).traffic;
      if (!free) {
        w.junctions.freeEnd = (): number => 0;
      }
      let ticks = 0;
      const run = w.run.bind(w);
      w.run = (): void => {
        run();
        for (let s = 0; s < w.count; s++) {
          if (w.outHeld[s] === Held.noRoom) ticks++;
        }
      };
      sim.runUntil(Math.round(8.5 * TICKS_PER_HOUR));
      return ticks;
    };
    const on = held(true);
    const off = held(false);
    expect(on).toBeLessThan(off);
  }, 60_000);
});
