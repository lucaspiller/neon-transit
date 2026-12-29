import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { DETAILS, findGenerator, MATERIALS } from '@neon-transit/assets';
import type { BufferGeometry, Node } from 'three/webgpu';
import { Group, Mesh } from 'three/webgpu';
import { float, mix, step, uniform, vec3 } from 'three/tsl';
import type { BuildingTile } from './buildings.ts';
import { TILE_DETAILS } from './buildings.ts';
import type { PackedMesh } from './pack.ts';
import type { LazyTiles } from './lazy-tiles.ts';
import { boxDistance, DETAIL_TINT, detailLevel } from './terrain-lod.ts';

/**
 * Metres from the camera to a tile's box at which each of DETAILS takes over:
 * the building generators' detailFrom.
 */
const DETAIL_FROM: readonly number[] = findGenerator('tenement')?.detailFrom ?? [0];

/**
 * Per level of DETAILS built later (LazyTiles), the tiles kept built at most;
 * past it, the one wanted longest ago goes. About 5.5 MB a tile at full, 3 MB
 * at medium.
 */
const KEEP: Readonly<Partial<Record<number, number>>> = { 0: 15, 1: 30 };

/** Per object, its level's index in DETAILS: what the debug tint paints. */
const DETAIL_KEY = 'detail';

interface Tile {
  readonly ix: number;
  readonly iy: number;
  /** Per level of DETAILS; medium and full only once built. */
  readonly groups: (Group | undefined)[];
  readonly box: readonly number[];
  /** The level its distance asks for, in DETAILS. */
  level: number;
  /** The level shown: the nearest built one at or coarser than `level`. */
  shown: number;
  /** From the camera, at the last update. */
  distance: number;
  /** Per level of DETAILS, the update it was last wanted at, to let go the stalest first. */
  readonly wanted: number[];
}

/**
 * The buildings: per tile, a group of meshes (one per material) at each of
 * DETAILS, and per tile only the level for its distance from the camera
 * shown. Low and lowest come with the city; medium and full are built for a
 * tile when the camera first comes near it (LazyTiles), the next coarser
 * level standing in till then, and kept (up to KEEP tiles) for when it comes
 * back. Every level shares the city's building materials, so the overlays,
 * hidden lots and see-through reach them all. Low until `update` is given a
 * camera.
 */
export class BuildingLayer {
  readonly root = new Group();
  /** At the nearest level built with the city (low). */
  readonly triangles: number;
  /** Draws at the nearest level built with the city (low). */
  readonly drawables: number;
  private readonly tiles: Tile[] = [];
  private readonly geometries: BufferGeometry[] = [];
  private readonly tint = uniform(0);
  private readonly materials: Readonly<Record<MaterialName, AssetMaterial>>;
  private readonly geometryOf: (packed: PackedMesh) => BufferGeometry;
  private readonly lazy: LazyTiles | undefined;
  private updates = 0;
  private readonly start = DETAILS.indexOf(TILE_DETAILS[0] ?? 'medium');

  constructor(
    tiles: readonly BuildingTile[],
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    geometryOf: (packed: PackedMesh) => BufferGeometry,
    lazy?: LazyTiles,
  ) {
    this.materials = materials;
    this.geometryOf = geometryOf;
    this.lazy = lazy;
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
      const wanted = DETAILS.map(() => 0);
      this.tiles.push({
        ix,
        iy,
        groups,
        box,
        level: start,
        shown: start,
        distance: Infinity,
        wanted,
      });
    }
    this.triangles = triangles;
    this.drawables = drawables;
    if (lazy !== undefined) {
      lazy.onDone = (ix, iy, detail, meshes) => {
        this.arrive(ix, iy, DETAILS.indexOf(detail), meshes);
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

  /**
   * A tile from the worker at a level: shown if still wanted, and past KEEP
   * the tile at that level wanted longest ago let go (never one shown).
   */
  private arrive(
    ix: number,
    iy: number,
    level: number,
    meshes: ReadonlyMap<MaterialName, PackedMesh>,
  ): void {
    const tile = this.tiles.find((t) => t.ix === ix && t.iy === iy);
    if (tile === undefined || level < 0 || tile.groups[level] !== undefined) {
      return;
    }
    tile.groups[level] = this.group(ix, iy, level, meshes);
    this.show(tile, tile.level);
    const keep = KEEP[level] ?? Infinity;
    const built = this.tiles.filter((t) => t.groups[level] !== undefined);
    const spare = built.filter((t) => t.shown !== level);
    spare.sort((a, b) => (a.wanted[level] ?? 0) - (b.wanted[level] ?? 0));
    for (let i = 0; i < built.length - keep && i < spare.length; i++) {
      const stale = spare[i];
      if (stale !== undefined) {
        this.drop(stale, level);
      }
    }
  }

  /** Lets a tile's level go, GPU memory and all. */
  private drop(tile: Tile, level: number): void {
    const group = tile.groups[level];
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
    tile.groups[level] = undefined;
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
   * up), and starts building the nearest tile that wants a level not built.
   */
  update(eye: readonly [number, number, number]): void {
    this.updates++;
    let nearest: Tile | undefined;
    for (const tile of this.tiles) {
      tile.distance = boxDistance(eye, tile.box);
      const level = detailLevel(tile.distance, tile.level, DETAIL_FROM);
      tile.level = level;
      tile.wanted[level] = this.updates;
      this.show(tile, level);
      if (tile.groups[level] === undefined) {
        if (nearest === undefined || tile.distance < nearest.distance) {
          nearest = tile;
        }
      }
    }
    const detail = nearest === undefined ? undefined : DETAILS[nearest.level];
    if (nearest !== undefined && detail !== undefined && this.lazy?.idle === true) {
      this.lazy.build(nearest.ix, nearest.iy, detail);
    }
  }

  dispose(): void {
    this.lazy?.dispose();
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
  }
}
