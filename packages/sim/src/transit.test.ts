import { generateCity } from '@neon-transit/citygen';
import type { City } from '@neon-transit/core';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { modeShares } from './choice.ts';
import type { Command } from './commands.ts';
import { RoadNetwork } from './network.ts';
import { decodeSave, encodeSave } from './save.ts';
import { Simulation } from './simulation.ts';
import type { TinyNode } from './test-city.ts';
import { tinyCity } from './test-city.ts';
import {
  climbShare,
  coverageGrid,
  isNearerPass,
  pathStarts,
  planLinePath,
  visitOrder,
} from './transit.ts';
import {
  BUS_COST,
  BUS_HOURLY_COST,
  BUS_RESALE,
  CREDIT_LIMIT,
  START_MONEY,
  STOP_COST,
} from './tuning.ts';

/** A straight street east along y = 60, in 150 m blocks, with a home on each. */
function street(blocks: number, z: (i: number) => number = () => 0): City {
  const nodes: TinyNode[] = [];
  for (let i = 0; i <= blocks; i++) {
    nodes.push([75 + 150 * i, 60, z(i)]);
  }
  return tinyCity(
    nodes,
    Array.from({ length: blocks }, (_, i) => ({ from: i, to: i + 1 })),
    Array.from({ length: blocks }, (_, i) => ({
      x: 150 + 150 * i,
      y: 75,
      front: i,
      uses: { homes: 10 },
    })),
  );
}

/** Applies commands on the next tick, in order, and steps past them. */
function run(sim: Simulation, commands: readonly Command[]): void {
  for (const command of commands) {
    sim.enqueue({ tick: sim.tick, command });
  }
  sim.step();
}

describe('line paths', () => {
  test('there-and-back lines visit the middle stops both ways; loops visit each once', () => {
    expect(visitOrder([4, 5, 6, 7], false)).toEqual([4, 5, 6, 7, 6, 5]);
    expect(visitOrder([4, 5, 6, 7], true)).toEqual([4, 5, 6, 7]);
    expect(visitOrder([4, 5], false)).toEqual([4, 5]);
  });

  test('a path is a cycle of joined edges through every visit', () => {
    const city = street(5);
    const network = new RoadNetwork(city);
    const closed = new Uint8Array(network.edgeCount);
    const stops = [
      { id: 0, edge: 0, t: 0.5 },
      { id: 1, edge: 2, t: 0.5 },
      { id: 2, edge: 4, t: 0.5 },
    ];
    const path = planLinePath(network, closed, stops, false);
    expect(path).toBeDefined();
    if (path === undefined) {
      return;
    }
    const P = path.edges.length;
    for (let i = 0; i < P; i++) {
      expect(network.head[path.edges[i] ?? 0]).toBe(network.tail[path.edges[(i + 1) % P] ?? 0]);
    }
    expect(Array.from(path.visitStop)).toEqual([0, 1, 2, 1]);
    // Out along the street, back the other way.
    for (let k = 0; k < 4; k++) {
      const d = path.edges[path.visitSeg[k] ?? 0] ?? 0;
      expect(d >> 1).toBe(stops[path.visitStop[k] ?? 0]?.edge);
      expect(path.visitAlong[k]).toBeCloseTo(75, 0);
    }
    const outbound = path.edges[path.visitSeg[1] ?? 0] ?? 0;
    const inbound = path.edges[path.visitSeg[3] ?? 0] ?? 0;
    expect(outbound & 1).not.toBe(inbound & 1);
  });

  test('stops that roads cannot join give no path', () => {
    const city = tinyCity(
      [
        [0, 0],
        [100, 0],
        [500, 0],
        [600, 0],
      ],
      [
        { from: 0, to: 1 },
        { from: 2, to: 3 },
      ],
      [],
    );
    const network = new RoadNetwork(city);
    const stops = [
      { id: 0, edge: 0, t: 0.5 },
      { id: 1, edge: 1, t: 0.5 },
    ];
    expect(planLinePath(network, new Uint8Array(2), stops, false)).toBeUndefined();
  });

  test('a passenger boards only a bus heading their way', () => {
    const network = new RoadNetwork(street(5));
    const stops = [0, 2, 4].map((edge, id) => ({ id, edge, t: 0.5 }));
    const path = planLinePath(network, new Uint8Array(5), stops, false);
    if (path === undefined) {
      throw new Error('no path');
    }
    const starts = pathStarts(network, path);
    // Visits 0, 1, 2, 1: at the middle stop going out (visit 1) and coming back (visit 3).
    expect(isNearerPass(path, starts, 1, 2)).toBe(true);
    expect(isNearerPass(path, starts, 1, 0)).toBe(false);
    expect(isNearerPass(path, starts, 3, 0)).toBe(true);
    expect(isNearerPass(path, starts, 3, 2)).toBe(false);
  });
});

