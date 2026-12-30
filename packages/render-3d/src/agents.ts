import type { AssetMaterial, CarDetail, CarType, MaterialName, Vec3 } from '@neon-transit/assets';
import {
  boundsOf,
  CAR_DETAILS,
  CarLamp,
  carModel,
  carModelPaints,
  findGenerator,
  nightPaint,
  Random,
  shapes,
  srgb,
  toGeometry,
} from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, WATER_SURFACE, StreetIndex } from '@neon-transit/core';
import type { Node } from 'three/webgpu';
import {
  BufferAttribute,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
} from 'three/webgpu';
import {
  attribute,
  float,
  fract,
  max,
  min,
  mix,
  positionGeometry,
  positionLocal,
  sin,
  step,
  time,
  uniform,
  vec3,
} from 'three/tsl';
import type { CarLights } from './carlight.ts';
import { carLightGeometry } from './carlight.ts';
import type { MovingHighlights } from './wet.ts';
import { STREET_LIFT, surfaceAt } from './streets.ts';
import { blob, shadowMesh, VEHICLE_SHADOW_LIFT } from './shadows.ts';
import { vehicleShadowShape } from './vehicle-shadow.ts';
import { carLit } from './surfaces.ts';
import type { PersonDetail } from './person.ts';
import { MODEL_HEIGHT, NECK, personLooks, walkerModel } from './person.ts';

/** What an agent is; the same values as the sim's AgentKind. */
export const AgentKind = { walker: 1, car: 2, stuckCar: 3, waiting: 4, parkedCar: 5 } as const;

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
  /**
   * Cars' lights from the sim: bit 0 brake lights, bit 1 indicating left,
   * bit 2 right. Without it they're guessed from how the car moves.
   */
  readonly signal?: Uint8Array | undefined;
  /** Per car: picks its model and colour, so a car looks the same parked and driven. Defaults to the id. */
  readonly look?: Int32Array | undefined;
}

export interface AgentStats {
  readonly cars: number;
  /** Cars drawn at each of CAR_DETAILS, most detailed first. */
  readonly carsByDetail: readonly number[];
  readonly walkers: number;
  /** Agents the layer had no room for. */
  readonly dropped: number;
}

/**
 * Car models: each agent keeps one by id, so it doesn't change shape. A
 * body type can appear more than once with a different seed (length,
 * lamps). About 1 car in 12 is a taxi.
 */
const CAR_MODELS: readonly CarType[] = [
  'hatch',
  'saloon',
  'pod',
  'hatch',
  'estate',
  'saloon',
  'taxi',
  'hatch',
  'van',
  'pod',
  'estate',
  'saloon',
];
/**
 * Metres from the camera at which each of CAR_DETAILS takes over (the car
 * generator's detailFrom, judged in the asset viewer's real-distance grid).
 */
const DETAIL_FROM: readonly number[] = findGenerator('car')?.detailFrom ?? [0];
/** A car switches level only this far past the line, so one on it doesn't flicker. */
const DETAIL_SLACK = 0.06;
/** The level drawn when there's no camera to measure from. */
const DEFAULT_DETAIL = Math.max(0, CAR_DETAILS.indexOf('standard'));
/** Debug paint per detail level: green high, cyan standard, yellow low, magenta lowest. */
const DETAIL_TINT: readonly Vec3[] = [
  [0.1, 1, 0.1],
  [0.1, 0.8, 1],
  [1, 0.9, 0.1],
  [1, 0.1, 0.9],
];
/** Slower than this, metres a second, and the brake lights are on. */
const BRAKE_SPEED = 1.5;
/** Brake lights over tail lights. */
const BRAKE_GAIN = 1.8;
/** A lit indicator over an unlit one (the asset's off level). */
const INDICATOR_GAIN = 20;
/** A lit reversing light over an unlit one. */
const REVERSE_GAIN = 25;
/** Indicator flashes a second. */
const BLINK_HZ = 1.4;
/** Further than this between outputs is a jump (a car out of a garage), not a drive. */
const SNAP_DISTANCE = 40;
/** Sine of the smallest heading change, about 6 degrees, that bends a glide. */
const MIN_BEND = 0.1;
/** Look the street surface up again after moving this far, metres. */
const SURFACE_REFRESH = 8;
/** How far an agent can be from a street's centre line and still be on it. */
const ON_STREET = 7;
/** The car whose contact shadow (see vehicle-shadow.ts) every car's is scaled from. */
const SHADOW_CAR: CarType = 'saloon';
/** A walker's footprint across, its blob's reach past it, and its lift. */
const WALKER_FOOT = 0.45;
const WALKER_SHADOW_SPREAD = 0.35;
const WALKER_SHADOW_LIFT = 0.04;
/** Walker detail levels, most detailed first, and the metres from the camera each takes over. */
const WALKER_DETAILS: readonly PersonDetail[] = ['near', 'far'];
const WALKER_DETAIL_FROM: readonly number[] = [0, 90];
/** Debug paint per walker level, as DETAIL_TINT: green near, yellow far. */
const WALKER_TINT: readonly Vec3[] = [
  [0.1, 1, 0.1],
  [1, 0.9, 0.1],
];

