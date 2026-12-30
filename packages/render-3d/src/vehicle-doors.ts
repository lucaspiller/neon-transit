import type { AssetBuild, AssetMaterial, MaterialName, VehicleModel } from '@neon-transit/assets';
import { doorLeafMatrix, toGeometry } from '@neon-transit/assets';
import type { Group } from 'three/webgpu';
import { InstancedMesh, Matrix4 } from 'three/webgpu';
import type { CarLights } from './carlight.ts';
import { doorLightGeometry } from './carlight.ts';

/**
 * A fleet's doors (one bus model, or one kind of tram car): the leaves of
 * every vehicle on a matrix buffer of their own, moved each frame from the
 * vehicle's matrix and how far its doors are open; the interior behind
 * them for the vehicles near the camera with their doors open; and a patch
 * of warm light on the kerb under each open door.
 */
export class DoorSet {
  /** Every mesh it made, for the fleet to remove and dispose with its own. */
  readonly meshes: InstancedMesh[] = [];
  private readonly leaves: InstancedMesh[];
  private readonly interior: InstancedMesh[];
  private readonly splats: InstancedMesh | undefined;
  private readonly model: VehicleModel;
  private readonly leavesPer: number;
  private leafCount = 0;
  private interiorCount = 0;
  private splatCount = 0;
  private readonly leaf = new Matrix4();
  private readonly out = new Matrix4();

  constructor(
    model: VehicleModel,
    vehicles: number,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    root: Group,
    name: string,
    carLights?: CarLights,
    lights?: Group,
  ) {
    this.model = model;
    this.leavesPer = 2 * model.doorways.reduce((n, d) => n + d.sides.length, 0);
    this.leaves = this.instanced(
      model.leaf,
      vehicles * this.leavesPer,
      materials,
      root,
      `${name}-leaf`,
    );
    this.interior = this.instanced(model.interior, vehicles, materials, root, `${name}-interior`);
    if (carLights !== undefined && lights !== undefined) {
      const width = model.doorways[0]?.width ?? 1.3;
      const splats = new InstancedMesh(
        doorLightGeometry(width),
        carLights.material,
        vehicles * model.doorways.length,
      );
      splats.count = 0;
      splats.frustumCulled = false;
      splats.name = `${name}-door-light`;
      lights.add(splats);
      this.meshes.push(splats);
      this.splats = splats;
    }
  }

  /** Call before a frame's add()s. */
  begin(): void {
    this.leafCount = 0;
    this.interiorCount = 0;
    this.splatCount = 0;
  }

  /**
   * One vehicle at `vehicle` (city space), its doors on `side` `open` (0
   * shut to 1 open) and the others shut; `near` draws its interior while
   * they're open.
   */
  add(vehicle: Matrix4, open: number, side: 1 | -1, near: boolean): void {
    const { doorways, halfWidth } = this.model;
    const first = this.leaves[0];
    if (first === undefined || this.leafCount + this.leavesPer > first.instanceMatrix.count) {
      return;
    }
    for (const d of doorways) {
      for (const s of d.sides) {
        const o = s === side ? open : 0;
        for (const which of [-1, 1] as const) {
          doorLeafMatrix(d, s, which, o, halfWidth, this.leaf);
          this.out.multiplyMatrices(vehicle, this.leaf);
          first.setMatrixAt(this.leafCount++, this.out);
        }
      }
      if (open > 0 && this.splats !== undefined && d.sides.includes(side)) {
        // Out from the doorway across the kerb, growing as the door opens; turned round on the left.
        const c = side < 0 ? 1 : -1;
        this.leaf.set(c, 0, 0, d.x, 0, c * open, 0, side * halfWidth, 0, 0, 1, 0, 0, 0, 0, 1);
        this.out.multiplyMatrices(vehicle, this.leaf);
        this.splats.setMatrixAt(this.splatCount++, this.out);
      }
    }
    const inside = this.interior[0];
    if (near && open > 0 && inside !== undefined) {
      inside.setMatrixAt(this.interiorCount++, vehicle);
    }
  }

  /** Call after a frame's add()s. */
  end(): void {
    for (const [meshes, count] of [
      [this.leaves, this.leafCount],
      [this.interior, this.interiorCount],
    ] as const) {
      for (const mesh of meshes) {
        mesh.count = count;
      }
      const first = meshes[0];
      if (first !== undefined) {
        first.instanceMatrix.needsUpdate = true;
      }
    }
    if (this.splats !== undefined) {
      this.splats.count = this.splatCount;
      this.splats.instanceMatrix.needsUpdate = true;
    }
  }

  /** A mesh per material of `build`, sharing one matrix buffer of `count`. */
  private instanced(
    build: AssetBuild,
    count: number,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    root: Group,
    name: string,
  ): InstancedMesh[] {
    const meshes: InstancedMesh[] = [];
    for (const [material, mesh] of build.parts) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const instanced = new InstancedMesh(toGeometry(mesh), materials[material].material, count);
      const first = meshes[0];
      if (first !== undefined) {
        instanced.instanceMatrix = first.instanceMatrix;
      }
      instanced.count = 0;
      instanced.frustumCulled = false;
      instanced.name = `${name}-${material}`;
      meshes.push(instanced);
      root.add(instanced);
    }
    this.meshes.push(...meshes);
    return meshes;
  }
}
