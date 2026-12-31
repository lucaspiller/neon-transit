import { describe, expect, test } from 'vitest';
import { faceLight, SIGN_LIT_SHARE } from '../components.ts';
import { GENERATORS } from '../registry.ts';
import { AssetBuilder, edgeFrame, place } from './build.ts';
import type { LightSpec } from './build.ts';
import { DETAILS } from './detail.ts';

const sign = (): LightSpec => faceLight([0, 0.34, 3], [0, 1, 0], 2, 0.5, [1, 0, 0], 5);

function only(b: AssetBuilder): LightSpec {
  const light = b.build().lights[0];
  if (light === undefined) {
    throw new Error('no light');
  }
  return light;
}

describe('lit faces', () => {
  test('strength goes with lit area, reach with strength', () => {
    const small = faceLight([0, 0, 0], [0, 1, 0], 1, 0.5, [1, 1, 1], 5);
    const big = faceLight([0, 0, 0], [0, 1, 0], 4, 1, [1, 1, 1], 5);
    expect(big.intensity).toBeCloseTo(small.intensity * 8, 6);
    expect(big.range).toBeGreaterThan(small.range);
    const thin = faceLight([0, 0, 0], [0, 1, 0], 1, 0.5, [1, 1, 1], 5, SIGN_LIT_SHARE / 4);
    expect(thin.intensity).toBeCloseTo(small.intensity / 4, 6);
  });

  test('a turned sign turns its normal, and the normal does not move with it', () => {
    const turned = only(new AssetBuilder().light(sign(), place(10, 20, 1, Math.PI / 2)));
    expect(turned.position[0]).toBeCloseTo(10 - 0.34, 6);
    expect(turned.position[1]).toBeCloseTo(20, 6);
    expect(turned.position[2]).toBeCloseTo(4, 6);
    const n = turned.area?.normal ?? [0, 0, 0];
    expect(n[0]).toBeCloseTo(-1, 6);
    expect(n[1]).toBeCloseTo(0, 6);
    expect(n[2]).toBeCloseTo(0, 6);
    expect(turned.area?.width).toBe(2);
    expect(turned.area?.height).toBe(0.5);
    expect(turned.intensity).toBe(sign().intensity);
  });

  test('a sign facing away points away, through nested frames', () => {
    const inner = new AssetBuilder().light(sign()).build();
    const away = only(new AssetBuilder().include(inner, place(0, 0, 0, Math.PI)));
    expect(away.area?.normal[1]).toBeCloseTo(-1, 6);
    expect(away.position[1]).toBeCloseTo(-0.34, 6);
    // On a wall: edgeFrame's y is out of the building.
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    for (let edge = 0; edge < 4; edge++) {
      const onWall = only(new AssetBuilder().light(sign(), edgeFrame(square, edge, 0.5)));
      const [nx, ny] = onWall.area?.normal ?? [0, 0];
      const [x, y] = onWall.position;
      // Out of the square: from its centre, the normal and the sign agree.
      expect(nx * (x - 5) + ny * (y - 5)).toBeGreaterThan(4);
      expect(Math.hypot(nx, ny)).toBeCloseTo(1, 6);
    }
  });
});

describe('lights at every level', () => {
  for (const name of ['tenement', 'midrise', 'tower', 'house', 'shed']) {
    test(`${name}: the same lights, in the same places, at every level`, () => {
      const generator = GENERATORS.find((g) => g.name === name);
      expect(generator).toBeDefined();
      let faces = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const levels = DETAILS.map((detail) => generator?.generate(seed, { detail }).lights ?? []);
        const [first, ...rest] = levels;
        for (const other of rest) {
          expect(other).toEqual(first);
        }
        faces += first?.filter((l) => l.area !== undefined).length ?? 0;
      }
      if (name === 'tenement' || name === 'midrise') {
        expect(faces).toBeGreaterThan(10);
      }
    });
  }
});
