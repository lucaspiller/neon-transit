import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild, MaterialName } from '../kit/build.ts';
import { AssetBuilder } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';

/** Body styles. Each has a silhouette you can tell from above. */
export const CAR_TYPES = ['hatch', 'saloon', 'estate', 'van', 'taxi', 'pod'] as const;
export type CarType = (typeof CAR_TYPES)[number];

/**
 * How much of the shape is built. `standard` is what the city draws today;
 * `high` is for cars close to the camera, `low` (about 40 triangles) and
 * `lowest` (about 25) for cars far away.
 */
export const CAR_DETAILS = ['high', 'standard', 'low', 'lowest'] as const;
export type CarDetail = (typeof CAR_DETAILS)[number];

/**
 * What each lamp is, in the glow paint's facade.x, so the 3D view can light
 * brake lights and blink indicators per car. 0 is a plain light (a taxi sign).
 */
export const CarLamp = {
  head: 1,
  tail: 2,
  indicatorLeft: 3,
  indicatorRight: 4,
  reverse: 5,
} as const;

export interface CarOptions {
  /** Picked from the seed when not given. */
  readonly type?: CarType;
  readonly detail?: CarDetail;
  /**
   * Body colour. The 3D view builds with white and colours each car with an
   * instance colour, so a few models give thousands of different cars.
   */
  readonly paint?: Vec3;
}

/**
 * Car paint, as real streets have it (greys, silver and black most, then
 * blues and reds, the odd green, beige or orange) but kept to the style
 * bible's dark range: no body above about 30% albedo, colours saturated but
 * dark, so a car is a dark shape that its lights and the street's light
 * pick out. Repeats are weights; the hex is sRGB.
 */
const BODY_HEX = [
  // Pale grey (the city's "white", about 30%), silver and greys.
  0x94969a, 0x94969a, 0x8c8880, 0x7c8086, 0x7c8086, 0x60646a, 0x60646a, 0x4a4e54,
  // Black and charcoal.
  0x1c1e22, 0x1c1e22, 0x33363b,
  // Blues.
  0x284a82, 0x1d3056, 0x46668e,
  // Reds.
  0x8e1c1c, 0x5e1a20,
  // The odd one out.
  0x2a5236, 0x857456, 0x9a5418,
];
/** Taxis: a dark, worn yellow; the roof sign still does the shouting. */
const TAXI_HEX = [0x9e7c1e, 0x92721a, 0x866818];

/** Body colours a car of this type is painted, linear RGB. */
export function carPaints(type: CarType): readonly Vec3[] {
  return (type === 'taxi' ? TAXI_HEX : BODY_HEX).map((hex) => srgb(hex));
}

/** Headlights: a cool white, a little dimmer than a window. */
const HEADLIGHT = 0xdfeaff;
const TAILLIGHT = 0xff2a1c;
/** Indicators are off (dim glass) here; the 3D view's car shader blinks them. */
const INDICATOR = 0xffa020;
const INDICATOR_OFF = 0.15;
/** Reversing lights, off (dim glass) here; the 3D view's car shader lights them while backing up. */
const REVERSE = 0xffffff;
const REVERSE_OFF = 0.12;
const TAXI_SIGN = 0xffc23a;

/** How likely a body type is, out of the total. */
const TYPE_WEIGHTS: Readonly<Record<CarType, number>> = {
  hatch: 30,
  saloon: 22,
  estate: 14,
  van: 10,
  taxi: 10,
  pod: 14,
};

/**
 * A cross-section of the car a share `t` of its length from the back. Below
 * `belt` is painted body, from `belt` to `roof` the glasshouse; where `roof`
 * is at `belt` there's no cabin (bonnet, boot, bumpers). `body` and `top`
 * are half widths as shares of the car's half width, at the shoulder and at
 * the roof.
 */
interface Station {
  readonly t: number;
  readonly bottom: number;
  readonly belt: number;
  readonly roof: number;
  readonly body: number;
  readonly top: number;
  /** Sides above the belt are painted, not glass, from here to the next station (a van's load bay). */
  readonly blind?: boolean;
  /** Kept in the 20-triangle profile. */
  readonly far?: boolean;
  /** Kept in the 40-triangle car. */
  readonly key?: boolean;
}

