import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { RoadPiece } from './roads.ts';
import { ROAD_DETAIL, roadNormals } from './roads.ts';
import type { StreetLight } from './surfaces.ts';
import { roadMaterial } from './surfaces.ts';
import { boxDistance, DETAIL_TINT, detailLevel } from './terrain-lod.ts';

/**
 * Metres from the camera to a block's nearest point at which each level of
 * ROAD_DETAIL takes over. Kerbs stand 15 cm, under half a pixel of a 4K
 * screen by the first; the coarsest cuts slopes every 20 m, sagging a few
 * centimetres on a crest, a fraction of a pixel by the second. The overview
 * stands about 2.3 km above the city, so it sees only the coarsest.
 */
export const ROAD_DETAIL_FROM: readonly number[] = [0, 350, 900];

/**
 * The roads: one mesh per Road Lab coat per block of `block` × `block`
 * chunks per level of detail, and per block only the level for its distance
 * from the camera shown. Built in small chunks (quick), drawn in bigger
 * blocks (fewer draws over the whole city). Finest everywhere until `update`
 * is given a camera.
 */
export class RoadLayer {
  readonly root = new Group();
  /** Per block, its coats' meshes at each level. */
  private readonly meshes: Mesh[][][] = [];
  private readonly boxes: (readonly number[])[] = [];
  private readonly levelOf: Uint8Array;
  private readonly materials: MeshStandardNodeMaterial[] = [];
  private readonly geometries: BufferGeometry[] = [];
  private readonly tint = uniform(0);
  /** Triangles at the finest level, every block. */
  readonly triangles: number;
  /** Meshes at one level, every block. */
  readonly drawables: number;

  constructor(pieces: readonly RoadPiece[], side: number, block: number, lit: StreetLight) {
    this.root.name = 'roads';
    const blocks = new Map<string, Map<string, RoadPiece[]>>();
    for (const piece of pieces) {
      const i = Math.floor((piece.chunk % side) / block);
      const j = Math.floor(Math.floor(piece.chunk / side) / block);
      const key = `${String(i)}-${String(j)}`;
      let coats = blocks.get(key);
      if (coats === undefined) {
        coats = new Map();
        blocks.set(key, coats);
      }
      const list = coats.get(piece.coat);
      if (list === undefined) {
        coats.set(piece.coat, [piece]);
      } else {
        list.push(piece);
      }
    }
    const materials = new Map<string, MeshStandardNodeMaterial>();
    const materialOf = (coat: string, level: number): MeshStandardNodeMaterial => {
      const key = `${coat}-${String(level)}`;
      let material = materials.get(key);
      if (material === undefined) {
        material = roadMaterial(lit, coat, {
          color: DETAIL_TINT[level] ?? [1, 1, 1],
          on: this.tint,
        });
        materials.set(key, material);
        this.materials.push(material);
      }
      return material;
    };
    let triangles = 0;
    let drawables = 0;
    for (const [key, coats] of blocks) {
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      const levels: Mesh[][] = ROAD_DETAIL.map(() => []);
      for (const [coat, list] of coats) {
        ROAD_DETAIL.forEach((_, level) => {
          const meshes = list.map((piece) => piece.levels[level]);
          const positions = new Float32Array(
            meshes.reduce((n, m) => n + (m?.positions.length ?? 0), 0),
          );
          if (positions.length === 0) {
            return;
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
          if (level === 0) {
            for (let v = 0; v < positions.length; v++) {
              const axis = v % 3;
              const p = positions[v] ?? 0;
              box[axis] = Math.min(box[axis] ?? p, p);
              box[axis + 3] = Math.max(box[axis + 3] ?? p, p);
            }
            triangles += shades.length / 3;
            drawables++;
          }
          const geometry = new BufferGeometry();
          geometry.setAttribute('position', new BufferAttribute(positions, 3));
          geometry.setAttribute('shade', new BufferAttribute(shades, 1));
          geometry.setAttribute('normal', new BufferAttribute(roadNormals(positions), 3));
          geometry.computeBoundingSphere();
          this.geometries.push(geometry);
          const mesh = new Mesh(geometry, materialOf(coat, level));
          mesh.name = `road-${coat}-${key}-${String(level)}`;
          mesh.visible = level === 0;
          this.root.add(mesh);
          levels[level]?.push(mesh);
        });
      }
      this.meshes.push(levels);
      this.boxes.push(box);
    }
    this.triangles = triangles;
    this.drawables = drawables;
    this.levelOf = new Uint8Array(this.meshes.length);
  }

  /** Debug: paint each block its level's colour, to see where levels switch. */
  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** Shows each block at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    const from = ROAD_DETAIL_FROM.slice(0, ROAD_DETAIL.length);
    this.meshes.forEach((levels, b) => {
      const was = this.levelOf[b] ?? 0;
      const level = detailLevel(boxDistance(eye, this.boxes[b] ?? []), was, from);
      if (level !== was) {
        for (const mesh of levels[was] ?? []) {
          mesh.visible = false;
        }
        for (const mesh of levels[level] ?? []) {
          mesh.visible = true;
        }
        this.levelOf[b] = level;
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
