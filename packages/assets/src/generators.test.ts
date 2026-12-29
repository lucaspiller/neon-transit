import { describe, expect, test } from 'vitest';
import type { AssetBuild } from './kit/build.ts';
import { triangleCount } from './kit/build.ts';
import { GENERATORS } from './registry.ts';
import { boundsOf, hashBuild } from './summary.ts';

function height(build: AssetBuild): number {
  return boundsOf(build).max[2];
}

/** Triangle ceilings: well above today's worst seed, low enough to catch a runaway loop. */
const BUDGET: Record<string, number> = {
  tenement: 2000,
  midrise: 3000,
  tower: 3000,
  house: 1000,
  shed: 2000,
  bus: 2000,
  tram: 5000,
  // Drawn thousands of times: keep it a few boxes.
  car: 300,
  stop: 1000,
  lamp: 1500,
};

/** Overall heights in metres, from the style bible's archetypes. */
const HEIGHT: Record<string, [number, number]> = {
  tenement: [14, 36],
  midrise: [16, 45],
  tower: [50, 230],
  house: [4, 15],
  shed: [7, 40],
  bus: [3, 3.6],
  tram: [3.4, 4],
  car: [1.3, 1.6],
  stop: [2.5, 3.5],
  lamp: [4, 12],
};

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

describe.each(GENERATORS.map((g) => [g.name, g] as const))('%s', (name, generator) => {
  test('same seed, same asset; different seeds differ', () => {
    const hashes = SEEDS.map((seed) => hashBuild(generator.generate(seed)));
    expect(SEEDS.map((seed) => hashBuild(generator.generate(seed)))).toEqual(hashes);
    expect(new Set(hashes).size).toBeGreaterThan(SEEDS.length * 0.9);
  });

  test('stays within its triangle budget and height range', () => {
    const [low, high] = HEIGHT[name] ?? [0, 0];
    for (const seed of SEEDS) {
      const build = generator.generate(seed);
      expect(triangleCount(build)).toBeLessThan(BUDGET[name] ?? 0);
      expect(height(build)).toBeGreaterThan(low);
      expect(height(build)).toBeLessThan(high);
    }
  });

  test('has no NaN vertices', () => {
    for (const seed of SEEDS) {
      for (const mesh of generator.generate(seed).parts.values()) {
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
        expect(mesh.normals.every(Number.isFinite)).toBe(true);
      }
    }
  });
});

test('generator output is pinned, so an accidental change shows up', () => {
  const pinned = Object.fromEntries(GENERATORS.map((g) => [g.name, hashBuild(g.generate(1))]));
  expect(pinned).toMatchSnapshot();
});
