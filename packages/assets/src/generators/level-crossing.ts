import { Matrix4 } from 'three';
import { rotateX } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { box, cylinder } from '../kit/shapes.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';

/**
 * A railway level crossing's kerbside post, in the traffic lights' style:
 * graphite, a black board with a thin pale rim, a St Andrew's cross on top,
 * twin red lenses that flash in turn, and a barrier whose red and white boom
 * swings down across the road. The post stands at the origin by the kerb,
 * the road at +x and its traffic coming from +y, so the lenses and the cross
 * face +y and the boom reaches out along +x.
 *
 * Models only: nothing in the city places one yet (it has no street-level
 * rail). `down` shows the boom across and the left lens lit, as when a train
 * is due; `up` the boom raised and the lenses dark. Without either, the seed
 * picks a moment as the boom swings, and the lens lit then.
 */

export const LEVEL_CROSSING_STATES = ['down', 'up'] as const;
export type LevelCrossingState = (typeof LEVEL_CROSSING_STATES)[number];

const graphite: Paint = { color: srgb(0x22262b) };
const black: Paint = { color: srgb(0x101214) };
/** The traffic lights' rim: on metal, so lamps light it and it never glows by itself. */
const rim: Paint = { color: srgb(0x4e4d49) };
const white: Paint = { color: srgb(0xd8d6cf) };
const red: Paint = { color: srgb(0xb8241a) };
/** A lit lens and the boom's lamps: the traffic lights' red. */
const RED = 0xff2a1a;
const smoked: Paint = { color: srgb(0x1a0806) };

const POST = 3.4;
/** The lens bar's centre and the lenses' spacing, radius. */
const LENS_Z = 2.1;
const LENS_APART = 0.62;
const LENS_RADIUS = 0.13;
/** The boom's pivot, its length, thickness and the width of each band. */
const PIVOT = { x: 0.45, y: -0.3, z: 1.0 } as const;
const BOOM = 6;
const BOOM_THICK = 0.11;
const BAND = 0.5;

export function levelCrossing(seed: number, state?: LevelCrossingState): AssetBuild {
  const random = new Random(seed);
  const raised = state === 'down' ? 0 : state === 'up' ? 1 : random.range(0, 0.95);
  const lit = state === 'up' ? -1 : state === 'down' ? 0 : random.int(0, 1);
  const b = new AssetBuilder();
  b.add('metal', box(0.14, 0.14, POST, graphite, 0.01), place(0, 0, 0));
  b.add('metal', box(0.3, 0.3, 0.08, graphite), place(0, 0, 0));
  addCross(b);
  addLenses(b, lit);
  addBarrier(b, raised);
  return b.build();
}

/** The St Andrew's cross: two white boards with red edges, crossed at 45° on the post's top. */
function addCross(b: AssetBuilder): void {
  const z = POST - 0.45;
  for (const angle of [Math.PI / 4, -Math.PI / 4]) {
    const at = place(0, 0.1, z).multiply(new Matrix4().makeRotationY(angle));
    b.add('paint', box(1.25, 0.02, 0.2, red), at.clone().multiply(place(0, 0, -0.1)));
    b.add('paint', box(1.17, 0.024, 0.12, white), at.clone().multiply(place(0, 0.002, -0.06)));
  }
}

/** The bar across the post with a lens at each end, each in a hooded housing on a black board; lens `lit` glows (-1: none). */
function addLenses(b: AssetBuilder, lit: number): void {
  const width = LENS_APART + 0.42;
  const height = 0.42;
  b.add('metal', box(width, 0.02, height, black), place(0, 0.09, LENS_Z - height / 2));
  const front = 0.104;
  for (const z of [LENS_Z + height / 2 + 0.015, LENS_Z - height / 2 - 0.015]) {
    b.add('metal', box(width + 0.06, 0.022, 0.03, rim), place(0, front, z - 0.015));
  }
  for (const x of [width / 2 + 0.015, -width / 2 - 0.015]) {
    b.add('metal', box(0.03, 0.022, height, rim), place(x, front, LENS_Z - height / 2));
  }
  [-1, 1].forEach((side, k) => {
    const x = (side * LENS_APART) / 2;
    b.add(
      'metal',
      cylinder(0.17, 0.16, black, 16),
      place(x, 0.1, LENS_Z).multiply(rotateX(-Math.PI / 2)),
    );
    // A hood over the top half of the lens.
    b.add('metal', box(0.36, 0.18, 0.014, black), place(x, 0.34, LENS_Z + 0.17));
    const on = k === lit;
    b.add(
      on ? 'glow' : 'paint',
      cylinder(LENS_RADIUS, 0.01, on ? { color: light(RED, 30) } : smoked, 16),
      place(x, 0.26, LENS_Z).multiply(rotateX(-Math.PI / 2)),
    );
  });
}

/** The drive box behind the post and the boom on it, `raised` 0 down across the road to 1 upright. */
function addBarrier(b: AssetBuilder, raised: number): void {
  const down = raised < 1;
  b.add('metal', box(0.4, 0.36, 1.15, graphite, 0.02), place(PIVOT.x, PIVOT.y, 0));
  b.add('metal', box(0.06, 0.06, 0.06, rim), place(PIVOT.x, PIVOT.y + 0.2, PIVOT.z - 0.03));
  // The boom turns up about the pivot.
  const pivot = place(PIVOT.x, PIVOT.y + 0.24, PIVOT.z).multiply(
    new Matrix4().makeRotationY(raised * (-Math.PI / 2 + 0.03)),
  );
  const bands = Math.round(BOOM / BAND);
  for (let i = 0; i < bands; i++) {
    b.add(
      'paint',
      box(BAND, BOOM_THICK, BOOM_THICK, i % 2 === 0 ? red : white),
      pivot.clone().multiply(place((i + 0.5) * BAND, 0, -BOOM_THICK / 2)),
    );
  }
  // A counterweight behind the pivot, and three lamps along the top that glow till it is up.
  b.add('metal', box(0.5, 0.16, 0.22, graphite), pivot.clone().multiply(place(-0.3, 0, -0.11)));
  for (const along of [1.6, 3.6, BOOM - 0.25]) {
    b.add(
      down ? 'glow' : 'paint',
      box(0.07, 0.07, 0.05, down ? { color: light(RED, 6) } : smoked),
      pivot.clone().multiply(place(along, 0, BOOM_THICK / 2)),
    );
  }
}
