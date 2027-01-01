import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { layout } from './geometry.ts';
import type { Problem } from './geometry.ts';
import { point } from './math.ts';
import { addRoad } from './network.ts';
import type { Network, RoadType } from './network.ts';

const p = (x: number, y: number) => ({ p: point(x, y) });

const tooClose = (graph: Network): Problem[] => {
  const problems: Problem[] = [];
  layout(graph, { problems });
  return problems.filter(({ message }) => message.startsWith('Roads too close'));
};

/** Two straight roads side by side, `apart` metres between their centrelines. */
const pair = (type: RoadType, apart: number): Network =>
  addRoad(addRoad(empty, p(0, 0), p(200, 0), type), p(0, apart), p(200, apart), type);

/** A junction at the origin: a straight road, and a third arm `angle` degrees off it. */
const wedge = (type: RoadType, angle: number): Network => {
  const r = (angle * Math.PI) / 180;
  const one = addRoad(empty, p(0, 0), p(150, 0), type);
  const two = addRoad(one, { ...p(0, 0), node: 0 }, p(-150, 0), type);
  return addRoad(two, { ...p(0, 0), node: 0 }, p(150 * Math.cos(r), 150 * Math.sin(r)), type);
};

describe('room between roads', () => {
  it('keeps a row of buildings between streets that do not meet', () => {
    // Pavements reach 7.8 m from a street's centreline, and 5 m must be left between them.
    expect(tooClose(pair('street', 18))).toHaveLength(1);
    expect(tooClose(pair('street', 18))[0]?.roads).toEqual([0, 1]);
    expect(tooClose(pair('street', 22))).toHaveLength(0);
  });

  it('wants more room beside wider roads', () => {
    // A six lane road reaches 14 m and wants 9 m beside it: 37 m between centrelines.
    expect(tooClose(pair('street', 30))).toHaveLength(0);
    expect(tooClose(pair('sixLane', 30))).toHaveLength(1);
    expect(tooClose(pair('sixLane', 35))).toHaveLength(1);
    expect(tooClose(pair('sixLane', 38))).toHaveLength(0);
  });

  it('opens the arms of a junction', () => {
    const narrow = tooClose(wedge('street', 20));
    expect(narrow).toHaveLength(1);
    expect(narrow[0]?.message).toMatch(/open the angle/);
    expect(narrow[0]?.nodes).toEqual([0]);
    expect(narrow[0]?.roads).toEqual([0, 2]);
    expect(tooClose(wedge('street', 30))).toHaveLength(0);
    // The angle is the same whatever the width: the distance from the junction scales with it.
    expect(tooClose(wedge('sixLane', 30))).toHaveLength(0);
    expect(tooClose(wedge('sixLane', 20))).toHaveLength(1);
  });
});
