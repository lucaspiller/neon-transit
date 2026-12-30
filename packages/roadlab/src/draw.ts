import {
  deckDepth,
  elevation,
  nodeField,
  nodeKey,
  piers,
  railRadius,
  roadField,
  roadKey,
} from './elevation.ts';
import { sweep, sweepStrip } from './geometry.ts';
import { dot, group, label, line } from './marks.ts';
import type { Area } from './marks.ts';
import type { Mark } from './marks.ts';
import type { Layout, Street, Transition } from './geometry.ts';
import { straightLaneRanks } from './lanes.ts';
import { giveWays } from './giveway.ts';
import { priorities } from './priority.ts';
import type { JunctionPriority } from './priority.ts';
import type { LaneLinks, LanePort } from './lanes.ts';
import { required, add, atDistance, frame, length, mul, offset, sub } from './math.ts';
import type { Curve, Point, Station } from './math.ts';
import {
  carriageHalf,
  isReservationLane,
  laneOffset,
  laneWidth,
  nodeLevel,
  reservationHalf,
  types,
  verge,
} from './network.ts';
import type { Network, RoadType, TrackPoint } from './network.ts';
import { linkTrack, reverseTrack, trackConnection, tramApron, visibleLaneTrack } from './tram.ts';
import { zebraBand, zebraDepth, zebraLine, zebras } from './zebras.ts';

// What to paint on the ground, as plain geometry: the 3D view builds meshes from it, so nothing
// depends on screen-space masks. Each coat is the union of its fills and stroke outlines, kept
// inside `keep` and with `cut` removed, painted in order.
export interface Stroke {
  points: Point[];
  width: number;
  dash?: readonly [number, number];
  offset?: number;
  marking?: 'M1' | 'M8' | 'M10';
  group?: string;
}

export interface Coat {
  id: string;
  color: string;
  fills: Point[][];
  strokes: Stroke[];
  keep?: Point[][];
  cut?: Point[][];
  // Heights in metres. A coat with a top above its base is built as a slab with walls.
  base?: number;
  top?: number;
  ramp?: Ramp;
}

// Eases a coat's heights down to `base` and `top` where it meets the `from` region (only the part
// inside `within`, if given) or the `near` lines, over `length` metres.
export interface Ramp {
  from?: Point[][];
  within?: Point[][];
  near?: Point[][];
  length: number;
  base: number;
  top: number;
  ease?: 'smooth' | 'vertical';
}

const vertical = { radius: railRadius };

// Points along a track every `step` metres or closer.
function resample(rows: Station[], step: number): Point[] {
  return rows.flatMap(({ p }, i) => {
    const q = rows[i + 1]?.p;
    if (q === undefined) return [p];
    const n = Math.max(1, Math.ceil(length(sub(q, p)) / step));
    return Array.from({ length: n }, (_, k) => add(p, mul(sub(q, p), k / n)));
  });
}

function inside(p: Point, polygon: Point[]): boolean {
  let hit = false;
  for (const [i, a] of polygon.entries()) {
    const b = required(polygon[(i + polygon.length - 1) % polygon.length]);
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      hit = !hit;
    }
  }
  return hit;
}

// Heights of the street furniture, from the ground up.
const level = {
  asphalt: 0.06,
  kerb: 0.15,
  ballast: 0.15,
  sleeper: 0.05,
  rail: 0.07,
  trackBed: 0.03,
};

