import type {
  AssetMaterial,
  CityCarType,
  MaterialName,
  Vec3,
  VehicleDetail,
} from '@neon-transit/assets';
import {
  boundsOf,
  carModel,
  carModelPaints,
  findGenerator,
  setCarBody,
  VEHICLE_DETAILS,
} from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, SECONDS_PER_TICK, WATER_SURFACE, StreetIndex } from '@neon-transit/core';
import type { Material, MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { Group, InstancedBufferAttribute, InstancedMesh } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { CarLights } from './carlight.ts';
import { carLightGeometry } from './carlight.ts';
import type { MovingHighlights } from './wet.ts';
import { STREET_LIFT, surfaceAt } from './streets.ts';
import { blob, shadowMesh, VEHICLE_SHADOW_LIFT } from './shadows.ts';
import { vehicleShadowShape } from './vehicle-shadow.ts';
import { vehicleLevel } from './vehicle-level.ts';
import { Walkers } from './walkers.ts';
import type { Footprint } from './marker.ts';
import { measuredPitch, pitchOf } from './grade.ts';
import { CAR_SWAY, SWAY_STRIDE, swayMeasure, swayRest, swayStep, swayWake } from './suspension.ts';
import { carFinishPaint, carGlow, carPaint } from './agents-paint.ts';
import { carMerged, carParts, partMaterial } from './car-merge.ts';
import { fract1, hashId, lengthOf, lerp, lerpAngle, upload, writeMatrix } from './agent-math.ts';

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
  /** The sim's tick, to measure how cars speed up and turn in sim time (see suspension.ts); real time without. */
  readonly tick?: number | undefined;
}

