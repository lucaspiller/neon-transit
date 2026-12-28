import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultShotPath, oneLine, parseSize, parseTick, REPO_ROOT } from './args.ts';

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
});
