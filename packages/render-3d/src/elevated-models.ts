import type { AssetBuild, MaterialName, Paint, Vec2, Vec3 } from '@neon-transit/assets';
import { light, MeshData, place, Random, scale, shapes, srgb } from '@neon-transit/assets';
import { Matrix4, ShapeUtils, Vector2 } from 'three/webgpu';
import type { Centreline } from './elevated-path.ts';

/**
 * The parts of the elevated line, modelled straight into city space (z up,
 * metres) along its centreline: deck, parapets, track, piers, the station's
 * platforms and ribbed vault, the escalator down to the street, and the
 * people and trees round it. Asset-kit shapes and paints throughout, so the
 * asset materials draw them.
 */

/** Meshes by material: what the fixture turns into one draw per material. */
export class Parts {
  readonly meshes = new Map<MaterialName, MeshData>();

  add(material: MaterialName, mesh: MeshData, matrix?: Matrix4): void {
    let target = this.meshes.get(material);
    if (target === undefined) {
      target = new MeshData();
      this.meshes.set(material, target);
    }
    target.append(mesh, matrix);
  }

  include(build: AssetBuild, matrix?: Matrix4): void {
    for (const [name, mesh] of build.parts) {
      this.add(name, mesh, matrix);
    }
  }

  get triangles(): number {
    let sum = 0;
    for (const mesh of this.meshes.values()) {
      sum += mesh.triangleCount;
    }
    return sum;
  }
}

/** A cross-section: [metres left of the centreline, metres above the deck top]. */
export type Profile = readonly Vec2[];

/**
 * Sweeps `profile` along the centreline from s0 to s1, a ring at least
 * every `step` metres. Closed profiles go clockwise (left = right on the
 * page, up = up), so faces point out; `open` sweeps a strip instead.
 */
export function sweep(
  line: Centreline,
  s0: number,
  s1: number,
  base: number,
  profile: Profile,
  paint: Paint,
  options: { open?: boolean; step?: number; caps?: boolean } = {},
): MeshData {
  const mesh = new MeshData();
  const step = options.step ?? 2;
  const rings = Math.max(1, Math.ceil((s1 - s0) / step));
  const ring = (s: number): Vec3[] => {
    const p = line.at(s);
    return profile.map(([u, z]) => [p.x - p.dy * u, p.y + p.dx * u, base + z]);
  };
  const edges = options.open === true ? profile.length - 1 : profile.length;
  let prev = ring(s0);
  for (let r = 1; r <= rings; r++) {
    const next = ring(s0 + ((s1 - s0) * r) / rings);
    for (let k = 0; k < edges; k++) {
      const k1 = (k + 1) % profile.length;
      const a = prev[k];
      const b = next[k];
      const c = next[k1];
      const d = prev[k1];
      if (a === undefined || b === undefined || c === undefined || d === undefined) {
        continue;
      }
      mesh.quad(a, b, c, d, paint);
    }
    prev = next;
  }
  if (options.caps === true && options.open !== true) {
    capProfile(mesh, line, s0, base, profile, paint, -1);
    capProfile(mesh, line, s1, base, profile, paint, 1);
  }
  return mesh;
}

