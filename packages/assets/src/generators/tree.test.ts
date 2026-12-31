import { describe, expect, test } from 'vitest';
import type { AssetBuild } from '../kit/build.ts';
import { triangleCount } from '../kit/build.ts';
import { atDetail, DETAILS } from '../kit/detail.ts';
import { Random } from '../random.ts';
import { boundsOf, hashBuild } from '../summary.ts';
import type { TreeSpec } from './tree.ts';
import {
  pickTree,
  tree,
  TREE_LIMITS,
  TREE_REACH,
  TREE_SETTINGS,
  TREE_SPECIES,
  treeSize,
} from './tree.ts';

/** Triangles per tree at each level: parks plant up to 200 a hectare and the city thousands. */
const BUDGET = { full: 700, medium: 130, low: 24, lowest: 8 } as const;

/** Furthest any vertex lies from the trunk's axis. */
function reachOf(build: AssetBuild): number {
  let most = 0;
  for (const mesh of build.parts.values()) {
    for (let i = 0; i < mesh.positions.length; i += 3) {
      most = Math.max(most, Math.hypot(mesh.positions[i] ?? 0, mesh.positions[i + 1] ?? 0));
    }
  }
  return most;
}

/** 12 trees of every species, across the settings' heights. */
const SPECS: TreeSpec[] = TREE_SPECIES.flatMap((species) =>
  Array.from({ length: 12 }, (_, i) => ({ species, height: 5 + i, seed: 1000 + i * 7919 })),
);

describe('tree', () => {
  test.each(DETAILS)('%s stays within its triangle budget', (detail) => {
    for (const spec of SPECS) {
      const n = triangleCount(atDetail(detail, () => tree(spec)));
      expect(n, `${spec.species} ${String(spec.seed)}`).toBeLessThanOrEqual(BUDGET[detail]);
      expect(n).toBeGreaterThan(0);
    }
  });

  test('every level keeps the height and the crown width', () => {
    for (const spec of SPECS) {
      const size = treeSize(spec);
      for (const detail of DETAILS) {
        const build = atDetail(detail, () => tree(spec));
        const { min, max } = boundsOf(build);
        const label = `${spec.species} ${String(spec.seed)} ${detail}`;
        expect(max[2], label).toBeGreaterThan(spec.height * 0.93);
        expect(max[2], label).toBeLessThanOrEqual(spec.height + 0.01);
        expect(min[2], label).toBeCloseTo(-0.4, 1);
        const reach = reachOf(build);
        expect(reach, label).toBeGreaterThan(size.crownRadius * 0.8);
        expect(reach, label).toBeLessThanOrEqual(size.crownRadius * TREE_REACH + 0.01);
      }
    }
  });

  test('a spec is the same tree whatever was built before it, at any level', () => {
    const spec = SPECS[17] ?? { species: 'oak', height: 9, seed: 3 };
    const first = DETAILS.map((d) => hashBuild(atDetail(d, () => tree(spec))));
    tree(SPECS[3] ?? spec);
    const again = [...DETAILS].reverse().map((d) => hashBuild(atDetail(d, () => tree(spec))));
    expect(again.reverse()).toEqual(first);
  });

  test('leaves face outward at every level: they enclose a positive volume', () => {
    for (const spec of SPECS) {
      for (const detail of DETAILS) {
        const leaves = atDetail(detail, () => tree(spec)).parts.get('roof');
        const p = leaves?.positions ?? [];
        let volume = 0;
        for (let i = 0; i < p.length; i += 9) {
          const [ax, ay, az, bx, by, bz, cx, cy, cz] = p.slice(i, i + 9);
          volume +=
            ((ax ?? 0) * ((by ?? 0) * (cz ?? 0) - (bz ?? 0) * (cy ?? 0)) -
              (ay ?? 0) * ((bx ?? 0) * (cz ?? 0) - (bz ?? 0) * (cx ?? 0)) +
              (az ?? 0) * ((bx ?? 0) * (cy ?? 0) - (by ?? 0) * (cx ?? 0))) /
            6;
        }
        expect(volume, `${spec.species} ${detail}`).toBeGreaterThan(0);
      }
    }
  });

  test('species look different from each other', () => {
    const hashes = TREE_SPECIES.map((species) => hashBuild(tree({ species, height: 10, seed: 5 })));
    expect(new Set(hashes).size).toBe(TREE_SPECIES.length);
  });

  test('builds no lights and no NaN', () => {
    for (const spec of SPECS) {
      const build = tree(spec);
      expect(build.lights).toHaveLength(0);
      for (const mesh of build.parts.values()) {
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
        expect(mesh.normals.every(Number.isFinite)).toBe(true);
      }
    }
  });
});

