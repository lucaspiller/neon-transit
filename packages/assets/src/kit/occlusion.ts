import type { AssetBuild, MaterialName } from './build.ts';
import type { MeshData } from './mesh.ts';

/**
 * Baked ambient occlusion for a finished building, in closed form (no ray
 * casting, no extra triangles). Every wall vertex of the facade, roof, stone
 * and metal gets two heights, `occ` in MeshData: how far it stands above the
 * deck it rises from (the ground, a lower roof, a plinth, a parapet's floor)
 * and how far it is below the deck over it (an eave, a roof, a balcony slab),
 * both measured just outside the wall. They are the same all the way up a
 * wall's column, so the shader can interpolate them across a tall triangle
 * and turn them into a gradient a metre or two long at the wall's foot and
 * head (see occlusion-look.ts in render-3d), which would take geometry cuts
 * if the gradient itself were baked.
 *
 * Stored as height + 1, so a vertex that has none (a roof, or a mesh that was
 * never baked) reads 0 and stays open.
 */

/** Parts that carry the heights. */
const RECEIVERS: ReadonlySet<MaterialName> = new Set(['facade', 'roof', 'stone', 'metal']);
/** Parts a wall can stand on or run up under. */
const DECKS: ReadonlySet<MaterialName> = new Set(['roof', 'stone']);

/** A deck is found this far outside the wall, metres. */
const OUT = 0.3;
/** Decks smaller than this (twice their area, m²) are trim, not a roof or a slab. */
const MIN_DECK = 3;
/** Metres a deck reaches out at the least. */
const MIN_DEPTH = 0.7;
/** Grid cell for finding decks, metres. */
const CELL = 2;
/** A height, when there is no deck over a wall: far beyond the bands' reach. */
export const NO_DECK = 250;
/**
 * The metres that the packed heights span: stored as unorm16 of height / OCC_RANGE (a quarter
 * of a centimetre a step), so a height past it is clamped, which only flattens a gradient
 * far past the bands' reach.
 */
export const OCC_RANGE = 256;
/** A deck higher than this under a wall is a raised one, not the ground. */
const RAISED = 0.5;
/** Walls are triangles whose normal is at most this far from horizontal (steeper roof planes are decks, not walls). */
const WALL = 0.25;

/** The decks of a build in a grid over the ground plan, to find the ones over a point. */
class Decks {
  /** Per deck: ax, ay, az, bx, by, bz, cx, cy, cz, then the plane's nx, ny, nz. */
  private readonly rows: number[] = [];
  private readonly up: boolean[] = [];
  private readonly cells = new Map<number, number[]>();
  count = 0;

  private key(x: number, y: number): number {
    return (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(y / CELL) + 32768);
  }

  add(p: readonly number[], o: number): void {
    const ax = p[o] ?? 0;
    const ay = p[o + 1] ?? 0;
    const az = p[o + 2] ?? 0;
    const bx = p[o + 3] ?? 0;
    const by = p[o + 4] ?? 0;
    const bz = p[o + 5] ?? 0;
    const cx = p[o + 6] ?? 0;
    const cy = p[o + 7] ?? 0;
    const cz = p[o + 8] ?? 0;
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < MIN_DECK || Math.abs(nz) < 0.35 * l) {
      return;
    }
    // Belt courses, sills and ledges are slivers: a deck is at least this deep (the triangle's
    // altitude on its longest edge), so only roofs, plinths and slabs shade a wall.
    const longest = Math.max(
      Math.hypot(bx - ax, by - ay, bz - az),
      Math.hypot(cx - bx, cy - by, cz - bz),
      Math.hypot(ax - cx, ay - cy, az - cz),
    );
    if (l / longest < MIN_DEPTH) {
      return;
    }
    const id = this.count++;
    this.up.push(nz > 0);
    this.rows.push(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz);
    const x0 = Math.floor(Math.min(ax, bx, cx) / CELL);
    const x1 = Math.floor(Math.max(ax, bx, cx) / CELL);
    const y0 = Math.floor(Math.min(ay, by, cy) / CELL);
    const y1 = Math.floor(Math.max(ay, by, cy) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const k = (x + 32768) * 65536 + (y + 32768);
        const list = this.cells.get(k);
        if (list === undefined) {
          this.cells.set(k, [id]);
        } else {
          list.push(id);
        }
      }
    }
  }

  /**
   * The height of the deck under the wall foot at (x, y, z) facing (ox, oy): the highest one
   * below z just outside the wall, or the ground, 0.
   */
  under(x: number, y: number, z: number, ox: number, oy: number): number {
    let best = 0;
    this.each(x + ox * OUT, y + oy * OUT, (d, height) => {
      if (this.up[d] === true && height <= z + 0.1 && height > best) {
        best = height;
      }
    });
    return best;
  }

  /**
   * The height of the lowest deck over a wall head at (x, y, z): a roof, or a slab's
   * underside, just outside the wall; NO_DECK when there is none.
   */
  over(x: number, y: number, z: number, ox: number, oy: number): number {
    let best = NO_DECK;
    this.each(x + ox * OUT, y + oy * OUT, (_, height) => {
      if (height > z + 0.05 && height < best) {
        best = height;
      }
    });
    return best;
  }

  /** Calls `visit` with each deck over (qx, qy) and its height there. */
  private each(qx: number, qy: number, visit: (deck: number, height: number) => void): void {
    const list = this.cells.get(this.key(qx, qy));
    if (list === undefined) {
      return;
    }
    const r = this.rows;
    for (const d of list) {
      const i = d * 12;
      const ax = r[i] ?? 0;
      const ay = r[i + 1] ?? 0;
      const bx = r[i + 3] ?? 0;
      const by = r[i + 4] ?? 0;
      const cx = r[i + 6] ?? 0;
      const cy = r[i + 7] ?? 0;
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(det) < 1e-9) {
        continue;
      }
      const u = ((qx - ax) * (cy - ay) - (cx - ax) * (qy - ay)) / det;
      const v = ((bx - ax) * (qy - ay) - (qx - ax) * (by - ay)) / det;
      if (u < -0.03 || v < -0.03 || u + v > 1.03) {
        continue;
      }
      visit(
        d,
        (r[i + 2] ?? 0) -
          ((r[i + 9] ?? 0) * (qx - ax) + (r[i + 10] ?? 0) * (qy - ay)) / (r[i + 11] ?? 1),
      );
    }
  }
}

