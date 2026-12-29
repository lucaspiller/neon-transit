import type { City, Polygons } from '@neon-transit/core';
import { LAND_USES, StreetFlag, StreetKind } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { generateCity } from './generate.ts';
import type { CityCheck } from './validate.ts';
import { validateCity } from './validate.ts';

type Point = readonly [number, number];

interface Spec {
  /** Terrain rows from the south edge; land everywhere when left out. */
  readonly heights?: readonly (readonly number[])[];
  readonly nodes: readonly Point[];
  /** from, to, kind (street), flags (none). */
  readonly edges: readonly (readonly [number, number, number?, number?])[];
  readonly blocks?: readonly { ring: readonly Point[]; district?: number }[];
  readonly lots?: readonly { ring: readonly Point[]; front?: number; block?: number }[];
  readonly districts?: readonly string[];
}

const SIZE = 200;

/** A hand-built city: just enough to trip one check at a time. */
function makeCity(spec: Spec): City {
  const heights = spec.heights ?? [
    [10, 10, 10],
    [10, 10, 10],
    [10, 10, 10],
  ];
  const lots = spec.lots ?? [];
  const blocks = spec.blocks ?? [];
  const districts = spec.districts ?? ['Old Town'];
  const count = lots.length;
  return {
    seed: 0,
    generator: 0,
    size: SIZE,
    terrain: { samples: heights.length, heights: Float32Array.from(heights.flat()) },
    centres: {
      x: new Float64Array(0),
      y: new Float64Array(0),
      age: new Float32Array(0),
      style: new Uint8Array(0),
    },
    nodes: {
      x: Float64Array.from(spec.nodes.map((p) => p[0])),
      y: Float64Array.from(spec.nodes.map((p) => p[1])),
      z: new Float64Array(spec.nodes.length),
    },
    edges: {
      from: Int32Array.from(spec.edges.map((e) => e[0])),
      to: Int32Array.from(spec.edges.map((e) => e[1])),
      kind: Uint8Array.from(spec.edges.map((e) => e[2] ?? StreetKind.street)),
      flags: Uint8Array.from(spec.edges.map((e) => e[3] ?? 0)),
    },
    blocks: {
      polygons: polygons(blocks.map((b) => b.ring)),
      kind: new Uint8Array(blocks.length),
      district: Int16Array.from(blocks.map((b) => b.district ?? 0)),
    },
    lots: {
      polygons: polygons(lots.map((l) => l.ring)),
      block: Int32Array.from(lots.map((l) => l.block ?? 0)),
      frontEdge: Int32Array.from(lots.map((l) => l.front ?? 0)),
      district: new Int16Array(count),
      density: new Float32Array(count),
      accessibility: new Float32Array(count),
      uses: Object.fromEntries(
        LAND_USES.map((use) => [use, new Float32Array(count)]),
      ) as City['lots']['uses'],
    },
    districts: {
      name: districts,
      labelX: new Float64Array(districts.length),
      labelY: new Float64Array(districts.length),
    },
  };
}

function polygons(rings: readonly (readonly Point[])[]): Polygons {
  const start = [0];
  const x: number[] = [];
  const y: number[] = [];
  for (const ring of rings) {
    for (const [px, py] of ring) {
      x.push(px);
      y.push(py);
    }
    start.push(x.length);
  }
  return { start: Int32Array.from(start), x: Float64Array.from(x), y: Float64Array.from(y) };
}

