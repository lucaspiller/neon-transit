import type { DirectionalLight, LightShadow, PerspectiveCamera } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { OrthographicCamera, Vector3 } from 'three/webgpu';
import { Fn, cameraPosition, float, mix, positionWorld, smoothstep, uniform } from 'three/tsl';
import type { Object3D } from 'three/webgpu';
import { knobs, rebuildMaterials, shadowFilter } from './perf-knobs.ts';
import type { ShadowMode } from './perf-knobs.ts';
import { fitShadow } from './sun.ts';

/**
 * The sun's shadow: one orthographic shadow map fitted each frame to the ground the camera sees
 * within the near levels of detail, which are the only meshes that cast (see `castsShadow`). It
 * fades out with distance from the camera over the last stretch of its reach, so nothing pops where
 * a level of detail changes, and is skipped outright when the camera is too high to see any.
 * The light's `castShadow` stays on: turning it on or off rebuilds every shader (the debug panel's
 * shadows switch does, to measure what the shadow costs). Where there is no shadow its intensity is
 * 0, which multiplies nothing.
 */

/** Shadow map texels a side, as shipped (the debug panel can double it). */
export const SHADOW_MAP_SIZE = 2048;
/** Metres from the camera to where the shadow has faded out, and where it starts to. */
export const SHADOW_REACH = 400;
export const SHADOW_FADE_FROM = 290;
/** How tall a caster can stand above the ground, metres. */
const CASTER_TOP = 170;

/** The inputs three gives a shadow filter. */
interface FilterInputs {
  readonly depthTexture: unknown;
  readonly shadowCoord: unknown;
  readonly shadow: unknown;
  readonly depthLayer: unknown;
}

/** The filter for the tap count switched on when a shader is built: three's PCF, as shipped. */
const pcf = (inputs: FilterInputs): Node<'float'> => shadowFilter(knobs.taps)(inputs);

/** PCF, faded to no shadow between SHADOW_FADE_FROM and SHADOW_REACH metres from the camera. */
const fadedFilter = (Fn as unknown as (body: (inputs: FilterInputs) => Node<'float'>) => Node)(
  ({ depthTexture, shadowCoord, shadow, depthLayer }) => {
    return mix(float(1), pcf({ depthTexture, shadowCoord, shadow, depthLayer }), nearCamera());
  },
);

/** 1 within SHADOW_FADE_FROM metres of the camera, down to 0 at SHADOW_REACH. */
function nearCamera(): Node<'float'> {
  const far = smoothstep(
    float(SHADOW_FADE_FROM),
    float(SHADOW_REACH),
    positionWorld.sub(cameraPosition).length(),
  );
  return float(1).sub(far);
}

/** 1 while the sun's shadow map is drawn, 0 otherwise. */
const shadowOn = uniform(0);

/**
 * What a by-day contact blob keeps of its darkness: `keep` (0 to 1) where the sun's real shadow
 * shows, so the two don't add up to a double-dark patch; all of it by night, where no sun casts, and
 * beyond the shadow's reach.
 */
export function blobKeep(keep: number): Node<'float'> {
  return float(1).sub(shadowOn.mul(nearCamera()).mul(1 - keep));
}

export class SunShadow {
  private readonly shadow: LightShadow;
  private readonly light: DirectionalLight;
  private readonly look = new Vector3();
  /** The one in use, for the debug panel's switches. */
  static current: SunShadow | undefined;

  constructor(light: DirectionalLight) {
    this.light = light;
    this.shadow = light.shadow;
    light.castShadow = knobs.shadows !== 'off';
    SunShadow.current = this;
    const { shadow } = this;
    shadow.mapSize.set(knobs.map, knobs.map);
    // Normal offset does most of the work against acne; the depth bias only a little.
    shadow.bias = -0.0002;
    shadow.normalBias = 0.25;
    shadow.radius = 1.5;
    shadow.filterNode = fadedFilter as unknown as LightShadow['filterNode'];
    shadow.intensity = 0;
    shadow.autoUpdate = false;
  }

  /** Sun mode: the light shines from `toSun` (unit). */
  aim(toSun: Vector3): void {
    this.look.copy(toSun);
    this.light.position.copy(toSun).multiplyScalar(100);
    this.light.target.position.set(0, 0, 0);
  }

  /** Moon mode, or no sun: nothing casts, and the map isn't drawn. */
  off(): void {
    this.shadow.intensity = 0;
    this.shadow.autoUpdate = false;
    shadowOn.value = 0;
  }

  /**
   * Fits the map to what `camera` sees with the sun at `strength` (0 to 1): nothing drawn, and no
   * shadow, when the camera is beyond the reach of the ground.
   */
  update(camera: PerspectiveCamera, groundY: number, strength: number): void {
    const box =
      strength > 0 && knobs.shadows === 'on'
        ? fitShadow(camera, this.look, {
            mapSize: knobs.map,
            reach: SHADOW_REACH,
            groundY,
            casterTop: CASTER_TOP,
          })
        : undefined;
    if (box === undefined) {
      this.off();
      return;
    }
    const lens = this.shadow.camera;
    if (!(lens instanceof OrthographicCamera)) {
      return;
    }
    lens.left = -box.halfWidth;
    lens.right = box.halfWidth;
    lens.top = box.halfHeight;
    lens.bottom = -box.halfHeight;
    lens.near = box.near;
    lens.far = box.far;
    lens.updateProjectionMatrix();
    this.light.position.copy(box.position);
    this.light.target.position.copy(box.target);
    this.shadow.intensity = 1;
    this.shadow.autoUpdate = true;
    shadowOn.value = strength;
  }

  /** Debug: the shadow map's side now, its texture made again on the next draw. */
  setMapSize(size: number): void {
    knobs.map = size;
    this.shadow.mapSize.set(size, size);
    this.shadow.dispose();
    this.shadow.map = null;
  }

  /** Debug: whether the shadow pass draws, and whether the light casts at all (shaders rebuilt). */
  setMode(mode: ShadowMode, scene: Object3D): void {
    knobs.shadows = mode;
    const casts = mode !== 'off';
    if (this.light.castShadow !== casts) {
      this.light.castShadow = casts;
      rebuildMaterials(scene);
    }
  }
}

/** Debug: the shadow filter's taps, shaders rebuilt. */
export function setShadowTaps(scene: Object3D, taps: number): void {
  knobs.taps = taps;
  rebuildMaterials(scene);
}
