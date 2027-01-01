import type {
  LightingModelDirectInput,
  MeshStandardNodeMaterial,
  Node,
  NodeBuilder,
} from 'three/webgpu';
import { PhysicalLightingModel } from 'three/webgpu';
import {
  If,
  cameraWorldMatrix,
  diffuseContribution,
  normalView,
  positionViewDirection,
  pow4,
  roughness,
  uniform,
  vec3,
} from 'three/tsl';

/**
 * three's physical lighting by day, and a cheaper stand-in by night. Night's lights are a dim
 * moon, a warm bounce and the sky glow's fill, and the city's surfaces are rough or soaked (the
 * wet roads' glints are their own, see wet.ts), so the GGX highlights and the sky's reflected
 * horizon barely show. By night each light gives its diffuse share only, and the sky its fill as
 * a fully rough surface would see it. It branches on a uniform, so a frame runs one side only
 * and nothing rebuilds when night falls. It saves about a millisecond at 5K.
 */

/** 1 for the night's model, 0 for three's: see setNightLighting. */
const nightLighting = uniform(0);

type Vec3 = Node<'vec3'>;
type RadianceAt = (direction: Vec3, roughness: Node<'float'>) => Vec3;

class NightLightingModel extends PhysicalLightingModel {
  /**
   * three's sums of light aren't variables, so what is added to them inside a branch is lost:
   * each side adds to variables of its own, and those go into three's after the branch.
   */
  override direct(input: LightingModelDirectInput, builder: NodeBuilder): void {
    const diffuse = vec3(0, 0, 0).toVar();
    const specular = vec3(0, 0, 0).toVar();
    If(nightLighting.greaterThan(0.5), () => {
      const toLight = input.lightDirection as Vec3;
      const irradiance = normalView
        .dot(toLight)
        .clamp()
        .mul(input.lightColor as Vec3);
      diffuse.addAssign(irradiance.mul(diffuseContribution).div(Math.PI));
    }).Else(() => {
      const reflectedLight = {
        ...input.reflectedLight,
        directDiffuse: diffuse,
        directSpecular: specular,
      };
      super.direct({ ...input, reflectedLight }, builder);
    });
    const sums = input.reflectedLight as unknown as { directDiffuse: Vec3; directSpecular: Vec3 };
    sums.directDiffuse.addAssign(diffuse);
    sums.directSpecular.addAssign(specular);
  }

  /** The hemisphere fill's reflection (the only light here that calls this). */
  override indirectRadiance(radianceAt: RadianceAt, builder: NodeBuilder): void {
    const context = builder.context as { radiance: Vec3; irradiance: Vec3 };
    const radiance = vec3(0, 0, 0).toVar();
    If(nightLighting.greaterThan(0.5), () => {
      // A fully rough surface sees the sky as its fill light does, and that fill is summed already.
      radiance.assign(context.irradiance.div(Math.PI));
    }).Else(() => {
      // three's own lookup (PhysicalLightingModel.indirectRadiance, with no anisotropy).
      const mirror = positionViewDirection.negate().reflect(normalView);
      const along = pow4(roughness).mix(mirror, normalView).normalize();
      radiance.assign(radianceAt(along.transformDirection(cameraWorldMatrix), roughness));
    });
    context.radiance.addAssign(radiance);
  }
}

/** Below this daylight (0 night, 1 day) the night's model lights the city. */
const NIGHT_BELOW = 0.3;

/** Picks the model for `daylight` (0 night, 1 day). */
export function setNightLighting(daylight: number): void {
  nightLighting.value = daylight < NIGHT_BELOW ? 1 : 0;
}

/** Lights `material` with the night's cheaper model after dark (three's own by day). */
export function litCheaplyAtNight(material: MeshStandardNodeMaterial): MeshStandardNodeMaterial {
  material.setupLightingModel = () => new NightLightingModel();
  return material;
}
