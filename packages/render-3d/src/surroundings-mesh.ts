import { srgb } from '@neon-transit/assets';
import type { Landscape } from './surroundings-field.ts';
import { woodsAt } from './surroundings-cover.ts';
import { meadowAlbedo } from './grass.ts';
import { fbm, mix, smoothstep } from './surroundings-noise.ts';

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
  { reach: 400, cell: 16 },
  { reach: 1200, cell: 32 },
  { reach: 3200, cell: 100 },
  { reach: 8200, cell: 320 },
];

/** How far a skirt hangs, metres. */
const SKIRT = 30;
/** How far under the city the first ring's flap reaches, metres, and how far below the ground it lies. */
const FLAP_REACH = 8;
const FLAP_DROP = 0.3;
/** The edge's mismatch with the drawn ground (earthworks) fades out over this many metres. */
const FIX_REACH = 250;
/**
 * The first ring meets the city's border through fine rows of vertices: how far each is from the
 * border, and how far apart its vertices are along it. The border itself (0) has the city mesh's
 * own vertices; the last row is where the ring's regular grid takes over.
 */
const ROWS: readonly (readonly [number, number])[] = [
  [3, 3],
  [6, 6],
  [12, 6],
  [24, 12],
  [48, 12],
  [96, 0],
];

export interface RingMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly index: Uint32Array;
}

/** The city mesh's border, the four sides: west, east, south, north (see drawnEdge). */
export type Border = readonly {
  readonly t: Float64Array;
  readonly z: Float64Array;
  readonly normals: Float32Array;
}[];

/**
 * How far the city mesh's border differs from the land's height there (the earthworks), along the
 * four sides, fading out away from it.
 */
