import { describe, expect, it } from 'vitest';
import { example } from './demo.ts';
import { checkEdits, checkQuiet, random, randomEdit } from './edits.testing.ts';
import { layout } from './geometry.ts';
import { KEEP, layoutMemo, memoSize } from './memo.ts';
import type { Network } from './network.ts';

describe('a layout kept in a memo', () => {
  it('matches one made from scratch after each random edit of the example', () => {
    for (const seed of [1, 2, 3, 4]) {
      expect(checkEdits(example(), 40, seed)).toBe(40);
    }
  });

  it('keeps no more than the last few layouts used, however long it is edited', () => {
    const rand = random(9);
    const memo = layoutMemo();
    let graph = example();
    const recent: Network[] = [];
    for (let step = 0; step < 300; step++) {
      try {
        graph = randomEdit(graph, rand);
      } catch {
        continue;
      }
      recent.push(graph);
      if (recent.length > KEEP) recent.shift();
      try {
        layout(graph, { problems: [], memo });
      } catch {
        continue;
      }
      const roads = recent.reduce((n, g) => n + g.roads.length, 0);
      const nodes = recent.reduce((n, g) => n + g.nodes.length, 0);
      const size = memoSize(memo);
      expect(size.shapes).toBeLessThanOrEqual(roads);
      expect(size.streets).toBeLessThanOrEqual(roads);
      expect(size.plans).toBeLessThanOrEqual(nodes);
      expect(size.nodes).toBeLessThanOrEqual(nodes);
      expect(size.surfaces).toBeLessThanOrEqual(graph.roads.length + graph.nodes.length);
      expect(size.spacing).toBeLessThanOrEqual(9 * roads + 64);
    }
  });
});

describe('a quiet layout', () => {
  it('matches one that finds its problems, after each random edit of the example', () => {
    for (const seed of [1, 2, 3, 4]) {
      expect(checkQuiet(example(), 40, seed)).toBe(40);
    }
  });
});