/** Closes a sweep's end at `s`, facing back (-1) or forward (1). */
function capProfile(
  mesh: MeshData,
  line: Centreline,
  s: number,
  base: number,
  profile: Profile,
  paint: Paint,
  facing: 1 | -1,
): void {
  const p = line.at(s);
  const contour = profile.map(([u, z]) => new Vector2(u, z));
  const point = (i: number): Vec3 => {
    const [u, z] = profile[i] ?? [0, 0];
    return [p.x - p.dy * u, p.y + p.dx * u, base + z];
  };
  for (const [i, j, k] of ShapeUtils.triangulateShape(contour, [])) {
    const a = point(i ?? 0);
    const b = point(j ?? 0);
    const c = point(k ?? 0);
    // Wind so the face points along `facing`.
    const cross = [
      (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
    ] as const;
    const along = cross[0] * p.dx + cross[1] * p.dy;
    if (along * facing >= 0) {
      mesh.tri(a, b, c, paint, [
        [a[0], a[2]],
        [b[0], b[2]],
        [c[0], c[2]],
      ]);
    } else {
      mesh.tri(a, c, b, paint, [
        [a[0], a[2]],
        [c[0], c[2]],
        [b[0], b[2]],
      ]);
    }
  }
}

/** A box w (x) by d (y) by h (z) as shapes.box, then placed. */
function boxAt(
  w: number,
  d: number,
  h: number,
  paint: Paint,
  matrix: Matrix4,
): [MeshData, Matrix4] {
  return [shapes.box(w, d, h, paint), matrix];
}

/** The frame `s` along the line, `u` to its left, `z` up: x along the line. */
export function frameAt(line: Centreline, s: number, u: number, z: number, turn = 0): Matrix4 {
  const p = line.at(s);
  return place(p.x - p.dy * u, p.y + p.dx * u, z, Math.atan2(p.dy, p.dx) + turn);
}

// ---- Palette -------------------------------------------------------------

export const CONCRETE: Paint = { color: scale(srgb(0x6d7078), 0.55) };
export const CONCRETE_LIGHT: Paint = { color: scale(srgb(0x8c9099), 0.6) };
export const STEEL: Paint = { color: scale(srgb(0x2a2e36), 0.9) };
export const DARK: Paint = { color: srgb(0x15161a) };
export const RAIL: Paint = { color: srgb(0x9aa0a8) };
/** Warm light from inside the station, through glass. */
export const WARM = 0xffc27a;
/** The vault's glass, lit from inside: deeper than the lamps themselves. */
export const AMBER = 0xffa952;
/** The line's colour: a cool cyan sill along deck and train. */
export const LINE_CYAN = 0x2ee8e0;

// ---- Viaduct ------------------------------------------------------------

/** Half the deck's width on plain track: 2 tracks 4.2 m apart and a walkway. */
export const DECK_HALF = 4.8;
/** Track centres, metres left of the centreline. */
export const TRACKS = [2.1, -2.1] as const;
/** Rail tops above the deck top. */
export const RAIL_TOP = 0.32;
/** Depth of the deck girder below its top. */
export const GIRDER_DEPTH = 2.1;

/** The box girder's section, clockwise: slab, cantilevers, webs. */
export function deckProfile(half: number, depth = GIRDER_DEPTH): Profile {
  const web = Math.min(half * 0.48, half - 1.6);
  return [
    [-half, 0],
    [half, 0],
    [half, -0.42],
    [web + 0.45, -0.62],
    [web, -depth],
    [-web, -depth],
    [-web - 0.45, -0.62],
    [-half, -0.42],
  ];
}

/** A vertical strip's section at u from z0 to z1, its face toward +u (facing 1) or -u (-1). */
export function stripProfile(u: number, z0: number, z1: number, facing: number): Profile {
  return facing > 0
    ? [
        [u, z1],
        [u, z0],
      ]
    : [
        [u, z0],
        [u, z1],
      ];
}

/** A rectangle's section, clockwise, from u0 to u1 and z0 to z1. */
export function rectProfile(u0: number, u1: number, z0: number, z1: number): Profile {
  return [
    [u0, z1],
    [u1, z1],
    [u1, z0],
    [u0, z0],
  ];
}

/**
 * Plain deck from s0 to s1: girder, parapets with a lighter coping, a cyan
 * light line along both fascias, and 2 tracks of slab, sleepers and rails.
 */
export function viaductSpan(
  parts: Parts,
  line: Centreline,
  s0: number,
  s1: number,
  top: number,
  half = DECK_HALF,
): void {
  parts.add('stone', sweep(line, s0, s1, top, deckProfile(half), CONCRETE, { caps: true }));
  for (const side of [1, -1]) {
    const outer = side * half;
    const inner = side * (half - 0.22);
    const [u0, u1] = side > 0 ? [inner, outer] : [outer, inner];
    parts.add(
      'stone',
      sweep(line, s0, s1, top, rectProfile(u0, u1, 0, 1.05), CONCRETE, { caps: true }),
    );
    parts.add(
      'stone',
      sweep(line, s0, s1, top, rectProfile(u0 - 0.04, u1 + 0.04, 1.05, 1.15), CONCRETE_LIGHT, {
        caps: true,
      }),
    );
    // The line's light: a thin strip on the slab's edge, facing out.
    const strip = stripProfile(side * (half + 0.015), -0.3, -0.2, side);
    parts.add(
      'glow',
      sweep(line, s0, s1, top, strip, { color: light(LINE_CYAN, 2.2) }, { open: true }),
    );
  }
  track(parts, line, s0, s1, top);
}

/** 2 tracks: a dark slab each, sleepers every 0.7 m and 2 rails. */
export function track(parts: Parts, line: Centreline, s0: number, s1: number, top: number): void {
  for (const centre of TRACKS) {
    parts.add(
      'rubber',
      sweep(line, s0, s1, top, rectProfile(centre - 1.3, centre + 1.3, 0, 0.1), DARK),
    );
    for (const gauge of [-0.72, 0.72]) {
      const u = centre + gauge;
      parts.add(
        'metal',
        sweep(line, s0, s1, top, rectProfile(u - 0.035, u + 0.035, 0.16, RAIL_TOP), RAIL, {
          step: 3,
        }),
      );
    }
    const sleeper: Paint = { color: scale(srgb(0x55575c), 0.5) };
    for (let s = s0 + 0.35; s < s1; s += 0.7) {
      parts.add('stone', ...boxAt(0.24, 2.3, 0.08, sleeper, frameAt(line, s, centre, top + 0.08)));
    }
  }
}

/**
 * A pier from the ground up to the girder: a round-ended column, a flared
 * hammerhead under the deck, a plinth, and a warm downlight under each
 * arm of the head.
 */
export function pier(
  parts: Parts,
  line: Centreline,
  s: number,
  ground: number,
  top: number,
  half: number,
): void {
  const underside = top - GIRDER_DEPTH;
  const column = underside - 1.2 - ground;
  const at = frameAt(line, s, 0, ground);
  // Column: a stadium section, long across the deck.
  const section = stadium(1.3, 2.2);
  parts.add('stone', shapes.extrude(section, column, CONCRETE), at);
  parts.add('stone', shapes.extrude(stadium(1.7, 2.6), 0.5, CONCRETE_LIGHT), at);
  // Hammerhead: a section across the deck lofted from the column to the girder's width.
  const head = shapes.loft(
    [
      { polygon: rectXY(1.3, 2.2), z: 0 },
      { polygon: rectXY(1.6, half * 1.1), z: 0.8 },
      { polygon: rectXY(1.6, half * 1.1), z: 1.2 },
    ],
    CONCRETE,
    { top: true },
  );
  parts.add('stone', head, frameAt(line, s, 0, ground + column));
  // Bearing plinths and the downlights under the head's arms.
  for (const side of [1, -1]) {
    parts.add(
      'glow',
      ...boxAt(
        1.1,
        0.35,
        0.05,
        { color: light(WARM, 6) },
        frameAt(line, s, side * half * 0.4, ground + column + 0.7),
      ),
    );
  }
}

/** A 4-sided rectangle w (x) by d (y), centred. */
function rectXY(w: number, d: number): Vec2[] {
  return [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ];
}

/** A rectangle with semicircular ends on y, w (x) by d (y). */
function stadium(w: number, d: number, n = 6): Vec2[] {
  const r = w / 2;
  const c = d / 2 - r;
  const points: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI;
    points.push([r * Math.cos(a), c + r * Math.sin(a)]);
  }
  for (let i = 0; i <= n; i++) {
    const a = Math.PI + (i / n) * Math.PI;
    points.push([r * Math.cos(a), -c + r * Math.sin(a)]);
  }
  return points;
}

