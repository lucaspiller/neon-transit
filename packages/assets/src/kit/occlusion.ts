import type { AssetBuild, MaterialName } from './build.ts';
import { MeshData } from './mesh.ts';

/**
 * Baked ambient occlusion for a finished building: a number per vertex of the
 * walls, roofs, stonework and metal, 1 in the open and less where another part
 * of the building stands close by (a wall foot on a roof, the wall under an eave,
 * the inside of a parapet, a chimney's base). The city's materials multiply it
 * into the sky fill only (`aoNode`), so the sun and the night's lights are not
 * touched. The ground's own contact, at the foot of a wall standing on the
 * street, is the shader's job (it knows the ground's height), so the ground is
 * not an occluder here.
 *
 * Flat triangles only have their corners to hold a value, so a wall whose foot
 * or head touches something is cut across at a few heights there, and the
 * gradient stays within a couple of metres of the contact instead of running
 * the wall's whole height.
 */

/** Parts that carry the value (and are cut). */
const RECEIVERS: ReadonlySet<MaterialName> = new Set(['facade', 'roof', 'stone', 'metal']);
/** Parts that shade others: the receivers and the solid, painted ones. */
const OCCLUDERS: ReadonlySet<MaterialName> = new Set([
  'facade',
  'roof',
  'stone',
  'metal',
  'paint',
  'rubber',
  'glass',
]);

/** Metres over which another part shades a surface. */
export const OCCLUSION_REACH = 2.2;
/** Rays per vertex. */
const RAYS = 6;
/** Where a wall is cut above a contact, metres. */
const CUTS: readonly number[] = [0.45, 1.2, OCCLUSION_REACH];
/** Below this a vertex has no contact worth cutting for. */
const CONTACT = 0.9;
/** Edge length under which a triangle takes one value for its 3 corners. */
const TINY = 0.14;
/** The darkest a vertex gets: the sky fill is never all gone. */
const FLOOR = 0.3;
/** Grid cell, metres. */
const CELL = OCCLUSION_REACH;

/** Vertex record: position 3, normal 3, uv 2, colour 3, facade 4, windows 4. */
const STRIDE = 19;

/** The hemisphere directions (z up), cosine weighted, spread by the golden angle. */
const DIRECTIONS: readonly (readonly [number, number, number])[] = Array.from(
  { length: RAYS },
  (_, i) => {
    const u = (i + 0.5) / RAYS;
    const r = Math.sqrt(u);
    const phi = i * 2.399963;
    return [r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(1 - u)] as const;
  },
);

/** Every occluding triangle of a build in a grid of cells, to find the ones near a point. */
class Occluders {
  /** 9 numbers a triangle. */
  private readonly tris: Float32Array;
  private readonly count: number;
  private readonly min: [number, number, number];
  private readonly size: [number, number, number];
  private readonly cells: Int32Array;
  private readonly items: Int32Array;
  private readonly seen: Int32Array;
  private stamp = 0;
  private readonly near: number[] = [];

