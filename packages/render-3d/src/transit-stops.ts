import { srgb, toGeometry } from '@neon-transit/assets';
import { Color, DynamicDrawUsage, Group, InstancedMesh, Matrix4, Mesh } from 'three/webgpu';
import { STREET_LIFT, surfaceAt } from './streets.ts';
import { RING_RADIUS, STOP_MARKED, STOP_RING } from './transit-parts.ts';
import type { StopGhost, TransitFrame, TransitLayer } from './transit.ts';

/** Stop shelters and their rings, and the ghost of a stop being placed. */
export class StopPieces {
  private readonly w: TransitLayer;

  constructor(w: TransitLayer) {
    this.w = w;
  }

  clearStops(): void {
    for (const mesh of this.w.shelters) {
      this.w.root.remove(mesh);
      mesh.geometry.dispose();
    }
    this.w.shelters = [];
    if (this.w.rings !== undefined) {
      this.w.root.remove(this.w.rings);
      this.w.rings.dispose();
      this.w.rings = undefined;
    }
  }

  /**
   * The stop the Stop tool would place: a shelter on the kerb under the
   * cursor, so the player picks the side. Undefined hides it.
   */
  setGhost(ghost: StopGhost | undefined): void {
    if (ghost === undefined) {
      if (this.w.ghost !== undefined) {
        this.w.ghost.visible = false;
      }
      return;
    }
    if (this.w.ghost === undefined) {
      this.w.ghost = new Group();
      this.w.ghost.name = 'stop-ghost';
      for (const [name, mesh] of this.w.shelterModel.parts) {
        if (mesh.vertexCount > 0) {
          const part = new Mesh(toGeometry(mesh), this.w.materials[name].material);
          this.w.ghostMeshes.push(part);
          this.w.ghost.add(part);
        }
      }
      this.w.ghost.matrixAutoUpdate = false;
      this.w.root.add(this.w.ghost);
    }
    this.w.shelterAt(ghost.edge, ghost.t, ghost.x, ghost.y, ghost.side, this.w.ghost.matrix);
    this.w.ghost.matrixWorldNeedsUpdate = true;
    this.w.ghost.visible = true;
  }

  /** A shelter on the stop's kerb and a ring on the road. */
  buildStops(frame: TransitFrame): void {
    this.clearStops();
    const { stops } = frame.transit;
    if (stops.length === 0) {
      return;
    }
    const matrices: Matrix4[] = [];
    for (const stop of stops) {
      matrices.push(this.w.shelterAt(stop.edge, stop.t, stop.x, stop.y, stop.side, new Matrix4()));
    }
    for (const [name, mesh] of this.w.shelterModel.parts) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const instanced = new InstancedMesh(
        toGeometry(mesh),
        this.w.materials[name].material,
        matrices.length,
      );
      matrices.forEach((m, i) => {
        instanced.setMatrixAt(i, m);
      });
      instanced.computeBoundingSphere();
      instanced.name = `stop-${name}`;
      this.w.shelters.push(instanced);
      this.w.root.add(instanced);
    }
    this.w.rings = new InstancedMesh(this.w.ringGeometry, this.w.ringMaterial, stops.length);
    this.w.rings.instanceMatrix.setUsage(DynamicDrawUsage);
    this.w.rings.frustumCulled = false;
    this.w.rings.name = 'stop-rings';
    this.w.root.add(this.w.rings);
  }

  /** Rings swell with the crowd waiting; the selected stop's is pink. */
  paintRings(frame: TransitFrame): void {
    const rings = this.w.rings;
    if (rings === undefined) {
      return;
    }
    const colour = new Color();
    const plain = srgb(STOP_RING);
    const marked = srgb(STOP_MARKED);
    frame.transit.stops.forEach((stop, i) => {
      const waiting = frame.stopWaiting[i] ?? 0;
      const size = RING_RADIUS * (1 + 0.9 * Math.sqrt(Math.min(waiting, 80) / 80));
      const z = surfaceAt(this.w.city, stop.edge, stop.t, stop.x, stop.y) + STREET_LIFT + 0.2;
      this.w.matrix.makeScale(size, size, 1).setPosition(stop.x, stop.y, z);
      rings.setMatrixAt(i, this.w.matrix);
      const [r, g, b] = stop.id === this.w.selection.stop ? marked : plain;
      rings.setColorAt(i, colour.setRGB(r * 1.4, g * 1.4, b * 1.4));
    });
    rings.count = frame.transit.stops.length;
    rings.instanceMatrix.needsUpdate = true;
    if (rings.instanceColor !== null) {
      rings.instanceColor.needsUpdate = true;
    }
  }
}
