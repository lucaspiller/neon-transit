import { overlaps, simple, stations } from './math.ts';
import type { Curve, Point, Station } from './math.ts';

/**
 * Results kept between layouts of much the same network, as a generated city lays itself out
 * again after each round of fixes: curve samples by curve, and the self-crossing and overlap
 * tests by polygon. Polygons are matched point for point, so a result is only reused for an
 * identical shape. Everything handed out is shared between layouts and must not be changed.
 */
export interface LayoutMemo {
  stations(curve: Curve, step: number): Station[];
  /** A number standing for the polygon's shape: equal shapes get the same number. */
  id(poly: Point[]): number;
  simple(id: number): boolean;
  overlaps(a: number, b: number): boolean;
}

export function layoutMemo(): LayoutMemo {
  const samples = new Map<string, Station[]>();
  const buckets = new Map<number, number[]>();
  const polys: Point[][] = [];
  const simpleOf: (boolean | undefined)[] = [];
  const pairs = new Map<number, boolean>();
  const bits = new Float64Array(1);
  const words = new Uint32Array(bits.buffer);
  const hash = (poly: Point[]): number => {
    let h = 0x811c9dc5 ^ poly.length;
    for (const { x, y } of poly) {
      bits[0] = x;
      h = Math.imul(h ^ (words[0] ?? 0), 0x01000193);
      h = Math.imul(h ^ (words[1] ?? 0), 0x01000193);
      bits[0] = y;
      h = Math.imul(h ^ (words[0] ?? 0), 0x01000193);
      h = Math.imul(h ^ (words[1] ?? 0), 0x01000193);
    }
    return h;
  };
  const same = (a: Point[], b: Point[]): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const p = a[i];
      const q = b[i];
      if (p === undefined || q === undefined || !Object.is(p.x, q.x) || !Object.is(p.y, q.y)) {
        return false;
      }
    }
    return true;
  };
  const shape = (id: number): Point[] => polys[id] ?? [];
  return {
    stations(curve, step) {
      const key = `${String(step)}:${curve.map(({ x, y }) => `${String(x)},${String(y)}`).join(':')}`;
      let rows = samples.get(key);
      if (rows === undefined) {
        rows = stations(curve, step);
        samples.set(key, rows);
      }
      return rows;
    },
    id(poly) {
      const h = hash(poly);
      const bucket = buckets.get(h);
      for (const id of bucket ?? []) {
        if (same(shape(id), poly)) return id;
      }
      const id = polys.length;
      polys.push(poly);
      if (bucket === undefined) buckets.set(h, [id]);
      else bucket.push(id);
      return id;
    },
    simple(id) {
      let result = simpleOf[id];
      if (result === undefined) {
        result = simple(shape(id));
        simpleOf[id] = result;
      }
      return result;
    },
    overlaps(a, b) {
      const key = a * 2 ** 26 + b;
      let result = pairs.get(key);
      if (result === undefined) {
        result = overlaps(shape(a), shape(b));
        pairs.set(key, result);
      }
      return result;
    },
  };
}
