import { TICKS_PER_SECOND } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { WaitSpots } from './waiting.ts';

describe('walkers drawn between frames', () => {
  test('someone going along quickly is drawn where they are, not left behind', () => {
    const spots = new WaitSpots();
    spots.fit(1);
    // 10 m/s, round a corner after 2 s: quicker than a walk, as on a short street's corner.
    let behind = 0;
    for (let t = 0; t < 4 * TICKS_PER_SECOND; t++) {
      const now = t / TICKS_PER_SECOND;
      const x = Math.min(now, 2) * 10;
      const y = Math.max(now - 2, 0) * 10;
      const drawn = spots.walking(0, x, y, now, true);
      behind = Math.hypot(drawn.x - x, drawn.y - y);
      // Eased a little where it set off and round the corner, but never left standing.
      expect(behind).toBeLessThan(1);
    }
    expect(behind).toBeLessThan(0.05);
  });

  test('someone whose way jumps sideways eases over instead', () => {
    const spots = new WaitSpots();
    spots.fit(1);
    spots.walking(0, 0, 0, 0, true);
    spots.walking(0, 0.05, 0, 0.05, true);
    // Over to a line 1 m across.
    const drawn = spots.walking(0, 0.1, 1, 0.1, true);
    expect(drawn.y).toBeLessThan(0.2);
  });
});
