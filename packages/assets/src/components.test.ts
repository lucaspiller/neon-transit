import { expect, test } from 'vitest';
import { billboard, tame } from './components.ts';
import { Random } from './random.ts';

const looks = (c: readonly number[]): number =>
  0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);

test('tame leaves dim colours alone and tones down the ones that look bright', () => {
  const red = [1, 0.1, 0.1] as const;
  expect(tame(red)).toEqual(red);
  const green = [0.2, 1, 0.3] as const;
  const toned = tame(green);
  expect(looks(toned)).toBeLessThan(looks(green));
  expect(looks(toned)).toBeGreaterThan(0.3);
  // Same hue: every channel scaled alike.
  expect(toned[0] / toned[1]).toBeCloseTo(green[0] / green[1]);
});

test('billboards show both poster art and wordmarks, each with its light', () => {
  const designs = new Set<number>();
  for (let seed = 1; seed <= 40; seed++) {
    const build = billboard(new Random(seed), 8, 4, [1, 0.2, 0.8]);
    expect(build.lights.length).toBe(1);
    const facade = build.parts.get('sign')?.facade ?? [];
    for (let i = 1; i < facade.length; i += 4) {
      designs.add(facade[i] ?? 0);
    }
  }
  expect(designs.has(4)).toBe(true);
  expect([1, 2, 3].some((d) => designs.has(d))).toBe(true);
});
