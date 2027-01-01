import { groundAt } from './terrain.ts';
import type { Terrain } from './terrain.ts';
import { required, add, dot, frame, length, mix, mul, split, sub, unit } from './math.ts';
import type { Curve, Point } from './math.ts';

// half: from the centreline to the kerb, parking included. lane: each traffic lane's width.
// parking: a strip for parked cars along each kerb, outside the traffic lanes.
export const types = {
  lane: { label: 'Lane', lanes: 2, half: 3, lane: 3, parking: 0, oneWay: false },
  street: { label: 'Street', lanes: 2, half: 6, lane: 3.5, parking: 2.5, oneWay: false },
  // A street as the old town has them: the same carriageway on a narrower pavement (see verge).
  oldStreet: { label: 'Old street', lanes: 2, half: 6, lane: 3.5, parking: 2.5, oneWay: false },
  avenue: { label: '4 lane', lanes: 4, half: 7, lane: 3.5, parking: 0, oneWay: false },
  sixLane: { label: '6 lane', lanes: 6, half: 10.5, lane: 3.5, parking: 0, oneWay: false },
  boulevard: { label: 'Boulevard', lanes: 6, half: 10.5, lane: 3.5, parking: 0, oneWay: false },
  oneWay: { label: 'One way', lanes: 2, half: 3.5, lane: 3.5, parking: 0, oneWay: true },
  slip: { label: 'Slip road', lanes: 1, half: 1.75, lane: 3.5, parking: 0, oneWay: true },
  rail: { label: 'Railway', lanes: 0, half: 1.4, lane: 3.5, parking: 0, oneWay: false },
  // Walking only: no carriageway, the whole width is pavement (see verge).
  path: { label: 'Path', lanes: 0, half: 0, lane: 3.5, parking: 0, oneWay: false },
} as const;
export type RoadType = keyof typeof types;
// A path's full width, all of it pavement.
export const pathWidth = 4;
// Pavement width behind each kerb: the busier the road, the wider. Lanes and old streets keep the
// narrow pavement of old towns; a railway's is the ballast shoulder.
const verges: Partial<Record<RoadType, number>> = {
  street: 2.2,
  avenue: 3,
  boulevard: 3.5,
  sixLane: 3.5,
  rail: 0.35,
  path: pathWidth / 2,
};
export const narrowVerge = 1.8;
export const verge = (type: RoadType): number => verges[type] ?? narrowVerge;
// Roads, railways and paths are three networks: a node joins roads of one of them only.
const network = (type: RoadType): number => (type === 'rail' ? 1 : type === 'path' ? 2 : 0);
export const sameNetwork = (a: RoadType, b: RoadType): boolean => network(a) === network(b);
// Whether vehicles drive on it: lanes, junction rules and spacing are for these.
export const carries = (type: RoadType): boolean => network(type) === 0;
// The width of a tram slot and of most traffic lanes.
export const laneWidth = 3.5;
// From the centreline to the edge of the traffic lanes, inside any parking.
export const carriageHalf = (type: RoadType): number => types[type].half - types[type].parking;
// Lane indices count traffic lanes and tram slots from the right-hand kerb going forward.
export const laneOffset = (type: RoadType, lane: number): number =>
  (lane + 0.5) * types[type].lane - carriageHalf(type);
// Lane indices measure physical slots, including the two tram slots in a boulevard.
export const reservationHalf = (type: RoadType): number => (type === 'boulevard' ? laneWidth : 0);
export const isReservationLane = (type: RoadType, lane: number): boolean =>
  Math.abs(laneOffset(type, lane)) < reservationHalf(type);
