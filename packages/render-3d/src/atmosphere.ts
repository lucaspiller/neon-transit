/**
 * Sky glow: the city's own light scattered back by haze and low cloud. A
 * city sky at night is a dull grey, brightest at the horizon, and it lights
 * everything from above, so walls and roofs never go fully black. Three
 * pieces share one colour so they agree: the sky dome, the fog (which fades
 * distance into that sky rather than into black) and a hemisphere fill.
 *
 * One strength drives all three. It's a uniform, so changing it live costs
 * no shader rebuild.
 */
import { Color, HemisphereLight } from 'three/webgpu';
import type { Node, Scene } from 'three/webgpu';
import {
  abs,
  cameraPosition,
  exp,
  float,
  fog,
  max,
  mix,
  positionWorld,
  positionWorldDirection,
  select,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';

/** Straight up: dark grey-blue. Linear RGB at strength 1. */
const ZENITH = new Color(0x0e1222).multiplyScalar(1.5);
/** At the horizon, where the glow piles up: lighter cool grey. */
const HORIZON = new Color(0x3a4258).multiplyScalar(1.5);
/** Hemisphere fill: cool grey from the sky, a dimmer bounce off the streets. */
const FILL_SKY = new Color(0x7480a0);
const FILL_GROUND = new Color(0x2a2e3a);
const FILL_INTENSITY = 6;
/**
 * Haze per metre at strength 1: a thin layer everywhere plus a thick one at
 * the ground that halves every FOG_SCALE_HEIGHT * ln 2 metres up. Looking
 * down from high up, the ray crosses mostly thin air, so the overview stays
 * clear while streets fade into haze a few hundred metres out.
 */
const FOG_THIN = 0.000073;
const FOG_GROUND = 0.00135;
const FOG_SCALE_HEIGHT = 90;

export interface SkyGlow {
  readonly fill: HemisphereLight;
  /** 0 is a black sky and no fill; 1 the tuned look. */
  setStrength(strength: number): void;
}

function vec3Of(color: Color): Node<'vec3'> {
  return vec3(color.r, color.g, color.b);
}

/** Sets the scene's background and fog, and returns the fill light to add. */
export function addSkyGlow(scene: Scene, strength = 1): SkyGlow {
  const glow = uniform(strength);
  const zenith = vec3Of(ZENITH);
  const horizon = vec3Of(HORIZON);
  const skyAt = (up: Node<'float'>): Node<'vec3'> =>
    mix(horizon, zenith, smoothstep(0, 0.55, up)).mul(glow);

  scene.backgroundNode = skyAt(positionWorldDirection.y);

  // Fog takes the sky colour in the direction of the fragment, so far
  // buildings dissolve into the exact sky behind them.
  const toFragment = positionWorld.sub(cameraPosition);
  const distance = toFragment.length();
  // Mean of exp(-h / H) along the ray, from the camera's height to the
  // fragment's: H (e^(-a/H) - e^(-b/H)) / (b - a), or e^(-a/H) when level.
  const a = max(cameraPosition.y, 0);
  const b = max(positionWorld.y, 0);
  const ea = exp(a.div(FOG_SCALE_HEIGHT).negate());
  const eb = exp(b.div(FOG_SCALE_HEIGHT).negate());
  const rise = b.sub(a);
  const level = abs(rise).lessThan(1);
  const mean = select(level, ea, ea.sub(eb).mul(FOG_SCALE_HEIGHT).div(rise));
  const depth = mean.mul(FOG_GROUND).add(FOG_THIN).mul(distance).mul(glow.sqrt());
  const amount = float(1).sub(exp(depth.negate()));
  scene.fogNode = fog(skyAt(toFragment.normalize().y), amount);

  const fill = new HemisphereLight(FILL_SKY, FILL_GROUND, FILL_INTENSITY * strength);
  return {
    fill,
    setStrength(next) {
      glow.value = next;
      fill.intensity = FILL_INTENSITY * next;
    },
  };
}
