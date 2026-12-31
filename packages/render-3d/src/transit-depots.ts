import type { LightSpec } from '@neon-transit/assets';
import { srgb } from '@neon-transit/assets';
import { KERB_HALF, STREET_WIDTH, StreetKind, lotRing, lotsOutline } from '@neon-transit/core';
import { DoubleSide, Group, LOD, Mesh, MeshBasicNodeMaterial, Sprite } from 'three/webgpu';
import { attribute, uniform } from 'three/tsl';
import type { Rgb } from './depot-shed.ts';
import { buildShed } from './depot-shed.ts';
import { buildYard } from './depot-yard.ts';
import { MeshBatch } from './pack.ts';
import { packedGeometry } from './packed-geometry.ts';
import { STREET_LIFT, halfWidth, surfaceAt } from './streets.ts';
import {
  DEPOT_COLOUR,
  DEPOT_GHOST,
  DOOR_IDLE,
  SHED_FAR,
  PYLON_HEIGHT,
  ROUTE_STEP,
  SIGN_HEIGHT,
  SIGN_WIDTH,
  STOP_MARKED,
} from './transit-parts.ts';
import { RibbonWriter, ground, trianglesGeometry } from './transit-draw.ts';
import type { DepotGhost, FrameDepot, TransitFrame, TransitLayer } from './transit.ts';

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
    this.setLights([]);
    this.w.shedMeshes = [];
    this.w.sheds.clear();
    for (const door of this.w.doors) {
      door.material.dispose();
    }
    this.w.doors = [];
  }

  /** A glowing band round the lots, `half` either side of their outline, just over the ground. */
  lotBand(
    out: RibbonWriter,
    lots: readonly number[],
    half: number,
    colour: readonly number[],
  ): void {
    // Cut each side every few metres so the band follows the ground.
    for (const [ax, ay, bx, by] of lotsOutline(this.w.city, lots)) {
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
   * Each depot: its lots ringed in light, a garage on them with its bay
   * door on its access road, the road running on in through it, and a sign on a pylon beside
   * the road, the picked one pink.
   */
  buildDepots(frame: TransitFrame): void {
    this.clearDepots();
    const list = frame.transit.depots ?? [];
    if (list.length === 0) {
      return;
    }
    const out = new RibbonWriter();
    const lights: LightSpec[] = [];
    const colours = new Map(frame.transit.lines.map((line) => [line.id, line.colour]));
    for (const depot of list) {
      const marked = depot.id === this.w.selection.depot;
      const colour = srgb(marked ? STOP_MARKED : DEPOT_COLOUR);
      this.lotBand(out, depot.lots, 0.6, colour);
      // The access road is a street of its own, running from the gate in through the shed's door.
      const len = Math.hypot(depot.endX - depot.gateX, depot.endY - depot.gateY) || 1;
      const rx = (depot.endX - depot.gateX) / len;
      const ry = (depot.endY - depot.gateY) / len;
      // The shed's front faces back along the road to the street.
      const home = depot.lines?.find((line) => colours.has(line));
      const neon = srgb(home === undefined ? DEPOT_COLOUR : (colours.get(home) ?? DEPOT_COLOUR));
      lights.push(...this.buildShed(depot, neon));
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
    this.setLights(lights);
    this.w.depots = out.mesh(this.w.depotMaterial);
    this.w.depots.name = 'depot-lots';
    this.w.root.add(this.w.depots);
  }

  /**
   * The depot's garage and yard: the sim's shed rectangle, its door the road's width across the
   * access road short of its end, its body running back into the lots, the yard round it. Near,
   * every pier and window; past SHED_FAR a lit box. Returns the lights its yard casts.
   */
  private buildShed(depot: FrameDepot, neon: Rgb): LightSpec[] {
    const { city } = this.w;
    const { x, y } = depot.shed;
    // From the shed's back to its door, out to the street.
    const ux = -depot.shed.dx;
    const uy = -depot.shed.dy;
    // The road runs on through the door, from the shed's front to its end.
    const front = depot.shed.depth / 2;
    const roadInside = (depot.endX - x) * depot.shed.dx + (depot.endY - y) * depot.shed.dy + front;
    const roadHalf = KERB_HALF[(city.edges.kind[depot.road] ?? 0) as StreetKind];
    const fit = {
      halfLength: front,
      halfWidth: depot.shed.width / 2,
      doorHalfWidth: roadHalf,
      roadInside,
    };
    // The floor is the road's end.
    const z = surfaceAt(city, depot.road, 1, depot.endX, depot.endY) + STREET_LIFT;
    let base = z;
    for (const a of [-1, 1]) {
      for (const c of [-1, 1]) {
        base = Math.min(
          base,
          ground(
            city,
            x + ux * fit.halfLength * a - uy * fit.halfWidth * c,
            y + uy * fit.halfLength * a + ux * fit.halfWidth * c,
          ),
        );
      }
    }
    const district = city.districts.name[city.lots.district[depot.lot] ?? -1] ?? '';
    const built = buildShed(fit, { x, y, z, ux, uy, base }, {
      mode: depot.mode ?? 'bus',
      district,
      neon,
      seed: depot.id * 7919 + depot.lot,
    });
    const gateLength = Math.hypot(depot.endX - depot.gateX, depot.endY - depot.gateY) || 1;
    const lights = buildYard(
      {
        lots: depot.lots.map((lot) => lotRing(city, lot).map((p) => [p.x, p.y] as const)),
        outline: lotsOutline(city, depot.lots),
        gate: [depot.gateX, depot.gateY],
        road: [(depot.endX - depot.gateX) / gateLength, (depot.endY - depot.gateY) / gateLength],
        roadHalf,
        shed: { x, y, ux, uy, halfLength: fit.halfLength, halfWidth: fit.halfWidth },
        ground: (gx, gy) => ground(city, gx, gy),
      },
      built.near,
      built.far,
    );
    const level = uniform(DOOR_IDLE);
    const doorMaterial = new MeshBasicNodeMaterial();
    doorMaterial.colorNode = attribute('color', 'vec3').mul(level);
    doorMaterial.side = DoubleSide;
    // Built about the floor, so the walls' grime gathers at their foot.
    const lod = new LOD();
    lod.name = 'depot';
    lod.position.set(x, y, z);
    const levels: Group[] = [];
    for (const parts of [built.near, built.far]) {
      const group = new Group();
      for (const [mesh, material] of [
        [parts.stone, 'stone'],
        [parts.glow, 'glow'],
      ] as const) {
        if (mesh.vertexCount === 0) {
          continue;
        }
        const batch = new MeshBatch(material);
        batch.add(mesh, -x, -y, -z);
        const drawn = new Mesh(packedGeometry(batch.pack()), this.w.depotMaterials[material].material);
        drawn.name = `depot-${material}`;
        group.add(drawn);
        this.w.shedMeshes.push(drawn);
      }
      levels.push(group);
    }
    const door = new Mesh(trianglesGeometry(built.door), doorMaterial);
    door.name = 'depot-door';
    door.position.set(-x, -y, -z);
    levels[0]?.add(door);
    this.w.shedMeshes.push(door);
    levels.forEach((group, k) => lod.addLevel(group, k === 0 ? 0 : SHED_FAR));
    this.w.sheds.add(lod);
    this.w.doors.push({ x: built.doorX, y: built.doorY, level, material: doorMaterial });
    return lights;
  }

  /** The yards' lights, counted as changed only when they are. */
  private setLights(lights: readonly LightSpec[]): void {
    if (JSON.stringify(lights) !== JSON.stringify(this.w.depotLights)) {
      this.w.depotLights = lights;
      this.w.depotLightsVersion++;
    }
  }

  /** Rings the lots the Depot tool would take; undefined hides it. */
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
    this.lotBand(out, ghost.lots, 0.9, colour);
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
