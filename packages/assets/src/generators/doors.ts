import { Matrix4 } from 'three';
import type { AssetBuild, MaterialName } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { markPrisms } from '../kit/hidden.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Polygon, Vec2 } from '../kit/polygon.ts';
import { inset } from '../kit/polygon.ts';
import { box, cylinder, loft } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';

/**
 * Doors for buses and trams that open: the body is built with a real hole
 * at each doorway, the leaves are a model of their own that the game moves
 * (doorLeafMatrix), and what is behind the hole comes in two parts: a lit
 * ceiling and back wall always (part of the body, so an open door reads lit
 * from afar), and the interior (floor, grab poles, seats, a validator) for
 * vehicles near the camera.
 *
 * A vehicle faces +x; side -1 is its right (-y), side 1 its left.
 */

/** A doorway in a vehicle's side, vehicle space. */
export interface Doorway {
  /** Middle of the opening along the vehicle, metres. */
  readonly x: number;
  readonly width: number;
  /** Floor of the opening and its top, metres above the road. */
  readonly sill: number;
  readonly top: number;
  /** The sides it opens on: -1 right, 1 left. Doorways on both sides go right through. */
  readonly sides: readonly (1 | -1)[];
}

/** A vehicle split for the game: the body with its holes, one door leaf, the interior, and where the doors are. */
export interface VehicleModel {
  readonly body: AssetBuild;
  /** One leaf of a double door, half a doorway wide: see doorLeafMatrix for where it goes. */
  readonly leaf: AssetBuild;
  /** What is seen through an open door up close. */
  readonly interior: AssetBuild;
  readonly doorways: readonly Doorway[];
  /** Half the body's width, metres: the leaves slide just outside it. */
  readonly halfWidth: number;
}

/**
 * Metres from the camera within which the interior is drawn: past it the
 * poles and seats are a few pixels behind a lit hole. The `high` level of
 * the bus and tram generators.
 */
export const INTERIOR_RANGE = 60;

/** Metres a closed leaf stands off the body; it steps out this much further to slide. */
const LEAF_OFF = 0.03;
const LEAF_STEP = 0.07;
/** Leaf thickness, and the frame round its glass. */
const LEAF_DEPTH = 0.05;
const LEAF_FRAME = 0.06;
/** The side wall left standing behind a one-sided doorway, metres thick. */
const WALL = 0.07;
/** Door frame strips, metres wide. */
const FRAME = 0.06;

/** Turns an extrusion along z into one along x: profile x is the vehicle's y, profile y its height. */
export const ALONG_X = new Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);

export interface BodyOptions {
  /** The body's cross-section, counter-clockwise, centred: x across, y up. */
  readonly section: Polygon;
  readonly length: number;
  /** Height of the section's centre above the road. */
  readonly centreZ: number;
  /** Bevel at each end, metres; 0 for none. */
  readonly bevel: number;
  readonly paint: Paint;
  readonly doorways: readonly Doorway[];
  readonly halfWidth: number;
}

/**
 * The section pushed along the vehicle, centred on x = 0, with a hole at
 * every doorway: solid between doorways, and across each one only the roof
 * above it, the floor below and, when it opens on one side only, the far
 * wall.
 */
