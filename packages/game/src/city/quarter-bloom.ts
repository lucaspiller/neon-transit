import type { Node, TextureNode, UniformNode } from 'three/webgpu';
import { float, int, luminance, mix, smoothstep, uv, vec2, vec4 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';

type Bloom = ReturnType<typeof bloom>;

/** Three's blur material maker, which takes its kernel radius in texels of the mip it blurs. */
type BlurMaker = (this: Bloom, context: unknown, kernelRadius: number) => unknown;

/**
 * Three's bloom, worked at a quarter of the screen but made to look as it does at three's half.
 *
 * At a quarter, two things change. The bright pass samples one point in each 4 by 4 block of
 * pixels, so a small far light flickers or drops out; here it reads all sixteen, as four bilinear
 * taps, each through the threshold on its own so a light too small to pass it averaged still
 * glows its share. And each blur works in texels, so at half the size it spreads twice as far;
 * here every kernel is halved, so each glow reaches as far across the screen as three's does.
 */
export function quarterBloom(
  sceneColor: TextureNode,
  strength: number,
  radius: number,
  threshold: UniformNode<'float'>,
): Bloom {
  const glow = bloom(sceneColor, strength, radius, threshold);
  glow.setResolutionScale(0.25);
  glow.highPassFn = ({ smoothWidth }) => {
    // Three's typings leave a texture's size untyped: it is the level's width and height.
    const size = sceneColor.size(int(0)) as Node<'ivec2'>;
    const pixel = vec2(1).div(vec2(size));
    const tap = (x: number, y: number): Node<'vec4'> => {
      const color = sceneColor.sample(uv().add(pixel.mul(vec2(x, y))));
      const bright = smoothstep(threshold, threshold.add(smoothWidth), luminance(color.rgb));
      return mix(vec4(0), color, bright);
    };
    return tap(-1, -1).add(tap(1, -1)).add(tap(-1, 1)).add(tap(1, 1)).mul(float(0.25));
  };
  const blur = (Reflect.get(glow, '_getSeparableBlurMaterial') as BlurMaker).bind(glow);
  Reflect.set(glow, '_getSeparableBlurMaterial', (context: unknown, kernelRadius: number) =>
    blur(context, Math.ceil(kernelRadius / 2)),
  );
  return glow;
}
