import { srgb } from '@neon-transit/assets';
import type { Node, UniformNode } from 'three/webgpu';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  exp,
  float,
  floor,
  length,
  max,
  min,
  mix,
  mod,
  positionWorld,
  select,
  smoothstep,
  step,
  vec2,
  vec3,
} from 'three/tsl';
import { Light } from '@neon-transit/sim';
import { Shape } from './placement.ts';

/**
 * The lenses' material. Per head (instance) `signalState`: x the light it
 * shows (sim's Light), y its Shape; for a countdown, x the seconds left.
 * Only the lit lens glows; the others are smoked glass with a sheen.
 */

type Float = Node<'float'>;
type Vec3 = Node<'vec3'>;

export const SIGNAL_COLORS = {
  red: srgb(0xff2a1a),
  amber: srgb(0xffa21a),
  green: srgb(0x1ee6a0),
  tram: srgb(0xdff4ff),
} as const;
/**
 * The red lens's colour by day and at dusk: hardly any green, as ACES turns a bright red with any
 * green in it orange. Night keeps SIGNAL_COLORS.red; between them it blends with daylight.
 */
const RED_DAY = srgb(0xff0600);

/**
 * How bright a lit lens is by night and by day, up close (the bloom takes
 * luminance over 0.85). By day a lit lens barely blooms: lit glass, not a glow.
 */
const NIGHT_GAIN = 30;
const DAY_GAIN = 2.5;
/**
 * A lens's gain fades with distance from the camera to this share between
 * these metres, so a junction seen from a block away is not a ball of bloom.
 */
const LENS_NEAR = 50;
const LENS_FAR = 300;
const LENS_FAR_NIGHT = 0.3;
const LENS_FAR_DAY = 0.7;
/**
 * The far points: their colour's gain (low, so a city's worth of them doesn't
 * bloom into confetti), how opaque they are near the camera (the rest is the
 * road behind showing through) and how far toward grey they go by day.
 */
const POINT_NIGHT = 2.2;
const POINT_DAY = 1.4;
const POINT_ALPHA_NIGHT = 0.85;
const POINT_ALPHA_DAY = 0.8;
const POINT_GREY_DAY = 0.3;
const COUNTDOWN_GAIN = 9;
/** A walkers' figure's share of a lens's gain. */
const WALK_DIM = 0.4;
/** Metres over which a far point fades to a third: further than the fog takes buildings. */
const POINT_FADE = 2000;

const is = (a: Float, b: number): Float => float(1).sub(step(0.5, abs(a.sub(b))));
const inside = (a: Float, lo: number, hi: number): Float => step(lo, a).mul(step(a, hi));
const rgb = (c: readonly number[]): Vec3 => vec3(c[0] ?? 0, c[1] ?? 0, c[2] ?? 0);
/**
 * `night` at day 0 to `day` at 1, evenly in log space (night^(1-d) * day^d), so dusk sits at
 * the geometric middle rather than over half the night's brightness.
 */
const blend = (night: number, day: number, d: Float): Float =>
  float(night).mul(exp(d.mul(Math.log(day / night))));

/** Which lens glows for `light`: red, amber, green, each 0 or 1. */
function lit(light: Float): [Float, Float, Float] {
  const red = is(light, Light.red).add(is(light, Light.redAmber));
  const amber = is(light, Light.amber).add(is(light, Light.redAmber));
  return [red, amber, is(light, Light.green)];
}

/** An arrow pointing up +v in (u, v), -1 to 1. */
function arrow(u: Float, v: Float): Float {
  const shaft = step(abs(u), 0.17).mul(inside(v, -0.78, 0.1));
  const head = inside(v, -0.05, 0.8).mul(step(abs(u), float(0.8).sub(v).mul(0.85)));
  return max(shaft, head);
}

/** Distance from (u, v) to the segment a-b. */
function segment(
  u: Float,
  v: Float,
  a: readonly [number, number],
  b: readonly [number, number],
): Float {
  const p = vec2(u.sub(a[0]), v.sub(a[1]));
  const d = vec2(b[0] - a[0], b[1] - a[1]);
  const h = p.dot(d).div(d.dot(d)).clamp(0, 1);
  return length(p.sub(d.mul(h)));
}

