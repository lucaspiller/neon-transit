import type { Matrix4 } from 'three';
import { Matrix3, ShapeUtils, Vector2 } from 'three';
import type { MeshData } from './mesh.ts';
import type { Polygon, Vec2 } from './polygon.ts';

/**
 * Hidden faces: triangles no camera can see, because they are buried in a
 * closed, opaque, convex part (a post's end cap inside the slab it holds up)
 * or pressed against one's face (the bottom of a box on a box). Shapes that
 * are closed and convex (boxes, prisms on a convex footprint, cylinders) mark
 * themselves as solids; AssetBuilder.build drops what the solids hide.
 *
 * Conservative: a triangle goes only when all 3 corners are inside or on one
 * solid (so, as the solid is convex, all of it is), and when it lies in one of
 * the solid's faces it must face into the solid. A sign flat on a wall, facing
 * out, stays. Open shapes (walls, lathes, tubes, planes) never hide anything,
 * nor do see-through materials.
 */

/** Metres: how far off a plane a corner may be and still count as on it. */
const EPS = 1e-3;

/** A closed convex part of a mesh: its faces' planes and the triangles that drew it. */
export interface Solid {
  /** Per face, the outward normal x, y, z and its offset d: inside is n . p <= d. */
  readonly planes: readonly number[];
  /** Its own triangles in the mesh, first and one past the last. */
  readonly start: number;
  readonly end: number;
  /** Round the space it fills: min x, y, z, max x, y, z. */
  readonly box: readonly number[];
  /** The build that already culled with it (see `culled` on MeshData), or 0. */
  readonly group?: number;
}

/** Ids for builds that have culled, so a build included in another isn't culled twice. */
let groups = 0;

/**
 * Marks triangles `start` on of `mesh` (all of them by default) as one solid,
 * if they bound a convex shape: the planes come from the triangles themselves,
 * and every corner must be inside all of them. `floor` adds the plane z = 0
 * for a shape left open at the bottom where it stands on something (bottoms
 * skipped below full detail), which counts as closed there.
 */
export function markSolid(mesh: MeshData, start = 0, floor = false): boolean {
  const p = mesh.positions;
  const end = mesh.triangleCount;
  const planes: number[] = floor ? [0, 0, -1, 0] : [];
  for (let t = start; t < end; t++) {
    const i = t * 9;
    const ux = (p[i + 3] ?? 0) - (p[i] ?? 0);
    const uy = (p[i + 4] ?? 0) - (p[i + 1] ?? 0);
    const uz = (p[i + 5] ?? 0) - (p[i + 2] ?? 0);
    const vx = (p[i + 6] ?? 0) - (p[i] ?? 0);
    const vy = (p[i + 7] ?? 0) - (p[i + 1] ?? 0);
    const vz = (p[i + 8] ?? 0) - (p[i + 2] ?? 0);
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) {
      continue;
    }
    nx /= l;
    ny /= l;
    nz /= l;
    const d = nx * (p[i] ?? 0) + ny * (p[i + 1] ?? 0) + nz * (p[i + 2] ?? 0);
    let seen = false;
    for (let k = 0; k < planes.length && !seen; k += 4) {
      seen =
        Math.abs((planes[k] ?? 0) - nx) < 1e-4 &&
        Math.abs((planes[k + 1] ?? 0) - ny) < 1e-4 &&
        Math.abs((planes[k + 2] ?? 0) - nz) < 1e-4 &&
        Math.abs((planes[k + 3] ?? 0) - d) < EPS;
    }
    if (!seen) {
      planes.push(nx, ny, nz, d);
    }
  }
  // Convex only if every corner is on the inside of every face.
  for (let v = start * 9; v < end * 9; v += 3) {
    for (let k = 0; k < planes.length; k += 4) {
      const s =
        (planes[k] ?? 0) * (p[v] ?? 0) +
        (planes[k + 1] ?? 0) * (p[v + 1] ?? 0) +
        (planes[k + 2] ?? 0) * (p[v + 2] ?? 0);
      if (s - (planes[k + 3] ?? 0) > EPS) {
        return false;
      }
    }
  }
  // Fewer than 4 faces bound nothing.
  if (planes.length < 16) {
    return false;
  }
  const box = new Float64Array(6);
  boundsOf(mesh, start, end, box, 0);
  mesh.solids.push({ planes, start, end, box: [...box] });
  return true;
}

