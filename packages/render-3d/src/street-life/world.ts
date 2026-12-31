import type { Vec2 } from '@neon-transit/assets';
import { polygon, TREE_REACH, treeSize } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import {
  cityRoads,
  dominantUse,
  heightAt,
  fromRoadLab,
  polygonCount,
  ROAD_TYPE,
  SEA_LEVEL,
} from '@neon-transit/core';
import { types } from '@neon-transit/roadlab/network.ts';
import { zebras } from '@neon-transit/roadlab/zebras.ts';
import { fitLot, frontEdge, lotRing } from '../fit.ts';
import { fitFrontage } from '../frontage.ts';
import { placeLamps } from '../lamps.ts';
import { parkSites } from '../park-sites.ts';
import { allTrees } from '../trees/placement.ts';
import type { StreetThing } from './types.ts';

/**
 * What street life's placement must keep clear of, found once per city: lots,
 * parks and squares, trees, lamps, crossings, front doors and what has already
 * been placed. Everything is a pure function of the city, so the same city
 * gives the same answers on any thread.
 */

/** Side of a grid cell for each lookup, metres. */
const LOT_CELL = 32;
const PARK_CELL = 48;
const TREE_CELL = 16;
const HIT_CELL = 8;
/** Trees are asked for in tiles this big (the answer doesn't depend on it). */
const TREE_TILE = 256;
/** A park or square's ground is this far wider than its ring for furniture: its own fittings stand at the edge. */
const PARK_MARGIN = 0.8;
/** A crossing keeps this much of the street clear either side of its middle, along the street. */
const ZEBRA_REACH = 2.8;
/** A front door's path across the pavement: out from the lot's front edge, and how wide each side. */
const DOOR_IN = 0.5;
const DOOR_OUT = 2.6;
const DOOR_HALF = 1.7;
/**
 * A built frontage's path (see the assets' frontage generator) is this wide
 * by style, steps and landing included, and things keep this much clear
 * beside it. It runs from the door to the back of the pavement, and this far
 * on across the pavement; it need not be square to the wall.
 */
const PATH_WIDTH = { house: 1.2, tenement: 1.8, midrise: 2.4, tower: 3, shed: 3 } as const;
const PATH_MARGIN = 0.75;
const PATH_ON = 1;
/** Industrial lots have yards with a wide gate: keep their whole front clear. */
const GATE_HALF = 4;
const GATE_REACH = 2;
/** Ground this high above the sea or lower is the shore: nothing stands there. */
const SHORE = 0.4;

/** A footprint on the ground a thing occupies: its middle and a radius. */
interface Taken {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** A segment a thing must keep a radius off: a front door's path across the pavement. */
interface Door {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly r: number;
}

/** A stretch of street centre line, and how far its carriageway reaches each side. */
interface Road {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly half: number;
}

/** Side of a grid cell for the streets, metres. */
const ROAD_CELL = 32;

/** A crossing on a street: its middle's distance along the road. */
type Zebra = number[];

type Grid<T> = Map<number, T[]>;

function put<T>(grid: Grid<T>, key: number, value: T): void {
  const list = grid.get(key);
  if (list === undefined) {
    grid.set(key, [value]);
  } else {
    list.push(value);
  }
}

export class World {
  readonly city: City;
  private readonly lotRings: Vec2[][] = [];
  private readonly lotGrid: Grid<number> = new Map();
  private readonly parkRings: (readonly Vec2[])[] = [];
  private readonly parkGrid: Grid<number> = new Map();
  private readonly treeGrid: Grid<Taken> = new Map();
  private readonly lampGrid: Grid<Taken> = new Map();
  private readonly doorGrid: Grid<Door> = new Map();
  private readonly hitGrid: Grid<Taken> = new Map();
  private readonly roadGrid: Grid<Road> = new Map();
  /** Crossings by street (edge). */
  private readonly zebras = new Map<number, Zebra>();
  readonly things: StreetThing[] = [];

  constructor(city: City) {
    this.city = city;
    this.indexLots();
    this.indexParks();
    this.indexTrees();
    this.indexLamps();
    this.indexCrossings();
  }

  private cell(x: number, y: number, size: number): number {
    return Math.floor(y / size) * 4096 + Math.floor(x / size);
  }

  /** Puts `value` in every cell of `size` the box touches. */
  private fill<T>(grid: Grid<T>, size: number, box: readonly number[], value: T): void {
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = box;
    for (let j = Math.floor(y0 / size); j <= Math.floor(y1 / size); j++) {
      for (let i = Math.floor(x0 / size); i <= Math.floor(x1 / size); i++) {
        put(grid, j * 4096 + i, value);
      }
    }
  }