/** Strokes of width w along each a-b, and a head: a figure in (u, v), -1 to 1. */
function figure(
  u: Float,
  v: Float,
  head: readonly [number, number],
  strokes: readonly (readonly [readonly [number, number], readonly [number, number], number])[],
): Float {
  const parts = strokes.map(([a, b, w]) => step(segment(u, v, a, b), w));
  return parts.reduce<Float>(
    (sum, part) => max(sum, part),
    step(length(vec2(u.sub(head[0]), v.sub(head[1]))), 0.17),
  );
}

/** The walkers' red: standing, arms down. */
const standing = (u: Float, v: Float): Float =>
  figure(
    u,
    v,
    [0, 0.64],
    [
      [[0, 0.38], [0, -0.12], 0.17],
      [[-0.1, -0.12], [-0.1, -0.82], 0.08],
      [[0.1, -0.12], [0.1, -0.82], 0.08],
      [[-0.24, 0.36], [-0.26, -0.08], 0.065],
      [[0.24, 0.36], [0.26, -0.08], 0.065],
    ],
  );

/** The walkers' green: mid stride, toward the viewer's right. */
const walking = (u: Float, v: Float): Float =>
  figure(
    u,
    v,
    [0.1, 0.66],
    [
      [[0.06, 0.4], [-0.02, -0.1], 0.14],
      [[-0.02, -0.1], [0.36, -0.82], 0.08],
      [[-0.02, -0.1], [-0.22, -0.46], 0.08],
      [[-0.22, -0.46], [-0.44, -0.8], 0.08],
      [[0.06, 0.34], [0.34, 0.02], 0.065],
      [[0.04, 0.34], [-0.26, 0.04], 0.065],
    ],
  );

/** Where on the lens the light shows, for `shape` and lens 0 top to 2 bottom. */
function mask(shape: Float, lens: Float, u: Float, v: Float): Float {
  const r = length(vec2(u, v));
  const disc = step(r, 0.9);
  const left = arrow(v, u.negate());
  const right = arrow(v.negate(), u);
  const straight = arrow(u, v);
  // A tram's: a bar across to stop, a dot to get ready, a bar upright to go.
  const across = step(abs(v), 0.2).mul(step(abs(u), 0.78));
  const upright = step(abs(u), 0.2).mul(step(abs(v), 0.78));
  const tram = is(lens, 0)
    .mul(across)
    .add(is(lens, 1).mul(step(r, 0.34)))
    .add(is(lens, 2).mul(upright));
  return is(shape, Shape.disc)
    .mul(disc)
    .add(is(shape, Shape.left).mul(left))
    .add(is(shape, Shape.straight).mul(straight))
    .add(is(shape, Shape.right).mul(right))
    .add(is(shape, Shape.tram).mul(tram))
    .add(
      is(shape, Shape.walk).mul(
        is(lens, 0)
          .mul(standing(u, v))
          .add(is(lens, 2).mul(walking(u, v))),
      ),
    );
}

/** Seven-segment digit `d` (0-9) at (u, v) in its cell, -1 to 1; 1 where a lit segment is. */
function digit(d: Float, u: Float, v: Float): Float {
  // Segments a (top) to g (middle), as bits per digit.
  const bits = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
  const on = (segment: number): Float =>
    bits.reduce<Float>((sum, b, n) => ((b >> segment) & 1 ? sum.add(is(d, n)) : sum), float(0));
  const t = 0.22;
  const horizontal = (y: number): Float => step(abs(v.sub(y)), t).mul(step(abs(u), 0.62));
  const vertical = (x: number, lo: number, hi: number): Float =>
    step(abs(u.sub(x)), t).mul(inside(v, lo, hi));
  const segments = [
    horizontal(0.82),
    vertical(0.6, 0, 0.82),
    vertical(0.6, -0.82, 0),
    horizontal(-0.82),
    vertical(-0.6, -0.82, 0),
    vertical(-0.6, 0, 0.82),
    horizontal(0),
  ];
  return segments.reduce<Float>((sum, s, k) => max(sum, s.mul(on(k))), float(0));
}

