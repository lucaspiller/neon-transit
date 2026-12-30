import { AssetBuilder, place } from '../kit/build.ts';
import type { MaterialName } from '../kit/build.ts';
import { ShapeUtils, Vector2 } from 'three';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { solidTube } from './vehicle-tube.ts';

/**
 * Frame, axles and cab. Every field is optional; leaving them all out gives
 * the 6x4 rigid every refuse and recovery truck is built on.
 */
export interface TruckOptions {
  /** Rear end of the frame, x in metres (default -4.5). */
  readonly frameRear?: number;
  /** Rear axle x positions (default [-3.1, -1.65]). */
  readonly rearAxles?: readonly number[];
  /**
   * Steered axles behind the cab's own at x 3.3 (default none). Keep x at
   * 1.45 or less so the wheel clears the cab; their mudguards are the body's.
   */
  readonly steeredAxles?: readonly number[];
  /**
   * Tractor unit: a fifth wheel centred at this x, with a catwalk, side
   * fairings, rear mudguards and tail lamps on the end of the frame.
   */
  readonly fifthWheel?: number;
  /** 'crew' adds a second row of doors and windows, 1.2 m longer at the back. */
  readonly cab?: 'day' | 'crew';
}

/** Layouts the trucks are expected to use; any other numbers work too. */
export const TRUCK_LAYOUTS = {
  rigid6x4: {},
  rigid8x4: { steeredAxles: [1.45], rearAxles: [-3.3, -1.95] },
  tractor4x2: { frameRear: -1.75, rearAxles: [-0.5], fifthWheel: -0.25 },
  tractor6x2: { frameRear: -2.65, rearAxles: [-0.4, -1.75], fifthWheel: -0.95 },
  crew4x2: { cab: 'crew', rearAxles: [-1.5] },
} as const satisfies Record<string, TruckOptions>;

/** Where bodies and trailers meet the truck. */
export interface TruckMount {
  /** Top of the frame rails, where a rear body sits. */
  readonly frameTop: number;
  /** Back of the cab; a rear body runs from frameRear to cabBack - 0.1. */
  readonly cabBack: number;
  readonly frameRear: number;
  /** Every axle's x, front first. Wheels are 0.54 m in radius, outer face at |y| 1.23. */
  readonly axles: readonly number[];
  /** Kingpin centre and the plate's top, for a trailer. */
  readonly fifthWheel?: readonly [x: number, z: number];
}

export const TRUCK_FRAME_TOP = 1.15;
const FIFTH_WHEEL_TOP = 1.3;
const CREW_LENGTH = 1.2;

export function truckMount(options: TruckOptions = {}): TruckMount {
  const l = layout(options);
  return {
    frameTop: TRUCK_FRAME_TOP,
    cabBack: l.cabBack,
    frameRear: l.frameRear,
    axles: [...l.front, ...l.rear].sort((a, c) => c - a),
    ...(l.fifthWheel === undefined ? {} : { fifthWheel: [l.fifthWheel, FIFTH_WHEEL_TOP] as const }),
  };
}

interface Layout {
  readonly frameRear: number;
  readonly rear: readonly number[];
  /** The cab's axle first, then any extra steered ones. */
  readonly front: readonly number[];
  readonly cabBack: number;
  readonly crew: boolean;
  readonly fifthWheel: number | undefined;
}

function layout(o: TruckOptions): Layout {
  const crew = o.cab === 'crew';
  return {
    frameRear: o.frameRear ?? -4.5,
    rear: o.rearAxles ?? [-3.1, -1.65],
    front: [3.3, ...(o.steeredAxles ?? [])],
    cabBack: crew ? 2 - CREW_LENGTH : 2,
    crew,
    fifthWheel: o.fifthWheel,
  };
}

/**
 * How far forward-mounted chassis gear from x start to end must move back
 * to clear the cab and the steered wheels, or undefined when it no longer
 * fits ahead of the rear wheels (and on tractors, behind their fairings).
 */
function chassisShift(l: Layout, start: number, end: number): number | undefined {
  if (l.fifthWheel !== undefined) return undefined;
  const shift = Math.min(0, Math.min(...l.front) - 0.62 - end, l.cabBack - 2);
  return start + shift >= Math.max(...l.rear) + 0.59 ? shift : undefined;
}