describe('buses', () => {
  test('slow on climbs, not on descents', () => {
    const network = new RoadNetwork(street(1, (i) => i * 15));
    expect(climbShare(network, 0)).toBeLessThan(0.8);
    expect(climbShare(network, 1)).toBe(1);
  });

  test('run out to the end of a there-and-back line and back again', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62 },
      { type: 'placeStop', x: 900, y: 62 },
      { type: 'createLine', stops: [0, 1], loop: false },
      { type: 'setLineBuses', line: 0, count: 1 },
    ]);
    expect(sim.output().notices).toEqual([]);
    const xs: number[] = [];
    // About 1.7 km round, at up to 12 m/s.
    for (let i = 0; i < 5000; i++) {
      sim.step();
      xs.push(sim.output().busX[0] ?? 0);
    }
    const far = xs.findIndex((x) => x > 880);
    expect(far).toBeGreaterThan(0);
    expect(xs.slice(far).some((x) => x < 170)).toBe(true);
    // Turning at the dead end beyond the far stop, not running off the street.
    expect(Math.max(...xs)).toBeLessThanOrEqual(975);
  });

  test('cost money to buy and run, and give some back when sold', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62 },
      { type: 'placeStop', x: 900, y: 62 },
      { type: 'createLine', stops: [0, 1], loop: false },
      { type: 'setLineBuses', line: 0, count: 3 },
    ]);
    const bought = START_MONEY - 2 * STOP_COST - 3 * BUS_COST;
    expect(sim.output().economy.money).toBeCloseTo(bought, 0);
    sim.runUntil(sim.tick + TICKS_PER_HOUR);
    expect(sim.output().economy.money).toBeCloseTo(bought - 3 * BUS_HOURLY_COST, 0);
    run(sim, [{ type: 'setLineBuses', line: 0, count: 1 }]);
    expect(sim.output().busCount).toBe(1);
    expect(sim.output().economy.stats.capitalSpent).toBeCloseTo(
      2 * STOP_COST + 3 * BUS_COST - 2 * BUS_COST * BUS_RESALE,
      0,
    );
  });

  test('nothing is bought past the credit limit', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62 },
      { type: 'placeStop', x: 900, y: 62 },
      { type: 'createLine', stops: [0, 1], loop: false },
      { type: 'setLineBuses', line: 0, count: 20 },
    ]);
    const output = sim.output();
    const affordable = Math.floor((START_MONEY + CREDIT_LIMIT - 2 * STOP_COST) / BUS_COST);
    expect(output.busCount).toBe(affordable);
    expect(output.economy.money).toBeGreaterThanOrEqual(-CREDIT_LIMIT);
    expect(output.notices.join()).toMatch(/credit/);
  });

  test('a stop far from any street is refused', () => {
    const sim = new Simulation(street(3), undefined, { population: 0 });
    run(sim, [{ type: 'placeStop', x: 300, y: 900 }]);
    const output = sim.output();
    expect(output.transit.stops).toEqual([]);
    expect(output.economy.money).toBe(START_MONEY);
    expect(output.notices).toHaveLength(1);
  });
});

describe('mode choice', () => {
  test('the shares add up, and the cheapest way gets the most', () => {
    const shares = modeShares({ walk: 900, drive: 700, bus: 600 });
    expect(shares[0] + shares[1] + shares[2]).toBeCloseTo(1, 10);
    expect(shares[2]).toBeGreaterThan(shares[1]);
    expect(shares[1]).toBeGreaterThan(shares[0]);
    expect(modeShares({ walk: 900, drive: Infinity, bus: Infinity })).toEqual([1, 0, 0]);
  });
});

