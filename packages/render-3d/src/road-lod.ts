import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { RoadBlock } from './roads.ts';
import { ROAD_DETAIL } from './roads.ts';
import type { StreetLight } from './surfaces.ts';
import { roadMaterial } from './surfaces.ts';
import type { LodWorkers } from './lod.ts';
import { DETAIL_TINT, LodUnits } from './lod.ts';

/**
 * Metres from the camera to a block's nearest point at which each level of
 * ROAD_DETAIL takes over. Kerbs stand 15 cm, under half a pixel of a 4K
 * screen by the first; the coarsest cuts slopes every 20 m, sagging a few
 * centimetres on a crest, a fraction of a pixel by the second. The overview
 * stands about 2.3 km above the city, so it sees only the coarsest.
 */
export const ROAD_DETAIL_FROM: readonly number[] = [0, 350, 900];

/**
 * Per level, road blocks kept built at most past the coarsest (built with
 * the city): the finest is about 11 MB a block, the middle about 3 MB.
 */
const KEEP: Readonly<Partial<Record<number, number>>> = { 0: 20, 1: 40 };

/**
 * The roads: one mesh per Road Lab coat per block of `block` × `block`
 * chunks per level of detail, and per block only the level for its distance
 * from the camera shown. Built in small chunks (quick), drawn in bigger
 * blocks (fewer draws over the whole city). The coarsest level comes with the
 * city; the finer ones are built for the blocks the camera comes near
 * (LodWorkers), up to KEEP blocks a level.
 */
export class RoadLayer {
  readonly root = new Group();
  private readonly materials = new Map<string, MeshStandardNodeMaterial>();
  private readonly lit: StreetLight;
  private readonly tint = uniform(0);
  private readonly units: LodUnits;
  /** Triangles at the level built with the city, every block. */
  readonly triangles: number;
  /** Meshes at the level built with the city, every block. */
  readonly drawables: number;

  /** `blocks`: every road block at the coarsest level of ROAD_DETAIL, built with the city. */
  constructor(blocks: readonly RoadBlock[], lit: StreetLight, workers?: LodWorkers) {
    this.root.name = 'roads';
    this.lit = lit;
    const coarsest = ROAD_DETAIL.length - 1;
    this.units = new LodUnits(
      this.root,
      {
        from: ROAD_DETAIL_FROM.slice(0, ROAD_DETAIL.length),
        keep: KEEP,
        make: (_, level, done) =>
          done.kind === 'road' && done.block !== undefined
            ? this.group(level, done.block)
            : undefined,
      },
      workers,
    );
    let triangles = 0;
    let drawables = 0;
    for (const block of blocks) {
      const group = this.group(coarsest, block);
      const built: (Group | undefined)[] = [];
      built[coarsest] = group;
      const { i, j } = block;
      this.units.add(block.box, built, (level) => ({ kind: 'road', i, j, level }));
      triangles += block.triangles;
      drawables += group.children.length;
    }
    this.triangles = triangles;
    this.drawables = drawables;
  }

  private materialOf(coat: string, level: number): MeshStandardNodeMaterial {
    const key = `${coat}-${String(level)}`;
    let material = this.materials.get(key);
    if (material === undefined) {
      material = roadMaterial(this.lit, coat, {
        color: DETAIL_TINT[level] ?? [1, 1, 1],
        on: this.tint,
      });
      this.materials.set(key, material);
    }
    return material;
  }

  /** A block at `level`: a mesh per coat. */
  private group(level: number, block: RoadBlock): Group {
    const key = `${String(block.i)}-${String(block.j)}`;
    const group = new Group();
    group.name = `roads-${key}-${String(level)}`;
    for (const { coat, positions, shades, normals } of block.coats) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(positions, 3));
      geometry.setAttribute('shade', new BufferAttribute(shades, 1));
      geometry.setAttribute('normal', new BufferAttribute(normals, 3));
      geometry.computeBoundingSphere();
      const mesh = new Mesh(geometry, this.materialOf(coat, level));
      mesh.name = `road-${coat}-${key}-${String(level)}`;
      group.add(mesh);
    }
    return group;
  }

  /** Debug: paint each block its level's colour, to see where levels switch. */
  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** Shows each block at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    this.units.update(eye);
  }

  dispose(): void {
    this.units.dispose();
    for (const material of this.materials.values()) {
      material.dispose();
    }
  }
}
