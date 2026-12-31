import { TICKS_PER_SECOND } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { kerbKey, WaitSpots } from './waiting.ts';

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

  test('someone setting off from a spot along the kerb crosses slantwise, facing the way they go', () => {
    const spots = new WaitSpots();
    spots.fit(2);
    // A zebra from (0, 0) across +y; spots along the kerb at +x, away from the junction.
    const kerb = { x: 0, y: 0, ux: 1, uy: 0, wx: 0, wy: 1, uMin: -1, uMax: 20 };
    const step = 1 / TICKS_PER_SECOND;
    // Someone else has the first spot, so this one waits further along the kerb.
    spots.place(1, kerbKey(0), kerb, true, 0);
    let now = 0;
    for (; now < 10; now += step) {
      spots.place(0, kerbKey(0), kerb, true, now);
    }
    const waiting = spots.place(0, kerbKey(0), kerb, true, now);
    expect(waiting.x).toBeGreaterThan(0.3);
    // The light changes: over the zebra at a walk, starting on its line at x = 0.
    let headings = 0;
    for (let t = 1; t < 2 * TICKS_PER_SECOND; t++) {
      const drawn = spots.walking(0, 0, 1.4 * t * step, now + t * step, true);
      // (The first frames they set off from where they stand: no way yet, so the caller's.)
      if (drawn.x > 0.05 && !Number.isNaN(drawn.heading)) {
        // Still making their way over: facing back towards the line and across, not straight across.
        expect(Math.cos(drawn.heading)).toBeLessThan(-0.2);
        expect(Math.sin(drawn.heading)).toBeGreaterThan(0.2);
        headings++;
      }
    }
    expect(headings).toBeGreaterThan(0);
  });
});
