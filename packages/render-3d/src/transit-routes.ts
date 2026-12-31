import { srgb } from '@neon-transit/assets';
import { railPaths } from '@neon-transit/sim';
import type { BufferGeometry } from 'three/webgpu';
import { Mesh } from 'three/webgpu';
import { railMesh } from './rails.ts';
import { ROUTE_DIM } from './transit-parts.ts';
import { RibbonWriter } from './transit-draw.ts';
import type { TransitFrame, TransitLayer } from './transit.ts';

/** The line ribbons and tram rails. */
export class RoutePieces {
  private readonly w: TransitLayer;

  constructor(w: TransitLayer) {
    this.w = w;
  }

  /**
   * A band per line in the lane it drives, with arrows sliding the way the
   * buses go: straight down each street, curving through each junction into
   * the next. Lines sharing a lane split it.
   */
  buildRoutes(frame: TransitFrame): void {
    if (this.w.routes !== undefined) {
      this.w.root.remove(this.w.routes);
      this.w.routes.geometry.dispose();
      this.w.routes = undefined;
    }
    // Per directed edge, the lines that drive it, for sharing out the lane.
    const perLane = new Map<number, number[]>();
    for (const line of frame.transit.lines) {
      for (const d of line.edges) {
        const list = perLane.get(d) ?? [];
        if (!list.includes(line.id)) {
          list.push(line.id);
        }
        perLane.set(d, list);
      }
    }
    const { track } = frame.transit;
    const rails = track === undefined ? undefined : railPaths(this.w.city, track);
    const out = new RibbonWriter();
    for (const line of frame.transit.lines) {
      const { points, half } = this.w.routePoints(
        line.edges,
        line.lanes,
        line.id,
        perLane,
        true,
        line.mode === 'tram' ? rails : undefined,
      );
      if (points.length < 2) {
        continue;
      }
      const dim = this.w.selection.line !== undefined && this.w.selection.line !== line.id;
      const [r, g, b] = srgb(line.colour);
      const k = dim ? ROUTE_DIM : 1;
      out.path(points, half - 0.05, [r * k, g * k, b * k]);
    }
    this.w.routes = out.mesh(this.w.routeMaterial);
    this.w.routes.name = 'transit-routes';
    this.w.root.add(this.w.routes);
  }

  /** The laid track as rails, rebuilt when the network changes. */
  buildRails(frame: TransitFrame): void {
    this.w.rails?.removeFromParent();
    this.w.rails?.geometry.dispose();
    this.w.rails = undefined;
    const track = frame.transit.track;
    if (track === undefined || track.lanes.length === 0) {
      return;
    }
    this.w.rails = railMesh(this.w.city, track, this.w.railMaterial);
    this.w.root.add(this.w.rails);
  }

  /** Neon shells over one car's parts, where `this.w.matrix` puts it, a touch bigger so they wrap it. */
  shell(parts: readonly BufferGeometry[] | undefined): void {
    for (const geometry of parts ?? []) {
      let mesh = this.w.neon.children[this.w.neonUsed] as Mesh | undefined;
      if (mesh === undefined) {
        mesh = new Mesh(geometry, this.w.neonMaterial);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = 10;
        this.w.neon.add(mesh);
      }
      mesh.geometry = geometry;
      mesh.matrix.copy(this.w.matrix).scale(this.w.grow);
      mesh.matrixWorldNeedsUpdate = true;
      this.w.neonUsed++;
    }
  }
}
