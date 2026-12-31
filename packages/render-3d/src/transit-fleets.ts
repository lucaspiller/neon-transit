import type { MeshData } from '@neon-transit/assets';
import {
  busHazards,
  busModel,
  toGeometry,
  tramCarModel,
  tramHazards,
  tramJoint,
} from '@neon-transit/assets';
import type { BufferGeometry } from 'three/webgpu';
import { InstancedBufferAttribute, InstancedMesh } from 'three/webgpu';
import { carLightGeometry } from './carlight.ts';
import { measuredPitch } from './grade.ts';
import { STREET_LIFT } from './streets.ts';
import { DoorSet } from './vehicle-doors.ts';
import type { Fleet } from './transit-parts.ts';
import {
  BUS_LENGTH,
  NO_LINE,
  SNAP_DISTANCE,
  TRAM_CARS,
  TRAM_CAR_LENGTH,
  TRAM_JOINT_LENGTH,
  TRAM_KEY,
  TRAM_KINDS,
  TRAM_PER_KIND,
} from './transit-parts.ts';
import { angleTo, dropFleet, lerp } from './transit-draw.ts';
import type { TransitFrame, TransitLayer } from './transit.ts';

/** The buses and tram cars: their meshes, hazards and where each one is this frame. */
export class Fleets {
  private readonly w: TransitLayer;

  constructor(w: TransitLayer) {
    this.w = w;
  }

  clearFleets(): void {
    for (const fleet of this.w.fleets.values()) {
      dropFleet(fleet);
    }
    this.w.fleets.clear();
  }

