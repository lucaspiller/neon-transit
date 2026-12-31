/**
 * Street lamps switch on by neighbourhood as dusk falls, and off again at dawn: the city is cut
 * into LAMP_CELL squares, each switching at its own daylight (one photocell or timer per
 * circuit). The heads, their pools in the light map and their reflections on wet roads all ask
 * this from their own world position, so a lamp and its pool agree. All from the daylight
 * uniform: moving it rebuilds no shader.
 */
import type { Node } from 'three/webgpu';
import { dot, float, floor, fract, sin, smoothstep, vec2 } from 'three/tsl';

type Float = Node<'float'>;

/** Metres across a neighbourhood that switches together. */
export const LAMP_CELL = 200;
/**
 * Light level (the day uniform: 1 day, 0 night, falling fast through dusk; see CityView's
 * setDaylight) at which the first neighbourhood's lamps come on at dusk: about when the sun sets.
 */
export const LAMPS_FIRST_ON = 0.38;
/** Light level by which every lamp is on. */
export const LAMPS_ALL_ON = 0.17;
/** Light level a lamp takes to go from off to on: small, so it snaps rather than fades. */
export const LAMP_RAMP = 0.008;
/** Light level over which a sodium head, once on, warms from dim red to its orange. */
export const LAMP_WARM_UP = 0.03;

/** The daylight at which the cell holding three-space (x, z) switches. */
function switchPoint(x: Float, z: Float): Float {
  const cell = floor(vec2(x, z).div(LAMP_CELL));
  const h = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453));
  return float(LAMPS_ALL_ON).add(h.mul(LAMPS_FIRST_ON - LAMP_RAMP - LAMPS_ALL_ON));
}

/** 0 off to 1 on, for a lamp at three-space (x, z), given the daylight `day`. */
export function lampOn(day: Float, x: Float, z: Float): Float {
  const at = switchPoint(x, z);
  return smoothstep(at.add(LAMP_RAMP), at, day);
}

/** 0 just switched on to 1 fully warmed up (and 1 at night), for sodium heads. */
export function lampWarm(day: Float, x: Float, z: Float): Float {
  const at = switchPoint(x, z);
  return smoothstep(at, at.sub(LAMP_WARM_UP), day);
}

/** 1 while any lamp may be on: below LAMPS_FIRST_ON daylight. */
export function anyLampOn(day: Float): Float {
  return smoothstep(LAMPS_FIRST_ON, LAMPS_FIRST_ON - 0.001, day);
}
