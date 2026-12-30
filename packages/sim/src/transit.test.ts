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
import { TEST_MAP_POPULATION, TEST_MAPS } from './test-maps.ts';
import type { TransitInputs, TransitLineInput } from './transit.ts';
import {
  buildTransitTable,
  busLanes,
  busTime,
  climbShare,
  draftRoute,
  coverageGrid,
  planLinePath,
  routeLeg,
} from './transit.ts';
import {
  BUS_COST,
  BUS_HOURLY_COST,
  BUS_RESALE,
  DEPOT_BASE_COST,
  DUE_CONDITION,
  PARKED_COST_SHARE,
  START_MONEY,
  URGENT_CONDITION,
  YARD_SECONDS,
} from './tuning.ts';
import { depotSite } from './depots.ts';
import type { Citizens } from './citizens.ts';
import { CitizenFlag, Phase } from './citizens.ts';
import { WalkTrees } from './walk-routes.ts';
import { Walkways } from './walkways.ts';
import { BusFlag, BusMode } from './transit.ts';

/** A straight street east along y = 60, in 150 m blocks, with a home on each. */
function street(blocks: number, z: (i: number) => number = () => 0): City {
  const nodes: TinyNode[] = [];
  for (let i = 0; i <= blocks; i++) {
    nodes.push([75 + 150 * i, 60, z(i)]);
  }
  return tinyCity(
    nodes,
    Array.from({ length: blocks }, (_, i) => ({ from: i, to: i + 1 })),
    [
      ...Array.from({ length: blocks }, (_, i) => ({
        x: 150 + 150 * i,
        y: 75,
        front: i,
        uses: { homes: 10 },
      })),
      // A yard south of the first street, big enough for a depot.
      { x: 450, y: 30, front: 2, uses: { industry: 5 }, side: 30 },
    ],
  );
}

/** A depot on the yard south of the third block. */
const DEPOT: Command = { type: 'placeDepot', x: 450, y: 30 };

/**
 * A version 5 save of a sim with lines and no depots: `buses` buses on
 * line 0, spread over its first visits, in the shape version 5 wrote.
 */
function fakeVersion5(sim: Simulation, buses: number): string {
  const snap = sim.snapshot();
  const path = snap.transit.lines[0]?.path;
  const fields = {
    id: Int32Array.from({ length: buses }, (_, i) => i),
    line: new Int32Array(buses),
    seg: Int32Array.from({ length: buses }, (_, i) => path?.visitSeg[i] ?? 0),
    along: Float64Array.from({ length: buses }, (_, i) => path?.visitAlong[i] ?? 0),
    visit: Int32Array.from({ length: buses }, (_, i) => i),
    dwell: new Int32Array(buses),
    hold: new Int32Array(buses),
    wait: new Int32Array(buses),
    flags: new Uint8Array(buses),
    load: new Int32Array(buses),
  };
  const {
    depots: _d,
    trips: _t,
    profile: _p,
    nextDepotId: _n,
    stats: { emptySeconds: _e, serviced: _s, ...stats },
    ...transit
  } = snap.transit;
  const old = {
    ...snap,
    transit: {
      ...transit,
      stats,
      buses: { count: buses, ...fields },
      nextBusId: buses,
      lines: transit.lines.map(
        ({ depot: _a, headway: _b, periods: _c, nextDispatch: _f, ...line }) => line,
      ),
    },
  };
  const parsed = JSON.parse(
    encodeSave({ city: sim.city, sim: old as unknown as typeof snap }),
  ) as Record<string, unknown>;
  return JSON.stringify({ ...parsed, version: 5 });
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
      expect(path.visitAlong[k]).toBeCloseTo(75 - (network.lanes.laneFromNode[d] ?? 0), 5);
      expect(network.lanes.laneFromNode[d]).toBeGreaterThan(0);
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
      DEPOT,
      { type: 'createLine', stops: [0, 1] },
      { type: 'buyBuses', depot: 0, count: 1 },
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

  test('cost money to buy and keep, and give some back when sold', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [DEPOT, { type: 'buyBuses', depot: 0, count: 3 }]);
    const bought = START_MONEY - DEPOT_BASE_COST - 3 * BUS_COST;
    expect(sim.output().economy.money).toBeCloseTo(bought, 0);
    const before = sim.output().economy.money;
    sim.runUntil(sim.tick + TICKS_PER_HOUR);
    // Parked, they cost a share of running ones.
    expect(sim.output().economy.money).toBeCloseTo(
      before - 3 * BUS_HOURLY_COST * PARKED_COST_SHARE,
      0,
    );
    run(sim, [{ type: 'sellBuses', depot: 0, count: 2 }]);
    expect(sim.output().transit.depots[0]?.buses).toBe(1);
    expect(sim.output().economy.stats.capitalSpent).toBeCloseTo(
      DEPOT_BASE_COST + 3 * BUS_COST - 2 * BUS_COST * BUS_RESALE,
      0,
    );
  });

  test('building goes on past zero money: no credit limit yet', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [DEPOT, { type: 'buyBuses', depot: 0, count: 20 }]);
    const output = sim.output();
    expect(output.transit.depots[0]?.buses).toBe(20);
    expect(output.economy.money).toBeCloseTo(START_MONEY - DEPOT_BASE_COST - 20 * BUS_COST, -1);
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

