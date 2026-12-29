import { ShapeUtils, Vector2 } from 'three';
import type { Paint, Vec3, Vec4 } from './mesh.ts';
import { isReducedDetail, shows, showsFace, sides } from './detail.ts';
import { convex, markPrisms, markSolid } from './hidden.ts';
import { MeshData } from './mesh.ts';
import type { Polygon, Vec2 } from './polygon.ts';
import { ccw, edgeLength, inset, rect } from './polygon.ts';

/**
 * Shapes return a new MeshData in their own z-up space, base at z = 0 unless
 * said otherwise. Place them with AssetBuilder.add and a transform.
 */

/** A flat polygon at height z, facing up (or down). uv is x, y in metres. */
export function cap(
  polygon: Polygon,
  z: number,
  paint: Paint,
  down = false,
  mesh = new MeshData(),
): MeshData {
  const contour = polygon.map(([x, y]) => new Vector2(x, y));
  for (const face of ShapeUtils.triangulateShape(contour, [])) {
    const a = polygon[face[0] ?? 0] ?? [0, 0];
    let b = polygon[face[1] ?? 0] ?? [0, 0];
    let c = polygon[face[2] ?? 0] ?? [0, 0];
    // Up-facing caps need counter-clockwise triangles seen from above.
    const turn = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (turn > 0 === down) {
      [b, c] = [c, b];
    }
    mesh.tri([a[0], a[1], z], [b[0], b[1], z], [c[0], c[1], z], paint, [a, b, c]);
  }
  return mesh;
}

export interface Ring {
  readonly polygon: Polygon;
  readonly z: number;
}

export interface LoftOptions {
  /** Close the bottom ring with a cap. */
  readonly bottom?: boolean;
  /** Close the top ring with a cap. */
  readonly top?: boolean;
  /** Paint for the caps; the sides' paint by default. */
  readonly capPaint?: Paint;
}

/**
 * Joins rings of the same point count with quads, bottom to top. Each side
 * face's uv runs from 0 along its edge and up the slope in metres.
 */
export function loft(
  rings: readonly Ring[],
  paint: Paint,
  options: LoftOptions = {},
  mesh = new MeshData(),
): MeshData {
  for (let r = 0; r + 1 < rings.length; r++) {
    const lower = rings[r];
    const upper = rings[r + 1];
    if (lower === undefined || upper === undefined) {
      continue;
    }
    const n = lower.polygon.length;
    for (let i = 0; i < n; i++) {
      const a = lower.polygon[i] ?? [0, 0];
      const b = lower.polygon[(i + 1) % n] ?? [0, 0];
      const c = upper.polygon[(i + 1) % n] ?? [0, 0];
      const d = upper.polygon[i] ?? [0, 0];
      mesh.quad(
        [a[0], a[1], lower.z],
        [b[0], b[1], lower.z],
        [c[0], c[1], upper.z],
        [d[0], d[1], upper.z],
        paint,
      );
    }
  }
  const capPaint = options.capPaint ?? paint;
  const first = rings[0];
  const last = rings.at(-1);
  if (options.bottom === true && first !== undefined) {
    cap(first.polygon, first.z, capPaint, true, mesh);
  }
  if (options.top === true && last !== undefined) {
    cap(last.polygon, last.z, capPaint, false, mesh);
  }
  return mesh;
}

export interface ExtrudeOptions {
  /** Chamfer on the top edge, metres. */
  readonly bevel?: number;
  /** Chamfer the bottom edge too. */
  readonly bevelBottom?: boolean;
  readonly bottom?: boolean;
  readonly capPaint?: Paint;
}

