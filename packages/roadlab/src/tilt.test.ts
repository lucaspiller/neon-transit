import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { elevation, heightOn, surfaces } from './elevation.ts';
import { layout } from './geometry.ts';
import type { Problem } from './geometry.ts';
import { point, required } from './math.ts';
import type { Point } from './math.ts';
import { addRoad, nodeLevel } from './network.ts';
import type { Network } from './network.ts';
import type { Terrain } from './terrain.ts';

// Ground that climbs `grade` per metre eastward.
const slope = (grade: number): Terrain => {
  const spacing = 5;
  const cols = 201;
  return {
    x0: -500,
    y0: -500,
    spacing,
    cols,
    rows: cols,
    heights: Array.from(
      { length: cols * cols },
      (_, k) => 50 + grade * ((k % cols) * spacing - 500),
    ),
  };
};

// A crossroads at the origin: one street east to west, one north to south.
const crossroads = (terrain: Terrain): Network => {
  let graph = addRoad({ ...empty, terrain }, { p: point(-120, 0) }, { p: point(120, 0) }, 'street');
  graph = addRoad(
    graph,
    { p: point(0, -120) },
    { p: point(0, 0), edge: { road: 0, t: 0.5 } },
    'street',
  );
  const centre = graph.nodes.findIndex((p) => Math.hypot(p.x, p.y) < 1);
  return addRoad(graph, { p: point(0, 120) }, { p: point(0, 0), node: centre }, 'street');
};

const centreOf = (graph: Network): number => graph.nodes.findIndex((p) => Math.hypot(p.x, p.y) < 1);

describe('junctions on slopes', () => {
  it('tilt with the ground and meet every street without a step', () => {
    const graph = crossroads(slope(0.05));
    const result = layout(graph);
    const node = centreOf(graph);
    const { list, lines } = surfaces(graph, result);
    const pad = required(
      list.find((s) => s.key === `node:${String(node)}` && s.rows === undefined),
    );
    expect(pad.flat).toBe(false);
    // Level at its node, lower to the west and higher to the east, like the ground.
    expect(heightOn(pad, point(0, 0))).toBeCloseTo(nodeLevel(graph, node));
    expect(heightOn(pad, point(8, 0)) - heightOn(pad, point(-8, 0))).toBeGreaterThan(0.5);
    // Each street meets it where it leaves, all the way across.
    result.streets.forEach((street, road) => {
      const { a, b } = required(graph.roads[road]);
      for (const [end, row] of [
        [a, required(street.rows[0])],
        [b, required(street.rows.at(-1))],
      ] as const) {
        if (end !== node) continue;
        const h = required(lines[road]).at(row.s);
        for (const across of [-6, 0, 6]) {
          const p: Point = { x: row.p.x - row.dir.y * across, y: row.p.y + row.dir.x * across };
          expect(Math.abs(heightOn(pad, p) - h)).toBeLessThan(0.02);
        }
      }
    });
    expect(elevation(graph, result).sloped.length).toBeGreaterThan(0);
  });

  it('stay level on flat ground and when raised', () => {
    const flat = crossroads(slope(0));
    const { list } = surfaces(flat, layout(flat));
    expect(list.filter((s) => s.rows === undefined).every((s) => s.flat)).toBe(true);
    const tilted = crossroads(slope(0.05));
    const node = centreOf(tilted);
    const raised: Network = {
      ...tilted,
      nodes: tilted.nodes.map((p, i) => (i === node ? { ...p, h: 6 } : p)),
    };
    const pad = required(
      surfaces(raised, layout(raised)).list.find((s) => s.key === `node:${String(node)}`),
    );
    expect(pad.flat).toBe(true);
    expect(heightOn(pad, point(8, 0))).toBeCloseTo(nodeLevel(raised, node));
  });

  it('report a street too steep to climb from one junction to the next', () => {
    // Two crossroads 60 m apart on ground climbing 45%: the street between can't make it.
    const terrain = slope(0.45);
    let graph = crossroads(terrain);
    graph = addRoad(
      graph,
      { p: point(60, -120) },
      { p: point(60, 0), edge: { road: 0, t: 0.75 } },
      'street',
    );
    const east = graph.nodes.findIndex((p) => Math.hypot(p.x - 60, p.y) < 1);
    graph = addRoad(graph, { p: point(60, 120) }, { p: point(60, 0), node: east }, 'street');
    const problems: Problem[] = [];
    const result = layout(graph, { problems });
    expect(problems.some((p) => p.message.startsWith('Too steep between junctions'))).toBe(true);
    // Its line still meets both junctions.
    const { list, lines } = surfaces(graph, result);
    const link = result.streets.findIndex((s, road) => {
      const { a, b } = required(graph.roads[road]);
      return (
        s.fromJunction && s.toJunction && [a, b].includes(east) && [a, b].includes(centreOf(graph))
      );
    });
    const street = required(result.streets[link]);
    const line = required(lines[link]);
    const { a, b } = required(graph.roads[link]);
    for (const [node, row] of [
      [a, required(street.rows[0])],
      [b, required(street.rows.at(-1))],
    ] as const) {
      const pad = required(list.find((s) => s.key === `node:${String(node)}`));
      expect(Math.abs(heightOn(pad, row.p) - line.at(row.s))).toBeLessThan(0.02);
    }
  });
});
