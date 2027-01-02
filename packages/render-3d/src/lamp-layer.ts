import type { AssetBuild, AssetMaterial, LampStyle, MaterialName } from '@neon-transit/assets';
import {
  atDetail,
  createMaterials,
  findGenerator,
  HEX,
  LAMP_DETAIL_FROM,
  light,
  MATERIALS,
  streetLamp,
} from '@neon-transit/assets';
import type { BufferGeometry, InstancedMesh, Node } from 'three/webgpu';
import {
  DoubleSide,
  Group,
  Matrix4,
  Quaternion,
  Vector3,
} from 'three/webgpu';
import { float, max, mix, positionWorld, select, uniform, vec3 } from 'three/tsl';
import type { Lamp } from './lamps.ts';
import type { StreetLight } from './surfaces.ts';
import { DAY_GLOW, lightBuildings } from './surfaces.ts';
import { lampOn, lampWarm } from './lamp-switch.ts';
import { DETAIL_TINT } from './lod.ts';
import { thickenShadow } from './thin-shadow.ts';
import { instancedMesh } from './instanced.ts';
import { markCaster } from './perf-knobs.ts';

const LAMP = findGenerator('lamp');
/** The lamp's levels, nearest first: full, medium, low (boxes). */
const LEVELS: readonly string[] = LAMP?.details ?? ['medium'];
/** Metres from the camera at which each level takes over: the generator's, judged in the asset viewer. */
const DETAIL_FROM: readonly number[] = LAMP?.detailFrom ?? [0];
/** A sodium head just switched on: dim and red, before it warms to orange (lamp-switch.ts). */
const SODIUM_COLD = vec3(0.55, 0.12, 0.08);

/** Until a camera is given, every lamp is drawn at the level the city always used. */
const DEFAULT_LEVEL = Math.max(0, LEVELS.indexOf(LAMP?.detail ?? 'medium'));
/**
 * The lamps of the nearest two levels (full, medium: to 240 m, a little short of where the sun's
 * shadow starts to fade) cast it: the post, arm and head, not the glass that glows. Each is one
 * more draw in the shadow pass per mesh, never one per lamp.
 */
const CAST_LEVELS = 1;
/** A lamp switches level only this far past the line, so one on it doesn't flicker. */
const DETAIL_SLACK = 0.06;
/** Lamps are only sorted again once the camera has moved this far, metres. */
const RESORT = 2;

/** A lamp of one style and colour, its glass recoloured so one model serves every seed. */
function lampModel(style: LampStyle, sodium: boolean, detail: string): AssetBuild {
  const build = atDetail(
    detail,
    () => streetLamp(style === 'lantern' ? 3 : 7, style, detail === 'low'),
    LAMP_DETAIL_FROM,
  );
  const glow = build.parts.get('glow');
  if (glow !== undefined) {
    const target = light(sodium ? HEX.sodium : HEX.led, 1);
    const colors = glow.colors;
    for (let i = 0; i < colors.length; i += 3) {
      // Capped: a city has thousands, and full-strength heads turn the overview to glitter.
      const k = Math.min(
        sodium ? 2.2 : 1.5,
        Math.max(colors[i] ?? 0, colors[i + 1] ?? 0, colors[i + 2] ?? 0),
      );
      colors[i] = target[0] * k;
      colors[i + 1] = target[1] * k;
      colors[i + 2] = target[2] * k;
    }
  }
  return build;
}

/** One style and colour of lamp: its lamps' placements, and per level a mesh per material. */
interface LampGroup {
  readonly matrices: Float32Array;
  readonly lamps: readonly Lamp[];
  readonly meshes: (readonly InstancedMesh[])[];
}

/**
 * The street lamps: per style and colour, an instanced mesh per material per
 * level of detail, each lamp drawn in the level for its distance from the
 * camera (as the cars are). Their own materials, so they stay solid when the
 * buildings go see-through.
 */
export class LampLayer {
  readonly root = new Group();
  /** Triangles with every lamp at the default level. */
  triangles = 0;
  draws = 0;
  private groups: LampGroup[] = [];
  private levelOf: Uint8Array[] = [];
  private readonly materials: Record<MaterialName, AssetMaterial>[];
  private geometries: BufferGeometry[] = [];
  private readonly geometryFor: (
    build: AssetBuild,
    name: MaterialName,
  ) => BufferGeometry | undefined;
  private readonly tint = uniform(0);
  private lastEye: readonly number[] | undefined;

  constructor(
    lamps: readonly Lamp[],
    lit: StreetLight,
    geometryFor: (build: AssetBuild, name: MaterialName) => BufferGeometry | undefined,
  ) {
    this.root.name = 'lamps';
    this.materials = LEVELS.map((_, level) => {
      const materials = createMaterials();
      lightBuildings(materials, lit);
      // The heads come on by neighbourhood, not all together (lamp-switch.ts); by day as before.
      const glass = materials.glow;
      const on = lampOn(lit.day, positionWorld.x, positionWorld.z);
      const warm = max(lampWarm(lit.day, positionWorld.x, positionWorld.z), float(1).sub(on));
      const e = glass.nodes.emissive;
      // Sodium glass is the orange one: next to no blue.
      const sodium = e.z.lessThan(e.x.mul(0.5));
      const tint = select(sodium, mix(SODIUM_COLD, vec3(1, 1, 1), warm), vec3(1, 1, 1));
      glass.material.emissiveNode = e.mul(tint).mul(mix(float(DAY_GLOW), float(1), on));
      // Debug: the level's colour, lit up so it shows by night too.
      const paint = vec3(...(DETAIL_TINT[level] ?? [1, 1, 1]));
      for (const name of MATERIALS) {
        const { material, nodes } = materials[name];
        const emissive = (material.emissiveNode ?? nodes.emissive) as Node<'vec3'>;
        material.colorNode = mix(nodes.color, paint, this.tint);
        material.emissiveNode = mix(emissive, paint.mul(0.6), this.tint);
      }
      return materials;
    });
    this.geometryFor = geometryFor;
    this.setLamps(lamps);
  }

