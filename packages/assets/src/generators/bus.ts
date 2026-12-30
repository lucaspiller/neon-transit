import { rotateX, signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { roundRect } from '../kit/polygon.ts';
import { box, cylinder, extrude } from '../kit/shapes.ts';
import type { Doorway, VehicleModel } from './doors.ts';
import {
  assemble,
  besideDoors,
  bodyWithDoorways,
  doorLeaf,
  doorwayInterior,
  doorwayShell,
  leafWidth,
  sideStrip,
} from './doors.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { MeshData } from '../kit/mesh.ts';
import { hazardLamps } from './hazards.ts';

/** Line colours a bus can carry; the livery stripe glows in it. */
export const LINE_COLORS = [
  0xff2bd6, 0x24e1ff, 0xb4ff2b, 0xffa63d, 0x8a5cff, 0xff5a3c, 0x2bffa0, 0xffe14d,
];

export interface BusOptions {
  readonly seed: number;
  /** Metres; 12 for the standard bus. */
  readonly length?: number;
  readonly lineColor?: number;
  /** How many doors; random when missing (two on a short bus). */
  readonly doors?: 2 | 3;
}

const WIDTH = 2.55;
const HEIGHT = 3.05;
const CLEARANCE = 0.32;
/** Doorway size, metres: the leaves are half as wide each. */
const DOOR_WIDTH = 1.3;
const DOOR_HEIGHT = 2.15;

export interface BusPictureOptions extends BusOptions {
  /** How far open the doors are drawn, 0 shut to 1 open. */
  readonly open?: number;
  /** `high` adds the interior seen through open doors. */
  readonly detail?: 'high' | 'standard';
}

/**
 * The standard city bus, facing +x, centred on the origin at road level,
 * as one build (see busModel for the parts the game moves).
 */
export function bus(options: BusPictureOptions): AssetBuild {
  return assemble(busModel(options), options.open ?? 0, options.detail === 'high');
}

/**
 * The standard city bus, facing +x, centred on the origin at road level.
 * A dark body around its lights: lit interior through the windows, the
 * destination sign, headlights, tail lights and a livery stripe in the line
 * colour. Doors are on the right (-y), for driving on the right: real
 * holes in the body, with their leaves and the interior behind them as
 * models of their own so the game can open them (doors.ts).
 */
export function busModel(options: BusOptions): VehicleModel {
  const random = new Random(options.seed);
  const b = new AssetBuilder();
  const length = options.length ?? random.range(11.6, 12.4);
  const lineHex = options.lineColor ?? random.pick(LINE_COLORS);
  const line = srgb(lineHex);
  const half = length / 2;
  const bodyH = HEIGHT - CLEARANCE;
  const halfWidth = WIDTH / 2;

  // Doors on the right side, clear of the wheel arches.
  const picked = length > 11 ? random.pick([2, 3, 3]) : 2;
  const doors = options.doors ?? picked;
  // Two doors where the sim's walkers board a 12 m bus (boarding.ts BUS_DOOR_AHEAD).
  const doorXs = doors === 3 ? [half - 1.45, 0.2, -half + 2.2] : [half - 1.6, -0.6];
  const doorways: Doorway[] = doorXs.map((x) => ({
    x,
    width: DOOR_WIDTH,
    sill: CLEARANCE + 0.04,
    top: CLEARANCE + 0.04 + DOOR_HEIGHT,
    sides: [-1],
  }));

  // Body: a rounded section pushed along the length, bevelled at the ends.
  const livery: Paint = { color: scale(line, random.range(0.08, 0.16)) };
  bodyWithDoorways(b, {
    section: roundRect(WIDTH, bodyH, 0.28, 3),
    length,
    centreZ: CLEARANCE + bodyH / 2,
    bevel: 0.18,
    paint: livery,
    doorways,
    halfWidth,
  });
  // Black skirt along the bottom, stopping at the doors.
  const skirt: Paint = { color: srgb(HEX.rubber) };
  for (const side of [-1, 1] as const) {
    sideStrip(
      b,
      'rubber',
      -half + 0.15,
      half - 0.15,
      doorways,
      side,
      side * (halfWidth + 0.005),
      CLEARANCE,
      0.02,
      0.35,
      skirt,
    );
  }

  // Side windows: a lit band split by dark pillars, on both sides.
  const interior = light(random.pick([0xcfe6ff, 0xfff1d6, 0xd8f2ff]), random.range(0.4, 0.65));
  const bandZ = CLEARANCE + 1.15;
  const bandH = 1.15;
  const bandLength = length - 3.2;
  const bandX = -0.6;
  const pillar: Paint = { color: scale(srgb(HEX.metal), 0.8) };
  for (const side of [-1, 1] as const) {
    const y = side * (halfWidth + 0.005);
    const x0 = bandX - bandLength / 2;
    sideStrip(b, 'glow', x0, x0 + bandLength, doorways, side, y, bandZ, 0.02, bandH, {
      color: interior,
    });
    const panes = Math.round(bandLength / 1.45);
    for (let i = 0; i <= panes; i++) {
      const x = x0 + (i * bandLength) / panes;
      if (besideDoors(x - 0.06, x + 0.06, doorways, side).length === 1) {
        b.add('rubber', box(0.12, 0.04, bandH, pillar), place(x, y, bandZ));
      }
    }
  }
  doorwayShell(b, doorways, halfWidth, interior);

  // Windscreen, with the destination sign above it.
  const front = half + 0.005;
  b.add(
    'glass',
    box(0.04, WIDTH - 0.3, 1.6, { color: srgb(HEX.glass) }),
    place(front, 0, CLEARANCE + 1),
  );
  const destColor = random.pick([0xffa63d, 0xffa63d, 0xb4ff2b, 0xffffff]);
  b.add(
    'rubber',
    box(0.04, WIDTH - 0.5, 0.36, { color: srgb(HEX.rubber) }),
    place(front + 0.01, 0, HEIGHT - 0.55),
  );
  b.add(
    'sign',
    box(0.05, WIDTH - 0.7, 0.26, signPaint(light(destColor, 4), 0.2, random.seed())),
    place(front + 0.02, 0, HEIGHT - 0.5),
  );
  // A side destination sign by the front door, and a route number at the back.
  b.add(
    'sign',
    box(1.2, 0.04, 0.22, signPaint(light(destColor, 3.5), 0.18, random.seed())),
    place(half - 3.2, -(WIDTH / 2 + 0.02), HEIGHT - 0.7),
  );
  b.add(
    'sign',
    box(0.04, 0.6, 0.25, signPaint(light(destColor, 3.5), 0.2, random.seed())),
    place(-half - 0.02, 0, HEIGHT - 0.6),
  );

  // Head and tail lights.
  for (const side of [-1, 1]) {
    const y = side * (WIDTH / 2 - 0.35);
    b.add(
      'glow',
      box(0.05, 0.35, 0.16, { color: light(HEX.led, 8) }),
      place(front + 0.01, y, CLEARANCE + 0.45),
    );
    b.add(
      'glow',
      box(0.05, 0.2, 0.5, { color: light(0xff1a2a, 5) }),
      place(-half - 0.01, y, CLEARANCE + 0.5),
    );
  }
  b.light({ position: [half + 1.5, 0, 0.8], color: light(HEX.led, 1), intensity: 150, range: 20 });

  // Livery stripe: the line colour, glowing, along both sides under the windows.
  const stripeZ = CLEARANCE + random.range(0.75, 0.95);
  for (const side of [-1, 1] as const) {
    sideStrip(
      b,
      'glow',
      -half + 0.4,
      half - 0.4,
      doorways,
      side,
      side * (halfWidth + 0.01),
      stripeZ,
      0.02,
      0.09,
      { color: light(lineHex, 4) },
    );
  }
  // The roof: an AC pod and a stripe of the line colour.
  const podLength = random.range(2.4, 3.6);
  const podX = random.range(-half + 3, half - podLength - 1);
  b.add(
    'paint',
    extrude(
      roundRect(podLength, 1.7, 0.3, 2),
      0.32,
      { color: scale(livery.color, 1.3) },
      { bevel: 0.08 },
    ),
    place(podX + podLength / 2, 0, HEIGHT),
  );
  b.add(
    'glow',
    box(length * 0.5, 0.15, 0.02, { color: light(lineHex, 2.5) }),
    place(-half * 0.3, 0, HEIGHT + 0.005),
  );

  // Wheels: tyre and hub, front axle and rear axle.
  const tyre: Paint = { color: srgb(HEX.rubber) };
  const hub: Paint = { color: srgb(0x5a5f66) };
  for (const x of [half - 2.7, -half + 3.4]) {
    for (const side of [-1, 1]) {
      const at = place(x, side * (WIDTH / 2 + 0.01), 0.5).multiply(rotateX((side * Math.PI) / 2));
      b.add('rubber', cylinder(0.5, 0.3, tyre, 16), at);
      b.add('metal', cylinder(0.28, 0.32, hub, 10), at);
    }
  }
  return {
    body: b.build(),
    leaf: doorLeaf(leafWidth(DOOR_WIDTH), DOOR_HEIGHT - 0.02, scale(interior, 0.4)),
    interior: doorwayInterior(doorways, halfWidth, interior),
    doorways,
    halfWidth,
  };
}

/** A bus `length` metres long's hazard lights, front and back (see hazardLamps). */
export function busHazards(length: number): MeshData {
  return hazardLamps(length / 2 + 0.005, WIDTH, CLEARANCE, [1, -1]);
}
