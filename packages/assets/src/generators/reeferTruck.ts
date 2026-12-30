/* eslint-disable @typescript-eslint/non-nullable-type-assertion-style, @typescript-eslint/no-non-null-assertion -- ring indices are in range by construction */
import type { AssetBuild } from '../kit/build.ts';
import type { AssetBuilder } from '../kit/build.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import {
  brandFor,
  livery,
  liveryFull,
  logoMark,
  onSide,
  wordmark,
  wordmarkWidth,
} from '../brands.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { truck, truckMount } from './truck.ts';
import { place } from '../kit/build.ts';
import { solidTube } from './vehicle-tube.ts';

/* ------------------------------------------------------------------ *
 * Where the body sits on the shared cab's rigid chassis. Everything
 * below is measured from these, so a longer frame or another cab only
 * changes this block.
 * ------------------------------------------------------------------ */

/** Rear and front faces of the insulated box (x, metres; +x is forward). */
/** Independent fleet cab colours: white, ivory, red, dark green, grey. */
const FLEET_CABS = [0xe6e6de, 0xd8d2b8, 0xa8322a, 0x1f4a38, 0x7b8387] as const;

const MOUNT = truckMount();
const BOX_REAR = MOUNT.frameRear;
const BOX_FRONT = MOUNT.cabBack - 0.08;
/** Half the box width. The cab is 2.4 m wide, the box 2.56. */
const BOX_HALF = 1.28;
/** Underside of the box (just over the frame top at 1.15) and its roof. */
const BOX_FLOOR = 1.2;
const BOX_ROOF = 3.86;
/** Rear axles and wheel radius of the rigid chassis, for the mudflaps. */
const AXLES = MOUNT.axles.filter((x) => x < 0);
const WHEEL_R = 0.54;
/** Refrigeration unit over the cab: x from the box front, z band. */
const UNIT_DEPTH = 0.74;
/** About 75% of the box width. */
const UNIT_HALF = 0.97;
/** Floor of the unit clears the ultra cab's roof fairing (3.05); lower levels sit on the plain roof. */
const UNIT_FLOOR = 3.1;
const UNIT_FLOOR_LOW = 2.92;
/** How far the unit's top sits under the box roof. */
const UNIT_BELOW_ROOF = 0.03;

type Level = 'ultra' | 'high' | 'standard' | 'low' | 'lowest';
const RANK: Record<Level, number> = { lowest: 0, low: 1, standard: 2, high: 3, ultra: 4 };

/* ------------------------------------------------------------------ *
 * Colours.
 * ------------------------------------------------------------------ */

const steel: Paint = { color: srgb(0x8f9a98) };
const chrome: Paint = { color: srgb(0xb4bdbb) };
const alu: Paint = { color: srgb(0x9aa3a3) };
const dark: Paint = { color: srgb(0x1c2326) };
const tread: Paint = { color: srgb(0x101517) };
const seal: Paint = { color: srgb(0x23292b) };
const hazard: Paint = { color: srgb(0xd9b02a) };
const amber: Paint = { color: light(0xffa43e, 1.1) };
const red: Paint = { color: light(0xff2a1c, 2), facade: [CarLamp.tail, 0, 0, 0] };
const cyan: Paint = { color: light(0x45d9e7, 0.8) };

type P2 = readonly [number, number];

/* ------------------------------------------------------------------ *
 * Mesh helpers.
 * ------------------------------------------------------------------ */

/** A convex polygon fanned into triangles that face `out`. */
function poly(mesh: MeshData, pts: readonly Vec3[], paint: Paint, out: Vec3): void {
  const a = pts[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < pts.length; i++) {
    let c = pts[i];
    let d = pts[i + 1];
    if (c === undefined || d === undefined) continue;
    const n = faceNormal(a, c, d);
    if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) [c, d] = [d, c];
    mesh.tri(a, c, d, paint, [
      [a[0] + a[1], a[2]],
      [c[0] + c[1], c[2]],
      [d[0] + d[1], d[2]],
    ]);
  }
}

/** A block, ccw faces out, with a smaller top (optional taper). Cheap: 5 or 6 faces. */
function block(
  mesh: MeshData,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  paint: Paint,
  options: { bottom?: boolean; skip?: readonly ('x0' | 'x1' | 'y0' | 'y1')[] } = {},
): void {
  const skip = options.skip ?? [];
  const f = (name: 'x0' | 'x1' | 'y0' | 'y1', pts: Vec3[], out: Vec3): void => {
    if (!skip.includes(name)) poly(mesh, pts, paint, out);
  };
  f(
    'x1',
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x1, y0, z1],
    ],
    [1, 0, 0],
  );
  f(
    'x0',
    [
      [x0, y0, z0],
      [x0, y1, z0],
      [x0, y1, z1],
      [x0, y0, z1],
    ],
    [-1, 0, 0],
  );
  f(
    'y1',
    [
      [x0, y1, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [0, 1, 0],
  );
  f(
    'y0',
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ],
    [0, -1, 0],
  );
  poly(
    mesh,
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    paint,
    [0, 0, 1],
  );
  if (options.bottom === true)
    poly(
      mesh,
      [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y1, z0],
        [x0, y1, z0],
      ],
      paint,
      [0, 0, -1],
    );
}

