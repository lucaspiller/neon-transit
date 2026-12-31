import { Matrix4 } from 'three';
import { signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { box, loft } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { Doorway, VehicleModel } from './doors.ts';
import {
  ALONG_X,
  assemble,
  besideDoors,
  bodyWithDoorways,
  doorLeaf,
  doorwayInterior,
  doorwayShell,
  leafWidth,
} from './doors.ts';
import { solidTube } from './vehicle-tube.ts';
import { farCarModel, farJoint } from './commuterTrainLow.ts';
import {
  SILVER,
  ZB,
  ZT,
  bogie,
  commuterPantograph,
  fairing,
  pick,
  underframe,
} from './commuterTrainParts.ts';
export { commuterPantograph } from './commuterTrainParts.ts';

/**
 * A commuter / regional electric multiple unit: a fixed part of the city that runs on
 * the railway. 4 cars about 25 m long, 3.2 m wide and 4.3 m tall, bi-level, on a high
 * floor with exposed bogies and an equipment-hung underframe. Graphite body, silver
 * upper band and roof fairings, one amber neon belt line round the whole train. A dual-mode
 * (battery and overhead) unit: single-arm pantographs lie stowed in recessed roof wells.
 */
export type TrainEnd = 'cab' | 'middle';

export type CommuterDetail = 'ultra' | 'high' | 'standard' | 'low' | 'lowest';

export interface CommuterCarOptions {
  readonly seed: number;
  /** `cab` has the raked nose at +x. */
  readonly end?: TrainEnd;
  /** Metres, joint to joint; 25 for the game's trains. */
  readonly length?: number;
  /** `ultra` for close-ups (the default), down to `lowest` beyond 300 m. */
  readonly detail?: CommuterDetail;
  /** Cab lamps: white `head` lamps (the default) or red `tail` lamps. */
  readonly lamps?: 'head' | 'tail';
  /** A stowed pantograph in a roof well over the rear bogie. */
  readonly pantograph?: boolean;
}

export interface CommuterTrainOptions {
  readonly seed: number;
  readonly cars?: number;
  readonly carLength?: number;
  /** How far the right-hand doors are drawn open, 0 shut to 1 open. */
  readonly open?: number;
  readonly detail?: CommuterDetail;
}

const WIDTH = 3.2;
const HALF_WIDTH = WIDTH / 2;
/** Body underside and roof; the rail head is z = 0. */
const H = ZT - ZB;
/** Doorway: floor, top and width. */
const SILL = 0.98;
const DOOR_TOP = 2.95;
const DOOR_WIDTH = 1.4;
/** Window bands: lower deck, belt line, upper deck. */
const LOW_A = 1.5;
const LOW_B = 2.45;
const BELT = 2.71;
const UP_A = 3.1;
const UP_B = 3.95;
/** Silver starts here and runs up over the roof. */
const SILVER_FROM = 3.98;
const NOSE = 4.6;
const STATIONS = [0, 0.08, 0.18, 0.3, 0.44, 0.58, 0.72, 0.86, 1] as const;
const STATIONS_HIGH = [0, 0.18, 0.44, 0.72, 1] as const;
const STATIONS_STANDARD = [0, 0.3, 0.7, 1] as const;
/** Track: the rail heads sit 1.435 m apart. */

const WALL_U = [0, 0.06, 0.3, 0.62, 0.8, 0.92, 1] as const;
const WALL_M = [0.9, 0.97, 1, 1, 0.95, 0.86, 0.72] as const;

const GRAPHITE = 0x30353d;
const AMBER = 0xffae2e;

function wallShare(u: number): number {
  const v = Math.min(1, Math.max(0, u));
  for (let i = 1; i < WALL_U.length; i++) {
    const u1 = pick(WALL_U, i);
    if (v <= u1) {
      const u0 = pick(WALL_U, i - 1);
      const t = (v - u0) / (u1 - u0);
      return pick(WALL_M, i - 1) + (pick(WALL_M, i) - pick(WALL_M, i - 1)) * t;
    }
  }
  return pick(WALL_M, WALL_M.length - 1);
}

function wallAt(z: number): number {
  return HALF_WIDTH * wallShare((z - ZB) / H);
}

/** The body's cross-section from share u0 to u1 of its height (x across, y up); see tram.ts. */
function section(
  sx: number,
  zb: number,
  zt: number,
  u0 = 0,
  u1 = 1,
  grow = 0,
  zOff = 0,
  top = 0,
  fine = true,
): [number, number][] {
  const base = [u0, ...WALL_U.filter((u) => u > u0 && u < u1), u1];
  // The nose gets twice the segments across, so its taper reads smooth.
  const us =
    top > 0 && fine
      ? base.flatMap((u, i) => (i === 0 ? [u] : [(u + (base[i - 1] ?? u)) / 2, u]))
      : base;
  const right = us.map(
    (u) =>
      [
        HALF_WIDTH * sx * wallShare(u) * (1 - top * smooth(0.5, 1, u)) + grow,
        zb + u * (zt - zb) + grow * u - zOff,
      ] as [number, number],
  );
  const left = right.map(([x, y]) => [-x, y] as [number, number]).reverse();
  return [...right, ...left];
}

function smooth(a: number, b: number, t: number): number {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}

/** The nose at station t (0 where the straight car ends, 1 at the tip): width share, underside and roof. */
function noseAt(t: number): { sx: number; zb: number; zt: number; top: number } {
  return {
    sx: 1 - 0.62 * t ** 1.5,
    zb: ZB + 0.1 * t ** 2,
    zt: ZT - 1.4 * smooth(0.08, 0.72, t) - 0.3 * smooth(0.72, 1, t),
    top: 0.5 * smooth(0.05, 0.8, t),
  };
}

/** Point on the nose's skin at station t, share u of its height, side -1 | 1, pushed out by `out`. */
function onNose(t: number, u: number, side: number, out = 0): Vec3 {
  const n = noseAt(t);
  return [
    NOSE * t,
    side * (HALF_WIDTH * n.sx * wallShare(u) * (1 - n.top * smooth(0.5, 1, u)) + out),
    n.zb + u * (n.zt - n.zb) + out * u,
  ];
}

/** A strip on the wall of the straight body, x0..x1, z0..z1, standing `grow` off it. */
function sideSkin(
  mesh: MeshData,
  side: 1 | -1,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  grow: number,
  paint: Paint,
): void {
  if (x1 - x0 < 1e-3) {
    return;
  }
  const zs = [
    z0,
    ...WALL_U.map((u) => ZB + u * H).filter((z) => z > z0 + 1e-3 && z < z1 - 1e-3),
    z1,
  ];
  for (let i = 0; i + 1 < zs.length; i++) {
    const za = pick(zs, i);
    const zc = pick(zs, i + 1);
    const ya = side * (wallAt(za) + grow);
    const yc = side * (wallAt(zc) + grow);
    const corners: Vec3[] = [
      [x0, ya, za],
      [x1, ya, za],
      [x1, yc, zc],
      [x0, yc, zc],
    ];
    if (side > 0) {
      corners.reverse();
    }
    mesh.quad(pick(corners, 0), pick(corners, 1), pick(corners, 2), pick(corners, 3), paint);
  }
}

/**
 * One car of the commuter train, facing +x, centred on the origin with the rail head at z = 0.
 * A bi-level body on a high floor: graphite lower body, an amber belt line, a silver upper band and
 * roof (equipment in smooth fairings, the pantograph stowed in a roof well on request), wide plug
 * doors at the third points with a lit step and door-edge lights, and exposed bogies and equipment
 * under the floor. A cab car adds a long raked nose with a wraparound windscreen, a covered coupler and
 * a full-width LED signature. Drawn one car at a time; the door leaves and interior are models of
 * their own (doors.ts).
 */
export function commuterCarModel(options: CommuterCarOptions): VehicleModel {
  if (options.detail === 'low' || options.detail === 'lowest') {
    return farCarModel(
      options.seed,
      options.detail,
      options.end ?? 'middle',
      options.length ?? 25,
      options.lamps === 'tail',
      options.pantograph === true,
    );
  }
  const random = new Random(options.seed);
  const b = new AssetBuilder();
  const length = options.length ?? 25;
  const end = options.end ?? 'middle';
  const half = length / 2;
  const cab = end === 'cab';
  const front = half - (cab ? NOSE : 0);
  const rear = -half;
  const centre = (front + rear) / 2;
  const tail = options.lamps === 'tail';
  const alongX = place(0, 0, 0).multiply(ALONG_X);
  const shade = random.range(0.92, 1.0);
  const body: Paint = { color: scale(srgb(GRAPHITE), shade) };
  const silver: Paint = { color: scale(srgb(SILVER), shade) };
  const rubber: Paint = { color: srgb(HEX.rubber) };
  const interior = light(0xf0d8b0, random.range(0.4, 0.5));
  const amberGlow: Paint = { color: light(AMBER, 3.2) };
  const doorXs = [-length / 6, length / 6];
  const doorways: Doorway[] = doorXs.map((x) => ({
    x,
    width: DOOR_WIDTH,
    sill: SILL,
    top: DOOR_TOP,
    sides: [-1, 1],
  }));
  const lvl = options.detail ?? 'ultra';
  const ultra = lvl === 'ultra';
  const rich = ultra || lvl === 'high';
  const uOf = (z: number): number => (z - ZB) / H;

  // The straight body with its doorway holes.
  const sub = new AssetBuilder();
  bodyWithDoorways(sub, {
    section: section(1, ZB, ZT, 0, 1, 0, ZB + H / 2),
    length: front - rear,
    centreZ: ZB + H / 2,
    bevel: 0,
    paint: body,
    doorways: doorways.map((d) => ({ ...d, x: d.x - centre })),
    halfWidth: HALF_WIDTH,
  });
  b.include(sub.build(), place(centre, 0, 0));

  // Silver upper band, running on over the roof.
  b.add(
    'paint',
    loft(
      [rear + 0.2, front].map((z) => ({
        polygon: section(1, ZB, ZT, uOf(SILVER_FROM), 1, 0.008),
        z,
      })),
      silver,
      { top: true, bottom: true },
    ),
    alongX,
  );
  // Dark skirt strip along the foot of the body, broken at the doors.
  for (const [a, c] of ultra ? besideDoors(rear + 0.2, front, doorways, 1) : []) {
    b.add(
      'rubber',
      loft(
        [a, c].map((z) => ({ polygon: section(1, ZB, ZT, 0, 0.045, 0.01), z })),
        rubber,
        { top: true, bottom: true },
      ),
      alongX,
    );
  }

  // Windows on cabin: two bands, bays split by dark mullions, frit lines top and bottom.
  const windows = new MeshData();
  const frit = new MeshData();
  const lit: Paint = { color: interior };
  const lowEnd = cab ? front - 3.6 : front - 0.35;
  const upEnd = cab ? front - 0.4 : front - 0.35;
  const bays = (x0: number, x1: number, z0: number, z1: number, grow: number): void => {
    const n = Math.max(1, Math.round((x1 - x0) / 1.55));
    for (const side of [-1, 1] as const) {
      sideSkin(windows, side, x0, x1, z0, z1, grow, lit);
      const bw = rich ? 0.07 : 0.14;
      const frame = rich ? rubber : { color: srgb(0x555b64) };
      sideSkin(frit, side, x0, x1, z0, z0 + bw, grow + 0.006, frame);
      sideSkin(frit, side, x0, x1, z1 - bw, z1, grow + 0.006, frame);
      for (let k = 0; k <= n; k += rich ? 2 : 3) {
        const x = x0 + ((x1 - x0) * k) / n;
        const mw = rich ? 0.05 : 0.09;
        sideSkin(frit, side, x - mw, x + mw, z0, z1, grow + 0.006, frame);
      }
    }
  };
  for (const [a, c] of besideDoors(rear + 0.35, lowEnd, doorways, 1)) {
    bays(a + 0.04, c - 0.04, LOW_A, LOW_B, 0.012);
  }
  bays(rear + 0.45, upEnd - 0.1, UP_A, UP_B, 0.02);
  b.add('cabin', windows);
  b.add(rich ? 'rubber' : 'metal', frit);
  if (rich) {
    doorwayShell(b, doorways, HALF_WIDTH, interior, 'cabin');
  }

  // The amber belt line, broken at the doors, and a thin amber line at the foot of the silver band.
  const belt = new MeshData();
  for (const side of [-1, 1] as const) {
    for (const [a, c] of besideDoors(rear + 0.25, front - 0.05, doorways, side)) {
      sideSkin(belt, side, a, c, BELT - 0.03, BELT + 0.03, 0.016, amberGlow);
    }
  }
  b.add('glow', belt);

  // Door extras: edge lights, a lit step with its brackets.
  const edge: Paint = { color: light(AMBER, 3.5) };
  const stepTop: Paint = { color: srgb(0x3d4148) };
  for (const d of doorways) {
    for (const side of d.sides) {
      if (!rich) {
        b.add('glow', box(d.width - 0.1, 0.02, 0.025, edge), place(d.x, side * 1.67, 0.75));
        continue;
      }
      b.add('rubber', box(d.width - 0.1, 0.34, 0.05, stepTop), place(d.x, side * 1.5, 0.72));
      b.add('glow', box(d.width - 0.1, 0.02, 0.025, edge), place(d.x, side * 1.67, 0.75));
    }
  }

  // Cab side door: a dark frame, a window and a handle, ahead of the lower deck windows.
  if (cab && ultra) {
    const x0 = front - 3.1;
    const x1 = front - 1.9;
    const sk = new MeshData();
    const glass = new MeshData();
    for (const side of [-1, 1] as const) {
      sideSkin(sk, side, x0 - 0.04, x0 + 0.03, 1.05, 3.0, 0.012, rubber);
      sideSkin(sk, side, x1 - 0.03, x1 + 0.04, 1.05, 3.0, 0.012, rubber);
      sideSkin(glass, side, x0 + 0.08, x1 - 0.08, 1.9, 2.85, 0.016, {
        color: light(0xa8c0e8, 0.12),
      });
    }
    b.add('rubber', sk);
    b.add('cabin', glass);
  }

  // Gangway ends: a dark full-width frame where the bellows meet the car.
  for (const sign of [-1, 1] as const) {
    if ((sign > 0 && cab) || !rich) {
      continue;
    }
    const xe = sign * half;
    b.add(
      'rubber',
      loft(
        [xe - sign * 0.2, xe + sign * 0.02].map((z) => ({
          polygon: section(0.99, ZB + 0.03, ZT - 0.04, 0.02, 0.97, 0.012),
          z,
        })),
        rubber,
        { top: true, bottom: true },
      ),
      alongX,
    );
  }

  // Roof: fairings over the equipment, the pantograph's well on request.
  const roofEnd = cab ? front - 1.0 : half - 1.2;
  fairing(b, -10.4, -1.8, 0.95, 0.3, silver, !rich);
  fairing(b, -0.6, Math.min(5.2, roofEnd), 0.85, 0.24, silver, !rich);
  if (options.pantograph === true && !cab) {
    b.include(commuterPantograph({ simple: !ultra }), place(8.3, 0, ZT));
  }

  // Underframe: equipment boxes, tanks, bogies.
  underframe(b, random, -6.6, 6.6, !ultra);
  const bogieX = length * 0.352;
  bogie(b, -bogieX, !cab, true, !ultra);
  bogie(b, bogieX, true, !cab, !ultra);
  if (cab) {
    // The cab-end bogie sits under the nose's start; its coupler comes with the nose.
  }

  if (cab) {
    nose(b, front, half, tail, random, shade, lvl);
  }

  return {
    body: b.build(),
    leaf: !ultra
      ? plainLeaf(leafWidth(DOOR_WIDTH), DOOR_TOP - SILL - 0.02, body)
      : doorLeaf(leafWidth(DOOR_WIDTH), DOOR_TOP - SILL - 0.02, interior, {
          panel: LOW_A - SILL - 0.03,
          bodyPaint: body,
          header: DOOR_TOP - 0.02 - LOW_B,
          glass: 'cabin',
        }),
    interior: doorwayInterior(doorways, HALF_WIDTH, interior, 'cabin'),
    doorways,
    halfWidth: HALF_WIDTH,
  };
}

function nose(
  b: AssetBuilder,
  front: number,
  half: number,
  tail: boolean,
  random: Random,
  shade: number,
  lvl: CommuterDetail,
): void {
  const ultra = lvl === 'ultra';
  const rich = ultra || lvl === 'high';
  const st = ultra ? STATIONS : lvl === 'high' ? STATIONS_HIGH : STATIONS_STANDARD;
  const frame = place(front, 0, 0);
  const alongNose = new Matrix4().copy(frame).multiply(ALONG_X);
  const body: Paint = { color: scale(srgb(GRAPHITE), shade) };
  const silver: Paint = { color: scale(srgb(SILVER), shade) };
  const rubber: Paint = { color: srgb(HEX.rubber) };
  const screen: Paint = { color: light(0x101a28, 0.2) };
  const rings = (from: number, to: number, u0: number, grow: number, lift = 0) =>
    st.slice(from, to + 1).map((t) => {
      const n = noseAt(t);
      return {
        polygon: section(n.sx, n.zb, n.zt, u0, 1, grow, 0, n.top, rich),
        z: NOSE * t + (t === 1 ? lift : 0),
      };
    });
  const last = st.length - 1;
  b.add('paint', loft(rings(0, last, 0, 0), body, { top: true }), alongNose);
  // Silver forehead and roof.
  if (ultra) {
    b.add('paint', loft(rings(0, 2, 0.985, 0.01, 0), silver, { top: true }), alongNose);
  }
  // The windscreen wraps the sides and the front.
  const glass = new MeshData();
  const polys = st.slice(1, last + 1).map((t) => {
    const n = noseAt(t);
    return {
      polygon: section(n.sx, n.zb, n.zt, 0.4, 1, 0.03, 0, n.top, rich),
      z: NOSE * t + (t === 1 ? 0.008 : 0),
    };
  });
  loft(polys, screen, { top: true }, glass);
  b.add('cabin', glass, alongNose);

  const led: Paint = { color: tail ? light(0xff1a2a, 4) : light(HEX.led, 7) };
  const lamp: Paint = { color: tail ? light(0xff1a2a, 6) : light(HEX.led, 10) };
  // Full-width LED signature: along both flanks and across the face below the glass.
  const uLed = 0.27;
  const path: Vec3[] = [];
  const ts = rich ? [0.4, 0.55, 0.7, 0.82, 0.92, 0.995] : [0.3, 0.7, 0.995];
  for (const t of ts) {
    path.push(onNose(t, uLed, 1, 0.02));
  }
  const tipY = pick(path, path.length - 1)[1];
  const tipZ = pick(path, path.length - 1)[2];
  for (let k = 1; k <= 5; k++) {
    path.push([NOSE + 0.012, tipY * (1 - (2 * k) / 6), tipZ]);
  }
  for (const t of [...ts].reverse()) {
    path.push(onNose(t, uLed, -1, 0.02));
  }
  b.add('glow', solidTube(path, 0.022, led, rich ? 4 : 3), frame);
  // Headlamp (or tail lamp) lenses at the corners of the face.
  for (const side of [-1, 1] as const) {
    const p = onNose(0.9, 0.2, side, 0.02);
    const slopeY =
      ((noseAt(0.92).sx - noseAt(0.88).sx) * HALF_WIDTH * wallShare(0.2)) / (0.04 * NOSE);
    b.add(
      'glow',
      box(0.05, 0.3, 0.1, lamp),
      frame.clone().multiply(place(p[0], p[1], p[2], Math.atan2(side, -slopeY))),
    );
  }
  // Amber visor line: up from the belt line, round the top of the glass and across the face.
  const visor: Vec3[] = [];
  const vts = ultra
    ? [0, 0.1, 0.2, 0.32, 0.45, 0.6, 0.75, 0.88, 0.97]
    : lvl === 'high'
      ? [0, 0.18, 0.44, 0.72, 0.97]
      : [0, 0.3, 0.7, 0.97];
  const vu = (t: number): number => 0.556 + (0.925 - 0.556) * smooth(0, 0.28, t);
  for (const t of vts) {
    visor.push(onNose(t, vu(t), 1, ultra ? 0.05 : lvl === 'high' ? 0.09 : 0.12));
  }
  const vlast = pick(visor, visor.length - 1);
  visor.push(
    [NOSE + 0.012, vlast[1] * 0.5, vlast[2]],
    [NOSE + 0.012, 0, vlast[2]],
    [NOSE + 0.012, -vlast[1] * 0.5, vlast[2]],
  );
  for (const t of [...vts].reverse()) {
    visor.push(onNose(t, vu(t), -1, ultra ? 0.05 : lvl === 'high' ? 0.09 : 0.12));
  }
  b.add('glow', solidTube(visor, 0.02, { color: light(AMBER, 3.5) }, rich ? 4 : 3), frame);

  // Destination display on the forehead.
  const display = signPaint(
    light(random.pick([0xffa63d, 0xffffff, 0xb4ff2b]), 4),
    0.2,
    random.seed(),
  );
  const t0 = 0.04;
  const t1 = 0.14;
  const tm = (t0 + t1) / 2;
  const slope = Math.atan2(noseAt(t0).zt - noseAt(t1).zt, NOSE * (t1 - t0));
  const tilt = new Matrix4().makeRotationY(-(Math.PI / 2 - slope));
  const dp = (lift: number): Matrix4 => place(NOSE * tm, 0, noseAt(tm).zt + lift).multiply(tilt);
  if (ultra) {
    b.add(
      'cabin',
      box(0.03, 1.7, 0.22, { color: light(0x101820, 0.1) }),
      frame.clone().multiply(dp(0.0)),
    );
  }
  b.add('sign', box(0.03, 1.5, 0.14, display), frame.clone().multiply(dp(0.018)));

  // Covered coupler: a smooth rounded cone cover flush in the nose face, its lip lit amber, and a low wedge plough tucked under.
  const ring = (w: number, h: number, zc: number): [number, number][] =>
    Array.from({ length: 8 }, (_, k) => {
      const a = (k / 8) * Math.PI * 2;
      return [w * Math.cos(a), zc + h * Math.sin(a)] as [number, number];
    });
  const tipB = noseAt(1).zb;
  if (ultra) {
    b.add(
      'paint',
      loft(
        [
          { polygon: ring(0.5, 0.26, tipB + 0.3), z: NOSE - 0.5 },
          { polygon: ring(0.4, 0.22, tipB + 0.28), z: NOSE - 0.05 },
          { polygon: ring(0.22, 0.14, tipB + 0.26), z: NOSE + 0.04 },
        ],
        { color: scale(srgb(GRAPHITE), 0.8) },
        { top: true },
      ),
      alongNose,
    );
    b.add(
      'glow',
      box(0.025, 0.36, 0.022, { color: light(AMBER, 3) }),
      frame.clone().multiply(place(NOSE + 0.03, 0, tipB + 0.06)),
    );
  }
  const wedge = [
    {
      polygon: [
        [-1.05, 0.3],
        [1.05, 0.3],
        [0.95, tipB + 0.05],
        [-0.95, tipB + 0.05],
      ] as [number, number][],
      z: NOSE * 0.42,
    },
    {
      polygon: [
        [-0.3, 0.32],
        [0.3, 0.32],
        [0.28, tipB + 0.02],
        [-0.28, tipB + 0.02],
      ] as [number, number][],
      z: NOSE - 0.45,
    },
  ];
  b.add('rubber', loft(wedge, rubber, { top: true }), alongNose);

  if (!tail) {
    b.light({
      position: [half + 1.5, 0, 1.2],
      color: light(HEX.led, 1),
      intensity: 150,
      range: 20,
    });
  }
}

export interface CommuterCarPictureOptions extends CommuterCarOptions {
  readonly open?: number;
}

/** One commuter car as one build (see commuterCarModel). */
export function commuterCar(options: CommuterCarPictureOptions): AssetBuild {
  return assemble(
    commuterCarModel(options),
    options.open ?? 0,
    (options.detail ?? 'ultra') === 'ultra',
  );
}

/**
 * The gangway bellows between 2 cars, centred on the origin at rail level, facing +x: dark
 * pleated rubber in the car section with an amber line along its belt. The game draws one per joint.
 */
export function commuterJoint(length = 1.1, simple = false): AssetBuild {
  const b = new AssetBuilder();
  const rubber: Paint = { color: srgb(HEX.rubber) };
  const zb = ZB + 0.03;
  const zt = ZT - 0.04;
  const widths = simple ? [0.96, 0.96] : [0.975, 0.93, 0.975];
  const stations = widths.map((_, i) => i / (widths.length - 1));
  const along = place(-length / 2, 0, 0).multiply(ALONG_X);
  b.add(
    'rubber',
    loft(
      stations.map((f, i) => ({
        polygon: section(widths[i] ?? 1, zb, zt, 0.02, 0.97),
        z: f * length,
      })),
      rubber,
      { top: true, bottom: true },
    ),
    along,
  );
  for (const side of [-1, 1]) {
    b.add(
      'glow',
      box(length, 0.03, 0.05, { color: light(AMBER, 3) }),
      place(0, side * (wallAt(BELT) * 0.94 + 0.02), BELT),
    );
  }
  return b.build();
}

/** A whole 4-car (by default) set, straight, facing +x and centred on the origin. For pictures. */
export function commuterTrain(options: CommuterTrainOptions): AssetBuild {
  const random = new Random(options.seed);
  const cars = options.cars ?? 4;
  const carLength = options.carLength ?? 25;
  const gap = 0.8;
  const spacing = carLength + gap;
  const seed = random.seed();
  const b = new AssetBuilder();
  const first = ((cars - 1) * spacing) / 2;
  for (let c = 0; c < cars; c++) {
    const cabCar = c === 0 || c === cars - 1;
    const rear = c === cars - 1;
    const car = commuterCar({
      seed: seed + c,
      end: cabCar ? 'cab' : 'middle',
      length: carLength,
      lamps: rear ? 'tail' : 'head',
      pantograph: !cabCar,
      ...(options.detail === undefined ? {} : { detail: options.detail }),
      ...(options.open === undefined ? {} : { open: options.open }),
    });
    b.include(car, place(first - c * spacing, 0, 0, rear ? Math.PI : 0));
  }
  const level = options.detail ?? 'ultra';
  const joint =
    level === 'low' || level === 'lowest'
      ? farJoint(gap + 0.3)
      : commuterJoint(gap + 0.3, level === 'standard');
  for (let c = 0; c < cars - 1; c++) {
    b.include(joint, place(first - (c + 0.5) * spacing, 0, 0));
  }
  return b.build();
}

/** Standard detail: a leaf as a graphite slab with one glass pane. */
function plainLeaf(width: number, height: number, paint: Paint): AssetBuild {
  const b = new AssetBuilder();
  b.add('paint', box(width, 0.06, height, paint), place(0, 0, 0));
  b.add(
    'cabin',
    box(width - 0.1, 0.04, height * 0.55, { color: light(0xf0d8b0, 0.45) }),
    place(0, 0, height * 0.3),
  );
  return b.build();
}