/** A 9 m cab-over and rolling frame. The caller adds the rear body. */
export function truck(
  detail: CarDetail | 'ultra',
  hex: number,
  seed: number,
  options: TruckOptions = {},
): AssetBuilder {
  const l = layout(options);
  if (detail === 'ultra') return truckUltra(hex, seed, l);
  const back = l.cabBack;
  const tank = chassisShift(l, -0.18, 1.05);
  const b = new AssetBuilder();
  const parts = new Map<MaterialName, MeshData>();
  const mesh = (name: MaterialName): MeshData => {
    let m = parts.get(name);
    if (m === undefined) {
      m = new MeshData();
      parts.set(name, m);
    }
    return m;
  };
  const random = new Random(seed);
  const base = srgb(hex);
  const body: Paint = {
    color: [
      base[0] * random.range(0.78, 1.16),
      base[1] * random.range(0.78, 1.16),
      base[2] * random.range(0.78, 1.16),
    ],
  };
  const dark: Paint = { color: srgb(0x202c30) };
  const rubber: Paint = { color: srgb(0x101619) };
  const metal: Paint = { color: srgb(0x768789) };
  const pale: Paint = { color: srgb(0xc9c9b8) };
  const glass: Paint = { color: srgb(0x395c6d) };
  const amber: Paint = { color: light(0xff9d25, 1.2) };
  const head: Paint = { color: light(0xe4efff, 2), facade: [CarLamp.head, 0, 0, 0] };
  const cyan: Paint = { color: light(0x87d9ef, 1.4) };
  const high = detail === 'high';
  const near = high || detail === 'standard';
  const lowest = detail === 'lowest';
  const quad = (name: MaterialName, p: readonly [Vec3, Vec3, Vec3, Vec3], paint: Paint): void => {
    mesh(name).quad(...p, paint);
  };
  const sideQuad = (
    name: MaterialName,
    side: number,
    p: readonly [Vec3, Vec3, Vec3, Vec3],
    paint: Paint,
  ): void => {
    quad(name, side < 0 ? p : [p[1], p[0], p[3], p[2]], paint);
  };
  const tri = (name: MaterialName, a: Vec3, c: Vec3, d: Vec3, paint: Paint): void => {
    mesh(name).tri(a, c, d, paint, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  };
  // Five exposed panels: a tapered, raked cab. The ivory top is its roof,
  // not another closed box sitting on top of it.
  for (const side of [-1, 1]) {
    if (lowest) {
      sideQuad(
        'paint',
        side,
        [
          [back, side * 1.2, 0.65],
          [4.48, side * 1.2, 0.65],
          [4.22, side * 1.12, 2.85],
          [back + 0.08, side * 1.12, 2.85],
        ],
        body,
      );
    } else {
      sideQuad(
        'paint',
        side,
        [
          [back, side * 1.2, 0.65],
          [4.48, side * 1.2, 0.65],
          [4.48, side * 1.2, 1.68],
          [back, side * 1.2, 1.68],
        ],
        body,
      );
      sideQuad(
        'paint',
        side,
        [
          [back, side * 1.2, 1.68],
          [4.48, side * 1.2, 1.68],
          [4.22, side * 1.12, 2.85],
          [back + 0.08, side * 1.12, 2.85],
        ],
        body,
      );
    }
    // The full-length outboard frame meets both the body and the tyres.
    sideQuad(
      'metal',
      side,
      [
        [l.frameRear, side * 0.96, 0.7],
        [2.08, side * 0.96, 0.7],
        [2.08, side * 0.96, 1.15],
        [l.frameRear, side * 0.96, 1.15],
      ],
      dark,
    );
  }
  if (lowest) {
    quad(
      'paint',
      [
        [4.48, -1.2, 0.65],
        [4.48, 1.2, 0.65],
        [4.22, 1.12, 2.85],
        [4.22, -1.12, 2.85],
      ],
      body,
    );
  } else {
    quad(
      'paint',
      [
        [4.48, -1.2, 0.65],
        [4.48, 1.2, 0.65],
        [4.48, 1.2, 1.68],
        [4.48, -1.2, 1.68],
      ],
      body,
    );
    quad(
      'paint',
      [
        [4.48, -1.2, 1.68],
        [4.48, 1.2, 1.68],
        [4.22, 1.12, 2.85],
        [4.22, -1.12, 2.85],
      ],
      body,
    );
  }
  quad(
    'paint',
    [
      [back + 0.08, -1.12, 2.85],
      [4.22, -1.12, 2.85],
      [4.22, 1.12, 2.85],
      [back + 0.08, 1.12, 2.85],
    ],
    pale,
  );
  // Close the cab back: it remains visible above short recovery beds.
  quad(
    'paint',
    [
      [back, 1.2, 0.65],
      [back, -1.2, 0.65],
      [back + 0.08, -1.12, 2.85],
      [back + 0.08, 1.12, 2.85],
    ],
    body,
  );
  if (near) {
    // Underside of the steel frame keeps it substantial in low-angle views.
    quad(
      'metal',
      [
        [l.frameRear, 0.96, 0.7],
        [2.08, 0.96, 0.7],
        [2.08, -0.96, 0.7],
        [l.frameRear, -0.96, 0.7],
      ],
      dark,
    );
  }
  // Glass and the split are visible even on the smallest silhouette.
  quad(
    'glass',
    [
      [4.465, -1.02, 1.76],
      [4.465, 1.02, 1.76],
      [4.27, 0.98, 2.64],
      [4.27, -0.98, 2.64],
    ],
    glass,
  );
  for (const side of [-1, 1]) {
    sideQuad(
      'glass',
      side,
      [
        [2.2, side * 1.205, 1.76],
        [4.3, side * 1.205, 1.76],
        [4.1, side * 1.145, 2.65],
        [2.2, side * 1.145, 2.65],
      ],
      glass,
    );
    if (l.crew)
      sideQuad(
        'glass',
        side,
        [
          [back + 0.2, side * 1.205, 1.76],
          [2.06, side * 1.205, 1.76],
          [2.06, side * 1.145, 2.65],
          [back + 0.28, side * 1.145, 2.65],
        ],
        glass,
      );
  }
  // Windshield divider, grille and lights are flat graphic inlays.
  if (near) {
    quad(
      'rubber',
      [
        [4.47, -0.03, 1.76],
        [4.47, 0.03, 1.76],
        [4.275, 0.03, 2.64],
        [4.275, -0.03, 2.64],
      ],
      dark,
    );
  }
  if (near) {
    quad(
      'rubber',
      [
        [4.485, -0.76, 1.03],
        [4.485, 0.76, 1.03],
        [4.485, 0.76, 1.49],
        [4.485, -0.76, 1.49],
      ],
      dark,
    );
  }
  for (const side of [-1, 1]) {
    const a: Vec3 = [2.51, side * 0.85 - 0.12, 2.88];
    const c: Vec3 = [2.79, side * 0.85 - 0.12, 2.88];
    const d: Vec3 = [2.79, side * 0.85 + 0.12, 2.88];
    const e: Vec3 = [2.51, side * 0.85 + 0.12, 2.88];
    if (near) quad('glow', [a, c, d, e], amber);
    else tri('glow', a, c, d, amber);
  }
  quad(
    'glow',
    [
      [4.49, -1.08, 0.8],
      [4.49, 1.08, 0.8],
      [4.49, 1.08, 0.9],
      [4.49, -1.08, 0.9],
    ],
    head,
  );
  if (near) {
    // Sculpted dark front wheel-arch lip, on the cab skin behind the tyre.
    for (const side of [-1, 1]) {
      const segments = high ? 8 : 4;
      for (let i = 0; i < segments; i++) {
        const a = (i * Math.PI) / segments;
        const c = ((i + 1) * Math.PI) / segments;
        const p = (r: number, angle: number): Vec3 => [
          3.3 + Math.cos(angle) * r,
          side * 1.21,
          0.54 + Math.sin(angle) * r,
        ];
        sideQuad('rubber', side, [p(0.52, a), p(0.65, a), p(0.65, c), p(0.52, c)], dark);
      }
    }
  }
  // Wheels: only outside faces and, near the camera, the visible tread.
  for (const x of [...l.rear, ...l.front]) {
    for (const side of [-1, 1]) {
      const count = lowest ? 3 : near ? (high ? 8 : 6) : 6;
      const point = (r: number, i: number, y: number): Vec3 => {
        if (lowest) {
          return [x + (i === 0 ? 0 : i === 1 ? -0.48 : 0.48), side * y, i === 0 ? 1.08 : 0];
        }
        const angle = -Math.PI / 2 + (i * Math.PI * 2) / count;
        return [x + Math.cos(angle) * r, side * y, 0.54 + Math.sin(angle) * r];
      };
      const wheel = Array.from({ length: count }, (_, i) => point(0.54, i, 1.23));
      for (let i = 1; i < count - 1; i++) {
        const a = wheel[0] ?? [x, side * 1.23, 0.54];
        const c = wheel[i] ?? a;
        const d = wheel[i + 1] ?? a;
        if (side < 0) tri('rubber', a, c, d, rubber);
        else tri('rubber', a, d, c, rubber);
      }
      if (near) {
        for (let i = 0; i < count; i++) {
          const j = (i + 1) % count;
          const p: [Vec3, Vec3, Vec3, Vec3] = [
            point(0.54, i, 0.94),
            point(0.54, j, 0.94),
            point(0.54, j, 1.23),
            point(0.54, i, 1.23),
          ];
          quad('rubber', side < 0 ? p : [p[1], p[0], p[3], p[2]], rubber);
        }
        const hub = Array.from({ length: count }, (_, i) => point(0.26, i, 1.235));
        for (let i = 1; i < count - 1; i++) {
          const a = hub[0] ?? [x, side * 1.235, 0.54];
          const c = hub[i] ?? a;
          const d = hub[i + 1] ?? a;
          if (side < 0) tri('metal', a, c, d, metal);
          else tri('metal', a, d, c, metal);
        }
        if (high) {
          // Four bolt marks and a dark axle cap, drawn on the rim face.
          const hubPoint = (dx: number, dz: number): Vec3 => [x + dx, side * 1.24, 0.54 + dz];
          for (let bolt = 0; bolt < 4; bolt++) {
            const a = (bolt * Math.PI) / 2;
            const cx = Math.cos(a) * 0.17;
            const cz = Math.sin(a) * 0.17;
            const p = hubPoint(cx - 0.025, cz - 0.02);
            const q = hubPoint(cx + 0.025, cz - 0.02);
            const r = hubPoint(cx, cz + 0.025);
            if (side < 0) tri('metal', p, q, r, pale);
            else tri('metal', p, r, q, pale);
          }
          sideQuad(
            'rubber',
            side,
            [
              hubPoint(-0.06, -0.06),
              hubPoint(0.06, -0.06),
              hubPoint(0.06, 0.06),
              hubPoint(-0.06, 0.06),
            ],
            dark,
          );
        }
      }
    }
  }
  if (near) {
    // Pale belt and broad bumper separate the cab's graphic masses.
    for (const side of [-1, 1]) {
      sideQuad(
        'paint',
        side,
        [
          [back + 0.1, side * 1.205, 1.52],
          [4.4, side * 1.205, 1.52],
          [4.4, side * 1.205, 1.61],
          [back + 0.1, side * 1.205, 1.61],
        ],
        pale,
      );
      // Tank silhouette meets the outboard girder; straps make its mounting legible.
      if (tank !== undefined) {
        sideQuad(
          'metal',
          side,
          [
            [-0.18 + tank, side * 1.04, 0.25],
            [1.05 + tank, side * 1.04, 0.25],
            [1.05 + tank, side * 1.04, 0.79],
            [-0.18 + tank, side * 1.04, 0.79],
          ],
          metal,
        );
        for (const x of [0.02 + tank, 0.83 + tank]) {
          sideQuad(
            'rubber',
            side,
            [
              [x, side * 1.045, 0.25],
              [x + 0.07, side * 1.045, 0.25],
              [x + 0.07, side * 1.045, 1.1],
              [x, side * 1.045, 1.1],
            ],
            dark,
          );
        }
      }
      // Horizontal metal bracket connects the projecting mirror to the door.
      quad(
        'metal',
        [
          [3.97, side * 1.16, 2.04],
          [4.06, side * 1.16, 2.04],
          [4.06, side * 1.5, 2.04],
          [3.97, side * 1.5, 2.04],
        ],
        metal,
      );
      // The mirrors stand out on a single graphic bracket.
      sideQuad(
        'rubber',
        side,
        [
          [3.92, side * 1.5, 1.84],
          [4.15, side * 1.5, 1.84],
          [4.15, side * 1.5, 2.14],
          [3.92, side * 1.5, 2.14],
        ],
        dark,
      );
    }
    quad(
      'metal',
      [
        [4.49, -1.12, 0.58],
        [4.49, 1.12, 0.58],
        [4.49, 1.12, 0.72],
        [4.49, -1.12, 0.72],
      ],
      metal,
    );
    for (const z of [1.12, 1.22, 1.32, 1.42]) {
      quad(
        'metal',
        [
          [4.49, -0.69, z],
          [4.49, 0.69, z],
          [4.49, 0.69, z + 0.018],
          [4.49, -0.69, z + 0.018],
        ],
        metal,
      );
    }
    quad(
      'paint',
      [
        [4.495, -0.12, 1.21],
        [4.495, 0.12, 1.21],
        [4.495, 0.12, 1.31],
        [4.495, -0.12, 1.31],
      ],
      pale,
    );
    // Dark visor with a restrained amber digital board.
    quad(
      'rubber',
      [
        [4.255, -1.08, 2.72],
        [4.255, 1.08, 2.72],
        [4.235, 1.08, 2.81],
        [4.235, -1.08, 2.81],
      ],
      dark,
    );
    quad(
      'glow',
      [
        [4.259, -0.31, 2.74],
        [4.259, 0.31, 2.74],
        [4.249, 0.31, 2.78],
        [4.249, -0.31, 2.78],
      ],
      amber,
    );
  }
  if (high) {
    // Extra machining and old round lamps over the light strip, without boxes.
    // Angled wiper blades and the glint stay on the raked glass plane.
    for (const side of [-1, 1]) {
      quad(
        'rubber',
        [
          [4.449, side * 0.72, 1.85],
          [4.449, side * 0.76, 1.85],
          [4.409, side * 0.31, 2.03],
          [4.409, side * 0.27, 2.03],
        ],
        dark,
      );
      quad(
        'metal',
        [
          [4.34, side * 0.81, 2.33],
          [4.34, side * 0.84, 2.33],
          [4.295, side * 0.71, 2.53],
          [4.295, side * 0.68, 2.53],
        ],
        metal,
      );
    }
    for (const side of [-1, 1]) {
      for (const y of [side * 0.84, side * 1.04]) {
        const x = 4.494;
        const z = 0.98;
        const r = 0.085;
        const centre: Vec3 = [x, y, z];
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          const c = ((i + 1) * Math.PI) / 4;
          tri(
            'glow',
            centre,
            [x, y + Math.cos(a) * r, z + Math.sin(a) * r],
            [x, y + Math.cos(c) * r, z + Math.sin(c) * r],
            head,
          );
        }
      }
      sideQuad(
        'metal',
        side,
        [
          [2.25, side * 1.22, 0.56],
          [2.65, side * 1.22, 0.56],
          [2.65, side * 1.22, 0.65],
          [2.25, side * 1.22, 0.65],
        ],
        metal,
      );
      if (l.crew)
        sideQuad(
          'metal',
          side,
          [
            [back + 0.3, side * 1.22, 0.56],
            [back + 0.7, side * 1.22, 0.56],
            [back + 0.7, side * 1.22, 0.65],
            [back + 0.3, side * 1.22, 0.65],
          ],
          metal,
        );
      // Subtle cool work marker, and a glint across the windshield.
      sideQuad(
        'glow',
        side,
        [
          [back + 0.12, side * 1.21, 1.14],
          [back + 0.3, side * 1.21, 1.14],
          [back + 0.3, side * 1.21, 1.18],
          [back + 0.12, side * 1.21, 1.18],
        ],
        cyan,
      );
    }
  }
  if (l.fifthWheel !== undefined && !lowest)
    tractorParts(mesh('paint'), mesh('metal'), mesh('rubber'), mesh('glow'), body, l, detail);
  for (const [name, m] of parts) b.add(name, m);
  return b;
}

