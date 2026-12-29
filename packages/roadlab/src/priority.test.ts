import { describe, expect, it } from 'vitest';
import { example } from './demo.ts';
import { drawPriorities } from './draw.ts';
import { giveWays } from './giveway.ts';
import { layout } from './geometry.ts';
import { atDistance, point, required } from './math.ts';
import { addRoad, type Network, type RoadType } from './network.ts';
import { choose, phases, priorities, timing } from './priority.ts';
import { zebras } from './zebras.ts';

const east = { heading: point(1, 0) };
const west = { heading: point(-1, 0) };
const north = { heading: point(0, 1) };
const south = { heading: point(0, -1) };

describe('choose', () => {
  it('runs the top of a T through and stops the stem', () => {
    expect(
      choose([
        { ...east, rank: 1 },
        { ...north, rank: 1 },
        { ...west, rank: 1 },
      ]),
    ).toEqual([0, 2]);
  });

  it('leaves a crossroads of equal streets to the right-hand rule', () => {
    const arms = [east, north, west, south].map((a) => ({ ...a, rank: 1 }));
    expect(choose(arms)).toBeUndefined();
  });

  it('gives the bigger road priority at a crossroads', () => {
    const arms = [east, north, west, south].map((a, i) => ({ ...a, rank: i % 2 === 0 ? 1 : 2 }));
    expect(choose(arms)).toEqual([1, 3]);
  });

  it('lets two big roads keep priority round a corner', () => {
    expect(
      choose([
        { ...east, rank: 3 },
        { ...north, rank: 3 },
        { ...west, rank: 0 },
      ]),
    ).toEqual([0, 1]);
  });

  it('prefers the straight pair among three big arms', () => {
    const arms = [
      { ...east, rank: 2 },
      { ...north, rank: 2 },
      { heading: point(-1, 0.1), rank: 2 },
      { ...south, rank: 0 },
    ];
    expect(choose(arms)).toEqual([0, 2]);
  });

  it('runs an avenue through over a street that keeps straight on', () => {
    const arms = [
      { ...east, rank: 2 },
      { ...north, rank: 1 },
      { ...west, rank: 2 },
      { ...south, rank: 1 },
    ];
    expect(choose(arms)).toEqual([0, 2]);
  });
});

describe('priorities', () => {
  it('gives the example junction to the avenue', () => {
    const graph = example();
    const result = priorities(graph, layout(graph));
    const hub = result.find((j) => j.arms.length >= 3);
    expect(hub?.rule).toBe('major');
    const majors = hub?.arms.filter((a) => a.major).map((a) => graph.roads[a.road]?.type);
    expect(majors).toEqual(['avenue', 'avenue']);
  });

  it('marks a crossroads of equal streets', () => {
    const cross = (type: RoadType): Network => {
      const a = addRoad(
        { nodes: [], roads: [], tramLanes: [], tramLinks: [] },
        { p: point(-60, 0) },
        { p: point(60, 0) },
        type,
      );
      const hub = { p: point(0, 0), edge: { road: 0, t: 0.5 } };
      const b = addRoad(a, hub, { p: point(0, 60) }, type);
      return addRoad(
        b,
        { p: point(0, 0), node: b.nodes.findIndex((n) => n.x === 0 && n.y === 0) },
        { p: point(0, -60) },
        type,
      );
    };
    const graph = cross('street');
    expect(priorities(graph, layout(graph)).map((j) => j.rule)).toEqual(['equal']);
  });
});

const none: Network = { nodes: [], roads: [], tramLanes: [], tramLinks: [] };
const hubAt = (g: Network, x: number): number => g.nodes.findIndex((n) => n.x === x && n.y === 0);
// An east-west main road with a road crossing it at each of `xs`, from y = -60 to 60.
function crossings(main: RoadType, side: RoadType, xs: number[], tee = false): Network {
  let g = addRoad(none, { p: point(-200, 0) }, { p: point(200, 0) }, main);
  for (const x of xs) {
    const road = g.roads.findIndex(
      (r) =>
        r.type === main &&
        Math.min(r.curve[0].x, r.curve[3].x) < x &&
        Math.max(r.curve[0].x, r.curve[3].x) > x,
    );
    const r = g.roads[road];
    if (r === undefined) throw new Error('no main road there');
    const t = (x - r.curve[0].x) / (r.curve[3].x - r.curve[0].x);
    g = addRoad(g, { p: point(x, 0), edge: { road, t } }, { p: point(x, 60) }, side);
    if (!tee) g = addRoad(g, { p: point(x, 0), node: hubAt(g, x) }, { p: point(x, -60) }, side);
  }
  return g;
}
const signalsOf = (g: Network): (string | undefined)[] =>
  priorities(g, layout(g))
    .sort((a, b) => (g.nodes[a.node]?.x ?? 0) - (g.nodes[b.node]?.x ?? 0))
    .map((j) => j.signals);

describe('traffic lights', () => {
  it('go where two big roads cross', () => {
    expect(signalsOf(crossings('avenue', 'avenue', [0]))).toEqual(['big roads']);
  });

  it('go where a street crosses a big road', () => {
    expect(signalsOf(crossings('avenue', 'street', [0]))).toEqual(['crossing a big road']);
  });

  it('stay off a T, a lane crossing and two streets', () => {
    expect(signalsOf(crossings('avenue', 'street', [0], true))).toEqual([undefined]);
    expect(signalsOf(crossings('avenue', 'lane', [0]))).toEqual([undefined]);
    expect(signalsOf(crossings('street', 'street', [0]))).toEqual([undefined]);
  });

  it('keep only the busier of two junctions close together', () => {
    // 40 m apart: one set of lights. 140 m apart: both.
    expect(signalsOf(crossings('avenue', 'street', [0, 40]))).toEqual([
      'crossing a big road',
      undefined,
    ]);
    expect(signalsOf(crossings('avenue', 'street', [-70, 70]))).toEqual([
      'crossing a big road',
      'crossing a big road',
    ]);
  });

  it('stay off a junction beside a level crossing', () => {
    const g = crossings('avenue', 'avenue', [0]);
    const rail = addRoad(g, { p: point(20, -30) }, { p: point(20, 30) }, 'rail');
    expect(signalsOf(rail)).toEqual([undefined]);
  });
});

