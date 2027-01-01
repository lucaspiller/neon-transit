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
import { lowSun as lowSunShared } from './low-sun.ts';
import { weatherCloud } from './weather.ts';
import type { Weather } from './weather.ts';
import { Color, HemisphereLight } from 'three/webgpu';
import type { Node, Scene } from 'three/webgpu';
import {
  abs,
  Fn,
  If,
  cameraPosition,
  exp,
  float,
  fog,
  max,
  mix,
  positionWorld,
  positionWorldDirection,
  select,
  sin,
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
/**
 * Under a shining sun (FULL_DAY_FROM to FULL_DAY_TO of the light level, so dusk and dawn keep
 * their own tuned looks) the air is crisper and cooler: a bluer horizon, less haze, a brighter
 * sky fill so shade reads as open shade.
 */
const FULL_DAY_FROM = 0.6;
const FULL_DAY_TO = 0.9;
const SUN_HORIZON = new Color(0xc6d8ec);
const SUN_HAZE = 0.2;
/** Cool, low-lying mist in the softer light of a low sun (dawn and dusk). */
const LOW_SUN_HORIZON = new Color(0xc3cfda);
const LOW_SUN_HAZE = 0.28;

/** Retain the morning haze; keep two thirds of the added afternoon haze. */
export function lowSunHaze(amount: number, afternoon: boolean, twilight: number): number {
  // Fade the correction away before the twilight handover, preserving its tuned haze.
  const t = Math.min(1, Math.max(0, (twilight - 0.02) / 0.08));
  const correction = afternoon ? 1 - t * t * (3 - 2 * t) : 0;
  return LOW_SUN_HAZE * amount * (1 - correction / 3);
}
/** Hemisphere fill: cool grey from the sky, a dimmer bounce off the streets. */
const FILL_SKY = new Color(0x7480a0);
const FILL_GROUND = new Color(0x2a2e3a);
const FILL_INTENSITY = 6;
/**
 * How bright the night's glow is at strength 1, as a share of the sky, haze and fill above: a
 * darker night, so the city's own lights carry it.
 */
const NIGHT_LEVEL = 0.7;
/** The horizon's warm band at sunset and sunrise, linear, at full twilight. */
const TWILIGHT_HORIZON = new Color(0xff7a40).multiplyScalar(0.14);
/** By day the same light is the sky's: pale blue from above, warm grey off the ground. */
const DAY_FILL_SKY = new Color(0xdde8ff);
const DAY_FILL_GROUND = new Color(0x807060);
const DAY_FILL_INTENSITY = 1.2;
const SUN_FILL_SKY = new Color(0xd6e4fb);
const SUN_FILL_GROUND = new Color(0x8c8276);
const SUN_FILL_INTENSITY = 1.6;
/**
 * With the sun low (the afternoon's long shadows) the shade is lifted and cooled: more of a blue
 * sky's light in it, and the ground's bounce less warm, so unlit surfaces don't take on the
 * sun's colour as a veil. 0 for the sun at its morning benchmark height and above.
 */
const LOW_SUN_FILL_SKY = new Color(0xbfd2ff);
const LOW_SUN_FILL_GROUND = new Color(0x7b7e86);
const LOW_SUN_LIFT = 0.35;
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
  /**
   * The one hemisphere light, day and night: the night's fill blending into the day's sky light.
   * Never hidden, so the scene's set of lights (and with it every shader) stays the same.
   */
  readonly fill: HemisphereLight;
  /** 0 is a black sky and no fill; 1 the tuned look. */
  setStrength(strength: number): void;
  /** 0 night's glow, 1 a daytime sky and haze; in between, dusk or dawn. */
  setDaylight(amount: number): void;
  /** 0 to 1: how low the sun stands, below the morning's benchmark height; it cools and lifts the shade. */
  setLowSun(amount: number, afternoon?: boolean, twilight?: number): void;
  /** 0 to 1: the warm band low in the sky while the sun is near the horizon. */
  setTwilight(amount: number): void;
  /** Opt-in weather changes uniforms only; it never replaces the fog graph. */
  setWeather(weather: Weather): void;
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
  // Everything that hangs only on the strength and the daylight is worked out here, once per
  // change, instead of in every fragment: the fog runs on every pixel of the city.
  const day = uniform(0);
  const twilight = uniform(0);
  const zenith = uniform(new Color());
  const horizon = uniform(new Color());
  const dayHorizon = uniform(new Color());
  const lowWarm = uniform(new Color());
  const haze = uniform(0);
  const lowShare = uniform(0);
  const weatherMode = uniform(0);
  const cloud = uniform(new Color());
  let lowSun = 0;
  let afternoon = false;
  let twilightHaze = 0;
  const fold = (glow: number, daylight: number): void => {
    const t = Math.min(1, Math.max(0, (daylight - FULL_DAY_FROM) / (FULL_DAY_TO - FULL_DAY_FROM)));
    const sunny = t * t * (3 - 2 * t);
    weatherCloud(cloud.value, daylight);
    zenith.value.copy(ZENITH).multiplyScalar(glow);
    horizon.value.copy(HORIZON).multiplyScalar(glow);
    dayHorizon.value
      .copy(DAY_HORIZON)
      .lerp(SUN_HORIZON, sunny)
      .lerp(LOW_SUN_HORIZON, lowSun * sunny);
    lowWarm.value.copy(LOW_WARM).multiplyScalar(glow);
    // The haze keeps near its daytime thinness till it's nearly dark: lit by a bright dusk sky, the
    // night's thick haze would wash the city out.
    const dayHaze = DAY_HAZE + (SUN_HAZE - DAY_HAZE) * sunny;
    const k = daylight ** 0.35;
    haze.value =
      Math.sqrt(glow) * (1 - k) +
      (dayHaze + lowSunHaze(lowSun, afternoon, twilightHaze) * sunny) * k;
    lowShare.value = LOW_WARM_SHARE * (1 - daylight);
  };
  const skyAt = (up: Node<'float'>): Node<'vec3'> => {
    const blend = smoothstep(0, 0.55, up);
    const night = mix(horizon, zenith, blend);
    const sky = mix(night, mix(dayHorizon, vec3Of(DAY_ZENITH), blend), day);
    // Sunset's band hugs the horizon, above and below it: gone a quarter of the way up or down.
    const band = smoothstep(0.25, 0, abs(up)).mul(twilight);
    return sky.add(vec3Of(TWILIGHT_HORIZON).mul(band));
  };

  const background = Fn(() => {
    const result = skyAt(positionWorldDirection.y).toVar();
    If(weatherMode.greaterThan(0), () => result.assign(mix(result, cloud, 0.65)));
    return result;
  });
  scene.backgroundNode = background();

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
  const clearDepth = mean.mul(FOG_GROUND).add(FOG_THIN).mul(distance).mul(haze);
  const depth = Fn(() => {
    const result = clearDepth.toVar();
    If(weatherMode.greaterThan(0), () => {
      result.assign(distance.mul(0.00028));
      If(weatherMode.equal(2), () => {
        const ground = exp(max(positionWorld.y, 0).div(-80));
        const patch = sin(positionWorld.x.mul(0.005))
          .mul(sin(positionWorld.z.mul(0.004)))
          .mul(0.35)
          .add(0.65);
        result.assign(distance.mul(ground.mul(patch).mul(0.0015).add(0.00012)));
      });
    });
    return result;
  })();
  const low = smoothstep(LOW_WARM_TOP, 0, positionWorld.y).mul(lowShare);
  const haze2 = Fn(() => {
    const result = mix(skyAt(toFragment.normalize().y), lowWarm, low).toVar();
    If(weatherMode.greaterThan(0), () => result.assign(cloud));
    return result;
  })();
  scene.fogNode = fog(haze2, float(1).sub(exp(depth.negate())));

  // Two hemisphere lights add up to one with the sum of their colours, so the colours carry the
  // intensity and blending them gives exactly the night's fill at 0 and the day's sky at 1.
  const fill = new HemisphereLight();
  fill.intensity = 1;
  let shown = strength;
  let daylight = 0;
  const update = (): void => {
    const night = FILL_INTENSITY * NIGHT_LEVEL * shown * (1 - daylight);
    const t = Math.min(1, Math.max(0, (daylight - FULL_DAY_FROM) / (FULL_DAY_TO - FULL_DAY_FROM)));
    const sunny = t * t * (3 - 2 * t);
    const sunlit =
      (DAY_FILL_INTENSITY + (SUN_FILL_INTENSITY - DAY_FILL_INTENSITY) * sunny) * daylight;
    fill.color
      .copy(FILL_SKY)
      .multiplyScalar(night)
      .add(
        DAY_FILL_SKY.clone()
          .lerp(SUN_FILL_SKY, sunny)
          .lerp(LOW_SUN_FILL_SKY, lowSun * sunny)
          .multiplyScalar(sunlit * (1 + LOW_SUN_LIFT * lowSun * sunny)),
      );
    fill.groundColor
      .copy(FILL_GROUND)
      .multiplyScalar(night)
      .add(
        DAY_FILL_GROUND.clone()
          .lerp(SUN_FILL_GROUND, sunny)
          .lerp(LOW_SUN_FILL_GROUND, lowSun * sunny)
          .multiplyScalar(sunlit),
      );
  };
  update();
  fold(shown * NIGHT_LEVEL, daylight);
  return {
    fill,
    setStrength(next) {
      shown = next;
      fold(shown * NIGHT_LEVEL, daylight);
      update();
    },
    hazed: (color, thin) => mix(color, haze2, float(1).sub(exp(depth.mul(thin).negate()))),
    setDaylight(amount) {
      daylight = Math.min(1, Math.max(0, amount));
      day.value = daylight;
      fold(shown * NIGHT_LEVEL, daylight);
      update();
    },
    setLowSun(amount, isAfternoon = false, twilightAmount = 0) {
      afternoon = isAfternoon;
      twilightHaze = twilightAmount;
      lowSun = Math.min(1, Math.max(0, amount));
      lowSunShared.value = lowSun;
      fold(shown * NIGHT_LEVEL, daylight);
      update();
    },
    setWeather(weather) {
      weatherMode.value = weather === 'clear' ? 0 : weather === 'mist' ? 2 : 1;
    },
    setTwilight(amount) {
      twilight.value = amount;
    },
  };
}
