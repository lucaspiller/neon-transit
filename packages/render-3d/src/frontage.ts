import type { FrontageInput, Vec2 } from '@neon-transit/assets';
import { FRONTAGE_STEP, frontageFlight, polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import {
  cityRoads,
  fromRoadLab,
  polygonCount,
  STREET_WIDTH,
  StreetFlag,
  toRoadLab,
} from '@neon-transit/core';
import type { StreetKind } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import type { FittedLot } from './fit.ts';
import { drawnGround } from './terrain.ts';
import { lotRing } from './fit.ts';

/**
 * Fitting a building's frontage (see the assets' frontage generator): the
 * path from the middle of its front wall, where the simulation's walkers come
 * out (Zones.doorX), square across to the back of the pavement, and the room
 * either side of it.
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

/** The path tucks this far under the pavement, so there's no seam. */
const TUCK = 0.25;
/** Pavement tops are this far over Road Lab's road line. */
const KERB_TOP = 0.15;
/** The paving's end sits this far under the pavement's top, ground to top of paving. */
const SUNK = 0.1;
/** No path when the wall is this close to the pavement, or this far from it. */
const SHORTEST = 0.8;
const LONGEST = 45;
/** No path when it would leave the wall at more than this to square (cos 35°). */
const MOST_SKEW = Math.cos((35 * Math.PI) / 180);
/** A street this far over the ground is on a deck: nothing to walk out onto. */
const DECK_HEIGHT = 2;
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

/**
 * The frontage for a fitted building standing at `floor`, or undefined where
 * it fronts no street it can walk out onto, is up against the pavement, or
 * the way out would cross another lot.
 */
export function fitFrontage(city: City, fit: FittedLot, floor: number): FittedFrontage | undefined {
  const e = city.lots.frontEdge[fit.lot] ?? -1;
  if (e < 0 || ((city.edges.flags[e] ?? 0) & StreetFlag.path) !== 0) {
    return undefined;
  }
  const { network, layout } = cityRoads(city);
  const rows = layout.streets[e]?.rows ?? [];
  if (rows.length < 2) {
    return undefined;
  }
  const { footprint, front } = fit.input;
  const a = footprint[front] ?? [0, 0];
  const b = footprint[(front + 1) % footprint.length] ?? [0, 0];
  const dx = fit.x + (a[0] + b[0]) / 2;
  const dy = fit.y + (a[1] + b[1]) / 2;
  const [nx, ny] = polygon.edgeNormal(footprint, front);

  // The nearest point on the street's centre line, in city space.
  const door = toRoadLab(dx, dy);
  let best = Infinity;
  let at = { x: 0, y: 0 };
  let along = { x: 1, y: 0 };
  let station = rows[0]?.p ?? { x: 0, y: 0 };
  // Whether the door is past either end of the street, where the way square to it misses.
  let past = false;
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1]?.p ?? { x: 0, y: 0 };
    const q = rows[i]?.p ?? p;
    const sx = q.x - p.x;
    const sy = q.y - p.y;
    const span = sx * sx + sy * sy;
    const t =
      span > 0 ? Math.min(1, Math.max(0, ((door.x - p.x) * sx + (door.y - p.y) * sy) / span)) : 0;
    const px = p.x + sx * t;
    const py = p.y + sy * t;
    const d = Math.hypot(door.x - px, door.y - py);
    if (d < best) {
      best = d;
      station = { x: px, y: py };
      at = fromRoadLab(station);
      const l = Math.sqrt(span) || 1;
      along = { x: sx / l, y: -sy / l };
      past = (i === 1 && t <= 0) || (i === rows.length - 1 && t >= 1);
    }
  }
  const field = roadField(network, layout, e);
  const road = field.at(station);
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
  // The frame's +x is (uy, -ux). Heights of the ground as drawn, banked up to the street.
  const drawn = drawnGround(city);
  const ground: number[] = [];
  const cross: number[] = [];
  const width = Math.max(1, room[0] + room[1]);
  for (let y = 0; ; y += FRONTAGE_STEP) {
    const s = Math.min(y, length);
    const cx = dx + ux * s;
    const cy = dy + uy * s;
    ground.push(drawn(cx, cy) - floor);
    const high = drawn(cx + uy * room[1], cy - ux * room[1]);
    const low = drawn(cx - uy * room[0], cy + ux * room[0]);
    cross.push((high - low) / width);
    if (s >= length) {
      break;
    }
  }
  // Up to just under the pavement's top at the end, so the bit tucked under
  // it stays under.
  ground[ground.length - 1] = road + KERB_TOP - SUNK - floor;
  // How the pavement climbs across the path's end: the street's grade runs
  // along `along`.
  const ahead = { x: station.x + along.x, y: station.y - along.y };
  const behindAt = { x: station.x - along.x, y: station.y + along.y };
  const grade = (field.at(ahead) - field.at(behindAt)) / 2;
  cross[cross.length - 1] = grade * (along.x * uy - along.y * ux);
  const input: FrontageInput = {
    // The terminal's forecourt is a shed's yard.
    style: fit.archetype === 'terminal' ? 'shed' : fit.archetype,
    seed: fit.input.seed,
    length,
    ground,
    room,
    skew: Math.atan2(ux * ny - uy * nx, ux * nx + uy * ny),
    retail: fit.input.retail,
    use: fit.input.use,
    cross,
  };
  // Too steep for steps from the door to reach the ground.
  if (frontageFlight(input) === undefined) {
    return undefined;
  }
  return { x: dx, y: dy, z: floor, rotation: Math.atan2(-ux, uy), input };
}
