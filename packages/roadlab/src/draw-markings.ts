import type { Street, Transition } from './geometry.ts';
import { straightLaneRanks } from './lanes.ts';
import { add, atDistance, frame, mul, offset, required } from './math.ts';
import type { Curve, Point, Station } from './math.ts';
import { carriageHalf, laneOffset, laneWidth, reservationHalf, types } from './network.ts';
import type { RoadType } from './network.ts';
import type { Stroke } from './draw.ts';
import { runsOutside } from './draw.ts';

export function markings(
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

export const ease = (t: number): number => t * t * (3 - 2 * t);

export const blend = (from: number, to: number, t: number): number => from + (to - from) * ease(t);

export const noseEnd = 0.5;

export function reservationNose(transition: Transition): Point[][] {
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

export function transitionMarkings(transition: Transition): Stroke[] {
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
