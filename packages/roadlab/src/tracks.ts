import type { Layout } from './geometry.ts';
import type { LaneLinks, LaneMovement, LanePort } from './lanes.ts';
import { atDistance, length, mul, required, sub } from './math.ts';
import type { Point } from './math.ts';
import type { Network, TrackPoint } from './network.ts';
import { railDirections } from './rail.ts';
import { laneTrack, trackConnection } from './tram.ts';

// Track links are actual built movements, not proposals based on the car lane rules.
export function trackLinks(graph: Network, layout: Layout): LaneLinks {
  const directions = railDirections(graph);
  const incoming = new Map<string, LanePort>();
  const outgoing = new Map<string, LanePort>();
  const exits = new Map<string, LaneMovement[]>();
  const shown = new Set<string>();
  const key = ({ road, lane }: Pick<TrackPoint, 'road' | 'lane'>): string =>
    `${String(road)}:${String(lane)}`;
  const make = (target: TrackPoint, p: Point, dir: Point, node: number): LanePort => ({
    p,
    dir,
    node,
    road: target.road,
    lane: target.lane ?? -1,
    rank: 0,
    id: `${key(target)}:${target.t.toFixed(5)}`,
  });
  const add = (a: LanePort, b: LanePort, path: Point[]): void => {
    incoming.set(a.id, a);
    outgoing.set(b.id, b);
    const moves = exits.get(a.id) ?? [];
    moves.push({ to: b, turn: 'straight', path });
    exits.set(a.id, moves);
  };

  for (const link of graph.tramLinks) {
    const geometry = trackConnection(graph, layout, link);
    const { rows } = geometry;
    const backwards =
      link.a.lane === null &&
      link.b.lane === null &&
      (directions.get(link.a.road) ?? 0) * (link.railSigns?.[0] ?? 1) < 0;
    const [a, b] = (['a', 'b'] as const).map((end) => {
      const target = link[end];
      const { p, dir, t } = geometry[end];
      const road = required(graph.roads[target.road]);
      const node =
        target.t === 0 ? road.a : target.t === 1 ? road.b : graph.nodes.length + target.road;
      shown.add(key(target));
      const travel =
        target.lane === null ? (directions.get(target.road) === 0 ? 0 : backwards ? -1 : 1) : 1;
      return make({ ...target, t }, p, mul(dir, travel), node);
    });
    add(
      required(backwards ? b : a),
      required(backwards ? a : b),
      (backwards ? rows.toReversed() : rows).map(({ p }) => p),
    );
  }

  const atNode = new Map<number, { road: number; start: boolean }[]>();
  graph.roads.forEach((road, i) => {
    if (road.type === 'rail') {
      for (const [node, start] of [
        [road.a, true],
        [road.b, false],
      ] as const) {
        const ports = atNode.get(node) ?? [];
        ports.push({ road: i, start });
        atNode.set(node, ports);
      }
    }
  });
  for (const [node, ports] of atNode) {
    if (ports.length !== 2) {
      continue;
    }
    const first = required(ports[0]);
    const enters = (directions.get(first.road) ?? 0) * (first.start ? -1 : 1);
    const [from, to] = enters < 0 ? [required(ports[1]), first] : [first, required(ports[1])];
    const at = (road: number, start: boolean): LanePort => {
      const rows = required(layout.streets[road]).rows;
      const lo = required(rows[0]).s;
      const hi = required(rows.at(-1)).s;
      const inset = Math.min(2.4, (hi - lo) / 4);
      const { p, dir, t } = atDistance(
        required(graph.roads[road]).curve,
        required(layout.samples[road]),
        start ? lo + inset : hi - inset,
      );
      shown.add(key({ road, lane: null }));
      return make({ road, lane: null, t }, p, mul(dir, directions.get(road) ?? 0), node);
    };
    const a = at(from.road, from.start);
    const b = at(to.road, to.start);
    const bend = layout.bends.find((entry) => entry.node === node && entry.type === 'rail');
    const curve = bend?.rows.map(({ p }) => p) ?? [];
    if (
      curve.length > 0 &&
      length(sub(required(curve[0]), a.p)) > length(sub(required(curve.at(-1)), a.p))
    ) {
      curve.reverse();
    }
    add(a, b, [a.p, ...curve, b.p]);
  }

  const unlinked = (road: number, lane: number | null): void => {
    if (shown.has(key({ road, lane }))) {
      return;
    }
    const rows =
      lane === null
        ? required(layout.streets[road]).rows
        : laneTrack(graph, layout, { road, lane });
    const { p, dir, t } = required(rows[Math.floor(rows.length / 2)]);
    const arrow = make(
      { road, lane, t },
      p,
      lane === null ? mul(dir, directions.get(road) ?? 0) : dir,
      graph.nodes.length + road,
    );
    incoming.set(arrow.id, arrow);
  };
  graph.roads.forEach((road, i) => {
    if (road.type === 'rail') {
      unlinked(i, null);
    }
  });
  graph.tramLanes.forEach(({ road, lane }) => {
    unlinked(road, lane);
  });
  return { incoming: [...incoming.values()], outgoing: [...outgoing.values()], exits };
}
