import { rotateX, signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { roundRect } from '../kit/polygon.ts';
import { box, cylinder, extrude } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { LINE_COLORS } from './bus.ts';
import type { MeshData } from '../kit/mesh.ts';
import { hazardLamps } from './hazards.ts';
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

/** Which end of the tram a car is: a cab at the front, at the back, or neither. */
export type TramEnd = 'front' | 'rear' | 'middle';

export interface TramCarOptions {
  readonly seed: number;
  readonly lineColor?: number;
  readonly end?: TramEnd;
  /** Metres, joint to joint; 8 for the game's trams. */
  readonly length?: number;
}

export interface TramOptions {
  readonly seed: number;
  readonly lineColor?: number;
  /** Cars, articulated; 4 for the game's trams. */
  readonly cars?: number;
  readonly carLength?: number;
  /** Metres between car middles: a car and a joint. */
  readonly spacing?: number;
  /** How far the right-hand doors are drawn open, 0 shut to 1 open. */
  readonly open?: number;
  /** `high` adds the interior seen through open doors. */
  readonly detail?: 'high' | 'standard';
}

const WIDTH = 2.4;
const HEIGHT = 3.4;
const CLEARANCE = 0.35;

/** Doorway size, metres. */
const DOOR_WIDTH = 1.3;
const DOOR_HEIGHT = 2.15;

export interface TramCarPictureOptions extends TramCarOptions {
  /** How far the right-hand doors are drawn open, 0 shut to 1 open. */
  readonly open?: number;
  /** `high` adds the interior seen through open doors. */
  readonly detail?: 'high' | 'standard';
}

/** One tram car as one build (see tramCarModel for the parts the game moves). */
export function tramCar(options: TramCarPictureOptions): AssetBuild {
  return assemble(tramCarModel(options), options.open ?? 0, options.detail === 'high');
}

/**
 * One car of an articulated low-floor tram, facing +x, centred on the
 * origin at rail level. The cab ends get a raked windscreen, head and tail
 * lights and the destination sign; every car gets a lit window band, a
 * double doorway on both sides (stops can be on either), a pantograph-free
 * roof pod, the line colour as a glowing stripe and a bogie under its
 * middle. Drawn once per car so the game can bend a tram at its joints;
 * the door leaves and the interior are models of their own (doors.ts).
 */
export function tramCarModel(options: TramCarOptions): VehicleModel {
  const random = new Random(options.seed);
  const b = new AssetBuilder();
  const length = options.length ?? 8;
  const end = options.end ?? 'middle';
  const lineHex = options.lineColor ?? random.pick(LINE_COLORS);
  const half = length / 2;
  const bodyH = HEIGHT - CLEARANCE;
  const halfWidth = WIDTH / 2;
  const cabFront = end === 'front';
  const cabRear = end === 'rear';

  // A doorway through each car towards one end, clear of the bogie under the middle:
  // by the driver in a cab car.
  const doorX = (cabFront ? 1 : cabRear ? -1 : random.pick([-1, 1])) * (half - 1.7);
  const doorways: Doorway[] = [
    {
      x: doorX,
      width: DOOR_WIDTH,
      sill: CLEARANCE + 0.03,
      top: CLEARANCE + 0.03 + DOOR_HEIGHT,
      sides: [-1, 1],
    },
  ];

  // Body, light grey with the livery low down.
  const shell: Paint = { color: scale(srgb(0xd9dee6), random.range(0.18, 0.28)) };
  bodyWithDoorways(b, {
    section: roundRect(WIDTH, bodyH, 0.32, 3),
    length,
    centreZ: CLEARANCE + bodyH / 2,
    bevel: cabFront || cabRear ? 0.4 : 0.05,
    paint: shell,
    doorways,
    halfWidth,
  });
  for (const side of [-1, 1] as const) {
    sideStrip(
      b,
      'rubber',
      -half + 0.1,
      half - 0.1,
      doorways,
      side,
      side * (halfWidth + 0.005),
      CLEARANCE,
      0.02,
      0.3,
      { color: srgb(HEX.rubber) },
    );
  }

  // Window band, both sides.
  const interior = light(random.pick([0xfff1d6, 0xd8f2ff, 0xffe6c2]), random.range(0.45, 0.7));
  const bandZ = CLEARANCE + 1.25;
  const bandH = 1.25;
  const bandLength = length - 0.9;
  const pillar: Paint = { color: scale(srgb(HEX.metal), 0.7) };
  const panes = Math.max(2, Math.round(bandLength / random.range(1.6, 2.1)));
  for (const side of [-1, 1] as const) {
    const y = side * (halfWidth + 0.005);
    sideStrip(b, 'glow', -bandLength / 2, bandLength / 2, doorways, side, y, bandZ, 0.02, bandH, {
      color: interior,
    });
    for (let i = 0; i <= panes; i++) {
      const x = -bandLength / 2 + (i * bandLength) / panes;
      if (besideDoors(x - 0.05, x + 0.05, doorways, side).length === 1) {
        b.add('rubber', box(0.1, 0.04, bandH, pillar), place(x, y, bandZ));
      }
    }
  }
  doorwayShell(b, doorways, halfWidth, interior);

  // Cabs: windscreen, destination sign, head or tail lights.
  const destColor = random.pick([0xffa63d, 0xffffff, 0xb4ff2b]);
  for (const [cab, sign] of [
    [cabFront, 1],
    [cabRear, -1],
  ] as const) {
    if (!cab) {
      continue;
    }
    const face = sign * (half + 0.005);
    b.add(
      'glass',
      box(0.04, WIDTH - 0.35, 1.7, { color: srgb(HEX.glass) }),
      place(face, 0, CLEARANCE + 1.1),
    );
    b.add(
      'sign',
      box(0.05, WIDTH - 0.6, 0.28, signPaint(light(destColor, 4), 0.2, random.seed())),
      place(face + sign * 0.02, 0, HEIGHT - 0.5),
    );
    for (const side of [-1, 1]) {
      b.add(
        'glow',
        box(0.05, 0.3, 0.16, { color: sign > 0 ? light(HEX.led, 8) : light(0xff1a2a, 5) }),
        place(face + sign * 0.01, side * (WIDTH / 2 - 0.35), CLEARANCE + 0.45),
      );
    }
  }
  if (cabFront) {
    b.light({
      position: [half + 1.5, 0, 0.8],
      color: light(HEX.led, 1),
      intensity: 150,
      range: 20,
    });
  }

  // Livery: a glowing stripe under the windows, and one on the roof.
  const stripeZ = CLEARANCE + random.range(0.4, 0.55);
  for (const side of [-1, 1] as const) {
    sideStrip(
      b,
      'glow',
      -half + 0.15,
      half - 0.15,
      doorways,
      side,
      side * (halfWidth + 0.01),
      stripeZ,
      0.02,
      0.12,
      { color: light(lineHex, 4) },
    );
  }
  b.add(
    'glow',
    box(length * 0.7, 0.18, 0.02, { color: light(lineHex, 2.5) }),
    place(0, 0, HEIGHT + 0.005),
  );
  // Roof equipment on alternate cars, and the rest now and then.
  if (end !== 'middle' || random.chance(0.5)) {
    const podLength = random.range(2, 3.4);
    b.add(
      'paint',
      extrude(
        roundRect(podLength, 1.6, 0.25, 2),
        0.35,
        { color: scale(shell.color, 1.4) },
        { bevel: 0.08 },
      ),
      place(random.range(-0.8, 0.8), 0, HEIGHT),
    );
  }

  // One bogie under the middle: four small wheels.
  const tyre: Paint = { color: srgb(HEX.rubber) };
  const hub: Paint = { color: srgb(0x5a5f66) };
  for (const x of [-0.9, 0.9]) {
    for (const side of [-1, 1]) {
      const at = place(x, side * (WIDTH / 2 - 0.4), 0.35).multiply(rotateX((side * Math.PI) / 2));
      b.add('metal', cylinder(0.35, 0.15, hub, 12), at);
    }
  }
  b.add('rubber', box(2.6, WIDTH - 0.5, 0.2, tyre), place(0, 0, 0.15));
  return {
    body: b.build(),
    leaf: doorLeaf(leafWidth(DOOR_WIDTH), DOOR_HEIGHT - 0.02, scale(interior, 0.4)),
    interior: doorwayInterior(doorways, halfWidth, interior),
    doorways,
    halfWidth,
  };
}

export interface TramJointOptions {
  /** Metres along the tram; a little more than the gap so it tucks into both cars. */
  readonly length?: number;
  /** The neon ring round its middle, 0xRRGGBB. */
  readonly neon?: number;
}

/** Blue, so the joints read apart from the line colour on the cars. */
const JOINT_NEON = 0x2f8bff;

/**
 * The bellows between 2 tram cars, centred on the origin at rail level,
 * facing +x: dark pleated rubber with a blue neon ring round its middle.
 * The game draws one per joint, halfway between the cars and turned
 * halfway between them, so it bends with the tram.
 */
export function tramJoint(options: TramJointOptions = {}): AssetBuild {
  const b = new AssetBuilder();
  const length = options.length ?? 0.9;
  const width = WIDTH - 0.3;
  const height = HEIGHT - CLEARANCE - 0.3;
  const base = CLEARANCE + 0.15;
  const rubber: Paint = { color: srgb(HEX.rubber) };
  b.add('rubber', box(length, width, height, rubber), place(0, 0, base));
  // Pleats: thin ribs standing a little proud.
  for (const x of [-0.3, 0.3].map((f) => f * length)) {
    b.add(
      'rubber',
      box(0.06, width + 0.06, height + 0.03, { color: scale(srgb(HEX.rubber), 1.6) }),
      place(x, 0, base - 0.015),
    );
  }
  // The ring: up both sides and over the top.
  const neon: Paint = { color: light(options.neon ?? JOINT_NEON, 5) };
  const t = 0.08;
  for (const side of [-1, 1]) {
    b.add('glow', box(t, t, height, neon), place(0, side * (width / 2 + t / 2), base));
  }
  b.add('glow', box(t, width + 2 * t, t, neon), place(0, 0, base + height));
  return b.build();
}

/**
 * A whole articulated tram, straight, facing +x and centred on the
 * origin: `cars` cars with bellows (tramJoint) at the joints. For pictures; the
 * game draws the cars one by one.
 */
export function tram(options: TramOptions): AssetBuild {
  const random = new Random(options.seed);
  const cars = options.cars ?? 4;
  const carLength = options.carLength ?? 8;
  const spacing = options.spacing ?? 8.6;
  const lineColor = options.lineColor ?? random.pick(LINE_COLORS);
  const seed = random.seed();
  const b = new AssetBuilder();
  const first = ((cars - 1) * spacing) / 2;
  for (let c = 0; c < cars; c++) {
    const end: TramEnd = c === 0 ? 'front' : c === cars - 1 ? 'rear' : 'middle';
    b.include(
      tramCar({
        seed: seed + c,
        lineColor,
        end,
        length: carLength,
        ...(options.open === undefined ? {} : { open: options.open }),
        ...(options.detail === undefined ? {} : { detail: options.detail }),
      }),
      place(first - c * spacing, 0, 0),
    );
  }
  // Bellows between cars, as the game draws them.
  const joint = tramJoint({ length: spacing - carLength + 0.3 });
  for (let c = 0; c < cars - 1; c++) {
    b.include(joint, place(first - (c + 0.5) * spacing, 0, 0));
  }
  return b.build();
}

/** A tram cab's hazard lights, at its cab end: `end` as tramCar's (see hazardLamps). */
export function tramHazards(length: number, end: TramEnd): MeshData {
  const ends: (1 | -1)[] = end === 'front' ? [1] : end === 'rear' ? [-1] : [];
  return hazardLamps(length / 2 + 0.005, WIDTH, CLEARANCE, ends);
}
