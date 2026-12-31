import { describe, expect, it } from 'vitest';
import { cropRect, parseReviewArgs } from './review.ts';

describe('asset review arguments', () => {
  it('fills in defaults', () => {
    const options = parseReviewArgs(['bus', '--review']);
    expect(options).toMatchObject({
      name: 'bus',
      seed: 1,
      yaws: [0, -35, 35, -90, 90, 180],
      tile: { width: 450, height: 300 },
      out: '/tmp/review/bus',
    });
    expect(options.details).toBeUndefined();
    expect(options.headlight).toBeUndefined();
  });

  it('reads levels, yaws, type, headlight and out', () => {
    const options = parseReviewArgs(
      ['tramCab', '--review', '--seed', '3', '--details', 'ultra,high', '--yaws', '0,90'],
      '/work',
    );
    expect(options).toMatchObject({ seed: 3, details: ['ultra', 'high'], yaws: [0, 90] });
    expect(
      parseReviewArgs(['bus', '--type', 'x', '--headlight', '0.3', '--out', 'r'], '/work'),
    ).toMatchObject({ variant: 'x', headlight: 0.3, out: '/work/r' });
  });

  it('rejects junk', () => {
    expect(() => parseReviewArgs(['--review'])).toThrow(/usage/);
    expect(() => parseReviewArgs(['bus', '--yaws', '0,a'])).toThrow(/Bad --yaws/);
    expect(() => parseReviewArgs(['bus', '--headlight=-1'])).toThrow(/Bad --headlight/);
    expect(() => parseReviewArgs(['bus', '--tile', '5'])).toThrow(/Bad --tile/);
  });

  it('crops to the bounds plus a margin, inside the viewport', () => {
    expect(cropRect({ x: 100, y: 100, width: 100, height: 50 })).toEqual({
      x: 92,
      y: 96,
      width: 116,
      height: 58,
    });
    expect(cropRect({ x: -50, y: 800, width: 2000, height: 200 })).toEqual({
      x: 0,
      y: 784,
      width: 1200,
      height: 116,
    });
  });
});
