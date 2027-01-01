import type { Vec2 } from '@neon-transit/assets';
import { forecourtTop, polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { cityRoads, heightAt, polygonCount, polygonRange } from '@neon-transit/core';
import { groundSize } from '@neon-transit/roadlab/terrain3d.ts';
import type { FittedLot } from './fit.ts';
import { fitBareLot, fitLot } from './fit.ts';
import { forecourtFront, frontLayout } from './front-layout.ts';
import { flushFloor } from './front-station.ts';

/**
 * Where each building's floor is, and the ground held under it. A building
 * stands as high as the highest ground under its corners, but where its front
 * wall is up against the pavement it stands level with the pavement at the
 * wall's uphill end instead (see flushFloor): the shop floor meets the street.
 * Either way the drawn ground is kept just under the floor inside the
 * footprint, so earth never shows in a room, and under a forecourt's paving
 * (front-layout.ts), so earth never shows through that either.
 */

/** The ground inside a footprint sits this far under the floor. */
export const UNDER_FLOOR = 0.06;
/** And under a forecourt's paving, its top. */
const UNDER_PAVING = 0.1;

/** Every lot's fit, in lot order (undefined where it holds no building), kept per city. */
const fits = new WeakMap<City, (FittedLot | null | undefined)[]>();

/** Lot `lot`'s fit (undefined where it holds no building), worked out once per city. */
export function lotFit(city: City, lot: number): FittedLot | undefined {
  let known = fits.get(city);
  if (known === undefined) {
    known = [];
    fits.set(city, known);
  }
  let fit = known[lot];
  if (fit === undefined) {
    fit = fitLot(city, lot) ?? null;
    known[lot] = fit;
  }
  return fit ?? undefined;
}

/** Every lot's fit without sign and ad plans, kept per city. */
const bareFits = new WeakMap<City, (FittedLot | null | undefined)[]>();

/** Lot `lot`'s footprint and the rest, its full fit if that's known, else one without plans. */
function lotShape(city: City, lot: number): FittedLot | undefined {
  const full = fits.get(city)?.[lot];
  if (full !== undefined) {
    return full ?? undefined;
  }
  let known = bareFits.get(city);
  if (known === undefined) {
    known = [];
    bareFits.set(city, known);
  }
  let fit = known[lot];
  if (fit === undefined) {
    fit = fitBareLot(city, lot) ?? null;
    known[lot] = fit;
  }
  return fit ?? undefined;
}

export function cityFits(city: City): readonly (FittedLot | undefined)[] {
  return Array.from({ length: polygonCount(city.lots.polygons) }, (_, lot) => lotFit(city, lot));
}

/** The footprint's ring in city space. */
export function footprintRing(fit: FittedLot): Vec2[] {
  return fit.input.footprint.map(([x, y]): Vec2 => [x + fit.x, y + fit.y]);
}

/** The highest and lowest natural ground under the footprint's corners. */
export function cornerRange(city: City, fit: FittedLot): { high: number; low: number } {
  let low = Infinity;
  let high = -Infinity;
  for (const [x, y] of fit.input.footprint) {
    const h = heightAt(city, x + fit.x, y + fit.y);
    low = Math.min(low, h);
    high = Math.max(high, h);
  }
  return { high, low };
}

/** The height of a fitted building's floor, city metres. */
export function lotFloor(city: City, fit: FittedLot): number {
  return flushFloor(city, fit)?.floor ?? cornerRange(city, fit).high;
}

/** Whether a segment crosses another. */
function crosses(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return (
    side(ax, ay, bx, by, cx, cy) !== side(ax, ay, bx, by, dx, dy) &&
    side(cx, cy, dx, dy, ax, ay) !== side(cx, cy, dx, dy, bx, by)
  );
}

/** Whether a ring and the box [x0, x1] by [y0, y1] overlap. */
function overlaps(ring: readonly Vec2[], x0: number, y0: number, x1: number, y1: number): boolean {
  const corners: Vec2[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  if (corners.some(([x, y]) => polygon.contains(ring, x, y))) {
    return true;
  }
  for (let k = 0; k < ring.length; k++) {
    const [px, py] = ring[k] ?? [0, 0];
    const [qx, qy] = ring[(k + 1) % ring.length] ?? [0, 0];
    if (px >= x0 && px <= x1 && py >= y0 && py <= y1) {
      return true;
    }
    for (let c = 0; c < 4; c++) {
      const [cx, cy] = corners[c] ?? [0, 0];
      const [ex, ey] = corners[(c + 1) % 4] ?? [0, 0];
      if (crosses(px, py, qx, qy, cx, cy, ex, ey)) {
        return true;
      }
    }
  }
  return false;
}

const caps = new WeakMap<City, (i: number, j: number) => number>();

/** Cells along a side of the blocks groundCaps works out at a time. */
const CAP_BLOCK = 16;
/** Metres past its lot a building's forecourt may reach, with room to spare. */
const FORECOURT_REACH = 12;

/**
 * The most the ground mesh's vertex (i, j) (j counting north) may stand at,
 * Infinity for most: every vertex of a triangle that lies under a building
 * is held under that building's floor, so the ground inside the footprint is
 * too, at the cost of a bank a cell wide round the walls where the ground
 * is higher than the floor.
 */
export function groundCaps(city: City): (i: number, j: number) => number {
  const known = caps.get(city);
  if (known !== undefined) {
    return known;
  }
  const terrain = cityRoads(city).network.terrain;
  if (terrain === undefined) {
    throw new Error('The city network has no terrain');
  }
  const { cols } = groundSize(terrain);
  const spacing = (terrain.spacing * (terrain.cols - 1)) / (cols - 1);
  const held = new Map<number, number>();
  // Holds every vertex of each cell the ring overlaps under cap(its box).
  const hold = (
    ring: readonly Vec2[],
    cap: (x0: number, y0: number, x1: number, y1: number) => number,
  ) => {
    const box = polygon.bounds(ring);
    const i0 = Math.floor((box.minX - terrain.x0) / spacing);
    const i1 = Math.floor((box.maxX - terrain.x0) / spacing);
    const j0 = Math.floor(box.minY / spacing);
    const j1 = Math.floor(box.maxY / spacing);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const [x0, y0] = [terrain.x0 + i * spacing, j * spacing];
        if (!overlaps(ring, x0, y0, x0 + spacing, y0 + spacing)) {
          continue;
        }
        const limit = cap(x0, y0, x0 + spacing, y0 + spacing);
        for (const [a, b] of [
          [i, j],
          [i + 1, j],
          [i, j + 1],
          [i + 1, j + 1],
        ] as const) {
          const key = b * cols + a;
          held.set(key, Math.min(held.get(key) ?? Infinity, limit));
        }
      }
    }
  };
  const holdLot = (lot: number): void => {
    const fit = lotShape(city, lot);
    if (fit === undefined) {
      return;
    }
    const floor = lotFloor(city, fit);
    hold(footprintRing(fit), () => floor - UNDER_FLOOR);
    const layout = frontLayout(city, fit);
    const front = layout === undefined ? undefined : forecourtFront(fit, layout, floor);
    if (layout === undefined || front === undefined) {
      return;
    }
    // The forecourt: its paving's rectangle, the ground held under the paving's top where the cell is.
    const { dx, dy, ux, uy, length, room } = layout;
    const top = forecourtTop(front.input);
    const frame = (x: number, y: number): Vec2 => [dx + ux * y + uy * x, dy + uy * y - ux * x];
    const ring = [
      frame(-room[0], 0),
      frame(room[1], 0),
      frame(room[1], length),
      frame(-room[0], length),
    ];
    hold(ring, (x0, y0, x1, y1) => {
      // The lowest the paving is over the part of the cell it covers, sampled and clamped into the rectangle.
      let low = Infinity;
      for (const px of [x0, (x0 + x1) / 2, x1]) {
        for (const py of [y0, (y0 + y1) / 2, y1]) {
          const x = (px - dx) * uy - (py - dy) * ux;
          const y = (px - dx) * ux + (py - dy) * uy;
          low = Math.min(
            low,
            top(Math.min(room[1], Math.max(-room[0], x)), Math.min(length, Math.max(0, y))),
          );
        }
      }
      return floor + low - UNDER_PAVING;
    });
  };
  // Each lot is held the first time a block of vertices it may reach is asked for (min doesn't
  // mind the order), so a few heights near one spot fit only the lots round it.
  const reach = FORECOURT_REACH + spacing;
  const { polygons } = city.lots;
  const blockCols = Math.ceil(cols / CAP_BLOCK) + 1;
  const lotsOf = new Map<number, number[]>();
  for (let lot = 0; lot < polygonCount(polygons); lot++) {
    const [begin, end] = polygonRange(polygons, lot);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let k = begin; k < end; k++) {
      const x = polygons.x[k] ?? 0;
      const y = polygons.y[k] ?? 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const block = (metres: number): number => Math.floor(Math.max(0, metres / spacing) / CAP_BLOCK);
    for (let bj = block(minY - reach); bj <= block(maxY + reach); bj++) {
      for (
        let bi = block(minX - reach - terrain.x0);
        bi <= block(maxX + reach - terrain.x0);
        bi++
      ) {
        const key = bj * blockCols + bi;
        const list = lotsOf.get(key) ?? [];
        list.push(lot);
        lotsOf.set(key, list);
      }
    }
  }
  const done = new Set<number>();
  const at = (i: number, j: number): number => {
    const key =
      Math.floor(Math.max(0, j) / CAP_BLOCK) * blockCols + Math.floor(Math.max(0, i) / CAP_BLOCK);
    const lots = lotsOf.get(key);
    if (lots !== undefined) {
      lotsOf.delete(key);
      for (const lot of lots) {
        if (!done.has(lot)) {
          done.add(lot);
          holdLot(lot);
        }
      }
    }
    return held.get(j * cols + i) ?? Infinity;
  };
  caps.set(city, at);
  return at;
}
