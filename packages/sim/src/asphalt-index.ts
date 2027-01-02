import type { Asphalt } from './lane-curves.ts';
import { ringKey } from './turn-memo.ts';

/** Metres a side of AsphaltIndex's grid cells. */
const CELL = 64;

/** Each surface's ring in city space, by Road Lab's ring: a city edit keeps most of them. */
const converted = new WeakMap<readonly { x: number; y: number }[], Asphalt | null>();
/** Each ring's part of a turn's key (see turnKey), worked out when first wanted. */
const keys = new WeakMap<Asphalt, string>();

/** A surface's asphalt in city space (Road Lab's y runs down; the city's up), or null for none. */
function toAsphalt(ring: readonly { x: number; y: number }[]): Asphalt | null {
  if (ring.length < 3) {
    return null;
  }
  const xs = new Float64Array(ring.length);
  const ys = new Float64Array(ring.length);
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  ring.forEach((q, i) => {
    xs[i] = q.x;
    ys[i] = -q.y;
    minX = Math.min(minX, q.x);
    maxX = Math.max(maxX, q.x);
    minY = Math.min(minY, -q.y);
    maxY = Math.max(maxY, -q.y);
  });
  return { xs, ys, minX, maxX, minY, maxY };
}

/**
 * Road Lab's asphalt (streets, junctions, bends, transitions) in city space, found by box: for
 * keeping turns on it. A ring is converted once, whichever city after an edit holds it.
 */
export class AsphaltIndex {
  private readonly rings: Asphalt[] = [];
  /** Ring indices by grid cell, made the first time a box is asked for. */
  private grid: Map<number, number[]> | undefined;
  /** The grid's cells cover columns [0] to [1] and rows [2] to [3]. */
  private cells: [number, number, number, number] = [0, -1, 0, -1];

  constructor(surfaces: readonly { readonly asphalt?: readonly { x: number; y: number }[] }[]) {
    for (const surface of surfaces) {
      const ring = surface.asphalt ?? [];
      let asphalt = converted.get(ring);
      if (asphalt === undefined) {
        asphalt = toAsphalt(ring);
        converted.set(ring, asphalt);
      }
      if (asphalt !== null) {
        this.rings.push(asphalt);
      }
    }
  }

  /** Whether there's any asphalt at all (Road Lab laid the city out with surfaces). */
  get any(): boolean {
    return this.rings.length > 0;
  }

  /** The rings whose boxes meet the box, in the order they were given, and their keys. */
  near(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): { near: Asphalt[]; keys: string[] } {
    const grid = (this.grid ??= this.index());
    const found = new Set<number>();
    const [i0, i1, j0, j1] = this.cells;
    for (
      let j = Math.max(Math.floor(minY / CELL), j0);
      j <= Math.min(Math.floor(maxY / CELL), j1);
      j++
    ) {
      for (
        let i = Math.max(Math.floor(minX / CELL), i0);
        i <= Math.min(Math.floor(maxX / CELL), i1);
        i++
      ) {
        for (const r of grid.get(cellKey(i, j)) ?? []) {
          found.add(r);
        }
      }
    }
    const near: Asphalt[] = [];
    const rings: string[] = [];
    for (const r of [...found].sort((a, b) => a - b)) {
      const q = this.rings[r];
      if (q !== undefined && q.maxX >= minX && q.minX <= maxX && q.maxY >= minY && q.minY <= maxY) {
        near.push(q);
        let key = keys.get(q);
        if (key === undefined) {
          key = ringKey(q.xs, q.ys);
          keys.set(q, key);
        }
        rings.push(key);
      }
    }
    return { near, keys: rings };
  }

  private index(): Map<number, number[]> {
    const grid = new Map<number, number[]>();
    let [i0, i1, j0, j1] = [Infinity, -Infinity, Infinity, -Infinity];
    this.rings.forEach((q, r) => {
      i0 = Math.min(i0, Math.floor(q.minX / CELL));
      i1 = Math.max(i1, Math.floor(q.maxX / CELL));
      j0 = Math.min(j0, Math.floor(q.minY / CELL));
      j1 = Math.max(j1, Math.floor(q.maxY / CELL));
      for (let j = Math.floor(q.minY / CELL); j <= Math.floor(q.maxY / CELL); j++) {
        for (let i = Math.floor(q.minX / CELL); i <= Math.floor(q.maxX / CELL); i++) {
          const key = cellKey(i, j);
          const list = grid.get(key);
          if (list === undefined) {
            grid.set(key, [r]);
          } else {
            list.push(r);
          }
        }
      }
    });
    this.cells = [i0, i1, j0, j1];
    return grid;
  }
}

/** A grid cell's key; cells run well within ±2^15 either way. */
const cellKey = (i: number, j: number): number => (j + 32_768) * 65_536 + (i + 32_768);
