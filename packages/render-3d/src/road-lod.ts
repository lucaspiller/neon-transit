import type { MeshStandardNodeMaterial, Object3D } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { RoadBlock } from './roads.ts';
import { ROAD_BLOCK, ROAD_CHUNK, ROAD_DETAIL } from './roads.ts';
import type { Area } from './city-change.ts';
import type { StreetLight } from './surfaces.ts';
import { roadMaterial } from './surfaces.ts';
import type { LodWorkers } from './lod.ts';
import { DETAIL_TINT, LodUnits } from './lod.ts';
import { releaseAfterUpload } from './release-arrays.ts';
import { FarRoads, farMaterial, farShared } from './road-far.ts';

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
  private readonly far: FarRoads;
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
    const shared = farShared(blocks);
    const inFar: [RoadBlock, number][] = [];
    for (const block of blocks) {
      // A far block draws the coarsest level of those that share one.
      const far = shared.has(block);
      const group = far ? new Group() : this.group(coarsest, block);
      const built: (Group | undefined)[] = [];
      built[coarsest] = group;
      const u = this.addBlock(block.i, block.j, block.box, built);
      if (far) {
        inFar.push([block, u]);
      }
      triangles += block.triangles;
      drawables += group.children.length;
    }
    this.far = new FarRoads(this.root, inFar, (coat) => this.farMaterialOf(coat));
    this.triangles = triangles;
    this.drawables = drawables + this.far.drawables;
  }

  private addBlock(
    i: number,
    j: number,
    box: readonly number[],
    built: readonly (Group | undefined)[],
  ): number {
    return this.units.add(box, built, (level) => ({ kind: 'road', i, j, level }), blockKey(i, j));
  }

  /**
   * Builds the blocks that `area` reaches into again from the city `workers` now have (an edit),
   * `size` its side in metres, and returns the swap, to make together with the rest of the edit.
   * A block is the chunks a surface's middle falls in (see roadChunks), so it goes by those.
   */
  async rebuild(area: Area, size: number, workers: LodWorkers): Promise<() => void> {
    const chunks = Math.ceil(size / ROAD_CHUNK);
    const side = Math.ceil(chunks / ROAD_BLOCK);
    const clamp = (v: number): number => Math.min(side - 1, Math.max(0, v));
    // Road Lab's rows run south from the north edge.
    const rowOf = (y: number): number =>
      clamp(Math.floor((Math.floor(-y / ROAD_CHUNK) + chunks) / ROAD_BLOCK));
    const swaps: (() => void)[] = [];
    const builds: Promise<void>[] = [];
    for (let j = rowOf(area[3]); j <= rowOf(area[1]); j++) {
      for (
        let i = clamp(Math.floor(area[0] / ROAD_CHUNK / ROAD_BLOCK));
        i <= clamp(Math.floor(area[2] / ROAD_CHUNK / ROAD_BLOCK));
        i++
      ) {
        const u = this.units.find(blockKey(i, j));
        const levels = this.units.editLevels(u);
        builds.push(
          Promise.all(levels.map(async (level) => workers.run({ kind: 'road', i, j, level }))).then(
            (done) => {
              const built: (Group | undefined)[] = [];
              let box: readonly number[] | undefined;
              done.forEach((d, k) => {
                const level = levels[k] ?? 0;
                if (d.kind === 'road' && d.block !== undefined) {
                  built[level] = this.group(level, d.block);
                  box = d.block.box;
                }
              });
              swaps.push(() => {
                if (u !== undefined) {
                  this.units.replace(u, box ?? this.units.boxOf(u) ?? [], built);
                  // Built again on its own: its far block leaves it out from now on.
                  this.far.setApart(i, j);
                } else if (box !== undefined) {
                  this.addBlock(i, j, box, built);
                }
              });
            },
          ),
        );
      }
    }
    await Promise.all(builds);
    return () => {
      for (const swap of swaps) {
        swap();
      }
    };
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

  /** A coat's material for far blocks: the coarsest's, leaving out road blocks shown finer. */
  private farMaterialOf(coat: string): MeshStandardNodeMaterial {
    const key = `${coat}-far`;
    let material = this.materials.get(key);
    if (material === undefined) {
      material = farMaterial(
        roadMaterial(this.lit, coat, {
          color: DETAIL_TINT[ROAD_DETAIL.length - 1] ?? [1, 1, 1],
          on: this.tint,
        }),
      );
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
      mesh.receiveShadow = true;
      // Nothing reads a road's geometry back (picking skips roads; an edit builds new blocks).
      releaseAfterUpload(mesh);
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
    const coarsest = ROAD_DETAIL.length - 1;
    this.far.update((u) => this.units.shownLevel(u) === coarsest);
  }

  /** Builds every finer level of the `count` blocks nearest `point` now (see LodUnits.prepare). */
  async prepare(point: readonly [number, number, number], count: number): Promise<Object3D[]> {
    return this.units.prepare(point, count);
  }

  dispose(): void {
    this.units.dispose();
    this.far.dispose();
    for (const material of this.materials.values()) {
      material.dispose();
    }
  }
}

const blockKey = (i: number, j: number): number => j * 10_000 + i;