describe('pickTree', () => {
  test.each(TREE_SETTINGS)('%s stays within its limits and is reproducible', (setting) => {
    const a = new Random(42);
    const b = new Random(42);
    const { maxHeight, maxCrownRadius } = TREE_LIMITS[setting];
    for (let i = 0; i < 300; i++) {
      const spec = pickTree(a, setting);
      expect(pickTree(b, setting)).toEqual(spec);
      expect(spec.height).toBeLessThanOrEqual(maxHeight);
      expect(treeSize(spec).crownRadius).toBeLessThanOrEqual(maxCrownRadius);
    }
  });

  test('draws the same count of numbers whatever it picks', () => {
    const random = new Random(7);
    for (let i = 0; i < 50; i++) {
      pickTree(random, 'wild');
    }
    const reference = new Random(7);
    for (let i = 0; i < 150; i++) {
      reference.float();
    }
    expect(random.float()).toBe(reference.float());
  });

  test('wild ground is mostly conifers and birch, streets mostly broadleaves', () => {
    const share = (setting: (typeof TREE_SETTINGS)[number], kinds: string[]): number => {
      const random = new Random(3);
      let hits = 0;
      for (let i = 0; i < 1000; i++) {
        hits += kinds.includes(pickTree(random, setting).species) ? 1 : 0;
      }
      return hits / 1000;
    };
    expect(share('wild', ['pine', 'spruce', 'birch'])).toBeGreaterThan(0.75);
    expect(share('street', ['pine', 'spruce'])).toBe(0);
  });

  test('winter: a bare crown is branches and twigs, a thin one fewer lobes, same height', () => {
    for (const species of ['birch', 'linden', 'maple', 'oak'] as const) {
      for (let i = 0; i < 6; i++) {
        const summer: TreeSpec = { species, height: 6 + i, seed: 77 + i * 131 };
        const full = tree(summer);
        const thin = tree({ ...summer, foliage: 0.45 });
        const bare = tree({ ...summer, foliage: 0 });
        const label = `${species} ${String(i)}`;
        expect(bare.parts.get('roof'), label).toBeUndefined();
        expect(triangleCount(bare), label).toBeLessThanOrEqual(BUDGET.full);
        expect(triangleCount(bare), label).toBeGreaterThan(triangleCount(full) * 0.4);
        const leaves = (b: AssetBuild): number => b.parts.get('roof')?.triangleCount ?? 0;
        expect(leaves(thin), label).toBeLessThan(leaves(full));
        expect(leaves(thin), label).toBeGreaterThan(0);
        for (const b of [thin, bare]) {
          expect(boundsOf(b).max[2], label).toBeLessThanOrEqual(summer.height + 0.01);
          expect(reachOf(b), label).toBeLessThanOrEqual(treeSize(summer).crownRadius * TREE_REACH);
        }
      }
    }
  });

  test('a winter tree is as bare or thin at every level as it is up close', () => {
    for (const species of ['birch', 'linden', 'maple', 'oak'] as const) {
      for (let i = 0; i < 4; i++) {
        const summer: TreeSpec = { species, height: 6 + i * 2, seed: 311 + i * 97 };
        for (const detail of ['full', 'medium', 'low', 'lowest'] as const) {
          const label = `${species} ${String(i)} ${detail}`;
          const at = (foliage: number): AssetBuild =>
            atDetail(detail, () => tree({ ...summer, foliage }));
          const leaves = (b: AssetBuild): number => b.parts.get('roof')?.triangleCount ?? 0;
          const width = (b: AssetBuild): number => {
            const roof = b.parts.get('roof');
            let r = 0;
            for (let v = 0; roof !== undefined && v < roof.positions.length; v += 3) {
              r = Math.max(r, Math.hypot(roof.positions[v] ?? 0, roof.positions[v + 1] ?? 0));
            }
            return r;
          };
          // Bare: no leaves at any level, but still a trunk to see.
          expect(leaves(at(0)), label).toBe(0);
          expect(at(0).parts.get('stone')?.triangleCount ?? 0, label).toBeGreaterThan(0);
          // Thin: a smaller crown than in leaf, never none.
          expect(leaves(at(0.45)), label).toBeGreaterThan(0);
          expect(leaves(at(0.45)), label).toBeLessThanOrEqual(leaves(at(1)));
          if (detail === 'low' || detail === 'lowest') {
            expect(width(at(0.45)), label).toBeLessThan(width(at(1)));
          }
        }
      }
    }
  });

  test('a crown is no brighter far off than up close', () => {
    const brightness = (spec: TreeSpec, detail: string): number => {
      const colors = atDetail(detail, () => tree(spec)).parts.get('roof')?.colors ?? [];
      let sum = 0;
      for (let i = 0; i + 2 < colors.length; i += 3) {
        sum +=
          0.2126 * (colors[i] ?? 0) + 0.7152 * (colors[i + 1] ?? 0) + 0.0722 * (colors[i + 2] ?? 0);
      }
      return sum / Math.max(1, colors.length / 3);
    };
    for (const species of TREE_SPECIES) {
      for (let i = 0; i < 4; i++) {
        const spec: TreeSpec = { species, height: 9, seed: 500 + i * 211 };
        const near = brightness(spec, 'full');
        for (const detail of ['low', 'lowest']) {
          expect(brightness(spec, detail), `${species} ${String(i)} ${detail}`).toBeLessThan(
            near * 1.4,
          );
        }
      }
    }
  });

  test('conifers keep their needles in winter', () => {
    for (const species of ['pine', 'spruce'] as const) {
      const spec: TreeSpec = { species, height: 10, seed: 5 };
      expect(hashBuild(tree({ ...spec, foliage: 0 }))).toBe(hashBuild(tree(spec)));
    }
  });
});