/** A ring of segments around the box section: points, normals and a tag. */
interface Seg {
  readonly a: P2;
  readonly b: P2;
  readonly na: P2;
  readonly nb: P2;
  readonly tag: 'sill' | 'wall' | 'shoulder' | 'roof';
}

interface ShellSpec {
  readonly x0: number;
  readonly x1: number;
  readonly yc?: number;
  readonly hw: number;
  readonly zb: number;
  readonly zt: number;
  /** Top corner radius. */
  readonly rt: number;
  /** Bottom chamfer, 0 for none. */
  readonly cb: number;
  /** Segments around each top corner, 0 for a sharp one. */
  readonly arc: number;
  /** End edge radii (rear, front) and how many steps round them. */
  readonly reR: number;
  readonly reF: number;
  readonly steps: number;
  readonly capR: boolean;
  readonly capF: boolean;
}

function ringSegs(s: ShellSpec, d: number): Seg[] {
  const hw = s.hw - d;
  const zb = s.zb + d;
  const zt = s.zt - d;
  const rt = s.arc > 0 ? Math.max(s.rt - d, 0.015) : 0;
  const cb = s.cb > 0 ? Math.max(s.cb - d, 0.012) : 0;
  const right: Seg[] = [];
  const wallBottom = zb + cb;
  if (cb > 0)
    right.push({
      a: [hw - cb, zb],
      b: [hw, wallBottom],
      na: [Math.SQRT1_2, -Math.SQRT1_2],
      nb: [Math.SQRT1_2, -Math.SQRT1_2],
      tag: 'sill',
    });
  right.push({ a: [hw, wallBottom], b: [hw, zt - rt], na: [1, 0], nb: [1, 0], tag: 'wall' });
  const arcs: Seg[] = [];
  for (let k = 0; k < s.arc; k++) {
    const t0 = (Math.PI / 2) * (k / s.arc);
    const t1 = (Math.PI / 2) * ((k + 1) / s.arc);
    arcs.push({
      a: [hw - rt + rt * Math.cos(t0), zt - rt + rt * Math.sin(t0)],
      b: [hw - rt + rt * Math.cos(t1), zt - rt + rt * Math.sin(t1)],
      na: [Math.cos(t0), Math.sin(t0)],
      nb: [Math.cos(t1), Math.sin(t1)],
      tag: 'shoulder',
    });
  }
  const mirror = (g: Seg): Seg => ({
    a: [-g.b[0], g.b[1]],
    b: [-g.a[0], g.a[1]],
    na: [-g.nb[0], g.nb[1]],
    nb: [-g.na[0], g.na[1]],
    tag: g.tag,
  });
  const roof: Seg = {
    a: [hw - rt, zt],
    b: [-(hw - rt), zt],
    na: [0, 1],
    nb: [0, 1],
    tag: 'roof',
  };
  return [
    ...right,
    ...arcs,
    roof,
    ...[...arcs].reverse().map(mirror),
    ...[...right].reverse().map(mirror),
  ];
}

interface Station {
  readonly x: number;
  readonly d: number;
  /** Sine and cosine of the roll angle: the end faces tilt as the edge turns. */
  readonly sin: number;
  readonly cos: number;
  readonly dir: number;
  readonly rolled: boolean;
}

/**
 * A rounded, swept box along x: the cross-section is a rounded rectangle
 * (chamfered below), the ends roll in like a pillow's edge, and normals
 * are analytic so the shoulders read round without extra faces.
 */