/**
 * Marks a whole mesh that is a straight prism, `polygon` (counter-clockwise)
 * from z = 0 to `height`, as a solid: one if the polygon is convex, else one
 * per triangle of it, so an L-shaped plinth still hides what is inside each
 * piece. Quicker than markSolid, which works the faces out from the mesh.
 */
export function markPrisms(mesh: MeshData, polygon: Polygon, height: number, from = 0): void {
  const end = mesh.triangleCount;
  if (convex(polygon)) {
    mesh.solids.push({
      planes: prismPlanes(polygon, height, from),
      start: 0,
      end,
      box: prismBox(polygon, height, from),
    });
    return;
  }
  const contour = polygon.map(([x, y]) => new Vector2(x, y));
  for (const face of ShapeUtils.triangulateShape(contour, [])) {
    const [a, first, second] = face.map((i) => polygon[i] ?? [0, 0]) as [Vec2, Vec2, Vec2];
    let b = first;
    let c = second;
    const turn = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(turn) < 1e-9) {
      continue;
    }
    if (turn < 0) {
      [b, c] = [c, b];
    }
    mesh.solids.push({
      planes: prismPlanes([a, b, c], height, from),
      start: 0,
      end,
      box: prismBox([a, b, c], height, from),
    });
  }
}

function prismBox(polygon: Polygon, height: number, from: number): number[] {
  const box = [Infinity, Infinity, from, -Infinity, -Infinity, height];
  for (const [x, y] of polygon) {
    box[0] = Math.min(box[0] ?? 0, x);
    box[1] = Math.min(box[1] ?? 0, y);
    box[3] = Math.max(box[3] ?? 0, x);
    box[4] = Math.max(box[4] ?? 0, y);
  }
  return box;
}

/** Counter-clockwise and never turning right (straight on is fine). */
export function convex(polygon: Polygon): boolean {
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const a = polygon[i] ?? [0, 0];
    const b = polygon[(i + 1) % n] ?? [0, 0];
    const c = polygon[(i + 2) % n] ?? [0, 0];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < -1e-9) {
      return false;
    }
  }
  return n >= 3;
}

/** Top, bottom and a side per edge of a counter-clockwise convex polygon, z from `from` to `height`. */
function prismPlanes(polygon: Polygon, height: number, from: number): number[] {
  const planes = [0, 0, 1, height, 0, 0, -1, -from];
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const p = polygon[i] ?? [0, 0];
    const q = polygon[(i + 1) % n] ?? [0, 0];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const l = Math.hypot(dx, dy);
    if (l > 1e-9) {
      // Outward of a counter-clockwise edge: its direction turned right.
      planes.push(dy / l, -dx / l, 0, (dy * p[0] - dx * p[1]) / l);
    }
  }
  return planes;
}

/** A solid moved by `matrix` (its normal matrix `turn`) and its triangles by `offset`. */
export function moveSolid(
  solid: Solid,
  offset: number,
  matrix?: Matrix4,
  turn = matrix === undefined ? undefined : new Matrix3().getNormalMatrix(matrix),
): Solid {
  const start = solid.start + offset;
  const end = solid.end + offset;
  const group = solid.group ?? 0;
  if (matrix === undefined || turn === undefined) {
    return { planes: solid.planes, start, end, box: solid.box, group };
  }
  const m = matrix.elements;
  const t = turn.elements;
  const src = solid.planes;
  const planes = new Array<number>(src.length);
  for (let k = 0; k < src.length; k += 4) {
    const x = src[k] ?? 0;
    const y = src[k + 1] ?? 0;
    const z = src[k + 2] ?? 0;
    const d = src[k + 3] ?? 0;
    // A point on the plane, moved.
    const qx = m[0] * x * d + m[4] * y * d + m[8] * z * d + m[12];
    const qy = m[1] * x * d + m[5] * y * d + m[9] * z * d + m[13];
    const qz = m[2] * x * d + m[6] * y * d + m[10] * z * d + m[14];
    let nx = t[0] * x + t[3] * y + t[6] * z;
    let ny = t[1] * x + t[4] * y + t[7] * z;
    let nz = t[2] * x + t[5] * y + t[8] * z;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    planes[k] = nx;
    planes[k + 1] = ny;
    planes[k + 2] = nz;
    planes[k + 3] = nx * qx + ny * qy + nz * qz;
  }
  // The box round the moved box: its centre moved, its half sizes through |m|.
  const b = solid.box;
  const cx = ((b[0] ?? 0) + (b[3] ?? 0)) / 2;
  const cy = ((b[1] ?? 0) + (b[4] ?? 0)) / 2;
  const cz = ((b[2] ?? 0) + (b[5] ?? 0)) / 2;
  const ex = ((b[3] ?? 0) - (b[0] ?? 0)) / 2;
  const ey = ((b[4] ?? 0) - (b[1] ?? 0)) / 2;
  const ez = ((b[5] ?? 0) - (b[2] ?? 0)) / 2;
  const mx = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
  const my = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
  const mz = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
  const hx = Math.abs(m[0]) * ex + Math.abs(m[4]) * ey + Math.abs(m[8]) * ez;
  const hy = Math.abs(m[1]) * ex + Math.abs(m[5]) * ey + Math.abs(m[9]) * ez;
  const hz = Math.abs(m[2]) * ex + Math.abs(m[6]) * ey + Math.abs(m[10]) * ez;
  return { planes, start, end, box: [mx - hx, my - hy, mz - hz, mx + hx, my + hy, mz + hz], group };
}