// The rows of a street split into runs that leave out the spans `gaps` (metres along it).
function runsOutside(rows: Station[], spans: { from: number; to: number }[]): Station[][] {
  if (spans.length === 0) return [rows];
  // Overlapping spans (a give way line inside its crossing's) merged, so every edge is real.
  const gaps: { from: number; to: number }[] = [];
  for (const span of [...spans].sort((a, b) => a.from - b.from)) {
    const last = gaps.at(-1);
    if (last !== undefined && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else gaps.push({ ...span });
  }
  const inGap = (s: number): boolean => gaps.some((gap) => s > gap.from && s < gap.to);
  const at = (a: Station, b: Station, s: number): Station => {
    const t = b.s === a.s ? 0 : (s - a.s) / (b.s - a.s);
    return {
      t: a.t + (b.t - a.t) * t,
      s,
      p: { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t },
      dir: a.dir,
    };
  };
  const out: Station[][] = [];
  let run: Station[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = required(rows[i]);
    const prev = rows[i - 1];
    if (prev !== undefined) {
      // Gap edges between the previous row and this one, in order.
      const edges = gaps
        .flatMap((gap) => [gap.from, gap.to])
        .filter((s) => s > prev.s && s < row.s)
        .sort((a, b) => a - b);
      for (const s of edges) {
        if (run.length > 0) {
          run.push(at(prev, row, s));
          out.push(run);
          run = [];
        } else {
          run = [at(prev, row, s)];
        }
      }
    }
    if (!inGap(row.s)) run.push(row);
  }
  if (run.length > 0) out.push(run);
  return out.filter((r) => r.length > 1);
}

function markings(
  street: Street,
  roadType: RoadType,
  source?: { curve: Curve; samples: Station[] },
  gaps: { from: number; to: number }[] = [],
  sideGaps: { from: number; to: number }[] = [],
): Stroke[] {
  const { rows, reverse } = street;
  const start = required(rows[0]).s;
  const end = required(rows.at(-1)).s;
  const type = types[roadType];
  // Lines stop short of pedestrian crossings, and all but a two-way road's centre line stop short
  // of give way lines: the centre line runs on beside the teeth.
  const allRuns = runsOutside(rows, gaps);
  const sideRuns = sideGaps.length === 0 ? allRuns : runsOutside(rows, [...gaps, ...sideGaps]);
  // The centre line: one M1 at 0, or the two strands of an M8 just either side.
  const runsAt = (width: number): Station[][] =>
    Math.abs(width) < 0.5 && !type.oneWay ? allRuns : sideRuns;
  const sides = (width: number): Point[][] =>
    runsAt(width).map((run) => run.map(({ p, dir }) => offset(p, dir, width)));
  const broken = (
    width: number,
    weight: number,
    dash: number,
    gap: number,
    marking: 'M1',
  ): Stroke[] =>
    sides(width).map((points, i): Stroke => {
      const run = required(runsAt(width)[i]);
      // Keep the dashes where they'd be without the gaps.
      const skipped = reverse ? end - required(run.at(-1)).s : required(run[0]).s - start;
      return {
        points: reverse ? points.reverse() : points,
        width: weight,
        marking,
        dash: [dash, gap],
        offset: (street.phase + skipped) % (dash + gap),
      };
    });
  // Swedish M1 lane lines and double white M8 on wide undivided roads. No edge lines along the
  // kerbs, the parking or the median: they made the street hard to read.
  const lines: Stroke[] = [];
  for (let lane = 1; lane < type.lanes; lane++) {
    const width = lane * type.lane - carriageHalf(roadType);
    const median = reservationHalf(roadType);
    if (median > 0 && Math.abs(width) <= median) {
      continue;
    } else if (width === 0 && type.lanes >= 4) {
      lines.push(
        ...[-0.16, 0.16].flatMap((w) =>
          sides(w).map((points): Stroke => ({ points, width: 0.13, marking: 'M8' })),
        ),
      );
    } else {
      lines.push(...broken(width, 0.14, 2, width === 0 && !type.oneWay ? 6 : 2, 'M1'));
    }
  }
  // No M13 stop line until the graph can actually mark an approach as stop-controlled.
  if (type.oneWay && source !== undefined) {
    for (let s = start + Math.min((end - start) / 2, 13); s <= end - 3; s += 27) {
      // An arrow runs from 1.5 m behind s to 1.3 m ahead (either way along the road); none on a crossing.
      if (gaps.some((gap) => s + 1.5 > gap.from - 1 && s - 1.5 < gap.to + 1)) continue;
      const { p, dir } = atDistance(source.curve, source.samples, s);
      for (let lane = 0; lane < type.lanes; lane++) {
        const center = offset(p, dir, laneOffset(roadType, lane));
        const tip = add(center, mul(dir, 1.3));
        lines.push(
          { points: [add(center, mul(dir, -1.5)), tip], width: 0.2 },
          { points: [offset(center, dir, -0.6), tip, offset(center, dir, 0.6)], width: 0.2 },
        );
      }
    }
  }
  return lines;
}

const ease = (t: number): number => t * t * (3 - 2 * t);
const blend = (from: number, to: number, t: number): number => from + (to - from) * ease(t);
const noseEnd = 0.5;

function reservationNose(transition: Transition): Point[][] {
  const starts = transition.types[0] === 'boulevard';
  if (!starts && transition.types[1] !== 'boulevard') {
    return [];
  }
  const samples = Array.from({ length: 25 }, (_, i) => {
    const angle = ((starts ? i : 24 - i) * Math.PI) / 48;
    const u = noseEnd * Math.sin(angle);
    return { ...frame(transition.curve, starts ? u : 1 - u), half: laneWidth * Math.cos(angle) };
  });
  return [
    [
      ...samples.map(({ p, dir, half }) => offset(p, dir, -half)),
      ...samples.toReversed().map(({ p, dir, half }) => offset(p, dir, half)),
    ],
  ];
}

function transitionMarkings(transition: Transition): Stroke[] {
  const {
    rows,
    reverse,
    types: [a, b],
  } = transition;
  const total = required(rows.at(-1)).s;
  const dash = (points: Point[], start: number, end: number, gap: number): Stroke[] => {
    if (points.length < 2) {
      return [];
    }
    const phase = transition.phase + (reverse ? total - end : start);
    return [
      {
        points: reverse ? points.toReversed() : points,
        width: 0.14,
        marking: 'M1',
        dash: [2, gap],
        offset: phase % (2 + gap),
      },
    ];
  };
  const trace = (
    width: (t: number) => number,
    lo = 0,
    hi = 1,
    style: 'M1' | 'M8' = 'M1',
    gap = 2,
  ): Stroke[] => {
    const visible = rows.filter(({ t }) => t >= lo && t <= hi);
    const points = visible.map(({ p, dir, t }) => offset(p, dir, width(t)));
    if (visible.length < 2) {
      return [];
    }
    return style === 'M8'
      ? [{ points, width: 0.13, marking: 'M8' }]
      : dash(points, required(visible[0]).s, required(visible.at(-1)).s, gap);
  };
  if (types[a].oneWay || types[b].oneWay) {
    return [];
  }
  const halfA = reservationHalf(a);
  const halfB = reservationHalf(b);
  const countA = types[a].lanes / 2 - halfA / laneWidth;
  const countB = types[b].lanes / 2 - halfB / laneWidth;
  const lanePaint = (backwards: boolean): Stroke[] => {
    const [inside, outside] = backwards ? [countB, countA] : [countA, countB];
    const [fromHalf, toHalf] = backwards ? [halfB, halfA] : [halfA, halfB];
    const [fromLane, toLane] = (backwards ? [b, a] : [a, b]).map((t) => types[t].lane) as [
      number,
      number,
    ];
    const ranks = (rank: number): number[] => straightLaneRanks(rank, inside, outside);
    const matched = new Set<number>();
    const marks: Stroke[] = [];
    const divider = (from: number, to: number, lo: number, hi: number): Stroke[] =>
      backwards
        ? trace((t) => -blend(from, to, 1 - t), 1 - hi, 1 - lo)
        : trace((t) => blend(from, to, t), lo, hi);
    for (let rank = 1; rank < inside; rank++) {
      const left = required(ranks(rank - 1).at(-1));
      const right = required(ranks(rank)[0]);
      const from = fromHalf + rank * fromLane;
      if (left < right) {
        matched.add(right);
        marks.push(...divider(from, toHalf + right * toLane, 0, 1));
      } else {
        marks.push(...divider(from, toHalf + (right + 0.5) * toLane, 0, 0.65));
      }
    }
    for (let rank = 1; rank < outside; rank++) {
      if (!matched.has(rank)) {
        const source =
          Array.from({ length: inside }, (_, i) => i).find((i) => ranks(i).includes(rank)) ?? 0;
        marks.push(
          ...divider(fromHalf + (source + 0.5) * fromLane, toHalf + rank * toLane, 0.4, 1),
        );
      }
    }
    return marks;
  };
  const centers = (): Stroke[] => {
    if (halfA > 0 || halfB > 0) {
      const starts = halfA > 0;
      const other = starts ? b : a;
      const double = types[other].lanes >= 4;
      return [
        ...[-1, 1].flatMap((sign) => {
          const width = (t: number): number => {
            const u = starts ? t : 1 - t;
            const nose = laneWidth * Math.sqrt(Math.max(0, 1 - (u / noseEnd) ** 2));
            return (
              sign *
              Math.max(nose + blend(0.32, 0, u), blend(laneWidth + 0.32, double ? 0.16 : 0, u))
            );
          };
          return double ? trace(width, starts ? 0.5 : 0, starts ? 1 : 0.5, 'M8') : [];
        }),
        ...(double ? [] : trace(() => 0, starts ? 0.5 : 0, starts ? 1 : 0.5, 'M1', 6)),
      ];
    }
    const doubleA = types[a].lanes >= 4;
    const doubleB = types[b].lanes >= 4;
    if (!doubleA && !doubleB) {
      return trace(() => 0, 0, 1, 'M1', 6);
    }
    return [-0.16, 0.16].flatMap((w) =>
      trace((t) => blend(doubleA ? w : 0, doubleB ? w : 0, t), 0, 1, 'M8'),
    );
  };
  return [...lanePaint(false), ...lanePaint(true), ...centers()];
}

/**
 * The network's centre lines, junction outlines and nodes as marks. `keep`, given the key of a road
 * or node (see elevation.ts), picks which of theirs to draw: a drag redraws only the few it moves.
 */
export function drawGraph(
  graph: Network,
  result: Layout,
  mode: 'roads' | 'graph' | 'overlay',
  zoom: number,
  moving: boolean,
  selected?: number,
  keep: (key: string) => boolean = () => true,
): Mark[] {
  const raised = graph.terrain !== undefined || graph.nodes.some((node) => (node.h ?? 0) !== 0);
  const marks: Mark[] =
    mode === 'roads'
      ? []
      : result.samples.flatMap((rows, i) =>
          !keep(roadKey(i))
            ? []
            : line(
                rows.map(({ p }) => p),
                required(graph.roads[i]).type === 'rail' ? '#efb582' : '#55eac5',
                1.6,
                {
                  screen: true,
                  ...(mode === 'overlay' && { dash: [5, 4] as const }),
                  data: { edge: String(i) },
                  ...(raised && { lift: roadField(graph, result, i).at }),
                },
              ),
        );
  if (mode === 'overlay') {
    marks.push(
      ...result.junctions.flatMap((j) => {
        if (!keep(nodeKey(j.node))) return [];
        const lift = nodeField(graph, result, j.node).at;
        return j.corners.map((corner, i) =>
          line(
            [required(corner.at(-1)), required(required(j.corners[(i + 1) % j.corners.length])[0])],
            '#f6c877',
            1.4,
            { screen: true, dash: [3, 3], lift },
          ),
        );
      }),
    );
  }
  if (mode === 'overlay') marks.push(...drawPriorities(graph, result, zoom, keep));
  if (mode !== 'roads') {
    marks.push(
      ...result.crossings.flatMap(({ p, road }) =>
        !keep(roadKey(road))
          ? []
          : dot(p, 6 / zoom, undefined, {
              ...(raised && { lift: roadField(graph, result, road).at }),
              stroke: '#efb582',
              width: 2,
              screen: true,
              data: { crossing: '' },
            }),
      ),
    );
  }
  if (mode !== 'roads' || moving) {
    marks.push(
      ...graph.nodes.flatMap((p, i) =>
        !keep(nodeKey(i))
          ? []
          : [
              {
                ...dot(
                  p,
                  (moving ? 8 : 4.5) / zoom,
                  i === selected ? '#f6c877' : moving ? '#1e4a46' : '#55eac5',
                  {
                    stroke: moving ? '#a7ffe5' : '#10242a',
                    width: 2,
                    screen: true,
                    data: { node: String(i) },
                  },
                ),
                lift: () => nodeLevel(graph, i),
              },
              { ...label(p, `N${String(i + 1)}`, zoom), lift: () => nodeLevel(graph, i) },
            ],
      ),
    );
  }
  return marks;
}

// How far back from the junction mouth the signs stand, and how big they are, in metres.
const signSetback = 3;
const signSize = 3.6;

// One colour per signal phase: the approaches that would get green together.
const phaseColors = ['#3ee07a', '#4fc3ff', '#ff7ad9', '#ffb347', '#c39bff'];

/**
 * A junction that should get traffic lights: a light head lying at the node, along the priority
 * road, with its cycle time, and a stop bar across each approach's incoming lanes in the colour
 * of its phase, labelled with that phase's green time.
 */
function drawSignals(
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

function cubic(a: Point, b: Point, c: Point, d: Point, steps = 24): Point[] {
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

const laneColors = [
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

// Layers that pass over one another are drawn one at a time (see `layers`), so the cuts and unions
// of a bridge never reach the road below it.
export function layers(result: Layout): number[] {
  return [0, ...new Set(result.layers.values())].sort((a, b) => a - b);
}

// Where each road's and node's pieces sit in the layout's and network's lists, so drawing a few
// keys finds them without walking the whole city.
interface Members {
  readonly graph: Network;
  readonly bends: ReadonlyMap<number, number[]>;
  readonly transitions: ReadonlyMap<number, number[]>;
  readonly junctions: ReadonlyMap<number, number[]>;
  readonly lanes: ReadonlyMap<number, number[]>;
  readonly crossings: ReadonlyMap<number, number[]>;
  readonly links: ReadonlyMap<number, number[]>;
}

const memberCache = new WeakMap<Layout, Members>();

// The layout's pedestrian crossings by road.
const zebraCache = new WeakMap<Layout, Map<number, ReturnType<typeof zebras>['list']>>();
function zebrasOf(graph: Network, result: Layout): Map<number, ReturnType<typeof zebras>['list']> {
  let byRoad = zebraCache.get(result);
  if (byRoad === undefined) {
    byRoad = new Map();
    for (const zebra of zebras(graph, result).list) {
      const found = byRoad.get(zebra.road);
      if (found === undefined) byRoad.set(zebra.road, [zebra]);
      else found.push(zebra);
    }
    zebraCache.set(result, byRoad);
  }
  return byRoad;
}

function membersOf(graph: Network, result: Layout): Members {
  const cached = memberCache.get(result);
  if (cached?.graph === graph) return cached;
  const byKey = <T>(list: readonly T[], key: (item: T) => number): Map<number, number[]> => {
    const map = new Map<number, number[]>();
    for (const [i, item] of list.entries()) {
      const k = key(item);
      const found = map.get(k);
      if (found === undefined) map.set(k, [i]);
      else found.push(i);
    }
    return map;
  };
  const members: Members = {
    graph,
    bends: byKey(result.bends, ({ node }) => node),
    transitions: byKey(result.transitions, ({ node }) => node),
    junctions: byKey(result.junctions, ({ node }) => node),
    lanes: byKey(graph.tramLanes, ({ road }) => road),
    crossings: byKey(result.crossings, ({ road }) => road),
    links: byKey(graph.tramLinks, ({ a }) => a.road),
  };
  memberCache.set(result, members);
  return members;
}

// The items of `list` at the positions `map` gives for each of `ids`, in list order.
function picked<T>(list: readonly T[], map: ReadonlyMap<number, number[]>, ids: number[]): T[] {
  return ids
    .flatMap((id) => map.get(id) ?? [])
    .sort((a, b) => a - b)
    .map((i) => required(list[i]));
}

// The number in a key made by `roadKey` or `nodeKey`, or undefined for another kind.
function keyNumber(key: string, kind: 'road:' | 'node:'): number | undefined {
  if (!key.startsWith(kind)) return undefined;
  const n = Number(key.slice(kind.length));
  return Number.isInteger(n) ? n : undefined;
}

// `only` keeps some surfaces, by key: a node drag redraws just the ones the node moves. Given as
// a set, only those keys are looked at, so a few surfaces of a big city draw quickly.
export function draw(
  graph: Network,
  result: Layout,
  layer?: number,
  only?: ((key: string) => boolean) | ReadonlySet<string>,
): Coat[] {
  const keep =
    only === undefined || typeof only === 'function'
      ? only
      : (key: string): boolean => only.has(key);
  const inLayer = (key: string): boolean =>
    (layer === undefined || (result.layers.get(key) ?? 0) === layer) && (keep?.(key) ?? true);
  const onRoad = (road: number): boolean => inLayer(roadKey(road));
  const atNode = ({ node }: { node: number }): boolean => inLayer(nodeKey(node));
  // The roads and nodes drawn, each in order.
  const roadIds: number[] = [];
  let nodeIds: number[] | undefined;
  if (only !== undefined && typeof only !== 'function') {
    nodeIds = [];
    for (const key of only) {
      const road = keyNumber(key, 'road:');
      if (road !== undefined && road < result.streets.length && onRoad(road)) roadIds.push(road);
      const node = keyNumber(key, 'node:');
      if (node !== undefined && inLayer(key)) nodeIds.push(node);
    }
    roadIds.sort((a, b) => a - b);
  } else {
    for (let i = 0; i < result.streets.length; i++) if (onRoad(i)) roadIds.push(i);
  }
  const members = nodeIds === undefined ? undefined : membersOf(graph, result);
  const atNodes = <T extends { node: number }>(
    list: readonly T[],
    pick: (m: Members) => ReadonlyMap<number, number[]>,
  ): T[] =>
    members === undefined || nodeIds === undefined
      ? list.filter(atNode)
      : picked(list, pick(members), nodeIds);
  const onRoads = <T>(
    list: readonly T[],
    pick: (m: Members) => ReadonlyMap<number, number[]>,
    road: (item: T) => number,
  ): T[] =>
    members === undefined
      ? list.filter((item) => onRoad(road(item)))
      : picked(list, pick(members), roadIds);
  const roads = roadIds
    .filter((i) => required(graph.roads[i]).type !== 'rail')
    .map((i) => required(result.streets[i]));
  const bendsHere = atNodes(result.bends, (m) => m.bends);
  const transitionsHere = atNodes(result.transitions, (m) => m.transitions);
  const roadBends = bendsHere.filter((bend) => bend.type !== 'rail');
  const areas = [
    ...roads,
    ...roadBends,
    ...transitionsHere,
    ...atNodes(result.junctions, (m) => m.junctions),
  ];
  const tracks = roadIds
    .filter((i) => required(graph.roads[i]).type === 'rail')
    .map((i) => required(result.streets[i]))
    .concat(bendsHere.filter((bend) => bend.type === 'rail'));
  const lanesHere = onRoads(
    graph.tramLanes,
    (m) => m.lanes,
    ({ road }) => road,
  );
  const crossingsHere = onRoads(
    result.crossings,
    (m) => m.crossings,
    ({ road }) => road,
  );
  if (areas.length === 0 && tracks.length === 0) {
    return [];
  }
  const pavement = areas.map((a) => a.pavement);
  const links = onRoads(
    graph.tramLinks,
    (m) => m.links,
    ({ a }) => a.road,
  ).map((link) => ({
    link,
    geometry: trackConnection(graph, result, link),
  }));
  // Orient the bed from lane to railway so the concrete always starts on the road side.
  const exits = links.flatMap(({ link: { a, b }, geometry: { rows } }) =>
    (a.lane === null) === (b.lane === null) ? [] : [a.lane === null ? reverseTrack(rows) : rows],
  );
  const switches = links.flatMap(({ link: { a, b }, geometry: { rows } }) =>
    a.lane === null && b.lane === null ? [rows] : [],
  );
  const bed = (rows: Station[]): Point[] => sweep(rows, 'rail').pavement;
  const exitBeds = exits.map(bed);
  const switchBeds = switches.map(bed);
  const concrete = exits.map((rows) => bed(tramApron(rows, pavement)));
  const sleepers = (rows: Station[], phase = 0): Stroke => ({
    points: rows.map(({ p }) => p),
    width: 2.45,
    dash: [0.24, 0.41],
    offset: phase % 0.65,
  });
  const laneRows = lanesHere.map((lane) => visibleLaneTrack(graph, result, lane));
  // The planted middle stops before a junction's crossing, so the crossing and the junction
  // mouth behind it are clear asphalt for walkers and turning cars. A tram on it keeps it whole,
  // its rails raised on the planted bed into the junction.
  const reservationRows = (i: number): Station[] => {
    const road = required(graph.roads[i]);
    const rows = required(result.streets[i]).rows;
    if (lanesHere.some((lane) => lane.road === i && isReservationLane(road.type, lane.lane))) {
      return rows;
    }
    let lo = required(rows[0]).s;
    let hi = required(rows.at(-1)).s;
    for (const zebra of zebrasOf(graph, result).get(i) ?? []) {
      if (!zebra.junction) continue;
      if (zebra.node === road.a) lo = Math.max(lo, zebra.s + zebraDepth / 2 + 0.5);
      else if (zebra.node === road.b) hi = Math.min(hi, zebra.s - zebraDepth / 2 - 0.5);
    }
    if (hi - lo < 1) return [];
    const samples = required(result.samples[i]);
    return [
      atDistance(road.curve, samples, lo),
      ...rows.filter((row) => row.s > lo && row.s < hi),
      atDistance(road.curve, samples, hi),
    ];
  };
  const reservation = [
    ...roadIds.flatMap((i) =>
      required(graph.roads[i]).type === 'boulevard' ? [reservationRows(i)] : [],
    ),
    ...roadBends.flatMap((bend) => (bend.type === 'boulevard' ? [bend.rows] : [])),
  ]
    .filter((rows) => rows.length > 1)
    .map((rows) => sweepStrip(rows, -reservationHalf('boulevard'), reservationHalf('boulevard')))
    .concat(transitionsHere.flatMap(reservationNose));
  const onReservation = ({ road, lane }: Pick<TrackPoint, 'road' | 'lane'>): boolean =>
    lane !== null && isReservationLane(required(graph.roads[road]).type, lane);
  const reservationTracks = [
    ...laneRows.filter((_, i) => onReservation(required(lanesHere[i]))),
    ...links.flatMap(({ link, geometry }) =>
      onReservation(link.a) || onReservation(link.b) ? [geometry.rows] : [],
    ),
  ].filter((rows) => rows.length > 1);
  // Railway rails ride on the ballast, tram rails sit flush in the asphalt or on the boulevard.
  const raisedRows = [...tracks.map(({ rows }) => rows), ...switches];
  const streetRows = [
    ...laneRows.filter((_, i) => !onReservation(required(lanesHere[i]))),
    ...links.flatMap(({ link, geometry }) =>
      link.a.lane === null || link.b.lane === null || onReservation(link.a) || onReservation(link.b)
        ? []
        : [geometry.rows],
    ),
  ];
  // Tram track leaving the road for a railway: flush in the road, then up a concrete ramp.
  const exitRows = links.flatMap(({ link, geometry }) =>
    (link.a.lane === null) !== (link.b.lane === null) &&
    !onReservation(link.a) &&
    !onReservation(link.b)
      ? [geometry.rows]
      : [],
  );
  const profiles = (rowsList: Station[][], width: number): Point[][] =>
    rowsList
      .filter((rows) => rows.length > 1)
      .flatMap((rows) =>
        [-0.7175, 0.7175].map((center) => sweepStrip(rows, center - width / 2, center + width / 2)),
      );
  const ballast = tracks.map((track) => track.pavement);
  // Pedestrian crossings on the roads drawn: stripes across the carriageway, kerbs dropped.
  const zebrasHere = roadIds.flatMap((road) =>
    (zebrasOf(graph, result).get(road) ?? []).filter((zebra) => zebra.road === road),
  );
  const zebraBands = zebrasHere.map(zebraBand);
  // Give way lines on the roads drawn, by road.
  const giveWaysHere = new Map<number, ReturnType<typeof giveWays>>();
  if (roadIds.length > 0) {
    const drawn = new Set(roadIds);
    for (const line of giveWays(graph, result)) {
      if (!drawn.has(line.road)) continue;
      giveWaysHere.set(line.road, [...(giveWaysHere.get(line.road) ?? []), line]);
    }
  }
  const teeth = [...giveWaysHere.values()].flat().flatMap((line) => line.paint);
  // Between a junction and its crossing a two-lane road's centre line runs solid, so the
  // approach isn't bare. Wider roads keep their double centre line there anyway.
  const approachLines = roadIds.flatMap((i): Stroke[] => {
    const r = required(graph.roads[i]);
    if (r.type === 'rail' || types[r.type].oneWay || types[r.type].lanes !== 2) return [];
    const rows = required(result.streets[i]).rows;
    const samples = required(result.samples[i]);
    return (zebrasOf(graph, result).get(i) ?? []).flatMap((zebra): Stroke[] => {
      if (!zebra.junction) return [];
      const [lo, hi] =
        zebra.node === r.a
          ? [required(rows[0]).s, zebra.s - zebraDepth / 2 - 0.5]
          : [zebra.s + zebraDepth / 2 + 0.5, required(rows.at(-1)).s];
      if (hi - lo < 1) return [];
      const points = [
        atDistance(r.curve, samples, lo).p,
        ...rows.filter((row) => row.s > lo && row.s < hi).map((row) => row.p),
        atDistance(r.curve, samples, hi).p,
      ];
      return [{ points, width: 0.14, marking: 'M1' }];
    });
  });
  const detailCuts = crossingsHere.length > 0 ? [...ballast, ...exitBeds] : exitBeds;
  const crossingBeds = crossingsHere.length > 0 ? ballast : [];
  const marks: Stroke[] = [
    ...roadIds.flatMap((i) => {
      const road = required(graph.roads[i]);
      return road.type === 'rail'
        ? []
        : markings(
            required(result.streets[i]),
            road.type,
            { curve: road.curve, samples: required(result.samples[i]) },
            // No paint across a crossing.
            (zebrasOf(graph, result).get(i) ?? []).map((zebra) => ({
              from: zebra.s - zebraDepth / 2 - 0.5,
              to: zebra.s + zebraDepth / 2 + 0.5,
            })),
            // Only the centre line runs on between a junction's crossing and the junction, and
            // beside give way teeth.
            (zebrasOf(graph, result).get(i) ?? [])
              .flatMap((zebra) =>
                !zebra.junction
                  ? []
                  : zebra.node === road.a
                    ? [{ from: -Infinity, to: zebra.s }]
                    : zebra.node === road.b
                      ? [{ from: zebra.s, to: Infinity }]
                      : [],
              )
              .concat(
                (giveWaysHere.get(i) ?? []).map(({ from, to }) => ({
                  from: from - 0.6,
                  to: to + 0.6,
                })),
              ),
          );
    }),
    ...roadBends.flatMap((bend, i) =>
      markings(bend, bend.type).map((stroke) => ({ ...stroke, group: `bend:${String(i)}` })),
    ),
    ...transitionsHere.flatMap((transition) =>
      transitionMarkings(transition).map((stroke) => ({
        ...stroke,
        group: `transition:${String(transition.node)}`,
      })),
    ),
    ...approachLines,
    // Swedish M10: 0.5 m stripes 0.5 m apart, as long as the crossing is deep.
    ...zebrasHere.map((zebra): Stroke => ({
      points: zebraLine(zebra),
      width: zebraDepth,
      dash: [0.5, 0.5],
      // A stripe centred on the road.
      offset: (1.25 - (zebra.half % 1)) % 1,
      marking: 'M10',
    })),
  ];
  const coat = (
    id: string,
    color: string,
    fills: Point[][],
    strokes: Stroke[] = [],
    keep?: Point[][],
    cut: Point[][] = [],
    heights: Pick<Coat, 'base' | 'top' | 'ramp'> = {},
  ): Coat => ({
    id,
    color,
    fills,
    strokes,
    ...(keep && { keep }),
    ...(cut.length > 0 && { cut }),
    ...heights,
  });
  const flat = (top: number): { base: number; top: number } => ({ base: top, top });
  const asphalt = areas.map((a) => a.asphalt);
  const sleeperTop = level.ballast + level.sleeper;
  const railTop = sleeperTop + level.rail;
  const islandBed = level.kerb + level.trackBed;
  const islandSleeper = islandBed + level.sleeper;
  // Rails set the height. Where a track runs through the road or sidewalk it sits flush, and away
  // from them it rises to full railway height along two vertical curves of `vertical.radius`. The
  // rise depends only on where a point is, so rails, sleepers, bed and the concrete apron all agree
  // wherever they meet, across segments and junctions.
  const railTracks = [...raisedRows, ...exitRows];
  const road = [...pavement, ...asphalt];
  const flushLines = railTracks.flatMap((rows) => {
    const lines: Point[][] = [[]];
    for (const p of resample(rows, 0.5)) {
      if (road.some((polygon) => inside(p, polygon))) required(lines.at(-1)).push(p);
      else if (required(lines.at(-1)).length > 0) lines.push([]);
    }
    return lines.filter((line) => line.length > 0);
  });
  const rise = 2 * Math.sqrt((railTop - level.asphalt) * vertical.radius);
  const lowered = (base: number, top: number): { ramp: Ramp } => ({
    ramp: { near: flushLines, length: rise, base, top, ease: 'vertical' },
  });
  // Rails set into a surface are grooved: the head is flush and the dark rail body reads as a slot.
  const groove = 0.035;
  const grooves = profiles([...railTracks, ...streetRows], 0.38);
  const rails = (
    id: string,
    rowsList: Station[][],
    body: readonly [number, number],
    head: readonly [number, number],
    ramped = false,
  ): Coat[] => [
    coat(id, '#242523', profiles(rowsList, 0.38), [], undefined, [], {
      base: body[0],
      top: body[1],
      ...(ramped && lowered(0, level.asphalt - groove)),
    }),
    coat(id.replace('rails', 'railheads'), '#e8cdb5', profiles(rowsList, 0.14), [], undefined, [], {
      base: head[0],
      top: head[1],
      ...(ramped && lowered(level.asphalt - groove, level.asphalt)),
    }),
  ];
  // At a level crossing the kerb and sidewalk drop to the road where the track crosses them, and
  // at a pedestrian crossing where people step off.
  const roadCut = crossingBeds.length > 0 ? pavement : [];
  const crossingRamp = (base: number, top: number): Ramp => ({
    from: pavement,
    within: [...ballast, ...zebraBands],
    length: 3,
    base,
    top,
  });
  const exitCut = [...concrete, ...asphalt];
  // Raised roads stand on a deck, and the deck on piers once there is room underneath.
  const lift = elevation(graph, result, layer);
  const decks = lift.raised
    ? [...areas.map((a) => a.pavement), ...tracks.map((t) => t.pavement)].filter((polygon) =>
        polygon.some((q) => lift.at(q) - lift.ground(q) > 0.5),
      )
    : [];
  return [
    coat('deck', '#7b8187', decks, [], undefined, [], { base: -deckDepth, top: 0 }),
    coat('piers', '#6c7278', piers(graph, result, roadIds), [], undefined, [], {
      base: -1000,
      top: -deckDepth,
    }),
    coat('bed', '#534c47', [...ballast, ...switchBeds], [], undefined, roadCut, {
      top: level.ballast,
      ...lowered(0, level.asphalt),
    }),
    coat('exit-bed', '#534c47', exitBeds, [], undefined, exitCut, {
      top: level.ballast,
      ...lowered(0, level.asphalt),
    }),
    coat(
      'sleepers',
      '#9c8068',
      [],
      tracks.map(({ rows, phase, reverse }) => sleepers(reverse ? rows.toReversed() : rows, phase)),
      undefined,
      roadCut,
      { base: level.ballast, top: sleeperTop, ...lowered(level.asphalt, level.asphalt) },
    ),
    coat(
      'switch-sleepers',
      '#9c8068',
      [],
      switches.map((rows) => sleepers(rows)),
      switchBeds,
      [...ballast, ...roadCut],
      { base: level.ballast, top: sleeperTop, ...lowered(level.asphalt, level.asphalt) },
    ),
    // Where a connector converges onto railway, keep only the railway's sleeper pattern.
    coat(
      'connector-sleepers',
      '#9c8068',
      [],
      exits.map((rows) => sleepers(rows)),
      exitBeds,
      [...ballast, ...exitCut],
      { base: level.ballast, top: sleeperTop, ...lowered(level.asphalt, level.asphalt) },
    ),
    // The apron is slab track: it carries the rails at sleeper height, rising with them.
    coat('concrete', '#9c9b95', concrete, [], undefined, [...asphalt, ...grooves], {
      top: sleeperTop,
      ...lowered(0, level.asphalt),
    }),
    coat('pavement', '#596c76', pavement, [], undefined, [...exitBeds, ...asphalt, ...grooves], {
      top: level.kerb,
      ramp: crossingRamp(0, level.asphalt),
    }),
    coat('asphalt', '#303e4b', asphalt, [], undefined, grooves, { top: level.asphalt }),
    coat('reservation', '#4b5c45', reservation, [], undefined, crossingBeds, { top: level.kerb }),
    coat(
      'reservation-track-bed',
      '#534c47',
      reservationTracks.map((rows) => sweepStrip(rows, -1.4, 1.4)),
      [],
      reservation,
      crossingBeds,
      { base: level.kerb, top: islandBed },
    ),
    coat(
      'reservation-sleepers',
      '#9c8068',
      [],
      reservationTracks.map((rows) => sleepers(rows)),
      reservation,
      crossingBeds,
      { base: islandBed, top: islandSleeper },
    ),
    coat(
      'kerbs',
      '#a4b9bf',
      [],
      areas.flatMap((a) => a.kerbs.map((points) => ({ points, width: 0.25 }))),
      undefined,
      detailCuts,
      { top: level.kerb + 0.02, ramp: crossingRamp(0, level.asphalt + 0.005) },
    ),
    coat(
      'markings',
      '#e6edf0',
      teeth,
      marks,
      undefined,
      [...detailCuts, ...grooves],
      flat(level.asphalt),
    ),
    ...rails('rails', railTracks, [sleeperTop, railTop], [railTop, railTop], true),
    ...rails(
      'reservation-rails',
      reservationTracks,
      [islandSleeper, islandSleeper + level.rail],
      [islandSleeper + level.rail, islandSleeper + level.rail],
    ),
    ...rails(
      'street-rails',
      streetRows,
      [0, level.asphalt - groove],
      [level.asphalt - groove, level.asphalt],
    ),
  ].filter(({ fills, strokes }) => fills.length > 0 || strokes.length > 0);
}
