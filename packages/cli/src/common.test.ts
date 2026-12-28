import { describe, expect, test } from 'vitest';
import { formatTable, parseInteger, resolveUserPath, UserError } from './common.ts';

describe('cli helpers', () => {
  test('formatTable aligns values after the longest label', () => {
    expect(
      formatTable([
        ['tick', '3000'],
        ['probe km', '12.5'],
      ]),
    ).toBe('tick      3000\nprobe km  12.5');
  });

  test('parseInteger accepts whole numbers in range and rejects the rest', () => {
    expect(parseInteger('hours', '6', 0, 10)).toBe(6);
    for (const bad of ['', '1.5', 'six', '-1', '11']) {
      expect(() => parseInteger('hours', bad, 0, 10)).toThrow(UserError);
    }
  });

  test('relative paths resolve against INIT_CWD, where yarn was run', () => {
    expect(resolveUserPath('a.json', { INIT_CWD: '/work/packages' })).toBe('/work/packages/a.json');
    expect(resolveUserPath('/tmp/a.json', { INIT_CWD: '/work' })).toBe('/tmp/a.json');
  });
});
