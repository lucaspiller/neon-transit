import type { City } from '@neon-transit/core';
import { heightAt } from '@neon-transit/core';
import { srgb } from '@neon-transit/assets';
import type { Landscape } from './surroundings-field.ts';
import { woodsAt } from './surroundings-cover.ts';
import { meadowAlbedo } from './grass.ts';
import { fbm, mix, smoothstep } from './surroundings-noise.ts';
import type { TerrainChunk } from './terrain.ts';

/**
 * The land round the city as meshes, in city space (z up): square rings of ever coarser grids
 * (BANDS), the nearest meeting the city's own ground at its edge. Each grid keeps its cells
 * out of the ring inside it, and a skirt hangs from every free edge, so the cracks where
 * cells of different sizes meet show ground, not sky. The terrain's colour is painted per
 * vertex: meadow, forest tint on the wooded hills, rock on the steep and the high, snow on
 * the crests, sand at the water's edge.
 */

/** Metres past the city's edge each ring reaches, and the size of its cells. */
export const BANDS: readonly { readonly reach: number; readonly cell: number }[] = [
  { reach: 1200, cell: 32 },
  { reach: 3200, cell: 100 },
  { reach: 8200, cell: 320 },
];

/** The thin cell along the city's border, metres. */
const EDGE_CELL = 1;
/** How far a skirt hangs, metres. */
const SKIRT = 30;
/** The edge's mismatch with the drawn ground (earthworks) fades out over this many metres. */
const FIX_REACH = 250;

export interface RingMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly index: Uint32Array;
}

/** How far the city mesh's edge differs from its heightmap's, along the four sides. */
export function meshEdgeFix(
  city: Pick<City, 'size' | 'terrain' | 'seed'>,
  chunks: readonly TerrainChunk[],
): (x: number, y: number) => number {
  const size = city.size;
  // Per side: the top of the mesh by position along it.
  const sides = [
    new Map<number, number>(),
    new Map<number, number>(),
    new Map<number, number>(),
    new Map<number, number>(),
  ];
  const eps = 1e-3;
  for (const chunk of chunks) {
    const p = chunk.positions;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] ?? 0;
      const y = p[i + 1] ?? 0;
      const z = p[i + 2] ?? 0;
      const put = (side: number, t: number): void => {
        const map = sides[side];
        if (map !== undefined && z > (map.get(t) ?? -Infinity)) {
          map.set(t, z);
        }
      };
      if (x < eps) put(0, y);
      if (x > size - eps) put(1, y);
      if (y < eps) put(2, x);
      if (y > size - eps) put(3, x);
    }
  }
  const lines = sides.map((map, side) =>
    [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([t, z]) => {
        const [x, y] =
          side === 0 ? [0, t] : side === 1 ? [size, t] : side === 2 ? [t, 0] : [t, size];
        const base = heightAt(city, x, y);
        // Only where it is dry: water is the sea's.
        return [t, base < 0.5 ? 0 : Math.max(-15, Math.min(15, z - base))] as const;
      }),
  );
  const along = (side: number, t: number): number => {
    const line = lines[side] ?? [];
    if (line.length === 0) {
      return 0;
    }
    let lo = 0;
    let hi = line.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((line[mid]?.[0] ?? 0) <= t) lo = mid;
      else hi = mid;
    }
    const a = line[lo];
    const b = line[hi];
    if (a === undefined || b === undefined || b[0] === a[0]) {
      return a?.[1] ?? 0;
    }
    const k = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
    // Between dry and wet the earthworks stop at the water, not lift the sea's bed above it.
    if ((a[1] === 0) !== (b[1] === 0)) {
      return k < 0.5 ? a[1] : b[1];
    }
    return mix(a[1], b[1], k);
  };
  return (x, y) => {
    const d = Math.hypot(Math.max(-x, 0, x - size), Math.max(-y, 0, y - size));
    if (d >= FIX_REACH) {
      return 0;
    }
    const cx = Math.min(size, Math.max(0, x));
    const cy = Math.min(size, Math.max(0, y));
    const dz = x < 0 ? along(0, cy) : x > size ? along(1, cy) : y < 0 ? along(2, cx) : along(3, cx);
    return dz * (1 - smoothstep(0, FIX_REACH, d));
  };
}