interface Shape {
  readonly length: readonly [number, number];
  readonly width: readonly [number, number];
  readonly stations: readonly Station[];
  /** Glass all over the cabin, a canopy. */
  readonly glassRoof?: boolean;
  /** Share of cars with one light bar each end instead of a pair of lamps. */
  readonly bars: number;
}

/** A station, with `roof` and `top` filled in for no cabin. */
function st(
  t: number,
  bottom: number,
  belt: number,
  body: number,
  cabin?: { roof: number; top: number },
  flags: { blind?: boolean; far?: boolean; key?: boolean } = {},
): Station {
  return {
    t,
    bottom,
    belt,
    body,
    roof: cabin?.roof ?? belt,
    top: cabin?.top ?? body * BELT_IN,
    ...flags,
  };
}

/** The belt line's half width, as a share of the body's. */
const BELT_IN = 0.94;
/** Body bottom over the road: the wheels show below it. */
const SILL = 0.32;
const WHEEL_R = 0.31;
/** Body bottom for the far cars, which have no wheels. */
const FAR_SILL = 0.1;

const SHAPES: Readonly<Record<CarType, Shape>> = {
  hatch: {
    length: [3.7, 4.1],
    width: [1.72, 1.8],
    bars: 0.3,
    stations: [
      st(0, 0.42, 0.95, 0.9, undefined, { key: true }),
      st(0.06, SILL, 0.98, 0.97, { roof: 1.38, top: 0.78 }, { key: true, far: true }),
      st(0.55, SILL, 1.0, 1, { roof: 1.48, top: 0.8 }, { key: true, far: true }),
      st(0.68, SILL, 0.93, 1, undefined, { key: true, far: true }),
      st(0.92, 0.34, 0.8, 0.97),
      st(1, 0.44, 0.68, 0.86, undefined, { key: true, far: true }),
    ],
  },
  saloon: {
    length: [4.4, 4.8],
    width: [1.78, 1.85],
    bars: 0.3,
    stations: [
      st(0, 0.44, 0.9, 0.9, undefined, { key: true, far: true }),
      st(0.05, SILL, 0.97, 0.97),
      st(0.2, SILL, 0.99, 1, undefined, { key: true }),
      st(0.34, SILL, 0.99, 1, { roof: 1.4, top: 0.8 }, { key: true, far: true }),
      st(0.58, SILL, 0.99, 1, { roof: 1.43, top: 0.8 }, { key: true, far: true }),
      st(0.71, SILL, 0.92, 1, undefined, { key: true, far: true }),
      st(0.93, 0.34, 0.78, 0.97),
      st(1, 0.44, 0.66, 0.86, undefined, { key: true, far: true }),
    ],
  },
  estate: {
    length: [4.5, 4.9],
    width: [1.78, 1.85],
    bars: 0.3,
    stations: [
      st(0, 0.44, 0.95, 0.9, undefined, { key: true }),
      st(0.04, SILL, 0.99, 0.97, { roof: 1.4, top: 0.8 }, { key: true, far: true }),
      st(0.6, SILL, 0.99, 1, { roof: 1.46, top: 0.8 }, { key: true, far: true }),
      st(0.72, SILL, 0.92, 1, undefined, { key: true, far: true }),
      st(0.93, 0.34, 0.78, 0.97),
      st(1, 0.44, 0.66, 0.86, undefined, { key: true, far: true }),
    ],
  },
  van: {
    length: [4.6, 5],
    width: [1.88, 1.95],
    bars: 0.2,
    stations: [
      st(0, 0.42, 1.05, 0.97, undefined, { key: true }),
      st(0.02, SILL, 1.08, 1, { roof: 1.86, top: 0.93 }, { key: true, far: true, blind: true }),
      st(0.64, SILL, 1.08, 1, { roof: 1.9, top: 0.93 }, { key: true, far: true }),
      st(0.8, SILL, 1.04, 1, undefined, { key: true, far: true }),
      st(0.95, 0.36, 0.92, 0.96),
      st(1, 0.44, 0.78, 0.88, undefined, { key: true, far: true }),
    ],
  },
  taxi: {
    length: [4.4, 4.7],
    width: [1.78, 1.84],
    bars: 0,
    stations: [
      st(0, 0.44, 0.92, 0.9, undefined, { key: true, far: true }),
      st(0.05, SILL, 0.98, 0.97),
      st(0.17, SILL, 1, 1, undefined, { key: true }),
      st(0.3, SILL, 1, 1, { roof: 1.44, top: 0.8 }, { key: true, far: true }),
      st(0.6, SILL, 1, 1, { roof: 1.46, top: 0.8 }, { key: true, far: true }),
      st(0.72, SILL, 0.93, 1, undefined, { key: true, far: true }),
      st(0.93, 0.34, 0.8, 0.97),
      st(1, 0.44, 0.68, 0.86, undefined, { key: true, far: true }),
    ],
  },
  pod: {
    length: [3.1, 3.5],
    width: [1.62, 1.7],
    bars: 1,
    glassRoof: true,
    stations: [
      st(0, 0.44, 0.8, 0.86, undefined, { key: true, far: true }),
      st(0.09, SILL, 0.9, 0.96, { roof: 1.3, top: 0.72 }, { key: true, far: true }),
      st(0.4, SILL, 0.93, 1, { roof: 1.5, top: 0.8 }, { key: true, far: true }),
      st(0.62, SILL, 0.92, 1, { roof: 1.42, top: 0.78 }),
      st(0.86, 0.33, 0.8, 0.98, undefined, { key: true, far: true }),
      st(1, 0.42, 0.62, 0.88, undefined, { key: true, far: true }),
    ],
  },
};

