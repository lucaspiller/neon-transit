import { describe, expect, it } from 'vitest';
import { stats } from './measure.ts';
import { defaultPath, pathFrames } from './motion.ts';

describe('camera paths', () => {
  const pose = { eye: [0, 0, 100], target: [0, 100, 0] } as const;

  it('steps in a straight line between keys', () => {
    const frames = pathFrames({
      keys: [
        { eye: [0, 0, 0], target: [0, 10, 0] },
        { eye: [4, 0, 0], target: [4, 10, 0] },
        { eye: [4, 0, 8], target: [4, 10, 0] },
      ],
      steps: 4,
    });
    expect(frames).toHaveLength(9);
    expect(frames[2]?.key.eye).toEqual([2, 0, 0]);
    expect(frames[4]?.key.eye).toEqual([4, 0, 0]);
    expect(frames.map((f) => f.segment)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1]);
    expect(frames[8]?.key.eye).toEqual([4, 0, 8]);
  });

  it('pans right and zooms in and out by default', () => {
    const path = defaultPath(pose, 10);
    const frames = pathFrames(path);
    expect(frames).toHaveLength(31);
    // Facing north (+y), right is east (+x).
    const panned = path.keys[1];
    expect((panned?.eye[0] ?? 0) > 0).toBe(true);
    expect(panned?.eye[1]).toBeCloseTo(0);
    const zoomed = path.keys[2];
    const far = Math.hypot(
      ...[0, 1, 2].map((i) => (panned?.target[i] ?? 0) - (panned?.eye[i] ?? 0)),
    );
    const near = Math.hypot(
      ...[0, 1, 2].map((i) => (zoomed?.target[i] ?? 0) - (zoomed?.eye[i] ?? 0)),
    );
    expect(near).toBeLessThan(far);
    expect(frames[30]?.key).toEqual(frames[10]?.key);
  });
});

describe('stats', () => {
  it('summarises a list', () => {
    const s = stats([1, 2, 3, 4, 100]);
    expect(s.mean).toBe(22);
    expect(s.p50).toBe(3);
    expect(s.max).toBe(100);
    expect(s.min).toBe(1);
  });
});
