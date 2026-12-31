import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { DETAILS, findGenerator, MATERIALS, setFlatBody } from '@neon-transit/assets';
import type { BufferGeometry, Node } from 'three/webgpu';
import { Group, Mesh } from 'three/webgpu';
import { float, mix, step, uniform, vec3 } from 'three/tsl';
import type { BuildingTile } from './buildings.ts';
import { TILE_DETAILS } from './buildings.ts';
import type { PackedMesh, TileMesh } from './pack.ts';
import type { LodWorkers } from './lod.ts';
import { DETAIL_TINT, LodUnits } from './lod.ts';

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
  private readonly geometryOf: (packed: PackedMesh) => BufferGeometry;
  private readonly units: LodUnits;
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
    this.geometryOf = geometryOf;
    this.root.name = 'buildings';
    const names: string[] = [];
    this.units = new LodUnits(
      this.root,
      {
        from: DETAIL_FROM,
        keep: KEEP,
        make: (t, level, done) =>
          done.kind === 'tile' ? this.group(names[t] ?? '', level, done.meshes) : undefined,
      },
      workers,
    );
    let triangles = 0;
    let drawables = 0;
    for (const tile of tiles) {
      const name = `tile-${String(tile.ix)}-${String(tile.iy)}`;
      const built: (Group | undefined)[] = [];
      tile.levels.forEach((meshes, i) => {
        const level = DETAILS.indexOf(TILE_DETAILS[i] ?? 'lowest');
        built[level] = this.group(name, level, meshes);
        if (i === 0) {
          for (const packed of meshes.values()) {
            triangles += packed.positions.length / 9;
            drawables++;
          }
        }
      });
      names.push(name);
      const number = tile.iy * cols + tile.ix;
      this.units.add(tile.box, built, (level) => ({
        kind: 'tile',
        tile: number,
        detail: DETAILS[level] ?? 'lowest',
      }));
    }
    this.triangles = triangles;
    this.drawables = drawables;
  }

  /** One tile's meshes at one level. */
  private group(name: string, level: number, meshes: ReadonlyMap<TileMesh, PackedMesh>): Group {
    const group = new Group();
    group.name = `${name}-${String(level)}`;
    for (const [key, packed] of meshes) {
      const front = key.startsWith('front:');
      const material = (front ? key.slice('front:'.length) : key) as MaterialName;
      const set = front ? this.frontMaterials : this.materials;
      const mesh = new Mesh(this.geometryOf(packed), set[material].material);
      mesh.name = key;
      mesh.userData[DETAIL_KEY] = level;
      if (this.showroom !== undefined && !front && level === 0 && SHOWROOM.includes(material)) {
        mesh.userData[SHOWROOM_KEY] = material;
        setFlatBody(mesh);
        if (this.showroomOn) {
          mesh.material = this.showroom[material].material;
        }
      }
      group.add(mesh);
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

  dispose(): void {
    this.units.dispose();
  }
}