describe('depots', () => {
  /** A line along the street from a depot with `count` buses, at `headway` seconds. */
  function withLine(count: number, headway = 120): Simulation {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      DEPOT,
      { type: 'buyBuses', depot: 0, count },
      { type: 'createLine', stops: [0, 1] },
      { type: 'setLineHeadway', line: 0, headway, periods: [headway, headway, headway, headway] },
    ]);
    return sim;
  }

  test('only big enough lots on a bus street take one', () => {
    const city = street(6);
    expect(depotSite(city, 450, 30)?.lot).toBe(6);
    // The homes are 10 m squares: too small.
    expect(depotSite(city, 300, 75)).toBeUndefined();
    expect(depotSite(city, 450, 30, new Set([6]))).toBeUndefined();
  });

  test('a line with no depot waits for one', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      { type: 'createLine', stops: [0, 1] },
    ]);
    const out = sim.output();
    expect(out.transit.lines[0]?.depot).toBe(-1);
    expect(out.notices).toHaveLength(1);
    run(sim, [DEPOT]);
    expect(sim.output().transit.lines[0]?.depot).toBe(0);
  });

  test('send out as many buses as the headway needs, spaced by it, and keep the rest', () => {
    const sim = withLine(6);
    sim.runUntil(sim.tick + 30 * 60 * 4);
    const line = sim.output().transit.lines[0];
    const depot = sim.output().transit.depots[0];
    expect(line?.needs).toBeGreaterThan(0);
    expect(line?.needs).toBeLessThan(6);
    expect(line?.buses).toBe(line?.needs);
    expect(depot?.inDepot).toBe(6 - (line?.needs ?? 0));
    expect(sim.output().economy.stats.emptySeconds).toBeGreaterThan(0);
  });

  test('a longer headway sends buses home, and they park', () => {
    const sim = withLine(6, 60);
    sim.runUntil(sim.tick + 30 * 60 * 6);
    const many = sim.output().transit.lines[0]?.buses ?? 0;
    expect(many).toBeGreaterThan(1);
    run(sim, [{ type: 'setLineHeadway', line: 0, headway: 1800, periods: null }]);
    // Long enough to drive home, short of the last bus wearing down to due.
    sim.runUntil(sim.tick + 30 * 60 * 3);
    const out = sim.output();
    expect(out.transit.lines[0]?.buses).toBe(1);
    expect(out.busCount).toBe(1);
    expect(out.transit.depots[0]?.inDepot).toBe(5);
  });

  test('buses drive out of the shed to the street, and back into it', () => {
    const sim = withLine(1, 600);
    const depot = () => sim.output().transit.depots[0];
    // Step to the first tick the bus is out.
    while (sim.output().busCount === 0) {
      sim.step();
    }
    const start = sim.output();
    const shed = depot();
    expect(
      Math.hypot((start.busX[0] ?? 0) - (shed?.x ?? 0), (start.busY[0] ?? 0) - (shed?.y ?? 0)),
    ).toBeLessThan(2);
    sim.runUntil(sim.tick + YARD_SECONDS * 20);
    const kerb = sim.output();
    expect(
      Math.hypot(
        (kerb.busX[0] ?? 0) - (shed?.gateX ?? 0),
        (kerb.busY[0] ?? 0) - (shed?.gateY ?? 0),
      ),
    ).toBeLessThan(8);
    // Sent home, it's still drawn crossing the yard after reaching the gate.
    run(sim, [
      { type: 'setLineDepot', line: 0, depot: 0 },
      { type: 'removeLine', line: 0 },
    ]);
    let last = sim.output();
    while (sim.output().busCount > 0) {
      last = sim.output();
      sim.step();
    }
    expect(
      Math.hypot((last.busX[0] ?? 0) - (shed?.x ?? 0), (last.busY[0] ?? 0) - (shed?.y ?? 0)),
    ).toBeLessThan(2);
    expect(depot()?.inDepot).toBe(1);
  });

  test('worn buses go in, swap with a spare, and come back serviced', () => {
    const sim = withLine(3, 600);
    sim.runUntil(sim.tick + 30 * 60 * 2);
    expect(sim.output().transit.lines[0]?.buses).toBe(1);
    // Wear the bus on the line out by hand.
    const snap = sim.snapshot();
    const b = snap.transit.buses;
    for (let i = 0; i < b.count; i++) {
      if (b.mode[i] === BusMode.line) {
        b.condition[i] = DUE_CONDITION - 0.05;
      }
    }
    const worn = new Simulation(sim.city, snap);
    worn.runUntil(worn.tick + 30 * 60 * 20);
    const out = worn.output();
    expect(out.economy.stats.serviced).toBeGreaterThanOrEqual(1);
    expect(out.transit.lines[0]?.buses).toBe(1);
    expect(Math.min(...out.busCondition)).toBeGreaterThan(DUE_CONDITION);
  }, 60_000);

  test('an urgent bus goes in even with no spare', () => {
    const sim = withLine(1, 600);
    sim.runUntil(sim.tick + 30 * 60 * 2);
    const snap = sim.snapshot();
    snap.transit.buses.condition[0] = URGENT_CONDITION - 0.05;
    const worn = new Simulation(sim.city, snap);
    let wentIn = false;
    for (let k = 0; k < 30 * 60 * 2; k++) {
      worn.step();
      wentIn ||= worn.output().transit.depots[0]?.inDepot === 1;
    }
    expect(wentIn).toBe(true);
  });

  test('the panels get call times, every bus, and one bus sent in or sold', () => {
    const sim = withLine(3, 600);
    sim.runUntil(sim.tick + 30 * 60 * 2);
    let out = sim.output();
    const line = out.transit.lines[0];
    expect(line?.visits.map((v) => v.stop)).toEqual([0, 1]);
    expect(line?.visits[0]?.offset).toBe(0);
    expect(line?.visits[1]?.offset).toBeGreaterThan(0);
    expect(line?.visits[1]?.offset).toBeLessThan(line?.roundTrip ?? 0);
    expect(line?.length).toBeGreaterThan(1000);
    expect(line?.depotTimes[0]?.depot).toBe(0);
    expect(line?.depotTimes[0]?.seconds).toBeLessThan(120);
    expect(Array.from(out.fleetId)).toEqual([0, 1, 2]);
    expect(out.lineLedgers[0]?.today.costs).toBeGreaterThan(0);
    expect(out.lineLedgers[0]?.total.costs).toBe(out.lineLedgers[0]?.today.costs);
    const running = out.busId[0] ?? -1;
    run(sim, [{ type: 'sendBusToDepot', bus: running }]);
    out = sim.output();
    const k = Array.from(out.fleetId).indexOf(running);
    expect(out.fleetMode[k]).toBe(BusMode.back);
    expect((out.fleetFlags[k] ?? 0) & BusFlag.held).not.toBe(0);
    // A spare goes out to cover it.
    sim.runUntil(sim.tick + 30 * 60);
    out = sim.output();
    expect(out.transit.lines[0]?.buses).toBe(1);
    expect(out.busId).not.toContain(running);
    run(sim, [{ type: 'sellBus', bus: running }]);
    expect(Array.from(sim.output().fleetId)).not.toContain(running);
    expect(sim.output().notices).toEqual([]);
  });

  test('closing a depot sells its buses and leaves its lines without one', () => {
    const sim = withLine(4);
    sim.runUntil(sim.tick + 30 * 60 * 2);
    const before = sim.output().economy.money;
    run(sim, [{ type: 'removeDepot', depot: 0 }]);
    const out = sim.output();
    expect(out.busCount).toBe(0);
    expect(out.transit.depots).toEqual([]);
    expect(out.transit.lines[0]?.depot).toBe(-1);
    expect(out.economy.money).toBeGreaterThan(before + 3 * BUS_COST * BUS_RESALE);
  });

  test('a version 5 save gets a free depot and a headway from its bus count', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      { type: 'createLine', stops: [0, 1] },
    ]);
    const loaded = new Simulation(sim.city, decodeSave(fakeVersion5(sim, 2)).sim);
    const view = loaded.output().transit;
    expect(view.depots).toHaveLength(1);
    expect(view.depots[0]?.buses).toBe(2);
    expect(view.lines[0]?.depot).toBe(0);
    expect(view.lines[0]?.buses).toBe(2);
    expect(view.lines[0]?.baseHeadway).toBeGreaterThanOrEqual(60);
    loaded.runUntil(loaded.tick + 1000);
    const again = new Simulation(
      loaded.city,
      decodeSave(encodeSave({ city: loaded.city, sim: loaded.snapshot() })).sim,
    );
    expect(again.hash()).toBe(loaded.hash());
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
  const city = TEST_MAPS.grid();
  const population = TEST_MAP_POPULATION;

  /**
   * Stops up a staircase from the grid's north-west corner to its east
   * side, each on the middle of a street, on the kerb heading to the next
   * one; then back through the middle ones from the other kerb.
   */
  function lineCommands(sim: Simulation): Command[] {
    const net = sim.network;
    const spots: { x: number; y: number; e: number }[] = [];
    for (let i = 0; i < 5; i++) {
      // Along a street, then up the next one: (175, 100), (250, 175), (325, 250), ...
      const x = 175 + Math.ceil(i / 2) * 150 - (i % 2) * 75;
      const y = 100 + Math.floor(i / 2) * 150 + (i % 2) * 75;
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
      { type: 'placeDepot', x: spots[0]?.x ?? 0, y: spots[0]?.y ?? 0 },
      { type: 'buyBuses', depot: 0, count: 4 },
      { type: 'createLine', stops: Array.from({ length: 8 }, (_, i) => i) },
      { type: 'setLineHeadway', line: 0, headway: 150 },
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

  const end = 12 * TICKS_PER_HOUR;
  // One straight run to the end, shared: it takes seconds.
  let ran: Simulation | undefined;
  const straight = (): Simulation => {
    if (ran === undefined) {
      ran = fresh();
      ran.runUntil(end);
    }
    return ran;
  };

  test('fills, takes fares and keeps its books straight', () => {
    const sim = straight();
    const { economy } = sim.output();
    expect(sim.output().notices).toEqual([]);
    // How many by noon moves with every change to traffic; what matters is that people board and pay.
    expect(economy.stats.boardings).toBeGreaterThan(0);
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
    const sim = fresh();
    sim.runUntil(Math.round(8.5 * TICKS_PER_HOUR));
    expect(sim.counts().riding + sim.counts().waiting).toBeGreaterThan(0);
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const resumed = new Simulation(save.city, save.sim);
    expect(resumed.hash()).toBe(sim.hash());
    resumed.runUntil(end);
    expect(resumed.hash()).toBe(straight().hash());
  });

  test('a version 4 save loads its stops on the right kerb and its lines as round trips', () => {
    const sim = new Simulation(street(6), undefined, { population: 0 });
    run(sim, [
      { type: 'placeStop', x: 150, y: 62, side: -1 },
      { type: 'placeStop', x: 900, y: 62, side: -1 },
      { type: 'createLine', stops: [0, 1] },
    ]);
    const text = fakeVersion5(sim, 2);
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

describe('changes between stops', () => {
  /**
   * A street east along y = 0 (nodes 0, 1, 2) and one north along x = 1800
   * from y = gap (nodes 3, 4, 5), 1.8 km each, homes at the west end and
   * offices at the north. With `join`, a short street links the corner
   * (2 to 3); without, the only way between them is a parallel street at
   * y = gap all the way back west (nodes 6, 7). A yard on the east street
   * for a depot.
   *   6 ---- 7 ---- 3   (4, 5 north)
   *   |             :
   *   0 ---- 1 ---- 2
   */
  function corner(gap: number, join: boolean): City {
    return tinyCity(
      [
        [0, 0],
        [900, 0],
        [1800, 0],
        [1800, gap],
        [1800, 1100],
        [1800, 2000],
        [0, gap],
        [900, gap],
      ],
      [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
        { from: 3, to: 4 },
        { from: 4, to: 5 },
        { from: 0, to: 6 },
        { from: 6, to: 7 },
        { from: 7, to: 3 },
        ...(join ? [{ from: 2, to: 3 }] : []),
      ],
      [
        { x: 300, y: -40, front: 0, uses: { homes: 30 } },
        { x: 600, y: -40, front: 0, uses: { homes: 30 } },
        { x: 1840, y: 1700, front: 3, uses: { office: 30 } },
        { x: 1840, y: 1900, front: 3, uses: { office: 30 } },
        { x: 1300, y: -30, front: 1, uses: { industry: 5 }, side: 30 },
      ],
    );
  }

  /** Line 0 east along the first street, line 1 north up the second: stops 0, 1 and 2, 3. */
  const STOPS = (gap: number): Command[] => [
    { type: 'placeStop', x: 100, y: -2, side: 1 },
    { type: 'placeStop', x: 1700, y: -2, side: 1 },
    { type: 'placeStop', x: 1802, y: gap + 100, side: 1 },
    { type: 'placeStop', x: 1802, y: 1900, side: 1 },
  ];

  /**
   * The route table for the corner, with each line's buses every 5 minutes
   * and 5 minutes a leg: where someone from the homes to the offices boards,
   * and where they change.
   */
  function plan(gap: number, join: boolean): { bus: number; board: number; change: number } {
    const city = corner(gap, join);
    const sim = new Simulation(city, undefined, { population: 0 });
    const net = sim.network;
    const ways = new Walkways(city, net.lanes);
    const trees = new WalkTrees(net, ways);
    const at = [
      [100, 0, 0],
      [1700, 0, 2],
      [1800, gap + 100, 3],
      [1800, 1900, 5],
    ] as const;
    const line = (id: number, visits: number[]): TransitLineInput => ({
      id,
      visits: Int32Array.from(visits),
      legs: Float64Array.from([300, 300]),
      headway: 300,
      fare: 2,
    });
    const inputs: TransitInputs = {
      stopIds: Int32Array.from(at, (_, i) => i),
      stopNode: Int32Array.from(at, (s) => s[2]),
      stopX: Float64Array.from(at, (s) => s[0]),
      stopY: Float64Array.from(at, (s) => s[1]),
      lines: [line(0, [0, 1]), line(1, [2, 3])],
    };
    const zones = sim.zones;
    const S = at.length;
    const egress = new Float32Array(zones.count * S);
    for (let dz = 0; dz < zones.count; dz++) {
      const tree = trees.tree(zones.node[dz] ?? 0);
      for (let s = 0; s < S; s++) {
        egress[dz * S + s] = tree.dist[inputs.stopNode[s] ?? 0] ?? Infinity;
      }
    }
    const table = buildTransitTable(trees, zones, inputs, egress);
    const oz = zones.lotZone[0] ?? 0;
    const dz = zones.lotZone[3] ?? 0;
    const board = table.boardStop[oz * zones.count + dz] ?? -1;
    if (board >= 0) {
      // Line 0 from where they board, to stop 1.
      expect(table.rideLine[dz * S + board]).toBe(0);
      expect(table.rideAlight[dz * S + board]).toBe(1);
    }
    return {
      bus: table.bus[oz * zones.count + dz] ?? Infinity,
      board,
      change: table.changeStop[dz * S + 1] ?? -1,
    };
  }

  test('the route table changes on foot between stops round a corner', () => {
    expect(plan(150, true)).toEqual({ bus: expect.any(Number) as number, board: 0, change: 2 });
    expect(plan(150, true).bus).toBeLessThan(Infinity);
  });

  test('not between stops on parallel streets with no join, nor further apart than the limit', () => {
    // 180 m apart in a straight line, but a 3.9 km walk.
    expect(plan(150, false)).toEqual({ bus: Infinity, board: -1, change: -1 });
    // A 500 m walk, but 412 m apart.
    expect(plan(300, true)).toEqual({ bus: Infinity, board: -1, change: -1 });
  });

  /** The corner with both lines running from one depot, and people. */
  function cornerSim(): Simulation {
    const sim = new Simulation(corner(150, true), undefined, { population: 300 });
    run(sim, [
      ...STOPS(150),
      { type: 'placeDepot', x: 1300, y: -30 },
      { type: 'buyBuses', depot: 0, count: 8 },
      { type: 'createLine', stops: [0, 1] },
      { type: 'createLine', stops: [2, 3] },
      { type: 'setLineHeadway', line: 0, headway: 150 },
      { type: 'setLineHeadway', line: 1, headway: 150 },
    ]);
    return sim;
  }

  const inside = (sim: Simulation): Citizens => (sim as unknown as { citizens: Citizens }).citizens;

  test('someone gets off one line, walks round the corner, boards the other and gets to work', () => {
    const sim = cornerSim();
    expect(sim.output().notices).toEqual([]);
    const ctz = inside(sim);
    let phases = Uint8Array.from(ctz.phase);
    // The first to step off line 0 and set off on foot for stop 2.
    let who = -1;
    while (who < 0 && sim.tick < 11 * TICKS_PER_HOUR) {
      sim.step();
      for (let c = 0; c < ctz.home.length; c++) {
        if (
          phases[c] === Phase.ride &&
          ctz.phase[c] === Phase.walk &&
          ((ctz.flags[c] ?? 0) & CitizenFlag.toStop) !== 0
        ) {
          who = c;
          break;
        }
      }
      phases = Uint8Array.from(ctz.phase);
    }
    expect(who).toBeGreaterThanOrEqual(0);
    expect(ctz.stop[who]).toBe(2);
    const dest = ctz.dest[who];

    // Saving and loading mid-change changes nothing.
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const resumed = new Simulation(save.city, save.sim);
    expect(resumed.hash()).toBe(sim.hash());

    const seen = new Set<string>();
    while (sim.tick < 13 * TICKS_PER_HOUR && ctz.phase[who] !== Phase.at) {
      sim.step();
      const phase = ctz.phase[who];
      if (phase === Phase.wait) {
        seen.add(`wait ${String(ctz.stop[who])} for ${String(ctz.line[who])}`);
      } else if (phase === Phase.ride) {
        seen.add(`ride ${String(ctz.line[who])} to ${String(ctz.alight[who])}`);
      }
    }
    expect([...seen]).toEqual(['wait 2 for 1', 'ride 1 to 3']);
    expect(ctz.phase[who]).toBe(Phase.at);
    expect(ctz.lot[who]).toBe(dest);

    resumed.runUntil(sim.tick);
    expect(resumed.hash()).toBe(sim.hash());

    // Nobody lives by line 1: everyone on it changed onto it. The books add up.
    const { economy, lineLedgers } = sim.output();
    const boarded = lineLedgers.map((l) => l.total.boardings);
    expect(boarded[1]).toBeGreaterThan(0);
    expect(boarded[1]).toBeLessThanOrEqual(boarded[0] ?? 0);
    expect(economy.stats.boardings).toBe((boarded[0] ?? 0) + (boarded[1] ?? 0));
    expect(economy.stats.fareIncome).toBe(economy.stats.boardings * 2);
    expect(economy.money).toBeCloseTo(
      START_MONEY -
        economy.stats.capitalSpent -
        economy.stats.runningCosts +
        economy.stats.fareIncome,
      6,
    );
  });

  /**
   * The tram test's 400 m square of avenues (edges 0 to 3, anticlockwise
   * from the south-west corner), offices at its north-west corner, and a
   * street out east to homes (edges 5, 6). A 150 m street (4) joins it to
   * the square's south-east corner; closed to traffic, it's a footpath,
   * so buses turn at its end and stay off the square.
   */
  function tramAndBus(): City {
    return tinyCity(
      [
        [100, 100],
        [500, 100],
        [500, 500],
        [100, 500],
        [650, 100],
        [1500, 100],
        [2300, 100],
      ],
      [
        { from: 0, to: 1, kind: 2 },
        { from: 1, to: 2, kind: 2 },
        { from: 2, to: 3, kind: 2 },
        { from: 3, to: 0, kind: 2 },
        { from: 1, to: 4 },
        { from: 4, to: 5 },
        { from: 5, to: 6 },
      ],
      [
        { x: 140, y: 470, front: 2, uses: { office: 40 } },
        { x: 1900, y: 60, front: 6, uses: { homes: 30 } },
        { x: 2100, y: 60, front: 6, uses: { homes: 30 } },
        { x: 300, y: 140, front: 0, uses: { industry: 5 }, side: 30 },
        { x: 1100, y: 70, front: 5, uses: { industry: 5 }, side: 30 },
      ],
    );
  }

  test('someone changes from a bus to a tram at a stop round the corner', () => {
    const sim = new Simulation(tramAndBus(), undefined, { population: 300 });
    run(sim, [
      { type: 'closeStreet', x: 575, y: 100, closed: true },
      ...[0, 1, 2, 3].map((e): Command => ({
        type: 'linkTrack',
        from: { road: e, lane: 3, t: 1 },
        to: { road: (e + 1) % 4, lane: 3, t: 0 },
      })),
      // Tram stops 0 (north up the east side, 212 m from bus stop 3) and 1 (by the offices).
      { type: 'placeStop', x: 504, y: 180, side: 1 },
      { type: 'placeStop', x: 150, y: 496, side: 1 },
      // Bus stops 2 (by the homes) and 3 (at the footpath), heading west.
      { type: 'placeStop', x: 2200, y: 102, side: -1 },
      { type: 'placeStop', x: 700, y: 102, side: -1 },
      { type: 'placeDepot', x: 300, y: 140, mode: 'tram' },
      { type: 'placeDepot', x: 1100, y: 70 },
      { type: 'buyBuses', depot: 0, count: 2 },
      { type: 'buyBuses', depot: 1, count: 6 },
      { type: 'createLine', stops: [0, 1], mode: 'tram' },
      { type: 'createLine', stops: [2, 3] },
      { type: 'setLineHeadway', line: 0, headway: 150 },
      { type: 'setLineHeadway', line: 1, headway: 150 },
    ]);
    expect(sim.output().notices).toEqual([]);
    sim.runUntil(11 * TICKS_PER_HOUR);
    // Nobody lives by the tram: everyone on it came off the bus.
    const boarded = sim.output().lineLedgers.map((l) => l.total.boardings);
    expect(boarded[1]).toBeGreaterThan(0);
    expect(boarded[0]).toBeGreaterThan(0);
  });
});
