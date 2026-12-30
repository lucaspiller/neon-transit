import { describe, expect, it } from 'vitest';
import { example } from './demo.ts';
import { checkEdits } from './edits.testing.ts';

describe('a layout kept in a memo', () => {
  it('matches one made from scratch after each random edit of the example', () => {
    for (const seed of [1, 2, 3, 4]) {
      expect(checkEdits(example(), 40, seed)).toBe(40);
    }
  });
});
