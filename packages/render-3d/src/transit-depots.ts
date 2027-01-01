import type { DepotRgb, LightSpec, MaterialName, MeshData } from '@neon-transit/assets';
import {
  buildShed,
  buildYard,
  clockMatrix,
  clockTurns,
  DOOR_IDLE,
  SHED_LEVEL_FROM,
  srgb,
} from '@neon-transit/assets';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { KERB_HALF, STREET_WIDTH, StreetKind, lotRing, lotsOutline } from '@neon-transit/core';
import { DoubleSide, Group, LOD, Mesh, MeshBasicNodeMaterial } from 'three/webgpu';
import { attribute, uniform } from 'three/tsl';
import { MeshBatch } from './pack.ts';
import { packedGeometry } from './packed-geometry.ts';
import { STREET_LIFT, surfaceAt } from './streets.ts';
import {
  DEPOT_COLOUR,
  DEPOT_GHOST,
  DEPOT_OPEN_DIM,
  ROUTE_STEP,
  STOP_MARKED,
} from './transit-parts.ts';
import { drawnGround, drawnMesh } from './terrain.ts';
import { RibbonWriter, ground as naturalGround, trianglesGeometry } from './transit-draw.ts';
import type { DepotGhost, FrameDepot, TransitFrame, TransitLayer } from './transit.ts';

/** The depots' lot bands and sheds, and the ghost of one being placed. */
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
    this.w.clocks = [];
  }

  /** Turns every shed's clock to the time of day at `tick`. */
  setClocks(tick: number): void {
    const turns = clockTurns(tick / TICKS_PER_HOUR);
    for (const { clock, origin, hour, minute } of this.w.clocks) {
      hour.matrix.copy(clockMatrix(clock, turns.hour, origin));
      minute.matrix.copy(clockMatrix(clock, turns.minute, origin));
    }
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
        (x, y) => naturalGround(this.w.city, x, y) + 0.5,
        colour as [number, number, number],
      );
    }
  }

  /**
   * Each depot: a garage on its lots with its bay door on its access
   * road, the road running on in through it; the picked one's lots
   * ringed pink.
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
      // Only the picked depot is ringed: the yard's wall marks the others' lots.
      if (depot.id === this.w.selection.depot) {
        this.lotBand(out, depot.lots, 0.6, srgb(STOP_MARKED));
      }
      // The shed's neon is its first home line's colour.
      const home = depot.lines?.find((line) => colours.has(line));
      const neon = srgb(home === undefined ? DEPOT_COLOUR : (colours.get(home) ?? DEPOT_COLOUR));
      lights.push(...this.buildShed(depot, neon));
    }
    this.setLights(lights);
    this.w.depots = out.mesh(this.w.depotMaterial);
    this.w.depots.name = 'depot-lots';
    this.w.root.add(this.w.depots);
  }

  /**
   * The depot's garage and yard: the sim's shed rectangle, its door the road's width across the
   * access road short of its end, its body running back into the lots, the yard round it. Near,
   * every pier and window, then fewer level by level (SHED_LEVEL_FROM), its clock telling the
   * sim's time. Returns the lights its yard casts.
   */
  private buildShed(depot: FrameDepot, neon: DepotRgb): LightSpec[] {
    const { city } = this.w;
    // The ground as it is drawn, earthworked to the roads, so the yard lies on what shows.
    const ground = drawnGround(city);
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
            x + ux * fit.halfLength * a - uy * fit.halfWidth * c,
            y + uy * fit.halfLength * a + ux * fit.halfWidth * c,
          ),
        );
      }
    }
    const district = city.districts.name[city.lots.district[depot.lot] ?? -1] ?? '';
    const built = buildShed(
      fit,
      { x, y, z, ux, uy, base },
      {
        mode: depot.mode ?? 'bus',
        district,
        neon,
        seed: depot.id * 7919 + depot.lot,
      },
    );
    const gateLength = Math.hypot(depot.endX - depot.gateX, depot.endY - depot.gateY) || 1;
    const lights = buildYard(
      {
        lots: depot.lots.map((lot) => lotRing(city, lot).map((p) => [p.x, p.y] as const)),
        outline: lotsOutline(city, depot.lots),
        gate: [depot.gateX, depot.gateY],
        road: [(depot.endX - depot.gateX) / gateLength, (depot.endY - depot.gateY) / gateLength],
        roadHalf,
        shed: { x, y, ux, uy, halfLength: fit.halfLength, halfWidth: fit.halfWidth },
        ground,
        mesh: drawnMesh(city),
        neon,
      },
      built.levels,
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
    const drawn = (
      mesh: MeshData,
      material: MaterialName,
      dx: number,
      dy: number,
      dz: number,
    ): Mesh => {
      const batch = new MeshBatch(material);
      batch.add(mesh, dx, dy, dz);
      const out = new Mesh(packedGeometry(batch.pack()), this.w.depotMaterials[material].material);
      out.name = `depot-${material}`;
      this.w.shedMeshes.push(out);
      return out;
    };
    for (const parts of built.levels) {
      const group = new Group();
      for (const [mesh, material] of [
        [parts.walls, 'facade'],
        [parts.roof, 'roof'],
        [parts.glow, 'glow'],
        [parts.paving, 'paving'],
      ] as const) {
        if (mesh.vertexCount > 0) {
          group.add(drawn(mesh, material, -x, -y, -z));
        }
      }
      levels.push(group);
    }
    if (built.clock !== undefined) {
      // The hands, built about the clock's centre, placed and turned by their matrices.
      const [hour, minute] = [built.clock.hour, built.clock.minute].map((hand) => {
        const mesh = drawn(hand, 'glow', 0, 0, 0);
        mesh.name = 'depot-clock-hand';
        mesh.matrixAutoUpdate = false;
        levels[0]?.add(mesh);
        return mesh;
      });
      if (hour !== undefined && minute !== undefined) {
        this.w.clocks.push({ clock: built.clock, origin: [x, y, z], hour, minute });
      }
    }
    const door = new Mesh(trianglesGeometry(built.door), doorMaterial);
    door.name = 'depot-door';
    door.position.set(-x, -y, -z);
    levels[0]?.add(door);
    this.w.shedMeshes.push(door);
    levels.forEach((group, k) => lod.addLevel(group, SHED_LEVEL_FROM[k] ?? 0));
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

  /** Rings the lots a depot could go on, faintly, while the Depot tool is out; undefined hides them. */
  setDepotOpen(lots: readonly number[] | undefined): void {
    const key = lots?.join(',');
    if (key === this.w.openKey) {
      return;
    }
    this.w.openKey = key;
    if (this.w.depotOpen !== undefined) {
      this.w.root.remove(this.w.depotOpen);
      this.w.depotOpen.geometry.dispose();
      this.w.depotOpen = undefined;
    }
    if (lots === undefined || lots.length === 0) {
      return;
    }
    const out = new RibbonWriter();
    this.lotBand(
      out,
      lots,
      0.45,
      srgb(DEPOT_GHOST).map((c) => c * DEPOT_OPEN_DIM),
    );
    this.w.depotOpen = out.mesh(this.w.draftMaterial);
    this.w.depotOpen.name = 'depot-open';
    this.w.depotOpen.renderOrder = 9;
    this.w.root.add(this.w.depotOpen);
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
        (x, y) => naturalGround(this.w.city, x, y) + 0.5,
        colour,
      );
    }
    this.w.depotGhost = out.mesh(this.w.draftMaterial);
    this.w.depotGhost.name = 'depot-ghost';
    this.w.depotGhost.renderOrder = 10;
    this.w.root.add(this.w.depotGhost);
  }
}
