/**
 * How agents are painted: the marked agent's neon, cars' lamps (brakes,
 * indicators, reversing lights) and the per-instance car and walker paint.
 */
import type { AssetMaterial, Vec3 } from '@neon-transit/assets';
import { CarLamp, nightPaint } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import { Color, MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  attribute,
  float,
  fract,
  max,
  min,
  mix,
  positionGeometry,
  positionLocal,
  sin,
  step,
  time,
  vec3,
} from 'three/tsl';
import { carLit } from './surfaces.ts';
import { MODEL_HEIGHT, NECK } from './person.ts';

/** Brake lights over tail lights. */
const BRAKE_GAIN = 1.8;
/** A lit indicator over an unlit one (the asset's off level). */
const INDICATOR_GAIN = 20;
/** A lit reversing light over an unlit one. */
const REVERSE_GAIN = 25;
/** Indicator flashes a second. */
const BLINK_HZ = 1.4;

/** The marked agent's neon, and how brightly it glows (pulsing, like a lit building). */
const MARK_COLOUR = new Color(0x19e6ff);
const MARK_GLOW = 1.6;

/** The neon a marked car, walker, bus or tram glows, pulsing. */
export function markGlow(): Node<'vec3'> {
  const pulse = sin(time.mul(3)).mul(0.35).add(0.65);
  return vec3(MARK_COLOUR.r, MARK_COLOUR.g, MARK_COLOUR.b).mul(pulse.mul(MARK_GLOW));
}

/**
 * Car lamps lit per car: the asset's light, brake lights brighter while the
 * car is stopped, and the indicator on the side it's turning, blinking.
 */
export function carGlow(clock: Node<'float'>): MeshBasicNodeMaterial {
  const role = attribute('facade', 'vec4').x;
  const signal = attribute('carSignal', 'vec3');
  const tail = step(CarLamp.tail - 0.5, role).mul(step(role, CarLamp.tail + 0.5));
  const left = step(CarLamp.indicatorLeft - 0.5, role).mul(step(role, CarLamp.indicatorLeft + 0.5));
  const right = step(CarLamp.indicatorRight - 0.5, role).mul(
    step(role, CarLamp.indicatorRight + 0.5),
  );
  const reverse = step(CarLamp.reverse - 0.5, role);
  const braking = fract(signal.x.mul(0.5)).mul(2);
  const reversing = step(1.5, signal.x);
  const blink = step(0.5, fract(clock.mul(BLINK_HZ).add(signal.z)));
  const indicating = left
    .mul(step(0.5, signal.y))
    .add(right.mul(step(signal.y, -0.5)))
    .mul(blink);
  const gain = float(1)
    .add(tail.mul(braking).mul(BRAKE_GAIN - 1))
    .add(reverse.mul(reversing).mul(REVERSE_GAIN - 1))
    .add(indicating.mul(INDICATOR_GAIN - 1));
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(gain);
  return material;
}

/**
 * The city's paint, coloured per car from the carPaint attribute. Not
 * instanceColor: other cars' headlights light the paint's colour node, and
 * that should be the car's colour, not the white it's built with.
 */
export function carPaint(
  base: AssetMaterial,
  cars: Node<'vec3'> | undefined,
  tint: Node<'float'>,
): MeshStandardNodeMaterial {
  const paint = attribute('carPaint', 'vec4');
  const marked = paint.w;
  // The marked car is painted in the neon and glows it, like a lit building.
  const color = mix(base.nodes.color.mul(paint.xyz), vec3(0.05, 0.4, 0.5), marked);
  const night = nightPaint(color);
  const material = new MeshStandardNodeMaterial();
  material.colorNode = night.color;
  material.roughnessNode = base.nodes.roughness;
  material.metalnessNode = base.nodes.metalness;
  const own = base.nodes.emissive.add(night.emissive);
  const emissive = cars === undefined ? own : carLit(own, night.color, cars);
  // The debug tint glows, so the levels read at night too.
  material.emissiveNode = mix(emissive, paint.xyz.mul(0.6), tint).add(markGlow().mul(marked));
  return material;
}

/**
 * The walkers' paint: walkerModel's white coat in each walker's colour, the
 * coat stretched to its height with the head riding on top unchanged (as
 * person.ts's stretchedZ), lit by cars as the other paint is.
 */
export function personPaint(
  base: AssetMaterial,
  cars: Node<'vec3'> | undefined,
  tint: Node<'float'>,
  tintColor: Vec3,
): MeshStandardNodeMaterial {
  const looks = attribute('personLooks', 'vec4');
  // Instances only turn about z and move, so z rises by the model's own z.
  const z = positionGeometry.z;
  const neck = float(MODEL_HEIGHT * NECK);
  const stretched = min(z, neck)
    .mul(looks.w)
    .add(max(z.sub(neck), 0));
  const material = new MeshStandardNodeMaterial();
  material.positionNode = vec3(
    positionLocal.x,
    positionLocal.y,
    positionLocal.z.add(stretched.sub(z)),
  );
  const color = base.nodes.color.mul(
    mix(vec3(1, 1, 1), looks.xyz, attribute('personCoat', 'float')),
  );
  material.colorNode = color;
  material.roughnessNode = base.nodes.roughness;
  material.metalnessNode = base.nodes.metalness;
  const emissive =
    cars === undefined ? base.nodes.emissive : carLit(base.nodes.emissive, color, cars);
  material.emissiveNode = mix(emissive, vec3(...tintColor).mul(0.6), tint);
  return material;
}