/** Walkers at one detail level. */
interface WalkerBatch {
  readonly mesh: InstancedMesh;
  /** Coat colour and stretch (height over MODEL_HEIGHT) per walker. */
  readonly looks: InstancedBufferAttribute;
}

/** One car model at one detail level: its meshes and the per-car buffers they share. */
interface CarBatch {
  readonly meshes: InstancedMesh[];
  /** The lamps and their light splats: drawn for the first cars only, as parked ones come last and are dark. */
  readonly lamps: InstancedMesh[];
  readonly matrices: InstancedBufferAttribute;
  /** Body colour per car (the paint mesh's carPaint attribute). */
  readonly colors: InstancedBufferAttribute;
  /** Brake (0 or 1), indicator (-1 right, 0, 1 left) and blink phase per car. */
  readonly signals: InstancedBufferAttribute;
}

/**
 * Every moving car and walker as instanced meshes: per car model, one set
 * per detail level, picked per car by its distance from the camera.
 * The sim posts positions a few times a second at most per agent step;
 * the layer glides each agent from where it was drawn to its new position
 * over the time between outputs, so motion is smooth at any frame rate and
 * any game speed. `root` is in city space (z up): add it under the city
 * scene's root.
 */
/** The marked agent's neon, and how brightly it glows (pulsing, like a lit building). */
const MARK_COLOUR = new Color(0x19e6ff);
const MARK_GLOW = 1.6;

/** The neon a marked car, walker, bus or tram glows, pulsing. */
export function markGlow(): Node<'vec3'> {
  const pulse = sin(time.mul(3)).mul(0.35).add(0.65);
  return vec3(MARK_COLOUR.r, MARK_COLOUR.g, MARK_COLOUR.b).mul(pulse.mul(MARK_GLOW));
}

