import type { AssetBuild, Detail, Vec2 } from '@neon-transit/assets';
import { polygon } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { beforeAll, describe, expect, it } from 'vitest';
import { parkSites } from '../park-sites.ts';
import { buildPark } from './build.ts';
import { edgeDistance, terrainSurface } from './ground.ts';
import type { ParkPlan } from './plan.ts';
import { planPark } from './plan.ts';
import type { ParkSite, ParkStyle } from './site.ts';

const DETAILS: readonly Detail[] = ['full', 'medium', 'low', 'lowest'];

/**
 * Triangles per hectare each level may use. Far levels (where most of the
 * city is) are tight; near ones only ever cover a tile or two. Squares are
 * small and furnished edge to edge, so they get more up close. A site under
 * a quarter hectare is counted as a quarter. Up close the ground follows the
 * terrain mesh's 3 m grid (about 2200 per hectare), so medium has room for it.
 */
const BUDGET: Readonly<Record<'square' | 'planted', Readonly<Record<Detail, number>>>> = {
  square: { full: 80_000, medium: 30_000, low: 5000, lowest: 1500 },
  planted: { full: 50_000, medium: 17_000, low: 5000, lowest: 1500 },
};

function triangles(build: AssetBuild): number {
  let n = 0;
  for (const mesh of build.parts.values()) {
    n += mesh.triangleCount;
  }
  return n;
}

/** How far each vertex of `build` (of the given materials) lies outside the ring, at worst. */
function spill(ring: readonly Vec2[], build: AssetBuild, materials?: readonly string[]): number {
  let worst = 0;
  for (const [name, mesh] of build.parts) {
    if (materials !== undefined && !materials.includes(name)) {
      continue;
    }
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] ?? 0;
      const y = p[i + 1] ?? 0;
      if (!polygon.contains(ring, x, y)) {
        worst = Math.max(worst, edgeDistance(ring, x, y));
      }
    }
  }
  return worst;
}

/** An L-shaped park on a hillside, 120 m by 100 m less a corner. */
function lSite(seed: number, kind: ParkSite['kind'] = 'park'): ParkSite {
  return {
    block: 7,
    kind,
    seed,
    ring: [
      [1000, 2000],
      [1120, 2000],
      [1120, 2045],
      [1055, 2045],
      [1055, 2100],
      [1000, 2100],
    ],
    heightAt: (x, y) => 20 + (x - 1000) * 0.05 + Math.sin(y / 30) * 1.5,
  };
}

/** A small paved square, flat, no gates given. */
function squareSite(seed: number): ParkSite {
  return {
    block: 3,
    kind: 'square',
    seed,
    ring: [
      [0, 0],
      [52, 4],
      [48, 46],
      [3, 40],
    ],
    heightAt: () => 4,
  };
}

function checkPlan(plan: ParkPlan): void {
  const ring = plan.ring;
  for (const t of plan.trees) {
    expect(polygon.contains(ring, t.x, t.y)).toBe(true);
    // The whole crown over the park's own ground.
    expect(edgeDistance(ring, t.x, t.y)).toBeGreaterThanOrEqual(t.crown - 1e-6);
  }
  for (const s of [...plan.benches, ...plan.lamps, ...plan.kiosks, ...plan.racks, ...plan.people]) {
    expect(polygon.contains(ring, s.x, s.y)).toBe(true);
  }
  for (const path of plan.paths) {
    for (const [x, y] of path.line) {
      expect(polygon.contains(ring, x, y) || edgeDistance(ring, x, y) < 0.05).toBe(true);
    }
  }
}

