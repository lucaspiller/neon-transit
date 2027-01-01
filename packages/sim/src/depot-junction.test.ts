import { generateCity, validateCity } from '@neon-transit/citygen';
import type { City, LandUse } from '@neon-transit/core';
import {
  StreetFlag,
  StreetKind,
  cityRoadProblems,
  lotRing,
  lotsOutline,
  middle,
} from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { depotJunction, depotOpenSpots, depotSpot } from './depot-junction.ts';
import { depotLots, depotOpenLots } from './depot-lots.ts';
import { depotEligible } from './depots.ts';
import { RoadNetwork } from './network.ts';
import { TEST_MAPS } from './test-maps.ts';
import { tinyCity } from './test-city.ts';
import type { TinyEdge, TinyLot, TinyNode } from './test-city.ts';

/**
 * A square of streets 400 m across with a boulevard through the middle, lots along them, and a
 * yard inside the square by each of the north and south streets: 50 m wide and 60 deep, 25 m back
 * from the street, room for a tram shed and wide enough to be a depot alone. Two more yards,
 * side by side, off the west street. On ground rising 12 m across it.
 */
function square(): City {
  const nodes: TinyNode[] = [
    [100, 100],
    [500, 100],
    [500, 500],
    [100, 500],
    [100, 300],
    [500, 300],
  ];
  const edges: TinyEdge[] = [
    { from: 0, to: 1, kind: StreetKind.street },
    { from: 1, to: 5, kind: StreetKind.street },
    { from: 5, to: 2, kind: StreetKind.street },
    { from: 2, to: 3, kind: StreetKind.street },
    { from: 3, to: 4, kind: StreetKind.street },
    { from: 4, to: 0, kind: StreetKind.street },
    { from: 4, to: 5, kind: StreetKind.boulevard },
  ];
  const lots: TinyLot[] = [];
  for (const x of [160, 240, 360, 440]) {
    const uses: Partial<Record<LandUse, number>> =
      x < 300 ? { homes: 40 } : { office: 30, retail: 10 };
    lots.push({ x, y: 60, front: 0, uses, side: 24 });
    lots.push({ x, y: 540, front: 3, uses, side: 24 });
    lots.push({ x, y: 200, front: 0, uses, side: 24 });
    lots.push({ x, y: 400, front: 3, uses, side: 24 });
  }
  lots.push({ x: 300, y: 155, front: 0, uses: { industry: 5 }, side: 50, sideY: 60 });
  lots.push({ x: 300, y: 445, front: 3, uses: { industry: 5 }, side: 50, sideY: 60 });
  lots.push({ x: 150, y: 336, front: 4, uses: { industry: 5 }, side: 50, sideY: 22 });
  lots.push({ x: 150, y: 358, front: 4, uses: { industry: 5 }, side: 50, sideY: 22 });
  const terrain = { samples: 2, heights: Float32Array.of(10, 10, 22, 22) };
  return { ...tinyCity(nodes, edges, lots, 650), terrain };
}

/** The square's yard south of its north street (see square). */
const YARD = { x: 300, y: 155, lot: 16 } as const;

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

/** A 44 m yard on the street's south side, `at` metres from its start, 2 m back from the centre line. */
function yard(at: number, extra: Partial<TinyLot> = {}): TinyLot {
  return { x: 100 + at, y: 124, front: 0, uses: { industry: 5 }, side: 44, ...extra };
}

describe('depotJunction on a square with yards', () => {
  const city = square();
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
      takenLots: [YARD.lot],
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
    // Straight in, square to the street, to the door 8 m inside the lot's 25 m gap and 10 m on.
    expect([x[junction.end], y[junction.end]]).toEqual([300, 143]);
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
      lots: result.lots,
      cost: result.cost,
      shed: result.shed,
      capacity: result.capacity,
      junction: { x: 300, y: 100 },
      end: { x: 300, y: 143 },
    });
  });

  test('puts the shed behind the road, the lot between its walls and the 1.5 m margin', () => {
    // From the door (y = 133, the road runs on 10 m inside) to the lot's back (y = 185), less the margin; the lot's 50 m less it across.
    expect(result.shed).toMatchObject({ x: 300, y: 133 + 50.5 / 2, dy: 1, width: 47, depth: 50.5 });
    expect(result.shed.dx).toBeCloseTo(0);
    expect(result.lots).toEqual([YARD.lot]);
  });

  test('holds as many buses as fit in the shed, or trams', () => {
    // 47 m is eleven 4 m lanes, 50.5 m is four buses' 12 m deep.
    expect(result.capacity).toBe(11 * 4);
    const tram = depotJunction(city, YARD.x, YARD.y, new Set(), 'tram');
    if ('reason' in tram) {
      throw new Error(tram.reason);
    }
    // Nine 5 m tracks, one tram's 34.4 m deep.
    expect(tram.capacity).toBe(9);
  });

  test('a second depot goes on the other street', () => {
    const second = depotJunction(result.city, 300, 460, new Set(result.lots));
    expect('reason' in second).toBe(false);
  });
});