/** A top face steeper than this, rising into a cabin, is a windscreen or a rear window. */
const SCREEN_SLOPE = 0.3;
/** Higher than the belt by this much counts as a cabin. */
const CABIN = 0.02;

type Kind = 'body' | 'side' | 'top';

interface Ring {
  /** (y, z) points from the bottom on the right (y < 0), over the top, to the bottom on the left. */
  readonly points: readonly (readonly [number, number])[];
  /** What each edge from point i to i + 1 is. */
  readonly kinds: readonly Kind[];
}

/**
 * A city car, facing +x, centred on the origin at road level. Thousands are
 * drawn at once, so the shape is a handful of cross-sections lofted along
 * the car: a painted body that tapers to the nose and tail, a narrower
 * glasshouse with a raked windscreen, wheels showing under the sills, and
 * the lights that make it read from above at night, white in front and red
 * behind.
 */
export function car(seed: number, options: CarOptions = {}): AssetBuild {
  const random = new Random(seed);
  const type = options.type ?? pickType(random);
  const detail = options.detail ?? 'standard';
  const shape = SHAPES[type];
  const length = random.range(...shape.length);
  const half = random.range(...shape.width) / 2;
  const tall = random.range(0.97, 1.03);
  const color = options.paint ?? scale(random.pick(carPaints(type)), random.range(0.85, 1.15));
  const bar = random.chance(shape.bars);
  const head = light(HEADLIGHT, random.range(2.5, 3.5));
  const tail = light(TAILLIGHT, random.range(2, 3));

  // Far away there are no wheels, so the body comes down near the road instead of floating.
  const far = detail === 'low' || detail === 'lowest';
  const stations = shape.stations.map((s) => ({
    ...s,
    bottom: far ? s.bottom - SILL + FAR_SILL : s.bottom,
    roof: SILL + (s.roof - SILL) * (s.roof > s.belt ? tall : 1),
  }));
  const body: Paint = { color };
  const glass: Paint = { color: srgb(0x06080d) };
  const b = new AssetBuilder();
  const parts = {
    paint: new MeshData(),
    glass: new MeshData(),
    rubber: new MeshData(),
    glow: new MeshData(),
  };

  if (detail === 'lowest') {
    profileBody(parts, stations, length, half, body, glass, shape.glassRoof === true);
  } else {
    const used =
      detail === 'low'
        ? stations.filter((s) => s.key === true)
        : detail === 'high'
          ? chaikin(stations)
          : stations;
    loftBody(parts, used, length, half, detail, body, glass, shape.glassRoof === true);
    if (detail !== 'low') {
      wheels(parts.rubber, length, half, detail === 'high' ? 12 : 8);
    }
  }

  const front = stations.at(-1) ?? stations[0];
  const back = stations[0];
  if (front !== undefined && back !== undefined) {
    const lamps = detail === 'lowest' || detail === 'low' ? 'far' : 'near';
    const frontZ = lerp(front.bottom, front.belt, 0.55);
    const backZ = lerp(back.bottom, back.belt, 0.6);
    const frontW = front.body * half;
    const backW = back.body * half;
    const x = length / 2 + 0.01;
    const lampSet = (
      at: number,
      z: number,
      w: number,
      color: Vec3,
      role: number,
      facing: 1 | -1,
    ): void => {
      // A pair even at the lowest detail: one bar instead saves four
      // triangles but reads as another car when the detail level switches.
      if (bar) {
        lamp(parts.glow, at, 0, z, w * 2 - 0.2, 0.07, color, role, facing);
      } else {
        for (const side of [-1, 1]) {
          lamp(parts.glow, at, side * (w - 0.3), z, 0.32, 0.12, color, role, facing);
        }
      }
    };
    lampSet(x, frontZ, frontW, head, CarLamp.head, 1);
    lampSet(-x, backZ, backW, tail, CarLamp.tail, -1);
    if (lamps === 'near') {
      const off = light(INDICATOR, INDICATOR_OFF);
      for (const side of [-1, 1] as const) {
        // y > 0 is the car's left.
        const role = side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight;
        lamp(parts.glow, x + 0.005, side * (frontW - 0.08), frontZ, 0.12, 0.08, off, role, 1);
        lamp(parts.glow, -x - 0.005, side * (backW - 0.08), backZ, 0.12, 0.08, off, role, -1);
      }
      // Reversing lights: just under the tail lights, inboard.
      const reverse = light(REVERSE, REVERSE_OFF);
      for (const side of [-1, 1]) {
        lamp(
          parts.glow,
          -x - 0.008,
          side * (backW - 0.55),
          backZ - 0.13,
          0.2,
          0.07,
          reverse,
          CarLamp.reverse,
          -1,
        );
      }
    }
  }

  if (type === 'taxi') {
    const roofAt = stations.filter((s) => s.roof > s.belt + CABIN);
    const roofZ = Math.max(...roofAt.map((s) => s.roof));
    const mid = ((roofAt[0]?.t ?? 0.4) + (roofAt.at(-1)?.t ?? 0.6)) / 2;
    const sign = light(TAXI_SIGN, 3);
    taxiSign(parts.glow, (mid - 0.5) * length, roofZ, sign, detail);
  }

  for (const [name, mesh] of Object.entries(parts) as [MaterialName, MeshData][]) {
    if (mesh.vertexCount > 0) {
      b.add(name, mesh);
    }
  }
  return b.build();
}