  /** The values in the 3 by 3 cells round (x, y). */
  private near<T>(grid: Grid<T>, size: number, x: number, y: number): T[] {
    const out: T[] = [];
    const ci = Math.floor(x / size);
    const cj = Math.floor(y / size);
    for (let j = cj - 1; j <= cj + 1; j++) {
      for (let i = ci - 1; i <= ci + 1; i++) {
        const list = grid.get(j * 4096 + i);
        if (list !== undefined) {
          out.push(...list);
        }
      }
    }
    return out;
  }

  private indexLots(): void {
    const { city } = this;
    const count = polygonCount(city.lots.polygons);
    for (let lot = 0; lot < count; lot++) {
      const ring = lotRing(city, lot);
      this.lotRings.push(ring);
      const { minX, minY, maxX, maxY } = polygon.bounds(ring);
      this.fill(this.lotGrid, LOT_CELL, [minX, minY, maxX, maxY], lot);
      this.indexDoor(lot, ring);
    }
  }

  /** The path from a built lot's front door across the pavement. */
  private indexDoor(lot: number, ring: Vec2[]): void {
    const { city } = this;
    if (dominantUse(city.lots, lot) === undefined || ring.length < 3) {
      return;
    }
    const ccw = polygon.ccw(ring);
    const front = frontEdge(city, ccw, lot);
    const [mx, my] = polygon.alongEdge(ccw, front, 0.5);
    const [nx, ny] = polygon.edgeNormal(ccw, front);
    const gate = dominantUse(city.lots, lot) === 'industry';
    // The gate spans the front: a segment along it, not out across the pavement.
    const door: Door = gate
      ? {
          ax: mx + ny * GATE_HALF + nx,
          ay: my - nx * GATE_HALF + ny,
          bx: mx - ny * GATE_HALF + nx,
          by: my + nx * GATE_HALF + ny,
          r: GATE_REACH,
        }
      : (this.pathDoor(lot) ?? {
          ax: mx - nx * DOOR_IN,
          ay: my - ny * DOOR_IN,
          bx: mx + nx * DOOR_OUT,
          by: my + ny * DOOR_OUT,
          r: DOOR_HALF,
        });
    const pad = door.r + 1;
    this.fill(
      this.doorGrid,
      HIT_CELL,
      [
        Math.min(door.ax, door.bx) - pad,
        Math.min(door.ay, door.by) - pad,
        Math.max(door.ax, door.bx) + pad,
        Math.max(door.ay, door.by) + pad,
      ],
      door,
    );
  }

  /**
   * The lot's real path from its door to the pavement, as the tile builder
   * fits it: it follows the street, not the wall, so its steps can land well
   * to the side of where a square path would. Undefined where it has none.
   */
  private pathDoor(lot: number): Door | undefined {
    const { city } = this;
    const fit = fitLot(city, lot);
    if (fit === undefined) {
      return undefined;
    }
    let high = -Infinity;
    for (const [x, y] of fit.input.footprint) {
      high = Math.max(high, heightAt(city, x + fit.x, y + fit.y));
    }
    const front = fitFrontage(city, fit, high);
    if (front === undefined) {
      return undefined;
    }
    // The frame's +y is the way out: (-sin, cos) of its rotation.
    const dx = -Math.sin(front.rotation);
    const dy = Math.cos(front.rotation);
    const reach = front.input.length + PATH_ON;
    return {
      ax: front.x,
      ay: front.y,
      bx: front.x + dx * reach,
      by: front.y + dy * reach,
      r: PATH_WIDTH[front.input.style] / 2 + 0.25 + PATH_MARGIN,
    };
  }

  private indexParks(): void {
    for (const site of parkSites(this.city)) {
      this.parkRings.push(site.ring);
      const { minX, minY, maxX, maxY } = polygon.bounds(site.ring);
      this.fill(
        this.parkGrid,
        PARK_CELL,
        [minX - 6, minY - 6, maxX + 6, maxY + 6],
        this.parkRings.length - 1,
      );
    }
  }

  private indexTrees(): void {
    for (const tree of allTrees(this.city, TREE_TILE)) {
      const reach = treeSize(tree).crownRadius * TREE_REACH;
      put(this.treeGrid, this.cell(tree.x, tree.y, TREE_CELL), { x: tree.x, y: tree.y, r: reach });
    }
  }

  private indexLamps(): void {
    for (const lamp of placeLamps(this.city)) {
      put(this.lampGrid, this.cell(lamp.x, lamp.y, HIT_CELL), { x: lamp.x, y: lamp.y, r: 0.15 });
    }
  }

