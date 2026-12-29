import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { car, shapes, srgb, toGeometry } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, WATER_SURFACE, StreetIndex } from '@neon-transit/core';
import type { BufferGeometry, InstancedBufferAttribute } from 'three/webgpu';
import { DynamicDrawUsage, Group, InstancedMesh } from 'three/webgpu';
import type { CarLights } from './carlight.ts';
import { carLightGeometry } from './carlight.ts';
import { STREET_LIFT, surfaceAt } from './streets.ts';

/** What an agent is; the same values as the sim's AgentKind. */
export const AgentKind = { walker: 1, car: 2, stuckCar: 3, waiting: 4 } as const;

/**
 * One sim output's moving agents, as flat arrays in city space. Only x, y
 * and kind are required; the rest make the view better when the sim has
 * them, and are worked out here when it doesn't.
 */
export interface AgentFrame {
  readonly count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** An AgentKind per agent. */
  readonly kind: Uint8Array;
  /** Stable per agent across frames, so it glides between outputs. Defaults to the index. */
  readonly id?: Int32Array | undefined;
  /**
   * Height of the street surface (or ground) under the agent, metres; the
   * layer lifts it onto the drawn street. Looked up here when missing.
   */
  readonly z?: Float32Array | undefined;
  /**
   * Radians, 0 facing east. Only read while the agent moves: the sim sends 0
   * for someone waiting, who keeps the way they last faced. Defaults to the
   * direction of travel.
   */
  readonly heading?: Float32Array | undefined;
}

export interface AgentStats {
  readonly cars: number;
  readonly walkers: number;
  /** Agents the layer had no room for. */
  readonly dropped: number;
}

/** Car models: each agent keeps one, by id, so it doesn't change colour. */
const CAR_VARIANTS = 6;
/** Further than this between outputs is a jump (a car out of a garage), not a drive. */
const SNAP_DISTANCE = 40;
/** Sine of the smallest heading change, about 6 degrees, that bends a glide. */
const MIN_BEND = 0.1;
/** Look the street surface up again after moving this far, metres. */
const SURFACE_REFRESH = 8;
/** How far an agent can be from a street's centre line and still be on it. */
const ON_STREET = 7;

/**
 * Every moving car and walker as instanced meshes, a dozen draws in all.
 * The sim posts positions a few times a second at most per agent step;
 * the layer glides each agent from where it was drawn to its new position
 * over the time between outputs, so motion is smooth at any frame rate and
 * any game speed. `root` is in city space (z up): add it under the city
 * scene's root.
 */
export class AgentLayer {
  readonly root = new Group();
  /** Every car's light splats, city space, drawn into the car light map (see carlight.ts). */
  readonly lights = new Group();
  private readonly city: City;
  private readonly streets: StreetIndex;
  private readonly carMeshes: InstancedMesh[][] = [];
  private readonly carMatrices: InstancedBufferAttribute[] = [];
  private readonly walkerMesh: InstancedMesh;
  private readonly perVariant: number;
  private readonly walkerCapacity: number;
  private readonly owned: BufferGeometry[] = [];

  // Per agent id: where it was drawn from and is going to.
  private fromX = new Float32Array(0);
  private fromY = new Float32Array(0);
  private fromZ = new Float32Array(0);
  private fromH = new Float32Array(0);
  private toX = new Float32Array(0);
  private toY = new Float32Array(0);
  private toZ = new Float32Array(0);
  private toH = new Float32Array(0);
  /** Corner of a turning glide's curve; NaN for a straight glide. */
  private bendX = new Float32Array(0);
  private bendY = new Float32Array(0);
  private kindOf = new Uint8Array(0);
  private seenAt = new Uint32Array(0);
  private surfaceX = new Float32Array(0);
  private surfaceY = new Float32Array(0);
  private surfaceZ = new Float32Array(0);

  private active = new Int32Array(0);
  private activeCount = 0;
  private frameNumber = 0;
  private frameTime = 0;
  private frameGap = 100;
  private counts: AgentStats = { cars: 0, walkers: 0, dropped: 0 };