function pickType(random: Random): CarType {
  const total = CAR_TYPES.reduce((sum, t) => sum + TYPE_WEIGHTS[t], 0);
  let roll = random.float() * total;
  for (const t of CAR_TYPES) {
    roll -= TYPE_WEIGHTS[t];
    if (roll < 0) {
      return t;
    }
  }
  return 'hatch';
}

/** One round of corner cutting along the car: rounder screens, bonnet and tail. */
function chaikin(stations: readonly Station[]): Station[] {
  const out: Station[] = [];
  const first = stations[0];
  if (first !== undefined) {
    out.push(first);
  }
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = stations[i];
    const c = stations[i + 1];
    if (a === undefined || c === undefined) {
      continue;
    }
    out.push(mixStation(a, c, 0.25), mixStation(a, c, 0.75));
  }
  const last = stations.at(-1);
  if (last !== undefined && stations.length > 1) {
    out.push(last);
  }
  return out;
}

function mixStation(a: Station, c: Station, k: number): Station {
  return {
    t: lerp(a.t, c.t, k),
    bottom: lerp(a.bottom, c.bottom, k),
    belt: lerp(a.belt, c.belt, k),
    roof: lerp(a.roof, c.roof, k),
    body: lerp(a.body, c.body, k),
    top: lerp(a.top, c.top, k),
    ...(a.blind === true ? { blind: true } : {}),
  };
}

