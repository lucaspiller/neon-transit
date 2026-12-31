import type { FrontageInput, Vec2 } from '@neon-transit/assets';
import { FRONTAGE_STEP, frontageFlight, hasForecourt, polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { polygonCount, STREET_WIDTH } from '@neon-transit/core';
import type { StreetKind } from '@neon-transit/core';
import type { FittedLot } from './fit.ts';
import { lotRing } from './fit.ts';
import {
  DECK_HEIGHT,
  KERB_TOP,
  nearestStation,
  SHORTEST,
  streetOf,
  TUCK,
} from './front-station.ts';

/**
 * Where a building's frontage goes, before the ground is asked: the way from
 * the middle of its front wall square across to the back of the pavement,
 * the room either side, and the pavement's height at the end. A frontage
 * with a forecourt is fitted from this alone (`forecourtFront`): its paving
 * is a ramp from the floor to the pavement, whatever the ground does, and the
 * ground is held under it (see floors.ts).
 */

/** A frontage ready to build, and where its frame goes in the city. */
export interface FittedFrontage {
  readonly input: FrontageInput;
  /** The door: the frame's origin, city metres, z the building's floor. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Radians about z that turn the frame's +y onto the path. */
  readonly rotation: number;
}

/** The paving's end sits this far under the pavement's top, ground to top of paving. */
export const SUNK = 0.1;
/** No path when the wall is this far from the pavement (or closer than SHORTEST). */
const LONGEST = 45;
/** No path when it would leave the wall at more than this to square (cos 35°). */
const MOST_SKEW = Math.cos((35 * Math.PI) / 180);
/** Room either side is the front's width, less this, so nothing touches the next lot. */
const MARGIN = 0.25;

/** Lots by a coarse grid of their boxes, to ask what lot a point is in. */
interface LotGrid {
  readonly cell: number;
  readonly cols: number;
  readonly lots: Map<number, number[]>;
  readonly rings: Vec2[][];
}

const grids = new WeakMap<City, LotGrid>();

function lotGrid(city: City): LotGrid {
  let grid = grids.get(city);
  if (grid === undefined) {
    const cell = 40;
    const cols = Math.ceil(city.size / cell) + 1;
    const lots = new Map<number, number[]>();
    const rings: Vec2[][] = [];
    for (let lot = 0; lot < polygonCount(city.lots.polygons); lot++) {
      const ring = lotRing(city, lot);
      rings.push(ring);
      const { minX, minY, maxX, maxY } = polygon.bounds(ring);
      for (let j = Math.floor(minY / cell); j <= Math.floor(maxY / cell); j++) {
        for (let i = Math.floor(minX / cell); i <= Math.floor(maxX / cell); i++) {
          const key = j * cols + i;
          const list = lots.get(key);
          if (list === undefined) {
            lots.set(key, [lot]);
          } else {
            list.push(lot);
          }
        }
      }
    }
    grid = { cell, cols, lots, rings };
    grids.set(city, grid);
  }
  return grid;
}

/** Whether (x, y) is on a lot other than `lot`. */
function onOtherLot(grid: LotGrid, lot: number, x: number, y: number): boolean {
  const key = Math.floor(y / grid.cell) * grid.cols + Math.floor(x / grid.cell);
  for (const other of grid.lots.get(key) ?? []) {
    const ring = grid.rings[other];
    if (other !== lot && ring !== undefined && polygon.contains(ring, x, y)) {
      return true;
    }
  }
  return false;
}

/** The way out from a front wall, square to its street, in the city's space. */
export interface FrontLayout {
  /** The door: the wall's middle. */
  readonly dx: number;
  readonly dy: number;
  /** Unit vector out toward the pavement's back, and the wall's outward normal. */
  readonly ux: number;
  readonly uy: number;
  readonly nx: number;
  readonly ny: number;
  /** Wall to the back of the pavement, and the room each side (toward -x, +x of the frame). */
  readonly length: number;
  readonly room: readonly [number, number];
  /** Just under the pavement's top at the path's end, where the paving's end is tucked. */
  readonly endTop: number;
  /** How the pavement climbs across the path's end, metres a metre along the frame's +x. */
  readonly endCross: number;
}

/**
 * The layout for a fitted building, or undefined where it fronts no street it
 * can walk out onto, is up against the pavement, or the way out would cross
 * another lot.
 */
export function frontLayout(city: City, fit: FittedLot): FrontLayout | undefined {
  const e = city.lots.frontEdge[fit.lot] ?? -1;
  const street = streetOf(city, e);
  if (street === undefined) {
    return undefined;
  }
  const { footprint, front } = fit.input;
  const a = footprint[front] ?? [0, 0];
  const b = footprint[(front + 1) % footprint.length] ?? [0, 0];
  const dx = fit.x + (a[0] + b[0]) / 2;
  const dy = fit.y + (a[1] + b[1]) / 2;
  const [nx, ny] = polygon.edgeNormal(footprint, front);

  const { station, at, along, past, field, road } = nearestStation(street, dx, dy);
  if (past || road - field.ground(station) > DECK_HEIGHT) {
    return undefined;
  }
  // The back of the pavement on the door's side.
  const lx = -along.y;
  const ly = along.x;
  const offset = (dx - at.x) * lx + (dy - at.y) * ly;
  const side = offset >= 0 ? 1 : -1;
  const out = STREET_WIDTH[(city.edges.kind[e] ?? 0) as StreetKind] / 2 - TUCK;
  // Square to the street, so the pavement's back runs straight across the frame.
  const length = Math.abs(offset) - out;
  if (length < SHORTEST || length > LONGEST) {
    return undefined;
  }
  const ux = -lx * side;
  const uy = -ly * side;
  if (ux * nx + uy * ny < MOST_SKEW) {
    return undefined;
  }
  // Across the frame (+x is the path turned a quarter right), the front's corners.
  const across = (p: Vec2): number => (p[0] + fit.x - dx) * uy - (p[1] + fit.y - dy) * ux;
  const room: [number, number] = [
    Math.max(0, -Math.min(across(a), across(b)) - MARGIN),
    Math.max(0, Math.max(across(a), across(b)) - MARGIN),
  ];
  const grid = lotGrid(city);
  for (let y = 0.5; y < length - 0.3; y += 1) {
    if (onOtherLot(grid, fit.lot, dx + ux * y, dy + uy * y)) {
      return undefined;
    }
  }
  // How the pavement climbs across the path's end: the street's grade runs along `along`.
  const ahead = { x: station.x + along.x, y: station.y - along.y };
  const behindAt = { x: station.x - along.x, y: station.y + along.y };
  const grade = (field.at(ahead) - field.at(behindAt)) / 2;
  return {
    dx,
    dy,
    ux,
    uy,
    nx,
    ny,
    length,
    room,
    endTop: road + KERB_TOP - SUNK,
    endCross: grade * (along.x * uy - along.y * ux),
  };
}

/** The input for a frontage laid out, from its ground and cross samples. */
export function frontInput(
  fit: FittedLot,
  layout: FrontLayout,
  ground: number[],
  cross: number[],
  under?: number[],
): FrontageInput {
  const { ux, uy, nx, ny } = layout;
  return {
    // The terminal's forecourt is a shed's yard.
    style: fit.archetype === 'terminal' ? 'shed' : fit.archetype,
    seed: fit.input.seed,
    length: layout.length,
    ground,
    room: layout.room,
    skew: Math.atan2(ux * ny - uy * nx, ux * nx + uy * ny),
    retail: fit.input.retail,
    use: fit.input.use,
    cross,
    ...(under === undefined ? {} : { under }),
  };
}

/**
 * The frontage of a building laid out, at `floor`, if it has a forecourt (paved wall to
 * pavement; see the assets' hasForecourt), else undefined. Its ground is a
 * straight ramp from the floor at the wall to just under the pavement's top
 * at the back, level across but for the pavement's own climb along the
 * street, so the paving, what stands on it and the ground held under it
 * all share one surface. No `under`: the caller adds what it knows of the
 * ground below.
 */
export function forecourtFront(
  fit: FittedLot,
  layout: FrontLayout,
  floor: number,
): FittedFrontage | undefined {
  const { length } = layout;
  const ground: number[] = [];
  const cross: number[] = [];
  for (let y = 0; ; y += FRONTAGE_STEP) {
    const s = Math.min(y, length);
    ground.push(((layout.endTop - floor) * s) / length);
    cross.push(s >= length ? layout.endCross : 0);
    if (s >= length) {
      break;
    }
  }
  const input = frontInput(fit, layout, ground, cross);
  // Too steep for steps from the door to reach the ground.
  if (!hasForecourt(input) || frontageFlight(input) === undefined) {
    return undefined;
  }
  return placed(layout, floor, input);
}

/** A frontage's frame: the door, its floor and the way it points. */
function placed(layout: FrontLayout, floor: number, input: FrontageInput): FittedFrontage {
  return {
    x: layout.dx,
    y: layout.dy,
    z: floor,
    rotation: Math.atan2(-layout.ux, layout.uy),
    input,
  };
}