export class AgentLayer {
  readonly root = new Group();
  /** Every car's light splats, city space, drawn into the car light map (see carlight.ts). */
  readonly lights = new Group();
  private readonly city: City;
  private readonly streets: StreetIndex;
  /** Per car model, per detail level. */
  private readonly carBatches: CarBatch[][] = [];
  private readonly carPalettes: (readonly Vec3[])[] = [];
  /** Per car model: its length over SHADOW_CAR's, to size its contact shadow. */
  private readonly carShadowScale: number[] = [];
  private readonly clock = uniform(0);
  /** 1 paints every car its detail level's colour (DETAIL_TINT), lit up. */
  private readonly tint = uniform(0);
  /** Per WALKER_DETAILS level. */
  private readonly walkerBatches: WalkerBatch[] = [];
  /** The marked walker, drawn on its own in neon. */
  private readonly markedWalker: Mesh;
  /** A citizen to draw in neon, walking or in their car; undefined for none. */
  marked: number | undefined;
  /** Every car's contact shadow, day and night; its own matrices, as cars are spread over many batches. */
  private readonly carShadows: InstancedMesh;
  /** Every walker's, likewise: walkers are spread over the detail levels. */
  private readonly walkerShadows: InstancedMesh;
  private dayOn = false;
  private readonly perVariant: number;
  private readonly walkerCapacity: number;
  private readonly owned: { dispose(): void }[] = [];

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
  /** Metres a second over the last output. */
  private speedOf = new Float32Array(0);
  /** 1 turning left, -1 right, 0 straight on. */
  private turnOf = new Int8Array(0);
  /** Per id: the sim's light bits + 1 (AgentFrame.signal), 0 when it sent none. */
  private signalOf = new Uint8Array(0);
  /** Per id: the car's look (AgentFrame.look). */
  private lookOf = new Int32Array(0);
  /** Index into CAR_DETAILS a car was last drawn at, or WALKER_DETAILS a walker. */
  private detailOf = new Uint8Array(0);
  /** Per id: a walker's coat colour and stretch, 4 floats, from personLooks by its id. */
  private personOf = new Float32Array(0);
  private seenAt = new Uint32Array(0);
  private surfaceX = new Float32Array(0);
  private surfaceY = new Float32Array(0);
  private surfaceZ = new Float32Array(0);

  private active = new Int32Array(0);
  private activeCount = 0;
  private frameNumber = 0;
  private frameTime = 0;
  private frameGap = 100;
  private counts: AgentStats = { cars: 0, carsByDetail: [], walkers: 0, dropped: 0 };
  /** Cars nearest the camera, whose lights the wet road reflects (see wet.ts). */
  private readonly highlights: MovingHighlights | undefined;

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
    this.perVariant = Math.ceil((capacity / CAR_MODELS.length) * 1.5) + 64;
    this.walkerCapacity = capacity;
    const glow = carGlow(this.clock);
    const paint = carPaint(materials.paint, carLights?.light, this.tint);

    const shadowCar = carModel(SHADOW_CAR, 'standard', 1);
    const shadowLength = boundsOf(shadowCar).max[0] - boundsOf(shadowCar).min[0];
    CAR_MODELS.forEach((type, v) => {
      const batches = CAR_DETAILS.flatMap((detail) => {
        const batch = this.carBatch(v, type, detail, materials, glow, paint, carLights);
        return batch === undefined ? [] : [batch];
      });
      if (batches.length === CAR_DETAILS.length) {
        this.carBatches.push(batches);
        this.carPalettes.push(carModelPaints(type));
        const { min, max } = boundsOf(carModel(type, 'lowest', v + 1));
        this.carShadowScale.push((max[0] - min[0]) / shadowLength);
      }
    });
    this.owned.push(glow, paint);

    WALKER_DETAILS.forEach((detail, level) => {
      this.walkerBatches.push(this.walkerBatch(detail, level, materials.paint, carLights?.light));
    });
    const body = toGeometry(shapes.box(0.5, 0.4, 1.75, { color: srgb(0x6a6e78) }));
    this.owned.push(body);
    const neon = new MeshBasicNodeMaterial();
    neon.colorNode = markGlow();
    this.owned.push(neon);
    this.markedWalker = new Mesh(body, neon);
    this.markedWalker.name = 'marked-walker';
    this.markedWalker.visible = false;
    this.markedWalker.frustumCulled = false;
    this.root.add(this.markedWalker);
    carLights?.add(this.lights);
    this.highlights = carLights?.highlights;

