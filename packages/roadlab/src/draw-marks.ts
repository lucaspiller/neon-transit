import { nodeField, nodeKey, roadField } from './elevation.ts';
import { dot, group, label, line } from './marks.ts';
import type { Area, Mark } from './marks.ts';
import type { Layout } from './geometry.ts';
import { giveWays } from './giveway.ts';
import { priorities } from './priority.ts';
import type { JunctionPriority } from './priority.ts';
import type { LaneLinks, LanePort } from './lanes.ts';
import { add, atDistance, length, mul, offset, required, sub } from './math.ts';
import type { Point, Station } from './math.ts';
import { carriageHalf, reservationHalf, types, verge } from './network.ts';
import type { Network } from './network.ts';
import { linkTrack, visibleLaneTrack } from './tram.ts';

// How far back from the junction mouth the signs stand, and how big they are, in metres.
export const signSetback = 3;

export const signSize = 3.6;

// One colour per signal phase: the approaches that would get green together.
export const phaseColors = ['#3ee07a', '#4fc3ff', '#ff7ad9', '#ffb347', '#c39bff'];

/**
 * A junction that should get traffic lights: a light head lying at the node, along the priority
 * road, with its cycle time, and a stop bar across each approach's incoming lanes in the colour
 * of its phase, labelled with that phase's green time.
 */
export function drawSignals(
  graph: Network,
  result: Layout,
  junction: JunctionPriority,
  zoom: number,
): Mark[] {
  const node = required(graph.nodes[junction.node]);
  const lift = nodeField(graph, result, junction.node).at;
  const data = { signals: junction.signals ?? '', node: String(junction.node) };
  const axis = (junction.arms.find((arm) => arm.major) ?? required(junction.arms[0])).heading;
  const side = offset({ x: 0, y: 0 }, axis, 1);
  const box = (a: number, b: number): Point => add(node, add(mul(axis, a), mul(side, b)));
  const marks: Mark[] = [
    {
      kind: 'area',
      polygon: [box(-3.3, -1.4), box(3.3, -1.4), box(3.3, 1.4), box(-3.3, 1.4)],
      fill: '#11161a',
      stroke: '#f0f0f0',
      width: 0.3,
      lift,
      data,
    },
    ...(['#ff3b30', '#ffcc00', '#34c759'] as const).map((color, i) =>
      dot(box((i - 1) * 2.1, 0), 0.85, color, { lift, data }),
    ),
  ];
  const timing = junction.timing;
  if (timing !== undefined) {
    marks.push({ ...label(box(3.3, 0), `${String(timing.cycle)} s cycle`, zoom), lift, data });
  }
  const stops = giveWays(graph, result).filter(
    (l) => l.kind === 'stop' && l.node === junction.node,
  );
  for (const { road, start, phase } of junction.arms) {
    const r = required(graph.roads[road]);
    if (types[r.type].oneWay && start) continue;
    const rows = required(result.streets[road]).rows;
    // On the painted stop line before the crossing; else at the mouth.
    const stop = stops.find((l) => l.road === road && l.way === (start ? -1 : 1));
    const s =
      stop !== undefined
        ? (stop.from + stop.to) / 2
        : start
          ? required(rows[0]).s + 0.6
          : required(rows.at(-1)).s - 0.6;
    const station = atDistance(r.curve, required(result.samples[road]), s);
    const travel = mul(station.dir, start ? -1 : 1);
    // The incoming lanes: on the driver's right of the centre (past any tram reservation), or
    // all of a one-way. Traffic keeps right, and `offset` puts the right on the positive side.
    const half = carriageHalf(r.type);
    const inner = types[r.type].oneWay ? -half : reservationHalf(r.type);
    const color = phaseColors[phase % phaseColors.length] ?? '#ffffff';
    const green = timing?.greens[phase];
    if (green !== undefined) {
      marks.push({
        ...label(offset(station.p, travel, half), `${String(green)} s`, zoom),
        color,
        lift: roadField(graph, result, road).at,
        data: { ...data, phase: String(phase), green: String(green) },
      });
    }
    marks.push(
      line([offset(station.p, travel, inner), offset(station.p, travel, half)], color, 0.9, {
        lift: roadField(graph, result, road).at,
        data: { ...data, phase: String(phase), road: String(road) },
      }),
    );
  }
  return marks;
}

