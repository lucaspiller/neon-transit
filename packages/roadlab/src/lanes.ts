import { PortableMath } from './portable-math.ts';
import type { Layout } from './geometry.ts';
import { atDistance, cross, dot, frame, mul, offset, required } from './math.ts';
import type { Point } from './math.ts';
import { carries, isReservationLane, laneOffset, types } from './network.ts';
import type { Network } from './network.ts';

export type Turn = 'left' | 'straight' | 'right';
export interface LanePort {
  id: string;
  node: number;
  road: number;
  lane: number;
  rank: number; // From the inner lane to the outside, looking in the direction of travel.
  p: Point;
  dir: Point;
}
export interface LaneMovement {
  to: LanePort;
  turn: Turn;
  path?: Point[];
  merge?: boolean;
}
export interface LaneLinks {
  incoming: LanePort[];
  outgoing: LanePort[];
  exits: Map<string, LaneMovement[]>;
}
// Rank zero is the inside of a carriageway. Widening partitions the new lanes
// into disjoint groups; narrowing can give adjacent ranks the same destination.
export function straightLaneRanks(rank: number, incoming: number, outgoing: number): number[] {
  if (outgoing > incoming) {
    const first = Math.ceil((rank * outgoing) / incoming);
    const end = Math.ceil(((rank + 1) * outgoing) / incoming);
    return Array.from({ length: end - first }, (_, i) => first + i);
  }
  return [Math.round((rank * (outgoing - 1)) / Math.max(1, incoming - 1))];
}

interface Approach {
  road: number;
  heading: Point; // Outward from the node, before the rendered junction trims the road.
  incoming: LanePort[];
  outgoing: LanePort[];
}

const linksCache = new WeakMap<Layout, { readonly graph: Network; readonly links: LaneLinks }>();

/** How each lane arriving at a junction may leave it; worked out once per layout. */
export function laneLinks(graph: Network, layout: Layout): LaneLinks {
  const cached = linksCache.get(layout);
  if (cached?.graph === graph) return cached.links;
  const links = findLaneLinks(graph, layout);
  linksCache.set(layout, { graph, links });
  return links;
}

/** A node's links: what findLaneLinks adds for it, in order. */
interface NodeLinks {
  incoming: LanePort[];
  outgoing: LanePort[];
  exits: [string, LaneMovement[]][];
}

/**
 * What a node's links are made from: per arm, in order, its road, which end, and the road's
 * samples and street rows. The layout memo hands back the same samples and rows for a road it
 * kept, so the same objects mean the same links.
 */
type NodeKey = unknown[];

/** The last links worked out, per node, and what each was made from. */
let last: { keys: NodeKey[]; links: NodeLinks[] } | undefined;

function sameKey(a: NodeKey | undefined, b: NodeKey): boolean {
  return a?.length === b.length && a.every((v, i) => v === b[i]);
}

