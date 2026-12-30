import { describe, expect, test } from 'vitest';
import type { AssetBuild } from './kit/build.ts';
import { triangleCount } from './kit/build.ts';
import type { AssetGenerator } from './registry.ts';
import { detailsOf, GENERATORS } from './registry.ts';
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
  // In front of every building near the camera, and only there.
  frontage: 1200,
  'frontage-full': 2500,
  bus: 2000,
  tram: 5000,
  // With the interior seen through open doors.
  'bus-high': 3000,
  'tram-high': 6000,
  // Drawn thousands of times: a few hundred at most, and far less far away.
  car: 300,
  'car-high': 1500,
  'car-low': 60,
  'car-lowest': 40,
  // The city's far buildings: the main masses only.
  'tenement-lowest': 100,
  'midrise-lowest': 150,
  'tower-lowest': 250,
  'house-lowest': 60,
  'shed-lowest': 150,
  stop: 1000,
  lamp: 1500,
  // Hundreds per park and thousands citywide, merged into the building tiles.
  tree: 700,
  'tree-medium': 130,
  'tree-low': 25,
  'tree-lowest': 9,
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
  car: [1.3, 2.1],
  stop: [2.5, 3.5],
  lamp: [4, 12],
  // A park's trees, the registry's sample setting.
  tree: [5.5, 14.5],
  // From the skirt under the paving to the top of a garden tree.
  frontage: [0.5, 10],
};

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

/**
 * Every generator at every detail level, named `car-low` for a level that
 * isn't the default and plain `car` for the default.
 */
const LEVELS = GENERATORS.flatMap((g) =>
  detailsOf(g).map((detail) => {
    const name = detail === undefined || detail === g.detail ? g.name : `${g.name}-${detail}`;
    const generate = (seed: number) => g.generate(seed, detail === undefined ? {} : { detail });
    return [name, generate, g] as const;
  }),
);

describe.each(LEVELS)('%s', (name, generate, generator: AssetGenerator) => {
  test('same seed, same asset; different seeds differ', () => {
    const hashes = SEEDS.map((seed) => hashBuild(generate(seed)));
    expect(SEEDS.map((seed) => hashBuild(generate(seed)))).toEqual(hashes);
    expect(new Set(hashes).size).toBeGreaterThan(SEEDS.length * 0.9);
  });

  test('stays within its triangle budget and height range', () => {
    const [low, high] = HEIGHT[generator.name] ?? [0, 0];
    for (const seed of SEEDS) {
      const build = generate(seed);
      expect(triangleCount(build)).toBeLessThan(BUDGET[name] ?? BUDGET[generator.name] ?? 0);
      expect(height(build)).toBeGreaterThan(low);
      expect(height(build)).toBeLessThan(high);
    }
  });

  test('has no NaN vertices', () => {
    for (const seed of SEEDS) {
      for (const mesh of generate(seed).parts.values()) {
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
        expect(mesh.normals.every(Number.isFinite)).toBe(true);
      }
    }
  });
});

test('detail levels take over further and further away', () => {
  for (const g of GENERATORS.filter((generator) => generator.detailFrom !== undefined)) {
    const from = g.detailFrom ?? [];
    expect(from).toHaveLength(g.details?.length ?? 0);
    expect(from.every((d, i) => i === 0 || d > (from[i - 1] ?? 0))).toBe(true);
  }
});

test('each level has fewer triangles than the one nearer, on average', () => {
  for (const g of GENERATORS.filter((generator) => generator.details !== undefined)) {
    const means = detailsOf(g).map(
      (detail) =>
        SEEDS.reduce(
          (sum, seed) =>
            sum + triangleCount(g.generate(seed, detail === undefined ? {} : { detail })),
          0,
        ) / SEEDS.length,
    );
    for (let i = 1; i < means.length; i++) {
      expect(means[i], `${g.name} level ${String(i)}`).toBeLessThan(means[i - 1] ?? 0);
    }
  }
});

test('generator output is pinned, so an accidental change shows up', () => {
  const pinned = Object.fromEntries(
    LEVELS.map(([name, generate]) => [name, hashBuild(generate(1))]),
  );
  expect(pinned).toMatchSnapshot();
});
