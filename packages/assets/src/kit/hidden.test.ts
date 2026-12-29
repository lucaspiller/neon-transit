import { describe, expect, test } from 'vitest';
import { AssetBuilder, place, triangleCount } from './build.ts';
import { atDetail } from './detail.ts';
import { rect } from './polygon.ts';
import { box, cylinder, extrude, walls } from './shapes.ts';

const GREY = { color: [0.5, 0.5, 0.5] } as const;

/** Triangles whose corners all sit at height z. */
function flatAt(build: ReturnType<AssetBuilder['build']>, z: number): number {
  let count = 0;
  for (const mesh of build.parts.values()) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 9) {
      if ([p[i + 2], p[i + 5], p[i + 8]].every((v) => Math.abs((v ?? 0) - z) < 1e-6)) {
        count++;
      }
    }
  }
  return count;
}

describe('hidden faces', () => {
  test('a box on a box loses the 2 touching faces', () => {
    const b = new AssetBuilder();
    b.add('stone', box(2, 2, 1, GREY));
    b.add('metal', box(1, 1, 1, GREY), place(0, 0, 1));
    const built = b.build();
    // 12 + 12, less the small box's bottom (2); the big top is only partly covered, so stays.
    expect(triangleCount(built)).toBe(22);
    expect(flatAt(built, 1)).toBe(2);
  });

  test('two boxes face to face both lose their touching faces', () => {
    const b = new AssetBuilder();
    b.add('stone', box(1, 1, 1, GREY));
    b.add('stone', box(1, 1, 1, GREY), place(0, 0, 1));
    expect(triangleCount(b.build())).toBe(20);
  });

  test('a box on a chamfered box loses its bottom', () => {
    const b = new AssetBuilder();
    b.add('stone', box(2, 2, 1, GREY, 0.1));
    const alone = triangleCount(b.build());
    b.add('metal', box(1, 1, 1, GREY), place(0, 0, 1));
    expect(triangleCount(b.build())).toBe(alone + 10);
  });

  test('a post into a slab loses its end cap', () => {
    const b = new AssetBuilder();
    b.add('metal', cylinder(0.1, 3, GREY, 8));
    b.add('stone', box(1, 1, 0.2, GREY), place(0, 0, 2.9));
    const built = b.build();
    // The post's top fan (8) is inside the slab; its sides poke out, so stay.
    expect(triangleCount(built)).toBe(8 * 4 + 12 - 8);
    expect(flatAt(built, 3)).toBe(0);
  });

  test('a part buried in another goes whole', () => {
    const b = new AssetBuilder();
    b.add('stone', box(4, 4, 4, GREY));
    b.add('metal', box(1, 1, 1, GREY), place(0, 0, 1));
    expect(triangleCount(b.build())).toBe(12);
  });

  test('a panel flat on a face stays facing out, goes facing in', () => {
    const out = new AssetBuilder();
    out.add('stone', box(2, 2, 2, GREY));
    out.add('sign', walls(rect(2, 2), 0.5, 1.5, GREY));
    expect(triangleCount(out.build())).toBe(12 + 8);
    const inward = new AssetBuilder();
    inward.add('stone', box(2, 2, 2, GREY));
    inward.add('sign', walls(rect(2, 2), 0.5, 1.5, GREY, { inward: true }));
    expect(triangleCount(inward.build())).toBe(12);
  });

  test('open shapes and see-through glass hide nothing', () => {
    const b = new AssetBuilder();
    b.add('stone', walls(rect(4, 4), 0, 4, GREY));
    b.add('clear', box(4, 4, 4, GREY));
    b.add('metal', box(1, 1, 1, GREY), place(0, 0, 1));
    expect(triangleCount(b.build())).toBe(8 + 12 + 12);
  });

  test('a concave prism hides what is in it, not what is in its notch', () => {
    const l = [
      [0, 0],
      [4, 0],
      [4, 1],
      [1, 1],
      [1, 4],
      [0, 4],
    ] as const;
    const b = new AssetBuilder();
    b.add('stone', extrude(l, 2, GREY, { bottom: true }));
    // In the notch of the L: outside the shape, though inside its hull.
    b.add('metal', box(1, 1, 1, GREY), place(2.5, 2.5, 0.5));
    expect(triangleCount(b.build())).toBe(6 * 2 + 4 + 4 + 12);
    // In one arm of the L: gone.
    b.add('metal', box(0.4, 0.4, 0.5, GREY), place(0.6, 3.5, 0.5));
    expect(triangleCount(b.build())).toBe(6 * 2 + 4 + 4 + 12);
  });

  test('below full, a bottomless box still hides what is in it', () => {
    const built = atDetail('medium', () => {
      const b = new AssetBuilder();
      b.add('stone', box(2, 2, 2, GREY));
      b.add('metal', box(1, 1, 1, GREY), place(0, 0, 0.5));
      return b.build();
    });
    expect(triangleCount(built)).toBe(10);
  });

  test('carried through include, moved', () => {
    const inner = new AssetBuilder();
    inner.add('stone', box(1, 1, 1, GREY));
    const b = new AssetBuilder();
    b.include(inner.build(), place(5, 0, 0, 0.7));
    b.add('metal', box(0.2, 0.2, 2, GREY), place(5, 0, 0.5, 0.3));
    // The post's bottom is inside the turned box.
    expect(triangleCount(b.build())).toBe(12 + 10);
  });

  test('an included build, culled already, is culled again with what it joins', () => {
    const part = new AssetBuilder();
    part.add('metal', box(1, 1, 1, GREY));
    part.add('metal', box(0.5, 0.5, 0.5, GREY), place(0, 0, 1));
    const unit = part.build();
    expect(triangleCount(unit)).toBe(22);
    const b = new AssetBuilder();
    b.add('stone', box(4, 4, 1, GREY));
    b.include(unit, place(0, 0, 1));
    // The unit's bottom on the slab goes; the slab's top is only partly covered.
    expect(triangleCount(b.build())).toBe(12 + 20);
  });
});
