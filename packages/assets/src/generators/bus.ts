import { Matrix4 } from 'three';
import { rotateX, signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { roundRect } from '../kit/polygon.ts';
import { box, cylinder, extrude } from '../kit/shapes.ts';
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
}

const WIDTH = 2.55;
const HEIGHT = 3.05;
const CLEARANCE = 0.32;

/**
 * Turns an extrusion along z into one along x: the profile's x becomes the
 * bus's width (y) and its y the height (z).
 */
const ALONG_X = new Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);

/**
 * The standard city bus, facing +x, centred on the origin at road level.
 * A dark body around its lights: lit interior through the windows, the
 * destination sign, headlights, tail lights and a livery stripe in the line
 * colour. Doors are on the right (-y), for driving on the right.
 */
export function bus(options: BusOptions): AssetBuild {
  const random = new Random(options.seed);
  const b = new AssetBuilder();
  const length = options.length ?? random.range(11.6, 12.4);
  const lineHex = options.lineColor ?? random.pick(LINE_COLORS);
  const line = srgb(lineHex);
  const half = length / 2;
  const bodyH = HEIGHT - CLEARANCE;

  // Body: a rounded section pushed along the length, bevelled at the ends.
  const livery: Paint = { color: scale(line, random.range(0.08, 0.16)) };
  const section = roundRect(WIDTH, bodyH, 0.28, 3);
  const body = extrude(section, length, livery, { bevel: 0.18, bevelBottom: true });
  b.add('paint', body, place(-half, 0, CLEARANCE + bodyH / 2).multiply(ALONG_X));
  // Black skirt along the bottom.
  b.add(
    'rubber',
    box(length - 0.3, WIDTH + 0.02, 0.35, { color: srgb(HEX.rubber) }),
    place(0, 0, CLEARANCE),
  );

  // Side windows: a lit band split by dark pillars, on both sides.
  const interior = light(random.pick([0xcfe6ff, 0xfff1d6, 0xd8f2ff]), random.range(0.4, 0.65));
  const bandZ = CLEARANCE + 1.15;
  const bandH = 1.15;
  const bandLength = length - 3.2;
  const bandX = -0.6;
  const pillar: Paint = { color: scale(srgb(HEX.metal), 0.8) };
  for (const side of [-1, 1]) {
    const y = side * (WIDTH / 2 + 0.005);
    b.add('glow', box(bandLength, 0.02, bandH, { color: interior }), place(bandX, y, bandZ));
    const panes = Math.round(bandLength / 1.45);
    for (let i = 0; i <= panes; i++) {
      const x = bandX - bandLength / 2 + (i * bandLength) / panes;
      b.add('rubber', box(0.12, 0.04, bandH, pillar), place(x, y, bandZ));
    }
  }

  // Doors on the right side: tall lit glass in a dark frame.
  const doors = length > 11 ? random.pick([2, 3, 3]) : 2;
  const doorXs = doors === 3 ? [half - 1.6, 0.2, -half + 2.2] : [half - 1.6, -0.6];
  for (const x of doorXs) {
    const y = -(WIDTH / 2 + 0.012);
    b.add('rubber', box(1.4, 0.03, 2.5, { color: srgb(HEX.rubber) }), place(x, y, CLEARANCE + 0.1));
    b.add(
      'glow',
      box(0.58, 0.035, 2.2, { color: scale(interior, 0.6) }),
      place(x - 0.31, y, CLEARANCE + 0.25),
    );
    b.add(
      'glow',
      box(0.58, 0.035, 2.2, { color: scale(interior, 0.6) }),
      place(x + 0.31, y, CLEARANCE + 0.25),
    );
  }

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
  for (const side of [-1, 1]) {
    b.add(
      'glow',
      box(length - 0.8, 0.02, 0.09, { color: light(lineHex, 4) }),
      place(0, side * (WIDTH / 2 + 0.01), stripeZ),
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
  return b.build();
}

/** A bus `length` metres long's hazard lights, front and back (see hazardLamps). */
export function busHazards(length: number): MeshData {
  return hazardLamps(length / 2 + 0.005, WIDTH, CLEARANCE, [1, -1]);
}