  private indexCrossings(): void {
    const { network, layout } = cityRoads(this.city);
    layout.streets.forEach((street, e) => {
      const half = types[ROAD_TYPE[(this.city.edges.kind[e] ?? 0) as 0]].half;
      for (let i = 1; i < street.rows.length; i++) {
        const a = fromRoadLab(street.rows[i - 1]?.p ?? { x: 0, y: 0 });
        const b = fromRoadLab(street.rows[i]?.p ?? a);
        const pad = half + 1;
        this.fill(
          this.roadGrid,
          ROAD_CELL,
          [
            Math.min(a.x, b.x) - pad,
            Math.min(a.y, b.y) - pad,
            Math.max(a.x, b.x) + pad,
            Math.max(a.y, b.y) + pad,
          ],
          { ax: a.x, ay: a.y, bx: b.x, by: b.y, half },
        );
      }
    });
    for (const zebra of zebras(network, layout).list) {
      const list = this.zebras.get(zebra.road);
      if (list === undefined) {
        this.zebras.set(zebra.road, [zebra.s]);
      } else {
        list.push(zebra.s);
      }
    }
  }

  /** Whether distance `s` along street `e` is on or by a crossing. */
  atCrossing(e: number, s: number, margin = 0): boolean {
    return (this.zebras.get(e) ?? []).some((z) => Math.abs(z - s) < ZEBRA_REACH + margin);
  }

  /** The lot whose ground (x, y) is on, -1 for none. */
  lotAt(x: number, y: number): number {
    for (const lot of this.lotGrid.get(this.cell(x, y, LOT_CELL)) ?? []) {
      const ring = this.lotRings[lot];
      if (ring !== undefined && polygon.contains(ring, x, y)) {
        return lot;
      }
    }
    return -1;
  }

  /** Whether (x, y) is in a park or square's ground, or within `margin` of it. */
  inPark(x: number, y: number, margin = PARK_MARGIN): boolean {
    for (const k of this.parkGrid.get(this.cell(x, y, PARK_CELL)) ?? []) {
      const ring = this.parkRings[k];
      if (ring === undefined) {
        continue;
      }
      if (polygon.contains(ring, x, y) || edgeDistance(ring, x, y) < margin) {
        return true;
      }
    }
    return false;
  }

  /** How far (x, y) is from park or square ground, metres, up to `within`; Infinity when farther. */
  parkDistance(x: number, y: number, within: number): number {
    let best = Infinity;
    for (const k of this.parkGrid.get(this.cell(x, y, PARK_CELL)) ?? []) {
      const ring = this.parkRings[k];
      if (ring === undefined) {
        continue;
      }
      best = Math.min(best, polygon.contains(ring, x, y) ? 0 : edgeDistance(ring, x, y));
    }
    return best <= within ? best : Infinity;
  }

  /** Whether (x, y) is dry land inside the city. */
  dry(x: number, y: number): boolean {
    const { size } = this.city;
    return (
      x > 2 &&
      y > 2 &&
      x < size - 2 &&
      y < size - 2 &&
      heightAt(this.city, x, y) > SEA_LEVEL + SHORE
    );
  }

  /**
   * Whether a thing of radius `r` at (x, y) is clear of trees (their crowns'
   * reach), carriageways, lamps, front doors' paths (unless `doors` is off) and other things placed so far.
   */
  clear(x: number, y: number, r: number, doors = true): boolean {
    for (const road of this.roadGrid.get(this.cell(x, y, ROAD_CELL)) ?? []) {
      // A street's own furniture stands behind its kerb, so this only stops what strays onto another's carriageway.
      if (
        segmentDistance(x, y, road.ax, road.ay, road.bx, road.by) <
        road.half + Math.min(r, 0.1)
      ) {
        return false;
      }
    }
    for (const t of this.near(this.treeGrid, TREE_CELL, x, y)) {
      if (Math.hypot(t.x - x, t.y - y) < t.r) {
        return false;
      }
    }
    for (const l of this.near(this.lampGrid, HIT_CELL, x, y)) {
      if (Math.hypot(l.x - x, l.y - y) < r + l.r + 0.6) {
        return false;
      }
    }
    for (const d of doors ? this.near(this.doorGrid, HIT_CELL, x, y) : []) {
      if (segmentDistance(x, y, d.ax, d.ay, d.bx, d.by) < d.r + r * 0.5) {
        return false;
      }
    }
    return this.free(x, y, r);
  }

  /** Whether a thing of radius `r` at (x, y) overlaps none already placed. */
  free(x: number, y: number, r: number): boolean {
    return this.near(this.hitGrid, HIT_CELL, x, y).every(
      (o) => Math.hypot(o.x - x, o.y - y) >= r + o.r,
    );
  }

  /** Records a thing and the ground it takes (radius `r`; none for 0, as a parasol over its table). */
  add(thing: StreetThing, r: number): void {
    this.things.push(thing);
    if (r > 0) {
      put(this.hitGrid, this.cell(thing.x, thing.y, HIT_CELL), { x: thing.x, y: thing.y, r });
    }
  }
}

/** Distance from (x, y) to a polygon's outline. */
export function edgeDistance(ring: readonly Vec2[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j] ?? [0, 0];
    const [bx, by] = ring[i] ?? [0, 0];
    best = Math.min(best, segmentDistance(x, y, ax, ay, bx, by));
  }
  return best;
}

export function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