function rect(x0: number, y0: number, x1: number, y1: number): Point[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

/**
 * A square of streets from 50 to 150 (pavements end 7.8 m from the centre
 * line), one block, one lot behind the south pavement.
 */
const SQUARE: Spec = {
  nodes: [
    [50, 50],
    [150, 50],
    [150, 150],
    [50, 150],
  ],
  edges: [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
  ],
  blocks: [{ ring: rect(55, 55, 145, 145) }],
  lots: [{ ring: rect(60, 58, 80, 78), front: 0 }],
};

function checks(spec: Spec, check: CityCheck): string[] {
  return validateCity(makeCity(spec), { checks: [check] }).map((p) => `${p.check}: ${p.message}`);
}

describe('validateCity', () => {
  test('references: valid indices pass, a dangling edge and lot fail and stop the rest', () => {
    expect(checks(SQUARE, 'references')).toEqual([]);
    const broken = checks(
      {
        ...SQUARE,
        edges: [...SQUARE.edges, [0, 9]],
        lots: [{ ring: rect(60, 55, 80, 75), front: 7 }],
      },
      'connected',
    );
    expect(broken).toEqual([
      'references: edge 4 joins nodes 0-9, only 4 exist',
      'references: lot 0 fronts edge 7',
    ]);
    expect(checks({ ...SQUARE, nodes: [...SQUARE.nodes, [-5, 10]] }, 'references')).toEqual([
      'references: node 4 at (-5.0, 10.0) is outside the city',
    ]);
    const twoVertexLot = { ...SQUARE, lots: [{ ring: [[60, 55] as const, [80, 55] as const] }] };
    expect(checks(twoVertexLot, 'references')).toEqual(['references: lot 0 has 2 vertices']);
  });

  test('roadlab: a square passes; a 10° fork breaks its rules, with places in city coordinates', () => {
    expect(checks(SQUARE, 'roadlab')).toEqual([]);
    const angle = (10 * Math.PI) / 180;
    const tight: Spec = {
      ...SQUARE,
      nodes: [...SQUARE.nodes, [50 + 40 * Math.cos(angle), 50 + 40 * Math.sin(angle)]],
      edges: [...SQUARE.edges, [0, 4]],
    };
    const problems = validateCity(makeCity(tight), { checks: ['roadlab'], limit: 1 });
    const fork = problems.find((p) => p.message === 'Roads need at least 15° between approaches.');
    expect(fork).toMatchObject({ check: 'roadlab', x: 50, y: 50 });
    expect(fork?.places?.map((p) => `${p.kind} ${String(p.id)}`)).toEqual([
      'node 0',
      'road 4',
      'road 0',
    ]);
    expect(fork?.places?.[2]).toMatchObject({ x: 100, y: 50 });
    // Never cut by the limit.
    expect(problems.length).toBeGreaterThan(1);
  });

  test('connected: one component passes; an island and a stairs-only link fail', () => {
    expect(checks(SQUARE, 'connected')).toEqual([]);
    const island: Spec = {
      ...SQUARE,
      nodes: [...SQUARE.nodes, [10, 10], [10, 30]],
      edges: [...SQUARE.edges, [4, 5]],
    };
    expect(checks(island, 'connected')).toEqual([
      'connected: street graph: 2 nodes cut off from the main 4',
    ]);
    const stairs: Spec = { ...island, edges: [...island.edges, [0, 5, 0, StreetFlag.stairs]] };
    expect(checks(stairs, 'connected')).toEqual([
      'connected: graph without stairs: 2 nodes cut off from the main 4',
    ]);
    expect(checks({ ...SQUARE, nodes: [...SQUARE.nodes, [10, 10]] }, 'connected')).toEqual([
      'connected: node 4 has no street',
    ]);
  });

  test('planar: streets meeting at nodes pass; crossing diagonals and a T without a node fail', () => {
    expect(checks(SQUARE, 'planar')).toEqual([]);
    expect(checks({ ...SQUARE, edges: [...SQUARE.edges, [0, 2], [1, 3]] }, 'planar')).toEqual([
      'planar: edges 4 and 5 cross without a node',
    ]);
    const tee: Spec = {
      ...SQUARE,
      nodes: [...SQUARE.nodes, [100, 50 + 0.001], [100, 100]],
      edges: [...SQUARE.edges, [4, 5]],
    };
    expect(checks(tee, 'planar')).toEqual(['planar: edges 0 and 4 cross without a node']);
    const bridge: Spec = {
      ...SQUARE,
      edges: [...SQUARE.edges, [0, 2, 1, StreetFlag.bridge], [1, 3]],
    };
    expect(checks(bridge, 'planar')).toHaveLength(1);
  });

  test('bridge-ends: a bridge over a river passes; a street through water or a wet bridge end fails', () => {
    // Water where |x - 100| < 25: the middle column is below sea level.
    const river = Array.from({ length: 5 }, () => [10, 10, -10, 10, 10]);
    const base: Spec = {
      heights: river,
      nodes: [
        [40, 100],
        [160, 100],
        [100, 100],
      ],
      edges: [],
    };
    // Streets carry on up both banks: nodes 3-7 west, 8-12 east.
    const banks: Spec = {
      ...base,
      nodes: [
        ...base.nodes,
        ...[110, 120, 130, 140, 150].map((y): [number, number] => [40, y]),
        ...[110, 120, 130, 140, 150].map((y): [number, number] => [160, y]),
      ],
    };
    const chain = (from: number): [number, number][] =>
      [0, 1, 2, 3, 4].map((k): [number, number] => [
        k === 0 ? (from < 8 ? 0 : 1) : from + k - 1,
        from + k,
      ]);
    const both = [...chain(3), ...chain(8)];
    expect(
      checks({ ...banks, edges: [[0, 1, 1, StreetFlag.bridge], ...both] }, 'bridge-ends'),
    ).toEqual([]);
    // A bridge that stops at the bank goes nowhere.
    expect(
      checks({ ...banks, edges: [[0, 1, 1, StreetFlag.bridge], ...chain(3)] }, 'bridge-ends'),
    ).toEqual(['bridge-ends: bridge 0 leads nowhere']);
    expect(checks({ ...base, edges: [[0, 1]] }, 'bridge-ends')).toEqual([
      "bridge-ends: edge 0 runs through water and isn't a bridge",
    ]);
    expect(checks({ ...base, edges: [[0, 2, 1, StreetFlag.bridge]] }, 'bridge-ends')).toContain(
      'bridge-ends: bridge 0 ends in water',
    );
  });

  test('network: districts joined by avenues pass; split main roads fail', () => {
    // Two districts labelled at x = 20 and x = 180; avenues 0-1 and 2-3.
    const at = (spec: Spec): City => {
      const city = makeCity({ ...spec, districts: ['West', 'East'] });
      return {
        ...city,
        districts: {
          ...city.districts,
          labelX: Float64Array.of(20, 180),
          labelY: Float64Array.of(100, 100),
        },
      };
    };
    const run = (spec: Spec): string[] =>
      validateCity(at(spec), { checks: ['network'] }).map((p) => `${p.check}: ${p.message}`);
    const nodes: Point[] = [
      [20, 100],
      [100, 100],
      [110, 100],
      [180, 100],
    ];
    const avenue = StreetKind.avenue;
    expect(
      run({
        nodes,
        edges: [
          [0, 1, avenue],
          [1, 2, avenue],
          [2, 3, avenue],
        ],
      }),
    ).toEqual([]);
    // Joined only by a side street: two main-road networks, no way across.
    expect(
      run({
        nodes,
        edges: [
          [0, 1, avenue],
          [1, 2],
          [2, 3, avenue],
        ],
      }),
    ).toEqual([
      'network: main roads fall into 2 separate networks',
      'network: no main road joins West and East',
    ]);
  });

  test('coverage: a street through the middle passes; one along the edge leaves land out', () => {
    const across = (y: number): Spec => ({
      nodes: [
        [0, y],
        [200, y],
      ],
      edges: [[0, 1]],
    });
    expect(checks(across(100), 'coverage')).toEqual([]);
    // Land above y = 160 is over 150 m away: a fifth of the map.
    expect(checks(across(5), 'coverage')).toEqual([
      'coverage: 20.0% of buildable land is over 150 m from a street',
    ]);
  });

  test('sliver-edge: a clean square passes; loop and duplicate edges fail', () => {
    expect(checks(SQUARE, 'sliver-edge')).toEqual([]);
    expect(checks({ ...SQUARE, edges: [...SQUARE.edges, [2, 2]] }, 'sliver-edge')).toEqual([
      'sliver-edge: edge 4 is a loop on node 2',
    ]);
    expect(checks({ ...SQUARE, edges: [...SQUARE.edges, [1, 0]] }, 'sliver-edge')).toEqual([
      'sliver-edge: edges 0 and 4 join the same nodes',
    ]);
  });

  test('lot-touches-street: a lot behind the pavement passes; a lot set back or on a road fails', () => {
    expect(checks(SQUARE, 'lot-touches-street')).toEqual([]);
    const setBack = { ...SQUARE, lots: [{ ring: rect(70, 62, 90, 82), front: 0 }] };
    expect(checks(setBack, 'lot-touches-street')).toEqual([
      'lot-touches-street: lot 0 is 4.2 m from the pavement of its front edge 0',
    ]);
    const intruding = { ...SQUARE, lots: [{ ring: rect(60, 55, 80, 75), front: 0 }] };
    expect(checks(intruding, 'lot-touches-street')).toEqual([
      'lot-touches-street: lot 0 reaches 2.8 m onto edge 0',
    ]);
    // Fronts the south street but pokes into the west one.
    const side = { ...SQUARE, lots: [{ ring: rect(56, 59, 75, 78), front: 0 }] };
    expect(checks(side, 'lot-touches-street')).toEqual([
      'lot-touches-street: lot 0 reaches 1.8 m onto edge 3',
    ]);
    // A square corner across the rounded kerb where the streets meet.
    const corner = { ...SQUARE, lots: [{ ring: rect(56, 56, 75, 75), front: 0 }] };
    expect(checks(corner, 'lot-touches-street')).toEqual([
      'lot-touches-street: lot 0 reaches 3.6 m onto the junction at node 0',
    ]);
  });

  test('lot-overlap: lots sharing a side pass; overlapping lots fail', () => {
    const neighbours = {
      ...SQUARE,
      lots: [{ ring: rect(60, 55, 80, 75) }, { ring: rect(80, 55, 100, 75) }],
    };
    expect(checks(neighbours, 'lot-overlap')).toEqual([]);
    const overlapping = {
      ...SQUARE,
      lots: [{ ring: rect(60, 55, 80, 75) }, { ring: rect(79, 55, 100, 75) }],
    };
    expect(checks(overlapping, 'lot-overlap')).toEqual(['lot-overlap: lots 0 and 1 overlap']);
  });

  test('lot-shape: a convex CCW lot passes; clockwise, concave, small, thin and wet lots fail', () => {
    expect(checks(SQUARE, 'lot-shape')).toEqual([]);
    const shape = (ring: readonly Point[], heights?: Spec['heights']): string[] =>
      checks(
        { ...SQUARE, ...(heights === undefined ? {} : { heights }), lots: [{ ring }] },
        'lot-shape',
      );
    expect(shape([...rect(60, 55, 80, 75)].reverse())).toEqual([
      'lot-shape: lot 0 is clockwise or empty',
    ]);
    expect(
      shape([
        [60, 55],
        [80, 55],
        [80, 75],
        [70, 60],
        [60, 75],
      ]),
    ).toEqual(['lot-shape: lot 0 is not convex']);
    expect(shape(rect(60, 55, 65, 61))).toEqual(['lot-shape: lot 0 has 30 m², under 40']);
    expect(shape(rect(60, 55, 62, 85))).toEqual(['lot-shape: lot 0 is 2.0 m wide, under 3']);
    const sea = [
      [-10, -10, -10],
      [10, 10, 10],
      [10, 10, 10],
    ];
    expect(shape(rect(60, 10, 80, 30), sea)).toEqual(['lot-shape: lot 0 is on water']);
  });

  test('districts: 6 named districts with blocks pass; too few, unnamed, twice-named or empty fail', () => {
    const names = ['Altstadt', 'Hafen', 'Neustadt', 'Rosenhang', 'Kanal', 'Brückenfeld'];
    const blocks = names.map((_, d) => ({ ring: rect(55, 55, 145, 145), district: d }));
    expect(checks({ ...SQUARE, blocks, districts: names }, 'districts')).toEqual([]);
    expect(
      checks({ ...SQUARE, blocks: blocks.slice(0, 5), districts: names.slice(0, 5) }, 'districts'),
    ).toEqual(['districts: 5 districts, expected 6 to 10']);
    const twice = [...names.slice(0, 5), 'Hafen'];
    expect(checks({ ...SQUARE, blocks, districts: twice }, 'districts')).toEqual([
      'districts: district name "Hafen" is used twice',
    ]);
    expect(
      checks({ ...SQUARE, blocks: blocks.slice(0, 5), districts: names }, 'districts'),
    ).toEqual(['districts: district 5 "Brückenfeld" has no blocks']);
    const unnamed = [...names.slice(0, 5), ' '];
    expect(checks({ ...SQUARE, blocks, districts: unnamed }, 'districts')).toEqual([
      'districts: district 5 has no name',
    ]);
  });

  test('scale: 4,000 lots pass, 1 lot fails', () => {
    expect(checks(SQUARE, 'scale')).toEqual(['scale: 1 lots, expected 4000 to 6000']);
    const many = Array.from({ length: 4000 }, () => ({ ring: rect(60, 55, 80, 75) }));
    expect(checks({ ...SQUARE, lots: many }, 'scale')).toEqual([]);
  });

  test('keeps the first problems per check and counts the rest', () => {
    const nodes: Point[] = Array.from({ length: 10 }, (_, i) => [10 + i, 10]);
    const problems = validateCity(makeCity({ nodes, edges: [] }), {
      checks: ['connected'],
      limit: 3,
    });
    expect(problems.map((p) => p.message)).toEqual([
      'node 0 has no street',
      'node 1 has no street',
      'node 2 has no street',
      'and 7 more',
    ]);
    expect(problems[0]).toMatchObject({ x: 10, y: 10 });
  });

  // Enable once generateCity builds streets, lots and districts (main agent's G1 work).
  test('generated cities pass every check', () => {
    for (const seed of [1, 42, 1234]) {
      expect(validateCity(generateCity(seed)), `seed ${String(seed)}`).toEqual([]);
    }
  });
});
