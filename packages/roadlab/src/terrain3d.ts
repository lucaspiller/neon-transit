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
  const x0 = terrain.x0;
  const y0 = terrain.y0;
  const { cols, rows } = groundSize(terrain);
  const reach = Math.ceil(band / spacing) + 2;
  // The rows looked at: the band and as far as a bank reaches either side. `k` counts from `r0`.
  const r0 = Math.max(0, from - reach);
  const r1 = Math.min(rows, to + reach);
  const natural = new Float32Array(cols * (r1 - r0));
  // How far each vertex is moved, and whether a road decided it (NaN: no road on it).
  const shift = new Float32Array(cols * (r1 - r0)).fill(Number.NaN);
  // 1 under a paved outline's box, 2 within the band of one: the rest is left as it is.
  const near = new Uint8Array(cols * (r1 - r0));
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
      for (let i = Math.max(0, i0 - reach); i <= Math.min(cols - 1, i1 + reach); i++) {
        const k = (j - r0) * cols + i;
        const inside = i >= i0 && i <= i1 && j >= j0 && j <= j1;
        if (inside) near[k] = 1;
        else if (near[k] === 0) near[k] = 2;
      }
    }
  }
  for (let j = r0; j < r1; j++) {
    for (let i = 0; i < cols; i++) {
      const k = (j - r0) * cols + i;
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
    }
  }
  // Off the roads, the nearest road vertex's shift, fading out across the band.
  const heights = natural.slice((from - r0) * cols, (to - r0) * cols);
  for (let j = from; j < to; j++) {
    for (let i = 0; i < cols; i++) {
      const k = (j - r0) * cols + i;
      const out = (j - from) * cols + i;
      if (near[k] === 0) continue;
      const own = required(shift[k]);
      if (!Number.isNaN(own)) {
        heights[out] = required(natural[k]) + own;
        continue;
      }
      let best = Infinity;
      let moved = 0;
      for (let b = Math.max(0, j - reach); b <= Math.min(rows - 1, j + reach); b++) {
        for (let a = Math.max(0, i - reach); a <= Math.min(cols - 1, i + reach); a++) {
          const s = required(shift[(b - r0) * cols + a]);
          if (Number.isNaN(s)) continue;
          const d = Math.hypot(a - i, b - j) * spacing;
          if (d < best) {
            best = d;
            moved = s;
          }
        }
      }
      // Vertices a cell from a road take its full shift, so no ground triangle spans a road edge
      // above the asphalt; then the bank slopes back.
      const gone = Math.max(0, best - 1.5 * spacing);
      if (gone < band) heights[out] = required(natural[k]) + moved * (1 - gone / band);
    }
  }
  return heights;
}

const low = new THREE.Color('#1a2925');
const high = new THREE.Color('#33483f');
const light = new THREE.Vector3(-0.5, 0.8, -0.35).normalize();

// Hill-shaded, with a faint band every 3 m (one press of the height buttons) to read heights by.
export function groundGeometry({ cols, rows, x0, y0, heights }: Ground): THREE.BufferGeometry {
  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const at = (i: number, j: number): number =>
    required(
      heights[Math.max(0, Math.min(rows - 1, j)) * cols + Math.max(0, Math.min(cols - 1, i))],
    );
  const normal = new THREE.Vector3();
  const color = new THREE.Color();
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      const h = at(i, j);
      positions.set([x0 + i * spacing, h, y0 + j * spacing], k * 3);
      normal.set(at(i - 1, j) - at(i + 1, j), 2 * spacing, at(i, j - 1) - at(i, j + 1)).normalize();
      const shade = Math.max(0, Math.min(1, normal.dot(light) * 1.4 - 0.5));
      color.copy(low).lerp(high, shade);
      if (Math.floor(h / 3) % 2 === 1) color.multiplyScalar(0.93);
      colors.set([color.r, color.g, color.b], k * 3);
    }
  }
  const index = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let n = 0;
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const a = j * cols + i;
      index.set([a, a + cols, a + 1, a + 1, a + cols, a + cols + 1], n);
      n += 6;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

export class GroundMesh {
  readonly group = new THREE.Group();
  private mesh: THREE.Mesh | undefined;
  private readonly material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
  });

  build(
    terrain: Terrain | undefined,
    roads: readonly Elevation[],
    paved: readonly (readonly Point[])[],
  ): void {
    this.mesh?.geometry.dispose();
    this.group.clear();
    this.mesh = undefined;
    if (terrain === undefined) return;
    this.mesh = new THREE.Mesh(groundGeometry(earthworks(terrain, roads, paved)), this.material);
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);
  }
}
