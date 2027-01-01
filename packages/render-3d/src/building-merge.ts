import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, float, Fn, If, vec3 } from 'three/tsl';
import type { PackedMesh } from './pack.ts';

/**
 * The building materials a tile draws in one mesh, each vertex picking its
 * own by its `surface` attribute (the index here). A tile used to draw about
 * twenty meshes, one per material; on a slow Mac the cost per draw, not the
 * pixels, set the frame rate. Only cheap materials share: the GPU seems to
 * run every branch, so merging the roof and paving (noise, puddles) cost 1.6
 * ms of GPU in the overview at 5K. The facade is most of the pixels and the
 * heaviest shader; signs and clear glass are drawn differently.
 */
export const MERGED: readonly MaterialName[] = [
  'stone',
  'metal',
  'paint',
  'rubber',
  'glass',
  'glow',
];

type Slot = 'colorNode' | 'emissiveNode' | 'roughnessNode' | 'metalnessNode' | 'positionNode';
const SLOTS: readonly Slot[] = [
  'colorNode',
  'emissiveNode',
  'roughnessNode',
  'metalnessNode',
  'positionNode',
];

/** A material to merge: an asset's, or one whose nodes are all set on it. */
export type Mergeable =
  AssetMaterial | { readonly material: MeshStandardNodeMaterial; readonly nodes?: undefined };

/** A material's node in `slot` as it is now, or the one it was made with. */
function nodeOf(made: Mergeable, slot: Slot): Node | null {
  const set = made.material[slot];
  if (set !== null) {
    return set;
  }
  const { nodes } = made;
  if (nodes === undefined) {
    return null;
  }
  return slot === 'colorNode'
    ? nodes.color
    : slot === 'emissiveNode'
      ? nodes.emissive
      : slot === 'roughnessNode'
        ? nodes.roughness
        : slot === 'metalnessNode'
          ? nodes.metalness
          : null;
}

/**
 * One material standing for `parts`, each vertex drawn as the one its
 * `surface` attribute indexes. Its nodes are read from theirs whenever it is
 * built, so the overlay, the light map, hidden lots and the detail tint,
 * which change the materials by name, reach it too whatever order they come
 * in. Each fragment runs only its own material's nodes. Don't set its nodes.
 */
export function mergedMaterial(parts: readonly Mergeable[]): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  material.name = 'merged';
  // All of MERGED that has walls (stone and metal) shares one, and the rest have no heights.
  material.aoNode = set.stone.material.aoNode;
  const which = attribute<'float'>('surface', 'float');
  for (const slot of SLOTS) {
    let last: (Node | null)[] = [];
    let made: Node | null = null;
    Object.defineProperty(material, slot, {
      configurable: true,
      get(): Node | null {
        const now = parts.map((part) => nodeOf(part, slot));
        if (now.length === last.length && now.every((n, i) => n === last[i])) {
          return made;
        }
        last = now;
        made = pick(
          which,
          now,
          slot === 'roughnessNode' || slot === 'metalnessNode' ? float(0) : vec3(0, 0, 0),
        );
        return made;
      },
      set(): void {
        // three's constructor clears the slots; this material's come from the others.
      },
    });
  }
  return material;
}

/**
 * The node of `nodes` for the material `which`, each fragment running only
 * that one; null when none has one. `zero` is a node of the slot's type.
 */
function pick(which: Node<'float'>, nodes: readonly (Node | null)[], zero: Node): Node | null {
  const first = nodes[0];
  if (first === null || first === undefined) {
    return null;
  }
  if (nodes.every((n) => n === first)) {
    return first;
  }
  // Colours and emissives are vec3, roughness and metalness floats: each slot's nodes share a type.
  return Fn(() => {
    const out = (zero as Node<'vec3'>).toVar();
    let chain: ReturnType<typeof If> | undefined;
    nodes.forEach((node, i) => {
      if (node === null) {
        return;
      }
      const mine = which.lessThan(i + 0.5);
      const take = (): void => {
        out.assign(node);
      };
      chain = chain === undefined ? If(mine, take) : chain.ElseIf(mine, take);
    });
    return out;
  })();
}

/**
 * The meshes of MERGED among `meshes` as one, with a `surface` attribute and,
 * when any has them, the roof's `windows` (the only per-vertex parameters
 * MERGED read); undefined when there are fewer than two.
 */
export function mergeMeshes(
  meshes: readonly (readonly [number, PackedMesh])[],
): { packed: PackedMesh; surface: Float32Array; windows: Float32Array | undefined } | undefined {
  if (meshes.length < 2) {
    return undefined;
  }
  let vertices = 0;
  let anyWindows = false;
  for (const [, packed] of meshes) {
    vertices += packed.positions.length / 3;
    anyWindows ||= packed.windows !== undefined;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const uvs = new Float32Array(vertices * 2);
  const colors = new Float32Array(vertices * 3);
  const lots = new Float32Array(vertices);
  const windows = anyWindows ? new Float32Array(vertices * 4) : undefined;
  const occ = new Uint16Array(vertices * 2);
  const surface = new Float32Array(vertices);
  let at = 0;
  for (const [index, packed] of meshes) {
    const n = packed.positions.length / 3;
    positions.set(packed.positions, at * 3);
    normals.set(packed.normals, at * 3);
    uvs.set(packed.uvs, at * 2);
    colors.set(packed.colors, at * 3);
    if (packed.lots !== undefined) {
      lots.set(packed.lots, at);
    }
    if (packed.occ !== undefined) {
      occ.set(packed.occ, at * 2);
    }
    if (packed.windows !== undefined) {
      windows?.set(packed.windows, at * 4);
    }
    surface.fill(index, at, at + n);
    at += n;
  }
  return { packed: { positions, normals, uvs, colors, lots, occ }, surface, windows };
}
