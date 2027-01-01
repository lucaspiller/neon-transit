// A contact-occlusion decal for a vehicle: one quad, one draw call, no shadow map. A soft
// rounded box, sized from the build's bounds, spreads past the sills and bumpers so it shows
// from any angle; tighter, darker patches sit under each tyre, found where the rubber touches
// the ground. The asset viewer puts one under its close-up vehicle; the city instances one per
// fleet under its cars, buses and tram cars, by day and by night, so they sit on the road.
import type { AssetBuild } from '@neon-transit/assets';
import { boundsOf } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import { MeshBasicNodeMaterial, PlaneGeometry } from 'three/webgpu';
import { abs, cameraPosition, float, max, mix, positionWorld, uv, vec2 } from 'three/tsl';
import type { Blob } from './shadows.ts';
import { blobKeep } from './sun-shadow.ts';

/** Metres the shadow spreads past the rounded box (its falloff ends at 0.7). */
const MARGIN = 0.75;

interface Patch {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Each tyre's footprint: rubber vertices near the ground, grouped by distance. */
export function tyreContacts(build: AssetBuild): Patch[] {
  const patches: Patch[] = [];
  const p = build.parts.get('rubber')?.positions ?? [];
  for (let i = 0; i < p.length; i += 3) {
    const [x = 0, y = 0, z = 0] = [p[i], p[i + 1], p[i + 2]];
    if (z > 0.05) continue;
    const near = patches.find(
      (t) => x > t.minX - 0.5 && x < t.maxX + 0.5 && y > t.minY - 0.5 && y < t.maxY + 0.5,
    );
    if (near === undefined) {
      patches.push({ minX: x, maxX: x, minY: y, maxY: y });
    } else {
      near.minX = Math.min(near.minX, x);
      near.maxX = Math.max(near.maxX, x);
      near.minY = Math.min(near.minY, y);
      near.maxY = Math.max(near.maxY, y);
    }
  }
  return patches;
}

/**
 * A vehicle's contact shadow in its own asset space (z up): a quad `lift`
 * metres above its base, centred under the build's bounds, and its material. By day, where the
 * sun's shadow shows, it keeps `keep` of its darkness: the body it sits under doesn't cast one.
 */
export function vehicleShadowShape(build: AssetBuild, lift: number, keep = 0.7): Blob {
  const { min, max: top } = boundsOf(build);
  const cx = (min[0] + top[0]) / 2;
  const cy = (min[1] + top[1]) / 2;
  // Inset a little: mirrors and bumpers stick out past the body.
  const hx = (top[0] - min[0]) / 2 - 0.1;
  const hy = (top[1] - min[1]) / 2 - 0.1;
  const width = 2 * (hx + MARGIN);
  const depth = 2 * (hy + MARGIN);
  const material = new MeshBasicNodeMaterial({
    color: 0x000000,
    transparent: true,
    depthWrite: false,
  });
  // Metres from the bounds' centre: x along the vehicle, y across it (the plane's v is asset y).
  const point = uv().sub(0.5).mul(vec2(width, depth));
  // Rounded box, corner 0.5 m; d is metres outside its edge.
  const q = abs(point).sub(vec2(hx - 0.5, hy - 0.5));
  const d = max(q, vec2(0)).length().sub(0.5);
  const body = float(1).sub(d.smoothstep(-0.35, 0.7)).mul(0.6);
  let tyres: Node<'float'> = float(0);
  for (const t of tyreContacts(build)) {
    const at = vec2((t.minX + t.maxX) / 2 - cx, (t.minY + t.maxY) / 2 - cy);
    const half = vec2(
      Math.max(0.4, (t.maxX - t.minX) / 2 + 0.25),
      Math.max(0.2, (t.maxY - t.minY) / 2 + 0.1),
    );
    const tyre = float(1).sub(point.sub(at).div(half).length().smoothstep(0.2, 1));
    tyres = tyres.add(tyre.mul(0.9));
  }
  // Sine of the view ray's elevation over the ground. At a grazing view a patch squashes into a
  // thin, hard-edged dark lens that reads as an object, so the tyre patches fade out and the
  // body shadow lightens; from the usual 25 degrees down and above both are untouched.
  const elevation = cameraPosition.sub(positionWorld).normalize().y;
  const seen = elevation.smoothstep(0.05, 0.4);
  material.opacityNode = body
    .mul(mix(0.45, 1, seen))
    .add(tyres.mul(seen))
    .clamp(0, 0.95)
    .mul(blobKeep(keep));
  // Pulled nearer than a line's route band (which pulls itself over the road), so it darkens
  // the band too.
  material.polygonOffset = true;
  material.polygonOffsetFactor = -4;
  material.polygonOffsetUnits = -8;
  const geometry = new PlaneGeometry(width, depth).translate(cx, cy, lift);
  return { geometry, material };
}