function shell(
  mesh: MeshData,
  s: ShellSpec,
  paint: (tag: Seg['tag'], rolled: boolean) => Paint,
): void {
  const st: Station[] = [];
  const rolls = (re: number, dir: number): Station[] => {
    if (re <= 0) return [{ x: dir < 0 ? s.x0 : s.x1, d: 0, sin: 0, cos: 1, dir, rolled: false }];
    const out: Station[] = [];
    for (let j = 0; j <= s.steps; j++) {
      const t = (Math.PI / 2) * (1 - j / s.steps);
      const x = dir < 0 ? s.x0 + re * (1 - Math.sin(t)) : s.x1 - re * (1 - Math.sin(t));
      out.push({
        x,
        d: re * (1 - Math.cos(t)),
        sin: Math.sin(t),
        cos: Math.cos(t),
        dir,
        rolled: j < s.steps,
      });
    }
    return dir < 0 ? out : out.reverse();
  };
  st.push(...rolls(s.reR, -1), ...rolls(s.reF, 1));
  const yc = s.yc ?? 0;
  for (let i = 0; i + 1 < st.length; i++) {
    const p = st[i] as Station;
    const q = st[i + 1] as Station;
    const rp = ringSegs(s, p.d);
    const rq = ringSegs(s, q.d);
    for (let j = 0; j < rp.length; j++) {
      const g = rp[j] as Seg;
      const h = rq[j] as Seg;
      const pos = (c: Station, u: P2): Vec3 => [c.x, yc + u[0], u[1]];
      const nrm = (c: Station, n: P2): Vec3 => [c.dir * c.sin, n[0] * c.cos, n[1] * c.cos];
      const v: Vec3[] = [pos(p, g.a), pos(p, g.b), pos(q, h.b), pos(q, h.a)];
      const n: Vec3[] = [nrm(p, g.na), nrm(p, g.nb), nrm(q, h.nb), nrm(q, h.na)];
      const flat = faceNormal(v[0] as Vec3, v[1] as Vec3, v[2] as Vec3);
      const avg: Vec3 = [n[0]![0] + n[2]![0], n[0]![1] + n[2]![1], n[0]![2] + n[2]![2]];
      const order =
        flat[0] * avg[0] + flat[1] * avg[1] + flat[2] * avg[2] >= 0
          ? [0, 1, 2, 0, 2, 3]
          : [0, 2, 1, 0, 3, 2];
      const colour = paint(g.tag, p.rolled || q.rolled);
      for (const k of order)
        mesh.vertex(v[k] as Vec3, n[k] as Vec3, [(v[k] as Vec3)[0], (v[k] as Vec3)[2]], colour);
    }
  }
  const cap = (c: Station, dir: number, colour: Paint): void => {
    const ring = ringSegs(s, c.d);
    const pts: Vec3[] = ring.map((g): Vec3 => [c.x, yc + g.a[0], g.a[1]]);
    const last = ring.at(-1) as Seg;
    pts.push([c.x, yc + last.b[0], last.b[1]]);
    for (let i = 1; i + 1 < pts.length; i++)
      poly(mesh, [pts[0] as Vec3, pts[i] as Vec3, pts[i + 1] as Vec3], colour, [dir, 0, 0]);
  };
  if (s.capR) cap(st[0] as Station, -1, paint('wall', false));
  if (s.capF) cap(st.at(-1) as Station, 1, paint('wall', false));
}

/* ------------------------------------------------------------------ *
 * The generator.
 * ------------------------------------------------------------------ */

