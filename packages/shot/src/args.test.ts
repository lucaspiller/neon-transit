import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultSeedShotPath,
  defaultSheetPath,
  defaultShotPath,
  oneLine,
  parseOverlay,
  parseSeed,
  parseSeeds,
  parseSize,
  parseTick,
  parseView,
  REPO_ROOT,
} from './args.ts';

describe('shot arguments', () => {
  it('parses sizes and rejects junk', () => {
    expect(parseSize('1600x1200')).toEqual({ width: 1600, height: 1200 });
    expect(() => parseSize('1600')).toThrow(/Bad --size/);
    expect(() => parseSize('0x10')).toThrow(/Bad --size/);
  });

  it('parses ticks', () => {
    expect(parseTick('4000')).toBe(4000);
    expect(() => parseTick('-1')).toThrow(/Bad --tick/);
    expect(() => parseTick('1.5')).toThrow(/Bad --tick/);
  });

  it('names shots after the save and time', () => {
    expect(defaultShotPath('/x/saves/demo.json', undefined)).toBe(
      resolve(REPO_ROOT, 'shots/map-demo.png'),
    );
    expect(defaultShotPath('demo.json', '8:00')).toBe(
      resolve(REPO_ROOT, 'shots/map-demo-0800.png'),
    );
  });

  it('keeps the first line of an error', () => {
    expect(oneLine(new Error('timed out\n  call log:\n  - a'))).toBe('timed out');
  });

  it('parses seeds and seed lists', () => {
    expect(parseSeed('42')).toBe(42);
    expect(() => parseSeed('-1')).toThrow(/Bad --seed/);
    expect(parseSeeds('1-3')).toEqual([1, 2, 3]);
    expect(parseSeeds('1-3,2,9')).toEqual([1, 2, 3, 9]);
    expect(() => parseSeeds('3-1')).toThrow(/Bad --seeds/);
    expect(() => parseSeeds('a')).toThrow(/Bad --seeds/);
  });

  it('checks overlays and views', () => {
    expect(parseOverlay('districts')).toBe('districts');
    expect(parseOverlay('demand')).toBe('demand');
    expect(() => parseOverlay('heat')).toThrow(/Bad --overlay/);
    expect(parseView('1500,1500,600')).toBe('1500,1500,600');
    expect(() => parseView('1500,1500')).toThrow(/Bad --view/);
    expect(() => parseView('1,2,0')).toThrow(/Bad --view/);
  });

  it('names seed shots and sheets', () => {
    expect(defaultSeedShotPath(7, 'landuse')).toBe(resolve(REPO_ROOT, 'shots/map-seed-7.png'));
    expect(defaultSeedShotPath(7, 'plain')).toBe(resolve(REPO_ROOT, 'shots/map-seed-7-plain.png'));
    expect(defaultSheetPath('1-20', 'landuse')).toBe(resolve(REPO_ROOT, 'shots/sheet-1-20.png'));
  });
});
