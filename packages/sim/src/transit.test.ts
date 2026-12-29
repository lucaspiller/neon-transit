import { generateCity } from '@neon-transit/citygen';
import type { City } from '@neon-transit/core';
import { StreetKind, stopDirected, TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { modeShares } from './choice.ts';
import type { Command } from './commands.ts';
import { RoadNetwork } from './network.ts';
import { decodeSave, encodeSave } from './save.ts';
import { Simulation } from './simulation.ts';
import type { TinyNode } from './test-city.ts';
import { tinyCity } from './test-city.ts';
import {
  busLanes,
  busTime,
  climbShare,
  draftRoute,
  coverageGrid,
  planLinePath,
  routeLeg,
} from './transit.ts';
import { BUS_COST, BUS_HOURLY_COST, BUS_RESALE, START_MONEY, STOP_COST } from './tuning.ts';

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

/** Whether a path ever takes a street straight back the way it came, other than at a dead end. */
function uTurns(network: RoadNetwork, edges: Int32Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < edges.length; i++) {
    const d = edges[i] ?? 0;
    const next = edges[(i + 1) % edges.length] ?? 0;
    const node = network.head[d] ?? 0;
    const degree = (network.outStart[node + 1] ?? 0) - (network.outStart[node] ?? 0);
    if (next === (d ^ 1) && degree > 1) {
      out.push(node);
    }
  }
  return out;
}

/**
 * Two 100 m blocks side by side:
 *   3 - 4 - 5
 *   |   |   |
 *   0 - 1 - 2
 * Edges 0: 0-1, 1: 1-2, 2: 3-4, 3: 4-5, 4: 0-3, 5: 1-4, 6: 2-5.
 */
function ladder(kind: StreetKind = StreetKind.street): City {
  const city = tinyCity(
    [
      [0, 0],
      [100, 0],
      [200, 0],
      [0, 100],
      [100, 100],
      [200, 100],
    ],
    [
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 3, to: 4 },
      { from: 4, to: 5 },
      { from: 0, to: 3 },
      { from: 1, to: 4 },
      { from: 2, to: 5 },
    ],
    [],
  );
  city.edges.kind.fill(kind);
  return city;
}