/** A prism: the polygon pushed up by `height`, with an optional chamfer. */
export function extrude(
  polygon: Polygon,
  height: number,
  paint: Paint,
  options: ExtrudeOptions = {},
): MeshData {
  const shape = ccw(polygon);
  const low = isReducedDetail();
  const b = shows(options.bevel ?? 0) ? Math.min(options.bevel ?? 0, height / 2) : 0;
  const rings: Ring[] = [];
  if (b > 0 && options.bevelBottom === true) {
    rings.push({ polygon: inset(shape, b), z: 0 }, { polygon: shape, z: b });
  } else {
    rings.push({ polygon: shape, z: 0 });
  }
  if (b > 0) {
    rings.push({ polygon: shape, z: height - b }, { polygon: inset(shape, b), z: height });
  } else {
    rings.push({ polygon: shape, z: height });
  }
  const loftOptions: LoftOptions = {
    top: true,
    bottom: options.bottom ?? !low,
    ...(options.capPaint === undefined ? {} : { capPaint: options.capPaint }),
  };
  const mesh = loft(rings, paint, loftOptions);
  // Closed, so it hides what is inside it: whole if convex, else piece by piece. Below
  // full there's no bottom, but it stands on something, so that counts as closed.
  // Chamfered, it is marked as two prisms inside it: the full polygon between the
  // chamfers and the top (inset) one all the way up, when that is still convex.
  if (b === 0) {
    markPrisms(mesh, shape, height);
  } else {
    markPrisms(mesh, shape, height - b, options.bevelBottom === true ? b : 0);
    const top = inset(shape, b);
    if (convex(top)) {
      markPrisms(mesh, top, height);
    }
  }
  return mesh;
}

/** A box w (x) by d (y) by h (z), centred on x and y, base at z = 0. */
export function box(w: number, d: number, h: number, paint: Paint, bevel = 0): MeshData {
  const whole = showsFace(w, h) && showsFace(d, h) && showsFace(w, d);
  if (!whole && isReducedDetail() && !(bevel > 0 && shows(bevel))) {
    return thinBox(w, d, h, paint);
  }
  return extrude(rect(w, d), h, paint, { bevel, bevelBottom: bevel > 0 });
}

/**
 * A box without the faces too thin to see at this level: a plate keeps just
 * its two big faces, a slab its top. Never the bottom. Not a solid, as it is
 * no longer closed.
 */
function thinBox(w: number, d: number, h: number, paint: Paint): MeshData {
  const mesh = new MeshData();
  const x = w / 2;
  const y = d / 2;
  // The caller kept the part, so it keeps at least its biggest faces.
  const none = !showsFace(w, h) && !showsFace(d, h) && !showsFace(w, d);
  const biggest = Math.max(w * h, d * h, w * d);
  const front = showsFace(w, h) || (none && w * h === biggest);
  const side = showsFace(d, h) || (none && !front && d * h === biggest);
  if (front) {
    mesh.quad([-x, -y, 0], [x, -y, 0], [x, -y, h], [-x, -y, h], paint);
    mesh.quad([x, y, 0], [-x, y, 0], [-x, y, h], [x, y, h], paint);
  }
  if (side) {
    mesh.quad([x, -y, 0], [x, y, 0], [x, y, h], [x, -y, h], paint);
    mesh.quad([-x, y, 0], [-x, -y, 0], [-x, -y, h], [-x, y, h], paint);
  }
  if (showsFace(w, d) || (none && !front && !side)) {
    mesh.quad([-x, -y, h], [x, -y, h], [x, y, h], [-x, y, h], paint, [
      [-x, -y],
      [x, -y],
      [x, y],
      [-x, y],
    ]);
  }
  return mesh;
}

/**
 * Turns a profile of [radius, z] points around the z axis. Smooth around,
 * hard between profile segments. Profile points at radius 0 close the ends.
 */