/**
 * Close-up tier: a sculpted, raked cab-over with wrapped glazing, a roof
 * fairing and visor, real wheels in lined arches, and an open chassis with
 * its rails, springs, tank and battery box.
 */
function truckUltra(hex: number, seed: number, l: Layout): AssetBuilder {
  const back = l.cabBack;
  const random = new Random(seed);
  const base = srgb(hex);
  const body: Paint = {
    color: [
      base[0] * random.range(0.78, 1.16),
      base[1] * random.range(0.78, 1.16),
      base[2] * random.range(0.78, 1.16),
    ],
  };
  const tone = (h: number): Paint => ({ color: srgb(h) });
  const pale = tone(0xd6d0bb);
  const dark = tone(0x1b2326);
  const trim = tone(0x2e373b);
  const steel = tone(0x56646a);
  const chrome = tone(0xc2cdcc);
  // Painted, not chrome: a big flat chrome plate reflects the street as a glowing slab at night.
  const tankPaint = tone(0x6a777c);
  const glassPaint = tone(0x3d6474);
  const head: Paint = { color: light(0xe4efff, 2), facade: [CarLamp.head, 0, 0, 0] };
  const amber: Paint = { color: light(0xff9d25, 1.2) };
  const cyan: Paint = { color: light(0x87d9ef, 1.4) };
  const indicator = (side: number): Paint => ({
    color: light(0xff9d25, 1.2),
    facade: [side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight, 0, 0, 0],
  });
  const paint = new MeshData();
  const metal = new MeshData();
  const glass = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const sides = [-1, 1] as const;
  const inside: Vec3 = [3.2, 0, 1.6];

  // The cab is lofted through horizontal rounded-rectangle sections: upright
  // to the belt, raked above it, then rolled into the ivory roof.
  const stations: readonly (readonly [number, number, number, number, number])[] = (
    [
      // z, front x, half width, front corner radius, back x
      [0.62, 4.44, 1.22, 0.16, 2.0],
      [1.52, 4.44, 1.22, 0.16, 2.0],
      [1.61, 4.44, 1.22, 0.16, 2.0],
      [1.68, 4.44, 1.22, 0.16, 2.0],
      [2.7, 4.22, 1.15, 0.24, 2.02],
      [2.84, 4.15, 1.11, 0.24, 2.03],
      [2.91, 4.07, 1.05, 0.23, 2.07],
      [2.945, 3.95, 0.95, 0.2, 2.14],
    ] as const
  ).map(([z, f, w, r, xb]) => [z, f, w, r, xb + back - 2]);
  const at = (z: number): readonly [number, number, number, number, number] => {
    for (let i = 0; i + 1 < stations.length; i++) {
      const a = stations[i],
        c = stations[i + 1];
      if (a === undefined || c === undefined || z > c[0]) continue;
      const t = (z - a[0]) / (c[0] - a[0] || 1);
      return [
        z,
        a[1] + (c[1] - a[1]) * t,
        a[2] + (c[2] - a[2]) * t,
        a[3] + (c[3] - a[3]) * t,
        a[4] + (c[4] - a[4]) * t,
      ];
    }
    return stations[stations.length - 1] ?? [z, 4.4, 1.2, 0.2, 2];
  };
  const ring = (z: number, out = 0): Vec3[] => {
    const [, f, w, rf, xb] = at(z);
    return roundedPlan(f, w, rf, xb, z, out);
  };
  const edgeX = (z: number): number => at(z)[1] - at(z)[3];
  const sideAt = (z: number, side: number, x: number, out = 0): Vec3 => [
    x,
    side * (at(z)[2] + out),
    z,
  ];
  const frontAt = (z: number, y: number, out = 0): Vec3 => [at(z)[1] + out, y, z];
  const all = Array.from({ length: 16 }, (_, j) => j);
  const lower = all.filter((j) => j !== 4 && j !== 10);
  const front = [11, 12, 13, 14, 15, 0, 1, 2, 3];
  const shellStart = paint.vertexCount;
  const levels = stations.map(([z]) => z);
  for (let i = 0; i + 1 < levels.length; i++) {
    band(
      paint,
      ring(levels[i] ?? 0),
      ring(levels[i + 1] ?? 0),
      i === 1 || i >= 5 ? pale : body,
      i < 3 ? lower : all,
      inside,
    );
  }
  poly(paint, ring(2.945), pale, [3.2, 0, 0]);
  // Flat side panels below the belt, cut around the front wheel.
  const a0 = Math.asin(0.08 / 0.64);
  const profile: [number, number][] = [[back + 0.08, 0.62]];
  for (let k = 0; k <= 10; k++) {
    const angle = Math.PI - a0 - ((Math.PI - 2 * a0) * k) / 10;
    profile.push([3.3 + 0.64 * Math.cos(angle), 0.54 + 0.64 * Math.sin(angle)]);
  }
  profile.push([4.28, 0.62], [4.28, 1.68], [back + 0.08, 1.68]);
  const tris = ShapeUtils.triangulateShape(
    profile.map(([x, z]) => new Vector2(x, z)),
    [],
  );
  for (const side of sides)
    for (const t of tris)
      poly(
        paint,
        t.map((i): Vec3 => {
          const [x, z] = profile[i] ?? [0, 0];
          return [x, side * 1.22, z];
        }),
        body,
        [3.2, 0, 1],
      );
  smoothSurface(paint, shellStart, paint.vertexCount);

  if (!l.crew) {
    // Roof fairing: a swept, crowned hood over the sleeper end of the roof.
    const fairing = (
      [
        [3.8, 0.84, 2.975],
        [3.45, 0.9, 3.01],
        [2.95, 0.92, 3.04],
        [2.3, 0.92, 3.05],
        [2.18, 0.88, 3.02],
      ] as const
    ).map(([x, w, h]): Vec3[] => [
      [x, -w, 2.94],
      [x, -w * 0.97, h - 0.03],
      [x, -w * 0.82, h],
      [x, w * 0.82, h],
      [x, w * 0.97, h - 0.03],
      [x, w, 2.94],
    ]);
    const fairingStart = paint.vertexCount;
    for (let i = 0; i + 1 < fairing.length; i++)
      band(paint, fairing[i] ?? [], fairing[i + 1] ?? [], pale, [0, 1, 2, 3, 4], [3, 0, 2.9]);
    smoothSurface(paint, fairingStart, paint.vertexCount);
    poly(paint, fairing[0] ?? [], pale, [3, 0, 2.97]);
    poly(paint, fairing[fairing.length - 1] ?? [], pale, [3.5, 0, 2.97]);
  }
  // Retrofitted sensor pod with a cyan lens on the fairing nose.
  box(rubber, [3.68, 3.86], [-0.16, 0.16], [2.95, 3.025], dark);
  poly(
    glow,
    [
      [3.863, -0.12, 2.97],
      [3.863, 0.12, 2.97],
      [3.863, 0.12, 3.0],
      [3.863, -0.12, 3.0],
    ],
    cyan,
    [3, 0, 2.98],
  );

  // Pale belt and the glazing: a wrapped windscreen and door glass, each set
  // in a dark seal.
  for (const side of sides)
    poly(
      paint,
      [
        [back + 0.08, side * 1.223, 1.52],
        [4.28, side * 1.223, 1.52],
        [4.28, side * 1.223, 1.61],
        [back + 0.08, side * 1.223, 1.61],
      ],
      pale,
      inside,
    );
  band(rubber, ring(1.75, 0.006), ring(2.65, 0.006), dark, front, inside);
  band(glass, ring(1.8, 0.012), ring(2.6, 0.012), glassPaint, front, inside);
  for (const side of sides) {
    const seal = (z: number, d: number): Vec3 => sideAt(z, side, edgeX(z) - d, 0.006);
    poly(rubber, [seal(1.75, 0.05), seal(1.75, 0), seal(2.65, 0), seal(2.65, 0.05)], dark, inside);
    poly(
      rubber,
      [
        sideAt(1.76, side, 2.86, 0.006),
        sideAt(1.76, side, edgeX(1.76) - 0.08, 0.006),
        sideAt(2.64, side, edgeX(2.64) - 0.08, 0.006),
        sideAt(2.64, side, 2.86, 0.006),
      ],
      dark,
      inside,
    );
    poly(
      glass,
      [
        sideAt(1.8, side, 2.9, 0.012),
        sideAt(1.8, side, edgeX(1.8) - 0.12, 0.012),
        sideAt(2.6, side, edgeX(2.6) - 0.12, 0.012),
        sideAt(2.6, side, 2.9, 0.012),
      ],
      glassPaint,
      inside,
    );
    // Door shut lines and handle.
    const seams: [number, number, number, number][] = [
      [2.8, 2.812, 1.34, 1.68],
      [2.8, 2.812, 1.68, 2.66],
      [4.229, 4.241, 1.34, 1.68],
      [l.crew ? back + 0.16 : 2.8, 4.241, 1.34, 1.352],
      ...(l.crew
        ? [[back + 0.16, back + 0.172, 1.34, 2.66] as [number, number, number, number]]
        : []),
    ];
    for (const [x0, x1, z0, z1] of seams)
      poly(
        rubber,
        [
          sideAt(z0, side, x0, 0.004),
          sideAt(z0, side, x1, 0.004),
          sideAt(z1, side, x1, 0.004),
          sideAt(z1, side, x0, 0.004),
        ],
        dark,
        inside,
      );
    poly(
      rubber,
      [
        sideAt(1.68, side, edgeX(1.68) - 0.051, 0.004),
        sideAt(1.68, side, edgeX(1.68) - 0.039, 0.004),
        sideAt(2.66, side, edgeX(2.66) - 0.039, 0.004),
        sideAt(2.66, side, edgeX(2.66) - 0.051, 0.004),
      ],
      dark,
      inside,
    );
    box(metal, [2.9, 3.06], [side * 1.212, side * 1.238], [1.72, 1.75], chrome);
    if (l.crew) {
      // Second row: rear door glass in its own seal, and its handle.
      poly(
        rubber,
        [
          sideAt(1.76, side, back + 0.26, 0.006),
          sideAt(1.76, side, 2.74, 0.006),
          sideAt(2.64, side, 2.74, 0.006),
          sideAt(2.64, side, back + 0.34, 0.006),
        ],
        dark,
        inside,
      );
      poly(
        glass,
        [
          sideAt(1.8, side, back + 0.3, 0.012),
          sideAt(1.8, side, 2.7, 0.012),
          sideAt(2.6, side, 2.7, 0.012),
          sideAt(2.6, side, back + 0.37, 0.012),
        ],
        glassPaint,
        inside,
      );
      box(metal, [back + 0.3, back + 0.46], [side * 1.212, side * 1.238], [1.72, 1.75], chrome);
    }
    // Parked wipers on the screen.
    poly(
      rubber,
      [
        frontAt(1.84, side * 0.92, 0.016),
        frontAt(2.02, side * 0.3, 0.016),
        frontAt(2.038, side * 0.3, 0.016),
        frontAt(1.858, side * 0.92, 0.016),
      ],
      dark,
      inside,
    );
  }
  // Smoked sun visor carrying the amber roof markers.
  {
    const back = at(2.78)[1] - 0.01,
      back2 = at(2.69)[1] - 0.01,
      tip = at(2.74)[1] + 0.2;
    const v = (y: number): Vec3[] => [
      [back, y, 2.79],
      [tip, y, 2.765],
      [tip, y, 2.715],
      [back2, y, 2.69],
    ];
    const l = v(-1),
      r = v(1);
    const centre: Vec3 = [(back + tip) / 2, 0, 2.74];
    for (let i = 0; i < 3; i++) {
      const p = l[i],
        q = l[i + 1],
        s = r[i + 1],
        t = r[i];
      if (p && q && s && t) poly(rubber, [p, q, s, t], dark, centre);
    }
    poly(rubber, l, dark, centre);
    poly(rubber, r, dark, centre);
    for (const y of [-0.6, -0.3, 0, 0.3, 0.6])
      poly(
        glow,
        [
          [tip + 0.003, y - 0.05, 2.73],
          [tip + 0.003, y + 0.05, 2.73],
          [tip + 0.003, y + 0.05, 2.75],
          [tip + 0.003, y - 0.05, 2.75],
        ],
        amber,
        [tip - 1, y, 2.74],
      );
  }

  // Front: grille, lamp units, wrapped indicators and a wraparound bumper.
  const nose: Vec3 = [3.2, 0, 1.0];
  const rect = (
    m: MeshData,
    x: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
  ): void => {
    poly(
      m,
      [
        [x, y0, z0],
        [x, y1, z0],
        [x, y1, z1],
        [x, y0, z1],
      ],
      p,
      nose,
    );
  };
  rect(rubber, 4.443, -0.62, 0.62, 1.02, 1.46, dark);
  for (const z of [1.08, 1.18, 1.28, 1.38]) rect(metal, 4.447, -0.58, 0.58, z, z + 0.035, steel);
  rect(paint, 4.446, -0.13, 0.13, 1.475, 1.505, pale);
  for (const side of sides) {
    box(rubber, [4.425, 4.468], [side * 0.64, side * 1.02], [0.79, 0.99], trim);
    for (const [y0, y1] of [
      [0.67, 0.83],
      [0.86, 0.99],
    ] as const)
      rect(glow, 4.471, side * y0, side * y1, 0.82, 0.96, head);
    const lo = ring(0.8, 0.004),
      hi = ring(0.98, 0.004);
    for (const j of side > 0 ? [0, 1] : [13, 14]) {
      const k = j + 1;
      const p = lo[j],
        q = lo[k],
        s = hi[k],
        t = hi[j];
      if (p && q && s && t) poly(glow, [p, q, s, t], indicator(side), inside);
    }
    poly(
      glow,
      Array.from({ length: 8 }, (_, i): Vec3 => [
        4.503,
        side * 0.82 + 0.045 * Math.cos((i * Math.PI) / 4),
        0.57 + 0.045 * Math.sin((i * Math.PI) / 4),
      ]),
      head,
      [4, side * 0.82, 0.57],
    );
  }
  {
    const path = [11, 12, 13, 14, 15, 0, 1, 2, 3, 4];
    const section: [number, number][] = [
      [-0.06, 0.4],
      [0.06, 0.42],
      [0.06, 0.72],
      [-0.06, 0.74],
    ];
    const rows = section.map(([out, z]) => roundedPlan(4.44, 1.15, 0.22, 2, z, out));
    const start = rubber.vertexCount;
    for (let i = 0; i < 4; i++) {
      const a = rows[i] ?? [],
        c = rows[(i + 1) % 4] ?? [];
      for (let s = 0; s + 1 < path.length; s++) {
        const j = path[s] ?? 0,
          k = path[s + 1] ?? 0;
        const p = a[j],
          q = a[k],
          r = c[k],
          t = c[j];
        if (p && q && r && t) poly(rubber, [p, q, r, t], trim, [3.9, 0, 0.57]);
      }
    }
    smoothSurface(rubber, start, rubber.vertexCount);
    for (const j of [4, 11])
      poly(
        rubber,
        rows.map((r) => r[j] ?? [0, 0, 0]),
        trim,
        [5, 0, 0.57],
      );
    rect(paint, 4.503, -0.26, 0.26, 0.5, 0.62, pale);
  }

  // Front wheel arches: dark liner, inner wall, rolled fender flare, mud flap.
  for (const side of sides) {
    const ap = (r: number, angle: number, y: number): Vec3 => [
      3.3 + r * Math.cos(angle),
      side * y,
      0.54 + r * Math.sin(angle),
    ];
    const start = rubber.vertexCount;
    for (let i = 0; i < 10; i++) {
      const a = a0 + ((Math.PI - 2 * a0) * i) / 10,
        c = a0 + ((Math.PI - 2 * a0) * (i + 1)) / 10;
      poly(
        rubber,
        [ap(0.64, a, 1.22), ap(0.64, c, 1.22), ap(0.64, c, 0.78), ap(0.64, a, 0.78)],
        dark,
        [3.3, side, 0.54],
        true,
      );
      poly(
        rubber,
        [ap(0.64, a, 1.222), ap(0.64, c, 1.222), ap(0.72, c, 1.25), ap(0.72, a, 1.25)],
        trim,
        [3.3, 0, 0.54],
      );
      poly(
        rubber,
        [ap(0.72, a, 1.25), ap(0.72, c, 1.25), ap(0.77, c, 1.222), ap(0.77, a, 1.222)],
        trim,
        [3.3, 0, 0.54],
      );
    }
    smoothSurface(rubber, start, rubber.vertexCount);
    poly(
      rubber,
      [
        [2.66, side * 0.78, 0.62],
        [3.94, side * 0.78, 0.62],
        [3.94, side * 0.78, 1.2],
        [2.66, side * 0.78, 1.2],
      ],
      dark,
      [3.3, 0, 0.9],
    );
    for (const [x, ref] of [
      [2.63, 3.5],
      [2.64, 1.5],
    ] as const)
      poly(
        rubber,
        [
          [x, side * 0.96, 0.24],
          [x, side * 1.21, 0.24],
          [x, side * 1.21, 0.62],
          [x, side * 0.96, 0.62],
        ],
        dark,
        [ref, side, 0.4],
      );
    // Cab floor either side of the wheelhouse.
    for (const [x0, x1] of [
      [back + 0.04, 2.66],
      [3.94, 4.4],
    ] as const)
      poly(
        rubber,
        [
          [x0, side * 0.78, 0.62],
          [x1, side * 0.78, 0.62],
          [x1, side * 1.2, 0.62],
          [x0, side * 1.2, 0.62],
        ],
        dark,
        [3, 0, 1.5],
      );
    // Steps behind the wheel, grab handle and a cool side marker.
    for (const x of l.crew ? [2.14, back + 0.4] : [2.14])
      box(metal, [x, x + 0.46], [side, side * 1.2], [0.36, 0.41], steel);
    if (l.crew)
      metal.append(
        solidTube(
          [
            sideAt(1.0, side, back + 0.2, -0.01),
            sideAt(1.05, side, back + 0.2, 0.05),
            sideAt(2.1, side, back + 0.2, 0.05),
            sideAt(2.15, side, back + 0.2, -0.01),
          ],
          0.017,
          chrome,
          5,
        ),
      );
    for (const x of [2.14, 2.57])
      box(rubber, [x, x + 0.03], [side * 1.12, side * 1.18], [0.41, 0.62], dark);
    poly(
      rubber,
      [
        [2.14, side * 1.223, 0.88],
        [2.6, side * 1.223, 0.88],
        [2.6, side * 1.223, 1.06],
        [2.14, side * 1.223, 1.06],
      ],
      dark,
      inside,
    );
    box(metal, [2.14, 2.6], [side * 1.12, side * 1.25], [0.88, 0.92], steel);
    metal.append(
      solidTube(
        [
          sideAt(1.0, side, 2.22, -0.01),
          sideAt(1.05, side, 2.22, 0.05),
          sideAt(2.1, side, 2.22, 0.05),
          sideAt(2.15, side, 2.22, -0.01),
        ],
        0.017,
        chrome,
        5,
      ),
    );
    poly(
      glow,
      [
        [4.0, side * 1.224, 1.24],
        [4.2, side * 1.224, 1.24],
        [4.2, side * 1.224, 1.28],
        [4.0, side * 1.224, 1.28],
      ],
      cyan,
      inside,
    );
    // Mirrors on tubular arms.
    metal.append(
      solidTube(
        [
          [4.0, side * 1.12, 2.44],
          [4.08, side * 1.42, 2.44],
          [4.1, side * 1.5, 2.38],
        ],
        0.018,
        chrome,
        5,
      ),
    );
    metal.append(
      solidTube(
        [
          [4.06, side * 1.18, 1.8],
          [4.1, side * 1.5, 1.9],
        ],
        0.016,
        chrome,
        5,
      ),
    );
    box(rubber, [4.04, 4.16], [side * 1.46, side * 1.57], [1.86, 2.36], dark);
    poly(
      metal,
      [
        [4.035, side * 1.47, 1.89],
        [4.035, side * 1.56, 1.89],
        [4.035, side * 1.56, 2.33],
        [4.035, side * 1.47, 2.33],
      ],
      chrome,
      [5, side * 1.5, 2.1],
    );
  }
  poly(
    rubber,
    [
      [back, -0.78, 0.62],
      [4.44, -0.78, 0.62],
      [4.44, 0.78, 0.62],
      [back, 0.78, 0.62],
    ],
    dark,
    [3, 0, 1.5],
  );

  // Chassis: C-section rails, cross-members, axles, springs.
  for (const side of sides) {
    const rail = (y: number, z0: number, z1: number, ref: Vec3, yb = y): void => {
      poly(
        rubber,
        [
          [l.frameRear, side * y, z0],
          [2.4, side * y, z0],
          [2.4, side * yb, z1],
          [l.frameRear, side * yb, z1],
        ],
        dark,
        ref,
      );
    };
    rail(0.52, 0.84, 1.15, [0, 0, 1]);
    rail(0.44, 0.84, 1.15, [0, side * 2, 1]);
    poly(
      rubber,
      [
        [l.frameRear, side * 0.44, 0.84],
        [2.4, side * 0.44, 0.84],
        [2.4, side * 0.52, 0.84],
        [l.frameRear, side * 0.52, 0.84],
      ],
      dark,
      [0, side * 0.48, 2],
    );
    for (const x of [...l.rear, ...l.front.slice(1)])
      box(rubber, [x - 0.55, x + 0.55], [side * 0.42, side * 0.54], [0.64, 0.8], trim);
  }
  for (const x of [...[1.6, -0.4, -2.4].filter((x) => x > l.frameRear + 0.4), l.frameRear + 0.15])
    box(rubber, [x - 0.04, x + 0.04], [-0.44, 0.44], [0.9, 1.1], dark);
  for (const x of [...l.rear, ...l.front]) {
    rubber.append(
      solidTube(
        [
          [x, -0.95, 0.54],
          [x, 0.95, 0.54],
        ],
        0.065,
        dark,
        6,
      ),
    );
    if (x !== 3.3) box(rubber, [x - 0.15, x + 0.15], [-0.17, 0.17], [0.4, 0.68], trim);
  }
  const fuel = chassisShift(l, 0.05, 1.45);
  if (fuel !== undefined) {
    const lp = new MeshData(),
      lm = new MeshData();
    // Fuel tank on the left, battery box and air tank on the right.
    lp.append(
      solidTube(
        [
          [0.05, -0.86, 0.6],
          [1.45, -0.86, 0.6],
        ],
        0.27,
        tankPaint,
        12,
      ),
    );
    for (const [x, ref] of [
      [0.05, 1],
      [1.45, 0],
    ] as const)
      poly(lp, circle(x, -0.86, 0.6, 0.27, 12), tankPaint, [ref, -0.86, 0.6]);
    for (const x of [0.3, 1.14])
      lm.append(
        solidTube(
          [
            [x, -0.86, 0.6],
            [x + 0.06, -0.86, 0.6],
          ],
          0.279,
          steel,
          10,
        ),
      );
    box(lm, [0.6, 0.7], [-0.91, -0.81], [0.86, 0.9], chrome);
    paint.append(lp, place(fuel, 0, 0));
    metal.append(lm, place(fuel, 0, 0));
  }
  const store = chassisShift(l, -0.95, 1.15);
  if (store !== undefined) {
    const rr = new MeshData(),
      rm = new MeshData();
    box(rr, [0.25, 1.15], [0.58, 1.08], [0.42, 0.92], trim);
    poly(
      rm,
      [
        [0.3, 0.63, 0.922],
        [1.1, 0.63, 0.922],
        [1.1, 1.03, 0.922],
        [0.3, 1.03, 0.922],
      ],
      steel,
      [0.7, 0.8, 0],
    );
    rm.append(
      solidTube(
        [
          [-0.95, 0.78, 0.78],
          [0.12, 0.78, 0.78],
        ],
        0.11,
        steel,
        8,
      ),
    );
    for (const [x, ref] of [
      [-0.95, 0],
      [0.12, -1],
    ] as const)
      poly(rm, circle(x, 0.78, 0.78, 0.11, 8), steel, [ref, 0.78, 0.78]);

    rubber.append(rr, place(store, 0, 0));
    metal.append(rm, place(store, 0, 0));
  }
  if (l.fifthWheel !== undefined) tractorParts(paint, metal, rubber, glow, body, l, 'ultra');
  for (const x of [...l.rear, ...l.front])
    for (const side of sides) truckWheel(rubber, metal, paint, x, side);
  curveGlassNormals(glass);
  return new AssetBuilder()
    .add('paint', paint)
    .add('metal', metal)
    .add('glass', glass)
    .add('rubber', rubber)
    .add('glow', glow);
}

