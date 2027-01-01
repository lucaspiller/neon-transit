import { describe, expect, test } from 'vitest';
import { tinyCity } from './test-city.ts';
import { NO_TRACK, trackStep } from './tram-track.ts';

/** A 400 m square of avenues, anticlockwise: edge 0 east, 1 north, 2 west, 3 south. */
const city = tinyCity(
  [
    [100, 100],
    [500, 100],
    [500, 500],
    [100, 500],
  ],
  [
    { from: 0, to: 1, kind: 2 },
    { from: 1, to: 2, kind: 2 },
    { from: 2, to: 3, kind: 2 },
    { from: 3, to: 0, kind: 2 },
  ],
  [],
);

/** The avenue's outer forward lane (Road Lab lane 3 of 4), and its outer one back (lane 0). */
const forward = (road: number) => ({ road, lane: 3, t: 0.5 });
const back = (road: number) => ({ road, lane: 0, t: 0.5 });

describe('trackStep', () => {
  test('with nothing picked, a bare lane is laid and a laid one picked', () => {
    expect(trackStep(city, NO_TRACK, undefined, forward(0)).kind).toBe('lay');
    const laid = { lanes: [{ road: 0, lane: 3 }], links: [] };
    expect(trackStep(city, laid, undefined, forward(0)).kind).toBe('pick');
  });

  test('a lane on round the corner from the picked one links, with the curve to show', () => {
    const step = trackStep(city, NO_TRACK, forward(0), forward(1));
    expect(step.kind).toBe('link');
    expect(step.curve?.length).toBeGreaterThan(2);
    expect(step.lane.length).toBeGreaterThan(1);
    // Laid already, it links all the same.
    const laid = {
      lanes: [
        { road: 0, lane: 3 },
        { road: 1, lane: 3 },
      ],
      links: [],
    };
    expect(trackStep(city, laid, forward(0), forward(1)).kind).toBe('link');
  });

  test("a lane that can't link is laid, or picked, and says why", () => {
    // Both run into the corner: nothing to turn onto.
    const wrongWay = trackStep(city, NO_TRACK, forward(0), back(1));
    expect(wrongWay.kind).toBe('lay');
    expect(wrongWay.why).toMatch(/entering the junction/);
    const linked = {
      lanes: [
        { road: 0, lane: 3 },
        { road: 1, lane: 3 },
      ],
      links: [{ a: { road: 0, lane: 3, t: 1 }, b: { road: 1, lane: 3, t: 0 } }],
    };
    const again = trackStep(city, linked, forward(0), forward(1));
    expect(again).toMatchObject({ kind: 'pick', why: 'Already linked' });
  });

  test('a lane far from the picked one is just laid, with nothing to say', () => {
    const far = trackStep(city, NO_TRACK, forward(0), forward(2));
    expect(far.kind).toBe('lay');
    expect(far.why).toBeUndefined();
  });
});
