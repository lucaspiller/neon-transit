/**
 * A depot as the asset viewer shows it: the city's shed and yard (buildShed,
 * buildYard) on a sample plot of two lots along a street, its access road
 * coming in from the south through the gate and on in at the bay door. The
 * city builds the same parts from the sim's depot; this only makes one up.
 */
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder } from '../kit/build.ts';
import { Random } from '../random.ts';
import { buildShed, clockMatrix, clockTurns, DOOR_IDLE, SHED_LEVELS } from './depot-shed.ts';
import { buildYard } from './depot-yard.ts';

/** A bus depot or a tram depot. */
export const DEPOT_MODES = ['bus', 'tram'] as const;

/** Half a street's width, kerb to kerb: the access road's, and so the door's. */
const ROAD_HALF = 4;
/** Metres the road runs on in through the door. */
const ROAD_INSIDE = 4;
/** District names lettered on the gable, picked by the seed. */
const DISTRICTS = ['Citta Nuova', 'Lower Fenwick', 'Harbour', 'Old Market', 'Northgate'];
/** Neon colours over the door, linear: a line's colour, picked by the seed. */
const NEONS = [
  [1, 0.15, 0.45],
  [0.1, 0.6, 1],
  [0.2, 1, 0.4],
  [1, 0.6, 0.05],
] as const;
/** The time the viewer's clock shows: ten past ten, as clocks in pictures do. */
const CLOCK_HOURS = 10 + 10 / 60;

/**
 * A sample depot for `mode` (bus unless 'tram'), at a level of SHED_LEVELS (full if not one). Its plot is two lots, 40 m of
 * frontage on a street along its south side; the shed stands at the back, its door facing the
 * street. The seed picks the plot's depth, the district and the neon.
 */
export function depot(
  seed: number,
  mode: string | undefined,
  detail: string | undefined,
): AssetBuild {
  const random = new Random(seed * 7919 + 101);
  const tram = mode === 'tram';
  const depth = random.range(46, 60);
  const front = -depth / 2;
  const lots = [
    [
      [-20, front],
      [0, front],
      [0, -front],
      [-20, -front],
    ],
    [
      [0, front],
      [20, front],
      [20, -front],
      [0, -front],
    ],
  ] as const;
  // The shed: as wide as its lanes or tracks, at the back with a margin, its door to the south.
  const halfWidth = tram ? 10 : 12;
  const halfLength = Math.min(tram ? 20 : 16, (depth - 16) / 2);
  const back = -front - 1.5;
  const y = back - halfLength;
  const parts = buildShed(
    { halfLength, halfWidth, doorHalfWidth: ROAD_HALF, roadInside: ROAD_INSIDE },
    { x: 0, y, z: 0, ux: 0, uy: -1, base: 0 },
    {
      mode: tram ? 'tram' : 'bus',
      district: random.pick(DISTRICTS),
      neon: random.pick(NEONS),
      seed,
    },
  );
  const lights = buildYard(
    {
      lots,
      outline: [
        [-20, front, 20, front],
        [20, front, 20, -front],
        [20, -front, -20, -front],
        [-20, -front, -20, front],
      ],
      gate: [0, front],
      road: [0, 1],
      roadHalf: ROAD_HALF,
      shed: { x: 0, y, ux: 0, uy: -1, halfLength, halfWidth },
      ground: () => 0,
    },
    parts.levels,
  );
  const index = Math.max(
    0,
    SHED_LEVELS.findIndex((l) => l === detail),
  );
  const level = parts.levels[index] ?? parts.levels[0];
  const b = new AssetBuilder();
  if (level === undefined) {
    return b.build();
  }
  b.add('facade', level.walls);
  b.add('roof', level.roof);
  b.add('paving', level.paving);
  if (index === 0) {
    // The lit back of the bay behind the door.
    const { positions, colors } = parts.door;
    for (let i = 0; i + 8 < positions.length; i += 9) {
      const at = (k: number): [number, number, number] => [
        positions[i + k] ?? 0,
        positions[i + k + 1] ?? 0,
        positions[i + k + 2] ?? 0,
      ];
      const color: [number, number, number] = [
        (colors[i] ?? 0) * DOOR_IDLE,
        (colors[i + 1] ?? 0) * DOOR_IDLE,
        (colors[i + 2] ?? 0) * DOOR_IDLE,
      ];
      level.glow.tri(at(0), at(3), at(6), { color }, [
        [0, 0],
        [1, 0],
        [0, 1],
      ]);
    }
  }
  b.add('glow', level.glow);
  if (index <= 1 && parts.clock !== undefined) {
    const turns = clockTurns(CLOCK_HOURS);
    b.add('glow', parts.clock.hour, clockMatrix(parts.clock, turns.hour));
    b.add('glow', parts.clock.minute, clockMatrix(parts.clock, turns.minute));
  }
  for (const light of lights) {
    b.light(light);
  }
  return b.build();
}