export function bodyWithDoorways(b: AssetBuilder, o: BodyOptions): void {
  const half = o.length / 2;
  const at = place(-half, 0, o.centreZ).multiply(ALONG_X);
  const holes = o.doorways
    .map((d) => [d.x - d.width / 2 + half, d.x + d.width / 2 + half, d] as const)
    .sort((p, q) => p[0] - q[0]);
  const shape = o.section;
  const ends = o.bevel > 0 ? inset(shape, o.bevel) : shape;
  let from = 0;
  const solid = (a: number, z: number): void => {
    if (z - a < 1e-3) {
      return;
    }
    const bevelStart = a === 0 && o.bevel > 0;
    const bevelEnd = z === o.length && o.bevel > 0;
    const rings = bevelStart
      ? [
          { polygon: ends, z: 0 },
          { polygon: shape, z: o.bevel },
        ]
      : [{ polygon: shape, z: a }];
    if (bevelEnd) {
      rings.push({ polygon: shape, z: z - o.bevel }, { polygon: ends, z });
    } else {
      rings.push({ polygon: shape, z });
    }
    const mesh = loft(rings, o.paint, { top: true, bottom: true });
    markPrisms(mesh, shape, bevelEnd ? z - o.bevel : z, bevelStart ? o.bevel : a);
    b.add('paint', mesh, at);
  };
  for (const [a, z, d] of holes) {
    solid(from, a);
    const pieces: Polygon[] = [
      clip(shape, [0, 1], d.top - o.centreZ),
      clip(shape, [0, -1], o.centreZ - d.sill),
    ];
    for (const side of [-1, 1] as const) {
      if (!d.sides.includes(side)) {
        pieces.push(clip(shape, [side, 0], o.halfWidth - WALL));
      }
    }
    for (const piece of pieces) {
      if (piece.length < 3) {
        continue;
      }
      const mesh = loft(
        [
          { polygon: piece, z: a },
          { polygon: piece, z },
        ],
        o.paint,
        { top: true, bottom: true },
      );
      markPrisms(mesh, piece, z, a);
      b.add('paint', mesh, at);
    }
    from = z;
  }
  solid(from, o.length);
}

/** The part of a convex polygon where p . normal >= offset. */
function clip(polygon: Polygon, normal: Vec2, offset: number): Polygon {
  const out: Vec2[] = [];
  const side = (p: Vec2): number => p[0] * normal[0] + p[1] * normal[1] - offset;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i] ?? [0, 0];
    const q = polygon[(i + 1) % polygon.length] ?? [0, 0];
    const sp = side(p);
    const sq = side(q);
    if (sp >= 0) {
      out.push(p);
    }
    if (sp >= 0 !== sq >= 0) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/**
 * Stretches of x0..x1 not across a doorway on `side`, for things along the
 * vehicle's side (window bands, stripes, the skirt) to stop at the doors.
 */
export function besideDoors(
  x0: number,
  x1: number,
  doorways: readonly Doorway[],
  side: 1 | -1,
): [number, number][] {
  const cuts = doorways
    .filter((d) => d.sides.includes(side))
    .map((d) => [d.x - d.width / 2 - FRAME / 2, d.x + d.width / 2 + FRAME / 2] as const)
    .sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  let from = x0;
  for (const [a, z] of cuts) {
    if (a > from) {
      out.push([from, Math.min(a, x1)]);
    }
    from = Math.max(from, z);
  }
  if (x1 > from) {
    out.push([from, x1]);
  }
  return out.filter(([a, z]) => z - a > 0.05);
}

/** A box along the vehicle's side from x0 to x1 at (y, z), `depth` by `height`, broken at the doorways on `side`. */
export function sideStrip(
  b: AssetBuilder,
  material: Parameters<AssetBuilder['add']>[0],
  x0: number,
  x1: number,
  doorways: readonly Doorway[],
  side: 1 | -1,
  y: number,
  z: number,
  depth: number,
  height: number,
  paint: Paint,
): void {
  for (const [a, c] of besideDoors(x0, x1, doorways, side)) {
    b.add(material, box(c - a, depth, height, paint), place((a + c) / 2, y, z));
  }
}

/**
 * What every doorway shows, built into the body: a dark frame round the
 * opening on the outside, a light strip on the ceiling inside, and the far
 * wall's window lit dimly when there is a far wall, so an open door is a
 * lit hole rather than a black one.
 */