/** Grid lines from `a` to `b` and `b` to `c`, to `d`, each stretch with cells of about `cell` metres. */
function axis(
  a: number,
  b: number,
  c: number,
  d: number,
  cell: number,
  edgeCell: number,
): number[] {
  const out: number[] = [];
  const stretch = (from: number, to: number): void => {
    const n = Math.max(1, Math.ceil((to - from) / cell - 1e-6));
    for (let i = 0; i < n; i++) {
      out.push(from + ((to - from) * i) / n);
    }
  };
  // Where the ring meets the city's border itself, a thin cell either side: the sea bed there
  // dives from the border's depth to the deep within a metre, so no strip of it shows above
  // the water along the shore.
  const t = edgeCell !== 0 ? Math.min(edgeCell, (b - a) / 2) : 0;
  stretch(a, b - t);
  if (t > 0) stretch(b - t, b);
  stretch(b, c);
  if (t > 0) stretch(c, c + t);
  stretch(c + t, d);
  out.push(d);
  return out;
}

/** Metres from the city's edge over which the forest floor's tint comes in. */
const WOODS_RAMP = 450;
const FOREST = srgb(0x35552f);
const ROCK = srgb(0x7d7a72);
const SNOW = srgb(0xdfe6ea);

/** The painted colour of the land at a point: linear RGB. */
export function landColor(
  seed: number,
  x: number,
  y: number,
  height: number,
  slope: number,
  outside: number,
): [number, number, number] {
  const patch = fbm(x / 380 + 17, y / 380, seed + 7, 3) * 0.5 + 0.5;
  const meadow = meadowAlbedo(seed, x, y);
  // The forest floor comes in with distance from the city's edge, so the ground is the city's
  // meadow where they meet, and the trees stand on it.
  const woods = woodsAt(seed, x, y, height, slope, outside) * smoothstep(0, WOODS_RAMP, outside);
  const rocky = Math.max(smoothstep(0.5, 0.85, slope), smoothstep(820, 1050, height));
  const snow = smoothstep(1060, 1180, height) * (1 - smoothstep(0.8, 1.1, slope));
  const out: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let c = meadow[k] ?? 0;
    c = mix(c, (FOREST[k] ?? 0) * (0.8 + 0.4 * patch), woods);
    c = mix(c, ROCK[k] ?? 0, rocky);
    c = mix(c, SNOW[k] ?? 0, snow);
    out[k] = c;
  }
  return out;
}

