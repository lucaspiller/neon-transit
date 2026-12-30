import { StreetFlag } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { driveProbability, journeyCosts, parkingPenalty } from './choice.ts';
import { RoadNetwork } from './network.ts';
import { Simulation } from './simulation.ts';
import type { TinyEdge, TinyLot, TinyNode } from './test-city.ts';
import { tinyCity } from './test-city.ts';
import {
  CAR_SPEED,
  PARKING_FULL_PENALTY,
  SIGNAL_DELAY,
  STAIRS_MIN_SPEED,
  WALK_SPEED,
} from './tuning.ts';

/** A straight street east along y = 60 with a lot in each 150 m zone. */
function line(
  zones: number,
  edge: Partial<TinyEdge> = {},
): {
  nodes: TinyNode[];
  edges: TinyEdge[];
  lots: TinyLot[];
} {
  const nodes: TinyNode[] = [];
  const edges: TinyEdge[] = [];
  const lots: TinyLot[] = [];
  for (let i = 0; i < zones; i++) {
    nodes.push([75 + 150 * i, 60]);
    if (i > 0) {
      edges.push({ from: i - 1, to: i, ...edge });
    }
    lots.push({ x: 75 + 150 * i, y: 75, front: Math.max(i - 1, 0), uses: { homes: 10 } });
  }
  return { nodes, edges, lots };
}

function simFor(city: ReturnType<typeof tinyCity>): Simulation {
  return new Simulation(city, undefined, { population: 0 });
}

