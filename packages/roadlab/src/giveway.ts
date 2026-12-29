import type { Layout } from './geometry.ts';
import { atDistance, mul, offset, required } from './math.ts';
import type { Point } from './math.ts';
import { carriageHalf, reservationHalf, types } from './network.ts';
import type { Network } from './network.ts';
import { priorities } from './priority.ts';
import { zebraDepth, zebras } from './zebras.ts';

// Give way lines: a row of white triangles ("shark's teeth") across the lanes of one direction,
// points toward the driver. Two kinds, as in Sweden:
// - at the mouth of every approach that gives way to a priority road. The pedestrian crossing is
//   set back from the junction, so a driver waiting at the line has already passed it;
// - just before every pedestrian crossing, on each side traffic drives toward it from.
// Junctions with traffic lights get neither. Their approaches get a stop line instead (Swedish
// M5), just before the crossing, where cars wait for green; the crossing is signalled with the
// junction. Right-hand rule junctions get no line at the mouth.

/** Each tooth: its base across the lane and its height along it, with this gap between. */
const toothBase = 0.6;
const toothHeight = 0.9;
const toothGap = 0.3;
/** Metres between the junction's mouth and its line. */
const clearance = 0.05;
/** Metres between a pedestrian crossing and the line before it. */
const zebraClearance = 1;
/** A stop line's depth along the road. */
const stopDepth = 0.5;

export interface GiveWay {
  /** Shark's teeth, or a solid stop line at traffic lights. */
  kind: 'give way' | 'stop';
  road: number;
  /** The node it serves: the junction, or the node the crossing stands by. */
  node: number;
  /** The way traffic meeting it drives: +1 from the road's `a` end to `b`, -1 back. */
  way: 1 | -1;
  /** Its span along the road, metres from the road's `a` end, `from` < `to`. */
  from: number;
  to: number;
  /** The painted shapes: the teeth, or the stop line's one band. */
  paint: Point[][];
}

const cache = new WeakMap<Layout, { graph: Network; lines: GiveWay[] }>();

export function giveWays(graph: Network, layout: Layout): GiveWay[] {
  const cached = cache.get(layout);
  if (cached?.graph === graph) return cached.lines;
  const found = priorities(graph, layout);
  const lit = new Set(found.flatMap((j) => (j.signals === undefined ? [] : [j.node])));
  // A row whose base, the side the driver stops at, is `base` metres along the road.
  const row = (
    road: number,
    node: number,
    base: number,
    way: 1 | -1,
    kind: GiveWay['kind'] = 'give way',
  ): GiveWay[] => {
    const r = required(graph.roads[road]);
    // One-way roads run from `a` to `b`.
    if (types[r.type].oneWay && way === -1) return [];
    const rows = required(layout.streets[road]).rows;
    const point = base - way * (kind === 'stop' ? stopDepth : toothHeight);
    const [from, to] = [Math.min(base, point), Math.max(base, point)];
    if (from < required(rows[0]).s || to > required(rows.at(-1)).s) return [];
    const samples = required(layout.samples[road]);
    const at = (s: number): { p: Point; travel: Point } => {
      const station = atDistance(r.curve, samples, s);
      return { p: station.p, travel: mul(station.dir, way) };
    };
    const [near, far] = [at(base), at(point)];
    // The lanes of this way sit on the driver's right (the positive side), past any reservation.
    const half = carriageHalf(r.type);
    const inner = types[r.type].oneWay ? -half : reservationHalf(r.type);
    if (kind === 'stop') {
      const paint = [
        offset(near.p, near.travel, inner),
        offset(near.p, near.travel, half),
        offset(far.p, far.travel, half),
        offset(far.p, far.travel, inner),
      ];
      return [{ kind, road, node, way, from, to, paint: [paint] }];
    }
    const width = half - inner;
    const pitch = toothBase + toothGap;
    const count = Math.floor((width + toothGap) / pitch);
    const startAt = inner + (width - (count * pitch - toothGap)) / 2;
    const teeth = Array.from({ length: count }, (_, i): Point[] => {
      const left = startAt + i * pitch;
      return [
        offset(near.p, near.travel, left),
        offset(near.p, near.travel, left + toothBase),
        offset(far.p, far.travel, left + toothBase / 2),
      ];
    });
    return [{ kind, road, node, way, from, to, paint: teeth }];
  };
  const mouths = found.flatMap((junction) => {
    if (junction.rule !== 'major' || junction.signals !== undefined) return [];
    return junction.arms.flatMap(({ road, start, major }): GiveWay[] => {
      if (major) return [];
      const rows = required(layout.streets[road]).rows;
      const [first, last] = [required(rows[0]).s, required(rows.at(-1)).s];
      // A road too short for the line leaves it unpainted.
      if (clearance + toothHeight > (last - first) / 2) return [];
      // Traffic toward the junction: at the `a` end it drives from `b` to `a`.
      return start
        ? row(road, junction.node, first + clearance, -1)
        : row(road, junction.node, last - clearance, 1);
    });
  });
  const crossings = zebras(graph, layout).list.flatMap((zebra) => {
    const back = zebraDepth / 2 + zebraClearance;
    if (zebra.junction && lit.has(zebra.node)) {
      // Only traffic driving toward the lights stops; the far side leaves the junction.
      const r = required(graph.roads[zebra.road]);
      return r.a === zebra.node
        ? row(zebra.road, zebra.node, zebra.s + back, -1, 'stop')
        : row(zebra.road, zebra.node, zebra.s - back, 1, 'stop');
    }
    return [
      ...row(zebra.road, zebra.node, zebra.s - back, 1),
      ...row(zebra.road, zebra.node, zebra.s + back, -1),
    ];
  });
  const lines = [...mouths, ...crossings];
  cache.set(layout, { graph, lines });
  return lines;
}
