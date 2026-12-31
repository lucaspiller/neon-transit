import { atDistance, length, mul, offset, required, stations, sub } from './math.ts';
import type { Curve, Point } from './math.ts';
import { verge } from './network.ts';
import type { CornerPlan, NodePiece, NodePlan, Shape } from './memo.ts';
import { sidewalk } from './geometry.ts';
import { checkWidth, sweep } from './geometry-sweep.ts';

// An arm as the surfaces at a node see it: its road's shape and its trim once streets are cut.
export interface Reach {
  shape: Shape;
  start: boolean;
  trim: number;
  half: number;
}

export function at(arm: Reach, distance: number, width: number): { p: Point; dir: Point } {
  const { curve, samples, length: total } = arm.shape;
  const row = atDistance(curve, samples, arm.start ? distance : total - distance);
  const dir = mul(row.dir, arm.start ? 1 : -1);
  return { p: offset(row.p, dir, width), dir };
}

export function edge(arm: Reach, from: number, to: number, width: number): Point[] {
  const rows = arm.shape.samples;
  const total = arm.shape.length;
  const out = [at(arm, from, width).p];
  for (let k = 0; k < rows.length; k++) {
    const s = arm.start ? required(rows[k]).s : total - required(rows[rows.length - 1 - k]).s;
    if (s > from && s < to) {
      out.push(at(arm, s, width).p);
    }
  }
  out.push(at(arm, to, width).p);
  return out;
}

export function corner(c: CornerPlan, arms: Reach[], outer: boolean): Point[] {
  // The kerb, or the back of the pavement.
  const extra = outer ? sidewalk : 0;
  const armA = required(arms[c.a]);
  const armB = required(arms[c.b]);
  const widthA = armA.half + extra;
  const widthB = -(armB.half + extra);
  const a = at(armA, c.from, widthA);
  const b = at(armB, c.to, widthB);
  const handle = outer ? c.outerHandle : c.handle;
  const curve: Curve = [a.p, sub(a.p, mul(a.dir, handle)), sub(b.p, mul(b.dir, handle)), b.p];
  // Edge a from the far end back to the corner, the fillet, then edge b out from it.
  const before = edge(armA, c.from, armA.trim, widthA);
  const out: Point[] = [];
  for (let k = before.length - 1; k >= 1; k--) {
    out.push(required(before[k]));
  }
  for (const { p } of stations(curve)) {
    out.push(p);
  }
  const after = edge(armB, c.to, armB.trim, widthB);
  for (let k = 1; k < after.length; k++) {
    out.push(required(after[k]));
  }
  return out;
}

export const seamAt = (arm: Reach): number => (arm.start ? arm.trim : arm.shape.length - arm.trim);

// The surface at a node: a bend, a transition or a junction, from its plan and its arms.
export function makeNodePiece(plan: NodePlan, arms: Reach[], round: number): NodePiece {
  const trims = arms.map((arm) => arm.trim);
  if (plan.bend !== undefined) {
    const { type, handle } = plan.bend;
    const a = required(arms[plan.bend.a]);
    const b = required(arms[plan.bend.b]);
    const start = at(a, a.trim, 0);
    const end = at(b, b.trim, 0);
    const rows = stations(
      [start.p, sub(start.p, mul(start.dir, handle)), sub(end.p, mul(end.dir, handle)), end.p],
      type === 'rail' ? 0.5 : 2,
    );
    return {
      round,
      plan,
      trims,
      surface: sweep(rows, type),
      corners: [],
      rows,
      curve: undefined,
      seams: [seamAt(a), seamAt(b)],
      tight: !checkWidth(rows, a.half + verge(type)),
    };
  }
  const corners = plan.corners ?? [];
  const kerbs = corners.map((c) => corner(c, arms, false));
  const surface = {
    kerbs,
    asphalt: kerbs.flat(),
    pavement: corners.flatMap((c) => corner(c, arms, true)),
  };
  const first = required(corners[0]);
  const a = required(arms[first.a]);
  const b = required(arms[first.b]);
  if (plan.many) {
    return {
      round,
      plan,
      trims,
      surface,
      corners: kerbs,
      rows: [],
      curve: undefined,
      seams: [0, 0],
      tight: false,
    };
  }
  const start = at(a, a.trim, 0);
  const end = at(b, b.trim, 0);
  const handle = length(sub(end.p, start.p)) / 3;
  const curve: Curve = [
    start.p,
    sub(start.p, mul(start.dir, handle)),
    sub(end.p, mul(end.dir, handle)),
    end.p,
  ];
  return {
    round,
    plan,
    trims,
    surface,
    corners: kerbs,
    rows: stations(curve, 0.75),
    curve,
    seams: [seamAt(a), seamAt(b)],
    tight: false,
  };
}
