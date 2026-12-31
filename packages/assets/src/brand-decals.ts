import { ShapeUtils, Vector2 } from 'three';
import { AssetBuilder } from './kit/build.ts';
import type { Paint, Vec3 } from './kit/mesh.ts';
import { MeshData, faceNormal } from './kit/mesh.ts';
import { scale } from './palette.ts';
import type { Brand } from './brand-data.ts';

/** Where a decal sits: `origin` is its centre; it reads along `right`, with `up` up; it faces right x up. */
export interface Placement {
  readonly origin: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  /** Which way along `right` a vehicle's front lies (1 or -1); chevrons and sweeps point that way. Default 1. */
  readonly forward?: 1 | -1;
}

export const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** A decal at `origin` facing along `normal`, with `up` as its up (z by default). */
export function facing(origin: Vec3, normal: Vec3, up: Vec3 = [0, 0, 1]): Placement {
  return { origin, right: cross3(up, normal), up };
}

/** On a flank of a vehicle facing +x: `side` +1 is the +y flank (reads toward -x), -1 the -y flank. */
export function onSide(side: 1 | -1, halfWidth: number, x: number, z: number): Placement {
  return { ...facing([x, side * halfWidth, z], [0, side, 0]), forward: side > 0 ? -1 : 1 };
}

/** On the rear of a vehicle facing +x, at x (the rear face), y, z. */
export function onRear(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [-1, 0, 0]);
}

/** On the front of a vehicle facing +x. */
export function onFront(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [1, 0, 0]);
}

/** On a roof, reading toward +x (so it reads right from the vehicle's right-hand side). */
export function onTop(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [0, 0, 1], [1, 0, 0]);
}

/** On a wall or board facing +y, reading left to right for someone looking at it (billboards, shop fronts). */
export function onWall(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [0, 1, 0]);
}

export type BrandDetail = 'ultra' | 'high' | 'standard' | 'low' | 'lowest';

export type AnyDetail = BrandDetail | 'full' | 'medium';

/** 0 ultra, 1 high, 2 standard, 3 low, 4 lowest. */
export function tierOf(detail: AnyDetail): number {
  switch (detail) {
    case 'ultra':
      return 0;
    case 'high':
    case 'full':
      return 1;
    case 'standard':
    case 'medium':
      return 2;
    case 'low':
      return 3;
    case 'lowest':
      return 4;
  }
}

/** Distance a decal stands proud of its surface, metres: more at range so it doesn't z-fight. */
export const LIFT = [0.004, 0.004, 0.005, 0.008, 0.012] as const;

export interface DecalOptions {
  /** Mark: put it on a pale plate (default true unless lit). */
  readonly plate?: boolean;
  /** Emissive sign colours ('glow') instead of paint. */
  readonly lit?: boolean;
  /** Lit brightness multiplier (default 1: marks 4x, panels 1.5x). */
  readonly intensity?: number;
  /** Paint mode, high and up: the accent is a small glow. */
  readonly neon?: boolean;
  /** Wordmark colour (default ink, or paper when lit or on a full-colour body). */
  readonly color?: 'ink' | 'primary' | 'secondary' | 'accent' | 'paper';
}

/** Where decals go: an AssetBuilder, or a vehicle's own paint, rubber and glow meshes. */
export type DecalSink =
  AssetBuilder | { readonly paint: MeshData; readonly rubber: MeshData; readonly glow: MeshData };

export type Group = 'paint' | 'rubber' | 'glow';

export type Vec2 = readonly [number, number];

export class Decals {
  readonly meshes: Record<Group, MeshData> = {
    paint: new MeshData(),
    rubber: new MeshData(),
    glow: new MeshData(),
  };
  private layer = 0;

  private readonly at: Placement;
  private readonly tier: number;

  constructor(at: Placement, tier: number) {
    this.at = at;
    this.tier = tier;
  }

  /** A polygon in the decal's (u right, v up) metres, each one a little above the last. */
  poly(pts: readonly Vec2[], color: Vec3, group: Group = 'paint'): void {
    if (pts.length < 3) {
      return;
    }
    const { origin, right, up } = this.at;
    const normal = cross3(right, up);
    const lift = (LIFT[this.tier] ?? 0.012) * (1 + this.layer++ * 0.5);
    const world = pts.map(([u, v]): Vec3 => [
      origin[0] + right[0] * u + up[0] * v + normal[0] * lift,
      origin[1] + right[1] * u + up[1] * v + normal[1] * lift,
      origin[2] + right[2] * u + up[2] * v + normal[2] * lift,
    ]);
    const paint: Paint = { color };
    const mesh = this.meshes[group];
    const emit = (i: number, j: number, k: number): void => {
      const a = i;
      let b = j;
      let c = k;
      const zero: Vec3 = [0, 0, 0];
      const p = world[a] ?? zero;
      const q = world[b] ?? zero;
      const r = world[c] ?? zero;
      // Wind counter-clockwise seen from the front, whatever order the points came in.
      const n = faceNormal(p, q, r);
      if (n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2] < 0) {
        [b, c] = [c, b];
      }
      const uv = (m: number): readonly [number, number] => pts[m] ?? [0, 0];
      mesh.tri(world[a] ?? zero, world[b] ?? zero, world[c] ?? zero, paint, [uv(a), uv(b), uv(c)]);
    };
    if (pts.length <= 4) {
      for (let i = 1; i + 1 < pts.length; i++) {
        emit(0, i, i + 1);
      }
      return;
    }
    const contour = pts.map(([x, y]) => new Vector2(x, y));
    for (const f of ShapeUtils.triangulateShape(contour, [])) {
      emit(f[0] ?? 0, f[1] ?? 0, f[2] ?? 0);
    }
  }

  flush(sink: DecalSink): void {
    for (const group of ['paint', 'rubber', 'glow'] as const) {
      const mesh = this.meshes[group];
      if (mesh.vertexCount === 0) {
        continue;
      }
      if (sink instanceof AssetBuilder) {
        sink.add(group, mesh);
      } else {
        sink[group].append(mesh);
      }
    }
  }
}

/** A colour block in a colour: used by everything at low detail. */
export function block(d: Decals, w: number, h: number, cu: number, cv: number, color: Vec3): void {
  d.poly(
    [
      [cu - w / 2, cv - h / 2],
      [cu + w / 2, cv - h / 2],
      [cu + w / 2, cv + h / 2],
      [cu - w / 2, cv + h / 2],
    ],
    color,
  );
}

/** Colours for a decal: paint, or lit signs. */
export interface Tones {
  readonly p: Vec3;
  readonly s: Vec3;
  readonly a: Vec3;
  readonly plate: Vec3;
  readonly group: Group;
  readonly accentGroup: Group;
}

export function luma(c: Vec3): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export function tones(brand: Brand, tier: number, opts: DecalOptions): Tones {
  const { primary, secondary, accent, paper } = brand.palette;
  if (opts.lit === true) {
    const k = opts.intensity ?? 1;
    const main = luma(primary) > 0.06 ? primary : luma(secondary) > 0.06 ? secondary : accent;
    return {
      p: scale(main, 4 * k),
      s: scale(main === accent ? paper : accent, 4 * k),
      a: scale(paper, 3 * k),
      plate: scale(paper, k),
      group: 'glow',
      accentGroup: 'glow',
    };
  }
  return {
    p: primary,
    s: secondary,
    a: accent,
    plate: paper,
    group: 'paint',
    accentGroup: opts.neon === true && tier <= 1 ? 'glow' : 'paint',
  };
}
