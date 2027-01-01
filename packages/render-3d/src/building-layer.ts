import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { DETAILS, findGenerator, MATERIALS, setFlatBody } from '@neon-transit/assets';
import type {
  BufferGeometry,
  Material,
  MeshStandardNodeMaterial,
  Node,
  Object3D,
} from 'three/webgpu';
import { BufferAttribute, DoubleSide, Group, Mesh } from 'three/webgpu';
import { float, mix, step, uniform, vec3 } from 'three/tsl';
import type { LightSpec } from '@neon-transit/assets';
import type { BuildingTile } from './buildings.ts';
import { TILE_DETAILS, TILE_SIZE } from './buildings.ts';
import type { Area } from './city-change.ts';
import type { PackedMesh, TileMesh } from './pack.ts';
import type { LodWorkers } from './lod.ts';
import { DETAIL_TINT, LodUnits } from './lod.ts';
import { markCaster } from './perf-knobs.ts';
import { releaseAfterUpload } from './release-arrays.ts';
import { MERGED, mergedMaterial, mergeMeshes } from './building-merge.ts';

/** What picking reads of a building mesh on the CPU: kept when the rest is let go after upload. */
const PICKED: readonly string[] = ['position', 'index', 'lot'];

/**
 * Metres from the camera to a tile's box at which each of DETAILS takes over:
 * the building generators' detailFrom.
 */
const DETAIL_FROM: readonly number[] = findGenerator('tenement')?.detailFrom ?? [0];

/**
 * Per level of DETAILS, the tiles kept built at most; past it, the one wanted
 * longest ago goes. About 5.5 MB a tile at full, 3 MB at medium; low (about
 * 1.1 MB) is kept everywhere.
 */
const KEEP: Readonly<Partial<Record<number, number>>> = { 0: 15, 1: 30 };

/** Levels of DETAILS (0 full, 1 medium) whose meshes cast shadows, and the materials of them that do. */
const CAST_LEVELS = 1;
const CASTERS: readonly MaterialName[] = ['facade', 'roof', 'stone'];

/** Per object, its level's index in DETAILS: what the debug tint paints. */
const DETAIL_KEY = 'detail';
/** On a full-level mesh that can wear the showroom finish: its material's name. */
const SHOWROOM_KEY = 'showroom';
/** The materials the showroom finish swaps on buildings: chrome and mirrored glass. */
const SHOWROOM: readonly MaterialName[] = ['metal', 'glass'];

/**
 * The buildings: per tile, a group of meshes (one per material) at each of
 * DETAILS, and per tile only the level for its distance from the camera
 * shown. The levels of TILE_DETAILS come with the city; the others are built
 * for the tiles the camera comes near (LodWorkers), the nearest built coarser
 * level standing in till then, and kept (up to KEEP tiles) for when it comes
 * back. Every level shares the city's building materials, so the overlays,
 * hidden lots and see-through reach them all.
 */
export class BuildingLayer {
  readonly root = new Group();
  /** At the level built with the city. */
  readonly triangles: number;
  /** Draws at the level built with the city. */
  readonly drawables: number;
  private readonly tint = uniform(0);
  private readonly materials: Readonly<Record<MaterialName, AssetMaterial>>;
  private readonly frontMaterials: Readonly<Record<MaterialName, AssetMaterial>>;
  /** MERGED of each set, in one material (see mergedMaterial). */
  readonly merged: MeshStandardNodeMaterial;
  private readonly frontMerged: MeshStandardNodeMaterial;
  private readonly geometryOf: (packed: PackedMesh) => BufferGeometry;
  private readonly units: LodUnits;
  private readonly names: string[] = [];
  /** Tiles across the city. */
  private readonly cols: number;
  private readonly showroom: Readonly<Record<MaterialName, AssetMaterial>> | undefined;
  private showroomOn = true;

