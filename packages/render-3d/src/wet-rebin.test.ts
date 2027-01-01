import { describe, expect, test } from 'vitest';
import type { ReflectSource } from './wet.ts';
import { binSources } from './wet.ts';
import { rebinSources } from './wet-rebin.ts';

const source = (k: number): ReflectSource => ({
  x: (k * 37) % 300,
  y: (k * 61) % 300,
  z: 5,
  normal: k % 3 === 0 ? [0, -1, 0] : [0, 0, 1],
  halfWidth: 1,
  halfHeight: 0.5,
  color: [1 + (k % 5), 1, 1],
  reach: 10 + (k % 4) * 8,
});

describe('binning again after an edit', () => {
  const before = Array.from({ length: 200 }, (_, k) => source(k));
  const bins = binSources(before, 320);
  const cases: [string, ReflectSource[]][] = [
    [
      'a few added in the middle',
      [...before.slice(0, 50), source(900), source(901), ...before.slice(50)],
    ],
    ['a few dropped', before.filter((_, k) => k % 41 !== 7)],
    ['added and dropped', [source(905), ...before.filter((_, k) => k !== 120), source(906)]],
    ['one moved', before.map((s, k) => (k === 60 ? { ...s, x: s.x + 3 } : s))],
    ['nothing changed', [...before]],
    ['most changed', Array.from({ length: 200 }, (_, k) => source(k + 1000))],
  ];
  for (const [name, after] of cases) {
    test(`matches binning from scratch: ${name}`, () => {
      expect(rebinSources(before, bins, after, 320).slots).toEqual(binSources(after, 320).slots);
    });
  }
});
