import type { Matrix4 } from 'three';
import { Matrix3, Vector3 } from 'three';
import type { Solid } from './hidden.ts';
import { moveSolid } from './hidden.ts';

export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];

/**
 * What every vertex carries besides its position, normal and uv. All parts
 * of an asset share these attributes so they merge into one geometry per
 * material (and buildings into one per city tile later).
 *
 * - `color`: albedo, or light in linear HDR for emissive materials (so 3 means
 *   3 times the brightness that maps to white).
 * - `facade`: bay width, floor height, ground floor height and a seed, for
 *   the facade window shader. Zeros elsewhere.
 * - `windows`: window width share, window height share, lit share and the
 *   land-use pair (first + 8 * second, see `useIndex`). Zeros elsewhere.
 */
export interface Paint {
  readonly color: Vec3;
  readonly facade?: Vec4;
  readonly windows?: Vec4;
}

const ZERO4: Vec4 = [0, 0, 0, 0];

/**
 * A triangle soup in z-up asset space (x east, y north, z up, metres). Flat
 * shaded unless a shape writes its own normals. uv is in metres on the
 * surface, so materials can tile at real sizes.
 */
export class MeshData {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly colors: number[] = [];
  readonly facade: number[] = [];
  readonly windows: number[] = [];
  /**
   * Baked, two numbers a vertex: height above the deck under a wall, and below the deck over
   * it, each plus 1; 0, 0 for none (see occlusion.ts). Empty unless some vertex has it, and
   * then one pair per vertex; `append` carries it, for a tree's trunk.
   */
  readonly occ: number[] = [];
  /** Closed convex parts, which hide what is inside them (see hidden.ts). */
  readonly solids: Solid[] = [];
  /**
   * Triangles a build already culled (see hidden.ts), as first, one past the
   * last and the build's group, so including it in another build culls them
   * only with the solids that build adds.
   */
  readonly culled: number[] = [];

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  get triangleCount(): number {
    return this.vertexCount / 3;
  }

  vertex(p: Vec3, n: Vec3, uv: readonly [number, number], paint: Paint): void {
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(uv[0], uv[1]);
    this.colors.push(paint.color[0], paint.color[1], paint.color[2]);
    const f = paint.facade ?? ZERO4;
    const w = paint.windows ?? ZERO4;
    this.facade.push(f[0], f[1], f[2], f[3]);
    this.windows.push(w[0], w[1], w[2], w[3]);
  }

  /** A triangle with a flat normal and the given uvs. */
  tri(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    paint: Paint,
    uv: readonly [readonly [number, number], readonly [number, number], readonly [number, number]],
  ): void {
    const n = faceNormal(a, b, c);
    this.vertex(a, n, uv[0], paint);
    this.vertex(b, n, uv[1], paint);
    this.vertex(c, n, uv[2], paint);
  }

  /**
   * A quad a-b-c-d (counter-clockwise seen from outside) as 2 triangles. Its
   * uvs default to metres along a-b and a-d.
   */
  quad(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    paint: Paint,
    uv?: readonly [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ],
  ): void {
    const w = dist(a, b);
    const h = dist(a, d);
    const [ua, ub, uc, ud] = uv ?? [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ];
    this.tri(a, b, c, paint, [ua, ub, uc]);
    this.tri(a, c, d, paint, [ua, uc, ud]);
  }

  /** Appends another mesh, optionally transformed. */
  append(other: MeshData, matrix?: Matrix4): void {
    const offset = this.triangleCount;
    if (other.occ.length > 0 || this.occ.length > 0) {
      // Keep one pair per vertex on both sides of the join.
      while (this.occ.length < this.vertexCount * 2) {
        this.occ.push(0);
      }
      for (let i = 0; i < other.vertexCount * 2; i++) {
        this.occ.push(other.occ[i] ?? 0);
      }
    }
    const turn =
      matrix === undefined || other.solids.length === 0
        ? undefined
        : new Matrix3().getNormalMatrix(matrix);
    for (const solid of other.solids) {
      this.solids.push(moveSolid(solid, offset, matrix, turn));
    }
    for (let r = 0; r < other.culled.length; r += 3) {
      const start = (other.culled[r] ?? 0) + offset;
      const end = (other.culled[r + 1] ?? 0) + offset;
      this.culled.push(start, end, other.culled[r + 2] ?? 0);
    }
    if (matrix === undefined) {
      push(this.positions, other.positions);
      push(this.normals, other.normals);
    } else {
      const normalMatrix = new Matrix3().getNormalMatrix(matrix);
      const v = new Vector3();
      for (let i = 0; i < other.positions.length; i += 3) {
        v.set(other.positions[i] ?? 0, other.positions[i + 1] ?? 0, other.positions[i + 2] ?? 0);
        v.applyMatrix4(matrix);
        this.positions.push(v.x, v.y, v.z);
        v.set(other.normals[i] ?? 0, other.normals[i + 1] ?? 0, other.normals[i + 2] ?? 0);
        v.applyMatrix3(normalMatrix).normalize();
        this.normals.push(v.x, v.y, v.z);
      }
    }
    push(this.uvs, other.uvs);
    push(this.colors, other.colors);
    push(this.facade, other.facade);
    push(this.windows, other.windows);
    // A mirroring transform flips winding; swap 2 vertices per triangle back.
    if (matrix !== undefined && matrix.determinant() < 0) {
      flipWinding(this, this.vertexCount - other.vertexCount);
    }
  }
}

function push(target: number[], source: readonly number[]): void {
  // In slices, so a big mesh never passes more arguments than a call can take.
  const slice = 8192;
  if (source.length <= slice) {
    target.push(...source);
    return;
  }
  for (let i = 0; i < source.length; i += slice) {
    target.push(...source.slice(i, i + slice));
  }
}

/** Swaps the 2nd and 3rd vertex of each triangle from vertex `first`. */
function flipWinding(mesh: MeshData, first: number): void {
  for (let v = first; v < mesh.vertexCount; v += 3) {
    swap(mesh.positions, 3, v + 1, v + 2);
    swap(mesh.normals, 3, v + 1, v + 2);
    swap(mesh.uvs, 2, v + 1, v + 2);
    swap(mesh.colors, 3, v + 1, v + 2);
    swap(mesh.facade, 4, v + 1, v + 2);
    swap(mesh.windows, 4, v + 1, v + 2);
  }
}

function swap(array: number[], size: number, a: number, b: number): void {
  for (let k = 0; k < size; k++) {
    const t = array[a * size + k] ?? 0;
    array[a * size + k] = array[b * size + k] ?? 0;
    array[b * size + k] = t;
  }
}

export function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

export function faceNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}
