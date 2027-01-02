import { cityRoads } from '@neon-transit/core';
import { expect, test } from 'vitest';
import { AsphaltIndex } from './asphalt-index.ts';
import { TEST_MAPS } from './test-maps.ts';

test('finds the same rings round a box as looking at every ring, in the same order', () => {
  const { layout } = cityRoads(TEST_MAPS.grid());
  const surfaces = [...layout.streets, ...layout.junctions, ...layout.bends, ...layout.transitions];
  const index = new AsphaltIndex(surfaces);
  const all = new AsphaltIndex(surfaces).near(-1e6, 1e6, -1e6, 1e6).near;
  expect(all.length).toBeGreaterThan(10);
  for (let i = 0; i < 200; i++) {
    const x = (i * 97) % 700;
    const y = (i * 61) % 500;
    const size = 5 + (i % 7) * 20;
    const box = [x, x + size, y, y + size] as const;
    const meets = all.filter(
      (q) => q.maxX >= box[0] && q.minX <= box[1] && q.maxY >= box[2] && q.minY <= box[3],
    );
    expect(index.near(...box).near.map((q) => all.indexOf(q))).toEqual(
      meets.map((q) => all.indexOf(q)),
    );
  }
});
