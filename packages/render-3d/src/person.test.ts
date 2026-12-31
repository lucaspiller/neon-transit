import { describe, expect, test } from 'vitest';
import { Random } from '@neon-transit/assets';
import { gaitOf } from './crowd.ts';
import {
  bakePerson,
  dress,
  figure,
  levelTriangles,
  PERSON_TYPES,
  personMesh,
  sitter,
  TONE,
} from './person.ts';
import { walkerType, walksDog } from './walkers.ts';

describe('person', () => {
  test('every type has three levels, each with fewer triangles than the last', () => {
    for (const type of PERSON_TYPES) {
      const [near = 0, mid = 0, far = 0] = [0, 1, 2].map((level) => levelTriangles(type, level));
      expect(near, type).toBeGreaterThan(mid);
      expect(mid, type).toBeGreaterThan(far);
      expect(far, type).toBeGreaterThan(0);
    }
  });

  test('a dressed walker near the camera is a few hundred triangles, not thousands', () => {
    for (let seed = 0; seed < 30; seed++) {
      const random = new Random(seed);
      for (const type of ['commuter', 'parka', 'umbrella', 'elder', 'kid', 'bag'] as const) {
        const look = dress(type, random);
        const n = levelTriangles(type, 0, look.flags);
        expect(n).toBeGreaterThan(120);
        expect(n).toBeLessThan(360);
      }
    }
  });

  test('legs and arms are tagged with the joint they turn about, the head and coat are not', () => {
    const mesh = personMesh('commuter');
    let legs = 0;
    for (let v = 0; v < mesh.vertexCount; v++) {
      const limb = mesh.windows[v * 4 + 1] ?? 0;
      if (Math.abs(limb) === 1) {
        legs++;
        // The hip: the pivot's height is the top of the leg, as the leg is cut.
        expect(mesh.facade[v * 4 + 1]).toBeCloseTo(0.5 * 1.75, 5);
      }
      if (mesh.windows[v * 4] === TONE.skin) {
        expect(limb === 0 || Math.abs(limb) === 2).toBe(true);
      }
    }
    expect(legs).toBeGreaterThan(0);
  });

  test("a person's look is the same every time and differs between people", () => {
    const a = dress('commuter', new Random(7));
    expect(dress('commuter', new Random(7))).toEqual(a);
    const coats = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      coats.add(dress('commuter', new Random(seed)).coat.join());
    }
    expect(coats.size).toBeGreaterThan(15);
  });

  test("a planted foot sweeps back half a stride, so it doesn't slide", () => {
    for (const type of ['commuter', 'kid', 'elder', 'dog'] as const) {
      const leg = { commuter: 0.875, kid: 0.6, elder: 0.875, dog: 0.3 }[type];
      const { stride, swing } = gaitOf(type, 1);
      // The foot moves from leg * sin(-swing) to leg * sin(swing) while the body moves half a cycle.
      expect(2 * leg * Math.sin(swing)).toBeCloseTo(stride / 2, 5);
    }
    // Scaled with the person.
    expect(gaitOf('commuter', 1.1).stride).toBeCloseTo(gaitOf('commuter', 1).stride * 1.1, 6);
  });

  test("the walkers' mix gives every type and keeps each citizen the same", () => {
    const counts = new Map<string, number>();
    for (let id = 0; id < 4000; id++) {
      const type = walkerType(id);
      expect(walkerType(id)).toBe(type);
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    for (const type of ['commuter', 'parka', 'umbrella', 'elder', 'kid', 'bag', 'pram']) {
      expect(counts.get(type) ?? 0, type).toBeGreaterThan(40);
    }
    expect(counts.get('dog')).toBeUndefined();
    expect(counts.get('commuter') ?? 0).toBeGreaterThan(counts.get('kid') ?? 0);
    let dogs = 0;
    for (let id = 0; id < 4000; id++) {
      dogs += walksDog(id, walkerType(id)) ? 1 : 0;
    }
    expect(dogs).toBeGreaterThan(40);
    expect(dogs).toBeLessThan(400);
  });

  test('stations get the same people whole, merged, with their lit parts apart', () => {
    for (let seed = 0; seed < 20; seed++) {
      const a = figure(new Random(seed), seed % 2 === 0);
      const paint = a.parts.get('paint');
      expect(paint?.triangleCount ?? 0).toBeGreaterThan(100);
      expect(figure(new Random(seed), seed % 2 === 0).parts.get('paint')?.positions).toEqual(
        paint?.positions,
      );
    }
    const seated = sitter(new Random(3));
    expect(seated.parts.get('paint')?.triangleCount ?? 0).toBeGreaterThan(100);
    // A coarser level is thinner, for medium and far parks.
    for (const level of [1, 2]) {
      expect(
        figure(new Random(5), false, level).parts.get('paint')?.triangleCount ?? 0,
      ).toBeLessThan(figure(new Random(5), false).parts.get('paint')?.triangleCount ?? 0);
      expect(sitter(new Random(3), level).parts.get('paint')?.triangleCount ?? 0).toBeGreaterThan(
        0,
      );
    }
    // Hats and hoods that aren't worn aren't there.
    const bare = bakePerson('commuter', new Random(1)).parts.get('paint');
    expect(bare?.triangleCount ?? 0).toBeLessThan(levelTriangles('commuter', 0));
  });
});