/** The cross-section at a station; finer rings round the shoulders and the roof. */
function ring(s: Station, half: number, detail: CarDetail): Ring {
  const side = s.body * half;
  const low = side * 0.9;
  const belt = side * BELT_IN;
  const roof = s.top * half;
  const rise = s.belt - s.bottom;
  const right: [number, number][] = [];
  const kinds: Kind[] = [];
  if (detail === 'high') {
    right.push(
      [-low, s.bottom],
      [-side * 0.98, s.bottom + rise * 0.18],
      [-side, s.bottom + rise * 0.45],
      [-side * 0.985, s.bottom + rise * 0.8],
      [-belt, s.belt],
    );
    kinds.push('body', 'body', 'body', 'body');
    const cabin = s.roof - s.belt;
    // A rounded roof edge: in from the side, down from the top.
    const inset = Math.min(0.1, cabin * 0.4);
    right.push([-roof, s.roof - inset], [-(roof - inset * 0.8), s.roof]);
    kinds.push('side', 'top', 'top');
  } else if (detail === 'standard') {
    right.push([-low, s.bottom], [-side, s.bottom + rise * 0.45], [-belt, s.belt], [-roof, s.roof]);
    kinds.push('body', 'body', 'side', 'top');
  } else {
    right.push([-side, s.bottom], [-belt, s.belt], [-roof, s.roof]);
    kinds.push('body', 'side', 'top');
  }
  // Mirror to the left, mirroring the edge kinds round the top edge.
  const left = right.map(([y, z]) => [-y, z] as [number, number]).reverse();
  const points = [...right, ...left];
  const mirrored = kinds.slice(0, -1).reverse();
  return { points, kinds: [...kinds, ...mirrored] };
}

interface Parts {
  readonly paint: MeshData;
  readonly glass: MeshData;
  readonly rubber: MeshData;
  readonly glow: MeshData;
}

/** Lofts the rings station to station, painting each face body, glass or roof. */
function loftBody(
  parts: Parts,
  stations: readonly Station[],
  length: number,
  half: number,
  detail: CarDetail,
  body: Paint,
  glass: Paint,
  glassRoof: boolean,
): void {
  const rings = stations.map((s) => ring(s, half, detail));
  const xs = stations.map((s) => (s.t - 0.5) * length);
  const zMid = SILL + 0.35;
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = stations[i];
    const c = stations[i + 1];
    const ra = rings[i];
    const rc = rings[i + 1];
    const xa = xs[i] ?? 0;
    const xc = xs[i + 1] ?? 0;
    if (a === undefined || c === undefined || ra === undefined || rc === undefined) {
      continue;
    }
    const cabin = a.roof > a.belt + CABIN || c.roof > c.belt + CABIN;
    const slope = Math.abs(c.roof - a.roof) / Math.max(xc - xa, 1e-3);
    const screen = cabin && slope > SCREEN_SLOPE;
    const bothCabin = a.roof > a.belt + CABIN && c.roof > c.belt + CABIN;
    for (let e = 0; e < ra.kinds.length; e++) {
      const kind = ra.kinds[e];
      const p0 = ra.points[e];
      const p1 = ra.points[e + 1];
      const q0 = rc.points[e];
      const q1 = rc.points[e + 1];
      if (p0 === undefined || p1 === undefined || q0 === undefined || q1 === undefined) {
        continue;
      }
      let onGlass = false;
      if (kind === 'side') {
        onGlass = a.blind !== true;
      } else if (kind === 'top') {
        onGlass = screen || (glassRoof && bothCabin);
      }
      // Inside the body here: halfway up it (a fixed height is above a low bonnet's nose, flipping it).
      const centre: Vec3 = [
        (xa + xc) / 2,
        0,
        (a.bottom + c.bottom + Math.max(a.roof, a.belt) + Math.max(c.roof, c.belt)) / 4,
      ];
      face(
        onGlass ? parts.glass : parts.paint,
        [
          [xa, p0[0], p0[1]],
          [xa, p1[0], p1[1]],
          [xc, q1[0], q1[1]],
          [xc, q0[0], q0[1]],
        ],
        onGlass ? glass : body,
        centre,
      );
    }
  }
  // Close the tail and the nose.
  const ends: [number, number][] = [
    [0, -1],
    [stations.length - 1, 1],
  ];
  for (const [index, facing] of ends) {
    const r = rings[index];
    const x = xs[index] ?? 0;
    if (r !== undefined) {
      face(
        parts.paint,
        r.points.map(([y, z]) => [x, y, z] as Vec3),
        body,
        [x - facing, 0, zMid],
      );
    }
  }
}