/** A rigid refrigerated truck on the shared cab, facing +X. */
export function reeferTruck(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  const level: Level = detail;
  const rank = RANK[level];
  // Food brands: dairy, grocery or frozen. One swap point for the whole livery.
  const brand = brandFor('food', seed);
  const random = new Random(seed + 4217);
  // Fleet variety, drawn from its own stream so the rest of the seed keeps its look.
  const mix = new Random(seed * 31 + 977);
  const fullBody = brand.livery.style === 'full' || (seed + 1) % 3 === 0;
  const cabIndependent = !fullBody && seed % 3 === 1;
  const fleetCab = FLEET_CABS[Math.floor(seed / 3) % FLEET_CABS.length] ?? 0xe4e2d8;
  const steelUnit = mix.float() < 0.5;
  const deflector = mix.float() < 0.45;
  const b = truck(detail, cabIndependent ? fleetCab : brand.hex[0], seed);

  const tint = random.range(0.95, 1.04);
  const panel: Paint = {
    color: scale(fullBody ? brand.palette.primary : brand.bodyColor, tint),
  };
  const trim: Paint = { color: scale(srgb(0xa6aeab), random.range(0.92, 1.06)) };
  const seam: Paint = { color: scale(panel.color, 0.8) };
  const band: Paint = { color: brand.palette.primary };
  const accent: Paint = { color: brand.palette.secondary };
  const bandDark: Paint = { color: scale(band.color, 0.55) };

  const body = new MeshData();
  const metal = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();

  // Seed variety that stays inside the type's outline.
  const roof = BOX_ROOF + random.range(-0.05, 0.05);
  const hasLift = random.float() < 0.45;
  const solar = random.float() < 0.4;
  const unitBig = random.float() < 0.5;
  const unitDepth = UNIT_DEPTH + (unitBig ? 0.08 : 0);
  const unitRoof = roof - UNIT_BELOW_ROOF;
  const logoScale = random.range(0.92, 1.1);
  const logoX = random.range(-0.25, 0.25);

  // ---- Insulated box: smooth panels, rolled corners, aluminium caps. ----
  const spec: ShellSpec = {
    x0: BOX_REAR,
    x1: BOX_FRONT,
    hw: BOX_HALF,
    zb: BOX_FLOOR,
    zt: roof,
    rt: 0.17,
    cb: rank >= 2 ? 0.07 : 0,
    arc: [0, 1, 1, 2, 4][rank] ?? 1,
    reR: rank >= 2 ? 0.1 : 0,
    reF: rank >= 2 ? 0.1 : 0,
    steps: [1, 1, 1, 2, 3][rank] ?? 1,
    capR: true,
    capF: true,
  };
  shell(body, spec, (tag, rolled) => {
    if (tag === 'sill') return dark;
    if (rolled) return trim;
    return panel;
  });

  // ---- Flat livery and panel graphics on both flanks. ----
  const centre = (BOX_REAR + BOX_FRONT) / 2;
  const half = (BOX_FRONT - BOX_REAR) / 2;
  const wall = BOX_HALF;
  for (const s of [-1, 1] as const) {
    // Reads left to right as seen from outside: u runs from the viewer's left.
    const X = (u: number): number => centre + (s < 0 ? u : -u);
    const flank = (pts: readonly P2[], paint: Paint, lift = 0.006, mesh = body): void => {
      const y = s * (wall + lift);
      poly(
        mesh,
        pts.map(([u, z]): Vec3 => [X(u), y, z]),
        paint,
        [0, s, 0],
      );
    };
    const lo = -half + 0.14;
    const hi = half - 0.14;
    const sink = { paint: body, rubber, glow };
    // The brand's own livery over the lower flank, then its mark and name.
    const flankAt = onSide(s, wall, centre, 1.95);
    if (fullBody && brand.livery.style !== 'full')
      liveryFull(brand, sink, flankAt, (hi - lo) * 0.98, 0.25, level);
    else livery(brand, sink, flankAt, (hi - lo) * 0.98, 0.9, level);
    const markSize = 0.82 * logoScale;
    const nameH = 0.3;
    const nameW = rank >= 1 ? wordmarkWidth(brand, nameH) : 0;
    const gap = rank >= 1 ? 0.22 : 0;
    const total = markSize + gap + nameW;
    const u0 = logoX - total / 2;
    if (rank >= 2)
      logoMark(brand, sink, onSide(s, wall, X(u0 + markSize / 2), 3.0), markSize, level, {
        plate: fullBody,
      });
    if (rank >= 2)
      wordmark(
        brand,
        sink,
        onSide(s, wall, X(u0 + markSize + gap + nameW / 2), 3.0),
        nameH,
        level,
        fullBody ? { color: 'paper' } : {},
      );
    // Panel joints and a rubbing rail.
    if (rank >= 3) {
      const joints = rank === 4 ? 5 : 3;
      for (let i = 1; i <= joints; i++) {
        const u = lo + ((hi - lo) * i) / (joints + 1);
        flank(
          [
            [u, 1.58],
            [u + 0.018, 1.58],
            [u + 0.018, 3.55],
            [u, 3.55],
          ],
          seam,
          0.003,
        );
      }
    }
    if (rank >= 3)
      flank(
        [
          [lo, 1.5],
          [hi, 1.5],
          [hi, 1.55],
          [lo, 1.55],
        ],
        alu,
        0.01,
      );
    // Amber side markers along the sill.
    if (rank >= 2) {
      const us = rank >= 3 ? [lo + 0.1, -0.9, 0.9, hi - 0.25] : [lo + 0.1, 0.9];
      for (const u of us)
        flank(
          [
            [u, 1.3],
            [u + 0.16, 1.3],
            [u + 0.16, 1.36],
            [u, 1.36],
          ],
          amber,
          0.014,
          glow,
        );
    }
  }

  // ---- Rear: doors, locking bars, lamps, underrun bar, tail lift. ----
  rearEnd(b, body, metal, rubber, glow, {
    rank,
    roof,
    panel,
    seam,
    trim,
    hasLift,
    band,
    accent,
    bandDark,
  });

  // ---- Refrigeration unit above the cab, on the box front. ----
  unit(b, body, metal, rubber, glow, {
    rank,
    depth: unitDepth,
    roofZ: unitRoof,
    panel,
    trim,
    band,
    seam,
    housing: steelUnit ? srgb(0x9aa3a2) : srgb(0xe8eae6),
    deflector: deflector && rank >= 3,
  });

  // Front marker lamps at the box's top corners, either side of the unit.
  for (const s of rank >= 2 ? ([-1, 1] as const) : [])
    poly(
      glow,
      [
        [BOX_FRONT + 0.004, s * 1.12, roof - 0.2],
        [BOX_FRONT + 0.004, s * 1.12 + s * 0.12, roof - 0.2],
        [BOX_FRONT + 0.004, s * 1.12 + s * 0.12, roof - 0.14],
        [BOX_FRONT + 0.004, s * 1.12, roof - 0.14],
      ],
      amber,
      [1, 0, 0],
    );

  // ---- Roof solar panel on some seeds: a quiet retrofit. ----
  if (solar && rank >= 2) {
    const sx0 = -3.9;
    const sx1 = 0.9;
    const z = roof + 0.001;
    poly(
      body,
      [
        [sx0, -0.7, z],
        [sx1, -0.7, z],
        [sx1, 0.7, z],
        [sx0, 0.7, z],
      ],
      { color: srgb(0x1b2a3a) },
      [0, 0, 1],
    );
    if (rank >= 3)
      for (let i = 1; i < 4; i++) {
        const x = sx0 + ((sx1 - sx0) * i) / 4;
        poly(
          body,
          [
            [x, -0.7, z + 0.002],
            [x + 0.03, -0.7, z + 0.002],
            [x + 0.03, 0.7, z + 0.002],
            [x, 0.7, z + 0.002],
          ],
          { color: srgb(0x6a7a86) },
          [0, 0, 1],
        );
      }
  }

  // ---- Mudguards over both rear axles, and mudflaps. ----
  if (rank >= 2) {
    const n = [0, 0, 3, 4, 8][rank] ?? 3;
    for (const s of [-1, 1] as const) {
      for (const ax of AXLES) {
        const at = (r: number, k: number): P2 => {
          return [
            ax + r * Math.cos(Math.PI * 0.06 + ((Math.PI * 0.88) / n) * k),
            Math.min(
              WHEEL_R + r * Math.sin(Math.PI * 0.06 + ((Math.PI * 0.88) / n) * k),
              BOX_FLOOR - 0.01,
            ),
          ];
        };
        for (let k = 0; k < n; k++) {
          const [ax0, az0] = at(0.64, k);
          const [bx0, bz0] = at(0.64, k + 1);
          const [ax1, az1] = at(0.72, k);
          const [bx1, bz1] = at(0.72, k + 1);
          const yo = s * (BOX_HALF - 0.03);
          const yi = s * 0.98;
          // Outer lip, facing out.
          poly(
            rubber,
            [
              [ax0, yo, az0],
              [bx0, yo, bz0],
              [bx1, yo, bz1],
              [ax1, yo, az1],
            ],
            dark,
            [0, s, 0],
          );
          // Liner facing the tyre.
          if (rank >= 3)
            poly(
              rubber,
              [
                [ax0, yi, az0],
                [bx0, yi, bz0],
                [bx0, yo, bz0],
                [ax0, yo, az0],
              ],
              tread,
              [ax - (ax0 + bx0) / 2, 0, WHEEL_R - (az0 + bz0) / 2],
            );
        }
      }
    }
  }
  if (rank >= 3) {
    for (const s of [-1, 1] as const) {
      const x = (AXLES.at(-1) ?? -3.1) - WHEEL_R - 0.12;
      block(rubber, x, x + 0.03, s * 0.78, s * 1.12, 0.3, 0.78, tread);
    }
  }
  // Fuel tank hangers (ultra): straps from the cab's tank up to the box floor.
  if (rank >= 4) {
    for (const x of [0.3, 1.14])
      block(metal, x - 0.03, x + 0.03, -1.06, -0.66, 0.82, BOX_FLOOR, steel, { skip: ['y0'] });
  }

  b.add('paint', body).add('metal', metal).add('rubber', rubber).add('glow', glow);
  return b.build();
}