  /** Puts up these lamps in place of those it had (a city edited), with the same materials. */
  setLamps(lamps: readonly Lamp[]): void {
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
    this.root.clear();
    this.groups = [];
    this.levelOf = [];
    this.geometries = [];
    this.lastEye = undefined;
    const { geometryFor } = this;
    const byKey = new Map<string, Lamp[]>();
    for (const lamp of lamps) {
      const key = `${lamp.style}:${lamp.sodium ? 'sodium' : 'led'}`;
      const list = byKey.get(key);
      if (list === undefined) {
        byKey.set(key, [lamp]);
      } else {
        list.push(lamp);
      }
    }
    const matrix = new Matrix4();
    const turn = new Quaternion();
    const zAxis = new Vector3(0, 0, 1);
    const one = new Vector3(1, 1, 1);
    const at = new Vector3();
    let triangles = 0;
    let draws = 0;
    for (const [key, list] of byKey) {
      const first = list[0];
      if (first === undefined) {
        continue;
      }
      const matrices = new Float32Array(list.length * 16);
      list.forEach((lamp, i) => {
        turn.setFromAxisAngle(zAxis, lamp.rotation);
        matrix.compose(at.set(lamp.x, lamp.y, lamp.z), turn, one).toArray(matrices, i * 16);
      });
      const meshes = LEVELS.map((detail, level) => {
        const model = lampModel(first.style, first.sodium, detail);
        const out: InstancedMesh[] = [];
        for (const name of model.parts.keys()) {
          const geometry = geometryFor(model, name);
          const material = this.materials[level]?.[name].material;
          if (geometry === undefined || material === undefined) {
            continue;
          }
          this.geometries.push(geometry);
          const mesh = instancedMesh(geometry, material, list.length);
          mesh.name = `lamp-${key}-${detail}-${name}`;
          // Static usage: the re-sort sets needsUpdate; a dynamic buffer would go up whole in every pass.
          mesh.castShadow = level <= CAST_LEVELS && name !== 'glow';
          if (mesh.castShadow) {
            material.shadowSide = DoubleSide;
            thickenShadow(material);
          }
          markCaster(mesh, 'lamps');
          // Bounds over every lamp of the group, whichever level they end up in.
          (mesh.instanceMatrix.array as Float32Array).set(matrices);
          mesh.computeBoundingSphere();
          if (level === DEFAULT_LEVEL) {
            const index = geometry.getIndex();
            const vertices = index === null ? geometry.getAttribute('position').count : index.count;
            triangles += (vertices / 3) * list.length;
            draws++;
          }
          mesh.count = level === DEFAULT_LEVEL ? list.length : 0;
          mesh.visible = mesh.count > 0;
          this.root.add(mesh);
          out.push(mesh);
        }
        return out;
      });
      this.groups.push({ matrices, lamps: list, meshes });
      this.levelOf.push(new Uint8Array(list.length).fill(DEFAULT_LEVEL));
    }
    this.triangles = triangles;
    this.draws = draws;
  }

  /** Debug: paint each lamp its level's colour. */
  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** Draws each lamp at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    const last = this.lastEye;
    if (
      last !== undefined &&
      Math.hypot(eye[0] - (last[0] ?? 0), eye[1] - (last[1] ?? 0), eye[2] - (last[2] ?? 0)) < RESORT
    ) {
      return;
    }
    this.lastEye = [...eye];
    const top = Math.min(LEVELS.length, DETAIL_FROM.length) - 1;
    this.groups.forEach((group, g) => {
      const levels = this.levelOf[g];
      if (levels === undefined) {
        return;
      }
      const counts = group.meshes.map(() => 0);
      group.lamps.forEach((lamp, i) => {
        const d = Math.hypot(lamp.x - eye[0], lamp.y - eye[1], lamp.z - eye[2]);
        let level = levels[i] ?? DEFAULT_LEVEL;
        while (level < top && d > (DETAIL_FROM[level + 1] ?? 0) * (1 + DETAIL_SLACK)) {
          level++;
        }
        while (level > 0 && d < (DETAIL_FROM[level] ?? 0) * (1 - DETAIL_SLACK)) {
          level--;
        }
        levels[i] = level;
        const slot = counts[level] ?? 0;
        counts[level] = slot + 1;
        const from = group.matrices.subarray(i * 16, i * 16 + 16);
        for (const mesh of group.meshes[level] ?? []) {
          (mesh.instanceMatrix.array as Float32Array).set(from, slot * 16);
        }
      });
      group.meshes.forEach((meshes, level) => {
        for (const mesh of meshes) {
          mesh.count = counts[level] ?? 0;
          mesh.visible = mesh.count > 0;
          mesh.instanceMatrix.needsUpdate = true;
        }
      });
    });
  }

  dispose(): void {
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
    for (const materials of this.materials) {
      for (const name of MATERIALS) {
        materials[name].material.dispose();
      }
    }
  }
}