/**
 * Junction priority as road signs laid flat on the kerb, seen from above: a yellow diamond on the
 * approaches of the priority road and a give way triangle, point toward the driver, by the give
 * way line (see giveway.ts) on the rest. A junction with no priority road (right-hand rule) gets
 * a ring at its node.
 */
export function drawPriorities(
  graph: Network,
  result: Layout,
  zoom: number,
  keep: (key: string) => boolean = () => true,
): Mark[] {
  return priorities(graph, result).flatMap((junction) => {
    if (!keep(nodeKey(junction.node))) return [];
    const node = required(graph.nodes[junction.node]);
    const lift = nodeField(graph, result, junction.node).at;
    if (junction.signals !== undefined) return drawSignals(graph, result, junction, zoom);
    if (junction.rule === 'equal') {
      return [
        dot(node, 2.2, undefined, {
          stroke: '#ffffff',
          width: 0.5,
          lift,
          data: { priority: 'equal', node: String(junction.node) },
        }),
      ];
    }
    return junction.arms.flatMap(({ road, start, major }): Mark[] => {
      const r = required(graph.roads[road]);
      // A one-way road leaving the junction has no traffic to sign.
      if (types[r.type].oneWay && start) return [];
      const rows = required(result.streets[road]).rows;
      const [first, last] = [required(rows[0]).s, required(rows.at(-1)).s];
      const inward = start ? 1 : -1;
      // Near the mouth: on a yielding approach, just behind the give way line.
      const s = start
        ? Math.min(first + signSetback, (first + last) / 2)
        : Math.max(last - signSetback, (first + last) / 2);
      const station = atDistance(r.curve, required(result.samples[road]), s);
      // Travel toward the node, and the kerb on the driver's right: traffic keeps right.
      const travel = mul(station.dir, -inward);
      const at = offset(station.p, travel, types[r.type].half + verge(r.type) / 2 + 0.6);
      const side = offset({ x: 0, y: 0 }, travel, 1);
      const h = signSize / 2;
      const along = (a: number, b: number): Point => add(at, add(mul(travel, a), mul(side, b)));
      const sign = (polygon: Point[], fill: string, stroke: string, width: number): Area => ({
        kind: 'area',
        polygon,
        fill,
        stroke,
        width,
        lift: roadField(graph, result, road).at,
        data: { priority: major ? 'major' : 'yield', road: String(road) },
      });
      if (major) {
        const r = h * 0.82;
        // One slab with its border as a stroke: a yellow slab over a white one z-fights from afar.
        const diamond = [along(r, 0), along(0, r), along(-r, 0), along(0, -r)];
        return [sign(diamond, '#f5c400', '#ffffff', h * 0.36)];
      }
      // The point faces back down the approach, toward the driver who gives way.
      const triangle = [along(-h, 0), along(h * 0.5, h * 0.866), along(h * 0.5, -h * 0.866)];
      return [sign(triangle, '#ffffff', '#d8262f', 0.45)];
    });
  });
}

export function cubic(a: Point, b: Point, c: Point, d: Point, steps = 24): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    const [wa, wb, wc, wd] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return {
      x: wa * a.x + wb * b.x + wc * c.x + wd * d.x,
      y: wa * a.y + wb * b.y + wc * c.y + wd * d.y,
    };
  });
}

export const laneColors = [
  '#90f6d2',
  '#ffae82',
  '#9acfff',
  '#dfb1ff',
  '#f7e28c',
  '#fba7d0',
  '#b6e783',
  '#ff929e',
];

