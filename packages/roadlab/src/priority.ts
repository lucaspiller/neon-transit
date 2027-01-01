import { PortableMath } from './portable-math.ts';
import type { Layout } from './geometry.ts';
import { cross, dot, frame, mul, required } from './math.ts';
import type { Point } from './math.ts';
import { carriageHalf, carries, types } from './network.ts';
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

//
// Some junctions should get traffic lights instead (see `signalReason`). Their priority road
// still stands for when the lights are off, and `phase` groups the approaches that would get
// green together: the priority road first, then the straightest pairs of what's left.

export type Rule = 'major' | 'equal';
export interface ArmPriority {
  road: number;
  start: boolean;
  heading: Point; // Outward from the node.
  major: boolean;
  phase: number; // Arms with the same phase run together under traffic lights.
}
export type SignalReason = 'big roads' | 'crossing a big road' | 'five arms' | 'tram';
export interface JunctionPriority {
  node: number;
  rule: Rule;
  arms: ArmPriority[];
  // Set when the junction should have traffic lights, with the rule that put them there.
  signals?: SignalReason;
  // With lights, a fixed plan: green seconds per phase (by phase number) and the whole cycle.
  timing?: Timing;
}
export interface Timing {
  cycle: number;
  greens: number[];
}

// How much a road outranks another. Parking streets and one-way roads sit in the middle.
const rank: Record<RoadType, number> = {
  rail: -1,
  path: -1,
  slip: 0,
  lane: 0,
  street: 1,
  oldStreet: 1,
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
  Math.PI - Math.abs(PortableMath.atan2(cross(a, b), dot(a, b)));

// Roads of this rank or above are big: 4 lanes or wider.
const big = 2;
// Traffic lights closer than this along the road queue into each other: keep the busier one.
const signalSpacing = 60;
// Queues for lights this close to a level crossing would stand on the rails.
const railClearance = 30;

const cache = new WeakMap<Layout, { graph: Network; found: JunctionPriority[] }>();

/** Every junction's priority road and lights. Kept per layout: read it, don't change it. */
export function priorities(graph: Network, layout: Layout): JunctionPriority[] {
  const cached = cache.get(layout);
  if (cached?.graph === graph) return cached.found;
  const found = layout.junctions.flatMap((junction): JunctionPriority[] => {
    const arms = junction.arms.flatMap(({ road, start }) => {
      const r = required(graph.roads[road]);
      if (!carries(r.type)) return [];
      const heading = mul(frame(r.curve, start ? 0 : 1).dir, start ? 1 : -1);
      return [{ road, start, heading, rank: rank[r.type] }];
    });
    if (arms.length < 3) return [];
    const pick = choose(arms);
    const phase = phases(arms, pick);
    const signals = signalReason(graph, layout, junction.node, arms);
    return [
      {
        node: junction.node,
        rule: pick === undefined ? 'equal' : 'major',
        arms: arms.map(({ road, start, heading }, i) => ({
          road,
          start,
          heading,
          major: pick?.includes(i) ?? false,
          phase: required(phase[i]),
        })),
        ...(signals !== undefined && { signals }),
      },
    ];
  });
  spaceSignals(graph, layout, found);
  for (const j of found) if (j.signals !== undefined) j.timing = timing(graph, j.arms);
  cache.set(layout, { graph, found });
  return found;
}

/**
 * Why a junction should have traffic lights, judged from its own roads; `spaceSignals` then
 * thins out the ones too close together.
 * - Rail: never with a level crossing close by on an approach.
 * - Big roads: three or more big arms, so two big roads cross or meet. Nobody can wait for a gap
 *   across that much traffic.
 * - Crossing a big road: a crossroads where a two-way street or bigger crosses a big road, and
 *   has to get over all of it. A T stays give way: turning in and out is easy.
 * - Five arms: too many approaches for anyone to follow the give way rules.
 * - Tram: a tram link runs through the junction and needs its own phase.
 * Lanes, slip roads and one-way feeders never count as the road crossing, so they stay give way.
 */
export function signalReason(
  graph: Network,
  layout: Layout,
  node: number,
  arms: { road: number; rank: number }[],
): SignalReason | undefined {
  const at = required(graph.nodes[node]);
  const roads = new Set(arms.map((arm) => arm.road));
  const nearRail = layout.crossings.some(
    ({ road, p }) => roads.has(road) && Math.hypot(p.x - at.x, p.y - at.y) < railClearance,
  );
  if (nearRail) return undefined;
  const bigArms = arms.filter((arm) => arm.rank >= big).length;
  if (bigArms >= 3) return 'big roads';
  const crosser = arms.some(
    (arm) => arm.rank >= 1 && arm.rank < big && !types[required(graph.roads[arm.road]).type].oneWay,
  );
  if (arms.length >= 4 && bigArms >= 2 && crosser) return 'crossing a big road';
  if (arms.length >= 5) return 'five arms';
  const tram = graph.tramLinks.some(({ a, b }) => {
    const end = ({ road, t }: { road: number; t: number }): number | undefined => {
      const r = graph.roads[road];
      return r === undefined ? undefined : t < 0.5 ? r.a : r.b;
    };
    return a.road !== b.road && end(a) === node && end(b) === node;
  });
  return tram ? 'tram' : undefined;
}

// Drops the lights of a junction that has a busier signalled junction within `signalSpacing`
// along the road, walking on through bends. Busier: more road on its arms.
function spaceSignals(graph: Network, layout: Layout, found: JunctionPriority[]): void {
  const weight = (j: JunctionPriority): number =>
    j.arms.reduce((sum, arm) => sum + rank[required(graph.roads[arm.road]).type] + 1, 0);
  const byNode = new Map(found.map((j) => [j.node, j]));
  const roadsAt = graph.nodes.map((): number[] => []);
  graph.roads.forEach((road, id) => {
    if (!carries(road.type)) return;
    roadsAt[road.a]?.push(id);
    roadsAt[road.b]?.push(id);
  });
  const lengthOf = (road: number): number => required(layout.samples[road]).at(-1)?.s ?? 0;
  // The junctions within reach of a node along its roads.
  const near = (from: number): number[] => {
    const hits: number[] = [];
    for (const first of roadsAt[from] ?? []) {
      let [node, road, gone] = [from, first, 0];
      for (;;) {
        const r = required(graph.roads[road]);
        gone += lengthOf(road);
        node = r.a === node ? r.b : r.a;
        if (gone >= signalSpacing || node === from) break;
        const next = roadsAt[node] ?? [];
        if (next.length !== 2) {
          hits.push(node);
          break;
        }
        road = required(next[0] === road ? next[1] : next[0]);
      }
    }
    return hits;
  };
  const kept = new Set<number>();
  const ranked = found
    .filter((j) => j.signals !== undefined)
    .sort((x, y) => weight(y) - weight(x) || x.node - y.node);
  for (const j of ranked) {
    if (near(j.node).some((other) => kept.has(other) && byNode.get(other)?.signals !== undefined)) {
      delete j.signals;
    } else {
      kept.add(j.node);
    }
  }
}

/**
 * Groups the arms that would get green together: the priority pair (else the straightest pair)
 * first, then the straightest pairs of the rest, then any arm left on its own.
 */
export function phases(arms: { heading: Point }[], pick: [number, number] | undefined): number[] {
  const phase = arms.map(() => -1);
  let next = 0;
  if (pick !== undefined) {
    for (const k of pick) phase[k] = next;
    next++;
  }
  for (;;) {
    let best: { i: number; j: number; bend: number } | undefined;
    for (let i = 0; i < arms.length; i++) {
      for (let j = i + 1; j < arms.length; j++) {
        if (phase[i] !== -1 || phase[j] !== -1) continue;
        const bend = bendOf(required(arms[i]).heading, required(arms[j]).heading);
        if (bend <= throughBend && (best === undefined || bend < best.bend)) best = { i, j, bend };
      }
    }
    if (best === undefined) break;
    phase[best.i] = phase[best.j] = next++;
  }
  return phase.map((p) => (p === -1 ? next++ : p));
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

// Fixed-time plans by Webster's formula, from demand guessed by road type until the simulation can
// count it: cars per hour on each incoming lane at peak.
const demand: Record<RoadType, number> = {
  rail: 0,
  path: 0,
  lane: 80,
  slip: 200,
  street: 250,
  oldStreet: 250,
  oneWay: 300,
  avenue: 450,
  sixLane: 600,
  boulevard: 600,
};
// Cars per hour a queue drains from one lane on green.
const saturation = 1800;
// Seconds of amber, then of red all round, at the end of each phase's green. Together they are
// the time lost at each change of phase (with the slow start folded in).
export const AMBER = 3;
export const ALL_RED = 1;
const lostPerPhase = AMBER + ALL_RED;
const [shortestCycle, longestCycle] = [40, 120];
const shortestGreen = 7;
// Pedestrians cross an arm while a phase that doesn't serve it runs, at this pace in m/s.
const walkingSpeed = 1.2;

/** Seconds a walker takes to cross a road of `type`, kerb to kerb. */
export function crossingSeconds(type: RoadType): number {
  return (2 * carriageHalf(type)) / walkingSpeed;
}

/**
 * Webster's fixed-time plan. A phase's load is its busiest lane's demand over the saturation
 * flow; the cycle is (1.5 L + 5) / (1 - Y) for lost time L and total load Y, clamped, and the
 * green is shared out by load. Then every arm's crossing gets time to walk over during one of
 * the phases that stop its traffic.
 */
export function timing(
  graph: Network,
  arms: { road: number; start: boolean; phase: number }[],
): Timing {
  const count = Math.max(...arms.map((arm) => arm.phase)) + 1;
  const loads = Array.from({ length: count }, () => 0);
  for (const { road, start, phase } of arms) {
    const type = required(graph.roads[road]).type;
    // A one-way road leaving the junction brings no traffic.
    if (types[type].oneWay && start) continue;
    loads[phase] = Math.max(required(loads[phase]), demand[type] / saturation);
  }
  const lost = lostPerPhase * count;
  const total = loads.reduce((sum, load) => sum + load, 0);
  const ideal = total >= 0.95 ? longestCycle : (1.5 * lost + 5) / (1 - total);
  const cycle = Math.min(longestCycle, Math.max(shortestCycle, ideal));
  const share = cycle - lost;
  const greens = loads.map((load) =>
    Math.max(shortestGreen, total > 0 ? (share * load) / total : share / count),
  );
  for (const { road, phase } of arms) {
    const walk = crossingSeconds(required(graph.roads[road]).type);
    const others = greens.map((g, p) => (p === phase ? -1 : g));
    const longest = others.indexOf(Math.max(...others));
    if (longest >= 0 && required(greens[longest]) < walk) greens[longest] = walk;
  }
  const rounded = greens.map((g) => Math.ceil(g));
  return { cycle: rounded.reduce((sum, g) => sum + g, lost), greens: rounded };
}
