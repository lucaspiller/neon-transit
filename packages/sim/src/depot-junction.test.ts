import { generateCity, validateCity } from '@neon-transit/citygen';
import type { City } from '@neon-transit/core';
import { StreetFlag, StreetKind, cityRoadProblems } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { depotJunction, depotSpot } from './depot-junction.ts';
import { depotEligible } from './depots.ts';
import { RoadNetwork } from './network.ts';
import { TEST_MAPS } from './test-maps.ts';
import { tinyCity } from './test-city.ts';
import type { TinyLot } from './test-city.ts';

/** The yard on the stops map south of its first street: a 30 m lot, 25 m from the street. */
const YARD = { x: 300, y: 140, lot: 16 } as const;

/** One street along y = 100, `length` metres from x = 100, and the given lots. */
function street(length: number, lots: readonly TinyLot[], kind: StreetKind = StreetKind.street) {
  return tinyCity(
    [
      [100, 100],
      [100 + length, 100],
    ],
    [{ from: 0, to: 1, kind }],
    lots,
  );
}

/** A 36 m yard on the street's north side, `at` metres from its start, 2 m back from the centre line. */
function yard(at: number, extra: Partial<TinyLot> = {}): TinyLot {
  return { x: 100 + at, y: 120, front: 0, uses: { industry: 5 }, side: 36, ...extra };
}

describe('depotJunction on the stops map', () => {
  const city = TEST_MAPS.stops();
  const nodes = city.nodes.x.length;
  const edges = city.edges.from.length;
  const result = depotJunction(city, YARD.x, YARD.y);
  if ('reason' in result) {
    throw new Error(result.reason);
  }

  test('numbers the new nodes and edges as the interface says', () => {
    expect(result.site.lot).toBe(YARD.lot);
    expect(result.junction).toEqual({
      split: 0,
      t: 0.5,
      junction: nodes,
      end: nodes + 1,
      rest: edges,
      road: edges + 1,
    });
    const next = result.city;
    expect(next.nodes.x.length).toBe(nodes + 2);
    expect(next.edges.from.length).toBe(edges + 2);
  });

  test('splits the street at the lot front middle and runs a road into the lot', () => {
    const { junction, city: next } = result;
    const { from, to, kind, flags } = next.edges;
    expect([from[0], to[0]]).toEqual([0, junction.junction]);
    expect([from[junction.rest], to[junction.rest]]).toEqual([junction.junction, 1]);
    expect(kind[junction.rest]).toBe(city.edges.kind[0]);
    expect(flags[junction.rest]).toBe(city.edges.flags[0]);
    expect([from[junction.road], to[junction.road]]).toEqual([junction.junction, junction.end]);
    expect(kind[junction.road]).toBe(StreetKind.street);
    expect(flags[junction.road]).toBe(StreetFlag.depot);
    const { x, y } = next.nodes;
    expect([x[junction.junction], y[junction.junction]]).toEqual([300, 100]);
    // Straight in, square to the street, 10 m inside the lot's 25 m gap.
    expect([x[junction.end], y[junction.end]]).toEqual([300, 135]);
  });

  test('leaves the old city alone and gives the new one its own arrays', () => {
    const next = result.city;
    expect(city.nodes.x.length).toBe(nodes);
    expect(city.edges.to[0]).toBe(1);
    expect(next.nodes.x).not.toBe(city.nodes.x);
    expect(next.edges.to).not.toBe(city.edges.to);
    expect(next.lots.frontEdge).not.toBe(city.lots.frontEdge);
  });

  test('moves the lots past the junction onto the rest of the street', () => {
    const before = city.lots.frontEdge;
    const after = result.city.lots.frontEdge;
    const { x } = city.lots.polygons;
    for (let lot = 0; lot < before.length; lot++) {
      const cx = (x[4 * lot] ?? 0) + 5;
      const past = before[lot] === 0 && lot !== YARD.lot && cx > 300;
      expect(after[lot], `lot ${String(lot)}`).toBe(past ? result.junction.rest : before[lot]);
    }
    expect(after.filter((e) => e === result.junction.rest).length).toBeGreaterThan(0);
  });

  test('breaks no Road Lab rule', () => {
    expect(cityRoadProblems(result.city)).toEqual([]);
  });

  test('gives the road no kerb spaces and keeps cars from its end', () => {
    const network = new RoadNetwork(result.city);
    const { junction } = result;
    expect(network.kerbSpaces[junction.road]).toBe(0);
    expect(network.kerbSpaces[0]).toBeGreaterThan(0);
    expect(network.kerbSpaces[junction.rest]).toBeGreaterThan(0);
    expect(network.drivable[junction.end]).toBe(0);
    expect(network.drivable[junction.junction]).toBe(1);
    expect(network.carSpeed[2 * junction.road]).toBeGreaterThan(0);
  });

  test('shows the same spot as the cheap check', () => {
    const spot = depotSpot(city, YARD.x, YARD.y);
    expect(spot).toEqual({
      site: result.site,
      junction: { x: 300, y: 100 },
      end: { x: 300, y: 135 },
    });
  });

  test('a second depot goes on the other street', () => {
    const second = depotJunction(result.city, 300, 460, new Set([YARD.lot]));
    expect('reason' in second).toBe(false);
  });
});