describe('phases', () => {
  it('runs each straight pair of a crossroads together', () => {
    expect(phases([east, north, west, south], [0, 2])).toEqual([0, 1, 0, 1]);
    expect(phases([east, north, west, south], undefined)).toEqual([0, 1, 0, 1]);
  });

  it('gives the stem of a T its own phase', () => {
    expect(phases([east, north, west], [0, 2])).toEqual([0, 1, 0]);
  });
});

describe('timing', () => {
  // Only the road types matter to the plan.
  const roads = (...list: RoadType[]): Network =>
    ({
      ...none,
      roads: list.map((type) => ({ a: 0, b: 1, curve: [], type })),
    }) as unknown as Network;
  const arm = (road: number, phase: number) => ({ road, start: false, phase });

  it('gives the big road the longer green, and its crossing time to walk', () => {
    // Loads 0.25 and 0.14: the green splits by load, then the minor phase stretches to 11.7 s so
    // people can walk the 14 m across the avenue.
    const plan = timing(roads('avenue', 'street'), [arm(0, 0), arm(1, 1), arm(0, 0), arm(1, 1)]);
    expect(plan).toEqual({ cycle: 41, greens: [21, 12] });
  });

  it('runs a longer cycle for busier roads', () => {
    expect(timing(roads('sixLane'), [arm(0, 0), arm(0, 1), arm(0, 0), arm(0, 1)])).toEqual({
      cycle: 52,
      greens: [22, 22],
    });
  });

  it('caps the cycle when demand is past what the junction can take', () => {
    const plan = timing(roads('sixLane'), [arm(0, 0), arm(0, 1), arm(0, 2)]);
    expect(plan).toEqual({ cycle: 120, greens: [36, 36, 36] });
  });

  it('counts no traffic from a one-way road leaving the junction', () => {
    const plan = timing(roads('avenue', 'oneWay'), [arm(0, 0), { road: 1, start: true, phase: 1 }]);
    expect(plan.greens[1]).toBe(12);
  });
});

describe('signs', () => {
  it("stand on the kerb to the driver's right: traffic keeps right", () => {
    // The example's lane runs north from the junction at (0, 0) to (0, 55). Drivers coming in head
    // to -y, and their right is +x, the side the lane links put their incoming lane on.
    const graph = example();
    const stem = graph.roads.findIndex((r) => r.type === 'lane' && r.curve[3].y === 55);
    const sign = drawPriorities(graph, layout(graph), 1).find(
      (mark) => mark.data?.['road'] === String(stem),
    );
    expect(sign?.data?.['priority']).toBe('yield');
    const xs = sign?.kind === 'area' ? sign.polygon.map((p) => p.x) : [];
    expect(Math.min(...xs)).toBeGreaterThan(0);
  });
});

describe('give way lines', () => {
  const graph = example();
  const result = layout(graph);
  const lines = giveWays(graph, result);
  const stem = graph.roads.findIndex((r) => r.type === 'lane' && r.curve[3].y === 55);

  it('stand at the mouth of the yielding approach, before its crossing', () => {
    // The stem starts at the junction (0, 0); traffic toward it drives b to a, way -1.
    const toward = lines.filter((l) => l.road === stem && l.way === -1);
    expect(toward.length).toBe(2);
    const [mouth, crossing] = toward.sort((a, b) => a.from - b.from);
    expect(required(crossing).from - required(mouth).to).toBeGreaterThan(5);
  });

  it("come before every crossing from both sides, teeth on the driver's right", () => {
    const across = lines.filter((l) => l.road === stem && l.way === 1);
    expect(across.length).toBe(1);
    for (const line of lines) {
      const r = required(graph.roads[line.road]);
      const { p, dir } = atDistance(
        r.curve,
        required(result.samples[line.road]),
        (line.from + line.to) / 2,
      );
      const right = { x: -dir.y * line.way, y: dir.x * line.way };
      const side = line.paint.flat().map((q) => (q.x - p.x) * right.x + (q.y - p.y) * right.y);
      const oneWay = r.type === 'oneWay' || r.type === 'slip';
      if (!oneWay) expect(Math.min(...side)).toBeGreaterThan(-0.01);
    }
  });
});

describe('stop lines', () => {
  it('stand before the crossing on each approach to traffic lights, with no teeth there', () => {
    const graph = crossings('avenue', 'avenue', [0]);
    const result = layout(graph);
    const hub = required(priorities(graph, result)[0]).node;
    const here = giveWays(graph, result).filter((l) => l.node === hub);
    expect(here.map((l) => l.kind)).toEqual(['stop', 'stop', 'stop', 'stop']);
    const zebraAt = new Map(zebras(graph, result).list.map((z) => [z.road, z.s]));
    for (const line of here) {
      const r = required(graph.roads[line.road]);
      // Toward the hub, and on the far side of the crossing from it.
      expect(line.way).toBe(r.b === hub ? 1 : -1);
      const s = required(zebraAt.get(line.road));
      expect(line.way === 1 ? line.to < s : line.from > s).toBe(true);
    }
  });
});
