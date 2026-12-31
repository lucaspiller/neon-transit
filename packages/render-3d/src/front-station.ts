import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab, STREET_WIDTH, StreetFlag, toRoadLab } from '@neon-transit/core';
import type { StreetKind } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import type { Vec2 } from '@neon-transit/assets';
import type { FittedLot } from './fit.ts';

/**
 * Where a lot's front wall stands to its street: the nearest point on the
 * street's centre line to the door, how far the wall is from the back of the
 * pavement, and how high the pavement is there. Shared by the frontage (the
 * path out of the door) and the floors (where a wall up against the pavement
 * stands).
 */

/** The path tucks this far under the pavement, so there's no seam. */
export const TUCK = 0.25;
/** Pavement tops are this far over Road Lab's road line. */
export const KERB_TOP = 0.15;
/** No path when the wall is this close to the pavement, or this far from it. */
export const SHORTEST = 0.8;
/** A street this far over the ground is on a deck: nothing to walk out onto. */
export const DECK_HEIGHT = 2;

type Field = ReturnType<typeof roadField>;

/** A street's rows and height field, kept: building one costs more than asking it. */
interface Street {
  readonly rows: readonly { readonly p: { readonly x: number; readonly y: number } }[];
  readonly field: Field;
}

const streets = new WeakMap<City, Map<number, Street | undefined>>();

/** The street of edge `e`, or undefined for a path, or one too short to have a centre line. */
export function streetOf(city: City, e: number): Street | undefined {
  let known = streets.get(city);
  if (known === undefined) {
    known = new Map();
    streets.set(city, known);
  }
  if (known.has(e)) {
    return known.get(e);
  }
  const { network, layout } = cityRoads(city);
  const rows = layout.streets[e]?.rows ?? [];
  const street =
    e < 0 || ((city.edges.flags[e] ?? 0) & StreetFlag.path) !== 0 || rows.length < 2
      ? undefined
      : { rows, field: roadField(network, layout, e) };
  known.set(e, street);
  return street;
}

/** The nearest point on a street's centre line to a point of the city. */
export interface Station {
  /** In Road Lab's space. */
  readonly station: { readonly x: number; readonly y: number };
  /** The same, city space. */
  readonly at: { readonly x: number; readonly y: number };
  /** The street's direction there, city space, unit. */
  readonly along: { readonly x: number; readonly y: number };
  /** Whether the point is past either end of the street, where the way square to it misses. */
  readonly past: boolean;
  readonly field: Field;
  /** Road Lab's road height at the station. */
  readonly road: number;
}

export function nearestStation(street: Street, x: number, y: number): Station {
  const { rows, field } = street;
  const door = toRoadLab(x, y);
  let best = Infinity;
  let station = rows[0]?.p ?? { x: 0, y: 0 };
  let along = { x: 1, y: 0 };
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
      const l = Math.sqrt(span) || 1;
      along = { x: sx / l, y: -sy / l };
      past = (i === 1 && t <= 0) || (i === rows.length - 1 && t >= 1);
    }
  }
  return { station, at: fromRoadLab(station), along, past, field, road: field.at(station) };
}

/**
 * Metres from a point to the back of its street's pavement, measured square
 * to the street: negative when it is on the pavement.
 */
export function pavementGap(city: City, e: number, station: Station, x: number, y: number): number {
  const lx = -station.along.y;
  const ly = station.along.x;
  const offset = (x - station.at.x) * lx + (y - station.at.y) * ly;
  return Math.abs(offset) - (STREET_WIDTH[(city.edges.kind[e] ?? 0) as StreetKind] / 2 - TUCK);
}

/** How a building stands where its front wall is up against the pavement. */
export interface FlushFloor {
  /** The floor: the pavement's top at the uphill end of the front wall. */
  readonly floor: number;
  /** The pavement's top at the door, the middle of the wall. */
  readonly door: number;
}

/**
 * The floor of a building whose front wall is so near the pavement that the
 * frontage gives it no path (SHORTEST): level with the pavement at the wall's
 * uphill end. Undefined for any other building, which stands as high as the
 * highest ground under it and gets steps down from its door.
 */
export function flushFloor(city: City, fit: FittedLot): FlushFloor | undefined {
  const e = city.lots.frontEdge[fit.lot] ?? -1;
  const street = streetOf(city, e);
  if (street === undefined) {
    return undefined;
  }
  const { footprint, front } = fit.input;
  const a = footprint[front] ?? [0, 0];
  const b = footprint[(front + 1) % footprint.length] ?? [0, 0];
  const ends: Vec2[] = [a, b].map(([px, py]) => [px + fit.x, py + fit.y]);
  const mid: Vec2 = [
    (ends[0]?.[0] ?? 0) + (ends[1]?.[0] ?? 0),
    (ends[0]?.[1] ?? 0) + (ends[1]?.[1] ?? 0),
  ];
  const door = nearestStation(street, mid[0] / 2, mid[1] / 2);
  if (
    door.past ||
    door.road - door.field.ground(door.station) > DECK_HEIGHT ||
    pavementGap(city, e, door, mid[0] / 2, mid[1] / 2) >= SHORTEST
  ) {
    return undefined;
  }
  let floor = -Infinity;
  for (const [px, py] of ends) {
    floor = Math.max(floor, nearestStation(street, px, py).road + KERB_TOP);
  }
  return { floor, door: door.road + KERB_TOP };
}