/** Metres: the least side of a cell of the grid that finds a triangle's candidate solids. */
const CELL = 2;
/** At most about this many cells; a bigger asset gets bigger cells. */
const CELLS = 4096;
/** Solids in more than this many cells are tried for every triangle instead. */
const WIDE = 64;
/** A build with this many solids or fewer gets no grid. */
const FEW = 8;

/**
 * The solids of a build, flat for speed, and a grid of them by where they
 * are: each in every cell its box covers, so a triangle need only try the
 * solids in the cell of its lowest corner.
 */
class Occluders {
  readonly count: number;
  readonly meshes: MeshData[] = [];
  readonly starts: Int32Array;
  readonly ends: Int32Array;
  readonly groups: Int32Array;
  /** Per solid, round its corners: min x, y, z, max x, y, z. */
  readonly boxes: Float64Array;
  /** All the planes, solid by solid; solid s has firstPlane[s] to firstPlane[s + 1] (x 4). */
  readonly planes: Float64Array;
  readonly firstPlane: Int32Array;
  /** The grid: cell c holds the solids cellItems[cellStart[c]] to before cellStart[c + 1]. */
  private readonly cellStart: Int32Array;
  readonly cellItems: Int32Array;
  readonly wide: Int32Array;
  private readonly x0: number;
  private readonly y0: number;
  private readonly z0: number;
  private readonly cell: number;
  private readonly columns: number;
  private readonly rows: number;
  private readonly layers: number;