export function borderFix(land: Landscape, border: Border): (x: number, y: number) => number {
  const size = land.size;
  const lines = border.map((side, s) =>
    Array.from(side.t, (t, k) => {
      const [x, y] = s === 0 ? [0, t] : s === 1 ? [size, t] : s === 2 ? [t, 0] : [t, size];
      return Math.max(-15, Math.min(15, (side.z[k] ?? 0) - land.height(x, y)));
    }),
  );
  const along = (s: number, t: number): number => {
    const side = border[s];
    const line = lines[s];
    if (side === undefined || line === undefined || line.length === 0) {
      return 0;
    }
    const n = side.t.length;
    const step = ((side.t[n - 1] ?? 0) - (side.t[0] ?? 0)) / (n - 1);
    const f = Math.min(n - 1 - 1e-9, Math.max(0, (t - (side.t[0] ?? 0)) / step));
    const i = Math.floor(f);
    return mix(line[i] ?? 0, line[i + 1] ?? 0, f - i);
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
function axis(a: number, b: number, c: number, d: number, cell: number): number[] {
  const out: number[] = [];
  const stretch = (from: number, to: number): void => {
    const n = Math.max(1, Math.ceil((to - from) / cell - 1e-6));
    for (let i = 0; i < n; i++) {
      out.push(from + ((to - from) * i) / n);
    }
  };
  stretch(a, b);
  stretch(b, c);
  stretch(c, d);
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

/**
 * One ring: cells in [outer0, outer1]² except those inside [inner0, inner1]². The first ring
 * (`border` given, inner0 0) is cut short of the city by fine rows of vertices (ROWS): the row
 * on the border is the city mesh's own vertices (position, height and normal), and each row
 * out from it is stitched to the last with triangles, so nothing is cracked, overlapped or
 * stepped where the two meshes meet.
 */
export function ringMesh(
  land: Landscape,
  seed: number,
  fix: (x: number, y: number) => number,
  border: Border | undefined,
  drawn: (x: number, y: number) => number,
  inner0: number,
  inner1: number,
  outer0: number,
  outer1: number,
  cell: number,
): RingMesh {
  const banded = border !== undefined && inner0 === 0;
  const last = ROWS[ROWS.length - 1]?.[0] ?? 0;
  const hole0 = banded ? inner0 - last : inner0;
  const hole1 = banded ? inner1 + last : inner1;
  const xs = axis(outer0, hole0, hole1, outer1, cell);
  const n = xs.length - 1;
  const eps = 1e-6;
  const inside = (i: number, j: number): boolean =>
    (xs[i] ?? 0) >= hole0 - eps &&
    (xs[i + 1] ?? 0) <= hole1 + eps &&
    (xs[j] ?? 0) >= hole0 - eps &&
    (xs[j + 1] ?? 0) <= hole1 + eps;
  const inRange = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < n && j < n;
  const used = (i: number, j: number): boolean => inRange(i, j) && !inside(i, j);
  // Where a ring's cells stop a skirt hangs, except at the first ring's fine rows: they go on.
  const free = (i: number, j: number): boolean => !used(i, j) && !(banded && inRange(i, j));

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
    pos.push(x, y, land.height(x, y) + fix(x, y));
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
      if (free(i, j - 1)) edges.push([a, b]);
      if (free(i + 1, j)) edges.push([b, c]);
      if (free(i, j + 1)) edges.push([c, d]);
      if (free(i - 1, j)) edges.push([d, a]);
    }
  }

  // The first ring's fine rows, border to grid, and the normals the border's vertices must keep.
  const keep = new Map<number, [number, number, number]>();
  if (banded) {
    const size = land.size;
    const rowIds = new Map<string, number>();
    const put = (x: number, y: number, z: number): number => {
      const key = `${x.toFixed(4)},${y.toFixed(4)}`;
      const known = rowIds.get(key);
      if (known !== undefined) {
        return known;
      }
      const id = pos.length / 3;
      pos.push(x, y, z);
      rowIds.set(key, id);
      return id;
    };
    /** A side's vertices at distance `d` out, along it from corner to corner: [t, id]. */
    const row = (side: number, k: number): (readonly [number, number])[] => {
      const d = k === 0 ? 0 : (ROWS[k - 1]?.[0] ?? 0);
      const at = (t: number): [number, number] =>
        side === 0 ? [-d, t] : side === 1 ? [size + d, t] : side === 2 ? [t, -d] : [t, size + d];
      if (k === 0) {
        const data = border[side];
        return Array.from(data?.t ?? [], (t, m) => {
          const [x, y] = at(t);
          const id = put(x, y, data?.z[m] ?? 0);
          keep.set(id, [
            data?.normals[m * 3] ?? 0,
            data?.normals[m * 3 + 1] ?? 0,
            data?.normals[m * 3 + 2] ?? 1,
          ]);
          return [t, id] as const;
        });
      }
      const step = ROWS[k - 1]?.[1] ?? 0;
      if (step === 0) {
        // The grid's own vertices round the hole.
        const lo = xs.findIndex((v) => Math.abs(v - hole0) < eps);
        const hi = xs.findIndex((v) => Math.abs(v - hole1) < eps);
        const out: (readonly [number, number])[] = [];
        for (let m = lo; m <= hi; m++) {
          const [i, j] =
            side === 0 ? [lo, m] : side === 1 ? [hi, m] : side === 2 ? [m, lo] : [m, hi];
          out.push([xs[m] ?? 0, vertex(i, j)] as const);
        }
        return out;
      }
      const count = Math.ceil((size + 2 * d) / step - eps);
      return Array.from({ length: count + 1 }, (_, m) => {
        const t = -d + ((size + 2 * d) * m) / count;
        const [x, y] = at(t);
        return [t, put(x, y, land.height(x, y) + fix(x, y))] as const;
      });
    };
    const up = (a: number, b: number, c: number): void => {
      const cross =
        ((pos[b * 3] ?? 0) - (pos[a * 3] ?? 0)) * ((pos[c * 3 + 1] ?? 0) - (pos[a * 3 + 1] ?? 0)) -
        ((pos[b * 3 + 1] ?? 0) - (pos[a * 3 + 1] ?? 0)) * ((pos[c * 3] ?? 0) - (pos[a * 3] ?? 0));
      if (cross >= 0) tris.push(a, b, c);
      else tris.push(a, c, b);
    };
    for (let side = 0; side < 4; side++) {
      let inner = row(side, 0);
      // A flap under the city's ground, a few metres in and a hair below it: where a crack or a
      // T-junction (the city's coarser levels have fewer border vertices) opens between the
      // meshes, it shows the same grass, not the sea's dark plane far below.
      const flap = inner.map(([along], m) => {
        const d = FLAP_REACH;
        // Kept off the other sides' borders at the corners.
        const t = Math.min(size - d, Math.max(d, along));
        const [x, y] =
          side === 0 ? [d, t] : side === 1 ? [size - d, t] : side === 2 ? [t, d] : [t, size - d];
        const id = put(x, y, drawn(x, y) - FLAP_DROP);
        const own = keep.get(inner[m]?.[1] ?? 0);
        if (own !== undefined) {
          keep.set(id, own);
        }
        return id;
      });
      for (let m = 0; m + 1 < inner.length; m++) {
        const a = inner[m]?.[1] ?? 0;
        const b = inner[m + 1]?.[1] ?? 0;
        up(a, b, flap[m] ?? 0);
        up(b, flap[m + 1] ?? 0, flap[m] ?? 0);
      }
      for (let k = 1; k <= ROWS.length; k++) {
        const outer = row(side, k);
        // Zip the two rows: always step along the one whose next vertex is nearer.
        let a = 0;
        let b = 0;
        while (a < inner.length - 1 || b < outer.length - 1) {
          const nextA = inner[a + 1]?.[0] ?? Infinity;
          const nextB = outer[b + 1]?.[0] ?? Infinity;
          if (nextA <= nextB && a < inner.length - 1) {
            up(inner[a]?.[1] ?? 0, inner[a + 1]?.[1] ?? 0, outer[b]?.[1] ?? 0);
            a++;
          } else {
            up(inner[a]?.[1] ?? 0, outer[b + 1]?.[1] ?? 0, outer[b]?.[1] ?? 0);
            b++;
          }
        }
        inner = outer;
      }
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
    const own = keep.get(v);
    if (own !== undefined) {
      normals.set(own, k);
      continue;
    }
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