/**
 * The 20-triangle car: the side profile through the far stations, pushed
 * straight across the car. No wheels.
 */
function profileBody(
  parts: Parts,
  stations: readonly Station[],
  length: number,
  half: number,
  body: Paint,
  glass: Paint,
  glassRoof: boolean,
): void {
  const far = stations.filter((s) => s.far === true);
  const first = far[0];
  const last = far.at(-1);
  if (first === undefined || last === undefined) {
    return;
  }
  // The profile from the bottom at the back, over the top, to the bottom at the front.
  const xOf = (s: Station): number =>
    s === first ? -length / 2 : s === last ? length / 2 : (s.t - 0.5) * length;
  const back = stations[0] ?? first;
  const front = stations.at(-1) ?? last;
  // One width all round, so each side is one flat polygon.
  const side = half * 0.95;
  const profile: { x: number; z: number; w: number }[] = [
    { x: -length / 2, z: back.bottom, w: side },
    ...far.map((s) => ({
      x: xOf(s),
      z: Math.max(s.roof, s.belt),
      w: side,
    })),
    { x: length / 2, z: front.bottom, w: side },
  ];
  const zMid = SILL + 0.35;
  for (let i = 0; i + 1 < profile.length; i++) {
    const p = profile[i];
    const q = profile[i + 1];
    if (p === undefined || q === undefined) {
      continue;
    }
    const top = i > 0 && i + 1 < profile.length - 1;
    const slope = Math.abs(q.z - p.z) / Math.max(q.x - p.x, 1e-3);
    const fs = far[i - 1];
    const fe = far[i];
    const cabin =
      fs !== undefined &&
      fe !== undefined &&
      (fs.roof > fs.belt + CABIN || fe.roof > fe.belt + CABIN);
    const bothCabin =
      fs !== undefined &&
      fe !== undefined &&
      fs.roof > fs.belt + CABIN &&
      fe.roof > fe.belt + CABIN;
    const onGlass = top && cabin && (slope > SCREEN_SLOPE || (glassRoof && bothCabin));
    face(
      onGlass ? parts.glass : parts.paint,
      [
        [p.x, -p.w, p.z],
        [q.x, -q.w, q.z],
        [q.x, q.w, q.z],
        [p.x, p.w, p.z],
      ],
      onGlass ? glass : body,
      [(p.x + q.x) / 2, 0, zMid],
    );
  }
  // The 2 sides, triangulated as flat profiles.
  const contour = profile.map((p) => new Vector2(p.x, p.z));
  for (const sign of [-1, 1]) {
    for (const triangle of ShapeUtils.triangulateShape(contour, [])) {
      const pts = triangle.map((k) => {
        const p = profile[k] ?? { x: 0, z: 0, w: 0 };
        return [p.x, sign * p.w, p.z] as Vec3;
      });
      face(parts.paint, pts, body, [0, 0, zMid]);
    }
  }
}

