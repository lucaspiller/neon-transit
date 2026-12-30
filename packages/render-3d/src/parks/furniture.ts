import type { AssetBuild, MaterialName, Paint, Vec3 } from '@neon-transit/assets';
import { light, MeshData, place, Random, scale, shapes, srgb } from '@neon-transit/assets';
import type { Matrix4 } from 'three/webgpu';
import { detailNow } from './detail.ts';

/**
 * Park furniture: benches, kiosks, bike racks and fountains, after the ones
 * round the elevated line's squares, with fewer parts as the level drops.
 * Each takes its own seed, so it is the same at every level.
 */

const WARM = 0xffc27a;
const STEEL: Paint = { color: scale(srgb(0x2a2e36), 0.9) };
const WOOD: Paint = { color: scale(srgb(0x6a4a30), 0.7) };
const KIOSKS = [0x24403a, 0x3a2a24, 0x23304a];
const AWNINGS = [0x8a2a2a, 0x1f5a5a, 0x7a5a1a];

/** Meshes by material. */
export class Parts {
  readonly meshes = new Map<MaterialName, MeshData>();

  add(material: MaterialName, mesh: MeshData, matrix?: Matrix4): void {
    let target = this.meshes.get(material);
    if (target === undefined) {
      target = new MeshData();
      this.meshes.set(material, target);
    }
    target.append(mesh, matrix);
  }

  include(build: AssetBuild, matrix?: Matrix4): void {
    for (const [name, mesh] of build.parts) {
      this.add(name, mesh, matrix);
    }
  }

  build(): AssetBuild {
    return { parts: this.meshes, lights: [] };
  }
}

/** A park bench, its sitter facing +x, its middle at the origin. */
export function bench(): AssetBuild {
  const parts = new Parts();
  parts.add('paint', shapes.box(0.45, 1.7, 0.06, WOOD), place(0, 0, 0.42));
  parts.add('paint', shapes.box(0.06, 1.7, 0.4, WOOD), place(-0.24, 0, 0.5));
  if (detailNow() === 0) {
    for (const y of [-0.7, 0.7]) {
      parts.add('metal', shapes.box(0.5, 0.06, 0.42, STEEL), place(-0.02, y, 0));
    }
  }
  return parts.build();
}

/** A news kiosk: a dark box with a lit hatch and an awning on its +x face. */
export function kiosk(seed: number): AssetBuild {
  const random = new Random(seed);
  const parts = new Parts();
  const body: Paint = { color: scale(srgb(random.pick(KIOSKS)), 0.8) };
  const awning: Paint = { color: scale(srgb(random.pick(AWNINGS)), 0.9) };
  parts.add('paint', shapes.box(2.4, 3, 2.5, body), place(0, 0, 0));
  parts.add('metal', shapes.box(2.7, 3.3, 0.16, STEEL), place(0, 0, 2.5));
  parts.add('glow', shapes.box(0.04, 2.4, 1, { color: light(WARM, 0.7) }), place(1.21, 0, 1));
  if (detailNow() <= 1) {
    parts.add('paint', shapes.box(0.5, 2.6, 0.08, body), place(1.3, 0, 0.92));
    parts.add('paint', shapes.box(0.9, 3.1, 0.06, awning), place(1.6, 0, 2.15));
    parts.add('glow', shapes.box(0.04, 2, 0.3, { color: light(WARM, 2.4) }), place(1.36, 0, 2.6));
  }
  return parts.build();
}

/** Five steel hoops in a row along y, a bike or two locked to them. */
export function bikeRack(seed: number): AssetBuild {
  const random = new Random(seed);
  const parts = new Parts();
  for (let i = 0; i < 5; i++) {
    const y = (i - 2) * 0.9;
    const hoop: Vec3[] = [[0.35, y, 0]];
    for (let k = 0; k <= 6; k++) {
      const a = (k / 6) * Math.PI;
      hoop.push([Math.cos(a) * 0.35, y, 0.45 + Math.sin(a) * 0.4]);
    }
    hoop.push([-0.35, y, 0]);
    parts.add('metal', shapes.tube(hoop, 0.03, STEEL, 4));
    if (random.chance(0.4)) {
      const frame: Paint = {
        color: scale(srgb(random.pick([0x1a1a20, 0x8a2020, 0x2a5ad0, 0xd0d0d0])), 0.8),
      };
      for (const x of [-0.55, 0.55]) {
        const wheel: Vec3[] = [];
        for (let k = 0; k <= 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          wheel.push([x + Math.cos(a) * 0.33, y + 0.12, 0.33 + Math.sin(a) * 0.33]);
        }
        parts.add('rubber', shapes.tube(wheel, 0.025, { color: srgb(0x111114) }, 3));
      }
      parts.add(
        'paint',
        shapes.tube(
          [
            [-0.55, y + 0.12, 0.33],
            [-0.1, y + 0.12, 0.75],
            [0.45, y + 0.12, 0.8],
            [0.55, y + 0.12, 0.33],
          ],
          0.025,
          frame,
          3,
        ),
      );
    }
  }
  return parts.build();
}

const RIM: Paint = { color: scale(srgb(0x45474b), 0.8) };
const WATER: Paint = { color: srgb(0x0a1418) };

/** A round basin `r` across with a low jet, its middle at the origin. */
export function fountain(r: number): AssetBuild {
  const parts = new Parts();
  const level = detailNow();
  const sides = level === 0 ? 20 : level === 1 ? 14 : 8;
  parts.add(
    'stone',
    shapes.lathe(
      [
        [r - 0.35, 0.3],
        [r - 0.35, 0.5],
        [r, 0.5],
        [r, 0],
      ],
      RIM,
      sides,
    ),
  );
  parts.add('paint', shapes.cylinder(r - 0.34, 0.3, WATER, sides));
  if (level <= 1) {
    parts.add('stone', shapes.cylinder(0.5, 0.7, RIM, 8, 0.35), place(0, 0, 0.3));
    parts.add(
      'glow',
      shapes.cylinder(0.12, 1.1, { color: light(0xd8ecff, 1.6) }, 6, 0.04),
      place(0, 0, 1),
    );
    // Lights under the water's edge, warm, looking in.
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      parts.add(
        'glow',
        shapes.box(0.2, 0.2, 0.04, { color: light(WARM, 4) }),
        place(Math.cos(a) * (r - 0.6), Math.sin(a) * (r - 0.6), 0.31, a),
      );
    }
  }
  return parts.build();
}
