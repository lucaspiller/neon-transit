import { describe, expect, test } from 'vitest';
import { tinyCity } from './test-city.ts';
import { TRACK_REACH, trackStep } from './track-route.ts';
import { NO_TRACK } from './tram-track.ts';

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
    expect(step.curves).toHaveLength(1);
    expect(step.curves[0]?.length).toBeGreaterThan(2);
    expect(step.lanes).toHaveLength(1);
    expect(step.links).toEqual([
      { from: { road: 0, lane: 3, t: 1 }, to: { road: 1, lane: 3, t: 0 } },
    ]);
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

  test('a lane corners on from the picked one links the lanes between too', () => {
    const step = trackStep(city, NO_TRACK, forward(0), forward(2));
    expect(step.kind).toBe('link');
    expect(step.lanes).toHaveLength(2);
    expect(step.curves).toHaveLength(2);
    expect(step.links.map((l) => [l.from.road, l.to.road])).toEqual([
      [0, 1],
      [1, 2],
    ]);
    // Links already laid on the way aren't made again.
    const half = {
      lanes: [0, 1].map((road) => ({ road, lane: 3 })),
      links: [{ a: { road: 0, lane: 3, t: 1 }, b: { road: 1, lane: 3, t: 0 } }],
    };
    expect(trackStep(city, half, forward(0), forward(2)).links).toHaveLength(1);
    // As far on as back: on it goes.
    const round = trackStep(city, NO_TRACK, forward(2), forward(0));
    expect(round.links.map((l) => [l.from.road, l.to.road])).toEqual([
      [2, 3],
      [3, 0],
    ]);
    // Just behind the picked lane it links the clicked one on to it, not the long way round.
    const behind = trackStep(city, NO_TRACK, forward(1), forward(0));
    expect(behind.links.map((l) => [l.from.road, l.to.road])).toEqual([[0, 1]]);
    expect(TRACK_REACH).toBeGreaterThanOrEqual(3);
  });

  test('a lane with no way on from the picked one is just laid, with nothing to say', () => {
    // The outer lanes back run the other way round: no turn reaches them.
    const far = trackStep(city, NO_TRACK, forward(0), back(2));
    expect(far.kind).toBe('lay');
    expect(far.why).toBeUndefined();
  });
});
