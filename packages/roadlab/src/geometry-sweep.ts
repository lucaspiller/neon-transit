import { add, cross, length, mix, mul, offset, required, sub } from './math.ts';
import type { Point, Station } from './math.ts';
import { types, verge } from './network.ts';
import type { RoadType } from './network.ts';
import type { Street, Surface } from './geometry.ts';

export function ring(a: Point[], b: Point[]): Point[] {
  const out = a.slice();
  for (let k = b.length - 1; k >= 0; k--) {
    out.push(required(b[k]));
  }
  return out;
}

export function sweepEdge(rows: Station[], width: number): Point[] {
  return rows.map(({ p, dir }) => offset(p, dir, width));
}

export function sweepStrip(rows: Station[], from: number, to: number): Point[] {
  return ring(sweepEdge(rows, from), sweepEdge(rows, to));
}

// Each edge, at -half and half, runs forward from every sample to the next. Written out in
// scalars (the arithmetic of offset, sub and dot) as layout checks every road with it.
export function checkWidth(rows: Station[], half: number): boolean {
  for (let i = 0; i + 1 < rows.length; i++) {
    const r = required(rows[i]);
    const q = required(rows[i + 1]);
    const fx = r.dir.x + q.dir.x;
    const fy = r.dir.y + q.dir.y;
    for (let side = 0; side < 2; side++) {
      const w = side === 0 ? -half : half;
      const dx = q.p.x + -q.dir.y * w - (r.p.x + -r.dir.y * w);
      const dy = q.p.y + q.dir.x * w - (r.p.y + r.dir.x * w);
      if (dx * fx + dy * fy <= 0) {
        return false;
      }
    }
  }
  return true;
}

export function sweep(rows: Station[], type: RoadType, capStart = false, capEnd = false): Surface {
  const half = types[type].half;
  const border = verge(type);
  const side = (width: number): Point[] => sweepEdge(rows, width);
  const left = side(-half - border);
  const right = side(half + border);
  for (const edge of [left, right]) {
    if (capStart) {
      edge[0] = sub(required(edge[0]), mul(required(rows[0]).dir, border));
    }
    if (capEnd) {
      edge[edge.length - 1] = add(required(edge.at(-1)), mul(required(rows.at(-1)).dir, border));
    }
  }
  if (type === 'path') {
    // All pavement: no carriageway, so no kerbs either.
    return { kerbs: [], asphalt: [], pavement: ring(left, right) };
  }
  const l = side(-half);
  const r = side(half);
  const kerbs = [l, r];
  if (capStart) {
    kerbs.push([required(l[0]), required(r[0])]);
  }
  if (capEnd) {
    kerbs.push([required(l.at(-1)), required(r.at(-1))]);
  }
  return { kerbs, asphalt: ring(l, r), pavement: ring(left, right) };
}

export function bounds(poly: Point[]): [number, number, number, number] {
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (const p of poly) {
    l = Math.min(l, p.x);
    t = Math.min(t, p.y);
    r = Math.max(r, p.x);
    b = Math.max(b, p.y);
  }
  return [l, t, r, b];
}

// `roadReach`: the road's centreline to the back of its pavement.
export function crossing(road: Street, rail: Street, roadReach: number): Point[] {
  const hits: Point[] = [];
  const trackHalf = types.rail.half + verge('rail');
  for (const [i, a] of road.rows.entries()) {
    const b = road.rows[i + 1];
    if (b === undefined) {
      break;
    }
    const ab = sub(b.p, a.p);
    for (const [j, c] of rail.rows.entries()) {
      const d = rail.rows[j + 1];
      if (d === undefined) {
        break;
      }
      const cd = sub(d.p, c.p);
      const determinant = cross(ab, cd);
      if (Math.abs(determinant) < 1e-8) {
        continue;
      }
      const diff = sub(c.p, a.p);
      const t = cross(diff, cd) / determinant;
      const u = cross(diff, ab) / determinant;
      if (t < -1e-8 || t > 1 + 1e-8 || u < -1e-8 || u > 1 + 1e-8) {
        continue;
      }
      const p = mix(a.p, b.p, t);
      // Adjacent sample chords can report the same crossing on their common endpoint.
      if (hits.some((q) => length(sub(p, q)) < 1e-5)) {
        continue;
      }
      const sin = Math.abs(determinant) / (length(ab) * length(cd));
      const hasRoom = (street: Street, s: number, across: number): boolean =>
        Math.min(s - required(street.rows[0]).s, required(street.rows.at(-1)).s - s) >
        across / sin + 0.5;
      if (
        sin < 0.5 - 1e-8 ||
        !hasRoom(road, a.s + (b.s - a.s) * t, trackHalf) ||
        !hasRoom(rail, c.s + (d.s - c.s) * u, roadReach)
      ) {
        throw new Error('Cross at 30° or more and extend both lines beyond the crossing.');
      }
      hits.push(p);
    }
  }
  return hits;
}

let serials = 0;

/** The next number to tell a shape apart by. */
export function nextSerial(): number {
  return serials++;
}