/** A truck wheel: tyre, dished ivory rim, boss and six nuts. */
function truckWheel(
  rubber: MeshData,
  metal: MeshData,
  paint: MeshData,
  x: number,
  side: number,
): void {
  const n = 14,
    z = 0.54;
  const tyre: Paint = { color: srgb(0x111417) };
  const rim: Paint = { color: srgb(0xcdc7b2) };
  const silver: Paint = { color: srgb(0xb5c1c0) };
  const axis: Vec3 = [x, 0, z];
  const p = (r: number, a: number, y: number): Vec3 => [
    x + r * Math.cos(a),
    side * y,
    z + r * Math.sin(a),
  ];
  const ang = (i: number): number => (i * 2 * Math.PI) / n;
  const tread = rubber.vertexCount;
  for (let i = 0; i < n; i++)
    poly(
      rubber,
      [
        p(0.54, ang(i), 1.23),
        p(0.54, ang(i + 1), 1.23),
        p(0.54, ang(i + 1), 0.94),
        p(0.54, ang(i), 0.94),
      ],
      tyre,
      axis,
    );
  smoothSurface(rubber, tread, rubber.vertexCount);
  for (let i = 0; i < n; i++) {
    const a = ang(i),
      c = ang(i + 1);
    poly(
      rubber,
      [p(0.54, a, 1.23), p(0.54, c, 1.23), p(0.41, c, 1.23), p(0.41, a, 1.23)],
      tyre,
      axis,
    );
    poly(
      metal,
      [p(0.41, a, 1.23), p(0.41, c, 1.23), p(0.37, c, 1.215), p(0.37, a, 1.215)],
      silver,
      axis,
    );
    poly(
      paint,
      [p(0.37, a, 1.215), p(0.37, c, 1.215), p(0.25, c, 1.155), p(0.25, a, 1.155)],
      rim,
      axis,
    );
  }
  poly(
    paint,
    Array.from({ length: n }, (_, i) => p(0.25, ang(i), 1.155)),
    rim,
    axis,
  );
  poly(
    rubber,
    Array.from({ length: 7 }, (_, i) => p(0.54, (i * 2 * Math.PI) / 7, 0.94)),
    tyre,
    [x, side * 1.5, z],
  );
  const boss = (i: number): number => (i * 2 * Math.PI) / 7;
  for (let i = 0; i < 7; i++)
    poly(
      metal,
      [
        p(0.12, boss(i), 1.158),
        p(0.12, boss(i + 1), 1.158),
        p(0.075, boss(i + 1), 1.2),
        p(0.075, boss(i), 1.2),
      ],
      silver,
      axis,
    );
  poly(
    metal,
    Array.from({ length: 7 }, (_, i) => p(0.075, boss(i), 1.2)),
    silver,
    axis,
  );
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + 0.3;
    const cx = x + 0.18 * Math.cos(a),
      cz = z + 0.18 * Math.sin(a);
    const top: Vec3 = [cx, side * 1.182, cz];
    const corners: Vec3[] = [
      [cx - 0.022, side * 1.157, cz - 0.022],
      [cx + 0.022, side * 1.157, cz - 0.022],
      [cx + 0.022, side * 1.157, cz + 0.022],
      [cx - 0.022, side * 1.157, cz + 0.022],
    ];
    for (let k = 0; k < 4; k++)
      poly(metal, [corners[k] ?? top, corners[(k + 1) % 4] ?? top, top], silver, [cx, 0, cz]);
  }
}