describe('depotJunction on the grid map', () => {
  test('places a depot on a map that already breaks some Road Lab rules, without breaking more', () => {
    const city = TEST_MAPS.grid();
    const before = cityRoadProblems(city).length;
    expect(before).toBeGreaterThan(0);
    // The yard by the avenue, west of the middle: two 30 m lots side by side.
    const result = depotJunction(city, 160, 195);
    if ('reason' in result) {
      throw new Error(result.reason);
    }
    expect(cityRoadProblems(result.city).length).toBe(before);
    expect(result.junction.t).toBeGreaterThan(0);
    expect(result.junction.t).toBeLessThan(1);
    expect(result.lots).toEqual([12, 14]);
    expect(result.junction.takenLots).toEqual([12, 14]);
  });

  test('takes the lots side by side, the one by the cursor first, and no part of a lot', () => {
    const city = TEST_MAPS.grid();
    const west = depotSpot(city, 150, 195);
    const east = depotSpot(city, 195, 195);
    if ('reason' in west || 'reason' in east) {
      throw new Error('refused');
    }
    expect(west.lots).toEqual([12, 14]);
    expect(east.lots).toEqual([14, 12]);
    // Both lots' fronts, 60 m across the street; the junction in the middle of them.
    expect(west.junction.x).toBeCloseTo(175);
    expect(west.shed.x).toBeCloseTo(175);
    expect(west.cost).toBe(2 * 8000);
  });

  test('a lot on its own that is not 40 m wide is not enough, and a taken neighbour is not there', () => {
    const city = TEST_MAPS.grid();
    expect(depotSpot(city, 157, 132)).toEqual({ reason: 'Needs 40 m of free lots along a street' });
    expect(depotSpot(city, 160, 195, new Set([14]))).toEqual({
      reason: 'Needs 40 m of free lots along a street',
    });
  });
});

