import { PortableMath } from './portable-math.ts';
import type { Layout } from './geometry.ts';
import { atDistance, dot, offset, required } from './math.ts';
import type { Point } from './math.ts';
import { carries, types, verge } from './network.ts';
import type { Network } from './network.ts';

// Pedestrian crossings (zebras, Swedish M10): one across each arm of every junction where 3 or
// more roads meet, just past the junction's mouth, and on long runs between junctions one about
// every `spacing` metres, at a node of the road so it sits where the graph has a point anyway.

/** Metres of road a crossing covers, along the road. */
export const zebraDepth = 3;
/** Metres from a junction's mouth (the end of its corners) to the near edge of its crossing: a car's length, so one turning in waits for walkers clear of the junction. */
const mouthGap = 5;
/** From the mouth to the crossing's centre line. */
const zebraInset = mouthGap + zebraDepth / 2;
/**
 * Clear road between the crossings at a street's two junctions: 10 m, the
 * Swedish no-stopping distance before a crossing, for each of them. Closer,
 * the street keeps one, at its busier junction...
 */
const between = 30;
/** ...and with less room than this between the junctions' mouths, none: walkers cross at the mouths. */
const shortest = 20;
/** Between crossings along a run with no junctions: about this far... */
export const spacing = 75;
/** ...and no closer than this. Past `widest` a node anywhere further on does. */
const closest = 50;
const widest = 100;
/** A mid-block crossing stays this far from the junction or dead end ending its run. */
const endRoom = 30;
/** Metres a node's turn costs against its distance from `spacing`, per radian. */
const turnCost = 100;
/** A node where the road turns more than this, radians (20°), is a bend: no crossing there. */
const maxTurn = 0.35;

export interface Zebra {
  road: number;
  /** The node it stands by: the junction or the point of the road it serves. */
  node: number;
  /** Its centre line, metres along the road from the road's `a` end. */
  s: number;
  /** Where the centre line crosses the road's centre, and the road's way there (a to b). */
  p: Point;
  dir: Point;
  /** From the road's centre to each kerb, and to the back of each pavement. */
  half: number;
  outer: number;
  junction: boolean;
}

export interface Zebras {
  list: Zebra[];
  /** By road end, `end(road, start)`: the crossing at that end of the road, if any. */
  byEnd: Map<number, Zebra>;
}

/** The key of a road's end in `Zebras.byEnd`: `start` for its `a` end. */
export const end = (road: number, start: boolean): number => 2 * road + (start ? 0 : 1);

const cache = new WeakMap<Layout, Zebras>();

