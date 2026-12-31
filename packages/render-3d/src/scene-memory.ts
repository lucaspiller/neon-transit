import type { BufferAttribute, InterleavedBufferAttribute, Object3D } from 'three';

/** What a part of the scene holds on the CPU side: its geometry's arrays (on the GPU too, once drawn). */
export interface SceneMemoryRow {
  readonly name: string;
  readonly objects: number;
  /** Vertex, index and instance arrays, each counted once. */
  readonly geometryBytes: number;
}

type Attribute = BufferAttribute | InterleavedBufferAttribute;

function attributeBuffer(attribute: Attribute): ArrayBufferLike {
  return 'isInterleavedBufferAttribute' in attribute
    ? attribute.data.array.buffer
    : attribute.array.buffer;
}

/** The name a scene object is counted under: the path of names from the scene, two deep. */
function partName(object: Object3D, root: Object3D): string {
  const path: string[] = [];
  for (let o: Object3D | null = object; o !== null && o !== root; o = o.parent) {
    path.push(o.name === '' ? o.type : o.name);
  }
  path.reverse();
  return path.slice(0, 2).join('/');
}

/**
 * The geometry arrays the scene under `root` holds, by part (see partName), the largest first;
 * a buffer shared between parts goes to the first that has it.
 */
export function sceneMemory(root: Object3D): SceneMemoryRow[] {
  const seen = new Set<ArrayBufferLike>();
  const rows = new Map<string, { objects: number; geometryBytes: number }>();
  root.traverse((object) => {
    const mesh = object as Object3D & {
      geometry?: { attributes: Record<string, Attribute>; index: BufferAttribute | null };
      instanceMatrix?: BufferAttribute;
      instanceColor?: BufferAttribute | null;
    };
    if (mesh.geometry === undefined) {
      return;
    }
    const name = partName(object, root);
    const row = rows.get(name) ?? { objects: 0, geometryBytes: 0 };
    rows.set(name, row);
    row.objects++;
    const attributes: Attribute[] = Object.values(mesh.geometry.attributes);
    for (const extra of [mesh.geometry.index, mesh.instanceMatrix, mesh.instanceColor]) {
      if (extra !== undefined && extra !== null) {
        attributes.push(extra);
      }
    }
    for (const attribute of attributes) {
      const buffer = attributeBuffer(attribute);
      if (!seen.has(buffer)) {
        seen.add(buffer);
        row.geometryBytes += buffer.byteLength;
      }
    }
  });
  return [...rows]
    .map(([name, row]) => ({ name, ...row }))
    .sort((a, b) => b.geometryBytes - a.geometryBytes);
}