/** Whether vertex v's normal is a wall's: near horizontal. */
function isWall(nor: readonly number[], v: number): boolean {
  const nx = nor[v * 3] ?? 0;
  const ny = nor[v * 3 + 1] ?? 0;
  return Math.abs(nor[v * 3 + 2] ?? 0) <= WALL && nx * nx + ny * ny > 0.09;
}

/**
 * One mesh's wall vertices with their heights. For each wall triangle the deck under the
 * wall is looked for at the triangle's lowest z and the one over it at its highest z, at
 * each corner's own spot, so both stay put all up a wall however it is cut into triangles
 * and the heights are linear in z for the shader. (Looked for at each corner's own z, a
 * cornice at the top would be found by the top corners only, and shade the whole wall.)
 */
function bakeMesh(mesh: MeshData, decks: Decks): void {
  const occ = mesh.occ;
  occ.length = 0;
  const pos = mesh.positions;
  const nor = mesh.normals;
  const memo = new Map<number, number>();
  const memoHead = new Map<number, number>();
  const found = new Float64Array(2);
  /** [foot deck height, head deck height] at corner v, looking from z = low and z = high. */
  const lookup = (v: number, low: number, high: number): void => {
    const x = pos[v * 3] ?? 0;
    const y = pos[v * 3 + 1] ?? 0;
    const nx = nor[v * 3] ?? 0;
    const ny = nor[v * 3 + 1] ?? 0;
    const l = Math.hypot(nx, ny);
    const key =
      (((Math.round(x * 20) + 16384) * 32768 + (Math.round(y * 20) + 16384)) * 128 +
        (Math.round((nx / l) * 5) + 5) * 11 +
        (Math.round((ny / l) * 5) + 5)) *
        16384 +
      (Math.round(low * 10) + 1024) * 2 +
      (Math.round(high * 10) > Math.round(low * 10) ? 1 : 0);
    const hit = memo.get(key);
    if (hit !== undefined) {
      found[0] = hit;
      found[1] = memoHead.get(key) ?? NO_DECK;
      return;
    }
    found[0] = decks.under(x, y, low, nx / l, ny / l);
    found[1] = decks.over(x, y, high, nx / l, ny / l);
    memo.set(key, found[0]);
    memoHead.set(key, found[1]);
  };
  for (let t = 0; t < mesh.vertexCount / 3; t++) {
    const v0 = t * 3;
    if (!isWall(nor, v0) || !isWall(nor, v0 + 1) || !isWall(nor, v0 + 2)) {
      occ.push(0, 0, 0, 0, 0, 0);
      continue;
    }
    const z0 = pos[v0 * 3 + 2] ?? 0;
    const z1 = pos[(v0 + 1) * 3 + 2] ?? 0;
    const z2 = pos[(v0 + 2) * 3 + 2] ?? 0;
    const low = Math.min(z0, z1, z2);
    const high = Math.max(z0, z1, z2);
    for (let k = 0; k < 3; k++) {
      lookup(v0 + k, low, high);
      const z = pos[(v0 + k) * 3 + 2] ?? 0;
      // Only the ground gets a contact band. Where a wall meets a raised deck (a podium
      // roof, an awning) the deck found differs from corner to corner and the band came
      // out blotchy, so those walls read as far from any deck.
      const foot = found[0] ?? 0;
      occ.push(
        foot > RAISED ? NO_DECK : z - foot + 1,
        Math.min(NO_DECK, (found[1] ?? NO_DECK) - z) + 1,
      );
    }
  }
}

/**
 * Gives `occ` to the walls of the build's facade, roof, stone and metal (two numbers a
 * vertex), in place. Bake a finished build, nothing that is merged or moved again with
 * `append`, which doesn't carry `occ`.
 */
export function bakeOcclusion(build: AssetBuild): AssetBuild {
  const decks = new Decks();
  for (const [name, mesh] of build.parts) {
    if (DECKS.has(name)) {
      for (let t = 0; t < mesh.triangleCount; t++) {
        decks.add(mesh.positions, t * 9);
      }
    }
  }
  for (const [name, mesh] of build.parts) {
    if (RECEIVERS.has(name) && mesh.vertexCount > 0) {
      bakeMesh(mesh, decks);
    }
  }
  return build;
}

/** Packs heights (plus 1, from `occ`) to unorm16 of height / OCC_RANGE, into `out` at `at`; 0 stays 0. */
export function packOcclusion(occ: readonly number[], out: Uint16Array, at: number): void {
  const k = 65535 / OCC_RANGE;
  for (let i = 0; i < occ.length; i++) {
    const v = occ[i] ?? 0;
    out[at + i] = v <= 0 ? 0 : Math.min(65535, Math.max(1, Math.round(v * k)));
  }
}
