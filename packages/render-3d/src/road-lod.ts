import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { RoadPiece } from './roads.ts';
import { ROAD_DETAIL, roadNormals } from './roads.ts';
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

  /**
   * `pieces`: every road piece at the coarsest level of ROAD_DETAIL (one
   * level each), `side` chunks across the city.
   */
  constructor(
    pieces: readonly RoadPiece[],
    side: number,
    block: number,
    lit: StreetLight,
    workers?: LodWorkers,
  ) {
    this.root.name = 'roads';
    this.lit = lit;
    const coarsest = ROAD_DETAIL.length - 1;
    const keys: string[] = [];
    this.units = new LodUnits(
      this.root,
      {
        from: ROAD_DETAIL_FROM.slice(0, ROAD_DETAIL.length),
        keep: KEEP,
        make: (b, level, done) =>
          done.kind === 'road' ? this.group(keys[b] ?? '', level, done.pieces).group : undefined,
      },
      workers,
    );
    const blocks = new Map<string, { i: number; j: number; pieces: RoadPiece[] }>();
    for (const piece of pieces) {
      const i = Math.floor((piece.chunk % side) / block);
      const j = Math.floor(Math.floor(piece.chunk / side) / block);
      const key = `${String(i)}-${String(j)}`;
      const known = blocks.get(key);
      if (known === undefined) {
        blocks.set(key, { i, j, pieces: [piece] });
      } else {
        known.pieces.push(piece);
      }
    }
    let triangles = 0;
    let drawables = 0;
    for (const [key, { i, j, pieces }] of blocks) {
      const { group, box, count } = this.group(key, coarsest, pieces);
      if (group === undefined) {
        continue;
      }
      const built: (Group | undefined)[] = [];
      built[coarsest] = group;
      keys.push(key);
      this.units.add(box, built, (level) => ({ kind: 'road', i, j, level }));
      triangles += count;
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

  /** A block's pieces (their first level) at `level`: a mesh per coat, its box and triangles. */
  private group(
    key: string,
    level: number,
    pieces: readonly RoadPiece[],
  ): { group: Group | undefined; box: number[]; count: number } {
    const coats = new Map<string, RoadPiece[]>();
    for (const piece of pieces) {
      const list = coats.get(piece.coat);
      if (list === undefined) {
        coats.set(piece.coat, [piece]);
      } else {
        list.push(piece);
      }
    }
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    let count = 0;
    const group = new Group();
    group.name = `roads-${key}-${String(level)}`;
    for (const [coat, list] of coats) {
      const meshes = list.map((piece) => piece.levels[0]);
      const positions = new Float32Array(
        meshes.reduce((n, m) => n + (m?.positions.length ?? 0), 0),
      );
      if (positions.length === 0) {
        continue;
      }
      const shades = new Float32Array(positions.length / 3);
      let at = 0;
      for (const mesh of meshes) {
        if (mesh !== undefined) {
          positions.set(mesh.positions, at * 3);
          shades.set(mesh.shades, at);
          at += mesh.shades.length;
        }
      }
      for (let v = 0; v < positions.length; v++) {
        const axis = v % 3;
        const p = positions[v] ?? 0;
        box[axis] = Math.min(box[axis] ?? p, p);
        box[axis + 3] = Math.max(box[axis + 3] ?? p, p);
      }
      count += shades.length / 3;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(positions, 3));
      geometry.setAttribute('shade', new BufferAttribute(shades, 1));
      geometry.setAttribute('normal', new BufferAttribute(roadNormals(positions), 3));
      geometry.computeBoundingSphere();
      const mesh = new Mesh(geometry, this.materialOf(coat, level));
      mesh.name = `road-${coat}-${key}-${String(level)}`;
      group.add(mesh);
    }
    return { group: group.children.length === 0 ? undefined : group, box, count };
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
