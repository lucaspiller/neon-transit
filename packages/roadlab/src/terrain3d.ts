import * as THREE from 'three';
import type { Elevation } from './elevation.ts';
import { required } from './math.ts';
import type { Point } from './math.ts';
import { groundAt } from './terrain.ts';
import type { Terrain } from './terrain.ts';

// The ground as a mesh, earthworked to the roads: under a road it is cut or filled to just below
// the asphalt, and it slopes back to the natural ground over a few metres either side. A road
// more than a few metres up is on a bridge, and the ground under it stays as it was.

const spacing = 3; // Metres between mesh vertices.
const band = 9; // How far either side of a road the ground slopes back to its own height.
const fillUp = 2; // Ground fills fully up to a road this far above it...
const bridgeAt = 4; // ...and not at all from here: higher, the road stands on piers.
const under = 0.08; // Earth stops this far below the asphalt, so it never shows through.

export interface Ground {
  cols: number;
  rows: number;
  x0: number;
  y0: number;
  heights: Float32Array;
}

// The ground mesh's size: its columns and rows of vertices.
export function groundSize(terrain: Terrain): { cols: number; rows: number } {
  return {
    cols: Math.floor(((terrain.cols - 1) * terrain.spacing) / spacing) + 1,
    rows: Math.floor(((terrain.rows - 1) * terrain.spacing) / spacing) + 1,
  };
}

// The earthworked heights. `roads` are the height fields of each road layer, `paved` the outlines
// of everything paved, so only the ground near them is looked at.
export function earthworks(
  terrain: Terrain,
  roads: readonly Elevation[],
  paved: readonly (readonly Point[])[],
): Ground {
  const { cols, rows } = groundSize(terrain);
  const heights = earthworkRows(terrain, roads, paved, 0, rows);
  return { cols, rows, x0: terrain.x0, y0: terrain.y0, heights };
}

// The earthworked heights of rows `from` to `to` (not included) alone, row by row, the same as
// `earthworks` gives for them: each row only looks a few rows either way, so the ground can be
// worked out in bands side by side.
export function earthworkRows(
  terrain: Terrain,
  roads: readonly Elevation[],
  paved: readonly (readonly Point[])[],
  from: number,
  to: number,
): Float32Array {
  return earthworkArea(terrain, roads, paved, 0, groundSize(terrain).cols, from, to);
}

// How many vertices either way the earthworks look: as far as a bank reaches, and two more.
const reach = Math.ceil(band / spacing) + 2;