export function travelDirection(type: RoadType, lane: number | null): 1 | -1 {
  return lane === null || types[type].oneWay || lane >= types[type].lanes / 2 ? 1 : -1;
}
export interface Road {
  a: number;
  b: number;
  curve: Curve;
  type: RoadType;
  // A deck over water or a valley: no pedestrian crossing is placed on it between junctions.
  bridge?: boolean;
}
export interface TramLane {
  road: number;
  lane: number;
}
export interface TrackPoint {
  road: number;
  lane: number | null;
  t: number;
}
export interface TramLink {
  a: TrackPoint;
  b: TrackPoint;
  railSigns?: [number, number];
}
// A node's height above the ground in metres, 0 when left out.
export type Node = Point & { h?: number };
// A node's set height, above the ground under it: what the elevation buttons change.
export const nodeHeight = (graph: Network, id: number): number => graph.nodes[id]?.h ?? 0;
// Where the node really is: its set height on top of the ground.
export const nodeLevel = (graph: Network, id: number): number => {
  const node = graph.nodes[id];
  return node === undefined ? 0 : groundAt(graph.terrain, node) + (node.h ?? 0);
};
export interface Network {
  nodes: Node[];
  roads: Road[];
  tramLanes: TramLane[];
  tramLinks: TramLink[];
  terrain?: Terrain;
}
export interface Target {
  p: Point;
  h?: number;
  node?: number;
  edge?: { road: number; t: number };
}

export function addRoad(
  graph: Network,
  start: Target,
  end: Target,
  type: RoadType,
  control?: Point,
): Network {
  for (const target of [start, end]) {
    if (
      graph.roads.some(
        (road, i) =>
          (target.edge?.road === i || road.a === target.node || road.b === target.node) &&
          !sameNetwork(type, road.type),
      )
    ) {
      throw new Error(
        'Railway and road endpoints cannot join. Build across the other line instead.',
      );
    }
  }
  const nodes = [...graph.nodes];
  const targets = [start, end];
  const roads: Road[] = [];
  const pieces: { road: number; lo: number; hi: number }[][] = [];
  const indices = targets.map((target) => {
    if (target.node !== undefined) {
      return target.node;
    }
    const id = nodes.length;
    nodes.push(target.h === undefined || target.h === 0 ? target.p : { ...target.p, h: target.h });
    return id;
  });
  const [a, b] = indices as [number, number];
  if (a === b || length(sub(start.p, end.p)) < 5) {
    throw new Error('Place the endpoints at least 5 m apart.');
  }
  graph.roads.forEach((road, index) => {
    const hits = targets.flatMap(({ edge }, i) =>
      edge?.road === index ? [{ t: edge.t, id: required(indices[i]) }] : [],
    );
    hits.sort((x, y) => x.t - y.t);
    let last = 0;
    let from = road.a;
    let curve = road.curve;
    const cuts: (typeof pieces)[number] = [];
    for (const { t, id } of hits) {
      const [left, right] = split(curve, (t - last) / (1 - last));
      cuts.push({ road: roads.length, lo: last, hi: t });
      roads.push({ a: from, b: id, curve: left, type: road.type });
      curve = right;
      last = t;
      from = id;
    }
    cuts.push({ road: roads.length, lo: last, hi: 1 });
    pieces.push(cuts);
    roads.push({ a: from, b: road.b, curve, type: road.type });
  });
  if (roads.some((road) => (road.a === a && road.b === b) || (road.a === b && road.b === a))) {
    throw new Error('Those endpoints already share a road.');
  }
  const p = start.p;
  const q = end.p;
  // Match a dangling road's tangent when extending it with the curve tool.
  const handle = (target: Target, toward: Point): Point => {
    if (control === undefined) {
      return mix(target.p, toward, 1 / 3);
    }
    const v = sub(control, target.p);
    const incident = graph.roads.filter((r) => r.a === target.node || r.b === target.node);
    const existing = incident.length === 1 ? incident[0] : undefined;
    const away =
      existing === undefined
        ? undefined
        : existing.b === target.node
          ? frame(existing.curve, 1).dir
          : mul(frame(existing.curve, 0).dir, -1);
    return add(
      target.p,
      mul(away !== undefined && dot(away, unit(v)) > 0.25 ? mul(away, length(v)) : v, 2 / 3),
    );
  };
  const remap = (target: TrackPoint): TrackPoint => {
    const piece = required(required(pieces[target.road]).find(({ hi }) => target.t <= hi));
    return { ...target, road: piece.road, t: (target.t - piece.lo) / (piece.hi - piece.lo) };
  };
  const tramLinks = graph.tramLinks.map((link) => ({
    ...link,
    a: remap(link.a),
    b: remap(link.b),
  }));
  const tramLanes = graph.tramLanes.flatMap(({ road, lane }) => {
    const cuts = required(pieces[road]);
    const originalType = required(graph.roads[road]).type;
    // A cut within an already laid track preserves that track's original continuity.
    cuts.slice(1).forEach(({ road }, i) => {
      const a = { road: required(cuts[i]).road, lane, t: 1 };
      const b = { road, lane, t: 0 };
      tramLinks.push(travelDirection(originalType, lane) > 0 ? { a, b } : { a: b, b: a });
    });
    return cuts.map(({ road }) => ({ road, lane }));
  });
  return {
    ...graph,
    nodes,
    roads: [...roads, { a, b, type, curve: [p, handle(start, q), handle(end, p), q] }],
    tramLanes,
    tramLinks,
  };
}

