import type { Node } from 'three/webgpu';
import {
  float,
  floor,
  fract,
  fwidth,
  hash,
  max,
  min,
  mix,
  mx_noise_float,
  select,
  smoothstep,
  vec3,
} from 'three/tsl';

/**
 * How the roof shader covers a pitched roof: slate or clay tiles in courses
 * with every row staggered, or standing-seam metal with a seam every 55 cm,
 * and the weather that comes with them (moss and streaks toward the eaves).
 * The kind rides in the windows attribute's first value on a roof part:
 * 0 is the plain roof every flat roof has. uv is metres along the eaves and
 * up the slope.
 */

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

/** The coverings a generator can ask for. */
export const ROOF_KINDS = { plain: 0, slate: 1, clay: 2, seam: 3 } as const;
export type RoofKind = keyof typeof ROOF_KINDS;

/** 1 below `from`, 0 above `to`. */
function fade(v: Float, from: Float | number, to: Float | number): Float {
  return float(1).sub(smoothstep(from, to, v));
}

/** A dark line where `v` (0 to 1 over a tile) is within `width` of 0, anti-aliased over `aa`. */
function gap(v: Float, width: number, aa: Float): Float {
  return float(1).sub(smoothstep(aa.negate().add(width), aa.add(width), v));
}

/**
 * Tiles in courses `rise` high and `run` wide, each course shifted half a
 * tile, each tile a shade of its own; the foot of a course catches a thin
 * highlight and the top of the one below sits in its shadow.
 */
function tiled(
  base: Vec3Node,
  u: Float,
  v: Float,
  rise: number,
  run: number,
  spread: number,
  tint: Vec3Node,
  detail: Float,
  aa: Float,
  bold: Float,
): Vec3Node {
  const cy = v.div(rise);
  const course = floor(cy);
  const across = u.div(run).add(course.mul(0.5));
  const id = floor(across).mul(17.3).add(course.mul(131.7));
  const fy = fract(cy);
  const fx = fract(across);
  // A bold roof (a hall's, seen from a distance) has more tone between tiles and darker joints.
  const wide = bold.mul(2).add(1).mul(spread);
  const tone = hash(id).mul(wide.mul(2)).add(float(1).sub(wide));
  const hue = mix(vec3(1, 1, 1), tint, hash(id.add(5.1)));
  const shadow = float(1).sub(smoothstep(0.62, 1, fy).mul(bold.mul(0.3).add(0.4)));
  const edge = smoothstep(0.93, 0.985, fy)
    .mul(smoothstep(1, 0.985, fy))
    .mul(bold.mul(0.5).add(0.25));
  const joint = max(gap(fx, 0.02, aa.div(run)), gap(fx.oneMinus(), 0.02, aa.div(run)));
  const face = base.mul(tone).mul(hue).mul(shadow).mul(float(1).add(edge));
  const laid = mix(face, face.mul(0.35), joint.mul(mix(float(0.8), float(1), bold)));
  return mix(base.mul(0.82), laid, detail);
}

/** Standing seams: panels 55 cm wide, a raised seam between, each panel a shade apart. */
function seamed(
  base: Vec3Node,
  u: Float,
  v: Float,
  detail: Float,
  aa: Float,
  bold: Float,
): Vec3Node {
  const across = u.div(0.55);
  const id = floor(across);
  const f = fract(across);
  const panel = base.mul(
    hash(id.mul(7.3))
      .mul(bold.mul(0.3).add(0.14))
      .add(float(0.93).sub(bold.mul(0.15))),
  );
  // Brushed along the run, lighter at the left of a seam, shaded on its right.
  const sheen = mx_noise_float(vec3(u.mul(9), v.mul(0.25), id))
    .mul(0.04)
    .add(1);
  const lit = gap(f, 0.02, aa.div(0.55));
  const shade = smoothstep(0.02, 0.026, f).mul(float(1).sub(smoothstep(0.05, 0.06, f)));
  const seam = float(1)
    .add(lit.mul(bold.mul(0.6).add(0.5)))
    .sub(shade.mul(bold.mul(0.4).add(0.4)));
  return mix(base.mul(0.95), panel.mul(sheen).mul(seam), detail);
}

/**
 * A roof's colour and roughness under `kind`, from its lifted base colour
 * and its uv. `px` is metres a pixel covers, `seed` rolls the moss.
 */
export function roofCovering(
  base: Vec3Node,
  p: Node<'vec2'>,
  kind: Float,
  seed: Float,
  bold: Float = float(0),
): { color: Vec3Node; roughness: Float; covered: Float } {
  const { x: u, y: v } = p;
  // A bold roof is seen along its slope, where uv.y runs fast: judge it by the slower axis.
  const px = mix(max(fwidth(u), fwidth(v)), min(fwidth(u), fwidth(v)).mul(2), bold);
  const detail = fade(px, bold.mul(0.03).add(0.02), bold.mul(0.05).add(0.07));
  const aa = px.mul(0.7);
  const slate = tiled(base, u, v, 0.17, 0.3, 0.16, vec3(1, 1, 1), detail, aa, bold);
  const clay = tiled(base, u, v, 0.105, 0.18, 0.22, vec3(1.14, 0.9, 0.78), detail, aa, bold);
  const metal = seamed(base, u, v, detail, aa, bold);
  const isSlate = select(kind.greaterThan(0.5).and(kind.lessThan(1.5)), float(1), float(0));
  const isClay = select(kind.greaterThan(1.5).and(kind.lessThan(2.5)), float(1), float(0));
  const isSeam = select(kind.greaterThan(2.5), float(1), float(0));
  const covered = isSlate.add(isClay).add(isSeam);
  const covering = select(
    isSlate.greaterThan(0.5),
    slate,
    select(isClay.greaterThan(0.5), clay, metal),
  );
  // Weather: runs of streaks down the slope, and moss in patches toward the eaves.
  const streaks = mx_noise_float(vec3(u.mul(7), v.mul(0.5), seed))
    .mul(0.5)
    .add(0.5);
  const streaked = float(1).sub(smoothstep(0.55, 0.9, streaks).mul(0.16));
  const eaves = fade(v, 0.2, 2.6);
  const patch = mx_noise_float(vec3(u.mul(1.6), v.mul(1.6), seed.add(5.5)));
  const speck = mx_noise_float(vec3(u.mul(9), v.mul(9), seed.add(1.7)));
  const moss = smoothstep(0.05, 0.45, patch.add(speck.mul(0.25)))
    .mul(eaves)
    .mul(float(1).sub(isSeam.mul(0.7)));
  const mossColor = vec3(0.07, 0.12, 0.035).mul(speck.mul(0.25).add(1.1));
  const weathered = mix(covering.mul(streaked), mossColor, moss.mul(0.55));
  const roughness = select(
    isSeam.greaterThan(0.5),
    float(0.78),
    mix(float(0.85), float(0.9), moss),
  );
  return { color: weathered, roughness, covered };
}