describe('depotJunction on the grid map', () => {
  test('places a depot on a map that already breaks some Road Lab rules, without breaking more', () => {
    const city = TEST_MAPS.grid();
    const before = cityRoadProblems(city).length;
    expect(before).toBeGreaterThan(0);
    // A lot by the avenue, west of the middle.
    const result = depotJunction(city, 157, 132);
    if ('reason' in result) {
      throw new Error(result.reason);
    }
    expect(cityRoadProblems(result.city).length).toBe(before);
    expect(result.junction.t).toBeGreaterThan(0);
    expect(result.junction.t).toBeLessThan(1);
  });
});

describe('depotJunction keeps the junction clear of the ends of its street', () => {
  test('slides it along the street, off the lot front middle', () => {
    // The yard's front middle is 12 m from the street's west end.
    const city = street(120, [yard(12)]);
    const result = depotJunction(city, 112, 120);
    if ('reason' in result) {
      throw new Error(result.reason);
    }
    // The street's end is a dead end with no junction to trim: 11 m for this junction, 3.5 between.
    expect(result.junction.t * 120).toBeCloseTo(14.5, 6);
    const jx = result.city.nodes.x[result.junction.junction] ?? 0;
    expect(jx).toBeCloseTo(114.5, 6);
  });
});

describe('depotJunction refuses', () => {
  const reason = (city: City, x: number, y: number, taken?: ReadonlySet<number>): string => {
    const result = depotJunction(city, x, y, taken);
    if (!('reason' in result)) {
      throw new Error('placed');
    }
    expect(depotSpot(city, x, y, taken)).not.toHaveProperty('site');
    return result.reason;
  };

  test('where there is no lot to take', () => {
    const city = street(200, [yard(100)]);
    expect(reason(city, 300, 600)).toMatch(/No lot/);
    expect(reason(city, 200, 120, new Set([0]))).toMatch(/No lot/);
  });

  test('on a lane or a bridge', () => {
    expect(reason(street(200, [yard(100)], StreetKind.lane), 200, 120)).toMatch(/No lot/);
    const bridge = street(200, [yard(100)]);
    bridge.edges.flags[0] = StreetFlag.bridge;
    expect(reason(bridge, 200, 120)).toMatch(/No lot/);
  });

  test('on a street too short for a junction', () => {
    expect(reason(street(25, [yard(12)]), 112, 120)).toMatch(/too short/);
  });

  test('where the lot is too narrow for the road', () => {
    const city = street(200, [yard(100)]);
    // A 14 m wide, 40 m deep lot: 560 m², but the road is 15.6 m wide.
    const { x, y } = city.lots.polygons;
    x.set([193, 207, 207, 193]);
    y.set([100, 100, 140, 140]);
    expect(reason(city, 200, 120)).toMatch(/too narrow/);
  });

  test('where the lot is too shallow to hold the shed behind the road', () => {
    const city = street(200, [yard(100)]);
    // 40 m wide but only 16 m deep.
    const { x, y } = city.lots.polygons;
    x.set([180, 220, 220, 180]);
    y.set([102, 102, 118, 118]);
    expect(reason(city, 200, 110)).toMatch(/too shallow/);
  });

  test("where another lot is in the way of the road's mouth", () => {
    const city = street(200, [yard(100), yard(86, { side: 12, y: 110 })]);
    expect(reason(city, 200, 120)).toMatch(/Another lot/);
  });

  test('where another street runs too close', () => {
    const city = tinyCity(
      [
        [100, 100],
        [300, 100],
        [100, 128],
        [300, 128],
      ],
      [
        { from: 0, to: 1 },
        { from: 2, to: 3 },
      ],
      [yard(100)],
    );
    expect(reason(city, 200, 120)).toMatch(/Another street/);
  });
});

describe('depotJunction on a generated city', () => {
  const city = generateCity(42);

  test('makes a city that passes the road, planarity, connection and lot checks', () => {
    let placed = 0;
    let refused = 0;
    for (let lot = 0; lot < city.lots.frontEdge.length && placed < 3; lot += 13) {
      if (!depotEligible(city, lot)) {
        continue;
      }
      const { start, x, y } = city.lots.polygons;
      const a = start[lot] ?? 0;
      const b = start[lot + 1] ?? 0;
      let cx = 0;
      let cy = 0;
      for (let i = a; i < b; i++) {
        cx += (x[i] ?? 0) / (b - a);
        cy += (y[i] ?? 0) / (b - a);
      }
      const result = depotJunction(city, cx, cy);
      if ('reason' in result) {
        expect(result.reason.length).toBeGreaterThan(0);
        refused++;
        continue;
      }
      placed++;
      expect(result.junction.junction).toBe(city.nodes.x.length);
      expect(result.junction.road).toBe(city.edges.from.length + 1);
      const problems = validateCity(result.city, {
        checks: ['roadlab', 'planar', 'connected', 'lot-touches-street'],
      });
      expect(problems.map((p) => `${p.check}: ${p.message}`)).toEqual([]);
    }
    expect(placed).toBe(3);
    expect(refused).toBeGreaterThan(0);
  });
});
