import type { Detail } from '@neon-transit/assets';
import { triangleCount } from '@neon-transit/assets';
import { describe, expect, it } from 'vitest';
import { buildStreetThings } from './furniture.ts';
import type { StreetThing, StreetThingKind } from './types.ts';
import { STREET_THING_KINDS } from './types.ts';

const DETAILS: readonly Detail[] = ['full', 'medium', 'low', 'lowest'];

/** Most triangles one thing of a kind may use, per level: a rough guide, not a target. */
const BUDGET: Readonly<Record<StreetThingKind, readonly number[]>> = {
  cafeTable: [300, 150, 0, 0],
  parasol: [100, 50, 20, 0],
  aBoard: [80, 30, 0, 0],
  planter: [120, 60, 30, 0],
  tub: [150, 80, 0, 0],
  bin: [100, 40, 0, 0],
  bollard: [80, 40, 0, 0],
  column: [300, 120, 40, 0],
  bench: [80, 40, 0, 0],
  bikeRack: [800, 0, 0, 0],
};

function thing(kind: StreetThingKind, seed: number, size = 0): StreetThing {
  return { kind, x: 100, y: -40, z: 0.15, turn: 0.7, seed, size, lot: -1 };
}

/** The most triangles any of 24 seeds of a kind builds at a level. */
function worst(kind: StreetThingKind, detail: Detail, size = 0): number {
  let most = 0;
  for (let seed = 1; seed <= 24; seed++) {
    most = Math.max(most, triangleCount(buildStreetThings([thing(kind, seed, size)], detail)));
  }
  return most;
}

describe('buildStreetThings', () => {
  it('builds nothing from nothing', () => {
    for (const detail of DETAILS) {
      const build = buildStreetThings([], detail);
      expect(triangleCount(build)).toBe(0);
      expect(build.lights).toEqual([]);
    }
  });

  it('builds every kind at every level within budget, down to nothing at the lowest', () => {
    for (const kind of STREET_THING_KINDS) {
      for (const [i, detail] of DETAILS.entries()) {
        const n = worst(kind, detail);
        expect(n, `${kind} ${detail}`).toBeLessThanOrEqual(BUDGET[kind][i] ?? 0);
        if (i === 0) {
          expect(n, `${kind} ${detail}`).toBeGreaterThan(0);
        }
      }
      expect(worst(kind, 'lowest')).toBe(0);
    }
  });

  it('keeps less at each level', () => {
    for (const kind of STREET_THING_KINDS) {
      const counts = DETAILS.map((detail) => worst(kind, detail));
      for (let i = 1; i < counts.length; i++) {
        expect(counts[i], kind).toBeLessThanOrEqual(counts[i - 1] ?? 0);
      }
    }
  });

  it('keeps a table for four and a long planter in budget', () => {
    expect(worst('cafeTable', 'full', 4)).toBeLessThanOrEqual(300);
    expect(worst('cafeTable', 'medium', 4)).toBeLessThanOrEqual(150);
    expect(worst('planter', 'full', 3)).toBeLessThanOrEqual(250);
  });

  it('gives bigger tables, planters more', () => {
    expect(worst('cafeTable', 'full', 4)).toBeGreaterThan(worst('cafeTable', 'full', 2));
    expect(worst('planter', 'full', 4)).toBeGreaterThan(worst('planter', 'full', 1));
  });

  it('is the same for the same things, and varies with the seed', () => {
    const things = STREET_THING_KINDS.map((kind, i) => thing(kind, 7 + i));
    for (const detail of DETAILS) {
      const a = buildStreetThings(things, detail);
      const b = buildStreetThings(things, detail);
      expect([...a.parts.keys()]).toEqual([...b.parts.keys()]);
      for (const [name, mesh] of a.parts) {
        expect(mesh.positions).toEqual(b.parts.get(name)?.positions);
        expect(mesh.colors).toEqual(b.parts.get(name)?.colors);
      }
      expect(a.lights).toEqual(b.lights);
    }
    const colours = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      const build = buildStreetThings([thing('parasol', seed)], 'full');
      colours.add(String(build.parts.get('paint')?.colors.slice(0, 3)));
    }
    expect(colours.size).toBeGreaterThan(1);
  });

  it('puts things where they stand and turns them', () => {
    const at = { ...thing('bollard', 1), x: 500, y: 300, z: 2, turn: Math.PI / 2 };
    const build = buildStreetThings([at], 'full');
    for (const mesh of build.parts.values()) {
      const p = mesh.positions;
      for (let i = 0; i < p.length; i += 3) {
        expect(Math.hypot((p[i] ?? 0) - 500, (p[i + 1] ?? 0) - 300)).toBeLessThan(0.2);
        expect(p[i + 2] ?? 0).toBeGreaterThanOrEqual(2 - 1e-6);
        expect(p[i + 2] ?? 0).toBeLessThanOrEqual(2.95);
      }
    }
  });

  it('lights only the parasol and the column, where they stand', () => {
    for (const kind of STREET_THING_KINDS) {
      const lit = ['parasol', 'column'].includes(kind);
      let lights = 0;
      for (let seed = 1; seed <= 24; seed++) {
        lights += buildStreetThings([thing(kind, seed)], 'full').lights.length;
      }
      expect(lights > 0, kind).toBe(lit);
    }
    const [lamp] = buildStreetThings(
      [{ ...thing('column', 1), x: 10, y: 20, turn: 1 }],
      'full',
    ).lights;
    expect(lamp?.position[0]).toBe(10);
    expect(lamp?.position[1]).toBe(20);
  });
});
