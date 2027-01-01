import type { AssetBuild, LightSpec, MaterialName, MeshData } from '@neon-transit/assets';
import { packOcclusion } from '@neon-transit/assets';

/**
 * Geometry as typed arrays, ready for the GPU and cheap to post between
 * threads. MeshData keeps plain number arrays, which is fine for one asset
 * and far too heavy for a city, so meshes are packed as soon as a tile is
 * done.
 */
export interface PackedMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly colors: Float32Array;
  /** Per vertex: the lot it was built for plus 1; 0 for anything not on a lot. */
  readonly lots?: Float32Array;
  /** Only on materials that read them (the facade). */
  readonly facade?: Float32Array;
  readonly windows?: Float32Array;
  /** Two a vertex, unorm16 of the heights over OCC_RANGE, on the materials that hold walls (see bakeOcclusion); 0, 0 is none. */
  readonly occ?: Uint16Array;
}

/** Every typed array's buffer in some meshes, once each, to hand to another thread rather than copy. */
export function packedBuffers(meshes: Iterable<PackedMesh>): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const { positions, normals, uvs, colors, lots, facade, windows, occ } of meshes) {
    for (const view of [positions, normals, uvs, colors, lots, facade, windows, occ]) {
      if (view?.buffer instanceof ArrayBuffer) {
        buffers.add(view.buffer);
      }
    }
  }
  return [...buffers];
}

/** Materials whose shader reads the facade and windows attributes. */
const WITH_FACADE: ReadonlySet<MaterialName> = new Set(['facade', 'sign']);

/** Materials whose walls carry baked occlusion. */
const WITH_OCC: ReadonlySet<MaterialName> = new Set(['facade', 'roof', 'stone', 'metal']);

/** Appends meshes in one material and packs them in one go. */
export class MeshBatch {
  private readonly parts: { mesh: MeshData; dx: number; dy: number; dz: number; lot: number }[] =
    [];
  private vertices = 0;

  readonly material: MaterialName;

  constructor(material: MaterialName) {
    this.material = material;
  }

  /** Queues a mesh moved by (dx, dy, dz), built for `lot` (-1 for none); copied when packed. */
  add(mesh: MeshData, dx: number, dy: number, dz: number, lot = -1): void {
    this.parts.push({ mesh, dx, dy, dz, lot });
    this.vertices += mesh.vertexCount;
  }

  get vertexCount(): number {
    return this.vertices;
  }

  pack(): PackedMesh {
    const n = this.vertices;
    const facade = WITH_FACADE.has(this.material);
    const occluded =
      WITH_OCC.has(this.material) && this.parts.some((part) => part.mesh.occ.length > 0);
    const out = {
      positions: new Float32Array(n * 3),
      normals: new Float32Array(n * 3),
      uvs: new Float32Array(n * 2),
      colors: new Float32Array(n * 3),
      lots: new Float32Array(n),
      ...(occluded ? { occ: new Uint16Array(n * 2) } : {}),
      ...(facade ? { facade: new Float32Array(n * 4), windows: new Float32Array(n * 4) } : {}),
    };
    let v = 0;
    for (const { mesh, dx, dy, dz, lot } of this.parts) {
      out.lots.fill(lot + 1, v, v + mesh.vertexCount);
      const p = mesh.positions;
      for (let i = 0; i < p.length; i += 3) {
        out.positions[v * 3 + i] = (p[i] ?? 0) + dx;
        out.positions[v * 3 + i + 1] = (p[i + 1] ?? 0) + dy;
        out.positions[v * 3 + i + 2] = (p[i + 2] ?? 0) + dz;
      }
      out.normals.set(mesh.normals, v * 3);
      out.uvs.set(mesh.uvs, v * 2);
      out.colors.set(mesh.colors, v * 3);
      if (out.occ !== undefined && mesh.occ.length > 0) {
        packOcclusion(mesh.occ, out.occ, v * 2);
      }
      if (out.facade !== undefined && out.windows !== undefined) {
        out.facade.set(mesh.facade, v * 4);
        out.windows.set(mesh.windows, v * 4);
      }
      v += mesh.vertexCount;
    }
    return out;
  }
}

/**
 * A tile mesh's key: its material, or `front:` and its material for the
 * frontages (paths and gardens), which draw in a set of their own that
 * stays solid when the buildings go see-through.
 */
export type TileMesh = MaterialName | `front:${MaterialName}`;

/** Collects whole builds per material, each moved to its place in the city. */
export class BuildBatch {
  private readonly batches = new Map<TileMesh, MeshBatch>();
  readonly lights: LightSpec[] = [];

  /** `front`: a frontage's build, kept apart (see TileMesh). */
  add(build: AssetBuild, x: number, y: number, z: number, lot = -1, front = false): void {
    for (const [material, mesh] of build.parts) {
      this.mesh(material, front).add(mesh, x, y, z, lot);
    }
    for (const light of build.lights) {
      const [lx, ly, lz] = light.position;
      this.lights.push({ ...light, position: [lx + x, ly + y, lz + z] });
    }
  }

  mesh(material: MaterialName, front = false): MeshBatch {
    const key: TileMesh = front ? `front:${material}` : material;
    let batch = this.batches.get(key);
    if (batch === undefined) {
      batch = new MeshBatch(material);
      this.batches.set(key, batch);
    }
    return batch;
  }

  get triangles(): number {
    let sum = 0;
    for (const batch of this.batches.values()) {
      sum += batch.vertexCount / 3;
    }
    return sum;
  }

  pack(): Map<TileMesh, PackedMesh> {
    const out = new Map<TileMesh, PackedMesh>();
    for (const [key, batch] of this.batches) {
      if (batch.vertexCount > 0) {
        out.set(key, batch.pack());
      }
    }
    return out;
  }
}