/** Plan points of a rounded rectangle at height z: 0-4 front right corner, 5-7 back right, 8-10 back left, 11-15 front left. */
function roundedPlan(f: number, w: number, rf: number, xb: number, z: number, out: number): Vec3[] {
  const rb = 0.08;
  const points: Vec3[] = [];
  const arc = (cx: number, cy: number, r: number, from: number, to: number, n: number): void => {
    for (let k = 0; k <= n; k++) {
      const a = from + ((to - from) * k) / n;
      points.push([cx + (r + out) * Math.cos(a), cy + (r + out) * Math.sin(a), z]);
    }
  };
  arc(f - rf, w - rf, rf, 0, Math.PI / 2, 4);
  arc(xb + rb, w - rb, rb, Math.PI / 2, Math.PI, 2);
  arc(xb + rb, -(w - rb), rb, Math.PI, (3 * Math.PI) / 2, 2);
  arc(f - rf, -(w - rf), rf, (3 * Math.PI) / 2, 2 * Math.PI, 4);
  return points;
}

function circle(x: number, y: number, z: number, r: number, n: number): Vec3[] {
  return Array.from({ length: n }, (_, i): Vec3 => [
    x,
    y + r * Math.cos((i * 2 * Math.PI) / n),
    z + r * Math.sin((i * 2 * Math.PI) / n),
  ]);
}

