import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { DETAILS, findGenerator, MATERIALS } from '@neon-transit/assets';
import type { BufferGeometry, Node } from 'three/webgpu';
import { Group, Mesh } from 'three/webgpu';
import { float, mix, step, uniform, vec3 } from 'three/tsl';
import type { BuildingTile } from './buildings.ts';
import { TILE_DETAILS } from './buildings.ts';
import type { PackedMesh } from './pack.ts';
import type { FullTiles } from './full-tiles.ts';
import { boxDistance, DETAIL_TINT, detailLevel } from './terrain-lod.ts';

/**
 * Metres from the camera to a tile's box at which each of DETAILS takes over:
 * the building generators' detailFrom.
 */
const DETAIL_FROM: readonly number[] = findGenerator('tenement')?.detailFrom ?? [0];

/** Full tiles kept built at most; past it, the farthest not wanted go. */
const MAX_FULL = 8;

/** Per object, its level's index in DETAILS: what the debug tint paints. */
const DETAIL_KEY = 'detail';

interface Tile {
  readonly ix: number;
  readonly iy: number;
  /** Per level of DETAILS; full only once built. */
  readonly groups: (Group | undefined)[];
  readonly box: readonly number[];
  /** The level its distance asks for, in DETAILS. */
  level: number;
  /** The level shown: medium while full is still building. */
  shown: number;
  /** From the camera, at the last update. */
  distance: number;
}

/**
 * The buildings: per tile, a group of meshes (one per material) at each of
 * DETAILS, and per tile only the level for its distance from the camera
 * shown. Medium and low come with the city; full is built for a tile when the
 * camera comes near it (FullTiles), and medium stands in till then. Every
 * level shares the city's building materials, so the overlays, hidden lots and
 * see-through reach them all. Medium until `update` is given a camera.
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
  private readonly materials: Readonly<Record<MaterialName, AssetMaterial>>;
  private readonly geometryOf: (packed: PackedMesh) => BufferGeometry;
  private readonly full: FullTiles | undefined;
  private readonly start = DETAILS.indexOf(TILE_DETAILS[0] ?? 'medium');

  constructor(
    tiles: readonly BuildingTile[],
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    geometryOf: (packed: PackedMesh) => BufferGeometry,
    full?: FullTiles,
  ) {
    this.materials = materials;
    this.geometryOf = geometryOf;
    this.full = full;
    this.root.name = 'buildings';
    let triangles = 0;
    let drawables = 0;
    for (const tile of tiles) {
      const groups: (Group | undefined)[] = DETAILS.map(() => undefined);
      tile.levels.forEach((meshes, i) => {
        const level = DETAILS.indexOf(TILE_DETAILS[i] ?? 'medium');
        const group = this.group(tile.ix, tile.iy, level, meshes);
        group.visible = level === this.start;
        groups[level] = group;
        if (level === this.start) {
          for (const packed of meshes.values()) {
            triangles += packed.positions.length / 9;
            drawables++;
          }
        }
      });
      const { ix, iy, box } = tile;
      const start = this.start;
      this.tiles.push({ ix, iy, groups, box, level: start, shown: start, distance: Infinity });
    }
    this.triangles = triangles;
    this.drawables = drawables;
    if (full !== undefined) {
      full.onDone = (ix, iy, meshes) => {
        this.arrive(ix, iy, meshes);
      };
    }
  }

  /** One tile's meshes at one level, in the scene, hidden. */
  private group(
    ix: number,
    iy: number,
    level: number,
    meshes: ReadonlyMap<MaterialName, PackedMesh>,
  ): Group {
    const group = new Group();
    group.name = `tile-${String(ix)}-${String(iy)}-${String(level)}`;
    group.visible = false;
    for (const [name, packed] of meshes) {
      const geometry = this.geometryOf(packed);
      this.geometries.push(geometry);
      const mesh = new Mesh(geometry, this.materials[name].material);
      mesh.name = name;
      mesh.userData[DETAIL_KEY] = level;
      group.add(mesh);
    }
    this.root.add(group);
    return group;
  }

  /** A full tile from the worker: shown if still wanted, and the farthest unwanted let go. */
  private arrive(ix: number, iy: number, meshes: ReadonlyMap<MaterialName, PackedMesh>): void {
    const tile = this.tiles.find((t) => t.ix === ix && t.iy === iy);
    if (tile === undefined || tile.groups[0] !== undefined) {
      return;
    }
    tile.groups[0] = this.group(ix, iy, 0, meshes);
    this.show(tile, tile.level);
    const built = this.tiles.filter((t) => t.groups[0] !== undefined && t.level !== 0);
    built.sort((a, b) => b.distance - a.distance);
    let count = this.tiles.filter((t) => t.groups[0] !== undefined).length;
    for (const t of built) {
      if (count <= MAX_FULL) {
        break;
      }
      this.drop(t);
      count--;
    }
  }

  /** Lets a tile's full level go, GPU memory and all. */
  private drop(tile: Tile): void {
    const group = tile.groups[0];
    if (group === undefined) {
      return;
    }
    this.root.remove(group);
    for (const child of group.children) {
      if (child instanceof Mesh) {
        const geometry = child.geometry as BufferGeometry;
        geometry.dispose();
        this.geometries.splice(this.geometries.indexOf(geometry), 1);
      }
    }
    tile.groups[0] = undefined;
  }

  /** Shows a tile at a level, or the nearest built one coarser than it. */
  private show(tile: Tile, level: number): void {
    let shown = level;
    while (tile.groups[shown] === undefined && shown < DETAILS.length - 1) {
      shown++;
    }
    if (shown === tile.shown) {
      return;
    }
    const old = tile.groups[tile.shown];
    const now = tile.groups[shown];
    if (old !== undefined) {
      old.visible = false;
    }
    if (now !== undefined) {
      now.visible = true;
    }
    tile.shown = shown;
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

  /**
   * Shows each tile at the level for its distance from `eye`, city space (z
   * up), and starts building full for the nearest tile that wants it.
   */
  update(eye: readonly [number, number, number]): void {
    let nearest: Tile | undefined;
    for (const tile of this.tiles) {
      tile.distance = boxDistance(eye, tile.box);
      const level = detailLevel(tile.distance, tile.level, DETAIL_FROM);
      tile.level = level;
      this.show(tile, level);
      if (level === 0 && tile.groups[0] === undefined) {
        if (nearest === undefined || tile.distance < nearest.distance) {
          nearest = tile;
        }
      }
    }
    if (nearest !== undefined && this.full?.idle === true) {
      this.full.build(nearest.ix, nearest.iy);
    }
  }

  dispose(): void {
    this.full?.dispose();
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
  }
}