  constructor(occluding: Iterable<MeshData>) {
    const solids: Solid[] = [];
    for (const mesh of occluding) {
      for (const solid of mesh.solids) {
        if (solid.end > solid.start) {
          solids.push(solid);
          this.meshes.push(mesh);
        }
      }
    }
    const n = solids.length;
    this.count = n;
    // A few solids are quicker tried one by one than put in a grid.
    const few = n <= FEW;
    this.starts = new Int32Array(n);
    this.ends = new Int32Array(n);
    this.groups = new Int32Array(n);
    this.boxes = new Float64Array(n * 6);
    this.firstPlane = new Int32Array(n + 1);
    let planeCount = 0;
    for (let s = 0; s < n; s++) {
      planeCount += (solids[s]?.planes.length ?? 0) / 4;
      this.firstPlane[s + 1] = planeCount;
    }
    this.planes = new Float64Array(planeCount * 4);
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (let s = 0; s < n; s++) {
      const solid = solids[s];
      const mesh = this.meshes[s];
      if (solid === undefined || mesh === undefined) {
        continue;
      }
      this.starts[s] = solid.start;
      this.ends[s] = solid.end;
      this.groups[s] = solid.group ?? 0;
      this.planes.set(solid.planes, (this.firstPlane[s] ?? 0) * 4);
      this.boxes.set(solid.box, s * 6);
      x0 = Math.min(x0, this.boxes[s * 6] ?? 0);
      y0 = Math.min(y0, this.boxes[s * 6 + 1] ?? 0);
      z0 = Math.min(z0, this.boxes[s * 6 + 2] ?? 0);
      x1 = Math.max(x1, this.boxes[s * 6 + 3] ?? 0);
      y1 = Math.max(y1, this.boxes[s * 6 + 4] ?? 0);
      z1 = Math.max(z1, this.boxes[s * 6 + 5] ?? 0);
    }
    this.x0 = x0;
    this.y0 = y0;
    this.z0 = z0;
    const size = n === 0 ? 0 : (x1 - x0 + CELL) * (y1 - y0 + CELL) * (z1 - z0 + CELL);
    this.cell = Math.max(CELL, Math.cbrt(size / CELLS));
    this.columns = few ? 1 : Math.floor((x1 - x0) / this.cell) + 1;
    this.rows = few ? 1 : Math.floor((y1 - y0) / this.cell) + 1;
    this.layers = few ? 1 : Math.floor((z1 - z0) / this.cell) + 1;
    // Each solid's cells, lowest then highest corner, or -1 for wide ones.
    const spans = new Int32Array(n * 6);
    const perCell = new Int32Array(this.columns * this.rows * this.layers + 1);
    const wide: number[] = [];
    for (let s = 0; s < n; s++) {
      const i0 = Math.floor(((this.boxes[s * 6] ?? 0) - x0) / this.cell);
      const j0 = Math.floor(((this.boxes[s * 6 + 1] ?? 0) - y0) / this.cell);
      const k0 = Math.floor(((this.boxes[s * 6 + 2] ?? 0) - z0) / this.cell);
      const i1 = Math.floor(((this.boxes[s * 6 + 3] ?? 0) - x0) / this.cell);
      const j1 = Math.floor(((this.boxes[s * 6 + 4] ?? 0) - y0) / this.cell);
      const k1 = Math.floor(((this.boxes[s * 6 + 5] ?? 0) - z0) / this.cell);
      if (few || (i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1) > WIDE) {
        wide.push(s);
        spans[s * 6] = -1;
        continue;
      }
      spans.set([i0, j0, k0, i1, j1, k1], s * 6);
      for (let k = k0; k <= k1; k++) {
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const c = this.index(i, j, k) + 1;
            perCell[c] = (perCell[c] ?? 0) + 1;
          }
        }
      }
    }
    for (let c = 1; c < perCell.length; c++) {
      perCell[c] = (perCell[c] ?? 0) + (perCell[c - 1] ?? 0);
    }
    this.cellStart = perCell;
    this.cellItems = new Int32Array(perCell[perCell.length - 1] ?? 0);
    const fill = perCell.slice(0, -1);
    for (let s = 0; s < n; s++) {
      const i0 = spans[s * 6] ?? -1;
      if (i0 < 0) {
        continue;
      }
      const j0 = spans[s * 6 + 1] ?? 0;
      const k0 = spans[s * 6 + 2] ?? 0;
      const i1 = spans[s * 6 + 3] ?? 0;
      const j1 = spans[s * 6 + 4] ?? 0;
      const k1 = spans[s * 6 + 5] ?? 0;
      for (let k = k0; k <= k1; k++) {
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const c = this.index(i, j, k);
            const at = fill[c] ?? 0;
            this.cellItems[at] = s;
            fill[c] = at + 1;
          }
        }
      }
    }
    this.wide = Int32Array.from(wide);
  }

  private index(i: number, j: number, k: number): number {
    return (k * this.rows + j) * this.columns + i;
  }

  /**
   * The cell holding x, y, z, or the nearest (a point on a solid's face may
   * be a hair outside it): its first item and one past its last, in `cellItems`.
   */
  cellAt(x: number, y: number, z: number, out: Int32Array): void {
    const i = Math.floor((x - this.x0) / this.cell);
    const j = Math.floor((y - this.y0) / this.cell);
    const k = Math.floor((z - this.z0) / this.cell);
    if (i < -1 || j < -1 || k < -1 || i > this.columns || j > this.rows || k > this.layers) {
      out[0] = 0;
      out[1] = 0;
      return;
    }
    const c = this.index(
      Math.min(Math.max(i, 0), this.columns - 1),
      Math.min(Math.max(j, 0), this.rows - 1),
      Math.min(Math.max(k, 0), this.layers - 1),
    );
    out[0] = this.cellStart[c] ?? 0;
    out[1] = this.cellStart[c + 1] ?? 0;
  }
}