describe('journey costs', () => {
  test('short hops are walked, long trips driven', () => {
    const { nodes, edges, lots } = line(20);
    const sim = simFor(tinyCity(nodes, edges, lots));
    const near = journeyCosts(sim.routeTable, sim.zones, 0, 1);
    const far = journeyCosts(sim.routeTable, sim.zones, 0, 19);
    expect(driveProbability(near)).toBeLessThan(0.1);
    expect(driveProbability(far)).toBeGreaterThan(0.9);
  });

  test('within one zone the only way is to walk', () => {
    const city = tinyCity(
      [
        [0, 60],
        [140, 60],
      ],
      [{ from: 0, to: 1 }],
      [
        { x: 20, y: 75, front: 0, uses: { homes: 1 } },
        { x: 120, y: 75, front: 0, uses: { retail: 1 } },
      ],
    );
    const sim = simFor(city);
    const costs = journeyCosts(sim.routeTable, sim.zones, 0, 1);
    expect(costs.drive).toBe(Infinity);
    expect(driveProbability(costs)).toBe(0);
  });

  test('walking uphill is slower than walking down', () => {
    const city = tinyCity(
      [
        [0, 0, 0],
        [200, 0, 20],
      ],
      [{ from: 0, to: 1 }],
      [],
    );
    const network = new RoadNetwork(city);
    const up = network.walkTime[0] ?? 0;
    const down = network.walkTime[1] ?? 0;
    expect(up).toBeGreaterThan(down * 1.3);
    // Flat would be 200 m at walking speed; uphill at 10% is slower than that.
    expect(up).toBeGreaterThan(200 / WALK_SPEED);
  });

  test('stairs are a shortcut on foot, not by car', () => {
    // A square: west zone to east zone direct by stairs, or round 3 sides by street.
    const nodes: TinyNode[] = [
      [75, 60],
      [675, 60],
      [75, 660],
      [675, 660],
    ];
    const edges: TinyEdge[] = [
      { from: 0, to: 1, flags: StreetFlag.stairs },
      { from: 0, to: 2 },
      { from: 2, to: 3 },
      { from: 3, to: 1 },
    ];
    const lots: TinyLot[] = [
      { x: 75, y: 75, front: 1, uses: { homes: 1 } },
      { x: 675, y: 75, front: 3, uses: { office: 1 } },
    ];
    const sim = simFor(tinyCity(nodes, edges, lots));
    const table = sim.routeTable;
    const pair = (sim.zones.lotZone[0] ?? 0) * table.zones + (sim.zones.lotZone[1] ?? 0);
    expect(table.walk[pair]).toBeLessThan(600 / STAIRS_MIN_SPEED + 1);
    // Driving goes the long way: 1800 m at street speed.
    expect(table.drive[pair]).toBeGreaterThanOrEqual(1800 / CAR_SPEED[1] - 1);
  });

  test('signals add their wait to the drive', () => {
    // A crossroads of avenues has signals; the same plan in streets doesn't.
    const cross = (kind: 1 | 2): number => {
      const nodes: TinyNode[] = [
        [75, 60],
        [675, 60],
        [1275, 60],
        [675, 660],
        [675, -540],
      ];
      const edges: TinyEdge[] = [
        { from: 0, to: 1, kind },
        { from: 1, to: 2, kind },
        { from: 1, to: 3, kind },
        { from: 1, to: 4, kind },
      ];
      const lots: TinyLot[] = [
        { x: 75, y: 75, front: 0, uses: { homes: 1 } },
        { x: 1275, y: 75, front: 1, uses: { office: 1 } },
      ];
      const sim = simFor(tinyCity(nodes, edges, lots));
      const table = sim.routeTable;
      return (
        table.drive[(sim.zones.lotZone[0] ?? 0) * table.zones + (sim.zones.lotZone[1] ?? 0)] ?? 0
      );
    };
    const avenue = cross(2);
    expect(avenue).toBeCloseTo(1200 / CAR_SPEED[2] + SIGNAL_DELAY, 0);
    expect(cross(1)).toBeCloseTo(1200 / CAR_SPEED[1], 0);
  });

  test('full kerbs at the destination push people out of their cars', () => {
    const { nodes, edges, lots } = line(8);
    const sim = simFor(tinyCity(nodes, edges, lots));
    const table = sim.routeTable;
    const free = { ...table, parkingPenalty: new Float32Array(table.zones) };
    const full = {
      ...table,
      parkingPenalty: new Float32Array(table.zones).fill(PARKING_FULL_PENALTY),
    };
    const easy = driveProbability(journeyCosts(free, sim.zones, 0, 7));
    const hard = driveProbability(journeyCosts(full, sim.zones, 0, 7));
    expect(hard).toBeLessThan(easy - 0.3);
  });

  test('the parking penalty starts once kerbs are getting full, and searching for a space costs more', () => {
    expect(parkingPenalty(3, 10)).toBe(0);
    expect(parkingPenalty(5, 10)).toBeGreaterThan(0);
    expect(parkingPenalty(8, 10)).toBeGreaterThan(parkingPenalty(5, 10));
    expect(parkingPenalty(10, 10)).toBe(PARKING_FULL_PENALTY);
    expect(parkingPenalty(0, 0)).toBe(PARKING_FULL_PENALTY);
    expect(parkingPenalty(10, 10, 5)).toBeGreaterThan(PARKING_FULL_PENALTY);
    expect(parkingPenalty(8, 10, 5)).toBe(parkingPenalty(8, 10));
  });

  test('closing a street sends drivers round it', () => {
    // A ladder: 2 parallel streets joined at both ends.
    const nodes: TinyNode[] = [
      [75, 60],
      [1275, 60],
      [75, 360],
      [1275, 360],
    ];
    const edges: TinyEdge[] = [
      { from: 0, to: 1 },
      { from: 0, to: 2 },
      { from: 2, to: 3 },
      { from: 3, to: 1 },
    ];
    const lots: TinyLot[] = [
      { x: 75, y: 75, front: 0, uses: { homes: 1 } },
      { x: 1275, y: 75, front: 0, uses: { office: 1 } },
    ];
    const sim = simFor(tinyCity(nodes, edges, lots));
    const pair = (): number =>
      sim.routeTable.drive[
        (sim.zones.lotZone[0] ?? 0) * sim.routeTable.zones + (sim.zones.lotZone[1] ?? 0)
      ] ?? 0;
    const open = pair();
    sim.enqueue({ tick: 0, command: { type: 'closeStreet', x: 600, y: 50, closed: true } });
    sim.step();
    expect(pair()).toBeCloseTo(open + 600 / CAR_SPEED[1], 0);
    const walk =
      sim.routeTable.walk[
        (sim.zones.lotZone[0] ?? 0) * sim.routeTable.zones + (sim.zones.lotZone[1] ?? 0)
      ];
    expect(walk).toBeCloseTo(1200 / WALK_SPEED, 0);
  });
});
