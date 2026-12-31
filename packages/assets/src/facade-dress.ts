import type { Node } from 'three/webgpu';
import {
  abs,
  float,
  floor,
  fract,
  fwidth,
  hash,
  length,
  max,
  mix,
  smoothstep,
  step,
  vec2,
  vec3,
} from 'three/tsl';
import { hash3 } from './material-nodes.ts';
import { srgb } from './palette.ts';

/**
 * How the facade shader dresses a house's wall: courses of brick or a plain
 * render, a pale string course at each floor, a stone plinth, painted frames
 * and sills round the windows, and a warm wash at the foot of the wall at
 * night. The wall's style rides in the windows attribute's fourth value, 64
 * times the style on top of the land-use pair (see `usePair`); style 0 is
 * the plain wall every other building has.
 */

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

/** The wall styles a generator can ask for. */
export const WALL_STYLES = { plain: 0, brick: 1, render: 2 } as const;
export type WallStyle = keyof typeof WALL_STYLES;

/** The style and the land-use pair a windows.w holds. */
export function splitPair(raw: Float): { style: Float; pair: Float } {
  const style = floor(raw.div(64).add(0.001));
  return { style, pair: raw.sub(style.mul(64)) };
}

/** Metres a pixel covers: past a few centimetres, brick courses are too fine to draw. */
function metresAPixel(wall: Node<'vec2'>): Float {
  return fwidth(wall.y);
}

/** Linear stone colours, as they sit on a wall (the albedo lift is applied to the vertex colour only). */
const MORTAR = vec3(...srgb(0x6a6358)).mul(1.4);
const STONE = vec3(...srgb(0x8a8272)).mul(1.6);
const PLINTH = vec3(...srgb(0x6a6762)).mul(1.4);
const PAINT = vec3(...srgb(0xa9a39a)).mul(1.5);

/** A wall's colour in a dressed style: `base` is the lifted vertex colour. */
export function dressedWall(
  base: Vec3Node,
  wall: Node<'vec2'>,
  style: Float,
  floorHeight: Float,
  ground: Float,
): Vec3Node {
  const brick = step(0.5, style).mul(step(style, 1.5));
  const render = step(1.5, style).mul(step(style, 2.5));
  const { x, y } = wall;
  // Courses 7.5 cm high, bricks 21.5 cm long, each row half a brick along.
  const course = floor(y.div(0.075));
  const along = x.div(0.215).add(course.mul(0.5));
  const tone = hash(floor(along).mul(17.3).add(course.mul(131.7)))
    .mul(0.34)
    .add(0.83);
  const inMortar = max(step(fract(y.div(0.075)), 0.15), step(fract(along), 0.05));
  const blur = smoothstep(0.02, 0.055, metresAPixel(wall));
  const laid = mix(
    mix(base.mul(tone), MORTAR, inMortar),
    base.mul(0.95).add(MORTAR.mul(0.06)),
    blur,
  );
  // Render is plain; a faint mottle stands in for its trowel marks.
  const mottle = hash(
    floor(x.mul(3))
      .mul(7.1)
      .add(floor(y.mul(3)).mul(53.3)),
  )
    .mul(0.1)
    .add(0.95);
  const rendered = base.mul(mottle);
  const body = mix(base, mix(laid, rendered, render), brick.add(render));
  // A pale string course at each floor on brick, a plinth at the foot of either.
  const rel = y.sub(ground).div(floorHeight);
  const nearFloor = abs(rel.sub(floor(rel.add(0.5)))).mul(floorHeight);
  const floors = step(0.5, floor(rel.add(0.5)));
  const belt = step(nearFloor, 0.1).mul(floors).mul(brick);
  const plinth = step(y, 0.5).mul(brick.add(render));
  return mix(mix(body, STONE, belt), PLINTH, plinth);
}

/** The painted frame and sill colour, for a wall with a style. */
export const FRAME = PAINT;

/**
 * A dressed wall's warm wash by night: the entrance lights and uplighters
 * at the foot of the wall, a lamp or two along each wall.
 */
export function footLight(wall: Node<'vec2'>, style: Float, ground: Float, seed: Float): Vec3Node {
  const dressed = step(0.5, style);
  const spacing = float(3.4);
  const section = floor(wall.x.div(spacing));
  const mid = fract(wall.x.div(spacing)).sub(0.5);
  const on = step(hash3(section, float(3), seed), 0.55);
  const spot = smoothstep(0.42, 0.04, abs(mid)).mul(on);
  const up = smoothstep(1.7, 0.15, wall.y.sub(ground));
  return vec3(1, 0.5, 0.2).mul(spot.mul(up).mul(dressed).mul(0.32));
}

/**
 * Someone standing in a lit window, as a dark shape on its bright pane:
 * head and shoulders, seen only near enough to read. 0 clear, 1 dark.
 * `across` and `up` are 0 to 1 over the pane, `wide` and `tall` its size in
 * metres, `pick` 0 to 1 where along it they stand.
 */
export function silhouette(
  across: Float,
  up: Float,
  seen: Float,
  pick: Float,
  wide: Float,
  tall: Float,
): Float {
  const dx = across.sub(pick.mul(0.5).add(0.25)).mul(wide);
  const head = step(length(vec2(dx, up.sub(0.44).mul(tall))), 0.11);
  const body = step(length(vec2(dx.div(0.3), up.sub(0.08).mul(tall).div(0.26))), 1);
  return max(head, body).mul(seen);
}
