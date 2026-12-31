import { required } from './math.ts';
import type { Station } from './math.ts';
import { groundAt } from './terrain.ts';
import type { Terrain } from './terrain.ts';
import type { RoadType } from './network.ts';
import type { Profile } from './elevation.ts';
import { easing, maxGrade, snapGrade } from './elevation.ts';

// Ground lines already worked out, by the rows they ran along. Rows are only shared between
// layouts through a LayoutMemo, which hands out the same rows for the same curve and never
// changes them, so a line is reused only for the same rows, span, ends, type and terrain.
export const grounds = new WeakMap<
  Station[],
  {
    terrain: Terrain;
    from: number;
    to: number;
    ends: readonly [number, number];
    type: RoadType;
    line: Profile;
  }[]
>();

export function groundLine(
  terrain: Terrain,
  rows: Station[],
  from: number,
  to: number,
  ends: readonly [number, number],
  type: RoadType,
): Profile {
  let known = grounds.get(rows);
  const hit = known?.find(
    (k) =>
      k.terrain === terrain &&
      Object.is(k.from, from) &&
      Object.is(k.to, to) &&
      Object.is(k.ends[0], ends[0]) &&
      Object.is(k.ends[1], ends[1]) &&
      k.type === type,
  );
  if (hit !== undefined) return hit.line;
  const line = freshGroundLine(terrain, rows, from, to, ends, type);
  if (known === undefined) {
    known = [];
    grounds.set(rows, known);
  }
  // A few per rows: a road whose ends move again and again keeps only its latest.
  if (known.length >= 4) known.shift();
  known.push({ terrain, from, to, ends: [ends[0], ends[1]], type, line });
  return line;
}

// The ground a road runs on, from `from` to `to` along its rows: the terrain where it is gentle
// enough, else the gentlest line at the snap grade that clears it, so the road bridges a dip
// instead of following it down. It starts and ends on the ground at its two nodes, climbing at up
// to the grade limit where a node sits right by a slope.
export function freshGroundLine(
  terrain: Terrain,
  rows: Station[],
  from: number,
  to: number,
  ends: readonly [number, number],
  type: RoadType,
): Profile {
  const ds = 2;
  const n = Math.max(2, Math.ceil((to - from) / ds) + 1);
  const step = (to - from) / (n - 1);
  const ground = new Float64Array(n);
  let r = 0;
  for (let i = 0; i < n; i++) {
    const s = from + i * step;
    while (r < rows.length - 2 && required(rows[r + 1]).s < s) r++;
    const a = required(rows[r]);
    const b = required(rows[r + 1] ?? a);
    const u = b.s === a.s ? 0 : Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)));
    ground[i] = groundAt(terrain, {
      x: a.p.x + (b.p.x - a.p.x) * u,
      y: a.p.y + (b.p.y - a.p.y) * u,
    });
  }
  // The lowest line over the ground that never falls faster than the snap grade, walking either
  // way: it fills every dip with a gentle sag, and stands off every slope steeper than that.
  const g = snapGrade(type) * step;
  const forward = Float64Array.from(ground);
  const back = Float64Array.from(ground);
  for (let i = 1; i < n; i++)
    forward[i] = Math.max(required(forward[i]), required(forward[i - 1]) - g);
  for (let i = n - 2; i >= 0; i--) back[i] = Math.max(required(back[i]), required(back[i + 1]) - g);
  // Off the ground, it bridges a valley: a stretch whose ground falls more than a metre below the
  // ground where it leaves and lands. A steady climb steeper than the snap grade isn't one, and
  // the road climbs it on the ground; so is a stretch that runs off the road's end.
  const clear = Float64Array.from(ground);
  for (let i = 0; i < n;) {
    const over = (k: number): boolean =>
      Math.max(required(forward[k]), required(back[k])) > required(ground[k]) + 0.01;
    if (!over(i)) {
      i++;
      continue;
    }
    let end = i;
    while (end + 1 < n && over(end + 1)) end++;
    if (i > 0 && end < n - 1) {
      let floor = Infinity;
      for (let k = i; k <= end; k++) floor = Math.min(floor, required(ground[k]));
      const lands = Math.min(required(ground[i - 1]), required(ground[end + 1]));
      if (floor < lands - 1) {
        for (let k = i; k <= end; k++) clear[k] = Math.max(required(forward[k]), required(back[k]));
      }
    }
    i = end + 1;
  }
  // Ground steeper than the limit the road can't follow at all: it clears that in the air too.
  const G = maxGrade(type);
  for (let i = 1; i < n; i++)
    clear[i] = Math.max(required(clear[i]), required(clear[i - 1]) - G * step);
  for (let i = n - 2; i >= 0; i--)
    clear[i] = Math.max(required(clear[i]), required(clear[i + 1]) - G * step);
  // Pinned to its ends, leaving and arriving at no more than the grade limit. Ends too far apart
  // in height for that still meet it, by a straight climb steeper than the limit: a step at
  // either end would be worse, and the layout reports it (see checkGrades).
  const [ha, hb] = ends;
  const strained = Math.abs(ha - hb) > G * (to - from) + 1e-6;
  const line = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = i * step;
    const b = (n - 1 - i) * step;
    line[i] = strained
      ? ha + ((hb - ha) * i) / (n - 1)
      : Math.min(ha + G * a, hb + G * b, Math.max(required(clear[i]), ha - G * a, hb - G * b));
  }
  // Ease the kinks: the average over a window that shrinks toward the pinned ends.
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = required(sums[i]) + required(line[i]);
  const reach = Math.max(0, Math.round(easing(type) / 2 / step));
  const eased = line.map((_, i) => {
    const k = Math.min(reach, i, n - 1 - i);
    return (required(sums[i + k + 1]) - required(sums[i - k])) / (2 * k + 1);
  });
  const index = (s: number): [number, number] => {
    const f = Math.max(0, Math.min(n - 1, (s - from) / step));
    const i = Math.min(n - 2, Math.floor(f));
    return [i, f - i];
  };
  const at = (s: number): number => {
    const [i, u] = index(s);
    return required(eased[i]) * (1 - u) + required(eased[i + 1]) * u;
  };
  const grade = (s: number): number => {
    const [i] = index(s);
    return (required(eased[i + 1]) - required(eased[i])) / step;
  };
  const flat = eased.every((h) => Math.abs(h - required(eased[0])) < 1e-6);
  // Its curvature is the easing's business; vertical curve checks are for the set heights.
  return { start: from, length: to - from, at, grade, bend: () => 0, flat, strained };
}