describe('line paths', () => {
  test('a round trip calls at each stop once, from its kerb, turning back only at dead ends', () => {
    const network = new RoadNetwork(street(5));
    const closed = new Uint8Array(network.edgeCount);
    const stops = [
      { id: 0, edge: 0, t: 0.5, side: 1 as const },
      { id: 1, edge: 2, t: 0.5, side: 1 as const },
      { id: 2, edge: 4, t: 0.5, side: 1 as const },
      { id: 3, edge: 2, t: 0.5, side: -1 as const },
    ];
    const path = planLinePath(network, closed, stops);
    if (path === undefined) {
      throw new Error('no path');
    }
    const P = path.edges.length;
    for (let i = 0; i < P; i++) {
      expect(network.head[path.edges[i] ?? 0]).toBe(network.tail[path.edges[(i + 1) % P] ?? 0]);
    }
    expect(Array.from(path.visitStop)).toEqual([0, 1, 2, 3]);
    for (let k = 0; k < 4; k++) {
      const stop = stops[k];
      expect(path.edges[path.visitSeg[k] ?? 0]).toBe(
        stopDirected(stop?.edge ?? 0, stop?.side ?? 1),
      );
      // Half way along the street, in metres into its lane (which starts short of the node).
      const d = stopDirected(stop?.edge ?? 0, stop?.side ?? 1);
      expect(path.visitAlong[k]).toBeCloseTo(75 - (network.lanes.laneStart[d >> 1] ?? 0), 5);
      expect(network.lanes.laneStart[d >> 1]).toBeGreaterThan(0);
    }
    // The street's ends are dead ends: the only places it turns.
    expect(uTurns(network, path.edges)).toEqual([]);
    expect(P).toBe(10);
  });

  test('a stop on the far kerb is reached round the block, never by turning in the street', () => {
    const network = new RoadNetwork(ladder());
    const closed = new Uint8Array(network.edgeCount);
    // Eastbound 0 → 1, then the westbound kerb a little further along the same street.
    const stops = [
      { id: 0, edge: 0, t: 0.4, side: 1 as const },
      { id: 1, edge: 0, t: 0.6, side: -1 as const },
    ];
    const path = planLinePath(network, closed, stops);
    if (path === undefined) {
      throw new Error('no path');
    }
    expect(uTurns(network, path.edges)).toEqual([]);
    expect(path.edges[path.visitSeg[0] ?? 0]).toBe(0);
    expect(path.edges[path.visitSeg[1] ?? 0]).toBe(1);
    // Round a block each way: 0→1, up and round to 1→0, round again back to 0→1.
    expect(path.edges.length).toBeGreaterThanOrEqual(8);
  });

  test('a stop after another on the same kerb further along is driven straight to', () => {
    const network = new RoadNetwork(ladder());
    const stops = [
      { id: 0, edge: 0, t: 0.3, side: 1 as const },
      { id: 1, edge: 0, t: 0.7, side: 1 as const },
    ];
    const path = planLinePath(network, new Uint8Array(network.edgeCount), stops);
    expect(path?.visitSeg[1]).toBe(0);
    expect(uTurns(network, path?.edges ?? new Int32Array(0))).toEqual([]);
  });

  test('a draft plans the same loop as the line it becomes, split at the stop under the cursor', () => {
    const city = ladder();
    const network = new RoadNetwork(city);
    const closed = new Uint8Array(network.edgeCount);
    const [s0, s1, s2] = [
      { id: 0, edge: 0, t: 0.4, side: 1 as const },
      { id: 1, edge: 0, t: 0.6, side: -1 as const },
      { id: 2, edge: 1, t: 0.5, side: 1 as const },
    ];
    const stops = [s0, s1, s2];
    const line = planLinePath(network, closed, stops);
    const time = busTime(network, closed);
    const legs = [routeLeg(network, time, s0, s1), routeLeg(network, time, s1, s2)];
    const closing = routeLeg(network, time, s2, s0);
    const draft = draftRoute(network, city.edges.kind, stops, legs, closing, true);
    if (line === undefined || draft === undefined) {
      throw new Error('no path');
    }
    const joined = [
      ...draft.route.edges,
      ...(draft.pending?.edges ?? []),
      ...(draft.closing?.edges ?? []),
    ];
    expect(joined).toEqual(Array.from(line.edges));
    // The pending leg ends on the hovered stop's kerb.
    expect(draft.pending?.edges.at(-1)).toBe(stopDirected(1, 1));
    expect(draft.route.lanes.length).toBe(2 * draft.route.edges.length);
  });

  test('buses keep to the kerb lane, and take the inner lane before a left turn on 2-lane streets', () => {
    // Eastbound 0 → 1, then left (north) up 1 → 4, then round.
    const path = {
      edges: Int32Array.of(0, 10, 5, 9),
      visitStop: Int32Array.of(0),
      visitSeg: Int32Array.of(0),
      visitAlong: Float64Array.of(10),
    };
    const narrowNet = new RoadNetwork(ladder());
    const narrow = busLanes(narrowNet, path);
    expect(narrowNet.lanes.lanes(0)).toBe(1);
    expect(Array.from(narrow)).toEqual(Array.from({ length: 8 }, () => narrow[0]));
    const network = new RoadNetwork(ladder(StreetKind.avenue));
    const wide = busLanes(network, path);
    expect(network.lanes.lanes(0)).toBe(2);
    const kerb = network.lanes.kerb(0);
    const inner = network.lanes.right(0, 0);
    expect(inner).toBeLessThan(kerb);
    // 0 → 1 then up 1 → 4 is a left turn: inner lane leaving edge 0.
    expect(wide[0]).toBeCloseTo(kerb, 5);
    expect(wide[1]).toBeCloseTo(inner, 5);
    expect(wide[2]).toBeCloseTo(kerb, 5);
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
      { id: 0, edge: 0, t: 0.5, side: 1 as const },
      { id: 1, edge: 1, t: 0.5, side: 1 as const },
    ];
    expect(planLinePath(network, new Uint8Array(2), stops)).toBeUndefined();
  });
});

