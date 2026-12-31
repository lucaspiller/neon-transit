import { srgb } from '@neon-transit/assets';
import { STREET_WIDTH, StreetKind, polygonRange } from '@neon-transit/core';
import { Mesh, Sprite } from 'three/webgpu';
import { halfWidth } from './streets.ts';
import {
  DEPOT_COLOUR,
  DEPOT_GHOST,
  PYLON_HEIGHT,
  ROUTE_STEP,
  SIGN_HEIGHT,
  SIGN_WIDTH,
  STOP_MARKED,
} from './transit-parts.ts';
import { RibbonWriter, ground } from './transit-draw.ts';
import type { DepotGhost, TransitFrame, TransitLayer } from './transit.ts';

/** The depot signs and sheds, and the ghost of one being placed. */
export class DepotPieces {
  private readonly w: TransitLayer;

  constructor(w: TransitLayer) {
    this.w = w;
  }

  clearDepots(): void {
    if (this.w.depots !== undefined) {
      this.w.root.remove(this.w.depots);
      this.w.depots.geometry.dispose();
      this.w.depots = undefined;
    }
    this.w.signs.clear();
    for (const mesh of this.w.shedMeshes) {
      mesh.geometry.dispose();
    }
    this.w.shedMeshes = [];
    this.w.sheds.clear();
    for (const door of this.w.doors) {
      door.material.dispose();
    }
    this.w.doors = [];
  }

  /** A glowing band round the lot, `half` either side of its edge, just over the ground. */
  lotBand(out: RibbonWriter, lot: number, half: number, colour: readonly number[]): void {
    const { polygons } = this.w.city.lots;
    const [begin, end] = polygonRange(polygons, lot);
    const ring: [number, number][] = [];
    for (let k = begin; k <= end; k++) {
      const i = k < end ? k : begin;
      ring.push([polygons.x[i] ?? 0, polygons.y[i] ?? 0]);
    }
    // Cut each side every few metres so the band follows the ground.
    for (let k = 0; k + 1 < ring.length; k++) {
      const [ax, ay] = ring[k] ?? [0, 0];
      const [bx, by] = ring[k + 1] ?? [0, 0];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / ROUTE_STEP));
      const points: [number, number][] = [];
      for (let s = 0; s <= steps; s++) {
        points.push([ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps]);
      }
      out.strip(
        points,
        half,
        0,
        (x, y) => ground(this.w.city, x, y) + 0.5,
        colour as [number, number, number],
      );
    }
  }

  /**
   * Each depot: its lot ringed in light, a bus garage on it with its bay
   * door facing the end of its access road, and a sign on a pylon beside
   * the road, the picked one pink.
   */
  buildDepots(frame: TransitFrame): void {
    this.clearDepots();
    const list = frame.transit.depots ?? [];
    if (list.length === 0) {
      return;
    }
    const out = new RibbonWriter();
    for (const depot of list) {
      const marked = depot.id === this.w.selection.depot;
      const colour = srgb(marked ? STOP_MARKED : DEPOT_COLOUR);
      this.lotBand(out, depot.lot, 0.6, colour);
      // The access road is a street of its own, running from the gate to the shed's door at its end.
      const len = Math.hypot(depot.doorX - depot.gateX, depot.doorY - depot.gateY) || 1;
      const rx = (depot.doorX - depot.gateX) / len;
      const ry = (depot.doorY - depot.gateY) / len;
      // The shed's front is on the door, facing back along the road to the street.
      this.w.buildShed(depot, -rx, -ry);
      // The pylon stands beside the road just in from the street, where buses don't drive through it.
      const aside = halfWidth(this.w.city, depot.road) + 2;
      const along = Math.min(len, halfWidth(this.w.city, depot.road) + 4);
      const px = depot.gateX + rx * along - ry * aside;
      const py = depot.gateY + ry * along + rx * aside;
      const z = ground(this.w.city, px, py);
      const pole = new Mesh(this.w.poleGeometry, this.w.poleMaterial);
      pole.position.set(px, py, z + PYLON_HEIGHT / 2);
      const sign = new Sprite(marked ? this.w.signMarked : this.w.signMaterial);
      sign.position.set(px, py, z + PYLON_HEIGHT + SIGN_HEIGHT / 2);
      sign.scale.set(SIGN_WIDTH, SIGN_HEIGHT, 1);
      this.w.signs.add(pole, sign);
    }
    this.w.depots = out.mesh(this.w.depotMaterial);
    this.w.depots.name = 'depot-lots';
    this.w.root.add(this.w.depots);
  }

  /** Rings the lot the Depot tool would take; undefined hides it. */
  setDepotGhost(ghost: DepotGhost | undefined): void {
    const key = ghost === undefined ? undefined : JSON.stringify(ghost);
    if (key === this.w.ghostKey) {
      return;
    }
    this.w.ghostKey = key;
    if (this.w.depotGhost !== undefined) {
      this.w.root.remove(this.w.depotGhost);
      this.w.depotGhost.geometry.dispose();
      this.w.depotGhost = undefined;
    }
    if (ghost === undefined) {
      return;
    }
    const out = new RibbonWriter();
    const colour = srgb(DEPOT_GHOST);
    this.lotBand(out, ghost.lot, 0.9, colour);
    if (ghost.junction !== undefined && ghost.end !== undefined) {
      // The planned access road, as wide as the street it will be.
      out.strip(
        [
          [ghost.junction.x, ghost.junction.y],
          [ghost.end.x, ghost.end.y],
        ],
        STREET_WIDTH[StreetKind.street] / 2,
        0,
        (x, y) => ground(this.w.city, x, y) + 0.5,
        colour,
      );
    }
    this.w.depotGhost = out.mesh(this.w.draftMaterial);
    this.w.depotGhost.name = 'depot-ghost';
    this.w.depotGhost.renderOrder = 10;
    this.w.root.add(this.w.depotGhost);
  }
}