// ---- Station ------------------------------------------------------------

export interface StationShape {
  /** Metres along the line of the platform's middle. */
  readonly middle: number;
  /** Platform length. */
  readonly length: number;
  /** Deck top, absolute. */
  readonly top: number;
}

/** Half the station deck's width: tracks, side platforms and their walls. */
export const STATION_HALF = 9.8;
/** Platform edge, metres from the centreline. */
export const PLATFORM_EDGE = 3.45;
/** Platform top above the deck top: level with the train's floor. */
export const PLATFORM_TOP = RAIL_TOP + 0.38;
/** Vault springing above the platform, and its rise. */
const SPRING = 4.4;
const RISE = 5.2;
/** Metres between the vault's ribs. */
export const RIB_STEP = 4.5;

/** Where the vault is at angle `a` (0 at the left springing, pi at the right): [u, z above deck top]. */
function vault(a: number, inset = 0): Vec2 {
  return [
    (STATION_HALF - inset) * Math.cos(a),
    PLATFORM_TOP + SPRING + (RISE - inset) * Math.sin(a),
  ];
}

/**
 * The station: a wider deck carrying 2 side platforms with a yellow edge
 * and a cyan nosing light, low walls and glazing, and a barrel vault of dark
 * steel ribs with warm panels between them, lit inside by long pendant
 * lights. Platform level goes in `inside` (lit warm by the station's own
 * materials), the outer shell in `outside`.
 */