  /** `cols`: tiles across the city, as the tile jobs number them. */
  constructor(
    tiles: readonly BuildingTile[],
    cols: number,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    frontMaterials: Readonly<Record<MaterialName, AssetMaterial>>,
    geometryOf: (packed: PackedMesh) => BufferGeometry,
    workers?: LodWorkers,
    /** The Asset Bureau's car finishes, for metal and glass on tiles at full detail. */
    showroom?: Readonly<Record<MaterialName, AssetMaterial>>,
  ) {
    this.showroom = showroom;
    this.materials = materials;
    this.frontMaterials = frontMaterials;
    this.merged = mergedMaterial(MERGED.map((name) => materials[name]));
    this.frontMerged = mergedMaterial(MERGED.map((name) => frontMaterials[name]));
    // All of MERGED that has walls (stone and metal) shares one occlusion; the rest have no heights.
    this.merged.aoNode = materials.stone.material.aoNode;
    this.frontMerged.aoNode = frontMaterials.stone.material.aoNode;
    this.geometryOf = geometryOf;
    this.root.name = 'buildings';
    this.cols = cols;
    this.units = new LodUnits(
      this.root,
      {
        from: DETAIL_FROM,
        keep: KEEP,
        make: (t, level, done) =>
          done.kind === 'tile' ? this.group(this.names[t] ?? '', level, done.meshes) : undefined,
      },
      workers,
    );
    let triangles = 0;
    let drawables = 0;
    for (const tile of tiles) {
      const built = this.tileLevels(tile);
      for (const packed of tile.levels[0]?.values() ?? []) {
        triangles += packed.positions.length / 9;
      }
      drawables += built.find((group) => group !== undefined)?.children.length ?? 0;
      this.addTile(tile, built);
    }
    this.triangles = triangles;
    this.drawables = drawables;
  }

  private nameOf(tile: BuildingTile): string {
    return `tile-${String(tile.ix)}-${String(tile.iy)}`;
  }

  /** A tile's levels built with the city, by level of DETAILS. */
  private tileLevels(tile: BuildingTile): (Group | undefined)[] {
    const built: (Group | undefined)[] = [];
    tile.levels.forEach((meshes, i) => {
      const level = DETAILS.indexOf(TILE_DETAILS[i] ?? 'lowest');
      built[level] = this.group(this.nameOf(tile), level, meshes);
    });
    return built;
  }

  private addTile(tile: BuildingTile, built: readonly (Group | undefined)[]): void {
    this.names.push(this.nameOf(tile));
    const number = tile.iy * this.cols + tile.ix;
    this.units.add(
      tile.box,
      built,
      (level) => ({ kind: 'tile', tile: number, detail: DETAILS[level] ?? 'lowest' }),
      number,
    );
  }

  /**
   * Builds the tiles whose square meets `area` again from the city `workers` now have (an
   * edit). Returns the swap, to make together with the rest of the edit, and each such tile's
   * lights now (none for a tile left without buildings), by tile number.
   */
  async rebuild(
    area: Area,
    workers: LodWorkers,
  ): Promise<{ swap: () => void; lights: Map<number, readonly LightSpec[]> }> {
    const clamp = (v: number): number => Math.min(this.cols - 1, Math.max(0, v));
    const swaps: (() => void)[] = [];
    const lights = new Map<number, readonly LightSpec[]>();
    const builds: Promise<void>[] = [];
    for (
      let iy = clamp(Math.floor(area[1] / TILE_SIZE));
      iy <= clamp(Math.floor(area[3] / TILE_SIZE));
      iy++
    ) {
      for (
        let ix = clamp(Math.floor(area[0] / TILE_SIZE));
        ix <= clamp(Math.floor(area[2] / TILE_SIZE));
        ix++
      ) {
        const number = iy * this.cols + ix;
        const u = this.units.find(number);
        const coarse = this.units.editLevels(u)[0];
        const finer = this.units.editLevels(u).slice(1);
        builds.push(
          Promise.all([
            workers.run({ kind: 'tilePart', tile: number }),
            ...finer.map(async (level) =>
              workers.run({ kind: 'tile', tile: number, detail: DETAILS[level] ?? 'lowest' }),
            ),
          ]).then(([part, ...more]) => {
            const tile = part.kind === 'tilePart' ? part.done.tile : undefined;
            lights.set(number, tile?.lights ?? []);
            const built = tile === undefined ? [] : this.tileLevels(tile);
            more.forEach((done, k) => {
              const level = finer[k] ?? coarse ?? 0;
              if (tile !== undefined && done.kind === 'tile') {
                built[level] = this.group(this.nameOf(tile), level, done.meshes);
              }
            });
            swaps.push(() => {
              if (u !== undefined) {
                this.units.replace(u, tile?.box ?? this.units.boxOf(u) ?? [], built);
              } else if (tile !== undefined) {
                this.addTile(tile, built);
              }
            });
          }),
        );
      }
    }
    await Promise.all(builds);
    return {
      swap: () => {
        for (const swap of swaps) {
          swap();
        }
      },
      lights,
    };
  }

