import { describe, expect, test } from 'vitest';
import { createSkyline } from './skyline.ts';

describe('skyline', () => {
  test('is the same ring every time, light, and hidden by day', () => {
    const a = createSkyline(3000);
    const b = createSkyline(3000);
    expect(a.stats.triangles).toBe(b.stats.triangles);
    expect(a.stats.triangles).toBeGreaterThan(1000);
    expect(a.stats.triangles).toBeLessThan(100_000);
    a.setDay(true);
    expect(a.root.visible).toBe(false);
    a.setDay(false);
    expect(a.root.visible).toBe(true);
    a.dispose();
    b.dispose();
  });

  test('stands clear of the city, whatever its size', () => {
    for (const size of [800, 3000, 6000]) {
      const sky = createSkyline(size);
      let nearest = Infinity;
      sky.root.traverse((o) => {
        const position = (
          o as {
            geometry?: {
              attributes: {
                position?: { count: number; getX(i: number): number; getY(i: number): number };
              };
            };
          }
        ).geometry?.attributes.position;
        for (let i = 0; position !== undefined && i < position.count; i++) {
          nearest = Math.min(
            nearest,
            Math.hypot(position.getX(i) - size / 2, position.getY(i) - size / 2),
          );
        }
      });
      // The far corner is size / sqrt 2 from the middle.
      expect(nearest).toBeGreaterThan((size / 2) * Math.SQRT2);
      sky.dispose();
    }
  });
});