export function station(
  inside: Parts,
  outside: Parts,
  glass: Parts,
  line: Centreline,
  shape: StationShape,
  seed: number,
): void {
  const random = new Random(seed);
  const { top, middle, length } = shape;
  const s0 = middle - length / 2;
  const s1 = middle + length / 2;
  // The vault overhangs the platforms a little at both ends.
  const v0 = s0 - 3;
  const v1 = s1 + 3;
  const half = STATION_HALF;

  outside.add(
    'stone',
    sweep(line, v0, v1, top, deckProfile(half, GIRDER_DEPTH + 0.3), CONCRETE, { caps: true }),
  );
  track(outside, line, v0, v1, top);
  for (const side of [1, -1]) {
    const [e0, e1] = side > 0 ? [PLATFORM_EDGE, half - 0.3] : [-(half - 0.3), -PLATFORM_EDGE];
    // The platform slab, its yellow edge strip and the cyan light under its nosing.
    inside.add(
      'paving',
      sweep(
        line,
        s0,
        s1,
        top,
        rectProfile(e0, e1, 0, PLATFORM_TOP),
        { color: scale(srgb(0x8a8378), 0.55) },
        { caps: true },
      ),
    );
    const edge = side * PLATFORM_EDGE;
    const [y0, y1] = side > 0 ? [edge, edge + 0.55] : [edge - 0.55, edge];
    inside.add(
      'paint',
      sweep(line, s0, s1, top, rectProfile(y0, y1, PLATFORM_TOP, PLATFORM_TOP + 0.012), {
        color: scale(srgb(0xe0b420), 0.75),
      }),
    );
    const nose = stripProfile(edge - side * 0.01, PLATFORM_TOP - 0.18, PLATFORM_TOP - 0.1, -side);
    inside.add(
      'glow',
      sweep(line, s0, s1, top, nose, { color: light(LINE_CYAN, 3) }, { open: true }),
    );

    // Outer wall: a solid upstand, then glazing up to the springing with mullions.
    const wall = side * (half - 0.15);
    const [w0, w1] = [wall - 0.15, wall + 0.15];
    outside.add(
      'stone',
      sweep(line, v0, v1, top, rectProfile(w0, w1, 0, PLATFORM_TOP + 1.1), CONCRETE, {
        caps: true,
      }),
    );
    outside.add(
      'glow',
      sweep(
        line,
        v0,
        v1,
        top,
        stripProfile(wall + side * 0.16, PLATFORM_TOP + 0.95, PLATFORM_TOP + 1.02, side),
        { color: light(LINE_CYAN, 2.4) },
        { open: true },
      ),
    );
    // Warm glass between the wall and the springing: lit from inside, so it glows.
    const glassProfile: Profile = [
      [wall, PLATFORM_TOP + 1.1],
      [wall, PLATFORM_TOP + SPRING],
    ];
    const glazing = sweep(
      line,
      v0,
      v1,
      top,
      glassProfile,
      { color: light(AMBER, 0.22) },
      {
        open: true,
      },
    );
    glass.add('glow', glazing);
    // Mullions every 1.5 m, between the ribs' columns.
    for (let s = v0 + 0.75; s < v1; s += 1.5) {
      outside.add(
        'metal',
        shapes.box(0.08, 0.1, SPRING - 1.1, STEEL),
        frameAt(line, s, wall, top + PLATFORM_TOP + 1.1),
      );
    }
    // A transom at door height.
    outside.add(
      'metal',
      sweep(
        line,
        v0,
        v1,
        top,
        rectProfile(wall - 0.06, wall + 0.06, PLATFORM_TOP + 2.6, PLATFORM_TOP + 2.7),
        STEEL,
        { step: 4 },
      ),
    );
  }

  // Ribs: a dark steel arch every RIB_STEP metres, on columns down to the wall.
  const ribs = Math.round((v1 - v0) / RIB_STEP);
  const arch = 16;
  for (let r = 0; r <= ribs; r++) {
    const s = v0 + ((v1 - v0) * r) / ribs;
    const p = line.at(s);
    const point = ([u, z]: Vec2): Vec3 => [p.x - p.dy * u, p.y + p.dx * u, top + z];
    const path: Vec3[] = [];
    for (let i = 0; i <= arch; i++) {
      path.push(point(vault((i / arch) * Math.PI, -0.15)));
    }
    outside.add('metal', shapes.tube(path, 0.22, STEEL, 6));
    // A lighter glazing bar halfway to the next rib.
    if (r < ribs) {
      const q = line.at(s + (v1 - v0) / ribs / 2);
      const bar: Vec3[] = [];
      for (let i = 0; i <= arch; i++) {
        const [u, z] = vault((i / arch) * Math.PI, -0.05);
        bar.push([q.x - q.dy * u, q.y + q.dx * u, top + z]);
      }
      outside.add('metal', shapes.tube(bar, 0.07, STEEL, 4));
    }
    for (const side of [1, -1]) {
      const u = side * (half - 0.15);
      outside.add(
        'metal',
        shapes.box(0.32, 0.32, SPRING - 1.1 + 0.1, STEEL),
        frameAt(line, s, u, top + PLATFORM_TOP + 1.1),
      );
    }
  }
  // Panels between the ribs: warm glass, brightest near the crown, a shade apart each.
  for (let r = 0; r < ribs; r++) {
    const a0 = v0 + ((v1 - v0) * r) / ribs + 0.18;
    const a1 = v0 + ((v1 - v0) * (r + 1)) / ribs - 0.18;
    const pa = line.at(a0);
    const pb = line.at(a1);
    const at = (p: ReturnType<Centreline['at']>, [u, z]: Vec2): Vec3 => [
      p.x - p.dy * u,
      p.y + p.dx * u,
      top + z,
    ];
    for (let i = 0; i < arch; i++) {
      const g0 = (i / arch) * Math.PI;
      const g1 = ((i + 1) / arch) * Math.PI;
      const crown = Math.sin((g0 + g1) / 2);
      // Lit from below: the lower panels catch the most of the platform's light,
      // and every third course is fritted, a little brighter.
      const frit = i % 3 === 1 ? 1.5 : 1;
      const k = random.range(0.8, 1.2) * (0.62 - 0.22 * crown) * frit;
      const mesh = new MeshData();
      mesh.quad(at(pa, vault(g0)), at(pa, vault(g1)), at(pb, vault(g1)), at(pb, vault(g0)), {
        color: light(AMBER, k),
      });
      glass.add('glow', mesh);
    }
  }
  // Purlins along the vault: thin dark lines that make the panels a grid.
  for (let i = 1; i < arch; i++) {
    const [u, z] = vault((i / arch) * Math.PI, -0.05);
    outside.add(
      'metal',
      sweep(line, v0, v1, top, rectProfile(u - 0.05, u + 0.05, z - 0.05, z + 0.05), STEEL, {
        step: 4,
      }),
    );
  }
  // A ridge light along the crown.
  {
    const [, z] = vault(Math.PI / 2, -0.25);
    outside.add(
      'glow',
      sweep(line, v0, v1, top, rectProfile(-0.12, 0.12, z, z + 0.08), {
        color: light(LINE_CYAN, 2),
      }),
    );
  }

  // Inside: pendant lights, one warm bar per bay between the ribs, so the
  // light comes in beats the ribs count off; benches, name boards, passengers.
  for (const side of [1, -1]) {
    for (const u of [side * 5.2, side * 8]) {
      for (let r = 0; r < ribs; r++) {
        const a = v0 + ((v1 - v0) * (r + 0.2)) / ribs;
        const b = v0 + ((v1 - v0) * (r + 0.8)) / ribs;
        inside.add(
          'glow',
          sweep(
            line,
            a,
            b,
            top,
            rectProfile(u - 0.1, u + 0.1, PLATFORM_TOP + 3.3, PLATFORM_TOP + 3.37),
            { color: light(0xffd9a6, 2.6) },
            { step: 4, caps: true },
          ),
        );
      }
    }
    for (let s = s0 + 6; s < s1 - 4; s += 13) {
      inside.add(
        'metal',
        ...boxAt(
          2.2,
          0.5,
          0.45,
          { color: scale(srgb(0x6a4a30), 0.6) },
          frameAt(line, s, side * 7.6, top + PLATFORM_TOP),
        ),
      );
    }
    // Name boards hanging over each platform, facing the track.
    for (const s of [middle - length / 4, middle + length / 4]) {
      const at = frameAt(line, s, side * (PLATFORM_EDGE + 1.6), top + PLATFORM_TOP + 2.7);
      inside.add('metal', shapes.box(3.2, 0.12, 0.7, STEEL), at);
      inside.add(
        'sign',
        shapes.box(2.9, 0.16, 0.45, {
          color: light(0xe8fbff, 2.2),
          facade: [0.32, 0, 0, random.range(0, 100)],
        }),
        at.clone().multiply(place(0, 0, 0.12)),
      );
    }
  }
  // Waiting passengers, in loose groups along both platforms.
  for (const side of [1, -1]) {
    let s = s0 + random.range(3, 7);
    while (s < s1 - 3) {
      const group = random.int(1, 4);
      for (let g = 0; g < group; g++) {
        const u = side * random.range(PLATFORM_EDGE + 1, half - 1.2);
        const q = line.side(s + random.range(-1.2, 1.2), u);
        inside.include(
          figure(random, false),
          place(q[0], q[1], top + PLATFORM_TOP, random.range(0, Math.PI * 2)),
        );
      }
      s += random.range(5, 11);
    }
  }
}