// The earthworked heights of columns `left` to `right` and rows `from` to `to` (neither end
// included), row by row, the same as `earthworks` gives for them.
export function earthworkArea(
  terrain: Terrain,
  roads: readonly Elevation[],
  paved: readonly (readonly Point[])[],
  left: number,
  right: number,
  from: number,
  to: number,
): Float32Array {
  const x0 = terrain.x0;
  const y0 = terrain.y0;
  const { cols, rows } = groundSize(terrain);
  // The vertices looked at: the area and as far as a bank reaches round it. `k` counts from the
  // first of them, `w` a row.
  const r0 = Math.max(0, from - reach);
  const r1 = Math.min(rows, to + reach);
  const c0 = Math.max(0, left - reach);
  const c1 = Math.min(cols, right + reach);
  const w = c1 - c0;
  const natural = new Float32Array(w * (r1 - r0));
  // How far each vertex is moved, and whether a road decided it (NaN: no road on it).
  const shift = new Float32Array(w * (r1 - r0)).fill(Number.NaN);
  // On a road, the highest the earth may come there: just under the road (NaN: no road on it).
  const ceiling = new Float32Array(w * (r1 - r0)).fill(Number.NaN);
  // 1 under a paved outline's box, 2 within the band of one: the rest is left as it is.
  const near = new Uint8Array(w * (r1 - r0));
  for (const outline of paved) {
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const q of outline) {
      minX = Math.min(minX, q.x);
      maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y);
      maxY = Math.max(maxY, q.y);
    }
    const i0 = Math.floor((minX - x0) / spacing);
    const i1 = Math.ceil((maxX - x0) / spacing);
    const j0 = Math.floor((minY - y0) / spacing);
    const j1 = Math.ceil((maxY - y0) / spacing);
    for (let j = Math.max(r0, j0 - reach); j <= Math.min(r1 - 1, j1 + reach); j++) {
      for (let i = Math.max(c0, i0 - reach); i <= Math.min(c1 - 1, i1 + reach); i++) {
        const k = (j - r0) * w + i - c0;
        const inside = i >= i0 && i <= i1 && j >= j0 && j <= j1;
        if (inside) near[k] = 1;
        else if (near[k] === 0) near[k] = 2;
      }
    }
  }
  for (let j = r0; j < r1; j++) {
    for (let i = c0; i < c1; i++) {
      const k = (j - r0) * w + i - c0;
      const p = { x: x0 + i * spacing, y: y0 + j * spacing };
      const h = groundAt(terrain, p);
      natural[k] = h;
      if (near[k] !== 1) continue;
      let road = Infinity;
      for (const field of roads) road = Math.min(road, field.surface(p) ?? Infinity);
      if (road === Infinity) continue;
      const gap = road - h;
      const weight =
        gap <= fillUp ? 1 : gap >= bridgeAt ? 0 : (bridgeAt - gap) / (bridgeAt - fillUp);
      shift[k] = weight * (road - under - h);
      ceiling[k] = road - under;
    }
  }
  // Off the roads, the nearest road vertex's shift, fading out across the band.
  const heights = new Float32Array((right - left) * (to - from));
  for (let j = from; j < to; j++) {
    for (let i = left; i < right; i++) {
      const k = (j - r0) * w + i - c0;
      const out = (j - from) * (right - left) + i - left;
      heights[out] = required(natural[k]);
      if (near[k] === 0) continue;
      const own = required(shift[k]);
      if (!Number.isNaN(own)) {
        heights[out] = required(natural[k]) + own;
        continue;
      }
      let best = Infinity;
      let moved = 0;
      let lowest = Infinity;
      for (let b = Math.max(0, j - reach); b <= Math.min(rows - 1, j + reach); b++) {
        for (let a = Math.max(0, i - reach); a <= Math.min(cols - 1, i + reach); a++) {
          const s = required(shift[(b - r0) * w + a - c0]);
          if (Number.isNaN(s)) continue;
          const d = Math.hypot(a - i, b - j) * spacing;
          if (d < best) {
            best = d;
            moved = s;
          }
          if (d <= 1.5 * spacing) {
            lowest = Math.min(lowest, required(ceiling[(b - r0) * w + a - c0]));
          }
        }
      }
      // Vertices a cell from a road take its full shift, then the bank slopes back.
      const gone = Math.max(0, best - 1.5 * spacing);
      if (gone < band) heights[out] = required(natural[k]) + moved * (1 - gone / band);
      // A ground triangle with a corner on a road spans that road's edge, so its other corners
      // must not stand above the road either. The nearest road's shift alone doesn't see to that:
      // on a hillside the ground beside a road starts higher than under it, and between the legs
      // of a hairpin the nearest road can be the upper leg, metres above the lower one. Every
      // corner within a diagonal of a road vertex stays under the lowest such road.
      heights[out] = Math.min(required(heights[out]), lowest);
    }
  }
  return heights;
}

const low = new THREE.Color('#1a2925');
const high = new THREE.Color('#33483f');
const light = new THREE.Vector3(-0.5, 0.8, -0.35).normalize();

