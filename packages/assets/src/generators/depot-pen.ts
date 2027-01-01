/**
 * The pen a depot's shed and yard are drawn with: faces in a frame of
 * (along, across, up) placed in city space. A face takes a plain colour, or a
 * `Skin`: the paint the facade shader reads (brick, dressed stone, a grid of
 * windows), with uvs in metres on the wall so the shader's courses tile.
 */
import { GLYPHS, glyphRects } from '../brand-livery.ts';
import type { MeshData, Paint, Vec3 } from '../kit/mesh.ts';

export type P3 = readonly [number, number, number];
/** A wall's outward direction in the shed frame, (along, across). */
export type Out = readonly [number, number];
export const FRONT: Out = [1, 0];
export const BACK: Out = [-1, 0];
export const LEFT: Out = [0, 1];
export const RIGHT: Out = [0, -1];

/** Paint for the facade shader, and the wall distance `s` at which its uv.x is 0. */
export interface Skin {
  readonly paint: Paint;
  readonly u0: number;
}

/** What a face is drawn in: a flat colour or a skin. */
export type Colour = Vec3 | Skin;

function skinned(colour: Colour): colour is Skin {
  return 'paint' in colour;
}

const paintOf = (colour: Colour): Paint => (skinned(colour) ? colour.paint : { color: colour });

type Uv3 = readonly [
  readonly [number, number],
  readonly [number, number],
  readonly [number, number],
];

/**
 * Draws faces in the shed frame (along, across, up) into a mesh in city
 * space. Walls are drawn in their own (s, z): s runs along the wall so that
 * a shape counter-clockwise in (s, z) faces out of it.
 */
export class Pen {
  readonly mesh: MeshData;
  /** From the shed frame to city space. */
  readonly at: (a: number, c: number, z: number) => Vec3;

  constructor(mesh: MeshData, at: (a: number, c: number, z: number) => Vec3) {
    this.mesh = mesh;
    this.at = at;
  }

  private to(p: P3): Vec3 {
    return this.at(p[0], p[1], p[2]);
  }

  /** The parallelogram p, p+e1, p+e1+e2, p+e2: it faces e1 × e2. A skin's uv.y is the height `z`. */
  face(colour: Colour, p: P3, e1: P3, e2: P3): void {
    const at = (s: number, t: number): P3 => [
      p[0] + e1[0] * s + e2[0] * t,
      p[1] + e1[1] * s + e2[1] * t,
      p[2] + e1[2] * s + e2[2] * t,
    ];
    const upright = e2[0] === 0 && e2[1] === 0 && skinned(colour);
    const wide = Math.hypot(e1[0], e1[1], e1[2]);
    const uv = upright
      ? ([
          [0, p[2]],
          [wide, p[2]],
          [wide, p[2] + e2[2]],
          [0, p[2] + e2[2]],
        ] as const)
      : undefined;
    this.mesh.quad(
      this.to(at(0, 0)),
      this.to(at(1, 0)),
      this.to(at(1, 1)),
      this.to(at(0, 1)),
      paintOf(colour),
      uv,
    );
  }

  /** A triangle facing (q - p) × (r - p), uvs in metres along the first two edges. */
  tri(colour: Colour, p: P3, q: P3, r: P3, uv?: Uv3): void {
    this.mesh.tri(
      this.to(p),
      this.to(q),
      this.to(r),
      paintOf(colour),
      uv ?? [
        [0, 0],
        [1, 0],
        [0, 1],
      ],
    );
  }

  /** A box's sides and top (no bottom). */
  box(
    colour: Colour,
    a0: number,
    a1: number,
    c0: number,
    c1: number,
    z0: number,
    z1: number,
  ): void {
    const [da, dc, dz] = [a1 - a0, c1 - c0, z1 - z0];
    this.face(colour, [a1, c0, z0], [0, dc, 0], [0, 0, dz]);
    this.face(colour, [a0, c1, z0], [0, -dc, 0], [0, 0, dz]);
    this.face(colour, [a1, c1, z0], [-da, 0, 0], [0, 0, dz]);
    this.face(colour, [a0, c0, z0], [da, 0, 0], [0, 0, dz]);
    this.face(colour, [a0, c0, z1], [da, 0, 0], [0, dc, 0]);
  }

