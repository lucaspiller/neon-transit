import { AssetBuilder, atDetail, pickTree, plantTrees, Random } from '@neon-transit/assets';
import type { Detail } from '@neon-transit/assets';
import type { Material } from 'three/webgpu';
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix4,
  Object3D,
} from 'three/webgpu';
import { woodsAt } from './surroundings-cover.ts';
import type { Landscape } from './surroundings-field.ts';
import { hash2, smoothstep } from './surroundings-noise.ts';
import { instancedMesh } from './instanced.ts';
import { markCaster } from './perf-knobs.ts';

/**
 * The forest round the city, from the shared tree library, drawn in the city's own material for
 * its trees (the one their leaves have inside the city): a few trees built once at the
 * library's two coarsest levels (`low`, 24 triangles; `lowest`, an 8-triangle kite) and
 * instanced over the land, one draw per tree and level. Planted on a jittered grid whose cells
 * widen with distance from the city, where the woods are (surroundings-cover.ts) and thinning
 * to nothing by FOREST_END; beyond that the far hills carry only a forest tint in their colour.
 */

/** Distance past the city's edge (metres) where trees give way from `low` to `lowest`, and end. */
const LOW_END = 1100;
const FOREST_END = 3600;
/** Trees built once, and each level's cell size (metres) and how much of its cells it fills at most. */
const PROTOTYPES = 6;
const BANDS: readonly {
  readonly detail: Detail;
  readonly from: number;
  readonly to: number;
  readonly cell: number;
  readonly fill: number;
}[] = [
  { detail: 'low', from: 14, to: 450, cell: 24, fill: 0.7 },
  { detail: 'low', from: 450, to: LOW_END, cell: 44, fill: 0.55 },
  { detail: 'lowest', from: LOW_END, to: 2000, cell: 46, fill: 0.45 },
  { detail: 'lowest', from: 2000, to: FOREST_END, cell: 70, fill: 0.3 },
];

interface Proto {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly uvs: Float32Array;
  readonly facade: Float32Array;
  readonly windows: Float32Array;
}

/** One tree of the library at `detail`, its parts merged: z up, standing at the origin. */
function prototype(random: Random, detail: Detail): Proto {
  const spec = pickTree(random, 'wild');
  const build = atDetail(detail, () => {
    const builder = new AssetBuilder();
    plantTrees(builder, [{ ...spec, x: 0, y: 0, z: 0 }]);
    return builder.build();
  });
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const facade: number[] = [];
  const windows: number[] = [];
  for (const [, mesh] of build.parts) {
    positions.push(...mesh.positions);
    normals.push(...mesh.normals);
    colors.push(...mesh.colors);
    uvs.push(...mesh.uvs);
    facade.push(...mesh.facade);
    windows.push(...mesh.windows);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    facade: new Float32Array(facade),
    windows: new Float32Array(windows),
  };
}

export interface Forest {
  readonly root: Group;
  readonly stats: { readonly triangles: number; readonly draws: number; readonly trees: number };
  dispose(): void;
}

export function createForest(
  land: Landscape,
  seed: number,
  size: number,
  material: Material,
): Forest {
  const root = new Group();
  root.name = 'forest';
  const owned: { dispose(): void }[] = [];
  let triangles = 0;
  let draws = 0;
  let trees = 0;
  const random = new Random(seed * 7 + 11);
  // Trees are built once per level, same tree at every level so a species keeps its look.
  const kinds = Array.from({ length: PROTOTYPES }, (_, k) => {
    const sub = random.int(1, 0x7fffffff);
    return {
      low: prototype(new Random(sub), 'low'),
      lowest: prototype(new Random(sub), 'lowest'),
      k,
    };
  });
  const margin = FOREST_END;
  const x0 = -margin;
  const x1 = size + margin;
  // Where each kind's instances go, per level.
  const spots = new Map<string, number[]>();
  for (const band of BANDS) {
    const cells = Math.ceil((x1 - x0) / band.cell);
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const cx = x0 + (i + 0.5) * band.cell;
        const cy = x0 + (j + 0.5) * band.cell;
        const d = land.outside(cx, cy);
        if (d < band.from || d >= band.to) {
          continue;
        }
        const thin = 1 - smoothstep(1400, FOREST_END, d);
        const h = land.height(cx, cy);
        const dh = 14;
        const slope = Math.min(
          1,
          Math.hypot(land.height(cx + dh, cy) - h, land.height(cx, cy + dh) - h) / (dh * 1.2),
        );
        const woods = woodsAt(seed, cx, cy, h, slope, d);
        const roll = hash2(i, j, seed + band.cell);
        if (h < 2 || roll > woods * band.fill * thin * 1.6 || roll > band.fill) {
          continue;
        }
        const jx = (hash2(i, j, seed + 1) - 0.5) * band.cell * 0.9;
        const jy = (hash2(i, j, seed + 2) - 0.5) * band.cell * 0.9;
        const x = cx + jx;
        const y = cy + jy;
        const pick = Math.floor(hash2(i, j, seed + 3) * PROTOTYPES);
        const scale = 0.7 + hash2(i, j, seed + 4) * 0.5;
        const yaw = hash2(i, j, seed + 5) * Math.PI * 2;
        const key = `${band.detail}:${String(pick)}`;
        const list = spots.get(key) ?? [];
        // Sunk a little, so a slope under the foot hides the trunk's base.
        list.push(x, y, land.height(x, y) - 0.4, scale, yaw);
        spots.set(key, list);
      }
    }
  }
  const dummy = new Object3D();
  for (const [key, list] of spots) {
    const [detail, index] = key.split(':') as [Detail, string];
    const kind = kinds[Number(index)];
    const proto = detail === 'low' ? kind?.low : kind?.lowest;
    if (proto === undefined) {
      continue;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(proto.positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(proto.normals, 3));
    geometry.setAttribute('color', new BufferAttribute(proto.colors, 3));
    // What the city's materials read (see scene.ts geometryOf).
    geometry.setAttribute('uv', new BufferAttribute(proto.uvs, 2));
    geometry.setAttribute('facade', new BufferAttribute(proto.facade, 4));
    geometry.setAttribute('windows', new BufferAttribute(proto.windows, 4));
    geometry.setAttribute(
      'lot',
      new BufferAttribute(new Float32Array(proto.positions.length / 3), 1),
    );
    // The roof material darkens walls' feet by baked heights (see occlusion-look.ts); a crown has none.
    geometry.setAttribute(
      'occ',
      new BufferAttribute(new Uint16Array((proto.positions.length / 3) * 2), 2, true),
    );
    const count = list.length / 5;
    const mesh = instancedMesh(geometry, material, count);
    const matrix = new Matrix4();
    for (let n = 0; n < count; n++) {
      const s = list[n * 5 + 3] ?? 1;
      dummy.position.set(list[n * 5] ?? 0, list[n * 5 + 1] ?? 0, list[n * 5 + 2] ?? 0);
      dummy.rotation.set(0, 0, list[n * 5 + 4] ?? 0);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      matrix.copy(dummy.matrix);
      mesh.setMatrixAt(n, matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = `forest-${key}`;
    // The near trees cast onto the ground about them; the far forest is beyond the shadow map.
    mesh.castShadow = detail === 'low';
    markCaster(mesh, 'forest');
    root.add(mesh);
    owned.push(geometry, mesh);
    triangles += (proto.positions.length / 9) * count;
    trees += count;
    draws++;
  }
  return {
    root,
    stats: { triangles: Math.round(triangles), draws, trees },
    dispose() {
      for (const o of owned) {
        o.dispose();
      }
    },
  };
}