    const carBlob = vehicleShadowShape(shadowCar, VEHICLE_SHADOW_LIFT);
    const walkerBlob = blob(WALKER_FOOT, WALKER_FOOT, WALKER_SHADOW_SPREAD, WALKER_SHADOW_LIFT);
    for (const shape of [carBlob, walkerBlob]) {
      this.owned.push(shape.geometry, shape.material);
    }
    this.carShadows = shadowMesh(carBlob, undefined, capacity);
    this.carShadows.name = 'car-shadows';
    this.walkerShadows = shadowMesh(walkerBlob, undefined, capacity);
    this.walkerShadows.name = 'walker-shadows';
    for (const mesh of [this.carShadows, this.walkerShadows]) {
      this.root.add(mesh);
    }
  }

  /** Day: blob shadows under walkers. Cars keep their contact shadows day and night. */
  get day(): boolean {
    return this.dayOn;
  }

  set day(on: boolean) {
    this.dayOn = on;
    this.walkerShadows.visible = on && this.walkerShadows.count > 0;
  }

  /** Debug: paint every car its detail level's colour, to see where levels switch. */
  get detailTint(): boolean {
    return this.tint.value > 0;
  }

  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** Walkers at one detail level, the mesh added to the scene. */
  private walkerBatch(
    detail: PersonDetail,
    level: number,
    paint: AssetMaterial,
    cars: Node<'vec3'> | undefined,
  ): WalkerBatch {
    const model = walkerModel(detail);
    const geometry = toGeometry(model.mesh);
    const coat = new Float32Array(model.mesh.vertexCount);
    coat.fill(1, 0, model.coatVertices);
    geometry.setAttribute('personCoat', new BufferAttribute(coat, 1));
    const looks = new InstancedBufferAttribute(new Float32Array(this.walkerCapacity * 4), 4);
    looks.setUsage(DynamicDrawUsage);
    geometry.setAttribute('personLooks', looks);
    const material = personPaint(paint, cars, this.tint, WALKER_TINT[level] ?? [1, 1, 1]);
    this.owned.push(geometry, material);
    const mesh = new InstancedMesh(geometry, material, this.walkerCapacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.name = `walkers-${detail}`;
    this.root.add(mesh);
    return { mesh, looks };
  }

  /** One car model at one detail level, its meshes added to the scene. */
  private carBatch(
    v: number,
    type: CarType,
    detail: CarDetail,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    glow: MeshBasicNodeMaterial,
    paint: MeshStandardNodeMaterial,
    carLights: CarLights | undefined,
  ): CarBatch | undefined {
    // White paint: each car's colour comes from its instance colour.
    const build = carModel(type, detail, v + 1, [1, 1, 1]);
    const meshes: InstancedMesh[] = [];
    const lamps: InstancedMesh[] = [];
    let shared: InstancedBufferAttribute | undefined;
    // Paint, and w 1 for the marked car.
    const colors = new InstancedBufferAttribute(new Float32Array(this.perVariant * 4), 4);
    const signals = new InstancedBufferAttribute(new Float32Array(this.perVariant * 3), 3);
    for (const [name, mesh] of build.parts) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const geometry = toGeometry(mesh);
      this.owned.push(geometry);
      if (name === 'glow') {
        geometry.setAttribute('carSignal', signals);
      } else if (name === 'paint') {
        geometry.setAttribute('carPaint', colors);
      }
      const material = name === 'glow' ? glow : name === 'paint' ? paint : materials[name].material;
      const instanced = new InstancedMesh(geometry, material, this.perVariant);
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
      instanced.name = `car-${String(v)}-${detail}-${name}`;
      instanced.visible = false;
      (name === 'glow' ? lamps : meshes).push(instanced);
      this.root.add(instanced);
    }
    if (shared !== undefined && carLights !== undefined) {
      const geometry = carLightGeometry(lengthOf(build.parts.values()));
      this.owned.push(geometry);
      const splats = new InstancedMesh(geometry, carLights.material, this.perVariant);
      splats.instanceMatrix = shared;
      splats.count = 0;
      splats.frustumCulled = false;
      splats.name = `car-${String(v)}-${detail}-light`;
      splats.visible = false;
      lamps.push(splats);
      this.lights.add(splats);
    }
    return shared === undefined ? undefined : { meshes, lamps, matrices: shared, colors, signals };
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
    // Parked cars go at the back, so each batch draws them after the moving
    // cars and can leave their lamps dark by drawing fewer lamps.
    let parked = 0;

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
      // A car seen for the first time counts as moving, so it doesn't arrive braking.
      this.speedOf[id] = continuing ? Math.hypot(dx, dy) / (this.frameGap / 1000) : BRAKE_SPEED * 2;
      // Cars face the way the sim has them even when creeping (backing slowly into a space).
      const facing = isCar(kind) ? frame.heading?.[i] : undefined;
      const heading =
        facing ??
        (moved
          ? (frame.heading?.[i] ?? Math.atan2(dy, dx))
          : continuing
            ? (this.toH[id] ?? 0)
            : (frame.heading?.[i] ?? this.streetHeading(x, y)));
      if (!continuing) {
        this.fromH[id] = heading;
      }
      this.toX[id] = x;
      this.toY[id] = y;
      this.toZ[id] = z;
      this.toH[id] = heading;
      this.bend(id, isCar(kind) && moved);
      const signal = frame.signal?.[i];
      this.signalOf[id] = signal === undefined ? 0 : signal + 1;
      if (signal !== undefined) {
        this.turnOf[id] = (signal & 2) !== 0 ? 1 : (signal & 4) !== 0 ? -1 : 0;
      }
      this.kindOf[id] = kind;
      // A walker's look is its car's, shared by everyone without one, so
      // people are dressed by who they are. A stretch of 0: never dressed.
      if (!isCar(kind) && (!continuing || this.personOf[id * 4 + 3] === 0)) {
        this.dressWalker(id);
      }
      this.lookOf[id] = frame.look?.[i] ?? id;
      this.seenAt[id] = stamp;
      if (kind === AgentKind.parkedCar) {
        this.active[frame.count - 1 - parked++] = id;
      } else {
        this.active[this.activeCount++] = id;
      }
    }
    this.active.copyWithin(this.activeCount, frame.count - parked, frame.count);
    this.activeCount += parked;
  }

  /**
   * Moves every instance to where it is at `now`. Call once per rendered
   * frame. `eye` is the camera in city space (z up): each car is drawn at the
   * detail level for its distance from it, or at standard without one.
   */
  update(now: number, eye?: readonly [number, number, number]): void {
    const alpha = this.alpha(now);
    this.clock.value = now / 1000;
    const levels = CAR_DETAILS.length;
    const carCounts = new Array<number>(this.carBatches.length * levels).fill(0);
    // Per batch, the cars before the first parked one: the ones with lamps lit.
    const litCounts = new Array<number>(this.carBatches.length * levels).fill(0);
    const walkerCounts = new Array<number>(this.walkerBatches.length).fill(0);
    const shadowArray = this.carShadows.instanceMatrix.array;
    const shadowRoom = this.carShadows.instanceMatrix.count;
    const walkerShadowArray = this.walkerShadows.instanceMatrix.array;
    let shadows = 0;
    let walkers = 0;
    this.markedWalker.visible = false;
    let dropped = 0;
    const highlights = this.dayOn || eye === undefined ? undefined : this.highlights;
    highlights?.begin(eye ?? [0, 0, 0]);
    for (let k = 0; k < this.activeCount; k++) {
      const id = this.active[k] ?? 0;
      const { x, y, h } = this.at(id, alpha);
      const z = lerp(this.fromZ[id] ?? 0, this.toZ[id] ?? 0, alpha);
      const kind = this.kindOf[id] ?? 0;
      if (isCar(kind)) {
        const v = (this.lookOf[id] ?? id) % this.carBatches.length;
        const level =
          eye === undefined ? DEFAULT_DETAIL : this.detail(id, x, y, z, eye, DETAIL_FROM);
        const slot = v * levels + level;
        const n = carCounts[slot] ?? 0;
        const batch = this.carBatches[v]?.[level];
        if (batch === undefined || n >= this.perVariant) {
          dropped++;
          continue;
        }
        writeMatrix(batch.matrices.array, n, x, y, z, Math.cos(h), Math.sin(h));
        // Day and night: by night the dark patch keeps a car on the wet, mirror-bright road.
        if (shadows < shadowRoom) {
          const k = this.carShadowScale[v] ?? 1;
          writeMatrix(shadowArray, shadows++, x, y, z, k * Math.cos(h), k * Math.sin(h));
        }
        this.writeLooks(batch, v, level, n, id);
        carCounts[slot] = n + 1;
        if (kind !== AgentKind.parkedCar) {
          litCounts[slot] = n + 1;
          highlights?.offer(x, y, z, h, (batch.signals.array[n * 3] ?? 0) % 2 === 1);
        }
      } else {
        const level = eye === undefined ? 0 : this.detail(id, x, y, z, eye, WALKER_DETAIL_FROM);
        const batch = this.walkerBatches[level];
        const n = walkerCounts[level] ?? 0;
        if (batch === undefined || n >= this.walkerCapacity) {
          dropped++;
          continue;
        }
        if (id === this.marked) {
          this.markedWalker.position.set(x, y, z);
          this.markedWalker.visible = true;
          continue;
        }
        const c = Math.cos(h);
        const s = Math.sin(h);
        writeMatrix(batch.mesh.instanceMatrix.array, n, x, y, z, c, s);
        if (this.dayOn) {
          writeMatrix(walkerShadowArray, walkers, x, y, z, c, s);
        }
        batch.looks.array.set(this.personOf.subarray(id * 4, id * 4 + 4), n * 4);
        walkerCounts[level] = n + 1;
        walkers++;
      }
    }
    highlights?.end();
    let cars = 0;
    const carsByDetail = new Array<number>(levels).fill(0);
    this.carBatches.forEach((batches, v) => {
      batches.forEach((batch, level) => {
        const n = carCounts[v * levels + level] ?? 0;
        const lit = litCounts[v * levels + level] ?? 0;
        cars += n;
        carsByDetail[level] = (carsByDetail[level] ?? 0) + n;
        for (const mesh of batch.meshes) {
          mesh.count = n;
          // Skipped outright, not drawn with no instances: four levels would
          // otherwise cost four times the draws.
          mesh.visible = n > 0;
        }
        for (const mesh of batch.lamps) {
          mesh.count = lit;
          mesh.visible = lit > 0;
        }
        if (n > 0) {
          upload(batch.matrices, n * 16);
          upload(batch.colors, n * 4);
          upload(batch.signals, n * 3);
        }
      });
    });
    this.walkerBatches.forEach((batch, level) => {
      const n = walkerCounts[level] ?? 0;
      batch.mesh.count = n;
      batch.mesh.visible = n > 0;
      if (n > 0) {
        upload(batch.mesh.instanceMatrix, n * 16);
        upload(batch.looks, n * 4);
      }
    });
    this.carShadows.count = shadows;
    this.carShadows.visible = shadows > 0;
    this.walkerShadows.count = walkers;
    this.walkerShadows.visible = this.dayOn && walkers > 0;
    if (shadows > 0) {
      upload(this.carShadows.instanceMatrix, shadows * 16);
    }
    if (this.dayOn && walkers > 0) {
      upload(this.walkerShadows.instanceMatrix, walkers * 16);
    }
    this.counts = { cars, carsByDetail, walkers, dropped };
  }

  /**
   * The detail level a car or walker is drawn at: the one of `from`'s
   * distance bands it's in, kept until it's DETAIL_SLACK past the band's edge.
   */
  private detail(
    id: number,
    x: number,
    y: number,
    z: number,
    eye: readonly [number, number, number],
    from: readonly number[],
  ): number {
    const d = Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
    let level = Math.min(this.detailOf[id] ?? 0, from.length - 1);
    while (level + 1 < from.length && d > (from[level + 1] ?? 0) * (1 + DETAIL_SLACK)) {
      level++;
    }
    while (level > 0 && d < (from[level] ?? 0) * (1 - DETAIL_SLACK)) {
      level--;
    }
    this.detailOf[id] = level;
    return level;
  }

  /** A walker's coat and height, from its id, as the station's people get theirs from a seed. */
  private dressWalker(id: number): void {
    const { height, coat } = personLooks(new Random(id));
    this.personOf.set([coat[0], coat[1], coat[2], height / MODEL_HEIGHT], id * 4);
  }

  /** A car's colour, brake lights and indicator, into slot n of its batch. */
  private writeLooks(batch: CarBatch, v: number, level: number, n: number, id: number): void {
    const palette = this.carPalettes[v] ?? [];
    const hash = hashId(this.lookOf[id] ?? id);
    const paint =
      this.tint.value > 0
        ? (DETAIL_TINT[level] ?? [1, 1, 1])
        : (palette[Math.floor(hash * palette.length) % palette.length] ?? [0.02, 0.02, 0.02]);
    // Hash bits past the palette pick, for brightness and the blink phase.
    const shade = 0.85 + 0.3 * fract1(hash * 97.13);
    const colors = batch.colors.array;
    colors[n * 4] = paint[0] * shade;
    colors[n * 4 + 1] = paint[1] * shade;
    colors[n * 4 + 2] = paint[2] * shade;
    colors[n * 4 + 3] = id === this.marked ? 1 : 0;
    const given = this.signalOf[id] ?? 0;
    const parked = this.kindOf[id] === AgentKind.parkedCar;
    const stopped =
      !parked &&
      (given > 0
        ? ((given - 1) & 1) !== 0
        : this.kindOf[id] === AgentKind.stuckCar || (this.speedOf[id] ?? 0) < BRAKE_SPEED);
    const reversing = !parked && given > 0 && ((given - 1) & 8) !== 0;
    const signals = batch.signals.array;
    // x: 1 brake lights, plus 2 reversing.
    signals[n * 3] = (stopped ? 1 : 0) + (reversing ? 2 : 0);
    signals[n * 3 + 1] = parked ? 0 : (this.turnOf[id] ?? 0);
    signals[n * 3 + 2] = fract1(hash * 31.7);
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
    this.turnOf[id] = 0;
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
    this.turnOf[id] = cross > 0 ? 1 : -1;
    this.bendX[id] = (this.fromX[id] ?? 0) + ux * ahead;
    this.bendY[id] = (this.fromY[id] ?? 0) + uy * ahead;
  }

  /** Where an agent is drawn, `alpha` along its glide, and the way it faces. */
  /** Where agent `id` is drawn at `now`, city space (z up); undefined when the last frame didn't have it. */
  positionOf(id: number, now: number): [number, number, number] | undefined {
    if (this.frameNumber === 0 || this.seenAt[id] !== this.frameNumber) {
      return undefined;
    }
    const alpha = this.alpha(now);
    const { x, y } = this.at(id, alpha);
    return [x, y, lerp(this.fromZ[id] ?? 0, this.toZ[id] ?? 0, alpha)];
  }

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
    this.speedOf = f32(this.speedOf);
    const people = new Float32Array(size * 4);
    people.set(this.personOf);
    this.personOf = people;
    const details = new Uint8Array(size);
    details.set(this.detailOf);
    this.detailOf = details;
    const turns = new Int8Array(size);
    turns.set(this.turnOf);
    this.turnOf = turns;
    const signals = new Uint8Array(size);
    signals.set(this.signalOf);
    this.signalOf = signals;
    const looks = new Int32Array(size);
    looks.set(this.lookOf);
    this.lookOf = looks;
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