/** Quads between two matching rings, for the listed segment starts. */
function band(
  mesh: MeshData,
  a: readonly Vec3[],
  c: readonly Vec3[],
  paint: Paint,
  segments: readonly number[],
  centre: Vec3,
): void {
  for (const j of segments) {
    const k = (j + 1) % a.length;
    const p = a[j],
      q = a[k],
      r = c[k],
      t = c[j];
    if (p && q && r && t) poly(mesh, [p, q, r, t], paint, centre);
  }
}

/** A convex polygon facing away from `ref`, or toward it. */
function poly(
  mesh: MeshData,
  points: readonly Vec3[],
  paint: Paint,
  ref: Vec3,
  toward = false,
): void {
  const a = points[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < points.length; i++) {
    let c = points[i];
    let d = points[i + 1];
    if (c === undefined || d === undefined) continue;
    const n = faceNormal(a, c, d);
    const dot =
      n[0] * ((a[0] + c[0] + d[0]) / 3 - ref[0]) +
      n[1] * ((a[1] + c[1] + d[1]) / 3 - ref[1]) +
      n[2] * ((a[2] + c[2] + d[2]) / 3 - ref[2]);
    if (toward ? dot > 0 : dot < 0) [c, d] = [d, c];
    mesh.tri(a, c, d, paint, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  }
}

/** An axis-aligned box, every face outward. */
function box(
  mesh: MeshData,
  xs: readonly [number, number],
  ys: readonly [number, number],
  zs: readonly [number, number],
  paint: Paint,
): void {
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const [z0, z1] = [Math.min(...zs), Math.max(...zs)];
  const c: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  const faces: Vec3[][] = [
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
    ],
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ],
    [
      [x0, y1, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [
      [x0, y0, z0],
      [x0, y1, z0],
      [x0, y1, z1],
      [x0, y0, z1],
    ],
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x1, y0, z1],
    ],
  ];
  for (const f of faces) poly(mesh, f, paint, c);
}
function smoothSurface(mesh: MeshData, start: number, end: number): void {
  const groups = new Map<string, number[]>();
  const originals = mesh.normals.slice();
  for (let i = start; i < end; i++) {
    const p = i * 3;
    const key = [mesh.positions[p], mesh.positions[p + 1], mesh.positions[p + 2]]
      .map((v) => Math.round((v ?? 0) * 100000))
      .join(',');
    const group = groups.get(key) ?? [];
    group.push(i);
    groups.set(key, group);
  }
  for (const group of groups.values())
    for (const i of group) {
      const p = i * 3,
        nx = originals[p] ?? 0,
        ny = originals[p + 1] ?? 0,
        nz = originals[p + 2] ?? 0;
      let x = 0,
        y = 0,
        z = 0;
      for (const j of group) {
        const q = j * 3,
          ax = originals[q] ?? 0,
          ay = originals[q + 1] ?? 0,
          az = originals[q + 2] ?? 0;
        if (nx * ax + ny * ay + nz * az < 0.88) continue;
        x += ax;
        y += ay;
        z += az;
      }
      const length = Math.hypot(x, y, z);
      if (length > 0) {
        mesh.normals[p] = x / length;
        mesh.normals[p + 1] = y / length;
        mesh.normals[p + 2] = z / length;
      }
    }
}

