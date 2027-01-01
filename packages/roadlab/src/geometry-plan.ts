import { PortableMath } from './portable-math.ts';
import {
  cross,
  dot,
  frame,
  hasBendRadius,
  length,
  mul,
  normal,
  required,
  stations,
  sub,
} from './math.ts';
import type { Curve, Point } from './math.ts';
import { sameNetwork, types, verge } from './network.ts';
import type { RoadType } from './network.ts';
import { mixHash } from './memo.ts';
import type { CornerPlan, NodePlan, Shape } from './memo.ts';
import type { Arm } from './geometry.ts';
import { radius, roadBendRadius, tau } from './geometry.ts';
import { checkWidth, nextSerial } from './geometry-sweep.ts';

export function sameCurve(a: Curve, b: Curve): boolean {
  for (let k = 0; k < 4; k++) {
    const p = a[k];
    const q = b[k];
    if (p === undefined || q === undefined || !Object.is(p.x, q.x) || !Object.is(p.y, q.y)) {
      return false;
    }
  }
  return true;
}

export function curveHash(curve: Curve, type: RoadType): number {
  let h = 0x811c9dc5 ^ type.length ^ (type.charCodeAt(0) << 8);
  for (const { x, y } of curve) {
    h = mixHash(mixHash(h, x), y);
  }
  return h;
}

// A road's samples, end directions and the rules its curve breaks on its own.
export function makeShape(curve: Curve, type: RoadType, hash: number): Shape {
  const samples = stations(curve, type === 'rail' ? 0.5 : 2);
  const handles: [boolean, boolean] = [false, false];
  const dirs = ([true, false] as const).map((start, end) => {
    let dir = mul(frame(curve, start ? 0 : 1).dir, start ? 1 : -1);
    if (length(dir) < 0.5) {
      handles[end] = true;
      const chord = sub(curve[start ? 3 : 0], curve[start ? 0 : 3]);
      dir = mul(chord, 1 / Math.max(1e-9, length(chord)));
    }
    return dir;
  }) as [Point, Point];
  return {
    serial: nextSerial(),
    round: 0,
    hash,
    curve: curve.map(({ x, y }) => ({ x, y })) as unknown as Curve,
    type,
    samples,
    length: required(samples[samples.length - 1]).s,
    dirs,
    handles,
    wide: types[type].lanes >= 4 && !hasBendRadius(curve, roadBendRadius(type)),
    tight: !checkWidth(samples, types[type].half + verge(type)),
  };
}

// What the roads meeting at a node make of it: corners, a bend or a transition, and how far each
// arm is trimmed back. Arms are numbered by their place in `list`, which is the order they arrive.
export function planNode(
  shapes: Shape[],
  starts: boolean[],
  hash: number,
  key: number[],
): NodePlan {
  const list: Arm[] = shapes.map((shape, id) => {
    const start = required(starts[id]);
    const dir = required(shape.dirs[start ? 0 : 1]);
    return {
      id,
      start,
      dir,
      angle: PortableMath.atan2(dir.y, dir.x),
      half: types[shape.type].half,
      type: shape.type,
      trim: 0,
      junction: false,
    };
  });
  const arms = list.slice();
  const plan: NodePlan = {
    serial: nextSerial(),
    round: 0,
    hash,
    key,
    trims: [],
    junction: [],
    partner: list.map(() => -1),
    many: list.length >= 3,
    problems: [],
  };
  const done = (): NodePlan => {
    plan.trims = arms.map((arm) => arm.trim);
    plan.junction = arms.map((arm) => arm.junction);
    return plan;
  };
  const fail = (message: string, roads: number[] = []): void => {
    plan.problems.push({ message, roads });
  };
  list.sort((a, b) => a.angle - b.angle);
  const [a, b] = list as [Arm, Arm, ...Arm[]];
  const type = a.type;
  if (list.some((arm) => !sameNetwork(arm.type, type))) {
    fail('A level crossing does not join railway and road nodes.');
    return done();
  }
  if (type === 'rail' && list.length > 2) {
    fail('For a rail switch, leave a gap and use Tram → Link tracks.');
    return done();
  }
  if (list.length === 2) {
    plan.partner[a.id] = b.id;
    plan.partner[b.id] = a.id;
    const turn = PortableMath.acos(Math.max(-1, Math.min(1, -dot(a.dir, b.dir))));
    if (b.type !== type) {
      if (turn > Math.PI / 6 + 1e-8) {
        fail(
          'Change road type on a gentler stretch (30° or less). Keep the same type through the bend.',
          [a.id, b.id],
        );
      }
    } else if (turn > Math.PI - Math.PI / 12) {
      // Too sharp to round: falls through to the corners below, which report it.
    } else {
      if (turn > 1e-5) {
        // Round the corner on the centreline, then sweep the whole road over it.
        const bendRadius = type === 'rail' ? 10 : roadBendRadius(type);
        a.trim = b.trim = bendRadius * PortableMath.tan(turn / 2);
        plan.bend = {
          a: a.id,
          b: b.id,
          type,
          handle: ((4 * bendRadius) / 3) * PortableMath.tan(turn / 4),
        };
      }
      return done();
    }
  }
  plan.corners = list.map((a, i): CornerPlan => {
    const b = required(list[(i + 1) % list.length]);
    let gap = b.angle - a.angle + (i === list.length - 1 ? tau : 0);
    if (gap < Math.PI / 12) {
      fail('Roads need at least 15° between approaches.', [a.id, b.id]);
      gap = Math.PI / 12;
    }
    let from = 6;
    let to = 6;
    let handle = 3.5;
    let outerHandle = handle;
    if (gap < Math.PI - 0.12) {
      // Intersect the facing kerb rays, then advance by the fillet tangent length.
      const diff = sub(mul(normal(b.dir), -b.half), mul(normal(a.dir), a.half));
      const sin = cross(a.dir, b.dir);
      const advance = radius / PortableMath.tan(gap / 2);
      from = Math.max(2, cross(diff, b.dir) / sin + advance);
      to = Math.max(2, cross(diff, a.dir) / sin + advance);
      handle = ((4 * radius) / 3) * PortableMath.tan((Math.PI - gap) / 4);
      // The back of the pavement rounds about the kerb's centre, by the two pavements' mean width.
      const pavement = (verge(a.type) + verge(b.type)) / 2;
      outerHandle = (handle * Math.max(0, radius - pavement)) / radius;
    }
    a.trim = Math.max(a.trim, from);
    b.trim = Math.max(b.trim, to);
    a.junction = b.junction = list.length >= 3;
    return { a: a.id, b: b.id, from, to, handle, outerHandle };
  });
  plan.ring = list.map(({ id }) => id);
  return done();
}