  constructor(
    city: City,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    capacity = 30_000,
    carLights?: CarLights,
  ) {
    this.city = city;
    this.streets = new StreetIndex(city);
    this.root.name = 'agents';
    // Ids spread evenly over the variants; leave room for an uneven spread.
    this.perVariant = Math.ceil((capacity / CAR_VARIANTS) * 1.5) + 64;
    this.walkerCapacity = capacity;

    for (let v = 0; v < CAR_VARIANTS; v++) {
      const build = car(v + 1);
      const meshes: InstancedMesh[] = [];
      let shared: InstancedBufferAttribute | undefined;
      for (const [name, mesh] of build.parts) {
        if (mesh.vertexCount === 0) {
          continue;
        }
        const geometry = toGeometry(mesh);
        this.owned.push(geometry);
        const instanced = new InstancedMesh(geometry, materials[name].material, this.perVariant);
        if (shared === undefined) {
          // Static usage on purpose: three re-uploads a DynamicDrawUsage buffer
          // whole in every pass that draws it, and the car light pass draws these
          // too. needsUpdate and the update range upload it once a frame.
          shared = instanced.instanceMatrix;
        } else {
          // Every part of a car moves together: one matrix buffer for all its meshes.
          instanced.instanceMatrix = shared;
        }
        instanced.count = 0;
        instanced.frustumCulled = false;
        instanced.name = `car-${String(v)}-${name}`;
        meshes.push(instanced);
        this.root.add(instanced);
      }
      if (shared !== undefined && carLights !== undefined) {
        const geometry = carLightGeometry(lengthOf(build.parts.values()));
        this.owned.push(geometry);
        const splats = new InstancedMesh(geometry, carLights.material, this.perVariant);
        splats.instanceMatrix = shared;
        splats.count = 0;
        splats.frustumCulled = false;
        splats.name = `car-${String(v)}-light`;
        meshes.push(splats);
        this.lights.add(splats);
      }
      if (shared !== undefined) {
        this.carMeshes.push(meshes);
        this.carMatrices.push(shared);
      }
    }

    const body = toGeometry(shapes.box(0.5, 0.4, 1.75, { color: srgb(0x6a6e78) }));
    this.owned.push(body);
    this.walkerMesh = new InstancedMesh(body, materials.paint.material, capacity);
    this.walkerMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.walkerMesh.count = 0;
    this.walkerMesh.frustumCulled = false;
    this.walkerMesh.name = 'walkers';
    this.root.add(this.walkerMesh);
    carLights?.add(this.lights);
  }

  get stats(): AgentStats {
    return this.counts;
  }

  /** Takes a new sim output, `now` in milliseconds (performance.now()). */
  setFrame(frame: AgentFrame, now: number): void {
    // Glide over the time outputs actually arrive apart, smoothed against jitter.
    if (this.frameNumber > 0) {
      const gap = Math.min(Math.max(now - this.frameTime, 8), 1000);
      this.frameGap += (gap - this.frameGap) * 0.3;
    }
    const alpha = this.alpha(now);
    this.frameTime = now;
    this.frameNumber++;
    const stamp = this.frameNumber;
    if (this.active.length < frame.count) {
      this.active = new Int32Array(Math.ceil(frame.count * 1.5));
    }
    this.activeCount = 0;

    for (let i = 0; i < frame.count; i++) {
      const id = frame.id?.[i] ?? i;
      if (id < 0) {
        continue;
      }
      this.reserve(id);
      const x = frame.x[i] ?? 0;
      const y = frame.y[i] ?? 0;
      const given = frame.z?.[i];
      const z = given === undefined ? this.surface(id, x, y) : given + STREET_LIFT;
      const kind = frame.kind[i] ?? AgentKind.walker;
      const continuing =
        this.seenAt[id] === stamp - 1 &&
        isCar(this.kindOf[id] ?? 0) === isCar(kind) &&
        Math.hypot(x - (this.toX[id] ?? 0), y - (this.toY[id] ?? 0)) < SNAP_DISTANCE;
      if (continuing) {
        // Start the next glide from where it's drawn now.
        const at = this.at(id, alpha);
        this.fromX[id] = at.x;
        this.fromY[id] = at.y;
        this.fromZ[id] = lerp(this.fromZ[id] ?? 0, this.toZ[id] ?? 0, alpha);
        this.fromH[id] = at.h;
      } else {
        this.fromX[id] = x;
        this.fromY[id] = y;
        this.fromZ[id] = z;
      }
      const dx = x - (this.toX[id] ?? 0);
      const dy = y - (this.toY[id] ?? 0);
      const moved = continuing && dx * dx + dy * dy > 0.01;
      const heading = moved
        ? (frame.heading?.[i] ?? Math.atan2(dy, dx))
        : continuing
          ? (this.toH[id] ?? 0)
          : (frame.heading?.[i] ?? this.streetHeading(x, y));
      if (!continuing) {
        this.fromH[id] = heading;
      }
      this.toX[id] = x;
      this.toY[id] = y;
      this.toZ[id] = z;
      this.toH[id] = heading;
      this.bend(id, isCar(kind) && moved);
      this.kindOf[id] = kind;
      this.seenAt[id] = stamp;
      this.active[this.activeCount++] = id;
    }
  }