export function doorwayShell(
  b: AssetBuilder,
  doorways: readonly Doorway[],
  halfWidth: number,
  interior: Vec3,
  glass: MaterialName = 'glow',
): void {
  const frame: Paint = { color: srgb(HEX.rubber) };
  for (const d of doorways) {
    const h = d.top - d.sill;
    for (const side of d.sides) {
      const y = side * (halfWidth + 0.01);
      for (const s of [-1, 1]) {
        b.add('rubber', box(FRAME, 0.04, h, frame), place(d.x + s * (d.width / 2), y, d.sill));
      }
      b.add('rubber', box(d.width + FRAME, 0.04, FRAME, frame), place(d.x, y, d.top));
    }
    // Ceiling light, across the vehicle just under the roof.
    b.add(
      'glow',
      box(0.25, 2 * halfWidth - 0.4, 0.03, { color: scale(interior, 2.2) }),
      place(d.x, 0, d.top - 0.04),
    );
    if (d.sides.length === 1) {
      // The far wall's inside: a lit window over a dark panel.
      const side = d.sides[0] ?? -1;
      const y = -side * (halfWidth - WALL - 0.01);
      b.add(
        glass,
        box(d.width, 0.02, 1.0, { color: scale(interior, 0.8) }),
        place(d.x, y, d.top - 1.15),
      );
    }
  }
}

/**
 * The interior seen through each doorway, for vehicles near the camera:
 * a grey floor with a lit yellow step edge, yellow grab poles each side of
 * the opening and a rail over it, a seat against each end of the vestibule
 * and a ticket validator with a green screen.
 */
export function doorwayInterior(
  doorways: readonly Doorway[],
  halfWidth: number,
  interior: Vec3,
  glass: MaterialName = 'glow',
  poleSides = 8,
): AssetBuild {
  const b = new AssetBuilder();
  const floor: Paint = { color: srgb(0x3a3e46) };
  const yellow: Paint = { color: srgb(0xf2c230) };
  const seat: Paint = { color: srgb(0x2a3a6a) };
  const inner = halfWidth - WALL;
  for (const d of doorways) {
    const h = d.top - d.sill;
    const both = d.sides.length > 1;
    const near = d.sides[0] ?? -1;
    b.add('rubber', box(d.width, 2 * inner, 0.02, floor), place(d.x, 0, d.sill));
    for (const side of d.sides) {
      b.add(
        'glow',
        box(d.width - 0.1, 0.05, 0.02, { color: light(0xffc23d, 3) }),
        place(d.x, side * (inner - 0.03), d.sill + 0.01),
      );
      // Poles just inside each jamb, and one rail across the top.
      for (const s of [-1, 1]) {
        b.add(
          'metal',
          cylinder(0.02, h, yellow, poleSides),
          place(d.x + s * (d.width / 2 - 0.08), side * (inner - 0.25), d.sill),
        );
      }
      b.add(
        'metal',
        box(d.width - 0.1, 0.04, 0.04, yellow),
        place(d.x, side * (inner - 0.25), d.top - 0.25),
      );
    }
    // A pole down the middle of a through-doorway, where people stand.
    if (both) {
      b.add('metal', cylinder(0.02, h, yellow, poleSides), place(d.x, 0, d.sill));
    }
    // Seats against both ends of the vestibule, facing in, on the far side.
    const seatY = both ? 0 : -near * (inner - 0.3);
    const seatWidth = both ? 0.9 : 0.5;
    for (const s of [-1, 1]) {
      const x = d.x + s * (d.width / 2 - 0.22);
      b.add('paint', box(0.42, seatWidth, 0.42, seat), place(x, seatY, d.sill));
      b.add('paint', box(0.08, seatWidth, 0.5, seat), place(x + s * 0.18, seatY, d.sill + 0.42));
    }
    // The validator, on a post by the door.
    const vx = d.x + d.width / 2 - 0.15;
    const vy = near * (inner - 0.5);
    b.add('metal', box(0.06, 0.06, 1.0, { color: srgb(HEX.metal) }), place(vx, vy, d.sill));
    b.add('rubber', box(0.14, 0.18, 0.24, { color: srgb(HEX.rubber) }), place(vx, vy, d.sill + 1));
    b.add(
      'glow',
      box(0.1, 0.01, 0.08, { color: light(0x3dff7a, 3) }),
      place(vx, vy + near * 0.095, d.sill + 1.1),
    );
    // The ceiling's under side, a little brighter round the light.
    b.add(
      glass,
      box(d.width, 2 * inner - 0.6, 0.01, { color: scale(interior, 0.5) }),
      place(d.x, 0, d.top - 0.01),
    );
  }
  return b.build();
}