describe('a line in a city', () => {
  const city = generateCity(7);
  const population = 3000;

  /** Stops every 250 m on a diagonal, each on the middle of the nearest street. */
  function lineCommands(sim: Simulation): Command[] {
    const net = sim.network;
    const commands: Command[] = [];
    for (let i = 0; i < 8; i++) {
      const x = 600 + i * 250;
      const y = 600 + i * 250;
      let best = { d: Infinity, x, y };
      for (let e = 0; e < net.edgeCount; e++) {
        if ((net.carSpeed[2 * e] ?? 0) === 0) {
          continue;
        }
        const a = net.tail[2 * e] ?? 0;
        const b = net.head[2 * e] ?? 0;
        const mx = (net.x(a) + net.x(b)) / 2;
        const my = (net.y(a) + net.y(b)) / 2;
        const d = Math.hypot(mx - x, my - y);
        if (d < best.d) {
          best = { d, x: mx, y: my };
        }
      }
      commands.push({ type: 'placeStop', x: best.x, y: best.y });
    }
    commands.push(
      { type: 'createLine', stops: [0, 1, 2, 3, 4, 5, 6, 7], loop: false },
      { type: 'setLineBuses', line: 0, count: 6 },
    );
    return commands;
  }

  function fresh(): Simulation {
    const sim = new Simulation(city, undefined, { population });
    lineCommands(sim).forEach((command, i) => {
      sim.enqueue({ tick: 1 + i, command });
    });
    return sim;
  }

  const end = 9 * TICKS_PER_HOUR;

  test('fills, takes fares and keeps its books straight', () => {
    const sim = fresh();
    sim.runUntil(end);
    const { economy } = sim.output();
    expect(sim.output().notices).toEqual([]);
    expect(economy.stats.boardings).toBeGreaterThan(5);
    expect(economy.stats.fareIncome).toBe(economy.stats.boardings * 2);
    expect(economy.money).toBeCloseTo(
      START_MONEY -
        economy.stats.capitalSpent -
        economy.stats.runningCosts +
        economy.stats.fareIncome,
      6,
    );
  });

  test('saving and loading with people on the buses changes nothing', () => {
    const straight = fresh();
    straight.runUntil(end);
    const sim = fresh();
    sim.runUntil(Math.round(7.5 * TICKS_PER_HOUR));
    expect(sim.counts().riding + sim.counts().waiting).toBeGreaterThan(0);
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const resumed = new Simulation(save.city, save.sim);
    expect(resumed.hash()).toBe(sim.hash());
    resumed.runUntil(end);
    expect(resumed.hash()).toBe(straight.hash());
  }, 30_000);

  test('a G2 save loads with no bus network', () => {
    const sim = new Simulation(street(3), undefined, { population: 20 });
    const text = encodeSave({ city: sim.city, sim: sim.snapshot() });
    const old = JSON.parse(text) as { version: number; sim: Record<string, unknown> };
    old.version = 3;
    delete old.sim['transit'];
    const loaded = new Simulation(sim.city, decodeSave(JSON.stringify(old)).sim);
    expect(loaded.output().economy.money).toBe(START_MONEY);
    loaded.runUntil(100);
  });
});

describe('coverageGrid', () => {
  test('is 0 without a running line, and fades with distance and headway', () => {
    const stops = [{ id: 3, x: 150, y: 150 }];
    expect(Math.max(...coverageGrid(4, 100, stops, []))).toBe(0);
    const often = coverageGrid(4, 100, stops, [{ stops: [3], headway: 60 }]);
    const rarely = coverageGrid(4, 100, stops, [{ stops: [3], headway: 40 * 60 }]);
    const near = often[1 * 4 + 1] ?? 0;
    const far = often[3 * 4 + 3] ?? 0;
    expect(near).toBeGreaterThan(far);
    expect(near).toBeLessThanOrEqual(1);
    expect(rarely[1 * 4 + 1]).toBeCloseTo(near / 4, 5);
    const none = coverageGrid(4, 100, stops, [{ stops: [3], headway: Infinity }]);
    expect(Math.max(...none)).toBe(0);
  });
});