/** Each pane is a quad; gently bowed normals suggest the shallow curved glass. */
function curveGlassNormals(mesh: MeshData): void {
  for (let first = 0; first + 5 < mesh.vertexCount; first += 6) {
    let cx = 0,
      cy = 0,
      cz = 0;
    for (let j = 0; j < 6; j++) {
      const k = (first + j) * 3;
      cx += (mesh.positions[k] ?? 0) / 6;
      cy += (mesh.positions[k + 1] ?? 0) / 6;
      cz += (mesh.positions[k + 2] ?? 0) / 6;
    }
    for (let j = 0; j < 6; j++) {
      const k = (first + j) * 3,
        nx = mesh.normals[k] ?? 0,
        ny = mesh.normals[k + 1] ?? 0,
        nz = mesh.normals[k + 2] ?? 0;
      const dx = (mesh.positions[k] ?? 0) - cx,
        dy = (mesh.positions[k + 1] ?? 0) - cy,
        dz = (mesh.positions[k + 2] ?? 0) - cz;
      const alongNormal = dx * nx + dy * ny + dz * nz;
      const x = nx + 0.045 * (dx - alongNormal * nx),
        y = ny + 0.045 * (dy - alongNormal * ny),
        z = nz + 0.045 * (dz - alongNormal * nz);
      const length = Math.hypot(x, y, z);
      mesh.normals[k] = x / length;
      mesh.normals[k + 1] = y / length;
      mesh.normals[k + 2] = z / length;
    }
  }
}