/**
 * The escalator down from the platform: an inclined glazed tube on the
 * right of the line, dropping back along it from `s` at platform level to
 * the ground, with lit handrails and a small lit pavilion at its foot.
 * Returns where its foot is, for the street furniture.
 */
export function escalator(
  inside: Parts,
  outside: Parts,
  glass: Parts,
  line: Centreline,
  s: number,
  top: number,
  ground: number,
  side: 1 | -1,
): Vec2 {
  const rise = top + PLATFORM_TOP - ground;
  const run = rise / Math.tan((30 * Math.PI) / 180);
  const u = side * (STATION_HALF + 2.2);
  const a = line.side(s, u);
  const b = line.side(s - run, u);
  const heading = Math.atan2(a[1] - b[1], a[0] - b[0]);
  const slope = Math.atan2(rise, run);
  const length = Math.hypot(rise, run);
  // A frame at the foot, x up the slope.
  const foot = place(b[0], b[1], ground, heading);
  const incline = foot.clone().multiply(new Matrix4().makeRotationY(-slope));
  const width = 3.2;
  outside.add(
    'stone',
    shapes.box(length, width + 0.4, 0.6, CONCRETE),
    incline.clone().multiply(place(length / 2, 0, -0.6)),
  );
  inside.add(
    'rubber',
    shapes.box(length, 1.1, 0.12, DARK),
    incline.clone().multiply(place(length / 2, -0.7, 0)),
  );
  inside.add(
    'rubber',
    shapes.box(length, 1.1, 0.12, DARK),
    incline.clone().multiply(place(length / 2, 0.7, 0)),
  );
  for (const y of [-1.35, 0, 1.35]) {
    inside.add(
      'glow',
      shapes.box(length, 0.08, 0.06, { color: light(y === 0 ? WARM : LINE_CYAN, 3) }),
      incline.clone().multiply(place(length / 2, y, 1.0)),
    );
  }
  // The glazed tube: warm glass sides, dark ribs, a dark roof.
  for (const y of [-width / 2 - 0.2, width / 2 + 0.2]) {
    glass.add(
      'glow',
      shapes.box(length, 0.04, 2.6, { color: light(WARM, 0.09) }),
      incline.clone().multiply(place(length / 2, y, 0.1)),
    );
  }
  outside.add(
    'metal',
    shapes.box(length + 0.4, width + 0.7, 0.18, STEEL),
    incline.clone().multiply(place(length / 2, 0, 2.7)),
  );
  for (let x = 0.2; x < length; x += 2.4) {
    for (const y of [-width / 2 - 0.25, width / 2 + 0.25]) {
      outside.add(
        'metal',
        shapes.box(0.14, 0.14, 2.7, STEEL),
        incline.clone().multiply(place(x, y, 0)),
      );
    }
  }
  // The pavilion at its foot: a lit glass box with a dark roof and a sign.
  const pav = foot.clone().multiply(place(-2.6, 0, 0));
  inside.add('paving', shapes.box(6, 6, 0.12, { color: scale(srgb(0x8a8378), 0.55) }), pav);
  glass.add(
    'glow',
    shapes.box(0.05, 5.4, 3, { color: light(WARM, 0.22) }),
    pav.clone().multiply(place(-2.7, 0, 0.12)),
  );
  for (const y of [-2.7, 2.7]) {
    glass.add(
      'glow',
      shapes.box(5.4, 0.05, 3, { color: light(WARM, 0.22) }),
      pav.clone().multiply(place(0, y, 0.12)),
    );
  }
  outside.add(
    'metal',
    shapes.box(6.4, 6.4, 0.3, STEEL, 0.05),
    pav.clone().multiply(place(0, 0, 3.12)),
  );
  outside.add(
    'sign',
    shapes.box(0.12, 3.6, 0.5, { color: light(LINE_CYAN, 3), facade: [0.34, 0, 0, 7] }),
    pav.clone().multiply(place(-3.25, 0, 2.5)),
  );
  const [fx, fy] = [b[0] - Math.cos(heading) * 2.6, b[1] - Math.sin(heading) * 2.6];
  return [fx, fy];
}