export function removeRoad(graph: Network, index: number): Network {
  const remaining = graph.roads.filter((_, i) => i !== index);
  const ids = new Map<number, number>();
  const nodes: Node[] = [];
  const keep = (id: number): number => {
    const found = ids.get(id);
    if (found !== undefined) {
      return found;
    }
    const next = nodes.length;
    nodes.push(required(graph.nodes[id]));
    ids.set(id, next);
    return next;
  };
  const shift = <T extends { road: number }>(entry: T): T => ({
    ...entry,
    road: entry.road > index ? entry.road - 1 : entry.road,
  });
  return {
    ...graph,
    nodes,
    roads: remaining.map((r) => ({ ...r, a: keep(r.a), b: keep(r.b) })),
    tramLanes: graph.tramLanes.filter((lane) => lane.road !== index).map(shift),
    tramLinks: graph.tramLinks
      .filter(({ a, b }) => a.road !== index && b.road !== index)
      .map((link) => ({ ...link, a: shift(link.a), b: shift(link.b) })),
  };
}

export function setNodeHeight(graph: Network, id: number, h: number): Network {
  const { x, y } = required(graph.nodes[id]);
  return { ...graph, nodes: graph.nodes.with(id, h === 0 ? { x, y } : { x, y, h }) };
}

export function moveNode(graph: Network, id: number, position: Point): Network {
  const old = required(graph.nodes[id]);
  const delta = sub(position, old);
  const nodes = graph.nodes.with(id, old.h === undefined ? position : { ...position, h: old.h });
  const roads = graph.roads.map((road): Road => {
    if (road.a !== id && road.b !== id) {
      return road;
    }
    const [a, b, c, d] = road.curve;
    const start = required(nodes[road.a]);
    const end = required(nodes[road.b]);
    if (length(sub(end, start)) < 5) {
      throw new Error('Keep connected nodes at least 5 m apart.');
    }
    const axis = unit(sub(d, a));
    const straight =
      dot(frame(road.curve, 0).dir, axis) > 1 - 1e-10 &&
      dot(frame(road.curve, 1).dir, axis) > 1 - 1e-10;
    // Straight approaches rotate with the chord. Curves keep each endpoint's tangent.
    const curve: Curve = straight
      ? [start, mix(start, end, 1 / 3), mix(start, end, 2 / 3), end]
      : [start, road.a === id ? add(b, delta) : b, road.b === id ? add(c, delta) : c, end];
    return { ...road, curve };
  });
  return { ...graph, nodes, roads };
}

// Road-level movements only. Lane routing and intersection priority aren't simulated yet.
export function outgoingRoads(graph: Network, node: number, incoming: number): number[] {
  const road = required(graph.roads[incoming]);
  if (road.b !== node && (road.a !== node || types[road.type].oneWay)) {
    return [];
  }
  return graph.roads.flatMap((out, id) =>
    id !== incoming &&
    sameNetwork(road.type, out.type) &&
    (out.a === node || (out.b === node && !types[out.type].oneWay))
      ? [id]
      : [],
  );
}