/**
 * A tractor unit's own parts: fifth wheel, catwalk, side fairings over the
 * chassis gear, rear mudguards and the tail lamps on the end of the frame.
 */
function tractorParts(
  paint: MeshData,
  metal: MeshData,
  rubber: MeshData,
  glow: MeshData,
  body: Paint,
  l: Layout,
  detail: CarDetail | 'ultra',
): void {
  const fw = l.fifthWheel ?? 0;
  const ultra = detail === 'ultra';
  const near = ultra || detail === 'high' || detail === 'standard';
  const dark: Paint = { color: srgb(0x1b2326) };
  const trim: Paint = { color: srgb(0x2e373b) };
  const steel: Paint = { color: srgb(0x56646a) };
  const chrome: Paint = { color: srgb(0xc2cdcc) };
  const tail: Paint = { color: light(0xff2a1c, 1.4), facade: [CarLamp.tail, 0, 0, 0] };
  const sides = [-1, 1] as const;
  const top = FIFTH_WHEEL_TOP;

  // Fifth wheel: a round plate on a mounting block, its V slot open to the rear.
  const n = ultra ? 16 : detail === 'high' ? 10 : detail === 'standard' ? 8 : 4;
  const rim = (z: number): Vec3[] =>
    Array.from({ length: n }, (_, i): Vec3 => {
      const a = ((i + 0.5) * 2 * Math.PI) / n;
      return [fw + 0.46 * Math.cos(a), 0.46 * Math.sin(a), z];
    });
  poly(rubber, rim(top), trim, [fw, 0, 0]);
  poly(
    rubber,
    [
      [fw - 0.47, -0.16, top + 0.003],
      [fw - 0.47, 0.16, top + 0.003],
      [fw, 0.04, top + 0.003],
      [fw, -0.04, top + 0.003],
    ],
    dark,
    [fw, 0, 0],
  );
  if (near) {
    band(
      rubber,
      rim(top - 0.06),
      rim(top),
      trim,
      Array.from({ length: n }, (_, i) => i),
      [fw, 0, top - 0.03],
    );
    box(rubber, [fw - 0.32, fw + 0.32], [-0.5, 0.5], [TRUCK_FRAME_TOP, top - 0.06], dark);
  }
  if (ultra) {
    for (const side of sides)
      box(
        metal,
        [fw - 0.12, fw + 0.12],
        [side * 0.36, side * 0.5],
        [top - 0.14, top - 0.02],
        steel,
      );
    metal.append(
      solidTube(
        [
          [fw + 0.1, 0.42, top - 0.04],
          [fw + 0.1, 0.62, top - 0.04],
          [fw + 0.16, 0.66, top - 0.04],
        ],
        0.014,
        chrome,
        5,
      ),
    );
  }

  // Catwalk behind the cab, with slats you can stand on.
  const walkFront = l.cabBack - 0.05,
    walkBack = fw + 0.55;
  if (near && walkFront > walkBack + 0.2) {
    if (ultra) {
      box(rubber, [walkBack, walkFront], [-0.46, 0.46], [TRUCK_FRAME_TOP, 1.19], trim);
      for (let x = walkBack + 0.08; x < walkFront - 0.05; x += 0.16)
        box(metal, [x, x + 0.05], [-0.44, 0.44], [1.19, 1.2], steel);
    } else
      poly(
        metal,
        [
          [walkBack, -0.46, 1.19],
          [walkFront, -0.46, 1.19],
          [walkFront, 0.46, 1.19],
          [walkBack, 0.46, 1.19],
        ],
        steel,
        [0, 0, 0],
      );
  }

  // Side fairings from the cab back to the drive wheels hide tanks and batteries.
  const fx = Math.max(...l.rear) + 0.66,
    bx = l.cabBack;
  for (const side of sides) {
    if (ultra) {
      const section: [number, number][] = [
        [1.1, 0.4],
        [1.19, 0.47],
        [1.215, 0.62],
        [1.215, 1.0],
        [1.19, 1.15],
        [1.06, 1.2],
      ];
      const at = (x: number): Vec3[] => section.map(([y, z]): Vec3 => [x, side * y, z]);
      const start = paint.vertexCount;
      band(paint, at(fx), at(bx), body, [0, 1, 2, 3, 4], [1, 0, 0.8]);
      smoothSurface(paint, start, paint.vertexCount);
      poly(paint, [...at(fx), [fx, side * 1.06, 0.4]], body, [bx, side, 0.8]);
      // Two step recesses, a cool marker and a grab rail up to the catwalk.
      for (const z of [0.52, 0.86])
        poly(
          rubber,
          [
            [fx + 0.1, side * 1.218, z],
            [fx + 0.42, side * 1.218, z],
            [fx + 0.42, side * 1.218, z + 0.12],
            [fx + 0.1, side * 1.218, z + 0.12],
          ],
          dark,
          [fx, 0, z],
        );
      poly(
        glow,
        [
          [bx - 0.3, side * 1.219, 1.04],
          [bx - 0.1, side * 1.219, 1.04],
          [bx - 0.1, side * 1.219, 1.08],
          [bx - 0.3, side * 1.219, 1.08],
        ],
        { color: light(0x87d9ef, 1.4) },
        [bx, 0, 1],
      );
      metal.append(
        solidTube(
          [
            [fx + 0.06, side * 1.2, 1.18],
            [fx + 0.06, side * 1.2, 1.5],
            [fx + 0.06, side * 0.98, 1.6],
          ],
          0.016,
          chrome,
          5,
        ),
      );
    } else {
      poly(
        paint,
        [
          [fx, side * 1.2, 0.42],
          [bx, side * 1.2, 0.42],
          [bx, side * 1.2, 1.18],
          [fx, side * 1.2, 1.18],
        ],
        body,
        [1, 0, 0.8],
      );
      if (near)
        poly(
          rubber,
          [
            [fx, side * 0.96, 1.18],
            [bx, side * 0.96, 1.18],
            [bx, side * 1.2, 1.18],
            [fx, side * 1.2, 1.18],
          ],
          dark,
          [1, 0, 0],
        );
    }

    // Quarter mudguards over the drive wheels.
    for (const x of l.rear) {
      const segments = ultra ? 8 : near ? 3 : 1;
      const from = ultra ? 0.35 : 0.5;
      const arc = (i: number, y: number): Vec3 => {
        const a = from + ((Math.PI - 2 * from) * i) / segments;
        return [x + 0.62 * Math.cos(a), side * y, 0.54 + 0.62 * Math.sin(a)];
      };
      const start = rubber.vertexCount;
      for (let i = 0; i < segments; i++)
        poly(rubber, [arc(i, 0.9), arc(i + 1, 0.9), arc(i + 1, 1.28), arc(i, 1.28)], trim, [
          x,
          0,
          0.54,
        ]);
      if (ultra) {
        smoothSurface(rubber, start, rubber.vertexCount);
        // The outer edge turns down into a short skirt.
        const drop = (v: Vec3): Vec3 => [v[0], v[1], v[2] - 0.06];
        for (let i = 0; i < segments; i++)
          poly(
            rubber,
            [arc(i, 1.28), arc(i + 1, 1.28), drop(arc(i + 1, 1.28)), drop(arc(i, 1.28))],
            trim,
            [x, 0, 0.54],
          );
      }
    }
  }

  // End of the frame: a cross-member carrying the tail lamps.
  const r = l.frameRear;
  if (near) box(rubber, [r, r + 0.1], [-0.96, 0.96], [0.86, 1.12], dark);
  for (const side of sides) {
    if (ultra) box(rubber, [r - 0.04, r + 0.02], [side * 0.62, side * 0.94], [0.88, 1.08], trim);
    poly(
      glow,
      [
        [r - 0.045, side * 0.66, 0.92],
        [r - 0.045, side * 0.9, 0.92],
        [r - 0.045, side * 0.9, 1.04],
        [r - 0.045, side * 0.66, 1.04],
      ],
      tail,
      [r + 1, 0, 1],
    );
  }
}