// ---- Street life --------------------------------------------------------

const COATS = [0x1c1e24, 0x2a2c33, 0x3a3226, 0x23293a, 0x5a1e22, 0x6a6a70, 0x2e3a2c, 0x8a7a64];
const UMBRELLAS = [0xc8202a, 0xe8e8e8, 0x1a1a20, 0x1a1a20, 0x2a5ad0, 0xf0c020];

/** A person 1.6 to 1.85 m tall, facing +x, feet at the origin: coat, head, sometimes an umbrella. */
export function figure(random: Random, umbrella: boolean): AssetBuild {
  const parts = new Parts();
  const h = random.range(1.6, 1.85);
  const coat: Paint = { color: scale(srgb(random.pick(COATS)), random.range(0.8, 1.3)) };
  const body = shapes.lathe(
    [
      [0, 0],
      [0.15, 0],
      [0.19, h * 0.5],
      [0.21, h * 0.78],
      [0.12, h * 0.86],
      [0, h * 0.86],
    ],
    coat,
    7,
  );
  parts.add('paint', body, new Matrix4().makeScale(1, 1.25, 1));
  const head = shapes.lathe(
    [
      [0, 0],
      [0.09, 0.02],
      [0.1, 0.12],
      [0.07, 0.2],
      [0, 0.22],
    ],
    { color: scale(srgb(0xb08a6a), 0.7) },
    6,
  );
  parts.add('paint', head, place(0, 0, h * 0.86));
  if (umbrella) {
    const canopy = shapes.lathe(
      [
        [0, 0],
        [0.55, 0],
        [0.45, 0.12],
        [0, 0.3],
      ],
      { color: scale(srgb(random.pick(UMBRELLAS)), 0.8) },
      8,
    );
    parts.add('paint', canopy, place(0.1, 0, h + 0.25));
    parts.add('metal', shapes.cylinder(0.012, 0.7, STEEL, 4), place(0.1, 0, h - 0.4));
  }
  return { parts: parts.meshes, lights: [] };
}