/* ------------------------------------------------------------------ *
 * Rear end.
 * ------------------------------------------------------------------ */

interface RearOptions {
  readonly rank: number;
  readonly roof: number;
  readonly panel: Paint;
  readonly seam: Paint;
  readonly trim: Paint;
  readonly hasLift: boolean;
  readonly band: Paint;
  readonly accent: Paint;
  readonly bandDark: Paint;
}

function rearEnd(
  b: AssetBuilder,
  body: MeshData,
  metal: MeshData,
  rubber: MeshData,
  glow: MeshData,
  o: RearOptions,
): void {
  const { rank } = o;
  const x = BOX_REAR;
  const out: Vec3 = [-1, 0, 0];
  const flat = (
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    paint: Paint,
    off: number,
    mesh = body,
  ): void => {
    poly(
      mesh,
      [
        [x - off, y0, z0],
        [x - off, y1, z0],
        [x - off, y1, z1],
        [x - off, y0, z1],
      ],
      paint,
      out,
    );
  };
  const zd0 = BOX_FLOOR + 0.2;
  const zd1 = o.roof - 0.18;
  const lamp = (side: number, z0: number, z1: number, paint: Paint, ya = 1.04, yb = 1.18): void => {
    flat(side * ya, side * yb, z0, z1, paint, 0.013, glow);
  };

  // Seal frame around both doors, then the leaves.
  if (rank >= 1) flat(-1.1, 1.1, zd0 - 0.04, zd1 + 0.04, seal, 0.004, rubber);
  if (rank >= 3) {
    if (rank >= 4) {
      for (const s of [-1, 1] as const)
        b.add('paint', blockMesh(0.05, 0.97, zd1 - zd0, o.panel), moveBy(x - 0.05, s * 0.505, zd0));
    } else {
      flat(-1.05, 1.05, zd0, zd1, o.panel, 0.012);
    }
    // Centre flap seal and door seam.
    flat(-0.04, 0.04, zd0, zd1, seal, rank >= 4 ? 0.057 : 0.016, rubber);
  } else if (rank >= 1) {
    flat(0.0, 0.025, zd0, zd1, seal, 0.01, rubber);
  }

  // Locking bars: long vertical rods with a cam handle and keepers.
  if (rank >= 2) {
    const bars = [-0.88, -0.22, 0.22, 0.88];
    for (const y of bars) {
      if (rank >= 4) {
        metal.append(
          solidTube(
            [
              [x - 0.085, y, zd0 + 0.04],
              [x - 0.085, y, zd1 - 0.04],
            ],
            0.026,
            chrome,
            8,
          ),
        );
        // Keepers at both ends, a cam lever and three retaining brackets.
        for (const z of [zd0 + 0.015, zd1 - 0.085])
          block(metal, x - 0.1, x - 0.055, y - 0.045, y + 0.045, z, z + 0.07, steel);
        const lever = Math.abs(y) > 0.5 ? 0.12 : -0.12;
        block(
          metal,
          x - 0.115,
          x - 0.095,
          y + Math.min(0, lever),
          y + Math.max(0, lever) + 0.02,
          2.24,
          2.3,
          steel,
        );
        for (const z of [zd0 + 0.5, (zd0 + zd1) / 2 + 0.3, zd1 - 0.45])
          block(metal, x - 0.095, x - 0.06, y - 0.03, y + 0.03, z, z + 0.05, steel);
      } else {
        flat(y - 0.02, y + 0.02, zd0 + 0.03, zd1 - 0.03, chrome, rank >= 3 ? 0.03 : 0.02, metal);
      }
    }
  }
  // Hinge barrels down the outer edges.
  if (rank >= 4) {
    for (const s of [-1, 1] as const) {
      metal.append(
        solidTube(
          [
            [x - 0.065, s * 1.02, zd0 + 0.05],
            [x - 0.065, s * 1.02, zd1 - 0.05],
          ],
          0.028,
          alu,
          6,
        ),
      );
    }
  } else if (rank === 3) {
    for (const s of [-1, 1] as const) flat(s, s * 1.045, zd0, zd1, o.trim, 0.02);
  }

  // Lamp clusters on the rear corner posts: reverse, indicator and tail.
  for (const s of [-1, 1] as const) {
    const role = s > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight;
    if (rank >= 2) flat(s * 1.02, s * 1.2, 1.32, 2.0, seal, 0.008, rubber);
    if (rank >= 3) {
      lamp(s, 1.38, 1.5, { color: light(0xffffff, 0.12), facade: [CarLamp.reverse, 0, 0, 0] });
      lamp(s, 1.54, 1.66, { color: light(0xffa020, 0.15), facade: [role, 0, 0, 0] });
      lamp(s, 1.7, 1.94, red);
    } else {
      lamp(s, 1.4, 1.9, red, 1.04, 1.18);
    }
    // Upper marker lamps in the roof corners.
    if (rank >= 3) flat(s * 1.04, s * 1.16, o.roof - 0.2, o.roof - 0.14, red, 0.012, glow);
  }
  // Number plate recess below the doors.
  if (rank >= 2) flat(-0.26, 0.26, zd0 - 0.2, zd0 - 0.06, { color: srgb(0xcfd0c4) }, 0.014);

  // Underrun bar, or a folded tail lift in its place.
  if (o.hasLift && rank >= 1) {
    const px = x - 0.1;
    if (rank >= 4) {
      b.add('metal', blockMesh(0.07, 2.2, 0.52, steel), moveBy(px, 0, 0.64));
      // Hazard stripes across the folded platform's edge.
      for (let i = 0; i < 8; i++) {
        const y = -1.0 + i * 0.25;
        poly(
          rubber,
          [
            [px - 0.037, y, 0.68],
            [px - 0.037, y + 0.12, 0.68],
            [px - 0.037, y + 0.22, 1.12],
            [px - 0.037, y + 0.1, 1.12],
          ],
          i % 2 === 0 ? hazard : tread,
          out,
        );
      }
      for (const s of [-1, 1] as const) {
        b.add('metal', blockMesh(0.14, 0.1, 0.62, dark), moveBy(x - 0.07, s * 1.1, 0.58));
        metal.append(
          solidTube(
            [
              [x - 0.1, s, 0.7],
              [x - 0.04, s, 1.12],
            ],
            0.03,
            chrome,
            6,
          ),
        );
      }
    } else if (rank >= 2) {
      block(metal, px - 0.035, px + 0.035, -1.1, 1.1, 0.64, 1.16, steel);
      for (let i = 0; i < (rank >= 3 ? 8 : 4); i++) {
        const y = rank >= 3 ? -1.0 + i * 0.25 : -1.0 + i * 0.5;
        const w = rank >= 3 ? 0.12 : 0.25;
        poly(
          rubber,
          [
            [px - 0.037, y, 0.68],
            [px - 0.037, y + w, 0.68],
            [px - 0.037, y + w + 0.1, 1.12],
            [px - 0.037, y + 0.1, 1.12],
          ],
          i % 2 === 0 ? hazard : tread,
          out,
        );
      }
    } else {
      flat(-1.1, 1.1, 0.66, 1.15, hazard, 0.1, metal);
    }
  } else if (rank >= 3) {
    if (rank >= 4) {
      metal.append(
        solidTube(
          [
            [x - 0.12, -1.12, 0.7],
            [x - 0.12, 1.12, 0.7],
          ],
          0.055,
          steel,
          8,
        ),
      );
      for (const s of [-1, 1] as const) {
        block(rubber, x - 0.2, x - 0.05, s * 1.1, s * 1.18 + (s < 0 ? -0.0 : 0), 0.62, 0.78, tread);
        block(metal, x - 0.13, x - 0.03, s * 0.92 - 0.04, s * 0.92 + 0.04, 0.7, 1.15, steel);
      }
    } else {
      flat(-1.12, 1.12, 0.64, 0.74, steel, 0.1, metal);
    }
  }
}

