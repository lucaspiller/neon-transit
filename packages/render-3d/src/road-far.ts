import type { Material } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import { attribute, floor, mod, positionLocal, uniform } from 'three/tsl';
import type { RoadBlock } from './roads.ts';
import { releaseAfterUpload } from './release-arrays.ts';

/**
 * Road blocks per side of a far block: the coarsest level is drawn a far
 * block of FAR × FAR road blocks at a time (1.2 km), a mesh per coat, where
 * a road block of 300 m drew its own. The finer levels near the camera stay
 * a road block each, so only what is far off comes in bigger pieces.
 */
export const FAR = 4;

/** Where a far block keeps which of its road blocks to leave out (see farMaterial). */
const MASK_KEY = 'farMask';

/** Which far block a road block is in, and its bit there. */
export function farOf(i: number, j: number): { key: number; bit: number } {
  return {
    key: Math.floor(j / FAR) * 10_000 + Math.floor(i / FAR),
    bit: 2 ** ((j % FAR) * FAR + (i % FAR)),
  };
}

/**
 * Makes `material` leave out the road blocks its far block's mask has: their
 * vertices fold to a point, so they draw nothing. Changes it in place.
 */
export function farMaterial<M extends Material & { positionNode: unknown }>(material: M): M {
  const mask = uniform(0).onObjectUpdate(({ object }) => {
    const value: unknown = object?.userData[MASK_KEY];
    return typeof value === 'number' ? value : 0;
  });
  // Powers of two divide exactly, so the bit reads true.
  const bit = attribute<'float'>('farBit', 'float');
  const left = mod(floor(mask.div(bit)), 2);
  material.positionNode = positionLocal.mul(left.oneMinus());
  return material;
}

/** The road blocks of `blocks` that share their far block with another. */
export function farShared(blocks: readonly RoadBlock[]): Set<RoadBlock> {
  const count = new Map<number, number>();
  for (const b of blocks) {
    const { key } = farOf(b.i, b.j);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return new Set(blocks.filter((b) => (count.get(farOf(b.i, b.j).key) ?? 0) > 1));
}

interface Member {
  /** The road block's unit (see LodUnits). */
  readonly unit: number;
  readonly bit: number;
  /** Drawn on its own since an edit built it again: always left out here. */
  apart: boolean;
}

interface Far {
  readonly group: Group;
  readonly members: Member[];
}

/** The coarsest level of the roads, a far block at a time (see FAR). */
export class FarRoads {
  private readonly far = new Map<number, Far>();

  /**
   * Builds a far block for the `blocks` (each with its unit) in each: give it only those
   * that share one with another (see farShared), and leave their own coarsest level empty.
   */
  constructor(
    root: Group,
    blocks: readonly (readonly [RoadBlock, number])[],
    material: (coat: string) => Material,
  ) {
    const byFar = new Map<number, (readonly [RoadBlock, number])[]>();
    for (const entry of blocks) {
      const { key } = farOf(entry[0].i, entry[0].j);
      const list = byFar.get(key) ?? [];
      list.push(entry);
      byFar.set(key, list);
    }
    for (const [key, list] of byFar) {
      if (list.length < 2) {
        continue;
      }
      const group = new Group();
      group.name = `roads-far-${String(key)}`;
      const coats = new Map<string, { block: RoadBlock; index: number }[]>();
      for (const [block] of list) {
        block.coats.forEach((coat, index) => {
          const parts = coats.get(coat.coat) ?? [];
          parts.push({ block, index });
          coats.set(coat.coat, parts);
        });
      }
      for (const [coat, parts] of coats) {
        group.add(farMesh(coat, parts, material(coat)));
      }
      root.add(group);
      this.far.set(key, {
        group,
        members: list.map(([block, unit]) => ({
          unit,
          bit: farOf(block.i, block.j).bit,
          apart: false,
        })),
      });
    }
  }

  /** Whether the road block at `i`, `j` is drawn here at the coarsest level. */
  has(i: number, j: number): boolean {
    const { key, bit } = farOf(i, j);
    return this.far.get(key)?.members.some((m) => m.bit === bit && !m.apart) ?? false;
  }

  /** From now on the road block at `i`, `j` draws its own coarsest level (an edit built it again). */
  setApart(i: number, j: number): void {
    const { key, bit } = farOf(i, j);
    const member = this.far.get(key)?.members.find((m) => m.bit === bit);
    if (member !== undefined) {
      member.apart = true;
    }
  }

  /** Leaves out of each far block the road blocks shown finer than the coarsest (`coarse(unit)` false). */
  update(coarse: (unit: number) => boolean): void {
    for (const { group, members } of this.far.values()) {
      let mask = 0;
      let shown = 0;
      for (const m of members) {
        if (m.apart || !coarse(m.unit)) {
          mask += m.bit;
        } else {
          shown++;
        }
      }
      group.visible = shown > 0;
      for (const mesh of group.children) {
        mesh.userData[MASK_KEY] = mask;
      }
    }
  }

  /** Meshes across every far block. */
  get drawables(): number {
    let n = 0;
    for (const { group } of this.far.values()) {
      n += group.children.length;
    }
    return n;
  }

  dispose(): void {
    for (const { group } of this.far.values()) {
      group.traverse((object) => {
        if (object instanceof Mesh) {
          (object.geometry as BufferGeometry).dispose();
        }
      });
      group.removeFromParent();
    }
  }
}

/** One coat of a far block's road blocks, each vertex with its road block's bit. */
function farMesh(
  coat: string,
  parts: readonly { block: RoadBlock; index: number }[],
  material: Material,
): Mesh {
  let vertices = 0;
  for (const { block, index } of parts) {
    vertices += (block.coats[index]?.positions.length ?? 0) / 3;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const shades = new Float32Array(vertices);
  const bits = new Float32Array(vertices);
  let at = 0;
  for (const { block, index } of parts) {
    const mesh = block.coats[index];
    if (mesh === undefined) {
      continue;
    }
    const n = mesh.positions.length / 3;
    positions.set(mesh.positions, at * 3);
    normals.set(mesh.normals, at * 3);
    shades.set(mesh.shades, at);
    bits.fill(farOf(block.i, block.j).bit, at, at + n);
    at += n;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('shade', new BufferAttribute(shades, 1));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setAttribute('farBit', new BufferAttribute(bits, 1));
  geometry.computeBoundingSphere();
  const mesh = new Mesh(geometry, material);
  mesh.name = `road-${coat}-far`;
  // As the road blocks it stands for (see RoadLayer.group): the sun's shadow reaches roads.
  mesh.receiveShadow = true;
  releaseAfterUpload(mesh);
  return mesh;
}
