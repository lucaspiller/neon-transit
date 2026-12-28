import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import type { Node, Texture } from 'three/webgpu';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  attribute,
  float,
  fract,
  max,
  mix,
  mx_noise_float,
  positionWorld,
  smoothstep,
  step,
  texture,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { srgb } from '@neon-transit/assets';

/**
 * Materials for the parts of the city that aren't assets: the ground, the
 * water, the road surface and the pools of lamp light on it. Same rules as
 * the style bible: dark, wet, and lit by what's on it. Lamp light comes from
 * the light map (see lightmap.ts), read at each fragment's world position.
 */

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

/** World-space noise in metres; three's world is y-up, so the ground plane is x, z. */
function groundNoise(scale: number, seed: number): Float {
  return mx_noise_float(vec3(positionWorld.x.mul(scale), positionWorld.z.mul(scale), seed));
}

/** What the light map says about the current fragment. */
export interface StreetLight {
  /** All the light falling here, lamps and cars, linear HDR. */
  readonly light: Vec3Node;
  /** Just the lamps'. */
  readonly lamps: Vec3Node;
  /** Just the cars' (see carlight.ts). */
  readonly cars: Vec3Node;
  /** Metres above the ground under this point. */
  readonly aboveGround: Float;
}

/**
 * Reads the light map at the fragment's position (three space: city y is
 * -z), plus the car light map's node when there is one.
 */
export function streetLight(
  map: Texture,
  citySize: number,
  cars: Vec3Node = vec3(0, 0, 0),
): StreetLight {
  const p = vec2(positionWorld.x, positionWorld.z.negate()).div(citySize);
  const sample = texture(map, p);
  const inside = step(0, p.x).mul(step(p.x, 1)).mul(step(0, p.y)).mul(step(p.y, 1));
  const lamps = sample.rgb.mul(inside);
  return { light: lamps.add(cars), lamps, cars, aboveGround: positionWorld.y.sub(sample.a) };
}

/**
 * How lamp light shows on the ground and road: a floor, since wet dark
 * asphalt still throws plenty of it back, plus some per unit of albedo so
 * paint and kerbs stand out.
 */
const GROUND_FLOOR = 0.3;
const GROUND_GAIN = 3;
/** And on walls, which face sideways to it and fade out with height. */
const WALL_GAIN = 7;
const WALL_REACH = 7;
/** Headlights sit low: their light climbs a wall only a few metres. */
const CAR_WALL_REACH = 3.5;
/** Car light on cars and buses, which are dark paint and need more of it to show. */
const VEHICLE_GAIN = 6;

/** Bare ground between lots: dark earth and paving, damp. */
export function groundMaterial(lit: StreetLight): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  const patch = groundNoise(0.02, 1.7).mul(0.5).add(0.5);
  const grit = groundNoise(0.6, 4.1).mul(0.15).add(1);
  const base: Vec3Node = mix(vec3(...srgb(0x141318)), vec3(...srgb(0x161a14)), patch);
  material.colorNode = base.mul(grit);
  material.emissiveNode = base
    .mul(grit)
    .mul(GROUND_GAIN)
    .add(GROUND_FLOOR * 0.7)
    .mul(lit.light);
  material.roughnessNode = float(0.75).add(patch.mul(0.2));
  material.metalnessNode = float(0);
  material.polygonOffset = true;
  material.polygonOffsetFactor = 1;
  material.polygonOffsetUnits = 1;
  return material;
}

/** Still black water with a slow ripple in its roughness, so lights smear on it. */
export function waterMaterial(): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  const ripple = groundNoise(0.08, 9.3).mul(0.5).add(0.5);
  material.colorNode = vec3(...srgb(0x05080d));
  material.roughnessNode = float(0.06).add(ripple.mul(0.12));
  material.metalnessNode = float(0.6);
  return material;
}

/**
 * Wet asphalt with markings, from the street attribute (half width, kind,
 * bridge) and uv (metres along, -1 to 1 across). Junctions (kind -1) stay plain.
 */
export function streetMaterial(lit: StreetLight): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  const s = attribute('street', 'vec3');
  const halfWidth = s.x;
  const kind = s.y;
  const p = uv();
  const across = p.y.mul(halfWidth);
  const fromEdge = halfWidth.sub(abs(across));
  const isRoad = step(-0.5, kind);
  const marked = step(0.5, kind).mul(isRoad);

  const puddles = smoothstep(0.15, 0.55, groundNoise(0.09, 2.2));
  const asphalt = vec3(...srgb(0x0f1013)).mul(groundNoise(1.3, 5.5).mul(0.12).add(1));
  // A pale kerb line and a strip of pavement-coloured gutter.
  const kerb = step(fromEdge, 0.25).mul(isRoad);
  const gutter = step(fromEdge, 1.2).mul(isRoad).sub(kerb).max(0);
  // Dashed centre line on streets and up; avenues and wider get edge lines too.
  const dash = step(fract(p.x.div(7)), 0.45);
  const centre = step(abs(across), 0.09).mul(dash).mul(marked);
  const edgeLine = step(abs(fromEdge.sub(1.5)), 0.08)
    .mul(step(1.5, kind))
    .mul(isRoad);
  const paint = max(centre, edgeLine).mul(float(1).sub(puddles.mul(0.4)));

  let color: Vec3Node = asphalt;
  color = mix(color, vec3(...srgb(0x24242a)), gutter);
  color = mix(color, vec3(...srgb(0x3a3a40)), kerb);
  color = mix(color, vec3(...srgb(0x8a8a80)), paint);
  const albedo = color.mul(float(1).sub(puddles.mul(0.35)));
  material.colorNode = albedo;
  // Puddles throw a little more of the lamp back, as a sheen.
  material.emissiveNode = albedo
    .mul(GROUND_GAIN)
    .add(puddles.mul(0.15).add(GROUND_FLOOR))
    .mul(lit.light);
  material.roughnessNode = mix(float(0.42), float(0.05), puddles).add(paint.mul(0.2));
  material.metalnessNode = mix(float(0.05), float(0.35), puddles);
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -2;
  return material;
}

/** Materials whose surfaces stand in the street and catch lamp light near the ground. */
const WALLS: readonly MaterialName[] = [
  'facade',
  'stone',
  'roof',
  'metal',
  'paint',
  'rubber',
  'glass',
];

/**
 * Adds lamp light from the light map to the asset materials, fading out up
 * a wall so the ground floor glows and the roofline stays dark. Changes the
 * materials in place: make a set for the city with createMaterials().
 */
export function lightBuildings(
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  lit: StreetLight,
): void {
  const fade = smoothstep(WALL_REACH, 0, lit.aboveGround);
  const carFade = smoothstep(CAR_WALL_REACH, 0, lit.aboveGround);
  const light = lit.lamps.mul(fade).add(lit.cars.mul(carFade));
  for (const name of WALLS) {
    const { material, nodes } = materials[name];
    material.emissiveNode = nodes.emissive.add(nodes.color.mul(light).mul(WALL_GAIN));
  }
}

/**
 * Adds car light to the materials of things that move (cars, buses, stops),
 * so a car driving into another's headlights lights up. No fade with height:
 * they're always on the street, bridges included. Changes them in place.
 */
export function lightVehicles(
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  cars: Vec3Node,
): void {
  for (const name of WALLS) {
    const { material, nodes } = materials[name];
    material.emissiveNode = nodes.emissive.add(nodes.color.mul(cars).mul(VEHICLE_GAIN));
  }
}
