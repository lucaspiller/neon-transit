import { describe, expect, test } from 'vitest';
import { PortableMath } from './portable-math.ts';

const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);

/** Doubles apart, counting across zero. */
function ulps(a: number, b: number): number {
  const order = (x: number): bigint => {
    f64[0] = x;
    const v = i64[0] ?? 0n;
    return v < 0n ? -(v & 0x7fffffffffffffffn) : v;
  };
  const d = order(a) - order(b);
  return Number(d < 0n ? -d : d);
}

/** Arguments from tiny to huge, both signs, the same every run. */
function inputs(count: number): number[] {
  let s = 12345;
  const r = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
  const scales = [1e-9, 0.01, 1, 4, 100, 1e4, 1e6];
  return Array.from({ length: count }, () => (r() - 0.5) * 2 * (scales[Math.floor(r() * 7)] ?? 1));
}

const xs = inputs(20000);

describe('PortableMath', () => {
  test.each(['sin', 'cos', 'tan', 'atan', 'acos', 'exp'] as const)(
    '%s is within a bit of Math',
    (name) => {
      for (const v of xs) {
        const x = name === 'acos' ? v / 1e6 : name === 'exp' ? v / 2000 : v;
        expect(ulps(PortableMath[name](x), Math[name](x))).toBeLessThanOrEqual(1);
      }
    },
  );

  test('atan2 is within a bit of Math, and exact on the axes', () => {
    for (let i = 1; i < xs.length; i++) {
      const y = xs[i - 1] ?? 0;
      const x = xs[i] ?? 0;
      expect(ulps(PortableMath.atan2(y, x), Math.atan2(y, x))).toBeLessThanOrEqual(1);
    }
    for (const [y, x] of [
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
      [-0, -1],
    ] as const) {
      expect(PortableMath.atan2(y, x)).toBe(Math.atan2(y, x));
    }
  });

  test('gives the bits it was pinned with', () => {
    const out = new Float64Array(xs.length * 7);
    xs.forEach((x, i) => {
      out.set(
        [
          PortableMath.sin(x),
          PortableMath.cos(x),
          PortableMath.tan(x),
          PortableMath.atan(x),
          PortableMath.acos(x / 1e6),
          PortableMath.exp(x / 2000),
          PortableMath.atan2(xs[i - 1] ?? 1, x),
        ],
        i * 7,
      );
    });
    let h = 0x811c9dc5;
    for (const byte of new Uint8Array(out.buffer)) {
      h = Math.imul(h ^ byte, 16777619) >>> 0;
    }
    expect(h.toString(16)).toBe('8954173f');
  });
});