  /** The point s along the wall facing `out`, `d` out from the centre, z up. */
  wall(out: Out, d: number, s: number, z: number): P3 {
    return [out[0] * d - out[1] * s, out[1] * d + out[0] * s, z];
  }

  /** A convex polygon in a wall's plane, its corners (s, z) counter-clockwise. */
  poly(colour: Colour, out: Out, d: number, corners: readonly (readonly [number, number])[]): void {
    const u0 = skinned(colour) ? colour.u0 : 0;
    const [first, ...rest] = corners;
    for (let i = 0; first !== undefined && i + 1 < rest.length; i++) {
      const q = rest[i];
      const r = rest[i + 1];
      if (q !== undefined && r !== undefined) {
        const uv = ([first, q, r] as const).map(([s, z]) => [s - u0, z] as const);
        const [a, b, c] = uv;
        if (a !== undefined && b !== undefined && c !== undefined) {
          this.tri(
            colour,
            this.wall(out, d, first[0], first[1]),
            this.wall(out, d, q[0], q[1]),
            this.wall(out, d, r[0], r[1]),
            [a, b, c],
          );
        }
      }
    }
  }

  rect(colour: Colour, out: Out, d: number, s0: number, s1: number, z0: number, z1: number): void {
    if (s1 > s0 && z1 > z0) {
      this.poly(colour, out, d, [
        [s0, z0],
        [s1, z0],
        [s1, z1],
        [s0, z1],
      ]);
    }
  }

  /**
   * A band standing `proud` out of a wall at `d`, s0 to s1 and z0 to z1: its face, ends,
   * and its top and underside where asked.
   */
  band(
    colour: Colour,
    out: Out,
    d: number,
    s0: number,
    s1: number,
    z0: number,
    z1: number,
    proud: number,
    top = true,
    under = false,
  ): void {
    if (s1 <= s0 || z1 <= z0) {
      return;
    }
    this.rect(colour, out, d + proud, s0, s1, z0, z1);
    const o: P3 = [out[0] * proud, out[1] * proud, 0];
    const along = (len: number): P3 => [-out[1] * len, out[0] * len, 0];
    const up: P3 = [0, 0, z1 - z0];
    if (top) {
      this.face(colour, this.wall(out, d, s0, z1), o, along(s1 - s0));
    }
    if (under) {
      this.face(colour, this.wall(out, d, s0, z0), along(s1 - s0), o);
    }
    this.face(colour, this.wall(out, d, s0, z0), o, up);
    this.face(colour, this.wall(out, d, s1, z0), up, o);
  }

  /** Words in 5x7 capitals of `height`, centred on s = 0 with their top at `top`; spaces are narrow. */
  letters(colour: Vec3, out: Out, d: number, text: string, height: number, top: number): void {
    const cell = height / 7;
    let s = (-textCells(text) * cell) / 2;
    for (const ch of text) {
      const rows = GLYPHS[ch];
      if (rows === undefined) {
        s += SPACE_CELLS * cell;
        continue;
      }
      for (const [gx, gy, gw, gh] of glyphRects(rows)) {
        const z1 = top - gy * cell;
        this.rect(colour, out, d, s + gx * cell, s + (gx + gw) * cell, z1 - gh * cell, z1);
      }
      s += ((rows[0]?.length ?? 5) + 1) * cell;
    }
  }
}

const SPACE_CELLS = 3;

/** Cells wide a line of 5x7 capitals is, a cell between letters. */
export function textCells(text: string): number {
  let n = 0;
  for (const ch of text) {
    const rows = GLYPHS[ch];
    n += rows === undefined ? SPACE_CELLS : (rows[0]?.length ?? 5) + 1;
  }
  return Math.max(0, n - 1);
}