/**
 * Car lamps lit per car: the asset's light, brake lights brighter while the
 * car is stopped, and the indicator on the side it's turning, blinking.
 */
function carGlow(clock: Node<'float'>): MeshBasicNodeMaterial {
  const role = attribute('facade', 'vec4').x;
  const signal = attribute('carSignal', 'vec3');
  const tail = step(CarLamp.tail - 0.5, role).mul(step(role, CarLamp.tail + 0.5));
  const left = step(CarLamp.indicatorLeft - 0.5, role).mul(step(role, CarLamp.indicatorLeft + 0.5));
  const right = step(CarLamp.indicatorRight - 0.5, role).mul(
    step(role, CarLamp.indicatorRight + 0.5),
  );
  const reverse = step(CarLamp.reverse - 0.5, role);
  const braking = fract(signal.x.mul(0.5)).mul(2);
  const reversing = step(1.5, signal.x);
  const blink = step(0.5, fract(clock.mul(BLINK_HZ).add(signal.z)));
  const indicating = left
    .mul(step(0.5, signal.y))
    .add(right.mul(step(signal.y, -0.5)))
    .mul(blink);
  const gain = float(1)
    .add(tail.mul(braking).mul(BRAKE_GAIN - 1))
    .add(reverse.mul(reversing).mul(REVERSE_GAIN - 1))
    .add(indicating.mul(INDICATOR_GAIN - 1));
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(gain);
  return material;
}

