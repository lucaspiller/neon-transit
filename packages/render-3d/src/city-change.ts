import type { City } from '@neon-transit/core';
import { LAND_USES } from '@neon-transit/core';

/** Min x, min y, max x, max y, city metres. */
export type Area = readonly [number, number, number, number];

/**
 * How far past the streets and lots an edit changed its effects on the scene reach: the earth
 * banked up to a road, a road surface's middle moving into the next cell. Checked on seed 42's
 * depots, the furthest was 10 m.
 */
export const EDIT_REACH = 40;

/**
 * Where an edited city differs from the one it was made from, grown by EDIT_REACH: the streets
 * that are new, gone or changed (both ends, before and after) and the lots whose street or uses
 * changed. Undefined when nothing did. Only for an edit of streets and lots: the same ground,
 * blocks and districts (`sameLand`).
 */
export function changedArea(before: City, after: City): Area | undefined {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (x: number, y: number): void => {
    box[0] = Math.min(box[0] ?? 0, x);
    box[1] = Math.min(box[1] ?? 0, y);
    box[2] = Math.max(box[2] ?? 0, x);
    box[3] = Math.max(box[3] ?? 0, y);
  };
  const edge = (city: City, e: number): void => {
    for (const n of [city.edges.from[e] ?? 0, city.edges.to[e] ?? 0]) {
      add(city.nodes.x[n] ?? 0, city.nodes.y[n] ?? 0);
    }
  };
  const moved = (n: number): boolean =>
    n >= before.nodes.x.length ||
    before.nodes.x[n] !== after.nodes.x[n] ||
    before.nodes.y[n] !== after.nodes.y[n] ||
    before.nodes.z[n] !== after.nodes.z[n];
  const a = before.edges;
  const b = after.edges;
  for (let e = 0; e < Math.max(a.from.length, b.from.length); e++) {
    const gone = e >= b.from.length;
    const made = e >= a.from.length;
    if (
      gone ||
      made ||
      a.from[e] !== b.from[e] ||
      a.to[e] !== b.to[e] ||
      a.kind[e] !== b.kind[e] ||
      a.flags[e] !== b.flags[e] ||
      moved(b.from[e] ?? 0) ||
      moved(b.to[e] ?? 0)
    ) {
      if (!made) {
        edge(before, e);
      }
      if (!gone) {
        edge(after, e);
      }
    }
  }
  const { polygons } = after.lots;
  for (let lot = 0; lot < after.lots.block.length; lot++) {
    const changed =
      before.lots.frontEdge[lot] !== after.lots.frontEdge[lot] ||
      LAND_USES.some((use) => before.lots.uses[use][lot] !== after.lots.uses[use][lot]);
    if (changed) {
      const end = polygons.start[lot + 1] ?? polygons.x.length;
      for (let k = polygons.start[lot] ?? 0; k < end; k++) {
        add(polygons.x[k] ?? 0, polygons.y[k] ?? 0);
      }
    }
  }
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = box;
  if (x0 > x1) {
    return undefined;
  }
  return [x0 - EDIT_REACH, y0 - EDIT_REACH, x1 + EDIT_REACH, y1 + EDIT_REACH];
}

/**
 * Whether `after` is `before` with only its streets and lots edited, as changedArea wants: the
 * same ground, blocks, districts and lot shapes. By value: a city the worker posts is a copy.
 */
export function sameLand(before: City, after: City): boolean {
  return (
    before.size === after.size &&
    before.seed === after.seed &&
    same(before.terrain, after.terrain) &&
    same(before.blocks, after.blocks) &&
    same(before.districts, after.districts) &&
    same(before.centres, after.centres) &&
    same(before.lots.polygons, after.lots.polygons) &&
    before.lots.block.length === after.lots.block.length
  );
}

/** Deep equality of plain data: objects, arrays and typed arrays of numbers and strings. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.byteLength !== b.byteLength) {
      return false;
    }
    const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    return x.every((v, i) => v === y[i]);
  }
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

/** Whether two areas overlap (touching counts). */
export const areasMeet = (a: Area, b: Area): boolean =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