// Hill-shaded, with a faint band every 3 m (one press of the height buttons) to read heights by.
// Columns `i0` to `i1` and rows `j0` to `j1` alone (both ends included), the whole ground when left
// out: a vertex is shaded from its neighbours on the whole ground, so pieces side by side meet
// without a seam.
export function groundGeometry(
  { cols, rows, x0, y0, heights }: Ground,
  i0 = 0,
  i1 = cols - 1,
  j0 = 0,
  j1 = rows - 1,
): THREE.BufferGeometry {
  const w = i1 - i0 + 1;
  const h = j1 - j0 + 1;
  const positions = new Float32Array(w * h * 3);
  const colors = new Float32Array(w * h * 3);
  const at = (i: number, j: number): number =>
    required(
      heights[Math.max(0, Math.min(rows - 1, j)) * cols + Math.max(0, Math.min(cols - 1, i))],
    );
  const normal = new THREE.Vector3();
  const color = new THREE.Color();
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const k = (j - j0) * w + i - i0;
      const y = at(i, j);
      positions.set([x0 + i * spacing, y, y0 + j * spacing], k * 3);
      normal.set(at(i - 1, j) - at(i + 1, j), 2 * spacing, at(i, j - 1) - at(i, j + 1)).normalize();
      const shade = Math.max(0, Math.min(1, normal.dot(light) * 1.4 - 0.5));
      color.copy(low).lerp(high, shade);
      if (Math.floor(y / 3) % 2 === 1) color.multiplyScalar(0.93);
      colors.set([color.r, color.g, color.b], k * 3);
    }
  }
  const index = new Uint32Array((w - 1) * (h - 1) * 6);
  let n = 0;
  for (let j = 0; j < h - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const a = j * w + i;
      index.set([a, a + w, a + 1, a + 1, a + w, a + w + 1], n);
      n += 6;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

// Cells a side of a ground tile.
const tile = 64;
// How far past its pavement's box a road's surface can reach, metres.
const overhang = 2;

// The tiles of `n` in a row with a vertex from `a` to `b` (both included).
function tilesOver(a: number, b: number, n: number): number[] {
  const found = [];
  for (let t = Math.max(0, Math.ceil(a / tile) - 1); t <= Math.min(n - 1, b / tile); t++) {
    found.push(t);
  }
  return found;
}

export interface Area {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

// The ground in square tiles. A rebuild told which areas of paving changed works out the ground
// again only round them and rebuilds only the tiles that ground is in.
export class GroundMesh {
  readonly group = new THREE.Group();
  private terrain: Terrain | undefined;
  private ground: Ground | undefined;
  // Row by row.
  private tiles: THREE.Mesh[] = [];
  private readonly material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
  });

  // `changed` holds the boxes of the paving that is new or gone since the last build on the same
  // terrain; without it, all the ground is built again.
  build(
    terrain: Terrain | undefined,
    roads: readonly Elevation[],
    paved: readonly (readonly Point[])[],
    changed?: readonly Area[],
  ): void {
    const ground = this.ground;
    if (
      terrain === undefined ||
      terrain !== this.terrain ||
      ground === undefined ||
      changed === undefined
    ) {
      for (const mesh of this.tiles) mesh.geometry.dispose();
      this.group.clear();
      this.tiles = [];
      this.terrain = terrain;
      this.ground = undefined;
      if (terrain === undefined) return;
      const all = earthworks(terrain, roads, paved);
      this.ground = all;
      const across = Math.ceil((all.cols - 1) / tile);
      const down = Math.ceil((all.rows - 1) / tile);
      for (let n = 0; n < across * down; n++) {
        const mesh = this.tile(all, n % across, Math.floor(n / across));
        this.tiles.push(mesh);
        this.group.add(mesh);
      }
      return;
    }
    const { cols, rows, x0, y0, heights } = ground;
    const across = Math.ceil((cols - 1) / tile);
    const redo = new Set<number>();
    for (const area of changed) {
      // Every vertex a bank from the paving can reach.
      const left = Math.max(0, Math.floor((area.minX - overhang - x0) / spacing) - reach);
      const right = Math.min(cols, Math.ceil((area.maxX + overhang - x0) / spacing) + reach + 1);
      const from = Math.max(0, Math.floor((area.minY - overhang - y0) / spacing) - reach);
      const to = Math.min(rows, Math.ceil((area.maxY + overhang - y0) / spacing) + reach + 1);
      if (left >= right || from >= to) continue;
      const fresh = earthworkArea(terrain, roads, paved, left, right, from, to);
      for (let j = from; j < to; j++) {
        heights.set(
          fresh.subarray((j - from) * (right - left), (j - from + 1) * (right - left)),
          j * cols + left,
        );
      }
      // The tiles with a vertex in the area or next to it, whose shading looks at the area.
      for (const tj of tilesOver(from - 1, to, Math.ceil((rows - 1) / tile))) {
        for (const ti of tilesOver(left - 1, right, across)) redo.add(tj * across + ti);
      }
    }
    for (const n of redo) {
      const old = required(this.tiles[n]);
      old.geometry.dispose();
      this.group.remove(old);
      const mesh = this.tile(ground, n % across, Math.floor(n / across));
      this.tiles[n] = mesh;
      this.group.add(mesh);
    }
  }

  private tile(ground: Ground, ti: number, tj: number): THREE.Mesh {
    const i0 = ti * tile;
    const j0 = tj * tile;
    const geometry = groundGeometry(
      ground,
      i0,
      Math.min(ground.cols - 1, i0 + tile),
      j0,
      Math.min(ground.rows - 1, j0 + tile),
    );
    return new THREE.Mesh(geometry, this.material);
  }
}
