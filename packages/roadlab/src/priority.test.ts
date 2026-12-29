import { describe, expect, it } from 'vitest';
import { example } from './demo.ts';
import { layout } from './geometry.ts';
import { point } from './math.ts';
import { addRoad, type Network, type RoadType } from './network.ts';
import { choose, priorities } from './priority.ts';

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