/** One ring: cells in [outer0, outer1]² except those inside [inner0, inner1]². */
export function ringMesh(
  land: Landscape,
  seed: number,
  fix: (x: number, y: number) => number,
  inner0: number,
  inner1: number,
  outer0: number,
  outer1: number,
  cell: number,
): RingMesh {
  const xs = axis(outer0, inner0, inner1, outer1, cell, inner0 === 0 ? EDGE_CELL : 0);
  const n = xs.length - 1;
  const eps = 1e-6;
  const inside = (i: number, j: number): boolean =>
    (xs[i] ?? 0) >= inner0 - eps &&
    (xs[i + 1] ?? 0) <= inner1 + eps &&
    (xs[j] ?? 0) >= inner0 - eps &&
    (xs[j + 1] ?? 0) <= inner1 + eps;
  const used = (i: number, j: number): boolean =>
    i >= 0 && j >= 0 && i < n && j < n && !inside(i, j);

  const ids = new Map<number, number>();
  const pos: number[] = [];
  const vertex = (i: number, j: number): number => {
    const key = j * (n + 1) + i;
    const known = ids.get(key);
    if (known !== undefined) {
      return known;
    }
    const x = xs[i] ?? 0;
    const y = xs[j] ?? 0;
    const id = pos.length / 3;
    const z = land.height(x, y) + fix(x, y);
    // Along the city's border itself the shallow shelf is let down under the water (as far as a
    // shelf is let down by the time it is 2.5 m deep), so no strip of bed shows along the shore.
    const t = Math.min(1, Math.max(0, -z / 2.5));
    pos.push(x, y, land.outside(x, y) === 0 ? z - 4 * t * t * (3 - 2 * t) : z);
    ids.set(key, id);
    return id;
  };
  const tris: number[] = [];
  const edges: [number, number][] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (!used(i, j)) {
        continue;
      }
      const a = vertex(i, j);
      const b = vertex(i + 1, j);
      const c = vertex(i + 1, j + 1);
      const d = vertex(i, j + 1);
      if ((i + j) % 2 === 0) {
        tris.push(a, b, c, a, c, d);
      } else {
        tris.push(a, b, d, b, c, d);
      }
      // Free edges get a skirt, running so its face looks out (counter-clockwise from outside).
      if (!used(i, j - 1)) edges.push([a, b]);
      if (!used(i + 1, j)) edges.push([b, c]);
      if (!used(i, j + 1)) edges.push([c, d]);
      if (!used(i - 1, j)) edges.push([d, a]);
    }
  }
  const ground = pos.length / 3;
  const down = new Map<number, number>();
  const hang = (v: number): number => {
    const known = down.get(v);
    if (known !== undefined) {
      return known;
    }
    const id = pos.length / 3;
    pos.push(pos[v * 3] ?? 0, pos[v * 3 + 1] ?? 0, (pos[v * 3 + 2] ?? 0) - SKIRT);
    down.set(v, id);
    return id;
  };
  for (const [p, q] of edges) {
    const pd = hang(p);
    const qd = hang(q);
    tris.push(p, pd, q, q, pd, qd);
  }

  const count = pos.length / 3;
  const normals = new Float32Array(count * 3);
  for (let t = 0; t < tris.length; t += 3) {
    const a = (tris[t] ?? 0) * 3;
    const b = (tris[t + 1] ?? 0) * 3;
    const c = (tris[t + 2] ?? 0) * 3;
    const ux = (pos[b] ?? 0) - (pos[a] ?? 0);
    const uy = (pos[b + 1] ?? 0) - (pos[a + 1] ?? 0);
    const uz = (pos[b + 2] ?? 0) - (pos[a + 2] ?? 0);
    const vx = (pos[c] ?? 0) - (pos[a] ?? 0);
    const vy = (pos[c + 1] ?? 0) - (pos[a + 1] ?? 0);
    const vz = (pos[c + 2] ?? 0) - (pos[a + 2] ?? 0);
    // Only the ground's faces count: a skirt's wall would lean every normal sideways.
    if ((tris[t] ?? 0) >= ground || (tris[t + 1] ?? 0) >= ground || (tris[t + 2] ?? 0) >= ground) {
      continue;
    }
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      normals[v] = (normals[v] ?? 0) + nx;
      normals[v + 1] = (normals[v + 1] ?? 0) + ny;
      normals[v + 2] = (normals[v + 2] ?? 0) + nz;
    }
  }
  for (let v = 0; v < ground; v++) {
    const k = v * 3;
    const l = Math.hypot(normals[k] ?? 0, normals[k + 1] ?? 0, normals[k + 2] ?? 0) || 1;
    normals[k] = (normals[k] ?? 0) / l;
    normals[k + 1] = (normals[k + 1] ?? 0) / l;
    normals[k + 2] = (normals[k + 2] ?? 0) / l;
  }
  // A skirt vertex looks and is coloured like the ground vertex it hangs from.
  const owner = new Int32Array(count).map((_, v) => v);
  for (const [v, id] of down) {
    owner[id] = v;
  }
  const colors = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) {
    const s = owner[v] ?? v;
    normals[v * 3] = normals[s * 3] ?? 0;
    normals[v * 3 + 1] = normals[s * 3 + 1] ?? 0;
    normals[v * 3 + 2] = normals[s * 3 + 2] ?? 1;
    const nz = normals[s * 3 + 2] ?? 1;
    const slope = Math.sqrt(Math.max(0, 1 - nz * nz));
    const [r, g, b] = landColor(
      seed,
      pos[s * 3] ?? 0,
      pos[s * 3 + 1] ?? 0,
      pos[s * 3 + 2] ?? 0,
      slope,
      land.outside(pos[s * 3] ?? 0, pos[s * 3 + 1] ?? 0),
    );
    colors[v * 3] = r;
    colors[v * 3 + 1] = g;
    colors[v * 3 + 2] = b;
  }
  return {
    positions: new Float32Array(pos),
    normals,
    colors,
    index: new Uint32Array(tris),
  };
}
