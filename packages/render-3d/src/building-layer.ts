import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { DETAILS, findGenerator, MATERIALS } from '@neon-transit/assets';
import type { BufferGeometry, Node } from 'three/webgpu';
import { Group, Mesh } from 'three/webgpu';
import { float, mix, step, uniform, vec3 } from 'three/tsl';
import type { BuildingTile } from './buildings.ts';
import { TILE_DETAILS } from './buildings.ts';
import type { PackedMesh } from './pack.ts';
import { boxDistance, DETAIL_TINT, detailLevel } from './terrain-lod.ts';

/**
 * Metres from the camera to a tile's box at which each of TILE_DETAILS takes
 * over: the building generators' detailFrom, for the levels tiles are built at.
 */
const DETAIL_FROM: readonly number[] = (() => {
  const from = findGenerator('tenement')?.detailFrom ?? [0];
  return TILE_DETAILS.map((detail, level) =>
    level === 0 ? 0 : (from[DETAILS.indexOf(detail)] ?? Infinity),
  );
})();

/** Per object, its level's index in DETAILS: what the debug tint paints. */
const DETAIL_KEY = 'detail';

interface Tile {
  readonly groups: readonly Group[];
  readonly box: readonly number[];
  level: number;
}

/**
 * The buildings: per tile, a group of meshes (one per material) at each of
 * TILE_DETAILS, and per tile only the level for its distance from the camera
 * shown. Every level shares the city's building materials, so the overlays,
 * hidden lots and see-through reach them all. Nearest level until `update`
 * is given a camera.
 */
export class BuildingLayer {
  readonly root = new Group();
  /** At the nearest level. */
  readonly triangles: number;
  /** Draws at the nearest level. */
  readonly drawables: number;
  private readonly tiles: Tile[] = [];
  private readonly geometries: BufferGeometry[] = [];
  private readonly tint = uniform(0);

  constructor(
    tiles: readonly BuildingTile[],
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    geometryOf: (packed: PackedMesh) => BufferGeometry,
  ) {
    this.root.name = 'buildings';
    let triangles = 0;
    let drawables = 0;
    for (const tile of tiles) {
      const groups = tile.levels.map((meshes, level) => {
        const group = new Group();
        group.name = `tile-${String(tile.ix)}-${String(tile.iy)}-${String(level)}`;
        group.visible = level === 0;
        for (const [name, packed] of meshes) {
          const geometry = geometryOf(packed);
          this.geometries.push(geometry);
          const mesh = new Mesh(geometry, materials[name].material);
          mesh.name = name;
          mesh.userData[DETAIL_KEY] = DETAILS.indexOf(TILE_DETAILS[level] ?? 'medium');
          group.add(mesh);
          if (level === 0) {
            triangles += packed.positions.length / 9;
            drawables++;
          }
        }
        this.root.add(group);
        return group;
      });
      this.tiles.push({ groups, box: tile.box, level: 0 });
    }
    this.triangles = triangles;
    this.drawables = drawables;
  }

  /**
   * Adds the debug tint to the building materials: each mesh its level's
   * colour, lit up so it shows by night too. Call after anything else that
   * sets their colour and emissive (the overlay's tintBuildings).
   */
  paintDetail(materials: Readonly<Record<MaterialName, AssetMaterial>>): void {
    const detail = uniform(0).onObjectUpdate(({ object }) => {
      const value: unknown = object?.userData[DETAIL_KEY];
      return typeof value === 'number' ? value : 0;
    });
    let paint: Node<'vec3'> = vec3(...(DETAIL_TINT[0] ?? [1, 1, 1]));
    for (let level = 1; level < DETAIL_TINT.length; level++) {
      const color = vec3(...(DETAIL_TINT[level] ?? [1, 1, 1]));
      paint = mix(paint, color, step(float(level - 0.5), detail));
    }
    for (const name of MATERIALS) {
      const { material, nodes } = materials[name];
      const color = (material.colorNode ?? nodes.color) as Node<'vec3'>;
      const emissive = (material.emissiveNode ?? nodes.emissive) as Node<'vec3'>;
      material.colorNode = mix(color, paint, this.tint);
      material.emissiveNode = mix(emissive, paint.mul(0.35), this.tint);
      material.needsUpdate = true;
    }
  }

  /** Debug: paint each tile its level's colour (once paintDetail has wired it in). */
  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** Shows each tile at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    for (const tile of this.tiles) {
      const level = detailLevel(boxDistance(eye, tile.box), tile.level, DETAIL_FROM);
      if (level !== tile.level) {
        const old = tile.groups[tile.level];
        const now = tile.groups[level];
        if (old !== undefined) {
          old.visible = false;
        }
        if (now !== undefined) {
          now.visible = true;
        }
        tile.level = level;
      }
    }
  }

  dispose(): void {
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
  }
}
