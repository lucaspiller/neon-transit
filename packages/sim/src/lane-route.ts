import { LANE_CHANGE, laneAt } from '@neon-transit/core';
import type { Connector, StreetLanes } from './lanes.ts';
import { railKey } from './lanes.ts';

/** A point of a route's line, with the street under it for the height (see LanePlace). */
export interface RoutePoint {
  readonly x: number;
  readonly y: number;
  readonly edge: number;
  readonly t: number;
}

/**
 * The line vehicles take along a route of directed edges: each lane, cut
 * every `step` metres and where its lane change starts, and the connectors
 * between them; back into the first when `closed`. `lanes` holds 2 offsets
 * per edge (entering and leaving, metres right of travel; the kerb lane
 * when missing), and `shift(k)` moves edge k's line that far left.
 * `rails`, by railKey, holds a tram's paths through junctions: taken
 * instead of the lanes' own where there is one (see railPaths).
 */
export function routeLine(
  lanes: StreetLanes,
  edges: ArrayLike<number>,
  offsets: ArrayLike<number> | undefined,
  shift: (k: number) => number,
  closed: boolean,
  step: number,
  rails?: ReadonlyMap<string, Connector>,
): RoutePoint[] {
  const P = edges.length;
  const enter = (k: number): number => (offsets?.[2 * k] ?? lanes.kerb(edges[k] ?? 0)) - shift(k);
  const leave = (k: number): number =>
    (offsets?.[2 * k + 1] ?? lanes.kerb(edges[k] ?? 0)) - shift(k);
  const points: RoutePoint[] = [];
  const join = (k: number, next: number): void => {
    const from = edges[k] ?? 0;
    const d = edges[next] ?? 0;
    const rail = rails?.get(
      railKey(
        from,
        offsets?.[2 * k + 1] ?? lanes.kerb(from),
        d,
        offsets?.[2 * next] ?? lanes.kerb(d),
      ),
    );
    if (rail !== undefined) {
      // Along the rails, moved left as the lanes either side are, blending from one to the other.
      const { x, y, s: along } = rail;
      const total = along.at(-1) ?? 1;
      for (let i = 1; i + 1 < along.length; i++) {
        const dx = (x[i + 1] ?? 0) - (x[i - 1] ?? 0);
        const dy = (y[i + 1] ?? 0) - (y[i - 1] ?? 0);
        const l = Math.hypot(dx, dy) || 1;
        const f = (along[i] ?? 0) / total;
        const left = shift(k) * (1 - f) + shift(next) * f;
        points.push({
          x: (x[i] ?? 0) - (dy / l) * left,
          y: (y[i] ?? 0) + (dx / l) * left,
          edge: d >> 1,
          t: (d & 1) === 0 ? 0 : 1,
        });
      }
      return;
    }
    const connector = lanes.connector(from, leave(k), d, enter(next));
    for (let i = 1; i + 1 < connector.s.length; i++) {
      points.push({
        x: connector.x[i] ?? 0,
        y: connector.y[i] ?? 0,
        edge: d >> 1,
        t: (d & 1) === 0 ? 0 : 1,
      });
    }
  };
  for (let k = 0; k < P; k++) {
    const d = edges[k] ?? 0;
    const length = lanes.laneLength(d);
    const steps = Math.max(1, Math.ceil(length / step));
    const alongs: number[] = [];
    for (let i = 0; i <= steps; i++) {
      alongs.push((length * i) / steps);
    }
    const a = enter(k);
    const b = leave(k);
    const turn = length - Math.min(LANE_CHANGE, length);
    if (a !== b && turn > 0 && turn < length) {
      alongs.push(turn);
      alongs.sort((p, q) => p - q);
    }
    for (const along of alongs) {
      const place = lanes.onLane(d, along, laneAt(a, b, along, length));
      points.push({ x: place.x, y: place.y, edge: place.edge, t: place.t });
    }
    if (k + 1 < P) {
      join(k, k + 1);
    } else if (closed && P > 1) {
      join(k, 0);
    }
  }
  const first = points[0];
  if (closed && first !== undefined) {
    points.push(first);
  }
  return points;
}

/**
 * Rounds metres to a 1/1024 m grid. Road Lab's layout uses trigonometry, which
 * can differ in the last bit between JavaScript engines; lengths that become
 * sim state are snapped so Node and the browser's worker agree.
 */
export function snap(metres: number): number {
  return Math.round(metres * 1024) / 1024;
}

export function lerp(a: number, b: number, f: number): number {
  return a + (b - a) * f;
}
