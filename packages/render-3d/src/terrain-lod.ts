import type { MeshStandardNodeMaterial, Object3D } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { StreetLight } from './surfaces.ts';
import { groundMaterial } from './surfaces.ts';
import type { TerrainChunk } from './terrain.ts';
import { TERRAIN_STEPS } from './terrain.ts';
import type { LodWorkers } from './lod.ts';
import type { Area } from './city-change.ts';
import { areasMeet } from './city-change.ts';
import { DETAIL_TINT, LodUnits } from './lod.ts';

/**
 * Metres from the camera to a chunk's nearest point at which each level of
 * TERRAIN_STEPS takes over: full 3 m grid up close, 6 m cells from the first,
 * 12 m from the second, 24 m from the third. Far enough that a coarser
 * level's flattened road cuttings and banks are a pixel or two by the time
 * it's drawn, judged on a 4K screen from the street, district and overview
 * views. The overview stands about 2.3 km above the city.
 */
export const TERRAIN_DETAIL_FROM: readonly number[] = [0, 450, 1000, 2000];

/**
 * The ground: one mesh per chunk per level of detail, and per chunk only the
 * level for its distance from the camera shown. The coarsest level comes with
 * the city; the finer ones are built for the chunks the camera comes near
 * (LodWorkers), and kept: the whole city at the finest is about 50 MB.
 */
export class TerrainLayer {
  readonly root = new Group();
  readonly materials: MeshStandardNodeMaterial[];
  private readonly tint = uniform(0);
  private readonly units: LodUnits;
  /** Triangles at the level built with the city, every chunk. */
  readonly triangles: number;

  /** `chunks`: every chunk, in chunk order, at the coarsest level of TERRAIN_STEPS. */
  constructor(chunks: readonly TerrainChunk[], lit: StreetLight, workers?: LodWorkers) {
    this.root.name = 'terrain';
    this.materials = TERRAIN_STEPS.map((_, level) =>
      groundMaterial(lit, { color: DETAIL_TINT[level] ?? [1, 1, 1], on: this.tint }),
    );
    const coarsest = TERRAIN_STEPS.length - 1;
    this.units = new LodUnits(
      this.root,
      {
        from: TERRAIN_DETAIL_FROM.slice(0, TERRAIN_STEPS.length),
        make: (c, level, done) =>
          done.kind === 'terrain' ? this.mesh(c, level, done.chunk) : undefined,
      },
      workers,
    );
    let triangles = 0;
    chunks.forEach((chunk, c) => {
      const built: (Mesh | undefined)[] = [];
      built[coarsest] = this.mesh(c, coarsest, chunk);
      this.units.add(chunk.box, built, (level) => ({ kind: 'terrain', chunk: c, level }));
      triangles += chunk.index.length / 3;
    });
    this.triangles = triangles;
  }

  private mesh(c: number, level: number, chunk: TerrainChunk): Mesh {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(chunk.positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(chunk.normals, 3));
    geometry.setAttribute('uv', new BufferAttribute(chunk.uvs, 2));
    geometry.setIndex(new BufferAttribute(chunk.index, 1));
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, this.materials[level]);
    mesh.name = `terrain-${String(c)}-${String(level)}`;
    // Past the first level the ground is beyond the sun shadow's reach (SHADOW_REACH).
    mesh.receiveShadow = level === 0;
    return mesh;
  }

  /**
   * Builds the chunks that meet `area` again from the city `workers` now have (an edit), and
   * returns the swap, to make together with the rest of the edit.
   */
  async rebuild(area: Area, workers: LodWorkers): Promise<() => void> {
    const swaps: (() => void)[] = [];
    const builds: Promise<void>[] = [];
    for (let c = 0; c < this.units.count; c++) {
      const box = this.units.boxOf(c) ?? [];
      if (!areasMeet([box[0] ?? 0, box[1] ?? 0, box[3] ?? 0, box[4] ?? 0], area)) {
        continue;
      }
      const levels = this.units.editLevels(c);
      builds.push(
        Promise.all(
          levels.map(async (level) => workers.run({ kind: 'terrain', chunk: c, level })),
        ).then((done) => {
          const built: (Mesh | undefined)[] = [];
          let next = box;
          done.forEach((d, i) => {
            const level = levels[i] ?? 0;
            if (d.kind === 'terrain') {
              built[level] = this.mesh(c, level, d.chunk);
              next = d.chunk.box;
            }
          });
          swaps.push(() => {
            this.units.replace(c, next, built);
          });
        }),
      );
    }
    await Promise.all(builds);
    return () => {
      for (const swap of swaps) {
        swap();
      }
    };
  }

  /** Debug: paint each chunk its level's colour, to see where levels switch. */
  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** Shows each chunk at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    this.units.update(eye);
  }

  /** Builds every finer level of the `count` chunks nearest `point` now (see LodUnits.prepare). */
  async prepare(point: readonly [number, number, number], count: number): Promise<Object3D[]> {
    return this.units.prepare(point, count);
  }

  dispose(): void {
    this.units.dispose();
    for (const material of this.materials) {
      material.dispose();
    }
  }
}
