import type { Material } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import type { RoadBlock, RoadCoatMesh } from './roads.ts';
import { releaseAfterUpload } from './release-arrays.ts';

/**
 * Road blocks per side of a far block: where all of a far block's FAR × FAR
 * road blocks (1.2 km) show the coarsest level, it draws them as one mesh per
 * coat; nearer, where any shows finer, each draws on its own. So roads come
 * in bigger pieces the farther off they are, and no vertex is drawn for
 * nothing (folding the finer ones away in one mesh still ran their vertices:
 * 600k triangles more in the street view). A road block's own meshes draw a
 * range of its far block's buffers, so the coarsest level is on the GPU once.
 */
export const FAR = 4;

/** Which far block a road block is in. */
const farKey = (i: number, j: number): number => Math.floor(j / FAR) * 10_000 + Math.floor(i / FAR);

/** The road blocks of `blocks` that share their far block with another. */
export function farShared(blocks: readonly RoadBlock[]): Set<RoadBlock> {
  const count = new Map<number, number>();
  for (const b of blocks) {
    const key = farKey(b.i, b.j);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return new Set(blocks.filter((b) => (count.get(farKey(b.i, b.j)) ?? 0) > 1));
}

interface Member {
  /** The road block's unit (see LodUnits). */
  readonly unit: number;
  readonly i: number;
  readonly j: number;
  /** Its own coarsest meshes, hidden while the far block draws them. */
  readonly own: Group;
  /** Built again on its own by an edit: its far block no longer stands in for it. */
  apart: boolean;
}

interface Far {
  readonly group: Group;
  readonly members: Member[];
}

/** A road block's coarsest level, and what its unit shows at that level, to put its meshes in. */
export interface FarEntry {
  readonly block: RoadBlock;
  readonly unit: number;
  readonly holder: Group;
}

/** The coarsest level of the roads, a far block at a time where it can (see FAR). */
export class FarRoads {
  private readonly far = new Map<number, Far>();

  /**
   * Builds a far block for the `blocks` in each, and each road block's own meshes in its
   * holder, so the unit still decides whether they show. Give it only those that share a far
   * block with another (see farShared).
   */
  constructor(root: Group, blocks: readonly FarEntry[], material: (coat: string) => Material) {
    const byFar = new Map<number, FarEntry[]>();
    for (const entry of blocks) {
      const key = farKey(entry.block.i, entry.block.j);
      const list = byFar.get(key) ?? [];
      list.push(entry);
      byFar.set(key, list);
    }
    for (const [key, list] of byFar) {
      const group = new Group();
      group.name = `roads-far-${String(key)}`;
      group.visible = false;
      const coats = new Map<string, RoadCoatMesh[]>();
      for (const { block } of list) {
        for (const coat of block.coats) {
          const parts = coats.get(coat.coat) ?? [];
          parts.push(coat);
          coats.set(coat.coat, parts);
        }
      }
      // Where each road block's coats start in the far block's buffers, in vertices.
      const starts = new Map<RoadCoatMesh, number>();
      const shared = new Map<string, BufferGeometry>();
      for (const [coat, parts] of coats) {
        const mesh = farMesh(coat, parts, material(coat), starts);
        shared.set(coat, mesh.geometry);
        group.add(mesh);
      }
      const members: Member[] = [];
      for (const { block, unit, holder } of list) {
        const own = new Group();
        for (const coat of block.coats) {
          const from = shared.get(coat.coat);
          const start = starts.get(coat);
          if (from !== undefined && start !== undefined) {
            own.add(
              ownMesh(
                coat,
                from,
                start,
                material(coat.coat),
                `${String(block.i)}-${String(block.j)}`,
              ),
            );
          }
        }
        holder.add(own);
        members.push({ unit, i: block.i, j: block.j, own, apart: false });
      }
      root.add(group);
      this.far.set(key, { group, members });
    }
  }

  /**
   * From now on the road block at `i`, `j` draws its own coarsest level (an edit built it
   * again). Call before its unit disposes what it showed: this takes out the meshes that share
   * the far block's buffers, which disposing would free.
   */
  setApart(i: number, j: number): void {
    const member = this.far.get(farKey(i, j))?.members.find((m) => m.i === i && m.j === j);
    if (member !== undefined) {
      member.apart = true;
      member.own.removeFromParent();
    }
  }

  /** Draws each far block whose road blocks all show the coarsest level (`coarse(unit)`) as one. */
  update(coarse: (unit: number) => boolean): void {
    for (const { group, members } of this.far.values()) {
      const whole = members.every((m) => !m.apart && coarse(m.unit));
      group.visible = whole;
      for (const m of members) {
        m.own.visible = !whole;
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
    for (const { group, members } of this.far.values()) {
      for (const { own } of members) {
        own.removeFromParent();
      }
      group.traverse((object) => {
        if (object instanceof Mesh) {
          (object.geometry as BufferGeometry).dispose();
        }
      });
      group.removeFromParent();
    }
  }
}

/**
 * One coat of a far block's road blocks; notes in `starts` the vertex each
 * part starts at.
 */
function farMesh(
  coat: string,
  parts: readonly RoadCoatMesh[],
  material: Material,
  starts: Map<RoadCoatMesh, number>,
): Mesh {
  let vertices = 0;
  for (const part of parts) {
    vertices += part.positions.length / 3;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const shades = new Float32Array(vertices);
  let at = 0;
  for (const part of parts) {
    starts.set(part, at);
    positions.set(part.positions, at * 3);
    normals.set(part.normals, at * 3);
    shades.set(part.shades, at);
    at += part.positions.length / 3;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('shade', new BufferAttribute(shades, 1));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.computeBoundingSphere();
  const mesh = new Mesh(geometry, material);
  mesh.name = `road-${coat}-far`;
  // As the road blocks it stands for (see RoadLayer.group): the sun's shadow reaches roads.
  mesh.receiveShadow = true;
  releaseAfterUpload(mesh);
  return mesh;
}

/** A road block's coat, drawn from its far block's buffers, `from`, where it starts there. */
function ownMesh(
  coat: RoadCoatMesh,
  from: BufferGeometry,
  start: number,
  material: Material,
  key: string,
): Mesh {
  const geometry = new BufferGeometry();
  // Its own positions only to work out its bounds, before they are swapped for the shared ones.
  geometry.setAttribute('position', new BufferAttribute(coat.positions, 3));
  geometry.computeBoundingSphere();
  for (const name of ['position', 'shade', 'normal']) {
    const attribute = from.getAttribute(name);
    geometry.setAttribute(name, attribute);
  }
  geometry.setDrawRange(start, coat.positions.length / 3);
  const mesh = new Mesh(geometry, material);
  mesh.name = `road-${coat.coat}-own-${key}`;
  // Whichever draws first uploads the shared buffers; each lets go of the arrays after.
  releaseAfterUpload(mesh);
  return mesh;
}