describe('a generated park', () => {
  it('keeps everything on its own ground, round the corner of an L', () => {
    for (const seed of [1, 2, 3]) {
      const plan = planPark(lSite(seed));
      expect(plan.trees.length).toBeGreaterThan(20);
      expect(plan.paths.length).toBeGreaterThan(0);
      checkPlan(plan);
      for (const detail of DETAILS) {
        const build = buildPark(plan, detail);
        // Ground and paths: on the ring, to the centimetre.
        expect(spill(plan.ring, build, ['stone', 'paving'])).toBeLessThan(0.05);
        // Everything, crowns and lamps included: nothing reaches the pavement.
        expect(spill(plan.ring, build)).toBeLessThan(0.5);
      }
    }
  });

  it('lies on the hill, a few centimetres over it', () => {
    // A wood's floor is the only ground a park draws: grass is the terrain's own (lawn-mask.ts).
    const site: ParkSite = {
      ...lSite(4),
      heightAt: (x, y) => 20 + (x - 1000) * 0.3 + Math.sin(y / 30) * 1.5,
    };
    const plan = planPark(site);
    expect(plan.style).toBe('wooded');
    for (const detail of DETAILS) {
      const ground = buildPark(plan, detail).parts.get('stone');
      expect(ground).toBeDefined();
      const p = ground?.positions ?? [];
      const n = ground?.normals ?? [];
      let checked = 0;
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i] ?? 0;
        const y = p[i + 1] ?? 0;
        const z = p[i + 2] ?? 0;
        const lift = z - site.heightAt(x, y);
        // The floor's vertices: facing up, near the ground (trunks share the material).
        if ((n[i + 2] ?? 0) > 0.95 && Math.abs(lift) < 1) {
          expect(lift).toBeGreaterThan(0);
          expect(lift).toBeLessThan(0.5);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(50);
    }
  });

  it('lies over every triangle of a faceted terrain mesh, not just its corners', () => {
    // A bumpy hill sampled bilinearly on a 3 m grid, as the earthworked ground is.
    const grid = { x0: 998.5, y0: 0, spacing: 3, steps: [1, 2, 4, 8] };
    const bumps = (x: number, y: number): number =>
      20 + Math.sin(x / 7) * 1.4 + Math.cos(y / 5) * 1.1 + Math.sin((x + y) / 4) * 0.6;
    const bilinear = (x: number, y: number): number => {
      const gx = (x - grid.x0) / grid.spacing;
      const gy = (y - grid.y0) / grid.spacing;
      const i = Math.floor(gx);
      const j = Math.floor(gy);
      const fx = gx - i;
      const fy = gy - j;
      const at = (a: number, b: number): number =>
        bumps(grid.x0 + a * grid.spacing, grid.y0 + b * grid.spacing);
      const s = at(i, j) * (1 - fx) + at(i + 1, j) * fx;
      const n = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
      return s * (1 - fy) + n * fy;
    };
    const plan = planPark({ ...lSite(12), heightAt: bilinear, terrain: grid });
    const mesh = terrainSurface(bilinear, grid, [0]);
    for (const detail of ['full', 'medium'] as const) {
      const p = buildPark(plan, detail).parts.get(plan.style === 'square' ? 'paving' : 'stone');
      const n = p?.normals ?? [];
      const pos = p?.positions ?? [];
      let worst = Infinity;
      // Every lawn triangle's middle, against the mesh drawn there.
      for (let i = 0; i < pos.length; i += 9) {
        if ((n[i + 2] ?? 0) < 0.5) {
          continue;
        }
        const x = ((pos[i] ?? 0) + (pos[i + 3] ?? 0) + (pos[i + 6] ?? 0)) / 3;
        const y = ((pos[i + 1] ?? 0) + (pos[i + 4] ?? 0) + (pos[i + 7] ?? 0)) / 3;
        const z = ((pos[i + 2] ?? 0) + (pos[i + 5] ?? 0) + (pos[i + 8] ?? 0)) / 3;
        if (Math.abs(z - mesh(x, y)) < 1) {
          worst = Math.min(worst, z - mesh(x, y));
        }
      }
      expect(worst).toBeGreaterThan(0.03);
    }
  });

  it('is the same park every time for its seed, and another for another seed', () => {
    const strip = (plan: ParkPlan): string => JSON.stringify({ ...plan, heightAt: undefined });
    expect(strip(planPark(lSite(9)))).toBe(strip(planPark(lSite(9))));
    expect(triangles(buildPark(planPark(lSite(9)), 'full'))).toBe(
      triangles(buildPark(planPark(lSite(9)), 'full')),
    );
    const a = planPark(lSite(9));
    const b = planPark(lSite(10));
    expect(strip(a)).not.toBe(strip(b));
    const near = a.trees.filter((t) => b.trees.some((u) => Math.hypot(u.x - t.x, u.y - t.y) < 0.5));
    expect(near.length).toBeLessThan(a.trees.length * 0.6);
  });

  it('keeps its silhouette and lights at every level', () => {
    const plan = planPark(lSite(5));
    const builds = DETAILS.map((d) => buildPark(plan, d));
    const tops = builds.map((b) => {
      const p = b.parts.get('roof')?.positions ?? [];
      let top = -Infinity;
      for (let i = 2; i < p.length; i += 3) {
        top = Math.max(top, p[i] ?? 0);
      }
      return top;
    });
    for (const top of tops) {
      expect(Math.abs(top - (tops[0] ?? 0))).toBeLessThan(1.5);
    }
    for (const b of builds) {
      expect(b.lights).toEqual(builds[0]?.lights);
    }
    expect(builds[0]?.lights.length).toBeGreaterThan(0);
    const counts = builds.map(triangles);
    for (let i = 1; i < counts.length; i++) {
      expect(counts[i]).toBeLessThan(counts[i - 1] ?? 0);
    }
  });

  it('paves a square, rims it with trees and furnishes it', () => {
    const plan = planPark(squareSite(11));
    expect(plan.style).toBe('square');
    expect(plan.trees.length).toBeGreaterThan(8);
    expect(plan.benches.length + plan.lamps.length).toBeGreaterThan(4);
    expect(plan.people.length).toBeGreaterThan(0);
    checkPlan(plan);
    const build = buildPark(plan, 'full');
    expect(build.parts.get('paving')?.triangleCount).toBeGreaterThan(0);
    expect(spill(plan.ring, build)).toBeLessThan(0.5);
  });

  it('leaves a steep block wooded', () => {
    const site: ParkSite = { ...lSite(6), heightAt: (x) => x * 0.3 };
    const plan = planPark(site);
    expect(plan.style).toBe('wooded');
    expect(plan.paths.length).toBeLessThanOrEqual(1);
    expect(plan.trees.length).toBeGreaterThan(planPark(lSite(6)).trees.length);
  });
});