  /** The bus model in each line's livery, with room for its buses. */
  fleetFor(line: number, colour: number, needed: number): Fleet | undefined {
    const existing = this.w.fleets.get(line);
    if (existing !== undefined && existing.capacity >= needed) {
      return existing;
    }
    if (existing !== undefined) {
      dropFleet(existing);
    }
    const capacity = Math.max(8, Math.ceil(needed * 1.5));
    const model = busModel({ seed: 11, lineColor: colour, length: BUS_LENGTH, doors: 2 });
    const build = model.body;
    const meshes: InstancedMesh[] = [];
    for (const [name, mesh] of build.parts) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const instanced = new InstancedMesh(
        toGeometry(mesh),
        this.w.materials[name].material,
        capacity,
      );
      const first = meshes[0];
      // Static usage: a DynamicDrawUsage buffer is uploaded again in every pass
      // that draws it, and the car light pass draws buses too.
      if (first !== undefined) {
        // The parts of a bus move together: one matrix buffer for all its meshes.
        instanced.instanceMatrix = first.instanceMatrix;
      }
      instanced.count = 0;
      instanced.frustumCulled = false;
      instanced.name = `bus-${String(line)}-${name}`;
      meshes.push(instanced);
      this.w.root.add(instanced);
    }
    const bodies = [meshes.map((m) => m.geometry)];
    const first = meshes[0];
    const hazards: InstancedBufferAttribute[] = [];
    if (first !== undefined) {
      meshes.push(this.w.shadowFor(build, first.instanceMatrix, capacity));
      const lamps = this.hazardsFor(busHazards(BUS_LENGTH), first, capacity);
      lamps.name = `bus-${String(line)}-hazard`;
      meshes.push(lamps);
      hazards.push(lamps.geometry.getAttribute('hazard') as InstancedBufferAttribute);
    }
    if (this.w.carLights !== undefined && first !== undefined) {
      // Headlights and taillights on the road, moving with the bus.
      const splats = new InstancedMesh(
        carLightGeometry(BUS_LENGTH),
        this.w.carLights.material,
        capacity,
      );
      splats.instanceMatrix = first.instanceMatrix;
      splats.count = 0;
      splats.frustumCulled = false;
      splats.name = `bus-${String(line)}-light`;
      meshes.push(splats);
      this.w.lights.add(splats);
    }
    const doors = new DoorSet(
      model,
      capacity,
      this.w.materials,
      this.w.root,
      `bus-${String(line)}`,
      this.w.carLights,
      this.w.lights,
    );
    const fleet = { meshes, capacity, hazards, doors: [doors], bodies };
    this.w.fleets.set(line, fleet);
    return fleet;
  }

  /** The tram cars in a line's livery, a set of meshes per kind of car, with room for `needed` trams. */
  tramFleetFor(line: number, colour: number, needed: number): Fleet | undefined {
    const key = TRAM_KEY + line;
    const existing = this.w.fleets.get(key);
    if (existing !== undefined && existing.capacity >= needed) {
      return existing;
    }
    if (existing !== undefined) {
      dropFleet(existing);
    }
    const capacity = Math.max(4, Math.ceil(needed * 1.5));
    const hazards: InstancedBufferAttribute[] = [];
    const doors: DoorSet[] = [];
    const bodies: BufferGeometry[][] = [];
    const cars = TRAM_KINDS.map((end, kind) => {
      const count = capacity * (TRAM_PER_KIND[kind] ?? 1);
      const model =
        end === 'joint'
          ? undefined
          : tramCarModel({ seed: 7, lineColor: colour, end, length: TRAM_CAR_LENGTH });
      const build = model?.body ?? tramJoint({ length: TRAM_JOINT_LENGTH });
      if (model !== undefined) {
        doors.push(
          new DoorSet(
            model,
            count,
            this.w.materials,
            this.w.root,
            `tram-${String(line)}-${end}`,
            this.w.carLights,
            this.w.lights,
          ),
        );
      }
      const meshes: InstancedMesh[] = [];
      const body: BufferGeometry[] = [];
      bodies.push(body);
      for (const [name, mesh] of build.parts) {
        if (mesh.vertexCount === 0) {
          continue;
        }
        const instanced = new InstancedMesh(
          toGeometry(mesh),
          this.w.materials[name].material,
          count,
        );
        body.push(instanced.geometry);
        const first = meshes[0];
        if (first !== undefined) {
          instanced.instanceMatrix = first.instanceMatrix;
        }
        instanced.count = 0;
        instanced.frustumCulled = false;
        instanced.name = `tram-${String(line)}-${end}-${name}`;
        meshes.push(instanced);
        this.w.root.add(instanced);
      }
      const first = meshes[0];
      if (first !== undefined && end !== 'joint') {
        meshes.push(this.w.shadowFor(build, first.instanceMatrix, count));
      }
      if (first !== undefined && (end === 'front' || end === 'rear')) {
        const lamps = this.hazardsFor(tramHazards(TRAM_CAR_LENGTH, end), first, count);
        lamps.name = `tram-${String(line)}-${end}-hazard`;
        meshes.push(lamps);
        hazards.push(lamps.geometry.getAttribute('hazard') as InstancedBufferAttribute);
      }
      if (
        this.w.carLights !== undefined &&
        first !== undefined &&
        (end === 'front' || end === 'rear')
      ) {
        const splats = new InstancedMesh(
          carLightGeometry(TRAM_CAR_LENGTH),
          this.w.carLights.material,
          count,
        );
        splats.instanceMatrix = first.instanceMatrix;
        splats.count = 0;
        splats.frustumCulled = false;
        splats.name = `tram-${String(line)}-${end}-light`;
        meshes.push(splats);
        this.w.lights.add(splats);
      }
      return meshes;
    });
    const fleet: Fleet = { meshes: cars.flat(), capacity, cars, hazards, doors, bodies };
    this.w.fleets.set(key, fleet);
    return fleet;
  }

  /** A fleet's hazard lamps, moving with `first` (sharing its matrices), each instance lit by its `hazard`. */
  hazardsFor(lamps: MeshData, first: InstancedMesh, capacity: number): InstancedMesh {
    const geometry = toGeometry(lamps);
    geometry.setAttribute('hazard', new InstancedBufferAttribute(new Float32Array(capacity), 1));
    const mesh = new InstancedMesh(geometry, this.w.hazardMaterial, capacity);
    mesh.instanceMatrix = first.instanceMatrix;
    mesh.count = 0;
    mesh.frustumCulled = false;
    this.w.root.add(mesh);
    return mesh;
  }

  setBuses(frame: TransitFrame, now: number): void {
    if (this.w.frameNumber > 0) {
      const gap = Math.min(Math.max(now - this.w.frameTime, 8), 1000);
      this.w.frameGap += (gap - this.w.frameGap) * 0.3;
    }
    const alpha = Math.min(1, Math.max(0, (now - this.w.frameTime) / this.w.frameGap));
    this.w.frameTime = now;
    this.w.frameNumber++;
    const stamp = this.w.frameNumber;

    const perLine = new Map<number, number>();
    const tram = (i: number): boolean => frame.busTram?.[i] === 1 && frame.tramCars !== undefined;
    for (let i = 0; i < frame.busCount; i++) {
      const line = frame.busLine[i] ?? -1;
      const key = tram(i) ? TRAM_KEY + line : line;
      perLine.set(key, (perLine.get(key) ?? 0) + 1);
    }
    const colours = new Map(frame.transit.lines.map((l) => [l.id, l.colour]));
    colours.set(-1, NO_LINE);
    for (const [key, count] of perLine) {
      if (key >= TRAM_KEY - 1) {
        const line = key - TRAM_KEY;
        this.tramFleetFor(line, colours.get(line) ?? 0xffffff, count);
      } else {
        this.fleetFor(key, colours.get(key) ?? 0xffffff, count);
      }
    }
    for (const line of [...this.w.fleets.keys()]) {
      const own = line >= TRAM_KEY - 1 ? line - TRAM_KEY : line;
      if (!perLine.has(line) || !colours.has(own)) {
        const fleet = this.w.fleets.get(line);
        if (fleet !== undefined) {
          dropFleet(fleet);
        }
        this.w.fleets.delete(line);
      }
    }

    for (let i = 0; i < frame.busCount; i++) {
      const id = frame.busId[i] ?? i;
      const x = frame.busX[i] ?? 0;
      const y = frame.busY[i] ?? 0;
      const z = (frame.busZ[i] ?? 0) + STREET_LIFT;
      const h = frame.busHeading[i] ?? 0;
      const line = frame.busLine[i] ?? -1;
      const hazard = frame.busDwelling?.[i] === 1;
      const cars = tram(i)
        ? frame.tramCars?.slice(4 * TRAM_CARS * i, 4 * TRAM_CARS * (i + 1))
        : undefined;
      if (cars !== undefined) {
        for (let c = 0; c < TRAM_CARS; c++) {
          cars[4 * c + 2] = (cars[4 * c + 2] ?? 0) + STREET_LIFT;
        }
      }
      const g = this.w.glides.get(id);
      if (
        g?.seen === stamp - 1 &&
        g.line === line &&
        (g.ct !== undefined) === (cars !== undefined) &&
        Math.hypot(x - g.tx, y - g.ty) < SNAP_DISTANCE
      ) {
        if (g.ct !== undefined && cars !== undefined) {
          const from = g.cf ?? g.ct;
          const now = new Float32Array(from.length);
          for (let o = 0; o < now.length; o += 4) {
            now[o] = lerp(from[o] ?? 0, g.ct[o] ?? 0, alpha);
            now[o + 1] = lerp(from[o + 1] ?? 0, g.ct[o + 1] ?? 0, alpha);
            now[o + 2] = lerp(from[o + 2] ?? 0, g.ct[o + 2] ?? 0, alpha);
            now[o + 3] = (from[o + 3] ?? 0) + angleTo(from[o + 3] ?? 0, g.ct[o + 3] ?? 0) * alpha;
          }
          g.cf = now;
          g.ct = cars;
        }
        // Carry on from where it's drawn now.
        g.fx = lerp(g.fx, g.tx, alpha);
        g.fy = lerp(g.fy, g.ty, alpha);
        g.fz = lerp(g.fz, g.tz, alpha);
        g.fh += angleTo(g.fh, g.th) * alpha;
        g.fp = lerp(g.fp, g.tp, alpha);
        // A bus standing at a stop keeps facing the way it was.
        const moved = Math.hypot(x - g.tx, y - g.ty) > 0.05;
        Object.assign(g, { tx: x, ty: y, tz: z, th: moved ? h : g.th, seen: stamp, hazard });
        const pitch = measuredPitch(x - g.gx, y - g.gy, z - g.gz, g.th);
        if (pitch !== undefined) {
          g.tp = Number.isNaN(pitch) ? g.tp : pitch;
          Object.assign(g, { gx: x, gy: y, gz: z });
        }
      } else {
        this.w.glides.set(id, {
          fx: x,
          fy: y,
          fz: z,
          fh: h,
          tx: x,
          ty: y,
          tz: z,
          th: h,
          fp: 0,
          tp: 0,
          gx: x,
          gy: y,
          gz: z,
          line,
          seen: stamp,
          hazard,
          ...(cars !== undefined && { cf: cars, ct: cars }),
          open: hazard ? 1 : 0,
        });
      }
    }
    for (const [id, g] of this.w.glides) {
      if (g.seen !== stamp) {
        this.w.glides.delete(id);
      }
    }
    this.w.update(now);
  }
}
