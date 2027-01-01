import { TEST_MAPS } from '@neon-transit/sim';
import { describe, expect, it } from 'vitest';
import { isNight, parsePoses, poseHour, poseLooking } from './poses.ts';

describe('poses file', () => {
  it('reads poses', () => {
    const poses = parsePoses(
      JSON.stringify([
        { name: 'a', eye: [0, 0, 2], target: [10, 0, 2] },
        { name: 'b.night', eye: [1, 2, 3], target: [4, 5, 6], time: '21:30', night: false },
      ]),
    );
    expect(poses).toEqual([
      { name: 'a', eye: [0, 0, 2], target: [10, 0, 2] },
      { name: 'b.night', eye: [1, 2, 3], target: [4, 5, 6], time: '21:30', night: false },
    ]);
  });

  it('reads an hour and a camera path', () => {
    const [pose] = parsePoses(
      JSON.stringify([
        {
          name: 'a',
          eye: [0, 0, 2],
          target: [10, 0, 2],
          hour: 8.5,
          path: {
            keys: [
              { eye: [0, 0, 2], target: [10, 0, 2] },
              { eye: [1, 0, 2], target: [11, 0, 2] },
            ],
            steps: 4,
          },
        },
      ]),
    );
    expect(pose?.hour).toBe(8.5);
    expect(pose === undefined ? undefined : poseHour(pose)).toBe(8.5);
    expect(pose?.path?.steps).toBe(4);
    expect(isNight({ name: 'n', eye: [0, 0, 0], target: [0, 0, 1], time: '06:30' }, false)).toBe(
      true,
    );
    expect(
      poseHour({ name: 'n', eye: [0, 0, 0], target: [0, 0, 1], time: '08:30', hour: 12 }),
    ).toBe(12);
    expect(() =>
      parsePoses(JSON.stringify([{ name: 'a', eye: [0, 0, 0], target: [0, 0, 1], hour: 25 }])),
    ).toThrow(/hour/);
    expect(() =>
      parsePoses(
        JSON.stringify([{ name: 'a', eye: [0, 0, 0], target: [0, 0, 1], path: { keys: [] } }]),
      ),
    ).toThrow(/path/);
  });

  it('accepts explicit weather and independent wetness', () => {
    const base = { name: 'rain', eye: [0, 0, 2], target: [0, 1, 0] };
    expect(parsePoses(JSON.stringify([{ ...base, weather: 'rain', wet: 0.5 }]))[0]).toMatchObject({
      weather: 'rain',
      wet: 0.5,
    });
    expect(() => parsePoses(JSON.stringify([{ ...base, weather: 'snow' }]))).toThrow(/weather/);
    expect(() => parsePoses(JSON.stringify([{ ...base, wet: 2 }]))).toThrow(/wet/);
  });

  it('rejects junk', () => {
    const one = (pose: unknown): string => JSON.stringify([pose]);
    expect(() => parsePoses('{')).toThrow(/Bad poses file/);
    expect(() => parsePoses('[]')).toThrow(/non-empty list/);
    expect(() => parsePoses(one({ name: 'a', eye: [0, 0], target: [0, 0, 0] }))).toThrow(/eye/);
    expect(() => parsePoses(one({ name: 'a/b', eye: [0, 0, 0], target: [0, 0, 0] }))).toThrow(
      /name/,
    );
    expect(() =>
      parsePoses(one({ name: 'a', eye: [0, 0, 0], target: [0, 0, 0], time: '25:00' })),
    ).toThrow(/time/);
    const twice = { name: 'a', eye: [0, 0, 0], target: [0, 0, 1] };
    expect(() => parsePoses(JSON.stringify([twice, twice]))).toThrow(/used twice/);
  });

  it('turns a time into day or night', () => {
    const pose = { name: 'a', eye: [0, 0, 0], target: [0, 0, 1] } as const;
    expect(isNight(pose, true)).toBe(true);
    expect(isNight({ ...pose, time: '12:00' }, true)).toBe(false);
    expect(isNight({ ...pose, time: '06:59' }, false)).toBe(true);
    expect(isNight({ ...pose, time: '19:00' }, false)).toBe(true);
    expect(isNight({ ...pose, time: '22:00', night: false }, true)).toBe(false);
  });
});

describe('poseLooking', () => {
  const city = TEST_MAPS.grid();

  it('stands back along the heading at eye height and looks at the point', () => {
    // Facing north: the eye is south of the point.
    const { eye, target } = poseLooking(city, [400, 250], { distance: 50, height: 2 });
    expect(eye[0]).toBeCloseTo(400);
    expect(eye[1]).toBeCloseTo(200);
    expect(target).toEqual([400, 250, expect.any(Number)]);
    expect(eye[2] - target[2]).toBeCloseTo(-1, 5);
  });

  it('faces the heading, east of north', () => {
    const { eye } = poseLooking(city, [400, 250], { distance: 30, heading: 90 });
    expect(eye[0]).toBeCloseTo(370);
    expect(eye[1]).toBeCloseTo(250);
  });

  it('follows the ground', () => {
    const terrain = { ...city.terrain, heights: city.terrain.heights.map(() => 12) };
    const { eye, target } = poseLooking({ ...city, terrain }, [400, 250]);
    expect(eye[2]).toBeCloseTo(13.7);
    expect(target[2]).toBeCloseTo(15);
  });
});