/**
 * The city's paint, coloured per car from the carPaint attribute. Not
 * instanceColor: other cars' headlights light the paint's colour node, and
 * that should be the car's colour, not the white it's built with.
 */
function carPaint(
  base: AssetMaterial,
  cars: Node<'vec3'> | undefined,
  tint: Node<'float'>,
): MeshStandardNodeMaterial {
  const paint = attribute('carPaint', 'vec4');
  const marked = paint.w;
  // The marked car is painted in the neon and glows it, like a lit building.
  const color = mix(base.nodes.color.mul(paint.xyz), vec3(0.05, 0.4, 0.5), marked);
  const night = nightPaint(color);
  const material = new MeshStandardNodeMaterial();
  material.colorNode = night.color;
  material.roughnessNode = base.nodes.roughness;
  material.metalnessNode = base.nodes.metalness;
  const own = base.nodes.emissive.add(night.emissive);
  const emissive = cars === undefined ? own : carLit(own, night.color, cars);
  // The debug tint glows, so the levels read at night too.
  material.emissiveNode = mix(emissive, paint.xyz.mul(0.6), tint).add(markGlow().mul(marked));
  return material;
}

/**
 * The walkers' paint: walkerModel's white coat in each walker's colour, the
 * coat stretched to its height with the head riding on top unchanged (as
 * person.ts's stretchedZ), lit by cars as the other paint is.
 */
