import type { Node } from 'three/webgpu';
import {
  abs,
  float,
  floor,
  Fn,
  fract,
  fwidth,
  hash,
  If,
  max,
  mix,
  mx_noise_float,
  smoothstep,
  step,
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
export const WALL_STYLES = { plain: 0, brick: 1, render: 2, stone: 3 } as const;
export type WallStyle = keyof typeof WALL_STYLES;

/** The style and the land-use pair a windows.w holds. */
export function splitPair(raw: Float): { style: Float; pair: Float } {
  const style = floor(raw.div(64).add(0.001));
  return { style, pair: raw.sub(style.mul(64)) };
}

/** Metres a pixel covers along the wall: past a few centimetres, brick courses are too fine to draw. */
function metresAPixel(wall: Node<'vec2'>): Float {
  return max(fwidth(wall.x), fwidth(wall.y));
}

/** 1 below `from`, 0 above `to`, a straight ramp between. */
function fade(v: Float, from: Float | number, to: Float | number): Float {
  return float(1).sub(smoothstep(from, to, v));
}

/** 1 below `width` from 0, softened by `aa` each side: a crisp but anti-aliased joint. */
function joint(v: Float, width: number, aa: Float): Float {
  return fade(v, aa.negate().add(width), aa.add(width));
}

/** Linear stone colours, as they sit on a wall (the albedo lift is applied to the vertex colour only). */
const MORTAR = vec3(...srgb(0x6a6358)).mul(1.4);
const STONE = vec3(...srgb(0x8a8272)).mul(1.6);
const PLINTH = vec3(...srgb(0x6a6762)).mul(1.4);
const PAINT = vec3(...srgb(0xa9a39a)).mul(1.5);

/** The derivatives brick needs, taken where every pixel of a quad runs: see dressedWall. */
interface BrickGrid {
  readonly cy: Float;
  readonly course: Float;
  readonly along: Float;
  readonly aaX: Float;
  readonly aaY: Float;
}

function brickGrid(x: Float, y: Float): BrickGrid {
  const cy = y.div(0.075).toVar();
  const course = floor(cy).toVar();
  const along = x.div(0.215).add(course.mul(0.5)).toVar();
  return {
    cy,
    course,
    along,
    aaX: fwidth(along).mul(0.7).toVar(),
    aaY: fwidth(cy).mul(0.7).toVar(),
  };
}

/**
 * Brick laid in stretcher bond: courses 7.5 cm high, bricks 21.5 cm long,
 * joints 9 mm, each brick its own tone and a little darker at its foot.
 * Past a few centimetres a pixel the joints and tones melt into an average,
 * so it never shows as blocks. Call it in a shader function: it only works
 * out the bricks where they show.
 */
function brickWork(base: Vec3Node, grid: BrickGrid, x: Float, y: Float, px: Float): Vec3Node {
  const { cy, course, along, aaX, aaY } = grid;
  const detail = fade(px, 0.012, 0.05).toVar();
  const far = base.mul(0.95).add(MORTAR.mul(0.06));
  const out = vec3(far).toVar();
  If(detail.greaterThan(0), () => {
    const id = floor(along).mul(17.3).add(course.mul(131.7));
    const rise = fract(cy);
    const run = fract(along);
    const mortar = max(joint(rise, 0.12, aaY), joint(run, 0.042, aaX));
    const tone = hash(id).mul(0.26).add(0.88);
    const burnt = float(1).sub(step(0.94, hash(id.add(7.7))).mul(0.28));
    const tint = mix(vec3(1, 0.97, 0.92), vec3(0.97, 1, 1.04), hash(id.add(3.3)));
    // A brick's lower edge sits in shadow, its top catches the light.
    const bevel = float(0.93).add(smoothstep(0.12, 0.45, rise).mul(0.07));
    // A faint grain in the faces, only where a pixel is finer than it.
    const grain = hash(
      floor(x.mul(140))
        .mul(7.1)
        .add(floor(y.mul(140)).mul(53.3)),
    )
      .mul(0.07)
      .add(0.965);
    const face = base
      .mul(tone)
      .mul(burnt)
      .mul(tint)
      .mul(bevel)
      .mul(mix(float(1), grain, fade(px, 0.004, 0.012)));
    const laid = mix(face, MORTAR, mortar);
    out.assign(mix(far, laid, detail));
  });
  return out;
}

/**
 * Smooth render: a soft large-scale mottle, a finer one, and a faint grain
 * that only shows once a pixel is fine enough; never a block. Call it in a
 * shader function: the finer layers are only worked out where they show.
 */
function renderWork(base: Vec3Node, x: Float, y: Float, px: Float): Vec3Node {
  const broad = mx_noise_float(vec3(x.mul(0.8), y.mul(0.8), 3.1)).mul(0.1);
  const fineFade = fade(px, 0.02, 0.1).toVar();
  const grainFade = fade(px, 0.002, 0.008).toVar();
  const finer = float(0).toVar();
  If(fineFade.greaterThan(0), () => {
    const mid = mx_noise_float(vec3(x.mul(2.9), y.mul(2.9), 7.3)).mul(0.055);
    const fine = mx_noise_float(vec3(x.mul(14), y.mul(14), 1.9)).mul(0.025);
    finer.assign(mid.mul(fineFade).add(fine.mul(fineFade)));
  });
  const grain = float(0).toVar();
  If(grainFade.greaterThan(0), () => {
    const speck = hash(
      floor(x.mul(260))
        .mul(7.1)
        .add(floor(y.mul(260)).mul(53.3)),
    )
      .sub(0.5)
      .mul(0.07);
    grain.assign(speck.mul(grainFade));
  });
  return base.mul(float(1).add(broad).add(finer).add(grain));
}

/** The derivatives dressed stone needs, taken where every pixel of a quad runs: see dressedWall. */
interface AshlarGrid {
  readonly cy: Float;
  readonly course: Float;
  readonly along: Float;
  readonly aaX: Float;
  readonly aaY: Float;
}

function ashlarGrid(x: Float, y: Float): AshlarGrid {
  const cy = y.div(0.32).toVar();
  const course = floor(cy).toVar();
  const along = x.div(0.7).add(course.mul(0.41)).toVar();
  return {
    cy,
    course,
    along,
    aaX: fwidth(along).mul(0.7).toVar(),
    aaY: fwidth(cy).mul(0.7).toVar(),
  };
}

/**
 * Dressed stone: courses 32 cm high, blocks about 70 cm long, each a shade apart, fine joints,
 * a little pitting. Call it in a shader function: it only works out the blocks where they show.
 */
function ashlarWork(base: Vec3Node, grid: AshlarGrid, x: Float, y: Float, px: Float): Vec3Node {
  const { cy, course, along, aaX, aaY } = grid;
  const detail = fade(px, 0.01, 0.06).toVar();
  const out = vec3(base).toVar();
  If(detail.greaterThan(0), () => {
    const id = floor(along).mul(13.1).add(course.mul(97.3));
    const joints = max(joint(fract(cy), 0.014, aaY), joint(fract(along), 0.01, aaX));
    const tone = hash(id).mul(0.16).add(0.92);
    const pitting = mx_noise_float(vec3(x.mul(11), y.mul(11), hash(id).mul(9)))
      .mul(0.05)
      .add(1);
    const face = base.mul(tone).mul(mix(float(1), pitting, fade(px, 0.01, 0.05)));
    out.assign(mix(base, mix(face, face.mul(0.55), joints), detail));
  });
  return out;
}

/**
 * A wall's colour in a dressed style: `base` is the lifted vertex colour.
 * Each style works out only its own look, and fine detail only where a pixel
 * can show it; the derivatives are all taken first, so every pixel of a quad
 * still has them where the styles or the detail change.
 */
export function dressedWall(
  base: Vec3Node,
  wall: Node<'vec2'>,
  style: Float,
  floorHeight: Float,
  ground: Float,
): Vec3Node {
  return Fn(() => {
    const b = base.toVar();
    const x = wall.x.toVar();
    const y = wall.y.toVar();
    const brick = step(0.5, style).mul(step(style, 1.5)).toVar();
    const render = step(1.5, style).mul(step(style, 2.5)).toVar();
    const stone = step(2.5, style).toVar();
    const px = metresAPixel(wall).toVar();
    const grid = brickGrid(x, y);
    const blocks = ashlarGrid(x, y);
    const body = vec3(b).toVar();
    If(brick.add(render).add(stone).greaterThan(0), () => {
      const look = vec3(0, 0, 0).toVar();
      If(render.greaterThan(0), () => {
        look.assign(renderWork(b, x, y, px));
      })
        .ElseIf(stone.greaterThan(0), () => {
          look.assign(ashlarWork(b, blocks, x, y, px));
        })
        .Else(() => {
          look.assign(brickWork(b, grid, x, y, px));
        });
      // Weather on either: rain runs down in streaks, and the foot is dirty with splash.
      const run = smoothstep(0.35, 0.9, mx_noise_float(vec3(x.mul(5.5), y.mul(0.45), 9.1)));
      const foot = fade(y.sub(ground), 0, 1.4).toVar();
      const splash = float(0).toVar();
      If(foot.greaterThan(0), () => {
        const dirt = mx_noise_float(vec3(x.mul(1.7), y.mul(3), 4.4))
          .mul(0.5)
          .add(0.5);
        splash.assign(foot.mul(dirt.mul(0.18).add(0.1)));
      });
      body.assign(
        look.mul(
          float(1)
            .sub(run.mul(render.mul(0.1).add(0.12)))
            .sub(splash),
        ),
      );
    });
    // A pale string course at each floor on brick, a plinth at the foot of either.
    const aa = px.min(0.04);
    const rel = y.sub(ground).div(floorHeight.max(1));
    const nearFloor = abs(rel.sub(floor(rel.add(0.5)))).mul(floorHeight.max(1));
    const floors = step(0.5, floor(rel.add(0.5)));
    const belt = fade(nearFloor, float(0.1).sub(aa), float(0.1).add(aa)).mul(floors).mul(brick);
    const plinth = fade(y, float(0.5).sub(aa), float(0.5).add(aa)).mul(brick.add(render));
    return mix(mix(body, STONE, belt), PLINTH, plinth);
  })();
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