/** The near and mid lenses, and the countdown's face (lens 3). */
export function lensMaterial(day: UniformNode<'float', number>): MeshStandardNodeMaterial {
  const state = attribute('signalState', 'vec2');
  const lens = attribute('lens', 'float');
  const uv = attribute('uv', 'vec2');
  const [red, amber, green] = lit(state.x);
  const tram = is(state.y, Shape.tram);
  const colour = mix(
    mix(rgb(SIGNAL_COLORS.red), rgb(RED_DAY), day)
      .mul(is(lens, 0))
      .add(rgb(SIGNAL_COLORS.amber).mul(is(lens, 1)))
      .add(rgb(SIGNAL_COLORS.green).mul(is(lens, 2))),
    rgb(SIGNAL_COLORS.tram),
    tram,
  );
  const on = is(lens, 0).mul(red).add(is(lens, 1).mul(amber)).add(is(lens, 2).mul(green));
  // The walkers' figures dimmer, so the glow round them doesn't swallow their shape.
  const far = smoothstep(LENS_NEAR, LENS_FAR, positionWorld.sub(cameraPosition).length());
  const gain = blend(NIGHT_GAIN, DAY_GAIN, day)
    .mul(mix(float(1), float(WALK_DIM), is(state.y, Shape.walk)))
    .mul(mix(float(1), blend(LENS_FAR_NIGHT, LENS_FAR_DAY, day), far));
  // The countdown: two digits, the seconds left, in amber.
  const seconds = min(state.x, 99);
  const tens = floor(seconds.div(10));
  const ones = mod(floor(seconds), 10);
  const cellU = select(uv.x.lessThan(0), uv.x.add(0.5), uv.x.sub(0.5)).mul(2.2);
  const shown = select(uv.x.lessThan(0), tens, ones);
  const blank = uv.x.lessThan(0).and(tens.lessThan(0.5));
  const countdown = select(blank, float(0), digit(shown, cellU, uv.y.mul(1.15)));
  const isCount = is(lens, 3);
  const emissive = mix(
    colour
      .mul(on)
      .mul(mask(state.y, lens, uv.x, uv.y))
      .mul(gain),
    rgb(SIGNAL_COLORS.amber).mul(countdown).mul(COUNTDOWN_GAIN),
    isCount,
  );
  const material = new MeshStandardNodeMaterial();
  // Smoked glass: dark, a hint of its colour, glossy so it catches a sheen.
  material.colorNode = mix(colour.mul(0.05).add(0.02), vec3(0.01, 0.01, 0.012), isCount);
  material.roughnessNode = float(0.22);
  material.metalnessNode = float(0);
  material.emissiveNode = emissive;
  return material;
}

/** The far points: just the lit colour, a red and amber head as orange. */
export function pointMaterial(day: UniformNode<'float', number>): MeshBasicNodeMaterial {
  const state = attribute('signalState', 'vec2');
  const [red, amber, green] = lit(state.x);
  const colour = mix(
    rgb(SIGNAL_COLORS.red)
      .mul(red)
      .add(rgb(SIGNAL_COLORS.amber).mul(amber))
      .add(rgb(SIGNAL_COLORS.green).mul(green))
      .div(max(red.add(amber).add(green), 1)),
    rgb(SIGNAL_COLORS.tram),
    is(state.y, Shape.tram),
  );
  const material = new MeshBasicNodeMaterial();
  // Out of the scene's fog, with a gentler fade of its own, so junctions show as pinpricks far off:
  // see-through, more so by day and further off, so they tint the road rather than sit on it.
  material.fog = false;
  material.transparent = true;
  material.depthWrite = false;
  const fade = exp(positionWorld.sub(cameraPosition).length().div(POINT_FADE).negate());
  const grey = vec3(colour.dot(vec3(0.2126, 0.7152, 0.0722)));
  material.colorNode = mix(colour, grey, day.mul(POINT_GREY_DAY)).mul(
    blend(POINT_NIGHT, POINT_DAY, day),
  );
  material.opacityNode = mix(float(POINT_ALPHA_NIGHT), float(POINT_ALPHA_DAY), day).mul(fade);
  return material;
}