function personPaint(
  base: AssetMaterial,
  cars: Node<'vec3'> | undefined,
  tint: Node<'float'>,
  tintColor: Vec3,
): MeshStandardNodeMaterial {
  const looks = attribute('personLooks', 'vec4');
  // Instances only turn about z and move, so z rises by the model's own z.
  const z = positionGeometry.z;
  const neck = float(MODEL_HEIGHT * NECK);
  const stretched = min(z, neck)
    .mul(looks.w)
    .add(max(z.sub(neck), 0));
  const material = new MeshStandardNodeMaterial();
  material.positionNode = vec3(
    positionLocal.x,
    positionLocal.y,
    positionLocal.z.add(stretched.sub(z)),
  );
  const color = base.nodes.color.mul(
    mix(vec3(1, 1, 1), looks.xyz, attribute('personCoat', 'float')),
  );
  material.colorNode = color;
  material.roughnessNode = base.nodes.roughness;
  material.metalnessNode = base.nodes.metalness;
  const emissive =
    cars === undefined ? base.nodes.emissive : carLit(base.nodes.emissive, color, cars);
  material.emissiveNode = mix(emissive, vec3(...tintColor).mul(0.6), tint);
  return material;
}

/** Uploads the first `count` floats of an instance buffer this frame. */
function upload(buffer: InstancedBufferAttribute | undefined, count: number): void {
  if (buffer === undefined) {
    return;
  }
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, count);
  buffer.needsUpdate = true;
}

/** 0 to 1 from an agent id, the same every frame. */
function hashId(id: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4_294_967_296;
}

function fract1(x: number): number {
  return x - Math.floor(x);
}

function isCar(kind: number): boolean {
  return kind === AgentKind.car || kind === AgentKind.stuckCar || kind === AgentKind.parkedCar;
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