  constructor(meshes: readonly MeshData[]) {
    let count = 0;
    for (const mesh of meshes) {
      count += mesh.triangleCount;
    }
    this.count = count;
    this.tris = new Float32Array(count * 9);
    let at = 0;
    const lo = [Infinity, Infinity, Infinity] as [number, number, number];
    const hi = [-Infinity, -Infinity, -Infinity] as [number, number, number];
    for (const mesh of meshes) {
      const p = mesh.positions;
      for (let i = 0; i < p.length; i++) {
        this.tris[at + i] = p[i] ?? 0;
        const axis = i % 3;
        lo[axis] = Math.min(lo[axis] ?? 0, p[i] ?? 0);
        hi[axis] = Math.max(hi[axis] ?? 0, p[i] ?? 0);
      }
      at += p.length;
    }
    this.min = lo;
    this.size = [
      Math.max(1, Math.ceil((hi[0] - lo[0]) / CELL) + 1),
      Math.max(1, Math.ceil((hi[1] - lo[1]) / CELL) + 1),
      Math.max(1, Math.ceil((hi[2] - lo[2]) / CELL) + 1),
    ];
    const total = this.size[0] * this.size[1] * this.size[2];
    // Two passes: how many triangles each cell holds, then who.
    this.cells = new Int32Array(total + 1);
    const each = (visit: (cell: number, tri: number) => void): void => {
      for (let t = 0; t < count; t++) {
        const o = t * 9;
        const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (let v = 0; v < 3; v++) {
          for (let a = 0; a < 3; a++) {
            const value = this.tris[o + v * 3 + a] ?? 0;
            box[a] = Math.min(box[a] ?? value, value);
            box[a + 3] = Math.max(box[a + 3] ?? value, value);
          }
        }
        const [x0, y0, z0] = this.cellOf(box[0] ?? 0, box[1] ?? 0, box[2] ?? 0);
        const [x1, y1, z1] = this.cellOf(box[3] ?? 0, box[4] ?? 0, box[5] ?? 0);
        for (let z = z0; z <= z1; z++) {
          for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
              visit(this.index(x, y, z), t);
            }
          }
        }
      }
    };
    each((cell) => {
      this.cells[cell + 1] = (this.cells[cell + 1] ?? 0) + 1;
    });
    for (let c = 0; c < total; c++) {
      this.cells[c + 1] = (this.cells[c + 1] ?? 0) + (this.cells[c] ?? 0);
    }
    this.items = new Int32Array(this.cells[total] ?? 0);
    const fill = new Int32Array(total);
    each((cell, tri) => {
      this.items[(this.cells[cell] ?? 0) + (fill[cell] ?? 0)] = tri;
      fill[cell] = (fill[cell] ?? 0) + 1;
    });
    this.seen = new Int32Array(count);
  }

  private cellOf(x: number, y: number, z: number): [number, number, number] {
    const clampTo = (v: number, axis: 0 | 1 | 2): number =>
      Math.min(this.size[axis] - 1, Math.max(0, Math.floor((v - this.min[axis]) / CELL)));
    return [clampTo(x, 0), clampTo(y, 1), clampTo(z, 2)];
  }

  private index(x: number, y: number, z: number): number {
    return (z * this.size[1] + y) * this.size[0] + x;
  }

  /** How open the surface at p facing n is: 1 all round, less where parts stand close. */
  openness(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
    if (this.count === 0) {
      return 1;
    }
    const near = this.gather(px, py, pz, nx, ny, nz);
    if (near.length === 0) {
      return 1;
    }
    // A frame round n, turned a little by where the point is so rows of vertices don't band.
    let tx: number;
    let ty: number;
    let tz: number;
    if (Math.abs(nz) < 0.9) {
      // n x up, normalised.
      const l = Math.hypot(ny, nx) || 1;
      tx = ny / l;
      ty = -nx / l;
      tz = 0;
    } else {
      tx = 1;
      ty = 0;
      tz = 0;
    }
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;
    const turn = hash(px, py, pz) * Math.PI * 2;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const ox = px + nx * 0.02;
    const oy = py + ny * 0.02;
    const oz = pz + nz * 0.02;
    let shade = 0;
    for (const [a, b, h] of DIRECTIONS) {
      const u = a * c - b * s;
      const w = a * s + b * c;
      const dx = tx * u + bx * w + nx * h;
      const dy = ty * u + by * w + ny * h;
      const dz = tz * u + bz * w + nz * h;
      let nearest = OCCLUSION_REACH;
      for (const t of near) {
        const hit = hitDistance(this.tris, t * 9, ox, oy, oz, dx, dy, dz, nearest);
        if (hit < nearest) {
          nearest = hit;
        }
      }
      if (nearest < OCCLUSION_REACH) {
        shade += 1 - nearest / OCCLUSION_REACH;
      }
    }
    return Math.max(FLOOR, 1 - shade / RAYS);
  }

  /** The triangles within reach of p that are not wholly behind its surface. */
  private gather(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number[] {
    this.near.length = 0;
    this.stamp++;
    const [x0, y0, z0] = this.cellOf(
      px - OCCLUSION_REACH,
      py - OCCLUSION_REACH,
      pz - OCCLUSION_REACH,
    );
    const [x1, y1, z1] = this.cellOf(
      px + OCCLUSION_REACH,
      py + OCCLUSION_REACH,
      pz + OCCLUSION_REACH,
    );
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const cell = this.index(x, y, z);
          const end = this.cells[cell + 1] ?? 0;
          for (let i = this.cells[cell] ?? 0; i < end; i++) {
            const t = this.items[i] ?? 0;
            if (this.seen[t] === this.stamp) {
              continue;
            }
            this.seen[t] = this.stamp;
            const o = t * 9;
            // Wholly behind the tangent plane, or wholly out of reach along an axis: no ray hits it.
            let front = false;
            const lo = [Infinity, Infinity, Infinity];
            const hi = [-Infinity, -Infinity, -Infinity];
            for (let v = 0; v < 3; v++) {
              const qx = (this.tris[o + v * 3] ?? 0) - px;
              const qy = (this.tris[o + v * 3 + 1] ?? 0) - py;
              const qz = (this.tris[o + v * 3 + 2] ?? 0) - pz;
              if (qx * nx + qy * ny + qz * nz > -0.03) {
                front = true;
              }
              lo[0] = Math.min(lo[0] ?? qx, qx);
              hi[0] = Math.max(hi[0] ?? qx, qx);
              lo[1] = Math.min(lo[1] ?? qy, qy);
              hi[1] = Math.max(hi[1] ?? qy, qy);
              lo[2] = Math.min(lo[2] ?? qz, qz);
              hi[2] = Math.max(hi[2] ?? qz, qz);
            }
            const reach = OCCLUSION_REACH;
            if (
              front &&
              (lo[0] ?? 0) < reach &&
              (hi[0] ?? 0) > -reach &&
              (lo[1] ?? 0) < reach &&
              (hi[1] ?? 0) > -reach &&
              (lo[2] ?? 0) < reach &&
              (hi[2] ?? 0) > -reach
            ) {
              this.near.push(t);
            }
          }
        }
      }
    }
    return this.near;
  }
}