/** Optional looks for a door leaf; every field defaults to the original dark leaf. */
export interface DoorLeafStyle {
  /** Height of the panel below the glass, metres; 0.75 by default. */
  readonly panel?: number;
  /** Paint the panel (and, with `header`, the bar over the glass) in body paint instead of dark rubber. */
  readonly bodyPaint?: Paint;
  /** Height of the bar over the glass, metres; twice the frame by default. */
  readonly header?: number;
  /** The glass's material; `glow` by default, `cabin` for glass dark by day. */
  readonly glass?: MaterialName;
}

/**
 * One leaf of a double door, `width` wide: a dark kick panel below, lit
 * glass above in a dark frame, centred on x and y, base at z = 0. `style`
 * gives a body-coloured panel and header instead (see DoorLeafStyle).
 */
export function doorLeaf(
  width: number,
  height: number,
  glass: Vec3,
  style: DoorLeafStyle = {},
): AssetBuild {
  const b = new AssetBuilder();
  const frame: Paint = { color: srgb(HEX.rubber) };
  const panel = style.panel ?? 0.75;
  const header = style.header ?? LEAF_FRAME * 2;
  const trim = style.bodyPaint ?? frame;
  const trimMaterial = style.bodyPaint === undefined ? 'rubber' : 'paint';
  // The frame as bars round the glass, so the glass shows from inside the vehicle too.
  b.add(trimMaterial, box(width, LEAF_DEPTH, panel, trim), place(0, 0, 0));
  b.add(trimMaterial, box(width, LEAF_DEPTH, header, trim), place(0, 0, height - header));
  for (const s of [-1, 1]) {
    b.add(
      'rubber',
      box(LEAF_FRAME, LEAF_DEPTH, height - panel, frame),
      place((s * (width - LEAF_FRAME)) / 2, 0, panel),
    );
  }
  b.add(
    style.glass ?? 'glow',
    box(width - 2 * LEAF_FRAME, LEAF_DEPTH * 0.6, height - panel - header, {
      color: glass,
    }),
    place(0, 0, panel),
  );
  return b.build();
}

/** The leaf's width for a doorway `width` wide: half the opening, a hair less so the two don't touch. */
export function leafWidth(width: number): number {
  return width / 2 - 0.01;
}

function smooth(a: number, b: number, t: number): number {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}

/**
 * Where leaf `which` (-1 the rear one, 1 the front) of doorway `d` on
 * `side` goes, vehicle space, `open` from 0 shut to 1 open: it steps out
 * from the body, then slides along it clear of the opening, like a plug
 * door. Writes `out` and returns it.
 */
export function doorLeafMatrix(
  d: Doorway,
  side: 1 | -1,
  which: 1 | -1,
  open: number,
  halfWidth: number,
  out = new Matrix4(),
): Matrix4 {
  const quarter = d.width / 4;
  const slide = smooth(0.2, 1, open) * (d.width / 2 - 0.02);
  const step = smooth(0, 0.3, open) * LEAF_STEP;
  const y = side * (halfWidth + LEAF_OFF + step);
  const x = d.x + which * (quarter + slide);
  // Facing out of its side: turned round on the left.
  const c = side < 0 ? 1 : -1;
  return out.set(c, 0, 0, x, 0, c, 0, y, 0, 0, 1, d.sill, 0, 0, 0, 1);
}

/** The whole vehicle as one build: the body, the leaves at `open`, and the interior when asked. */
export function assemble(model: VehicleModel, open: number, withInterior: boolean): AssetBuild {
  const b = new AssetBuilder();
  b.include(model.body);
  for (const d of model.doorways) {
    for (const side of d.sides) {
      // Only the right-hand doors open in a picture; a tram's left ones stay shut.
      const o = side === -1 ? open : 0;
      for (const which of [-1, 1] as const) {
        b.include(model.leaf, doorLeafMatrix(d, side, which, o, model.halfWidth));
      }
    }
  }
  if (withInterior) {
    b.include(model.interior);
  }
  return b.build();
}
