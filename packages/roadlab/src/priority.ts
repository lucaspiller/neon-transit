import type { Layout } from './geometry.ts';
import { cross, dot, frame, mul, required } from './math.ts';
import type { Point } from './math.ts';
import type { Network, RoadType } from './network.ts';

// Who gives way at a junction. One road runs through as the priority road (a diamond on its
// approaches) and the others give way to it (a give way triangle). Same for every lane of an
// approach. The rules, in order:
//
// 1. The two arms of the biggest road class win, even if they meet at a bend: two big roads
//    crossing at 90° beside a small street keep priority over it.
// 2. Among roads of the same class, the straightest pair runs through: the top of a T keeps
//    priority over its stem.
// 3. When two through pairs tie (a plain crossroads of equal streets), nobody gets priority and
//    the junction falls back to the right-hand rule.

export type Rule = 'major' | 'equal';
export interface ArmPriority {
  road: number;
  start: boolean;
  heading: Point; // Outward from the node.
  major: boolean;
}
export interface JunctionPriority {
  node: number;
  rule: Rule;
  arms: ArmPriority[];
}

// How much a road outranks another. Parking streets and one-way roads sit in the middle.
const rank: Record<RoadType, number> = {
  rail: -1,
  slip: 0,
  lane: 0,
  street: 1,
  oneWay: 1,
  avenue: 2,
  sixLane: 3,
  boulevard: 3,
};

// A pair counts as running straight through when it bends this little from a straight line.
const throughBend = (40 * Math.PI) / 180;
// Two through pairs closer than this in straightness tie.
const tieBend = (12 * Math.PI) / 180;
// A pair of big roads can turn the corner, but not fold back on itself.
const tightest = (50 * Math.PI) / 180;

// The angle a pair of outward headings bends away from running straight: 0 is a straight line.
const bendOf = (a: Point, b: Point): number =>
  Math.PI - Math.abs(Math.atan2(cross(a, b), dot(a, b)));

export function priorities(graph: Network, layout: Layout): JunctionPriority[] {
  return layout.junctions.flatMap((junction): JunctionPriority[] => {
    const arms = junction.arms.flatMap(({ road, start }) => {
      const r = required(graph.roads[road]);
      if (r.type === 'rail') return [];
      const heading = mul(frame(r.curve, start ? 0 : 1).dir, start ? 1 : -1);
      return [{ road, start, heading, rank: rank[r.type] }];
    });
    if (arms.length < 3) return [];
    const pick = choose(arms);
    return [
      {
        node: junction.node,
        rule: pick === undefined ? 'equal' : 'major',
        arms: arms.map(({ road, start, heading }, i) => ({
          road,
          start,
          heading,
          major: pick?.includes(i) ?? false,
        })),
      },
    ];
  });
}

/** The two arms that make up the priority road, or none when the right-hand rule applies. */
export function choose(arms: { heading: Point; rank: number }[]): [number, number] | undefined {
  const pairs: { pair: [number, number]; low: number; high: number; bend: number }[] = [];
  for (let i = 0; i < arms.length; i++) {
    for (let j = i + 1; j < arms.length; j++) {
      const [a, b] = [required(arms[i]), required(arms[j])];
      pairs.push({
        pair: [i, j],
        low: Math.min(a.rank, b.rank),
        high: Math.max(a.rank, b.rank),
        bend: bendOf(a.heading, b.heading),
      });
    }
  }
  const outranks = (p: (typeof pairs)[number]): boolean =>
    arms.every((arm, k) => p.pair.includes(k) || arm.rank < p.low);
  // Rule 1: a pair that outranks every other arm wins wherever it turns.
  const dominant = pairs.find((p) => outranks(p) && p.bend <= Math.PI - tightest);
  if (dominant !== undefined) return dominant.pair;
  // Rule 2: else the straight pairs, best road class first, then the straightest.
  const through = pairs
    .filter((p) => p.bend <= throughBend)
    .sort((x, y) => y.low - x.low || y.high - x.high || x.bend - y.bend);
  const best = through[0];
  if (best === undefined) return undefined;
  // Rule 3: an equally good pair over the other arms means no road stands out.
  const rival = through.find(
    (p) =>
      p !== best &&
      p.low === best.low &&
      p.high === best.high &&
      p.bend - best.bend < tieBend &&
      !p.pair.some((k) => best.pair.includes(k)),
  );
  return rival === undefined ? best.pair : undefined;
}