export function zebras(graph: Network, layout: Layout): Zebras {
  const cached = cache.get(layout);
  if (cached !== undefined) return cached;
  const list: Zebra[] = [];
  const byEnd = new Map<number, Zebra>();
  // Roads walkers cross on zebras: not railways, and not paths, which are all pavement.
  const crossed = (road: number): boolean => carries(required(graph.roads[road]).type);
  const span = (road: number): { from: number; to: number } => {
    const rows = required(layout.streets[road]).rows;
    return { from: required(rows[0]).s, to: required(rows.at(-1)).s };
  };
  const place = (road: number, s: number, node: number, junction: boolean): Zebra => {
    const r = required(graph.roads[road]);
    const { p, dir } = atDistance(r.curve, required(layout.samples[road]), s);
    const half = types[r.type].half;
    const zebra = {
      road,
      node,
      s: snap(s),
      p,
      dir,
      half,
      outer: half + verge(r.type),
      junction,
    };
    list.push(zebra);
    return zebra;
  };

  // Junction arms.
  const meeting = graph.nodes.map((): number[] => []);
  graph.roads.forEach((road, id) => {
    if (!crossed(id)) return;
    required(meeting[road.a]).push(id);
    if (road.b !== road.a) required(meeting[road.b]).push(id);
  });
  graph.roads.forEach((road, id) => {
    if (!crossed(id)) return;
    const street = required(layout.streets[id]);
    const { from, to } = span(id);
    const room = to - from;
    const atA = street.fromJunction;
    const atB = street.toJunction;
    if (atA && atB && room < 2 * (zebraInset + zebraDepth / 2) + between) {
      // Too short for two: one at the junction more roads meet at, if there is room for any.
      if (room >= shortest) {
        const busier = required(meeting[road.b]).length > required(meeting[road.a]).length;
        if (busier) byEnd.set(end(id, false), place(id, to - zebraInset, road.b, true));
        else byEnd.set(end(id, true), place(id, from + zebraInset, road.a, true));
      }
      return;
    }
    if (atA && room >= zebraInset + zebraDepth / 2 + 1) {
      byEnd.set(end(id, true), place(id, from + zebraInset, road.a, true));
    }
    if (atB && room >= zebraInset + zebraDepth / 2 + 1) {
      byEnd.set(end(id, false), place(id, to - zebraInset, road.b, true));
    }
  });

  // Runs between junctions: chains of roads through nodes where exactly 2 crossed roads meet.
  const through = (node: number): boolean => required(meeting[node]).length === 2;
  const seen = new Set<number>();
  const run = (startNode: number, first: number): void => {
    // The run's roads in order, each with the node it is entered from, and distances to its nodes.
    const steps: { road: number; from: number; to: number; at: number }[] = [];
    let node = startNode;
    let road = first;
    let distance = 0;
    while (!seen.has(road)) {
      seen.add(road);
      const r = required(graph.roads[road]);
      const next = r.a === node ? r.b : r.a;
      const length = required(layout.samples[road]).at(-1)?.s ?? 0;
      distance += length;
      steps.push({ road, from: node, to: next, at: distance });
      if (!through(next)) break;
      node = next;
      road = required(required(meeting[next]).find((other) => other !== road));
    }
    const total = distance;
    let last = 0;
    // Interior nodes: where steps[i] ends and steps[i + 1] begins.
    while (total - last > widest) {
      let best = -1;
      let bestCost = Infinity;
      let after = -1;
      for (let i = 0; i + 1 < steps.length; i++) {
        const { at } = required(steps[i]);
        const gap = at - last;
        if (gap < closest || total - at < endRoom || turn(i) > maxTurn || !open(i)) continue;
        if (gap <= widest) {
          const cost = Math.abs(gap - spacing) + turnCost * turn(i);
          if (cost < bestCost) {
            best = i;
            bestCost = cost;
          }
        } else if (after < 0) {
          after = i;
        }
      }
      const pick = best >= 0 ? best : after;
      if (pick < 0) break;
      last = required(steps[pick]).at;
      midBlock(pick);
    }

    // A node can take a crossing if the road on one side has room just past it, off any bridge.
    function sides(i: number): { road: number; start: boolean; room: number; fits: boolean }[] {
      const into = required(steps[i]);
      const out = required(steps[i + 1]);
      const node = into.to;
      return [
        { road: into.road, start: required(graph.roads[into.road]).a === node },
        { road: out.road, start: required(graph.roads[out.road]).a === node },
      ].map(({ road, start }) => {
        const { from, to } = span(road);
        const taken = byEnd.has(end(road, !start)) ? zebraInset + zebraDepth : 0;
        const room = to - from - taken;
        // Clear of a crossing at the road's far end by `between`.
        const fits =
          taken > 0 ? room >= zebraInset + between : room >= zebraInset + zebraDepth / 2 + 2;
        return { road, start, room, fits };
      });
    }
    function open(i: number): boolean {
      const node = required(steps[i]).to;
      if ((graph.nodes[node]?.h ?? 0) > 0) return false;
      const both = sides(i);
      if (both.some(({ road }) => graph.roads[road]?.bridge === true)) return false;
      return both.some(({ fits }) => fits);
    }
    function turn(i: number): number {
      const into = required(steps[i]);
      const out = required(steps[i + 1]);
      const node = into.to;
      const away = (road: number): Point => {
        const r = required(graph.roads[road]);
        const rows = required(layout.samples[road]);
        const row = r.a === node ? required(rows[0]) : required(rows.at(-1));
        return r.a === node ? row.dir : { x: -row.dir.x, y: -row.dir.y };
      };
      return PortableMath.acos(Math.max(-1, Math.min(1, -dot(away(into.road), away(out.road)))));
    }
    function midBlock(i: number): void {
      const node = required(steps[i]).to;
      // On the side with more road to spare: the straight just past the node's bend.
      const [a, b] = sides(i) as [ReturnType<typeof sides>[0], ReturnType<typeof sides>[0]];
      const side = b.fits && (!a.fits || b.room > a.room) ? b : a;
      const { from, to } = span(side.road);
      const s = side.start ? from + zebraInset : to - zebraInset;
      byEnd.set(end(side.road, side.start), place(side.road, s, node, false));
    }
  };
  // Runs start at junctions and dead ends; what is left after is loops with no junction at all.
  graph.roads.forEach((road, id) => {
    if (!crossed(id) || seen.has(id)) return;
    if (!through(road.a)) run(road.a, id);
    else if (!through(road.b)) run(road.b, id);
  });
  graph.roads.forEach((road, id) => {
    if (crossed(id) && !seen.has(id)) run(road.a, id);
  });

  const result = { list, byEnd };
  cache.set(layout, result);
  return result;
}

/** A crossing's stripes as one stroke from kerb to kerb, dashed into stripes along the road. */
export function zebraLine(zebra: Zebra): Point[] {
  return [offset(zebra.p, zebra.dir, -zebra.half), offset(zebra.p, zebra.dir, zebra.half)];
}

/** The crossing's footprint out to the back of both pavements, where the kerbs drop. */
export function zebraBand(zebra: Zebra): Point[] {
  const { p, dir, outer } = zebra;
  const along = { x: (dir.x * zebraDepth) / 2, y: (dir.y * zebraDepth) / 2 };
  const back = { x: p.x - along.x, y: p.y - along.y };
  const front = { x: p.x + along.x, y: p.y + along.y };
  const reach = outer + 0.3;
  return [
    offset(back, dir, -reach),
    offset(front, dir, -reach),
    offset(front, dir, reach),
    offset(back, dir, reach),
  ];
}

// Metres the sim keeps as state are snapped so Node and the browser agree (see sim's lanes.ts).
function snap(metres: number): number {
  return Math.round(metres * 1024) / 1024;
}