export function drawLaneLinks(plan: LaneLinks, zoom: number, selected?: LanePort): Mark[] {
  const size = 1 / zoom;
  const colors = new Map<string, string>();
  const nextAtNode = new Map<number, number>();
  for (const lane of plan.incoming) {
    if (length(lane.dir) > 0 && (plan.exits.get(lane.id)?.length ?? 0) > 0) {
      const index = nextAtNode.get(lane.node) ?? 0;
      colors.set(lane.id, laneColors[index] ?? `hsl(${String((index * 137.5) % 360)} 82% 72%)`);
      nextAtNode.set(lane.node, index + 1);
    }
  }
  const active = new Set(
    selected === undefined ? [] : (plan.exits.get(selected.id) ?? []).map(({ to }) => to.id),
  );
  const selectedColor = selected === undefined ? undefined : colors.get(selected.id);
  const arrow = (p: Point, dir: Point, color: string): Mark => {
    const back = sub(p, mul(dir, 5 * size));
    return line([offset(back, dir, -3 * size), p, offset(back, dir, 3 * size)], color, 1.65, {
      screen: true,
      round: true,
    });
  };
  const port = (lane: LanePort, incoming: boolean): Mark[] => {
    const color =
      (incoming ? colors.get(lane.id) : active.has(lane.id) ? selectedColor : undefined) ??
      '#9aafbe';
    const opacity =
      selected !== undefined && lane.node !== selected.node && !active.has(lane.id) ? 0.37 : 1;
    const from = sub(lane.p, mul(lane.dir, 5 * size));
    const tip = add(lane.p, mul(lane.dir, 5 * size));
    return group(
      [
        dot(lane.p, (lane === selected ? 8 : 6.5) * size, '#15232c', {
          stroke: color,
          width: lane === selected ? 1.9 : 0.85,
          screen: true,
        }),
        ...(length(lane.dir) === 0
          ? [dot(lane.p, 1.7 * size, color)]
          : [line([from, tip], color, 1.4, { screen: true }), arrow(tip, lane.dir, color)]),
      ],
      { opacity, data: { [incoming ? 'incomingLane' : 'outgoingLane']: lane.id } },
    );
  };
  const paths = (selected === undefined ? plan.incoming : [selected]).flatMap((source) =>
    (plan.exits.get(source.id) ?? []).flatMap(({ to, turn, merge, path: centerline }) => {
      const distance = length(sub(to.p, source.p));
      const h = Math.min(20, distance * 0.42);
      const pad = Math.min(6.5 * size, distance / 4);
      const from = add(source.p, mul(source.dir, pad));
      const end = sub(to.p, mul(to.dir, pad));
      const color = colors.get(source.id) ?? '#9aafbe';
      const points =
        centerline ?? cubic(from, add(from, mul(source.dir, h)), sub(end, mul(to.dir, h)), end);
      const dash = merge === true ? { dash: [5, 3] as const } : {};
      const casing = line(points, '#17242c', selected === undefined ? 3.2 : 5, {
        screen: true,
        ...dash,
      });
      const stroke = line(points, color, selected === undefined ? 1.65 : 2.3, {
        screen: true,
        ...dash,
        data: { role: 'lane-link' },
      });
      return group(
        [casing, stroke, ...(centerline === undefined ? [arrow(end, to.dir, color)] : [])],
        {
          opacity: selected === undefined ? 0.8 : 1,
          data: {
            laneTurn: turn,
            laneSource: source.id,
            laneDestination: to.id,
            ...(merge === true && { laneMerge: '' }),
          },
        },
      );
    }),
  );
  return [
    ...paths,
    ...plan.outgoing.flatMap((lane) => port(lane, false)),
    ...plan.incoming.flatMap((lane) => port(lane, true)),
  ];
}

export function drawTrams(graph: Network, result: Layout): Mark[] {
  const track = (rows: Station[], kind: 'lane' | 'link'): Mark =>
    line(
      rows.map(({ p }) => p),
      '#efb582',
      1.8,
      { screen: true, data: { tram: kind } },
    );
  return [
    ...graph.tramLanes
      .map((lane) => visibleLaneTrack(graph, result, lane))
      .filter((rows) => rows.length > 1)
      .map((rows) => track(rows, 'lane')),
    ...graph.tramLinks.map((link) => track(linkTrack(graph, result, link), 'link')),
  ];
}