export interface AgentStats {
  readonly cars: number;
  /** Cars drawn at each of VEHICLE_DETAILS, most detailed first. */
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
const CAR_MODELS: readonly CityCarType[] = [
  'hatch',
  'saloon',
  'pod',
  'sferaCubo',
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
 * Metres from the camera at which each of VEHICLE_DETAILS takes over (the car
 * generator's detailFrom, as the buses and trams have it).
 */
const DETAIL_FROM: readonly number[] = findGenerator('car')?.detailFrom ?? [0];
/** The level drawn when there's no camera to measure from. */
const DEFAULT_DETAIL = Math.max(0, VEHICLE_DETAILS.indexOf('standard'));
/** Debug paint per detail level: red ultra, green high, cyan standard, yellow low, magenta lowest. */
const DETAIL_TINT: readonly Vec3[] = [
  [1, 0.2, 0.1],
  [0.1, 1, 0.1],
  [0.1, 0.8, 1],
  [1, 0.9, 0.1],
  [1, 0.1, 0.9],
];
/** Slower than this, metres a second, and the brake lights are on. */
const BRAKE_SPEED = 1.5;
/** Further than this between outputs is a jump (a car out of a garage), not a drive. */
const SNAP_DISTANCE = 40;
/** Sine of the smallest heading change, about 6 degrees, that bends a glide. */
const MIN_BEND = 0.1;
/** Look the street surface up again after moving this far, metres: further and a car climbs a slope in steps. */
const SURFACE_REFRESH = 1;
/** Half a car's length, metres: where a car seen for the first time looks the street up ahead and behind. */
const GRADE_REACH = 2;
/** Cars drawn at this detail level or nearer (within about 100 m) ride their springs (suspension.ts). */
const SWAY_LEVEL = 1;

/** How far an agent can be from a street's centre line and still be on it. */
const ON_STREET = 7;
/** The car whose contact shadow (see vehicle-shadow.ts) every car's is scaled from. */
const SHADOW_CAR: CityCarType = 'saloon';
/** A walker's footprint across, its blob's reach past it, and its lift. */
const WALKER_FOOT = 0.45;
const WALKER_SHADOW_SPREAD = 0.35;
const WALKER_SHADOW_LIFT = 0.04;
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
export class AgentLayer {
  readonly root = new Group();
  /** Every car's light splats, city space, drawn into the car light map (see carlight.ts). */
  readonly lights = new Group();
  /** The city and its streets by place: an edit swaps them. */
  private on: { readonly city: City; readonly streets: StreetIndex };
  /** Per car model, per detail level. */
  private readonly carBatches: CarBatch[][] = [];
  private readonly carPalettes: (readonly Vec3[])[] = [];
  /** Per car model: its length over SHADOW_CAR's, to size its contact shadow. */
  private readonly carShadowScale: number[] = [];
  /** Each car model's length, width and height, metres. */
  private readonly carSize: [number, number, number][] = [];
  private readonly clock = uniform(0);
  /** 1 paints every car its detail level's colour (DETAIL_TINT), lit up. */
  private readonly tint = uniform(0);
  /** The walkers: one draw per type of person (walkers.ts). */
  private readonly walkers: Walkers;
  /** A citizen to draw in neon, walking or in their car; undefined for none. */
  marked: number | undefined;
  /** Every car's contact shadow, day and night; its own matrices, as cars are spread over many batches. */
  private readonly carShadows: InstancedMesh;
  /** Every walker's, by day. */
  private readonly walkerShadows: InstancedMesh;
  private dayOn = false;
  private readonly perVariant: number;
  private readonly owned: { dispose(): void }[] = [];
  /** Cars' parts drawn as one where they have no finish (see carParts). */
  private readonly merged: MeshStandardNodeMaterial;
  /** Meshes of the nearest levels, with their plain material and the car finish's. */
  private readonly finishSwaps: {
    mesh: InstancedMesh;
    level: number;
    plain: Material;
    finished: Material;
  }[] = [];
  private finishLevels = 0;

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
  /** Per car, SWAY_STRIDE floats: its body on its springs (suspension.ts). */
  private sway = new Float32Array(0);
  /** Per car, the update it last swayed in: one not swayed in the last is woken level. */
  private swayedAt = new Uint32Array(0);
  private updates = 0;
  private updateTime = Number.NaN;
  private lastTick: number | undefined;
  /** Index into VEHICLE_DETAILS a car was last drawn at. */
  private detailOf = new Uint8Array(0);
  private seenAt = new Uint32Array(0);
  private surfaceX = new Float32Array(0);
  private surfaceY = new Float32Array(0);
  private surfaceZ = new Float32Array(0);
  /** A car's tilt along its heading, radians nose up: drawn easing from `fromPitch` to `toPitch`. */
  private fromPitch = new Float32Array(0);
  private toPitch = new Float32Array(0);
  /** Where a car's grade was last measured from (see measureGrade). */
  private gradeX = new Float32Array(0);
  private gradeY = new Float32Array(0);
  private gradeZ = new Float32Array(0);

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
    /**
     * The car finishes (createMaterials({ automotive, instanced })) and how many of the nearest
     * levels get them: 1 ultra, 2 ultra and high, 3 down to standard. None without.
     */
    finishes?: { materials: Readonly<Record<MaterialName, AssetMaterial>>; levels: number },
  ) {
    this.on = { city, streets: new StreetIndex(city) };
    this.root.name = 'agents';
    // Ids spread evenly over the variants; leave room for an uneven spread.
    this.perVariant = Math.ceil((capacity / CAR_MODELS.length) * 1.5) + 64;
    const glow = carGlow(this.clock);
    const paint = carPaint(materials.paint, carLights?.light, this.tint);
    this.merged = carMerged(paint, materials);
    const finish =
      finishes === undefined
        ? undefined
        : {
            materials: finishes.materials,
            paint: carFinishPaint(materials.paint, carLights?.light, this.tint),
          };

    const shadowCar = carModel(SHADOW_CAR, 'standard', 1);
    const shadowLength = boundsOf(shadowCar).max[0] - boundsOf(shadowCar).min[0];
    CAR_MODELS.forEach((type, v) => {
      // Every level built up front, ultra included, so a car coming close doesn't hitch.
      const batches = VEHICLE_DETAILS.flatMap((detail, level) => {
        const batch = this.carBatch(v, type, detail, materials, glow, paint, carLights, {
          finish: level < 3 ? finish : undefined,
          level,
        });
        return batch === undefined ? [] : [batch];
      });
      if (batches.length === VEHICLE_DETAILS.length) {
        this.carBatches.push(batches);
        this.carPalettes.push(carModelPaints(type));
        const { min, max } = boundsOf(carModel(type, 'lowest', v + 1));
        this.carShadowScale.push((max[0] - min[0]) / shadowLength);
        this.carSize.push([max[0] - min[0], max[1] - min[1], max[2] - min[2]]);
      }
    });
    this.owned.push(glow, paint, this.merged, ...(finish === undefined ? [] : [finish.paint]));
    this.carFinish = finishes?.levels ?? 0;

    this.walkers = new Walkers(materials.paint, carLights?.light, this.tint, capacity);
    this.owned.push(this.walkers);
    this.root.add(this.walkers.root);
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

  /** How many of the nearest levels draw the car finish: 0 none, 1 ultra, 2 + high, 3 + standard. */
  get carFinish(): number {
    return this.finishLevels;
  }

  set carFinish(levels: number) {
    this.finishLevels = levels;
    for (const swap of this.finishSwaps) {
      swap.mesh.material = swap.level < levels ? swap.finished : swap.plain;
    }
  }

  /** Debug: paint every car its detail level's colour, to see where levels switch. */
  get detailTint(): boolean {
    return this.tint.value > 0;
  }

  set detailTint(on: boolean) {
    this.tint.value = on ? 1 : 0;
  }

  /** One car model at one detail level, its meshes added to the scene. */
  private carBatch(
    v: number,
    type: CityCarType,
    detail: VehicleDetail,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    glow: MeshBasicNodeMaterial,
    paint: MeshStandardNodeMaterial,
    carLights: CarLights | undefined,
    finishing?: {
      finish:
        | {
            materials: Readonly<Record<MaterialName, AssetMaterial>>;
            paint: MeshStandardNodeMaterial;
          }
        | undefined;
      level: number;
    },
  ): CarBatch | undefined {
    // White paint: each car's colour comes from its instance colour.
    const build = carModel(type, detail, v + 1, [1, 1, 1]);
    const meshes: InstancedMesh[] = [];
    const lamps: InstancedMesh[] = [];
    let shared: InstancedBufferAttribute | undefined;
    // Paint, and w 1 for the marked car.
    const colors = new InstancedBufferAttribute(new Float32Array(this.perVariant * 4), 4);
    const signals = new InstancedBufferAttribute(new Float32Array(this.perVariant * 3), 3);
    for (const [name, geometry] of carParts(build.parts, finishing?.finish === undefined)) {
      this.owned.push(geometry);
      if (name === 'glow') {
        geometry.setAttribute('carSignal', signals);
      } else if (name === 'paint' || name === 'merged') {
        geometry.setAttribute('carPaint', colors);
      }
      const material = partMaterial(name, { glow, paint, merged: this.merged }, materials);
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
      // Cars take the sun's shadow but don't cast it: every part is a draw in the shadow pass.
      instanced.receiveShadow = true;
      instanced.name = `car-${String(v)}-${detail}-${name}`;
      const finish = finishing?.finish;
      if (finish !== undefined && name !== 'glow' && name !== 'merged') {
        // The finish bends its reflections about this model's body.
        setCarBody(instanced, build);
        this.finishSwaps.push({
          mesh: instanced,
          level: finishing?.level ?? 0,
          plain: material,
          finished: name === 'paint' ? finish.paint : finish.materials[name].material,
        });
      }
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
    // Sim seconds since the last output, for how cars speed up and turn.
    const simSeconds =
      frame.tick !== undefined && this.lastTick !== undefined
        ? (frame.tick - this.lastTick) * SECONDS_PER_TICK
        : this.frameGap / 1000;
    this.lastTick = frame.tick;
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
      // Walking outputs can be less than 10 cm apart; using the car's threshold
      // leaves a pedestrian facing their old direction after a turn.
      const moved = continuing && dx * dx + dy * dy > (isCar(kind) ? 0.01 : 1e-8);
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
      if (isCar(kind)) {
        this.measureGrade(id, continuing, alpha, x, y, z, heading);
        if (continuing) {
          const turn = lerpAngle(0, heading - (this.toH[id] ?? heading), 1);
          swayMeasure(CAR_SWAY, this.sway, id * SWAY_STRIDE, Math.hypot(dx, dy), turn, simSeconds);
        } else {
          swayRest(this.sway, id * SWAY_STRIDE);
        }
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
      // A walker is dressed from their own id (so two sharing a car's look still differ), and
      // their legs step to the metres they actually move between outputs.
      if (!isCar(kind)) {
        const metres = continuing
          ? Math.hypot(x - (this.fromX[id] ?? 0), y - (this.fromY[id] ?? 0))
          : 0;
        this.walkers.arrive(id, continuing, metres, this.frameGap / 1000, alpha);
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
    const dt = Number.isNaN(this.updateTime) ? 0 : Math.max((now - this.updateTime) / 1000, 0);
    this.updateTime = now;
    this.updates++;
    this.clock.value = now / 1000;
    const levels = VEHICLE_DETAILS.length;
    const carCounts = new Array<number>(this.carBatches.length * levels).fill(0);
    // Per batch, the cars before the first parked one: the ones with lamps lit.
    const litCounts = new Array<number>(this.carBatches.length * levels).fill(0);
    const shadowArray = this.carShadows.instanceMatrix.array;
    const shadowRoom = this.carShadows.instanceMatrix.count;
    const walkerShadowArray = this.walkerShadows.instanceMatrix.array;
    let shadows = 0;
    let walkers = 0;
    this.walkers.begin(now, eye);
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
        const pitch = lerp(this.fromPitch[id] ?? 0, this.toPitch[id] ?? 0, alpha);
        const swaying = level <= SWAY_LEVEL && kind !== AgentKind.parkedCar;
        const o = id * SWAY_STRIDE;
        if (swaying) {
          this.swayCar(id, dt, alpha);
        }
        writeMatrix(
          batch.matrices.array,
          n,
          x,
          y,
          swaying ? z + (this.sway[o + 4] ?? 0) : z,
          h,
          swaying ? pitch + (this.sway[o] ?? 0) : pitch,
          swaying ? (this.sway[o + 2] ?? 0) : 0,
        );
        // Day and night: by night the dark patch keeps a car on the wet, mirror-bright road.
        if (shadows < shadowRoom) {
          writeMatrix(shadowArray, shadows++, x, y, z, h, pitch, 0, this.carShadowScale[v] ?? 1);
        }
        this.writeLooks(batch, v, level, n, id);
        carCounts[slot] = n + 1;
        if (kind !== AgentKind.parkedCar) {
          litCounts[slot] = n + 1;
          highlights?.offer(x, y, z, h, (batch.signals.array[n * 3] ?? 0) % 2 === 1);
        }
      } else {
        if (!this.walkers.put(id, x, y, z, h, alpha, false)) {
          dropped++;
          continue;
        }
        if (this.dayOn && walkers < this.walkerShadows.instanceMatrix.count) {
          writeMatrix(walkerShadowArray, walkers, x, y, z, h, 0, 0);
          walkers++;
        }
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
    const people = this.walkers.end();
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
    this.counts = { cars, carsByDetail, walkers: people, dropped };
  }

  /**
   * The detail level a car or walker is drawn at: the one of `from`'s
   * distance bands it's in, kept until it's past the slack (see vehicleLevel).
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
    const level = vehicleLevel(d, this.detailOf[id] ?? 0, from);
    this.detailOf[id] = level;
    return level;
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
    colors[n * 4 + 3] = 0;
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

  /** The city was edited (a depot's road): streets are looked up on it from now. */
  setCity(city: City): void {
    this.on = { city, streets: new StreetIndex(city) };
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

  /** Agent `id`'s footprint at `now` for the selection marker; undefined when not drawn. */
  footprintOf(id: number, now: number): Footprint | undefined {
    if (this.frameNumber === 0 || this.seenAt[id] !== this.frameNumber) {
      return undefined;
    }
    const alpha = this.alpha(now);
    const { x, y, h } = this.at(id, alpha);
    const z = lerp(this.fromZ[id] ?? 0, this.toZ[id] ?? 0, alpha);
    if (!isCar(this.kindOf[id] ?? 0)) {
      return { x, y, z, h, length: 0.7, width: 0.7, height: 1.8 };
    }
    const v = (this.lookOf[id] ?? id) % Math.max(1, this.carBatches.length);
    const [length, width, height] = this.carSize[v] ?? [4.4, 1.8, 1.5];
    return { x, y, z, h, length, width, height };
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

  /** Moves car `id`'s springs on `dt` seconds, waking it level if it wasn't swaying in the last update. */
  private swayCar(id: number, dt: number, alpha: number): void {
    const o = id * SWAY_STRIDE;
    // How fast the road under it climbs as drawn: its glide's, until the glide runs out.
    const rise =
      alpha < 1 ? ((this.toZ[id] ?? 0) - (this.fromZ[id] ?? 0)) / (this.frameGap / 1000) : 0;
    if (this.swayedAt[id] !== this.updates - 1) {
      swayWake(this.sway, o, rise);
    }
    this.swayedAt[id] = this.updates;
    swayStep(CAR_SWAY, this.sway, o, dt, rise);
  }

  private alpha(now: number): number {
    return Math.min(Math.max((now - this.frameTime) / this.frameGap, 0), 1);
  }

  /**
   * Tilts car `id` to the grade of the road under it (see grade.ts). Seen for
   * the first time (parked, or out of a garage) the street is looked up ahead
   * of and behind it.
   */
  private measureGrade(
    id: number,
    continuing: boolean,
    alpha: number,
    x: number,
    y: number,
    z: number,
    heading: number,
  ): void {
    if (!continuing) {
      const ux = Math.cos(heading) * GRADE_REACH;
      const uy = Math.sin(heading) * GRADE_REACH;
      const ahead = this.surfaceAt(x + ux, y + uy);
      const behind = this.surfaceAt(x - ux, y - uy);
      const pitch = pitchOf(ahead - behind, 2 * GRADE_REACH);
      this.fromPitch[id] = pitch;
      this.toPitch[id] = pitch;
      this.gradeX[id] = x;
      this.gradeY[id] = y;
      this.gradeZ[id] = z;
      return;
    }
    this.fromPitch[id] = lerp(this.fromPitch[id] ?? 0, this.toPitch[id] ?? 0, alpha);
    const pitch = measuredPitch(
      x - (this.gradeX[id] ?? 0),
      y - (this.gradeY[id] ?? 0),
      z - (this.gradeZ[id] ?? 0),
      heading,
    );
    if (pitch === undefined) {
      return;
    }
    if (!Number.isNaN(pitch)) {
      this.toPitch[id] = pitch;
    }
    this.gradeX[id] = x;
    this.gradeY[id] = y;
    this.gradeZ[id] = z;
  }

  /** The street surface (or ground) at a point, without the lift. */
  private surfaceAt(x: number, y: number): number {
    const hit = this.on.streets.nearest(x, y, ON_STREET);
    return hit === undefined
      ? Math.max(heightAt(this.on.city, x, y), WATER_SURFACE)
      : surfaceAt(this.on.city, hit.edge, hit.t, x, y);
  }

  /** The street surface (or ground) under an agent, looked up again only when it has moved. */
  private surface(id: number, x: number, y: number): number {
    const sx = this.surfaceX[id] ?? 0;
    const sy = this.surfaceY[id] ?? 0;
    if (this.seenAt[id] !== 0 && Math.hypot(x - sx, y - sy) < SURFACE_REFRESH) {
      return this.surfaceZ[id] ?? 0;
    }
    const hit = this.on.streets.nearest(x, y, ON_STREET);
    const z =
      hit === undefined
        ? Math.max(heightAt(this.on.city, x, y), WATER_SURFACE)
        : surfaceAt(this.on.city, hit.edge, hit.t, x, y) + STREET_LIFT;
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
    const hit = this.on.streets.nearest(x, y, ON_STREET);
    if (hit === undefined) {
      return 0;
    }
    const { nodes, edges } = this.on.city;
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
    this.fromPitch = f32(this.fromPitch);
    this.toPitch = f32(this.toPitch);
    this.gradeX = f32(this.gradeX);
    this.gradeY = f32(this.gradeY);
    this.gradeZ = f32(this.gradeZ);
    this.speedOf = f32(this.speedOf);
    const sway = new Float32Array(size * SWAY_STRIDE);
    sway.set(this.sway);
    this.sway = sway;
    const swayed = new Uint32Array(size);
    swayed.set(this.swayedAt);
    this.swayedAt = swayed;
    this.walkers.reserve(size);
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

function isCar(kind: number): boolean {
  return kind === AgentKind.car || kind === AgentKind.stuckCar || kind === AgentKind.parkedCar;
}
