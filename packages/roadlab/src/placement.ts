import { layout, RoadClearanceError } from './geometry.ts';
import type { Layout } from './geometry.ts';
import { frame, inside, length, nearest, required, sub } from './math.ts';
import type { Point } from './math.ts';
import { elevation, nodeField } from './elevation.ts';
import { addRoad, nodeLevel, sameNetwork, types } from './network.ts';
import type { Network, RoadType, Target } from './network.ts';

const splitFallbackMeters = 14;
const nodeTarget = (graph: Network, node: number): Target => ({
  p: required(graph.nodes[node]),
  node,
});

export function snapRoadTarget(
  graph: Network,
  result: Layout,
  p: Point,
  type: RoadType,
  zoom: number,
  height?: number,
): Target {
  // Picked on a surface: only what is at that level counts, not a road passing above or below.
  const lift = elevation(graph, result);
  const level = (h: number): boolean => height === undefined || Math.abs(h - height) < 2;
  // The paved junction is already one connection, including the hidden parts of its approaches.
  if (type !== 'rail') {
    const junction = [...result.junctions, ...result.transitions].find(
      ({ pavement, node }) =>
        inside(p, pavement) &&
        (height === undefined || level(nodeField(graph, result, node).at(p))),
    );
    if (junction !== undefined) {
      return nodeTarget(graph, junction.node);
    }
  }
  let node: number | undefined;
  let nodeDistance = Math.max(2.8, Math.min(12, 19 / zoom));
  graph.nodes.forEach((q, id) => {
    const distance = length(sub(q, p));
    if (
      distance < nodeDistance &&
      level(nodeLevel(graph, id)) &&
      graph.roads.some((road) => (road.a === id || road.b === id) && sameNetwork(type, road.type))
    ) {
      node = id;
      nodeDistance = distance;
    }
  });
  if (node !== undefined) {
    return nodeTarget(graph, node);
  }
  if (type === 'rail') {
    return { p };
  }
  let best: { road: number; t: number; distance: number } | undefined;
  result.samples.forEach((rows, road) => {
    const roadType = required(graph.roads[road]).type;
    if (roadType === 'rail') {
      return;
    }
    const hit = nearest(rows, p);
    if (
      hit.distance <= Math.max(types[roadType].half, Math.min(10, 15 / zoom)) &&
      (best === undefined || hit.distance < best.distance) &&
      level(lift.road(road, hit.t))
    ) {
      best = { road, ...hit };
    }
  });
  if (best === undefined) {
    return { p };
  }
  const { road: id, t } = best;
  const road = required(graph.roads[id]);
  const visible = required(result.streets[id]).rows;
  if (t <= required(visible[0]).t + 0.0001) {
    return nodeTarget(graph, road.a);
  }
  if (t >= required(visible.at(-1)).t - 0.0001) {
    return nodeTarget(graph, road.b);
  }
  return { p: frame(road.curve, t).p, edge: { road: id, t } };
}

interface Placement {
  graph: Network;
  layout?: Layout;
  start: Target;
  end: Target;
}

export function placeRoad(
  graph: Network,
  start: Target,
  end: Target,
  type: RoadType,
  handle?: Point,
  preview = false,
  // Lays out a candidate, throwing when it breaks a rule: a RoadClearanceError for lack of room.
  build: (graph: Network) => Layout = layout,
): Placement {
  const nearbyEnds = (target: Target): Target[] => {
    if (target.edge === undefined) {
      return [];
    }
    const { a, b } = required(graph.roads[target.edge.road]);
    return [nodeTarget(graph, a), nodeTarget(graph, b)].filter(
      ({ p }) => length(sub(p, target.p)) <= splitFallbackMeters,
    );
  };
  const starts = nearbyEnds(start);
  const ends = nearbyEnds(end);
  const tryPlace = (a: Target, b: Target, validate: boolean): Placement => {
    const next = addRoad(graph, a, b, type, handle);
    return validate
      ? { graph: next, layout: build(next), start: a, end: b }
      : { graph: next, start: a, end: b };
  };
  try {
    // Avoid revalidating the whole map for ordinary hover previews. Only near-node splits
    // need the exact build check to show whether the endpoint will move.
    return tryPlace(start, end, !preview || starts.length + ends.length > 0);
  } catch (error) {
    if (
      !(error instanceof RoadClearanceError) ||
      (start.edge === undefined && end.edge === undefined)
    ) {
      throw error;
    }
    const alternatives = [...starts, start].flatMap((a) =>
      [...ends, end].flatMap((b) =>
        a === start && b === end
          ? []
          : [{ a, b, shift: length(sub(a.p, start.p)) + length(sub(b.p, end.p)) }],
      ),
    );
    alternatives.sort((a, b) => a.shift - b.shift);
    for (const { a, b } of alternatives) {
      try {
        return tryPlace(a, b, true);
      } catch {
        // A nearby node is only a target if the full placement fits there.
      }
    }
    throw new Error(
      'A new junction would be too close. Tap the existing node, or leave more space.',
      { cause: error },
    );
  }
}
