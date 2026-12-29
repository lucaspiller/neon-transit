import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { layout } from './geometry.ts';
import type { Problem } from './geometry.ts';
import { point } from './math.ts';
import { addRoad } from './network.ts';
import type { Network, RoadType } from './network.ts';

const busy = (graph: Network): Problem[] => {
  const problems: Problem[] = [];
  layout(graph, { problems });
  return problems.filter(({ message }) => message.startsWith('Too many roads'));
};

/** A junction at the origin with the given roads leaving it, evenly spaced around it. */
const star = (types: RoadType[]): Network =>
  types.reduce((graph, type, i) => {
    const a = (2 * Math.PI * i) / types.length;
    const at = { p: point(0, 0), ...(i === 0 ? {} : { node: 0 }) };
    return addRoad(graph, at, { p: point(200 * Math.cos(a), 200 * Math.sin(a)) }, type);
  }, empty);

describe('roads at one junction', () => {
  it('lets five roads meet', () => {
    expect(busy(star(Array<RoadType>(5).fill('street')))).toHaveLength(0);
  });

  it('refuses a sixth, naming the junction', () => {
    const problems = busy(star(Array<RoadType>(6).fill('street')));
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toBe(
      'Too many roads at one junction: at most 5 may meet (now 6).',
    );
    expect(problems[0]?.nodes).toEqual([0]);
    expect(problems[0]?.roads).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('leaves railways out of the count', () => {
    expect(busy(star(Array<RoadType>(6).fill('rail')))).toHaveLength(0);
  });
});