/* ------------------------------------------------------------------ *
 * Refrigeration unit.
 * ------------------------------------------------------------------ */

interface UnitOptions {
  readonly rank: number;
  readonly depth: number;
  readonly roofZ: number;
  readonly panel: Paint;
  readonly trim: Paint;
  readonly band: Paint;
  readonly seam: Paint;
  readonly housing: Vec3;
  readonly deflector: boolean;
}

function unit(
  b: AssetBuilder,
  body: MeshData,
  metal: MeshData,
  rubber: MeshData,
  glow: MeshData,
  o: UnitOptions,
): void {
  const { rank } = o;
  const x0 = BOX_FRONT - 0.02;
  const x1 = BOX_FRONT + o.depth;
  const z0 = rank >= 2 ? UNIT_FLOOR : UNIT_FLOOR_LOW;
  const z1 = o.roofZ;
  const hw = UNIT_HALF;
  const housing: Paint = { color: scale(o.housing, 0.95) };
  if (rank >= 2) {
    shell(
      body,
      {
        x0,
        x1,
        hw,
        zb: z0,
        zt: z1,
        rt: 0.2,
        cb: 0,
        arc: [0, 0, 1, 2, 4][rank] ?? 1,
        reR: 0,
        reF: 0.16,
        steps: rank >= 4 ? 3 : 1,
        capR: false,
        capF: true,
      },
      (tag, rolled) => (rolled || tag === 'shoulder' ? o.trim : housing),
    );
  } else if (rank === 1) {
    block(body, x0, x1, -hw, hw, z0, z1, housing, { skip: ['x0'] });
  } else {
    poly(
      body,
      [
        [x1, -hw, z0],
        [x1, hw, z0],
        [x1, hw, z1],
        [x1, -hw, z1],
      ],
      housing,
      [1, 0, 0],
    );
    poly(
      body,
      [
        [x0, -hw, z1],
        [x1, -hw, z1],
        [x1, hw, z1],
        [x0, hw, z1],
      ],
      housing,
      [0, 0, 1],
    );
  }
  if (o.deflector) {
    // A dark raked deflector on the unit's roof: tall at the box, down to the nose.
    const dz = 0.2;
    const xa = x0 + 0.06;
    const xb = x1 - 0.08;
    const dw = hw - 0.12;
    const dk: Paint = { color: srgb(0x1c2326) };
    poly(
      rubber,
      [
        [xa, -dw, z1 + dz],
        [xa, dw, z1 + dz],
        [xb, dw, z1],
        [xb, -dw, z1],
      ],
      dk,
      [0.5, 0, 1],
    );
    for (const sd of [-1, 1] as const)
      poly(
        rubber,
        [
          [xa, sd * dw, z1],
          [xb, sd * dw, z1],
          [xa, sd * dw, z1 + dz],
        ],
        dk,
        [0, sd, 0],
      );
  }
  const xf = x1 + 0.006;
  const front: Vec3 = [1, 0, 0];
  const fz0 = z0 + 0.09;
  const fz1 = z1 - 0.09;
  // Condenser grille: a dark field with a pale louvre band and a fan hint.
  if (rank >= 1) {
    poly(
      rubber,
      [
        [xf, -hw + 0.1, fz0],
        [xf, hw - 0.1, fz0],
        [xf, hw - 0.1, fz1],
        [xf, -hw + 0.1, fz1],
      ],
      seal,
      front,
    );
  }
  if (rank >= 2) {
    // Fan guard: a ring with a hub, on the left of the grille.
    const fcy = -0.34;
    const fcz = (fz0 + fz1) / 2;
    const fr = Math.min((fz1 - fz0) / 2 - 0.03, 0.3);
    const n = rank >= 4 ? 14 : rank >= 3 ? 10 : 6;
    const ringPts = (r: number, x: number): Vec3[] =>
      Array.from({ length: n + 1 }, (_, i): Vec3 => {
        const a = (i / n) * Math.PI * 2;
        return [x, fcy + r * Math.cos(a), fcz + r * Math.sin(a)];
      });
    if (rank >= 4) {
      metal.append(solidTube(ringPts(fr, xf + 0.012), 0.012, steel, 5));
      metal.append(solidTube(ringPts(fr * 0.62, xf + 0.012), 0.008, steel, 4));
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        metal.append(
          solidTube(
            [
              [xf + 0.012, fcy, fcz],
              [xf + 0.012, fcy + fr * Math.cos(a), fcz + fr * Math.sin(a)],
            ],
            0.007,
            steel,
            4,
          ),
        );
      }
      // Blades behind the guard: dark wedges around a hub.
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2;
        const a2 = a + 0.5;
        poly(
          rubber,
          [
            [xf + 0.004, fcy, fcz],
            [xf + 0.004, fcy + fr * 0.93 * Math.cos(a), fcz + fr * 0.93 * Math.sin(a)],
            [xf + 0.004, fcy + fr * 0.93 * Math.cos(a2), fcz + fr * 0.93 * Math.sin(a2)],
          ],
          tread,
          front,
        );
      }
      b.add(
        'metal',
        blockMesh(0.04, 0.09, 0.09, chrome),
        moveBy(xf + 0.002, fcy - 0.045, fcz - 0.045),
      );
    } else {
      poly(metal, ringPts(fr, xf + 0.006).slice(0, n), { color: srgb(0x5b6667) }, front);
      if (rank >= 3) poly(rubber, ringPts(fr * 0.6, xf + 0.012).slice(0, n), tread, front);
    }
    // Louvres to the right of the fan.
    const louvres = rank >= 4 ? 7 : rank >= 3 ? 4 : 2;
    for (let i = 0; i < louvres; i++) {
      const z = fz0 + 0.03 + ((fz1 - fz0 - 0.1) * i) / Math.max(louvres - 1, 1);
      if (rank >= 4) block(metal, x1 - 0.005, x1 + 0.04, 0.14, hw - 0.14, z, z + 0.035, steel);
      else
        poly(
          metal,
          [
            [xf + 0.004, 0.14, z],
            [xf + 0.004, hw - 0.14, z],
            [xf + 0.004, hw - 0.14, z + 0.04],
            [xf + 0.004, 0.14, z + 0.04],
          ],
          steel,
          front,
        );
    }
  }
  // Electric stand-by retrofit: a cyan status bar and a plug box on the side.
  if (rank >= 2)
    poly(
      glow,
      [
        [xf + 0.002, -hw + 0.16, z0 + 0.025],
        [xf + 0.002, -hw + 0.52, z0 + 0.025],
        [xf + 0.002, -hw + 0.52, z0 + 0.06],
        [xf + 0.002, -hw + 0.16, z0 + 0.06],
      ],
      cyan,
      front,
    );
  if (rank >= 3) {
    // Raked deflector fairing on the unit's roof edge and a side service door.
    const sy = hw + 0.003;
    for (const s of [-1, 1] as const)
      poly(
        rubber,
        [
          [x0 + 0.1, s * sy, z0 + 0.12],
          [x1 - 0.12, s * sy, z0 + 0.12],
          [x1 - 0.12, s * sy, z1 - 0.12],
          [x0 + 0.1, s * sy, z1 - 0.12],
        ],
        { color: scale(o.panel.color, 0.72) },
        [0, s, 0],
      );
  }
  if (rank >= 4) {
    // Drain pipes and a small stack down the unit's sides.
    for (const s of [-1, 1] as const)
      metal.append(
        solidTube(
          [
            [x1 - 0.08, s * (hw + 0.01), z0],
            [x1 - 0.08, s * (hw + 0.04), z0 - 0.12],
          ],
          0.02,
          steel,
          5,
        ),
      );
  }
}

/* ------------------------------------------------------------------ *
 * Small kit helpers for parts added through the builder.
 * ------------------------------------------------------------------ */

function blockMesh(w: number, d: number, h: number, paint: Paint): MeshData {
  const m = new MeshData();
  block(m, -w / 2, w / 2, -d / 2, d / 2, 0, h, paint);
  return m;
}

function moveBy(x: number, y: number, z: number): ReturnType<typeof place> {
  return place(x, y, z);
}
