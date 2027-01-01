import type { City } from '@neon-transit/core';
import { TICKS_PER_SECOND } from '@neon-transit/core';
import type { MinHeap } from './heap.ts';
import type { NearTree, WalkTrees } from './walk-routes.ts';
import type { Walkways } from './walkways.ts';

/**
 * A search out from a street aimed at, backwards over the streets that lead
 * onto it: per directed edge the seconds found so far, and what is still to
 * look at. It goes only as far as it has been asked about (see aimBest).
 */
export interface AimSearch {
  readonly dist: Float64Array;
  readonly heap: MinHeap;
}

/** Bytes of toAim distances kept at once, 8 per directed edge per street aimed at (their heaps come on top, mostly small). */
export const AIM_CACHE_BYTES = 32 * 1024 * 1024;

/** Seconds of driving within which a car finds its own way onto the street it aims to park on (see toAim). */
export const AIM_REACH = 600;

/** Metres either side of its goal a car pulling in counts as there, or past it. */
export const PASSED_GOAL = 1;

/** m/s² a driver plans on braking at to pull in to a space ahead. */
export const PULL_IN_BRAKE = 2;

/** Metres past its space, at least, a car stops to back in from. */
export const MIN_BACK_IN = 3;

export function seconds(s: number): number {
  return Math.max(1, Math.round(s * TICKS_PER_SECOND));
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
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared > 0
      ? Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / lengthSquared, 0), 1)
      : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** How much faster or slower than WALK_SPEED someone walks, at most: each their own pace. */
export const PACE_SPREAD = 0.15;

/**
 * Walking's pavements, crossings and trees, which depend only on the city
 * (walk times never change in a run). Every simulation of the same City
 * object shares them, so the second one (a test, a reload) skips building
 * them. A road edit makes a new City, and with it new ones: this assumes a
 * City is never changed in place, and that RoadNetwork(city) takes nothing
 * but the city. The trees' scratch buffers are shared too, which is safe
 * while every use of them runs to the end synchronously.
 */
export interface Walking {
  readonly ways: Walkways;
  readonly trees: WalkTrees;
  /** Per destination lot, walked to: the walking tree to its front pavement round it. */
  readonly nearLots: Map<number, NearTree>;
}

/** Where a walker on a segment is drawn: see Simulation.drawPath. */
export interface DrawPath {
  /** Points in city space; z is the street surface on a pavement, NaN off the streets (the ground). */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Metres along the path to each point; the last is its length. */
  readonly at: Float64Array;
  /** Per point: the arm crossed on the way to it, -1 for none (see Walkways). */
  readonly cross: Int32Array;
  /**
   * Where the road is, before its first crossing and after its last: +1 on
   * the left of the way along, -1 on the right, 0 not known (no street after).
   */
  readonly roadFirst: number;
  readonly roadLast: number;
  /** The first point past 0 with a crossing (the point count for none), and the last (-1 for none). */
  readonly firstCross: number;
  readonly lastCross: number;
  /** Per point past 0: the heading of the stretch to it. */
  readonly heading: Float64Array;
}

export const sharedWalking = new WeakMap<City, Walking>();

/** Pushes onto `leg` the points of drawn path `path` from share `t0` of the way along to `t1`. */
export function pathBetween(path: DrawPath, t0: number, t1: number, leg: number[]): void {
  const total = path.at[path.at.length - 1] ?? 0;
  const u0 = Math.min(Math.max(t0, 0), 1) * total;
  const u1 = Math.min(Math.max(t1, 0), 1) * total;
  const a = pathPoint(path, t0);
  leg.push(a.x, a.y);
  const ks: number[] = [];
  for (let k = 1; k < path.at.length - 1; k++) {
    const at = path.at[k] ?? 0;
    if (at > Math.min(u0, u1) && at < Math.max(u0, u1)) {
      ks.push(k);
    }
  }
  if (u1 < u0) {
    ks.reverse();
  }
  for (const k of ks) {
    leg.push(path.x[k] ?? 0, path.y[k] ?? 0);
  }
  const b = pathPoint(path, t1);
  leg.push(b.x, b.y);
}

/** The share of the way along drawn path `path` nearest (x, y), short of its first crossing. */
export function nearestOnPavement(path: DrawPath, x: number, y: number): number {
  return nearestOnPath(path, x, y, false);
}

/** The share of the way along drawn path `path` nearest (x, y), over its crossings too unless `crossings` is false. */
export function nearestOnPath(path: DrawPath, x: number, y: number, crossings = true): number {
  const total = path.at[path.at.length - 1] ?? 0;
  let best = Infinity;
  let u = 0;
  for (let k = 1; k < path.at.length && (crossings || (path.cross[k] ?? -1) < 0); k++) {
    const x0 = path.x[k - 1] ?? 0;
    const y0 = path.y[k - 1] ?? 0;
    const dx = (path.x[k] ?? x0) - x0;
    const dy = (path.y[k] ?? y0) - y0;
    const span = dx * dx + dy * dy;
    const f = span > 0 ? Math.min(Math.max(((x - x0) * dx + (y - y0) * dy) / span, 0), 1) : 0;
    const d = Math.hypot(x0 + dx * f - x, y0 + dy * f - y);
    if (d < best) {
      best = d;
      const a0 = path.at[k - 1] ?? 0;
      u = a0 + ((path.at[k] ?? a0) - a0) * f;
    }
  }
  return total > 0 ? u / total : 0;
}

/** The point a share `t` of the way along drawn path `path`. */
export function pathPoint(path: DrawPath, t: number): { x: number; y: number } {
  const last = path.at.length - 1;
  const u = Math.min(Math.max(t, 0), 1) * (path.at[last] ?? 0);
  let k = 1;
  while (k < last && (path.at[k] ?? 0) < u) {
    k++;
  }
  const a0 = path.at[k - 1] ?? 0;
  const span = (path.at[k] ?? a0) - a0;
  const f = span > 0 ? Math.min(Math.max((u - a0) / span, 0), 1) : 0;
  const x0 = path.x[k - 1] ?? 0;
  const y0 = path.y[k - 1] ?? 0;
  return { x: x0 + ((path.x[k] ?? x0) - x0) * f, y: y0 + ((path.y[k] ?? y0) - y0) * f };
}

/** Seconds someone waits by the driveway for another car to come out of it first. */
export const DRIVEWAY_RETRY = 5;