  /** Moves every instance to where it is at `now`. Call once per rendered frame. */
  update(now: number): void {
    const alpha = this.alpha(now);
    const carCounts = new Array<number>(this.carMatrices.length).fill(0);
    const walkerArray = this.walkerMesh.instanceMatrix.array;
    let walkers = 0;
    let dropped = 0;
    for (let k = 0; k < this.activeCount; k++) {
      const id = this.active[k] ?? 0;
      const { x, y, h } = this.at(id, alpha);
      const z = lerp(this.fromZ[id] ?? 0, this.toZ[id] ?? 0, alpha);
      if (isCar(this.kindOf[id] ?? 0)) {
        const v = id % this.carMatrices.length;
        const n = carCounts[v] ?? 0;
        const matrices = this.carMatrices[v];
        if (matrices === undefined || n >= this.perVariant) {
          dropped++;
          continue;
        }
        writeMatrix(matrices.array, n, x, y, z, Math.cos(h), Math.sin(h));
        carCounts[v] = n + 1;
      } else {
        if (walkers >= this.walkerCapacity) {
          dropped++;
          continue;
        }
        writeMatrix(walkerArray, walkers, x, y, z, 1, 0);
        walkers++;
      }
    }
    let cars = 0;
    this.carMeshes.forEach((meshes, v) => {
      const n = carCounts[v] ?? 0;
      cars += n;
      for (const mesh of meshes) {
        mesh.count = n;
      }
      const matrices = this.carMatrices[v];
      if (matrices !== undefined && n > 0) {
        matrices.clearUpdateRanges();
        matrices.addUpdateRange(0, n * 16);
        matrices.needsUpdate = true;
      }
    });
    this.walkerMesh.count = walkers;
    if (walkers > 0) {
      const matrices = this.walkerMesh.instanceMatrix;
      matrices.clearUpdateRanges();
      matrices.addUpdateRange(0, walkers * 16);
      matrices.needsUpdate = true;
    }
    this.counts = { cars, walkers, dropped };
  }

  dispose(): void {
    for (const geometry of this.owned) {
      geometry.dispose();
    }
    this.root.removeFromParent();
    this.lights.removeFromParent();
  }

  /**
   * A car that turns between outputs follows a curve instead of cutting the
   * corner: a quadratic from where it's drawn, bending at the point where its
   * old heading and its new one cross. Straight on, or when the two headings
   * don't meet ahead of it, it glides straight.
   */
  private bend(id: number, turning: boolean): void {
    this.bendX[id] = Number.NaN;
    if (!turning) {
      return;
    }
    const a = this.fromH[id] ?? 0;
    const b = this.toH[id] ?? 0;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    const wx = Math.cos(b);
    const wy = Math.sin(b);
    const cross = ux * wy - uy * wx;
    if (Math.abs(cross) < MIN_BEND) {
      return;
    }
    const dx = (this.toX[id] ?? 0) - (this.fromX[id] ?? 0);
    const dy = (this.toY[id] ?? 0) - (this.fromY[id] ?? 0);
    const chord = Math.hypot(dx, dy);
    const ahead = (dx * wy - dy * wx) / cross;
    const behind = (ux * dy - uy * dx) / cross;
    if (ahead <= 0 || behind <= 0 || ahead > chord * 1.5 || behind > chord * 1.5) {
      return;
    }
    this.bendX[id] = (this.fromX[id] ?? 0) + ux * ahead;
    this.bendY[id] = (this.fromY[id] ?? 0) + uy * ahead;
  }

  /** Where an agent is drawn, `alpha` along its glide, and the way it faces. */
  private at(id: number, alpha: number): { x: number; y: number; h: number } {
    const x0 = this.fromX[id] ?? 0;
    const y0 = this.fromY[id] ?? 0;
    const x2 = this.toX[id] ?? 0;
    const y2 = this.toY[id] ?? 0;
    const x1 = this.bendX[id] ?? Number.NaN;
    if (Number.isNaN(x1)) {
      return {
        x: lerp(x0, x2, alpha),
        y: lerp(y0, y2, alpha),
        h: lerpAngle(this.fromH[id] ?? 0, this.toH[id] ?? 0, alpha),
      };
    }
    const y1 = this.bendY[id] ?? 0;
    const s = 1 - alpha;
    const tx = s * (x1 - x0) + alpha * (x2 - x1);
    const ty = s * (y1 - y0) + alpha * (y2 - y1);
    return {
      x: s * s * x0 + 2 * s * alpha * x1 + alpha * alpha * x2,
      y: s * s * y0 + 2 * s * alpha * y1 + alpha * alpha * y2,
      h: Math.atan2(ty, tx),
    };
  }