describe('depotJunction keeps the junction clear of the ends of its street', () => {
  test('slides it along the street, off the middle of the lots', () => {
    // The street ends in a T, 3 m of it before the lot: its front's middle is 20 m along.
    const city = tinyCity(
      [
        [100, 100],
        [300, 100],
        [100, 20],
        [100, 180],
      ],
      [
        { from: 0, to: 1 },
        { from: 2, to: 0 },
        { from: 0, to: 3 },
      ],
      [yard(20, { side: 40, y: 122 })],
    );
    const result = depotJunction(city, 120, 122);
    if ('reason' in result) {
      throw new Error(result.reason);
    }
    const jx = result.city.nodes.x[result.junction.junction] ?? 0;
    expect(jx).toBeGreaterThan(120 - 1e-9);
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
    expect(reason(city, 200, 124, new Set([0]))).toMatch(/No lot/);
  });

  test('on a lane or a bridge', () => {
    expect(reason(street(200, [yard(100)], StreetKind.lane), 200, 124)).toMatch(/No lot/);
    const bridge = street(200, [yard(100)]);
    bridge.edges.flags[0] = StreetFlag.bridge;
    expect(reason(bridge, 200, 124)).toMatch(/No lot/);
  });

  test('on a corner, where the lots reach past the street', () => {
    expect(reason(street(200, [yard(10)]), 110, 124)).toMatch(/corner/);
  });

  test('on a street too short for a junction', () => {
    // Streets across both its ends trim it back: 46 m leaves no room between the junctions.
    const city = tinyCity(
      [
        [100, 100],
        [146, 100],
        [100, 20],
        [100, 180],
        [146, 20],
        [146, 180],
      ],
      [
        { from: 0, to: 1 },
        { from: 2, to: 0 },
        { from: 0, to: 3 },
        { from: 4, to: 1 },
        { from: 1, to: 5 },
      ],
      [yard(23, { side: 44 })],
    );
    expect(reason(city, 123, 124)).toMatch(/too short/);
  });

  test('where the lots are too shallow to hold the shed behind the road', () => {
    const city = street(200, [yard(100)]);
    // 40 m wide but only 30 m deep, and the road takes the first 22: less than a bus's 12 m is left.
    const { x, y } = city.lots.polygons;
    x.set([180, 220, 220, 180]);
    y.set([102, 102, 132, 132]);
    expect(reason(city, 200, 117)).toMatch(/too shallow for a bus depot/);
  });

  test('where the shed is too shallow for trams but not for buses', () => {
    // 50 m wide, 50 m deep (22 m of it the road): lanes for buses, but under the 34 m of a tram.
    const city = street(200, [yard(100, { side: 50, y: 127, sideY: 50 })]);
    expect('reason' in depotJunction(city, 200, 127)).toBe(false);
    const result = depotJunction(city, 200, 127, new Set(), 'tram');
    expect(result).toEqual({ reason: 'Lots too shallow for a tram depot' });
  });

  test('where the lots are too narrow at the far end for the shed', () => {
    const city = street(200, [yard(100)]);
    // 40 m at the street, a point at the back: no room for four buses.
    const { x, y } = city.lots.polygons;
    x.set([180, 220, 201, 199]);
    y.set([102, 102, 146, 146]);
    expect(reason(city, 200, 124)).toMatch(/too (small|shallow)/);
  });

  test("where another lot is in the way of the road's mouth", () => {
    const city = street(200, [yard(100), yard(86, { side: 12, y: 110 })]);
    expect(reason(city, 200, 124)).toMatch(/Another lot/);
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
    expect(reason(city, 200, 124)).toMatch(/Another street/);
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

describe('depotOpenLots', () => {
  test('lights the lots a depot can start from, and none where the lots are too small', () => {
    const city = TEST_MAPS.grid();
    const open = depotOpenLots(city);
    expect(open).toContain(12);
    expect(open).toContain(14);
    for (const lot of open) {
      const [x, y] = middle(city, lot);
      expect(depotLots(city, x, y)).not.toHaveProperty('reason');
    }
    expect(depotOpenLots(city, new Set([14]))).not.toContain(12);
    expect(depotOpenLots(TEST_MAPS.nightAvenue())).toEqual([]);
  });
});

describe('depotOpenSpots', () => {
  test('lights only lots where a click passes depotSpot', () => {
    const city = TEST_MAPS.grid();
    const spots = depotOpenSpots(city);
    expect(spots.length).toBeGreaterThan(0);
    for (const lot of spots) {
      const [x, y] = middle(city, lot);
      expect(depotOpenLots(city)).toContain(lot);
      expect(depotSpot(city, x, y)).not.toHaveProperty('reason');
    }
  });

  test('leaves out lots where a side street closes in on the road', () => {
    // A street from the far corner slants back over the yard: too near the road for Road Lab.
    const sideStreet = (end: number) =>
      tinyCity(
        [
          [100, 100],
          [300, 100],
          [end, 200],
        ],
        [
          { from: 0, to: 1, kind: StreetKind.street },
          { from: 1, to: 2, kind: StreetKind.street },
        ],
        [{ x: 240, y: 124, front: 0, uses: { industry: 5 }, side: 44 }],
      );
    const close = sideStreet(200);
    expect(depotSpot(close, 240, 124)).toEqual({ reason: 'Another street is in the way' });
    expect(depotJunction(close, 240, 124)).toHaveProperty('reason');
    expect(depotOpenSpots(close)).toEqual([]);
    // Slanting less, it leaves the road its room.
    const clear = sideStreet(240);
    expect(depotJunction(clear, 240, 124)).not.toHaveProperty('reason');
    expect(depotOpenSpots(clear)).toEqual([0]);
  });

  test('leaves out lots on ground too steep for the road', () => {
    // The ground climbs 30% away from the street, past Road Lab's 20% for a street.
    const city = street(200, [yard(100)]);
    const climb = city.size * 0.3;
    city.terrain.heights.set([10, 10, 10 + climb, 10 + climb]);
    expect(depotOpenLots(city)).toEqual([0]);
    expect(depotOpenSpots(city)).toEqual([]);
    expect(depotSpot(city, 200, 124)).toEqual({ reason: "Too steep for the depot's road" });
  });

  test('leaves out lots a too-shallow row would refuse', () => {
    // 40 m wide, so the cheap check lights it, but only 30 m deep (see the depotJunction test).
    const city = street(200, [yard(100)]);
    const { x, y } = city.lots.polygons;
    x.set([180, 220, 220, 180]);
    y.set([102, 102, 132, 132]);
    expect(depotOpenLots(city)).toEqual([0]);
    expect(depotOpenSpots(city)).toEqual([]);
  });
});

describe('lotsOutline', () => {
  test('never runs past a lot side, even with other lots further along the same line', () => {
    const city = TEST_MAPS.grid();
    const lots = Array.from({ length: city.lots.frontEdge.length }, (_, lot) => lot);
    let longest = 0;
    for (const lot of lots) {
      const ring = lotRing(city, lot);
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length] ?? p;
        longest = Math.max(longest, Math.hypot(q.x - p.x, q.y - p.y));
      });
    }
    for (const [ax, ay, bx, by] of lotsOutline(city, lots)) {
      expect(Math.hypot(bx - ax, by - ay)).toBeLessThanOrEqual(longest + 1e-6);
    }
  });
});