describe('buses', () => {
  test('slow on climbs, not on descents', () => {
    const network = new RoadNetwork(street(1, (i) => i * 15));
    expect(climbShare(network, 0)).toBeLessThan(0.8);
    expect(climbShare(network, 1)).toBe(1);
  });

  test('run out past the far stop, turn at the dead end, and come back', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      { type: 'createLine', stops: [0, 1] },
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
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      { type: 'createLine', stops: [0, 1] },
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

  test('building goes on past zero money: no credit limit yet', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      { type: 'createLine', stops: [0, 1] },
      { type: 'setLineBuses', line: 0, count: 20 },
    ]);
    const output = sim.output();
    expect(output.busCount).toBe(20);
    // Within a few ticks of running costs.
    expect(output.economy.money).toBeCloseTo(START_MONEY - 2 * STOP_COST - 20 * BUS_COST, -1);
    expect(output.economy.locked).toBe(false);
  });

  test('a stop far from any street is refused', () => {
    const sim = new Simulation(street(3), undefined, { population: 0 });
    run(sim, [{ type: 'placeStop', x: 300, y: 900, side: 1 }]);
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

  /**
   * Stops every 250 m on a diagonal, each on the middle of the nearest
   * street, on the kerb heading to the next one; then back through the
   * middle ones from the other kerb.
   */
  function lineCommands(sim: Simulation): Command[] {
    const net = sim.network;
    const spots: { x: number; y: number; e: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const x = 600 + i * 250;
      const y = 600 + i * 250;
      let best = { d: Infinity, x, y, e: 0 };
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
          best = { d, x: mx, y: my, e };
        }
      }
      spots.push(best);
    }
    // 1 when the edge's from → to heads up the diagonal.
    const outSide = (e: number): 1 | -1 => {
      const a = net.tail[2 * e] ?? 0;
      const b = net.head[2 * e] ?? 0;
      return net.x(b) + net.y(b) > net.x(a) + net.y(a) ? 1 : -1;
    };
    const commands: Command[] = spots.map(({ x, y, e }) => ({
      type: 'placeStop',
      x,
      y,
      side: outSide(e),
    }));
    for (const { x, y, e } of spots.slice(1, -1).reverse()) {
      commands.push({ type: 'placeStop', x, y, side: outSide(e) === 1 ? -1 : 1 });
    }
    commands.push(
      { type: 'createLine', stops: Array.from({ length: 14 }, (_, i) => i) },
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

  test('a version 4 save loads its stops on the right kerb and its lines as round trips', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      { type: 'createLine', stops: [0, 1] },
      { type: 'setLineBuses', line: 0, count: 2 },
    ]);
    const text = encodeSave({ city: sim.city, sim: sim.snapshot() });
    const old = JSON.parse(text) as {
      version: number;
      sim: { transit: { stops: Record<string, unknown>[]; lines: Record<string, unknown>[] } };
    };
    old.version = 4;
    for (const stop of old.sim.transit.stops) {
      delete stop['side'];
    }
    for (const line of old.sim.transit.lines) {
      line['loop'] = false;
    }
    const loaded = new Simulation(sim.city, decodeSave(JSON.stringify(old)).sim);
    const view = loaded.output().transit;
    expect(view.stops.map((s) => s.side)).toEqual([1, 1]);
    expect(view.stops.map((s) => s.dir)).toEqual([0, 2 * 5]);
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0]?.buses).toBe(2);
    expect(Array.from(view.lines[0]?.edges ?? []).filter((d) => d === 0 || d === 10)).toEqual([
      0, 10,
    ]);
    loaded.runUntil(loaded.tick + 100);
  });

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