function hash(x: number, y: number, z: number): number {
  const v = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

/** Distance along a ray to a triangle, or `limit` when it is missed (either side counts). */
function hitDistance(
  tris: Float32Array,
  o: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  limit: number,
): number {
  const ax = tris[o] ?? 0;
  const ay = tris[o + 1] ?? 0;
  const az = tris[o + 2] ?? 0;
  const e1x = (tris[o + 3] ?? 0) - ax;
  const e1y = (tris[o + 4] ?? 0) - ay;
  const e1z = (tris[o + 5] ?? 0) - az;
  const e2x = (tris[o + 6] ?? 0) - ax;
  const e2y = (tris[o + 7] ?? 0) - ay;
  const e2z = (tris[o + 8] ?? 0) - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) {
    return limit;
  }
  const inv = 1 / det;
  const sx = ox - ax;
  const sy = oy - ay;
  const sz = oz - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) {
    return limit;
  }
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) {
    return limit;
  }
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 && t < limit ? t : limit;
}

type Corner = Float64Array;

/** Lerps two corners at share k, every attribute. */
function between(a: Corner, b: Corner, k: number): Corner {
  const out = new Float64Array(STRIDE);
  for (let i = 0; i < STRIDE; i++) {
    out[i] = (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * k;
  }
  // The normal stays unit.
  const l = Math.hypot(out[3] ?? 0, out[4] ?? 0, out[5] ?? 0) || 1;
  out[3] = (out[3] ?? 0) / l;
  out[4] = (out[4] ?? 0) / l;
  out[5] = (out[5] ?? 0) / l;
  return out;
}

/** A polygon cut by the plane z = level: the part below and the part above. */
function cut(polygon: readonly Corner[], level: number): [Corner[], Corner[]] {
  const below: Corner[] = [];
  const above: Corner[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (a === undefined || b === undefined) {
      continue;
    }
    const sa = (a[2] ?? 0) - level;
    const sb = (b[2] ?? 0) - level;
    // A corner on the plane is in both.
    if (sa <= 0) {
      below.push(a);
    }
    if (sa >= 0) {
      above.push(a);
    }
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
      const m = between(a, b, sa / (sa - sb));
      below.push(m);
      above.push(m);
    }
  }
  return [dedupe(below), dedupe(above)];
}