  private alpha(now: number): number {
    return Math.min(Math.max((now - this.frameTime) / this.frameGap, 0), 1);
  }

  /** The street surface (or ground) under an agent, looked up again only when it has moved. */
  private surface(id: number, x: number, y: number): number {
    const sx = this.surfaceX[id] ?? 0;
    const sy = this.surfaceY[id] ?? 0;
    if (this.seenAt[id] !== 0 && Math.hypot(x - sx, y - sy) < SURFACE_REFRESH) {
      return this.surfaceZ[id] ?? 0;
    }
    const hit = this.streets.nearest(x, y, ON_STREET);
    const z =
      hit === undefined
        ? Math.max(heightAt(this.city, x, y), WATER_SURFACE)
        : surfaceAt(this.city, hit.edge, hit.t, x, y) + STREET_LIFT;
    this.surfaceX[id] = x;
    this.surfaceY[id] = y;
    this.surfaceZ[id] = z;
    return z;
  }

  /**
   * For an agent seen for the first time: along the nearest street, the
   * way traffic on that side of it drives (on the right).
   */
  private streetHeading(x: number, y: number): number {
    const hit = this.streets.nearest(x, y, ON_STREET);
    if (hit === undefined) {
      return 0;
    }
    const { nodes, edges } = this.city;
    const a = edges.from[hit.edge] ?? 0;
    const b = edges.to[hit.edge] ?? 0;
    const dx = (nodes.x[b] ?? 0) - (nodes.x[a] ?? 0);
    const dy = (nodes.y[b] ?? 0) - (nodes.y[a] ?? 0);
    // Right of the centre line going from → to means driving from → to.
    const right = (x - hit.x) * dy - (y - hit.y) * dx > 0;
    return Math.atan2(right ? dy : -dy, right ? dx : -dx);
  }

  private reserve(id: number): void {
    if (id < this.toX.length) {
      return;
    }
    const size = Math.max(1024, Math.ceil((id + 1) * 1.5));
    const f32 = (old: Float32Array): Float32Array<ArrayBuffer> => {
      const next = new Float32Array(size);
      next.set(old);
      return next;
    };
    this.fromX = f32(this.fromX);
    this.fromY = f32(this.fromY);
    this.fromZ = f32(this.fromZ);
    this.fromH = f32(this.fromH);
    this.toX = f32(this.toX);
    this.toY = f32(this.toY);
    this.toZ = f32(this.toZ);
    this.toH = f32(this.toH);
    this.bendX = f32(this.bendX);
    this.bendY = f32(this.bendY);
    this.surfaceX = f32(this.surfaceX);
    this.surfaceY = f32(this.surfaceY);
    this.surfaceZ = f32(this.surfaceZ);
    const kinds = new Uint8Array(size);
    kinds.set(this.kindOf);
    this.kindOf = kinds;
    const seen = new Uint32Array(size);
    seen.set(this.seenAt);
    this.seenAt = seen;
  }
}

/** Bumper to bumper along x, for a model facing +x centred on the origin. */
function lengthOf(parts: Iterable<{ readonly positions: ArrayLike<number> }>): number {
  let front = 0;
  let back = 0;
  for (const part of parts) {
    for (let i = 0; i < part.positions.length; i += 3) {
      const x = part.positions[i] ?? 0;
      front = Math.max(front, x);
      back = Math.min(back, x);
    }
  }
  return front - back;
}

function isCar(kind: number): boolean {
  return kind === AgentKind.car || kind === AgentKind.stuckCar;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The short way round. */
function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
  return a + d * t;
}

/** A turn about z by (cos, sin), then a move: column-major, as Three stores it. */
function writeMatrix(
  out: Float32Array | ArrayLike<number>,
  index: number,
  x: number,
  y: number,
  z: number,
  c: number,
  s: number,
): void {
  const m = out as Float32Array;
  const o = index * 16;
  m[o] = c;
  m[o + 1] = s;
  m[o + 2] = 0;
  m[o + 3] = 0;
  m[o + 4] = -s;
  m[o + 5] = c;
  m[o + 6] = 0;
  m[o + 7] = 0;
  m[o + 8] = 0;
  m[o + 9] = 0;
  m[o + 10] = 1;
  m[o + 11] = 0;
  m[o + 12] = x;
  m[o + 13] = y;
  m[o + 14] = z;
  m[o + 15] = 1;
}
