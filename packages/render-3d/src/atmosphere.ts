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
/** By day: a pale blue sky, whiter at the horizon. */
const DAY_ZENITH = new Color(0x6f9fd8);
const DAY_HORIZON = new Color(0xd4dee8);
/** Day haze, as a share of the night's: the distance stays clear. */
const DAY_HAZE = 0.25;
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
const FOG_THIN = 0.0002;
const FOG_GROUND = 0.0026;
const FOG_SCALE_HEIGHT = 90;
/**
 * Low haze takes on the street lights it hangs over: up to LOW_WARM_SHARE of LOW_WARM at the
 * ground, gone by LOW_WARM_TOP metres up, so streets sit in a faint amber and roofs in blue.
 */
const LOW_WARM = new Color(0x6a4a36).multiplyScalar(1.5);
const LOW_WARM_SHARE = 0.55;
const LOW_WARM_TOP = 45;
/** The night haze as it lies on the ground, linear: what far things at street height dissolve into. */
export const GROUND_HAZE = HORIZON.clone().lerp(LOW_WARM, LOW_WARM_SHARE);

export interface SkyGlow {
  readonly fill: HemisphereLight;
  /** 0 is a black sky and no fill; 1 the tuned look. */
  setStrength(strength: number): void;
  /** A daytime sky and haze instead of the night's glow. */
  setDay(on: boolean): void;
  /**
   * The scene's fog worked out by hand, for a material that turns the scene's off (`fog = false`)
   * to thin it with `thin` (1 is the scene's own, 0 none): it takes the colour a fragment would
   * have and returns it hazed, in a fragment shader.
   */
  hazed(color: Node<'vec3'>, thin: Node<'float'>): Node<'vec3'>;
}

function vec3Of(color: Color): Node<'vec3'> {
  return vec3(color.r, color.g, color.b);
}

/** Sets the scene's background and fog, and returns the fill light to add. */
export function addSkyGlow(scene: Scene, strength = 1): SkyGlow {
  const glow = uniform(strength);
  const day = uniform(0);
  const zenith = vec3Of(ZENITH);
  const horizon = vec3Of(HORIZON);
  const skyAt = (up: Node<'float'>): Node<'vec3'> => {
    const blend = smoothstep(0, 0.55, up);
    const night = mix(horizon, zenith, blend).mul(glow);
    return mix(night, mix(vec3Of(DAY_HORIZON), vec3Of(DAY_ZENITH), blend), day);
  };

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
  const haze = mix(glow.sqrt(), float(DAY_HAZE), day);
  const depth = mean.mul(FOG_GROUND).add(FOG_THIN).mul(distance).mul(haze);
  const low = smoothstep(LOW_WARM_TOP, 0, positionWorld.y)
    .mul(LOW_WARM_SHARE)
    .mul(float(1).sub(day));
  const haze2 = mix(skyAt(toFragment.normalize().y), vec3Of(LOW_WARM).mul(glow), low);
  scene.fogNode = fog(haze2, float(1).sub(exp(depth.negate())));

  const fill = new HemisphereLight(FILL_SKY, FILL_GROUND, FILL_INTENSITY * strength);
  let shown = strength;
  let daytime = false;
  const update = (): void => {
    // By day the view's sun and sky light take over the fill.
    fill.intensity = daytime ? 0 : FILL_INTENSITY * shown;
  };
  return {
    fill,
    setStrength(next) {
      shown = next;
      glow.value = next;
      update();
    },
    hazed: (color, thin) => mix(color, haze2, float(1).sub(exp(depth.mul(thin).negate()))),
    setDay(on) {
      daytime = on;
      day.value = on ? 1 : 0;
      update();
    },
  };
}