/**
 * Drops every triangle that a solid in `occluding` hides, from every mesh in
 * `meshes`, in place. Solids keep their planes (the space stays filled even
 * when their own faces go) with their triangle ranges moved to match.
 */
export function dropHidden(meshes: Iterable<MeshData>, occluding: Iterable<MeshData>): void {
  const occluders = new Occluders(occluding);
  const all = [...meshes];
  if (occluders.count > 0) {
    for (const mesh of all) {
      const count = mesh.triangleCount;
      let keep: Uint8Array | undefined;
      const p = mesh.positions;
      // Triangles already culled with their own build's solids need only try the rest.
      const culled = mesh.culled;
      let r = 0;
      for (let t = 0; t < count; t++) {
        while (r < culled.length && t >= (culled[r + 1] ?? 0)) {
          r += 3;
        }
        const group = r < culled.length && t >= (culled[r] ?? 0) ? (culled[r + 2] ?? 0) : 0;
        if (hidden(mesh, t, p, occluders, group)) {
          keep ??= new Uint8Array(count).fill(1);
          keep[t] = 0;
        }
      }
      if (keep !== undefined) {
        compact(mesh, keep);
      }
    }
  }
  // All of it has now been culled with all of its solids.
  const group = ++groups;
  for (const mesh of all) {
    mesh.culled.length = 0;
    mesh.culled.push(0, mesh.triangleCount, group);
    for (let s = 0; s < mesh.solids.length; s++) {
      const solid = mesh.solids[s];
      if (solid !== undefined) {
        mesh.solids[s] = { ...solid, group };
      }
    }
  }
}

/** The triangle under test: corners a, b, c, its box shrunk by EPS, and its normal. */
const tri = new Float64Array(18);
const cellRange = new Int32Array(2);

function hidden(
  mesh: MeshData,
  t: number,
  p: readonly number[],
  occluders: Occluders,
  group: number,
): boolean {
  const i = t * 9;
  for (let k = 0; k < 9; k++) {
    tri[k] = p[i + k] ?? 0;
  }
  const ax = tri[0] ?? 0;
  const ay = tri[1] ?? 0;
  const az = tri[2] ?? 0;
  const bx = tri[3] ?? 0;
  const by = tri[4] ?? 0;
  const bz = tri[5] ?? 0;
  const cx = tri[6] ?? 0;
  const cy = tri[7] ?? 0;
  const cz = tri[8] ?? 0;
  // Its middle: inside any solid that holds it, so in a cell that solid is in.
  occluders.cellAt((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3, cellRange);
  const first = cellRange[0] ?? 0;
  const last = cellRange[1] ?? 0;
  if (first === last && occluders.wide.length === 0) {
    return false;
  }
  tri[9] = Math.min(ax, bx, cx) + EPS;
  tri[10] = Math.min(ay, by, cy) + EPS;
  tri[11] = Math.min(az, bz, cz) + EPS;
  tri[12] = Math.max(ax, bx, cx) - EPS;
  tri[13] = Math.max(ay, by, cy) - EPS;
  tri[14] = Math.max(az, bz, cz) - EPS;
  // Not normalised: only its sign against a face normal matters.
  tri[15] = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  tri[16] = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  tri[17] = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return (
    hiddenBy(occluders, occluders.cellItems, first, last, mesh, t, group) ||
    hiddenBy(occluders, occluders.wide, 0, occluders.wide.length, mesh, t, group)
  );
}

/** Whether a solid in list[first] to before list[last] hides `tri`, triangle t of `mesh`. */
function hiddenBy(
  occluders: Occluders,
  list: Int32Array,
  first: number,
  last: number,
  mesh: MeshData,
  t: number,
  group: number,
): boolean {
  const boxes = occluders.boxes;
  const minX = tri[9] ?? 0;
  const minY = tri[10] ?? 0;
  const minZ = tri[11] ?? 0;
  const maxX = tri[12] ?? 0;
  const maxY = tri[13] ?? 0;
  const maxZ = tri[14] ?? 0;
  for (let l = first; l < last; l++) {
    const s = list[l] ?? 0;
    const b = s * 6;
    if (
      minX < (boxes[b] ?? 0) ||
      minY < (boxes[b + 1] ?? 0) ||
      minZ < (boxes[b + 2] ?? 0) ||
      maxX > (boxes[b + 3] ?? 0) ||
      maxY > (boxes[b + 4] ?? 0) ||
      maxZ > (boxes[b + 5] ?? 0)
    ) {
      continue;
    }
    if (
      (group !== 0 && occluders.groups[s] === group) ||
      (occluders.meshes[s] === mesh &&
        t >= (occluders.starts[s] ?? 0) &&
        t < (occluders.ends[s] ?? 0))
    ) {
      continue;
    }
    if (inSolid(occluders.planes, occluders.firstPlane[s] ?? 0, occluders.firstPlane[s + 1] ?? 0)) {
      return true;
    }
  }
  return false;
}

/** Whether `tri` is inside the solid with planes first to before last, or in a face facing in. */
function inSolid(planes: Float64Array, first: number, last: number): boolean {
  const ax = tri[0] ?? 0;
  const ay = tri[1] ?? 0;
  const az = tri[2] ?? 0;
  const bx = tri[3] ?? 0;
  const by = tri[4] ?? 0;
  const bz = tri[5] ?? 0;
  const cx = tri[6] ?? 0;
  const cy = tri[7] ?? 0;
  const cz = tri[8] ?? 0;
  for (let k = first * 4; k < last * 4; k += 4) {
    const px = planes[k] ?? 0;
    const py = planes[k + 1] ?? 0;
    const pz = planes[k + 2] ?? 0;
    const d = planes[k + 3] ?? 0;
    const sa = px * ax + py * ay + pz * az - d;
    const sb = px * bx + py * by + pz * bz - d;
    const sc = px * cx + py * cy + pz * cz - d;
    if (sa > EPS || sb > EPS || sc > EPS) {
      return false;
    }
    // In this face: hidden only if it faces into the solid.
    if (
      sa > -EPS &&
      sb > -EPS &&
      sc > -EPS &&
      px * (tri[15] ?? 0) + py * (tri[16] ?? 0) + pz * (tri[17] ?? 0) >= 0
    ) {
      return false;
    }
  }
  return true;
}

function boundsOf(mesh: MeshData, start: number, end: number, out: Float64Array, at: number): void {
  const p = mesh.positions;
  out.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], at);
  for (let v = start * 9; v < end * 9; v += 3) {
    for (let a = 0; a < 3; a++) {
      const x = p[v + a] ?? 0;
      if (x < (out[at + a] ?? 0)) {
        out[at + a] = x;
      }
      if (x > (out[at + a + 3] ?? 0)) {
        out[at + a + 3] = x;
      }
    }
  }
}