/** Four wheels, n-sided, showing below the sills. Only the outer face and the tread. */
function wheels(mesh: MeshData, length: number, half: number, n: number): void {
  const tyre: Paint = { color: srgb(0x0b0b0d) };
  const hub: Paint = { color: srgb(0x2a2c30) };
  for (const x of [-length * 0.31, length * 0.31]) {
    for (const side of [-1, 1]) {
      const outer = side * (half - 0.04);
      const inner = side * (half - 0.26);
      const around = Array.from({ length: n }, (_, i) => {
        const a = ((i + 0.5) / n) * Math.PI * 2;
        return [x + Math.cos(a) * WHEEL_R, WHEEL_R + Math.sin(a) * WHEEL_R] as const;
      });
      for (let i = 0; i < n; i++) {
        const p = around[i] ?? [0, 0];
        const q = around[(i + 1) % n] ?? [0, 0];
        face(
          mesh,
          [
            [p[0], inner, p[1]],
            [q[0], inner, q[1]],
            [q[0], outer, q[1]],
            [p[0], outer, p[1]],
          ],
          tyre,
          [x, outer * 0.5, WHEEL_R],
        );
      }
      face(
        mesh,
        around.map(([px, pz]) => [px, outer, pz] as Vec3),
        n > 8 ? hub : tyre,
        [x, 0, WHEEL_R],
      );
    }
  }
}

/** A flat lamp facing ±x, w wide (y) and h high, centred on (x, y, z). */
function lamp(
  mesh: MeshData,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  color: Vec3,
  role: number,
  facing: 1 | -1,
): void {
  const paint: Paint = { color, facade: [role, 0, 0, 0] };
  face(
    mesh,
    [
      [x, y - w / 2, z - h / 2],
      [x, y + w / 2, z - h / 2],
      [x, y + w / 2, z + h / 2],
      [x, y - w / 2, z + h / 2],
    ],
    paint,
    [x - facing, y, z],
  );
}

/** The lit sign on a taxi's roof: a little box near, a lit square far away. */
function taxiSign(mesh: MeshData, x: number, roof: number, color: Vec3, detail: CarDetail): void {
  const paint: Paint = { color };
  const w = 0.22;
  const d = 0.55;
  const h = detail === 'high' || detail === 'standard' ? 0.16 : 0.04;
  const z0 = roof - 0.01;
  const z1 = roof + h;
  const centre: Vec3 = [x, 0, roof];
  const c = (sx: number, sy: number, z: number): Vec3 => [x + sx * w, sy * (d / 2), z];
  face(mesh, [c(-1, -1, z1), c(1, -1, z1), c(1, 1, z1), c(-1, 1, z1)], paint, [x, 0, roof - 1]);
  if (h > 0.1) {
    for (const [a, bb] of [
      [c(-1, -1, 0), c(1, -1, 0)],
      [c(1, -1, 0), c(1, 1, 0)],
      [c(1, 1, 0), c(-1, 1, 0)],
      [c(-1, 1, 0), c(-1, -1, 0)],
    ] as const) {
      face(
        mesh,
        [
          [a[0], a[1], z0],
          [bb[0], bb[1], z0],
          [bb[0], bb[1], z1],
          [a[0], a[1], z1],
        ],
        paint,
        centre,
      );
    }
  }
}

/**
 * A convex polygon as a fan of triangles facing away from `centre`. Drops
 * triangles with no area, which the loft makes where a cabin begins.
 */
function face(mesh: MeshData, pts: readonly Vec3[], paint: Paint, centre: Vec3): void {
  const unique = pts.filter((p, i) => {
    const prev = pts[(i + pts.length - 1) % pts.length] ?? p;
    return dist2(p, prev) > 1e-8;
  });
  const a = unique[0];
  if (a === undefined) {
    return;
  }
  for (let i = 1; i + 1 < unique.length; i++) {
    let b = unique[i];
    let c = unique[i + 1];
    if (b === undefined || c === undefined) {
      continue;
    }
    const n = faceNormal(a, b, c);
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (area < 1e-6) {
      continue;
    }
    const mx = (a[0] + b[0] + c[0]) / 3 - centre[0];
    const my = (a[1] + b[1] + c[1]) / 3 - centre[1];
    const mz = (a[2] + b[2] + c[2]) / 3 - centre[2];
    if (n[0] * mx + n[1] * my + n[2] * mz < 0) {
      [b, c] = [c, b];
    }
    const uv = (p: Vec3): [number, number] => [p[0] + p[1], p[2]];
    mesh.tri(a, b, c, paint, [uv(a), uv(b), uv(c)]);
  }
}

function dist2(a: Vec3, b: Vec3): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