/** Drops consecutive corners at the same spot. */
function dedupe(polygon: Corner[]): Corner[] {
  const out: Corner[] = [];
  for (const c of polygon) {
    const last = out.at(-1);
    if (
      last === undefined ||
      Math.abs((last[0] ?? 0) - (c[0] ?? 0)) +
        Math.abs((last[1] ?? 0) - (c[1] ?? 0)) +
        Math.abs((last[2] ?? 0) - (c[2] ?? 0)) >
        1e-6
    ) {
      out.push(c);
    }
  }
  const first = out[0];
  const last = out.at(-1);
  if (out.length > 1 && first !== undefined && last !== undefined) {
    if (
      Math.abs((last[0] ?? 0) - (first[0] ?? 0)) +
        Math.abs((last[1] ?? 0) - (first[1] ?? 0)) +
        Math.abs((last[2] ?? 0) - (first[2] ?? 0)) <
      1e-6
    ) {
      out.pop();
    }
  }
  return out;
}

/** A receiver's triangles, each cut where its foot or head touches something. */
function bakeMesh(mesh: MeshData, scene: Occluders): MeshData {
  const out = new MeshData();
  const open = (c: Corner): number =>
    scene.openness(c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 0, c[4] ?? 0, c[5] ?? 0);
  const emit = (corners: readonly [Corner, Corner, Corner], values: readonly number[]): void => {
    corners.forEach((c, i) => {
      out.positions.push(c[0] ?? 0, c[1] ?? 0, c[2] ?? 0);
      out.normals.push(c[3] ?? 0, c[4] ?? 0, c[5] ?? 0);
      out.uvs.push(c[6] ?? 0, c[7] ?? 0);
      out.colors.push(c[8] ?? 0, c[9] ?? 0, c[10] ?? 0);
      out.facade.push(c[11] ?? 0, c[12] ?? 0, c[13] ?? 0, c[14] ?? 0);
      out.windows.push(c[15] ?? 0, c[16] ?? 0, c[17] ?? 0, c[18] ?? 0);
      out.ao.push(values[i] ?? 1);
    });
  };
  const corner = (v: number): Corner => {
    const c = new Float64Array(STRIDE);
    for (let k = 0; k < 3; k++) {
      c[k] = mesh.positions[v * 3 + k] ?? 0;
      c[3 + k] = mesh.normals[v * 3 + k] ?? 0;
      c[8 + k] = mesh.colors[v * 3 + k] ?? 0;
    }
    c[6] = mesh.uvs[v * 2] ?? 0;
    c[7] = mesh.uvs[v * 2 + 1] ?? 0;
    for (let k = 0; k < 4; k++) {
      c[11 + k] = mesh.facade[v * 4 + k] ?? 0;
      c[15 + k] = mesh.windows[v * 4 + k] ?? 0;
    }
    return c;
  };
  for (let t = 0; t < mesh.triangleCount; t++) {
    const a = corner(t * 3);
    const b = corner(t * 3 + 1);
    const c = corner(t * 3 + 2);
    const edge = Math.max(
      Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0)),
      Math.hypot((b[0] ?? 0) - (c[0] ?? 0), (b[1] ?? 0) - (c[1] ?? 0), (b[2] ?? 0) - (c[2] ?? 0)),
      Math.hypot((c[0] ?? 0) - (a[0] ?? 0), (c[1] ?? 0) - (a[1] ?? 0), (c[2] ?? 0) - (a[2] ?? 0)),
    );
    if (edge < TINY) {
      // Small detail: one value at its middle.
      const mid = new Float64Array(STRIDE);
      for (let i = 0; i < 6; i++) {
        mid[i] = ((a[i] ?? 0) + (b[i] ?? 0) + (c[i] ?? 0)) / 3;
      }
      const value = open(mid);
      emit([a, b, c], [value, value, value]);
      continue;
    }
    const values = [open(a), open(b), open(c)];
    const zs = [a[2] ?? 0, b[2] ?? 0, c[2] ?? 0];
    const low = Math.min(...zs);
    const high = Math.max(...zs);
    const wall = Math.abs(a[5] ?? 0) < 0.7;
    const cuts: number[] = [];
    if (wall && high - low > 0.5) {
      const foot = Math.min(...values.filter((_, i) => (zs[i] ?? 0) < low + 0.05));
      const head = Math.min(...values.filter((_, i) => (zs[i] ?? 0) > high - 0.05));
      if (foot < CONTACT) {
        cuts.push(...CUTS.map((d) => low + d));
      }
      if (head < CONTACT) {
        cuts.push(...CUTS.map((d) => high - d));
      }
    }
    const inside = cuts.filter((z) => z > low + 0.1 && z < high - 0.1);
    if (inside.length === 0) {
      emit([a, b, c], values);
      continue;
    }
    let pieces: Corner[][] = [[a, b, c]];
    for (const z of inside) {
      const next: Corner[][] = [];
      for (const piece of pieces) {
        const lo = Math.min(...piece.map((p) => p[2] ?? 0));
        const hi = Math.max(...piece.map((p) => p[2] ?? 0));
        if (z <= lo + 1e-6 || z >= hi - 1e-6) {
          next.push(piece);
          continue;
        }
        const [below, above] = cut(piece, z);
        next.push(below, above);
      }
      pieces = next;
    }
    for (const piece of pieces) {
      const first = piece[0];
      if (first === undefined || piece.length < 3) {
        continue;
      }
      for (let i = 1; i + 1 < piece.length; i++) {
        const p = piece[i];
        const q = piece[i + 1];
        if (p === undefined || q === undefined) {
          continue;
        }
        // Corners of the original keep the value they have; new ones are found.
        const known = (corner: Corner): number => {
          for (let k = 0; k < 3; k++) {
            const original = [a, b, c][k];
            if (
              original !== undefined &&
              original[0] === corner[0] &&
              original[1] === corner[1] &&
              original[2] === corner[2]
            ) {
              return values[k] ?? 1;
            }
          }
          return open(corner);
        };
        emit([first, p, q], [known(first), known(p), known(q)]);
      }
    }
  }
  return out;
}

/**
 * The build with a value of openness per vertex on its walls, roofs, stone and metal
 * (`MeshData.ao`), the wall triangles cut where they meet something. Other parts are
 * shared, untouched. Bake a finished building, nothing that will be merged or moved
 * again with `append`, which doesn't carry the values.
 */
export function bakeOcclusion(build: AssetBuild): AssetBuild {
  const scene = new Occluders(
    [...build.parts].filter(([name]) => OCCLUDERS.has(name)).map(([, mesh]) => mesh),
  );
  const parts = new Map<MaterialName, MeshData>();
  for (const [name, mesh] of build.parts) {
    parts.set(name, RECEIVERS.has(name) && mesh.vertexCount > 0 ? bakeMesh(mesh, scene) : mesh);
  }
  return { parts, lights: build.lights };
}