/** Keeps the triangles with keep[t] set, in order, and moves the solids' ranges to match. */
function compact(mesh: MeshData, keep: Uint8Array): void {
  const before = new Int32Array(keep.length + 1);
  for (let t = 0; t < keep.length; t++) {
    before[t + 1] = (before[t] ?? 0) + (keep[t] ?? 0);
  }
  // Runs of kept triangles, first and one past the last.
  const runs: number[] = [];
  for (let t = 0; t < keep.length; t++) {
    if (keep[t] === 1 && (t === 0 || keep[t - 1] === 0)) {
      runs.push(t);
    }
    if (keep[t] === 1 && (t === keep.length - 1 || keep[t + 1] === 0)) {
      runs.push(t + 1);
    }
  }
  const squeeze = (array: number[], size: number): void => {
    const per = size * 3;
    let to = 0;
    for (let r = 0; r < runs.length; r += 2) {
      const from = (runs[r] ?? 0) * per;
      const length = ((runs[r + 1] ?? 0) - (runs[r] ?? 0)) * per;
      if (from !== to) {
        // A plain loop: copyWithin on a number[] is many times slower.
        for (let k = 0; k < length; k++) {
          array[to + k] = array[from + k] ?? 0;
        }
      }
      to += length;
    }
    array.length = to;
  };
  squeeze(mesh.positions, 3);
  squeeze(mesh.normals, 3);
  squeeze(mesh.uvs, 2);
  squeeze(mesh.colors, 3);
  squeeze(mesh.facade, 4);
  squeeze(mesh.windows, 4);
  squeeze(mesh.occ, 2);
  for (let s = 0; s < mesh.solids.length; s++) {
    const solid = mesh.solids[s];
    if (solid === undefined) {
      continue;
    }
    mesh.solids[s] = {
      ...solid,
      start: before[solid.start] ?? 0,
      end: before[solid.end] ?? 0,
    };
  }
}