  /** One tile's meshes at one level: MERGED in one mesh per set, the rest one each. */
  private group(name: string, level: number, meshes: ReadonlyMap<TileMesh, PackedMesh>): Group {
    const group = new Group();
    group.name = `${name}-${String(level)}`;
    const add = (key: string, geometry: BufferGeometry, material: Material): Mesh => {
      const mesh = new Mesh(geometry, material);
      mesh.name = key;
      mesh.userData[DETAIL_KEY] = level;
      // The low level starts past the shadow's reach (see SHADOW_REACH): without the shadow
      // code its shaders are cheaper.
      mesh.receiveShadow = level <= CAST_LEVELS;
      // Walls, roofs and trees (leaves are roof, trunks stone) of the nearest levels cast the sun's
      // shadow; farther ones don't, and the shadow has faded out by where they take over. The
      // merged mesh holds stone (trunks, plinths) with metal, paint, rubber, glass and glow, which
      // are small and ride along.
      const name = (key.startsWith('front:') ? key.slice('front:'.length) : key) as
        MaterialName | 'merged';
      mesh.castShadow = level <= CAST_LEVELS && (name === 'merged' || CASTERS.includes(name));
      if (mesh.castShadow) {
        mesh.material.shadowSide = DoubleSide;
      }
      markCaster(mesh, name === 'merged' ? 'merged' : 'buildings');
      // Picking reads where the triangles are and their lots (see CityView.pickLot).
      releaseAfterUpload(mesh, PICKED);
      group.add(mesh);
      return mesh;
    };
    const merging: [number, PackedMesh][][] = [[], []];
    const alone: [TileMesh, PackedMesh][] = [];
    for (const [key, packed] of meshes) {
      const front = key.startsWith('front:');
      const material = (front ? key.slice('front:'.length) : key) as MaterialName;
      const index = MERGED.indexOf(material);
      // The showroom finish swaps whole meshes, so those stay apart.
      const showroom =
        this.showroom !== undefined && !front && level === 0 && SHOWROOM.includes(material);
      if (index >= 0 && !showroom) {
        merging[front ? 1 : 0]?.push([index, packed]);
      } else {
        alone.push([key, packed]);
      }
    }
    merging.forEach((parts, front) => {
      const merged = mergeMeshes(parts);
      if (merged === undefined) {
        for (const [index, packed] of parts) {
          alone.push([
            `${front === 1 ? 'front:' : ''}${MERGED[index] ?? 'stone'}` as TileMesh,
            packed,
          ]);
        }
        return;
      }
      const geometry = this.geometryOf(merged.packed);
      geometry.setAttribute('surface', new BufferAttribute(merged.surface, 1));
      if (merged.windows !== undefined) {
        geometry.setAttribute('windows', new BufferAttribute(merged.windows, 4));
      }
      add(
        front === 1 ? 'front:merged' : 'merged',
        geometry,
        front === 1 ? this.frontMerged : this.merged,
      );
    });
    for (const [key, packed] of alone) {
      const front = key.startsWith('front:');
      const material = (front ? key.slice('front:'.length) : key) as MaterialName;
      const set = front ? this.frontMaterials : this.materials;
      const mesh = add(key, this.geometryOf(packed), set[material].material);
      if (this.showroom !== undefined && !front && level === 0 && SHOWROOM.includes(material)) {
        mesh.userData[SHOWROOM_KEY] = material;
        setFlatBody(mesh);
        if (this.showroomOn) {
          mesh.material = this.showroom[material].material;
        }
      }
    }
    return group;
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

  /** The showroom finish on metal and glass at full detail (when the layer was given one). */
  get showroomBuildings(): boolean {
    return this.showroomOn && this.showroom !== undefined;
  }

  set showroomBuildings(on: boolean) {
    this.showroomOn = on;
    const showroom = this.showroom;
    if (showroom === undefined) {
      return;
    }
    this.root.traverse((object) => {
      const name: unknown = object.userData[SHOWROOM_KEY];
      if (object instanceof Mesh && typeof name === 'string') {
        const material = name as MaterialName;
        object.material = (on ? showroom : this.materials)[material].material;
      }
    });
  }

  /** Shows each tile at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    this.units.update(eye);
  }

  /** Builds every finer level of the `count` tiles nearest `point` now (see LodUnits.prepare). */
  async prepare(point: readonly [number, number, number], count: number): Promise<Object3D[]> {
    return this.units.prepare(point, count);
  }

  dispose(): void {
    this.units.dispose();
    this.merged.dispose();
    this.frontMerged.dispose();
  }
}