export function lathe(profile: readonly Vec2[], paint: Paint, wanted = 12): MeshData {
  const mesh = new MeshData();
  const segments = sides(wanted, Math.max(...profile.map(([r]) => r)));
  for (let p = 0; p + 1 < profile.length; p++) {
    const [r0, z0] = profile[p] ?? [0, 0];
    const [r1, z1] = profile[p + 1] ?? [0, 0];
    // Outward normal of the segment in the (r, z) plane.
    let nr = z1 - z0;
    let nz = -(r1 - r0);
    const nl = Math.hypot(nr, nz) || 1;
    nr /= nl;
    nz /= nl;
    const slant = Math.hypot(r1 - r0, z1 - z0);
    for (let s = 0; s < segments; s++) {
      const a0 = (s / segments) * Math.PI * 2;
      const a1 = ((s + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);
      const u0 = a0 * Math.max(r0, r1);
      const u1 = a1 * Math.max(r0, r1);
      const pa: Vec3 = [r0 * c0, r0 * s0, z0];
      const pb: Vec3 = [r0 * c1, r0 * s1, z0];
      const pc: Vec3 = [r1 * c1, r1 * s1, z1];
      const pd: Vec3 = [r1 * c0, r1 * s0, z1];
      const na: Vec3 = [nr * c0, nr * s0, nz];
      const nb: Vec3 = [nr * c1, nr * s1, nz];
      if (r0 > 1e-6) {
        mesh.vertex(pa, na, [u0, 0], paint);
        mesh.vertex(pb, nb, [u1, 0], paint);
        mesh.vertex(pc, nb, [u1, slant], paint);
      }
      if (r1 > 1e-6) {
        mesh.vertex(pa, na, [u0, 0], paint);
        mesh.vertex(pc, nb, [u1, slant], paint);
        mesh.vertex(pd, na, [u0, slant], paint);
      }
    }
  }
  return mesh;
}

/** A closed cylinder (or cone frustum) from z = 0 to h. */
export function cylinder(r: number, h: number, paint: Paint, segments = 12, rTop = r): MeshData {
  const mesh = lathe(
    [
      [0, 0],
      [r, 0],
      [rTop, h],
      [0, h],
    ],
    paint,
    segments,
  );
  if (rTop === r && r > 1e-6) {
    // A prism on the polygon the lathe turned (quicker than working it out from the mesh).
    const n = sides(segments, r);
    const polygon: Vec2[] = [];
    for (let s = 0; s < n; s++) {
      const a = (s / n) * Math.PI * 2;
      polygon.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    markPrisms(mesh, polygon, h);
  } else {
    markSolid(mesh);
  }
  return mesh;
}

/**
 * A tube of radius r along a polyline, with rotation-minimising frames and
 * open ends (cap them with a small cylinder or a sphere if they show).
 */
export function tube(path: readonly Vec3[], r: number, paint: Paint, wanted = 8): MeshData {
  const mesh = new MeshData();
  const segments = sides(wanted, r);
  if (path.length < 2) {
    return mesh;
  }
  const tangents = path.map((_, i) => {
    const a = path[Math.max(0, i - 1)] ?? path[0] ?? [0, 0, 0];
    const b = path[Math.min(path.length - 1, i + 1)] ?? a;
    return normalize([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  });
  const t0 = tangents[0] ?? [0, 0, 1];
  let normal = normalize(cross(Math.abs(t0[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1], t0));
  const rings: { centre: Vec3; n: Vec3; b: Vec3 }[] = [];
  let travelled = 0;
  const distances: number[] = [];
  for (let i = 0; i < path.length; i++) {
    const t = tangents[i] ?? t0;
    // Project the previous normal onto the new normal plane.
    const d = dot(normal, t);
    normal = normalize([normal[0] - t[0] * d, normal[1] - t[1] * d, normal[2] - t[2] * d]);
    const binormal = cross(t, normal);
    const centre = path[i] ?? [0, 0, 0];
    if (i > 0) {
      const prev = path[i - 1] ?? centre;
      travelled += Math.hypot(centre[0] - prev[0], centre[1] - prev[1], centre[2] - prev[2]);
    }
    distances.push(travelled);
    rings.push({ centre, n: normal, b: binormal });
  }
  const point = (ring: { centre: Vec3; n: Vec3; b: Vec3 }, s: number): { p: Vec3; n: Vec3 } => {
    const a = (s / segments) * Math.PI * 2;
    const c = Math.cos(a);
    const si = Math.sin(a);
    const n: Vec3 = [
      ring.n[0] * c + ring.b[0] * si,
      ring.n[1] * c + ring.b[1] * si,
      ring.n[2] * c + ring.b[2] * si,
    ];
    return {
      p: [ring.centre[0] + n[0] * r, ring.centre[1] + n[1] * r, ring.centre[2] + n[2] * r],
      n,
    };
  };
  for (let i = 0; i + 1 < rings.length; i++) {
    const ra = rings[i];
    const rb = rings[i + 1];
    if (ra === undefined || rb === undefined) {
      continue;
    }
    const v0 = distances[i] ?? 0;
    const v1 = distances[i + 1] ?? 0;
    for (let s = 0; s < segments; s++) {
      const u0 = (s / segments) * Math.PI * 2 * r;
      const u1 = ((s + 1) / segments) * Math.PI * 2 * r;
      const a = point(ra, s);
      const b = point(ra, s + 1);
      const c = point(rb, s + 1);
      const d = point(rb, s);
      mesh.vertex(a.p, a.n, [u0, v0], paint);
      mesh.vertex(b.p, b.n, [u1, v0], paint);
      mesh.vertex(c.p, c.n, [u1, v1], paint);
      mesh.vertex(a.p, a.n, [u0, v0], paint);
      mesh.vertex(d.p, d.n, [u0, v1], paint);
      mesh.vertex(c.p, c.n, [u1, v1], paint);
    }
  }
  return mesh;
}

/** Points along a quadratic Bézier, for bent arms and cables. */
export function bezier(a: Vec3, control: Vec3, b: Vec3, steps = 8): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u * u * a[0] + 2 * u * t * control[0] + t * t * b[0],
      u * u * a[1] + 2 * u * t * control[1] + t * t * b[1],
      u * u * a[2] + 2 * u * t * control[2] + t * t * b[2],
    ]);
  }
  return out;
}

export interface WallOptions {
  /** Height that facade v counts from, so floors line up across wall pieces. */
  readonly vBase?: number;
  /** Only these edges get walls; all by default. */
  readonly edges?: readonly number[];
  /** Face into the polygon (the inside of a parapet) instead of out. */
  readonly inward?: boolean;
}

/**
 * Vertical walls along a polygon's edges from z0 to z1, open top and bottom.
 * uv is metres along the edge and height above `vBase`. When the paint has a
 * facade, each edge's bay width is stretched so a whole number of bays fits,
 * and edges too short for one window get none.
 */
export function walls(
  polygon: Polygon,
  z0: number,
  z1: number,
  paint: Paint,
  options: WallOptions = {},
): MeshData {
  const mesh = new MeshData();
  const shape = options.inward === true ? [...ccw(polygon)].reverse() : ccw(polygon);
  const n = shape.length;
  const vBase = options.vBase ?? z0;
  for (let i = 0; i < n; i++) {
    if (options.edges !== undefined && !options.edges.includes(i)) {
      continue;
    }
    const a = shape[i] ?? [0, 0];
    const b = shape[(i + 1) % n] ?? [0, 0];
    const length = edgeLength(shape, i);
    mesh.quad(
      [a[0], a[1], z0],
      [b[0], b[1], z0],
      [b[0], b[1], z1],
      [a[0], a[1], z1],
      fitBays(paint, length, i),
      [
        [0, z0 - vBase],
        [length, z0 - vBase],
        [length, z1 - vBase],
        [0, z1 - vBase],
      ],
    );
  }
  return mesh;
}

/** The paint for one wall of `length`: whole bays, and a per-wall seed. */
export function fitBays(paint: Paint, length: number, wall: number): Paint {
  const f = paint.facade;
  const w = paint.windows;
  if (f === undefined || w === undefined || f[0] <= 0) {
    return paint;
  }
  const count = Math.round(length / f[0]);
  if (count < 1 || length < f[0] * 0.7) {
    return { ...paint, windows: [0, 0, 0, w[3]] };
  }
  const facade: Vec4 = [length / count, f[1], f[2], f[3] + wall * 37];
  return { ...paint, facade };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