const LEAVES = [0x1d3519, 0x22401c, 0x29461f, 0x1f3a24];

/**
 * A street tree in a round planter with a warm uplight at its foot, so the
 * crown reads at night: trunk, 2 rounded crown masses.
 */
export function tree(random: Random, height: number): AssetBuild {
  const parts = new Parts();
  parts.add('stone', shapes.cylinder(0.9, 0.45, CONCRETE_LIGHT, 10));
  parts.add('paving', shapes.cylinder(0.8, 0.5, { color: scale(srgb(0x2a2016), 0.6) }, 10));
  parts.add('stone', shapes.cylinder(0.12, height * 0.55, { color: srgb(0x2a2018) }, 6));
  const r = height * 0.3;
  for (const [dx, dz, k] of [
    [0, 0, 1],
    [random.range(-0.5, 0.5), r * 0.7, 0.7],
  ] as const) {
    const rr = r * k;
    const crown = shapes.lathe(
      [
        [0, 0],
        [rr * 0.8, rr * 0.3],
        [rr, rr * 0.95],
        [rr * 0.75, rr * 1.6],
        [0, rr * 1.9],
      ],
      { color: scale(srgb(random.pick(LEAVES)), random.range(1.1, 1.5)) },
      9,
    );
    parts.add('roof', crown, place(dx, 0, height * 0.45 + dz));
  }
  // Uplight in the planter's rim.
  parts.add('glow', shapes.box(0.25, 0.12, 0.06, { color: light(WARM, 7) }), place(0.55, 0, 0.45));
  return { parts: parts.meshes, lights: [] };
}
