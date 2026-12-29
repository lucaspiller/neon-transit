import type { Layout } from './geometry.ts';
import { atDistance, mul, offset, required } from './math.ts';
import type { Point } from './math.ts';
import { carriageHalf, reservationHalf, types } from './network.ts';
import type { Network } from './network.ts';
import { priorities } from './priority.ts';

// Give way lines: a row of white triangles ("shark's teeth") across the incoming lanes of every
// approach that gives way to a priority road, points toward the driver. They stand at the
// junction's mouth, between it and the pedestrian crossing, which is set back from the junction
// so a driver waiting at the line has already passed it. Junctions with traffic lights or the
// right-hand rule get none.

/** Each tooth: its base across the lane and its height along it, with this gap between. */
const toothBase = 0.6;
const toothHeight = 0.9;
const toothGap = 0.3;
/** Metres between the junction's mouth and the line. */
const clearance = 0.05;

export interface GiveWay {
  road: number;
  start: boolean;
  node: number;
  /** The line's span along the road, metres from the road's `a` end: base and point. */
  base: number;
  point: number;
  teeth: Point[][];
}

const cache = new WeakMap<Layout, { graph: Network; lines: GiveWay[] }>();

export function giveWays(graph: Network, layout: Layout): GiveWay[] {
  const cached = cache.get(layout);
  if (cached?.graph === graph) return cached.lines;
  const lines = priorities(graph, layout).flatMap((junction) => {
    if (junction.rule !== 'major' || junction.signals !== undefined) return [];
    return junction.arms.flatMap(({ road, start, major }): GiveWay[] => {
      const r = required(graph.roads[road]);
      // The priority road, and a one-way road leaving the junction, give way to nobody.
      if (major || (types[r.type].oneWay && start)) return [];
      const rows = required(layout.streets[road]).rows;
      const [first, last] = [required(rows[0]).s, required(rows.at(-1)).s];
      const mouth = start ? first : last;
      const inward = start ? 1 : -1;
      // A road too short for the line leaves it unpainted.
      if (clearance + toothHeight > (last - first) / 2) return [];
      const base = mouth + inward * clearance;
      const point = base + inward * toothHeight;
      const samples = required(layout.samples[road]);
      const at = (s: number): { p: Point; travel: Point } => {
        const station = atDistance(r.curve, samples, s);
        return { p: station.p, travel: mul(station.dir, -inward) };
      };
      const [near, far] = [at(base), at(point)];
      // The incoming lanes sit on the driver's right (the positive side), past any reservation.
      const half = carriageHalf(r.type);
      const inner = types[r.type].oneWay ? -half : reservationHalf(r.type);
      const width = half - inner;
      const count = Math.floor((width + toothGap) / (toothBase + toothGap));
      const pitch = toothBase + toothGap;
      const startAt = inner + (width - (count * pitch - toothGap)) / 2;
      const teeth = Array.from({ length: count }, (_, i): Point[] => {
        const left = startAt + i * pitch;
        return [
          offset(near.p, near.travel, left),
          offset(near.p, near.travel, left + toothBase),
          offset(far.p, far.travel, left + toothBase / 2),
        ];
      });
      return [{ road, start, node: junction.node, base, point, teeth }];
    });
  });
  cache.set(layout, { graph, lines });
  return lines;
}
