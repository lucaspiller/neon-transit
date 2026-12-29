import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { StreetLight } from './surfaces.ts';
import { groundMaterial } from './surfaces.ts';
import type { TerrainChunk } from './terrain.ts';
import { TERRAIN_STEPS } from './terrain.ts';

/**
 * Metres from the camera to a chunk's nearest point at which each level of
 * TERRAIN_STEPS takes over: full 3 m grid up close, 6 m cells from the first,
 * 12 m from the second, 24 m from the third. Far enough that a coarser
 * level's flattened road cuttings and banks are a pixel or two by the time
 * it's drawn, judged on a 4K screen from the street, district and overview
 * views. The overview stands about 2.3 km above the city.
 */
export const TERRAIN_DETAIL_FROM: readonly number[] = [0, 450, 1000, 2000];

/** A chunk switches level only this far past the line, so one on it doesn't flicker. */
const DETAIL_SLACK = 0.06;

/** Distance from `eye` to the nearest point of a box (min x, y, z, max x, y, z), city space. */
export function boxDistance(
  eye: readonly [number, number, number],
  box: readonly number[],
): number {
  const gap = (axis: number): number => {
    const e = eye[axis] ?? 0;
    return Math.max((box[axis] ?? 0) - e, 0, e - (box[axis + 3] ?? 0));
  };
  return Math.hypot(gap(0), gap(1), gap(2));
}

/**
 * The level for something `distance` away that was at level `was`, given
 * where each level takes over (`from`, nearest first, from[0] = 0). Moves
 * only once past a line by DETAIL_SLACK, so one on it doesn't flicker.
 */
export function detailLevel(distance: number, was: number, from: readonly number[]): number {
  let level = was;
  while (level < from.length - 1 && distance > (from[level + 1] ?? 0) * (1 + DETAIL_SLACK)) {
    level++;
  }
  while (level > 0 && distance < (from[level] ?? 0) * (1 - DETAIL_SLACK)) {
    level--;
  }
  return level;
}

/** Debug paint per level, as the cars': green, cyan, yellow, magenta, nearest first. */
export const DETAIL_TINT: readonly (readonly [number, number, number])[] = [
  [0.1, 1, 0.1],
  [0.1, 0.8, 1],
  [1, 0.9, 0.1],
  [1, 0.1, 0.9],
];

/**
 * The ground: one mesh per chunk per level of detail, sharing the chunk's
 * vertices, and per chunk only the level for its distance from the camera
 * shown. Finest everywhere until `update` is given a camera.
 */
export class TerrainLayer {
  readonly root = new Group();
  /** Per chunk, its mesh at each level. */
  private readonly meshes: Mesh[][] = [];
  private readonly boxes: (readonly number[])[] = [];
  private readonly levelOf: Uint8Array;
  readonly materials: MeshStandardNodeMaterial[];
  private readonly geometries: BufferGeometry[] = [];
  private readonly tint = uniform(0);
  /** Triangles at the finest level, every chunk. */
  readonly triangles: number;

  constructor(chunks: readonly TerrainChunk[], lit: StreetLight) {
    this.root.name = 'terrain';
    this.materials = TERRAIN_STEPS.map((_, level) =>
      groundMaterial(lit, { color: DETAIL_TINT[level] ?? [1, 1, 1], on: this.tint }),
    );
    let triangles = 0;
    chunks.forEach((chunk, c) => {
      const position = new BufferAttribute(chunk.positions, 3);
      const normal = new BufferAttribute(chunk.normals, 3);
      const uv = new BufferAttribute(chunk.uvs, 2);
      const meshes = chunk.levels.map((index, level) => {
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', position);
        geometry.setAttribute('normal', normal);
        geometry.setAttribute('uv', uv);
        geometry.setIndex(new BufferAttribute(index, 1));
        geometry.computeBoundingSphere();
        this.geometries.push(geometry);
        const mesh = new Mesh(geometry, this.materials[level]);
        mesh.name = `terrain-${String(c)}-${String(level)}`;
        mesh.visible = level === 0;
        this.root.add(mesh);
        return mesh;
      });
      triangles += (chunk.levels[0]?.length ?? 0) / 3;
      this.meshes.push(meshes);
      this.boxes.push(chunk.box);
    });
    this.triangles = triangles;
    this.levelOf = new Uint8Array(chunks.length);
  }

  /** Debug: paint each chunk its level's colour, to see where levels switch. */
  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** Shows each chunk at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    const from = TERRAIN_DETAIL_FROM.slice(0, TERRAIN_STEPS.length);
    this.meshes.forEach((meshes, c) => {
      const was = this.levelOf[c] ?? 0;
      const level = detailLevel(boxDistance(eye, this.boxes[c] ?? []), was, from);
      if (level !== was) {
        const old = meshes[was];
        const now = meshes[level];
        if (old !== undefined) {
          old.visible = false;
        }
        if (now !== undefined) {
          now.visible = true;
        }
        this.levelOf[c] = level;
      }
    });
  }

  dispose(): void {
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
    for (const material of this.materials) {
      material.dispose();
    }
  }
}