/** The links of a layout, reusing the last links' nodes whose arms are the same (not when `reuse` is false, for tests). */
export function findLaneLinks(graph: Network, layout: Layout, reuse = true): LaneLinks {
  const keys = graph.nodes.map((): NodeKey => []);
  graph.roads.forEach((road, id) => {
    if (!carries(road.type)) {
      return;
    }
    const rows = required(layout.streets[id]).rows;
    const samples = required(layout.samples[id]);
    required(keys[road.a]).push(id, true, road.type, samples, rows);
    required(keys[road.b]).push(id, false, road.type, samples, rows);
  });
  // Only nodes whose arms changed since the last links are worked out again.
  const previous = reuse ? last : undefined;
  const kept = keys.map((key, node) =>
    previous !== undefined && sameKey(previous.keys[node], key) ? previous.links[node] : undefined,
  );
  const atNode = graph.nodes.map((): Approach[] => []);
  graph.roads.forEach((road, id) => {
    if (!carries(road.type) || (kept[road.a] !== undefined && kept[road.b] !== undefined)) {
      return;
    }
    const type = types[road.type];
    const perDirection = type.oneWay ? type.lanes : type.lanes / 2;
    const rows = required(layout.streets[id]).rows;
    const start = required(rows[0]).s;
    const end = required(rows.at(-1)).s;
    const inset = Math.min(2.4, (end - start) / 4);
    for (const [node, atStart] of [
      [road.a, true],
      [road.b, false],
    ] as const) {
      if (kept[node] !== undefined) {
        continue;
      }
      const station = atDistance(
        road.curve,
        required(layout.samples[id]),
        atStart ? start + inset : end - inset,
      );
      const outward = atStart ? 1 : -1;
      const heading = mul(frame(road.curve, atStart ? 0 : 1).dir, outward);
      const ports = (direction: number): LanePort[] => {
        if (type.oneWay && direction < 0) {
          return [];
        }
        return Array.from({ length: perDirection }, (_, rank) =>
          direction < 0 ? perDirection - 1 - rank : type.lanes - perDirection + rank,
        )
          .filter((lane) => !isReservationLane(road.type, lane))
          .map((lane, rank) => ({
            id: `${String(node)}:${String(id)}:${String(lane)}`,
            node,
            road: id,
            lane,
            rank,
            p: offset(station.p, station.dir, laneOffset(road.type, lane)),
            dir: mul(station.dir, direction),
          }));
      };
      required(atNode[node]).push({
        road: id,
        heading,
        incoming: ports(-outward),
        outgoing: ports(outward),
      });
    }
  });

  const links = atNode.map((arms, node): NodeLinks => {
    const known = kept[node];
    if (known !== undefined) {
      return known;
    }
    const own: NodeLinks = { incoming: [], outgoing: [], exits: [] };
    if (arms.length < 2) {
      return own;
    }
    for (const arm of arms) {
      own.incoming.push(...arm.incoming);
      own.outgoing.push(...arm.outgoing);
      if (arm.incoming.length === 0) {
        continue;
      }
      const heading = mul(arm.heading, -1);
      const candidates = arms
        .filter((other) => other.road !== arm.road && other.outgoing.length > 0)
        .map((other) => ({
          other,
          angle: PortableMath.atan2(cross(heading, other.heading), dot(heading, other.heading)),
        }));
      // On a bend, the only other arm is the continuation regardless of its angle.
      // At a junction, reserve "straight" for the best-aligned outgoing arm.
      const straight = candidates.reduce<(typeof candidates)[number] | undefined>(
        (best, next) =>
          (arms.length === 2 || Math.abs(next.angle) <= Math.PI / 4) &&
          (best === undefined || Math.abs(next.angle) < Math.abs(best.angle))
            ? next
            : best,
        undefined,
      );
      for (const port of arm.incoming) {
        const lastIn = arm.incoming.length - 1;
        const moves = candidates.flatMap((candidate): LaneMovement[] => {
          const turn: Turn =
            candidate === straight ? 'straight' : candidate.angle < 0 ? 'left' : 'right';
          if ((turn === 'left' && port.rank !== 0) || (turn === 'right' && port.rank !== lastIn)) {
            return [];
          }
          const outgoing = candidate.other.outgoing;
          const lastOut = outgoing.length - 1;
          if (turn !== 'straight') {
            return [{ to: required(outgoing[turn === 'left' ? 0 : lastOut]), turn }];
          }
          const ranks = (rank: number): number[] =>
            straightLaneRanks(rank, arm.incoming.length, outgoing.length);
          return ranks(port.rank).map((rank) => ({
            to: required(outgoing[rank]),
            turn,
            merge:
              (port.rank > 0 && ranks(port.rank - 1).includes(rank)) ||
              (port.rank < lastIn && ranks(port.rank + 1).includes(rank)),
          }));
        });
        own.exits.push([port.id, moves]);
      }
    }
    return own;
  });
  if (reuse) last = { keys, links };
  const incoming: LanePort[] = [];
  const outgoing: LanePort[] = [];
  const exits = new Map<string, LaneMovement[]>();
  for (const own of links) {
    for (const port of own.incoming) incoming.push(port);
    for (const port of own.outgoing) outgoing.push(port);
    for (const [id, moves] of own.exits) exits.set(id, moves);
  }
  return { incoming, outgoing, exits };
}
