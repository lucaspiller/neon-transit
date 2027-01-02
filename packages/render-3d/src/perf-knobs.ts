import type { Material, Node, Object3D } from 'three/webgpu';
import { Mesh } from 'three/webgpu';
import {
  Fn,
  PCFShadowFilter,
  interleavedGradientNoise,
  reference,
  screenCoordinate,
  texture,
  vec2,
  vogelDiskSample,
} from 'three/tsl';

/**
 * Switches for measuring what the daytime shadows and AO cost, on the debug panel and as URL
 * params. The URL is read once, at import; the panel's switches set the same values and apply
 * them live (the setters here and in sun-shadow.ts and occlusion-look.ts). Nothing runs per frame:
 * with none given every value is the shipped one.
 *   ?shadows=pass  no shadow pass (the map isn't drawn; receivers still sample it)
 *   ?shadows=off   no shadow at all: the light doesn't cast, so the shaders have no shadow code
 *   ?shadowmap=N   the shadow map's side in texels: 2048 (default) or 4096
 *   ?casters=a,b   only these cast: buildings (facade, roof, stone), merged, lamps, forest, fleets
 *   ?pcf=N         shadow filter taps: 5 is three's PCF (default), else N Vogel taps
 *   ?ao=off        no AO node on the buildings
 */

export type ShadowMode = 'on' | 'pass' | 'off';
export const SHADOW_MODES: readonly ShadowMode[] = ['on', 'pass', 'off'];
export const SHADOW_MAPS: readonly number[] = [2048, 4096];
export const PCF_TAPS: readonly number[] = [5, 3, 1];
export type CasterKind = 'buildings' | 'merged' | 'lamps' | 'forest' | 'fleets';
export const CASTER_KINDS: readonly CasterKind[] = [
  'buildings',
  'merged',
  'lamps',
  'forest',
  'fleets',
];

const params = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
const mode = params.get('shadows');
const only = params.get('casters')?.split(',');

/** What is switched on now; the setters change it. */
export const knobs = {
  shadows: mode === 'none' ? 'off' : (SHADOW_MODES.find((m) => m === mode) ?? 'on'),
  map: Number(params.get('shadowmap') ?? SHADOW_MAPS[0]),
  taps: Number(params.get('pcf') ?? PCF_TAPS[0]),
  ao: params.get('ao') !== 'off',
  casters: new Set<CasterKind>(
    only === undefined ? CASTER_KINDS : CASTER_KINDS.filter((k) => only.includes(k)),
  ),
};

/**
 * Marks a mesh that casts as one of `kind`, and lets it cast only while that kind is switched on.
 * Call it after setting `castShadow`: meshes that don't cast stay out of it.
 */
export function markCaster(mesh: Mesh, kind: CasterKind): void {
  if (mesh.castShadow) {
    mesh.userData['caster'] = kind;
    mesh.castShadow = knobs.casters.has(kind);
  }
}

/** Every material under `root` is built again on its next draw. */
export function rebuildMaterials(root: Object3D): void {
  root.traverse((object) => {
    const { material } = object as { material?: Material | Material[] };
    for (const one of [material ?? []].flat()) {
      one.needsUpdate = true;
    }
  });
}

/** Switches one kind of caster on or off, for the meshes already built and for those made later. */
export function setCaster(root: Object3D, kind: CasterKind, on: boolean): void {
  if (on) {
    knobs.casters.add(kind);
  } else {
    knobs.casters.delete(kind);
  }
  root.traverse((object) => {
    if (object instanceof Mesh && object.userData['caster'] === kind) {
      object.castShadow = on;
    }
  });
}

interface FilterInputs {
  readonly depthTexture: unknown;
  readonly shadowCoord: unknown;
  readonly shadow: unknown;
  readonly depthLayer: unknown;
}

/** The shadow filter for a tap count. The default, 5, is three's own, untouched. */
export function shadowFilter(taps: number): (inputs: FilterInputs) => Node<'float'> {
  if (taps === 5) {
    return PCFShadowFilter as unknown as (inputs: FilterInputs) => Node<'float'>;
  }
  const n = taps;
  // three's PCF with n samples instead of 5. Debug only, so typed loosely.
  const lib = { texture, vogelDiskSample, interleavedGradientNoise, reference } as unknown as {
    texture(...args: unknown[]): Loose;
    vogelDiskSample(...args: unknown[]): Loose;
    interleavedGradientNoise(...args: unknown[]): Loose;
    reference(...args: unknown[]): Loose;
  };
  return (Fn as unknown as (body: (inputs: FilterInputs) => Loose) => unknown)(
    ({ depthTexture, shadowCoord, shadow }: FilterInputs) => {
      const radius = lib.reference('radius', 'float', shadow);
      const mapSize = lib.reference('mapSize', 'vec2', shadow);
      const scaled = radius.mul(vec2(1).div(mapSize as never));
      const phi = lib.interleavedGradientNoise(screenCoordinate.xy).mul(6.28318530718);
      const taps = Array.from({ length: n }, (_, i) =>
        lib
          .texture(
            depthTexture,
            (shadowCoord as { xy: { add(x: never): never } }).xy.add(
              lib.vogelDiskSample(i, n, phi).mul(scaled) as never,
            ),
          )
          .compare((shadowCoord as { z: never }).z),
      );
      return taps.reduce((sum, tap) => sum.add(tap)).mul(1 / n);
    },
  ) as (inputs: FilterInputs) => Node<'float'>;
}

interface Loose {
  mul(x: unknown): Loose;
  add(x: unknown): Loose;
  compare(x: unknown): Loose;
}