describe('the parks of seed 42', () => {
  let sites: readonly ParkSite[] = [];
  let plans: ParkPlan[] = [];
  beforeAll(() => {
    sites = parkSites(testCity(42));
    plans = sites.map(planPark);
  }, 60_000);

  it('has every style', () => {
    const styles = new Set<ParkStyle>(plans.map((p) => p.style));
    expect([...styles].sort()).toEqual(['green', 'park', 'square', 'wooded']);
  });

  it('keeps every park on its ground and in budget at every level', () => {
    for (const plan of plans) {
      checkPlan(plan);
      const hectares = Math.max(0.25, plan.area / 10_000);
      const budget = BUDGET[plan.style === 'square' ? 'square' : 'planted'];
      for (const detail of DETAILS) {
        const build = buildPark(plan, detail);
        expect(
          spill(plan.ring, build, ['stone', 'paving']),
          `park ${String(plan.block)} ${detail}`,
        ).toBeLessThan(0.05);
        expect(spill(plan.ring, build), `park ${String(plan.block)} ${detail}`).toBeLessThan(0.5);
        expect(triangles(build) / hectares, `park ${String(plan.block)} ${detail}`).toBeLessThan(
          budget[detail],
        );
      }
    }
  }, 120_000);

  it('plans quickly', () => {
    // Re-planned on ground already measured, so this times the layout alone.
    // Loose: other test files share the machine.
    const start = performance.now();
    for (const site of sites) {
      planPark(site);
    }
    expect((performance.now() - start) / sites.length).toBeLessThan(150);
  });
});
