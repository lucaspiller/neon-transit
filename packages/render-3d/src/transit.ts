import type { AssetBuild, AssetMaterial, MaterialName, MeshData } from '@neon-transit/assets';
import {
  busHazards,
  busModel,
  busStop,
  HAZARD_OFF,
  INTERIOR_RANGE,
  srgb,
  toGeometry,
  tramCarModel,
  tramHazards,
  tramJoint,
} from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, polygonRange, WATER_SURFACE } from '@neon-transit/core';
import { railPaths, routeLine, streetLanes } from '@neon-transit/sim';
import type { Connector } from '@neon-transit/sim';
import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  Sprite,
  SpriteNodeMaterial,
  Quaternion,
  RingGeometry,
  Vector3,
} from 'three/webgpu';
import {
  abs,
  attribute,
  float,
  fract,
  mix,
  oneMinus,
  smoothstep,
  step,
  time,
  uniform,
} from 'three/tsl';
import type { CarLights } from './carlight.ts';
import { carLightGeometry } from './carlight.ts';
import type { Triangles } from './depot-shed.ts';
import { buildShed, DOOR_WIDTH, fitShed } from './depot-shed.ts';
import type { RailTrack } from './rails.ts';
import { railMesh } from './rails.ts';
import { blob, shadowMesh, VEHICLE_SHADOW_LIFT } from './shadows.ts';
import { halfWidth, STREET_LIFT, surfaceAt } from './streets.ts';
import { DoorSet } from './vehicle-doors.ts';
import { markGlow } from './agents.ts';

/**
 * The player's bus network in 3D: a glowing ribbon per line along the
 * streets it drives, a shelter on the kerb of every stop with a ring on the
 * road that swells with the crowd, buses in their line's livery, and the
 * line being drawn as a dashed line over everything. `root` is in city
 * space (z up): add it under the city scene's root.
 */

/** The sim output this layer reads; the sim's output has this shape. */
export interface TransitFrame {
  readonly transit: {
    /** Changes whenever stops or lines do; meshes are only rebuilt then. */
    readonly version: number;
    readonly stops: readonly {
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly edge: number;
      readonly t: number;
      /** The kerb it's on: 1 right of from → to, -1 left (core's stopSide). */
      readonly side: 1 | -1;
      /** Its build-out over the parking strip, metres along the street (see the sim's StopView). */
      readonly buildOut?: {
        readonly from: number;
        readonly to: number;
        readonly island?: true;
      } | null;
    }[];
    readonly lines: readonly {
      readonly id: number;
      /** 0xRRGGBB. */
      readonly colour: number;
      readonly buses: number;
      /** What runs it; buses when missing. A tram line is drawn along its rails. */
      readonly mode?: 'bus' | 'tram' | undefined;
      /**
       * Optional: per edge of `edges`, metres right of the centre line the
       * bus drives where it enters and leaves it. The kerb lane when missing.
       */
      readonly lanes?: Float32Array | undefined;
      /** Directed edges in order: 2e runs from → to, 2e + 1 back. */
      readonly edges: Int32Array;
    }[];
    /** Depots: the lot taken, its centre, the street it fronts and the gate on it. */
    readonly depots?:
      | readonly {
          readonly id: number;
          readonly lot: number;
          readonly x: number;
          readonly y: number;
          /** The floor's height: buses park here, inside the garage. */
          readonly z: number;
          readonly edge: number;
          readonly gateX: number;
          readonly gateY: number;
        }[]
      | undefined;
    /** Tram track laid, drawn as rails. */
    readonly track?: RailTrack | undefined;
  };
  /** Per stop in transit.stops order: people waiting. */
  readonly stopWaiting: Uint16Array;
  readonly busCount: number;
  readonly busId: Int32Array;
  readonly busX: Float32Array;
  readonly busY: Float32Array;
  /** Street surface under the bus. */
  readonly busZ: Float32Array;
  readonly busHeading: Float32Array;
  readonly busLine: Int32Array;
  /** 1 for a tram; buses when missing. */
  readonly busTram?: Uint8Array | undefined;
  /** 1 while standing at a stop: hazard lights on. */
  readonly busDwelling?: Uint8Array | undefined;
  /**
   * Per vehicle, its cars as x, y, z, heading each (the sim's tramCars):
   * a tram is drawn car by car so it bends at its joints.
   */
  readonly tramCars?: Float32Array | undefined;
}

/** A line being drawn: straight between its stops so far. */
/** A route as directed edges, with the lane offsets the sim drives (see the lines' `lanes`). */
export interface TransitRoute {
  readonly edges: Int32Array;
  readonly lanes?: Float32Array | undefined;
}

export interface TransitDraft {
  /** The stops so far; drawn straight and dashed when there's no route yet. */
  readonly points: readonly { readonly x: number; readonly y: number }[];
  /** The route through the stops so far, as the buses will drive it. */
  readonly route?: TransitRoute | undefined;
  /** From the last stop to the stop under the cursor. */
  readonly pending?: TransitRoute | undefined;
  /** From the last stop (or the cursor's) back to the first, closing the loop. */
  readonly closing?: TransitRoute | undefined;
  readonly colour: number;
}

/** Where a stop would go: a point on a street's centre line and the kerb, 1 right of from → to, -1 left. */
export interface StopGhost {
  readonly edge: number;
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly side: 1 | -1;
}

/** The lot the Depot tool would take. */
export interface DepotGhost {
  readonly lot: number;
}

export interface TransitSelection {
  readonly line?: number | undefined;
  readonly stop?: number | undefined;
  readonly depot?: number | undefined;
  /** A bus by id: a ring hangs over it, seen through buildings. */
  readonly bus?: number | undefined;
}

/** The picked bus's ring: radii and height over the street, metres, and colour (bright, so it blooms). */
const BUS_RING_INNER = 7;
const BUS_RING_OUTER = 8.5;
const BUS_RING_LIFT = 6;
const BUS_RING_COLOUR = 0x19e6ff;
/** How much bigger than the vehicle the neon shell over a marked one is. */
const NEON_GROW = 1.03;

/** The map's stop ring, and the selected one. */
const STOP_RING = 0xf4f8ff;
const STOP_MARKED = 0xff40d8;
/** Ring radius, metres, before it swells with a crowd (up to 1.9x at 80 waiting). */
const RING_RADIUS = 4.5;
/** Route band: width of one lane's band and how brightly it glows. */
const ROUTE_WIDTH = 2.4;
/** Metres between arrows, and how fast they slide, metres a second. */
const ARROW_SPACING = 7;
const ARROW_SPEED = 5;
const ROUTE_GLOW = 0.85;
const DRAFT_GLOW = 1.6;
/** Other lines while one is selected. */
const ROUTE_DIM = 0.25;
/** Ribbon cut length, metres, so it follows the ground like the street. */
const ROUTE_STEP = 8;
/** Above the street, metres: over the traffic overlay's ribbon. */
const ROUTE_LIFT = 0.16;
const DRAFT_DASH = 5;
/** Further than this between outputs is a jump, not a drive. */
const SNAP_DISTANCE = 60;
/** Bus length, metres: the model and its light splats. */
const BUS_LENGTH = 12;
/** A tram car's length, metres, joint to joint (the sim's TRAM_CAR_LENGTH). */
const TRAM_CAR_LENGTH = 8;
/** Body widths, metres, for their blob shadows by day. */
const BUS_WIDTH = 2.55;
const TRAM_WIDTH = 2.65;
/** How far a bus's or tram car's blob shadow reaches past its body, metres. */
const VEHICLE_SHADOW_SPREAD = 1;
/** Cars per tram; the sim's tramCars holds this many per vehicle. */
const TRAM_CARS = 4;
/** Tram fleets are kept apart from bus fleets under this key offset. */
const TRAM_KEY = 1 << 20;
/** A tram fleet's kinds of mesh, and how many of each a tram has: cabs, middle cars, joints. */
const TRAM_KINDS = ['front', 'middle', 'rear', 'joint'] as const;
const TRAM_PER_KIND = [1, TRAM_CARS - 2, 1, TRAM_CARS - 1] as const;
/** The bellows' length: the gap between cars (8.6 m apart) and a little into each. */
const TRAM_JOINT_LENGTH = 0.9;
/** The shelter stands this far back from the street edge, metres. */
const SHELTER_SETBACK = 0.4;
/** Depots: white like the stop rings, the picked one pink, the Depot tool's lot yellow. */
const DEPOT_COLOUR = 0xf4f8ff;
const DEPOT_GHOST = 0xffd400;
const DEPOT_GLOW = 1.3;
/** The sign pylon by a depot's gate: height to the sign's foot, and the sign's size, metres. */
const PYLON_HEIGHT = 13;
const SIGN_WIDTH = 20;
const SIGN_HEIGHT = 5;
/** Over 1 so the sign's letters catch the bloom. */
const SIGN_GLOW = 1.6;
/** A bus with no line (driving home from one removed). */
const NO_LINE = 0x8a8fa3;
/** The shed's lit trim, and its door light idle and with a bus in the doorway. */
const SHED_GLOW = 1.4;
const DOOR_IDLE = 0.8;
/** Hazard lights: blinks a second, and how much brighter than off they are when lit. */
const HAZARD_HZ = 1.4;
const HAZARD_ON = 3 / HAZARD_OFF;
const DOOR_BUSY = 2.6;
/** A bus this near the door, metres, is in the doorway. */
const DOORWAY = 9;
/** Seconds a vehicle's doors take to open or shut, real time. */
const DOOR_SECONDS = 1.1;

interface Glide {
  fx: number;
  fy: number;
  fz: number;
  fh: number;
  tx: number;
  ty: number;
  tz: number;
  th: number;
  line: number;
  seen: number;
  /** Standing at a stop: hazard lights on, doors open. */
  hazard: boolean;
  /** A tram's cars, from and to (x, y, z, heading each); undefined for a bus. */
  cf?: Float32Array;
  ct?: Float32Array;
  /** How far its doors are open, 0 shut to 1, eased towards `hazard`. */
  open: number;
}

/** One line's buses: the bus model in its livery, a mesh per material sharing one matrix buffer. */
interface Fleet {
  readonly meshes: InstancedMesh[];
  readonly capacity: number;
  /** A tram fleet's: per kind of car (front, middle, rear), its meshes, sharing a matrix buffer. */
  readonly cars?: readonly InstancedMesh[][];
  /** Per vehicle slot, 1 with its hazard lights on: one per hazard lamp mesh (a bus's, a tram's cabs). */
  readonly hazards: readonly InstancedBufferAttribute[];
  /** Door leaves, interiors and door light: one for a bus, one per kind of car (front, middle, rear) for a tram. */
  readonly doors: readonly DoorSet[];
  /** The body's geometries per kind of car (a bus has one kind), for drawing a marked one in neon. */
  readonly bodies: readonly BufferGeometry[][];
}

export class TransitLayer {
  readonly root = new Group();
  /** The buses' light splats, city space, drawn into the car light map (see carlight.ts). */
  readonly lights = new Group();
  private readonly city: City;
  private readonly carLights: CarLights | undefined;
  private readonly materials: Readonly<Record<MaterialName, AssetMaterial>>;
  private readonly routeMaterial: MeshBasicNodeMaterial;
  private readonly draftMaterial: MeshBasicNodeMaterial;
  private readonly ringMaterial: MeshBasicNodeMaterial;
  private readonly ringGeometry = new RingGeometry(0.78, 1, 32);
  private readonly shelterModel: AssetBuild;
  private routes: Mesh | undefined;
  private rails: Mesh | undefined;
  private readonly railMaterial: MeshBasicNodeMaterial;
  private draft: Mesh | undefined;
  private rings: InstancedMesh | undefined;
  /** Blob shadows under buses and tram cars, by day: one per fleet (per tram car kind). */
  private readonly shadows = new Set<InstancedMesh>();
  private dayOn = false;
  private ghost: Group | undefined;
  private readonly ghostMeshes: Mesh[] = [];
  private shelters: InstancedMesh[] = [];
  private depots: Mesh | undefined;
  private depotGhost: Mesh | undefined;
  private ghostLot: number | undefined;
  private readonly signs = new Group();
  private readonly depotMaterial: MeshBasicNodeMaterial;
  private readonly hazardMaterial = hazardMaterial();
  private readonly signMaterial: SpriteNodeMaterial;
  private readonly signMarked: SpriteNodeMaterial;
  private readonly poleMaterial: MeshBasicNodeMaterial;
  private readonly poleGeometry = new BoxGeometry(0.6, 0.6, PYLON_HEIGHT);
  private readonly shedBody: MeshBasicNodeMaterial;
  private readonly shedGlow: MeshBasicNodeMaterial;
  private readonly sheds = new Group();
  private shedMeshes: Mesh[] = [];
  /** Each shed's door light, brightened while a bus is in the doorway. */
  private doors: {
    x: number;
    y: number;
    level: { value: number };
    material: MeshBasicNodeMaterial;
  }[] = [];
  /** Where the buses are drawn this frame, x y pairs, for the door lights. */
  private readonly drawn: number[] = [];
  private readonly fleets = new Map<number, Fleet>();
  private readonly glides = new Map<number, Glide>();
  private version = -1;
  private selection: TransitSelection = {};
  private selectedBus: number | undefined;
  private last: TransitFrame | undefined;
  private frameNumber = 0;
  private frameTime = 0;
  private frameGap = 100;
  /** When update() last ran, ms, to move the doors by. */
  private lastUpdate: number | undefined;
  /** The camera update() was last given, for the updates set() makes. */
  private eye: readonly [number, number, number] | undefined;
  private readonly matrix = new Matrix4();
  private readonly turn = new Quaternion();
  /** placeTram's cars where they are drawn this frame, x, y, z, heading each. */
  private readonly tramPose = new Float32Array(4 * TRAM_CARS);
  private readonly at = new Vector3();
  private readonly one = new Vector3(1, 1, 1);
  private readonly grow = new Vector3(NEON_GROW, NEON_GROW, NEON_GROW);
  private readonly up = new Vector3(0, 0, 1);
  /** A bus or tram to draw in neon (a citizen's ride); undefined for none. */
  marked: number | undefined;
  /** Neon shells over the marked vehicle's parts, reused frame to frame. */
  private readonly neon = new Group();
  private readonly neonMaterial = neonShell();
  private neonUsed = 0;
  private readonly busRing = new Mesh(
    new RingGeometry(BUS_RING_INNER, BUS_RING_OUTER, 40),
    new MeshBasicNodeMaterial({
      color: new Color(BUS_RING_COLOUR).multiplyScalar(2.5),
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
      side: DoubleSide,
    }),
  );

  constructor(
    city: City,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    carLights?: CarLights,
  ) {
    this.city = city;
    this.carLights = carLights;
    carLights?.add(this.lights);
    this.materials = materials;
    this.root.name = 'transit';
    this.busRing.name = 'transit-bus-ring';
    this.busRing.renderOrder = 11;
    this.busRing.visible = false;
    this.root.add(this.busRing);
    this.neon.name = 'transit-marked';
    this.root.add(this.neon);
    this.shelterModel = busStop(3);
    this.routeMaterial = routeMaterial(ROUTE_GLOW);
    this.draftMaterial = glowMaterial(DRAFT_GLOW);
    // The draft shows through buildings: it's straight between stops, not along streets.
    this.draftMaterial.depthTest = false;
    this.draftMaterial.transparent = true;
    this.draftMaterial.opacity = 0.9;
    this.railMaterial = new MeshBasicNodeMaterial();
    this.railMaterial.colorNode = attribute('color', 'vec3');
    this.railMaterial.polygonOffset = true;
    this.railMaterial.polygonOffsetFactor = -2;
    this.railMaterial.polygonOffsetUnits = -4;
    this.ringMaterial = new MeshBasicNodeMaterial();
    this.ringMaterial.side = DoubleSide;
    this.ringMaterial.polygonOffset = true;
    this.ringMaterial.polygonOffsetFactor = -3;
    this.ringMaterial.polygonOffsetUnits = -6;
    this.depotMaterial = glowMaterial(DEPOT_GLOW);
    const texture = signTexture();
    // Sprites, so the sign turns to face the camera from wherever it looks.
    this.signMaterial = new SpriteNodeMaterial({
      map: texture,
      color: new Color(SIGN_GLOW, SIGN_GLOW, SIGN_GLOW),
    });
    this.signMarked = new SpriteNodeMaterial({
      map: texture,
      color: new Color(SIGN_GLOW, 0.45 * SIGN_GLOW, 0.9 * SIGN_GLOW),
    });
    this.poleMaterial = new MeshBasicNodeMaterial({ color: 0x15161f });
    this.signs.name = 'depot-signs';
    this.root.add(this.signs);
    this.shedBody = new MeshBasicNodeMaterial();
    this.shedBody.colorNode = attribute('color', 'vec3');
    this.shedBody.side = DoubleSide;
    this.shedGlow = glowMaterial(SHED_GLOW);
    this.sheds.name = 'depot-sheds';
    this.root.add(this.sheds);
  }

  /** Takes a sim output, `now` in milliseconds (performance.now()). */
  set(frame: TransitFrame, now: number): void {
    this.last = frame;
    if (frame.transit.version !== this.version) {
      this.version = frame.transit.version;
      this.buildRoutes(frame);
      this.buildRails(frame);
      this.buildStops(frame);
      this.buildDepots(frame);
    }
    this.paintRings(frame);
    this.setBuses(frame, now);
  }

  setDraft(draft: TransitDraft | undefined): void {
    if (this.draft !== undefined) {
      this.root.remove(this.draft);
      this.draft.geometry.dispose();
      this.draft = undefined;
    }
    if (draft === undefined) {
      return;
    }
    if (draft.route !== undefined) {
      // The real route: the arrowed band, the leg to the cursor's stop and the closing leg fainter.
      const out = new RibbonWriter();
      const [r, g, b] = srgb(draft.colour);
      const legs = [
        { route: draft.route, k: 1 },
        { route: draft.pending, k: 0.55 },
        { route: draft.closing, k: 0.3 },
      ];
      for (const { route, k } of legs) {
        if (route === undefined || route.edges.length === 0) {
          continue;
        }
        const { points, half } = this.routePoints(route.edges, route.lanes, -1, undefined, false);
        if (points.length >= 2) {
          out.path(points, half - 0.05, [r * k, g * k, b * k]);
        }
      }
      this.draft = out.mesh(this.routeMaterial);
      this.draft.name = 'transit-draft';
      this.root.add(this.draft);
      return;
    }
    if (draft.points.length < 2) {
      return;
    }
    const { points } = draft;
    const out = new RibbonWriter();
    const colour = srgb(draft.colour);
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i] ?? { x: 0, y: 0 };
      const b = points[i + 1] ?? { x: 0, y: 0 };
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      for (let s = 0; s < length; s += DRAFT_DASH * 2) {
        const t0 = s / length;
        const t1 = Math.min(1, (s + DRAFT_DASH) / length);
        out.strip(
          [
            [a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0],
            [a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1],
          ],
          ROUTE_WIDTH / 2,
          0,
          (x, y) => ground(this.city, x, y) + STREET_LIFT + 1,
          colour,
        );
      }
    }
    this.draft = out.mesh(this.draftMaterial);
    this.draft.name = 'transit-draft';
    this.draft.renderOrder = 10;
    this.root.add(this.draft);
  }

  setSelection(selection: TransitSelection): void {
    this.selectedBus = selection.bus;
    if (
      selection.line === this.selection.line &&
      selection.stop === this.selection.stop &&
      selection.depot === this.selection.depot
    ) {
      return;
    }
    this.selection = selection;
    if (this.last !== undefined) {
      this.buildRoutes(this.last);
      this.paintRings(this.last);
      this.buildDepots(this.last);
    }
  }

  /** Where a bus is drawn at `now`, city space; undefined when it isn't on the road. */
  busAt(id: number, now: number): [number, number, number] | undefined {
    const g = this.glides.get(id);
    if (g === undefined) {
      return undefined;
    }
    const alpha = Math.min(1, Math.max(0, (now - this.frameTime) / this.frameGap));
    return [lerp(g.fx, g.tx, alpha), lerp(g.fy, g.ty, alpha), lerp(g.fz, g.tz, alpha)];
  }

  /** Day: blob shadows under buses and tram cars. Night has none. */
  get day(): boolean {
    return this.dayOn;
  }

  set day(on: boolean) {
    this.dayOn = on;
    for (const mesh of this.shadows) {
      mesh.visible = on;
    }
  }

  /** A fleet's blob shadows, on its matrices; removed with the fleet's meshes. */
  private shadowFor(
    length: number,
    width: number,
    matrices: InstancedBufferAttribute,
    capacity: number,
  ): InstancedMesh {
    const shape = blob(length, width, VEHICLE_SHADOW_SPREAD, VEHICLE_SHADOW_LIFT);
    const mesh = shadowMesh(shape, matrices, capacity);
    mesh.visible = this.dayOn;
    // The fleet's meshes are dropped with their geometry; the material goes with it.
    mesh.addEventListener('removed', () => {
      this.shadows.delete(mesh);
      shape.material.dispose();
    });
    this.shadows.add(mesh);
    this.root.add(mesh);
    return mesh;
  }

  /**
   * Moves the buses to `now`, and their doors. `eye` is the camera, city
   * space: vehicles near it with their doors open show their interior.
   */
  update(now: number, eye?: readonly [number, number, number]): void {
    const alpha = Math.min(1, Math.max(0, (now - this.frameTime) / this.frameGap));
    const dt = Math.min(0.25, Math.max(0, (now - (this.lastUpdate ?? now)) / 1000));
    this.lastUpdate = now;
    for (const fleet of this.fleets.values()) {
      for (const doors of fleet.doors) {
        doors.begin();
      }
    }
    const seen = eye ?? this.eye;
    this.eye = seen;
    const near = (x: number, y: number, z: number): boolean =>
      seen !== undefined && Math.hypot(x - seen[0], y - seen[1], z - seen[2]) < INTERIOR_RANGE;
    const used = new Map<number, number>();
    this.drawn.length = 0;
    const picked = this.selectedBus === undefined ? undefined : this.glides.get(this.selectedBus);
    this.busRing.visible = picked !== undefined;
    if (picked !== undefined) {
      this.busRing.position.set(
        lerp(picked.fx, picked.tx, alpha),
        lerp(picked.fy, picked.ty, alpha),
        lerp(picked.fz, picked.tz, alpha) + BUS_RING_LIFT,
      );
    }
    this.neonUsed = 0;
    for (const [id, g] of this.glides) {
      const key = g.ct === undefined ? g.line : TRAM_KEY + g.line;
      const fleet = this.fleets.get(key);
      if (fleet === undefined) {
        continue;
      }
      const slot = used.get(key) ?? 0;
      if (slot >= fleet.capacity) {
        continue;
      }
      used.set(key, slot + 1);
      for (const hazard of fleet.hazards) {
        hazard.array[slot] = g.hazard ? 1 : 0;
      }
      g.open = Math.min(1, Math.max(0, g.open + ((g.hazard ? 1 : -1) * dt) / DOOR_SECONDS));
      const marked = id === this.marked;
      if (g.ct !== undefined && fleet.cars !== undefined) {
        this.placeTram(g, fleet, slot, alpha, near, marked);
        continue;
      }
      const h = g.fh + angleTo(g.fh, g.th) * alpha;
      this.turn.setFromAxisAngle(this.up, h);
      this.at.set(lerp(g.fx, g.tx, alpha), lerp(g.fy, g.ty, alpha), lerp(g.fz, g.tz, alpha));
      this.drawn.push(this.at.x, this.at.y);
      this.matrix.compose(this.at, this.turn, this.one);
      fleet.meshes[0]?.setMatrixAt(slot, this.matrix);
      if (marked) {
        this.shell(fleet.bodies[0]);
      }
      fleet.doors[0]?.add(this.matrix, g.open, -1, near(this.at.x, this.at.y, this.at.z));
    }
    this.neon.children.forEach((mesh, k) => {
      mesh.visible = k < this.neonUsed;
    });
    for (const [line, fleet] of this.fleets) {
      for (const doors of fleet.doors) {
        doors.end();
      }
      const count = used.get(line) ?? 0;
      for (const hazard of fleet.hazards) {
        hazard.needsUpdate = true;
      }
      const kinds = fleet.cars ?? [fleet.meshes];
      kinds.forEach((meshes, kind) => {
        const per = fleet.cars === undefined ? 1 : (TRAM_PER_KIND[kind] ?? 1);
        for (const mesh of meshes) {
          mesh.count = count * per;
        }
        const first = meshes[0];
        if (first !== undefined) {
          first.instanceMatrix.needsUpdate = true;
        }
      });
    }
    for (const door of this.doors) {
      let busy = false;
      for (let i = 0; i < this.drawn.length && !busy; i += 2) {
        busy =
          Math.hypot((this.drawn[i] ?? 0) - door.x, (this.drawn[i + 1] ?? 0) - door.y) < DOORWAY;
      }
      // Eases up and down rather than flicking.
      door.level.value += ((busy ? DOOR_BUSY : DOOR_IDLE) - door.level.value) * 0.15;
    }
  }

  /** Neon shells over one car's parts, where `this.matrix` puts it, a touch bigger so they wrap it. */
  private shell(parts: readonly BufferGeometry[] | undefined): void {
    for (const geometry of parts ?? []) {
      let mesh = this.neon.children[this.neonUsed] as Mesh | undefined;
      if (mesh === undefined) {
        mesh = new Mesh(geometry, this.neonMaterial);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = 10;
        this.neon.add(mesh);
      }
      mesh.geometry = geometry;
      mesh.matrix.copy(this.matrix).scale(this.grow);
      mesh.matrixWorldNeedsUpdate = true;
      this.neonUsed++;
    }
  }

  /** Tram `slot`'s cars, each between its from and to place: the cab first, then the middles, then the rear cab. */
  private placeTram(
    g: Glide,
    fleet: Fleet,
    slot: number,
    alpha: number,
    near: (x: number, y: number, z: number) => boolean,
    marked: boolean,
  ): void {
    const from = g.cf ?? g.ct;
    const to = g.ct;
    const cars = fleet.cars;
    if (from === undefined || to === undefined || cars === undefined) {
      return;
    }
    const pose = this.tramPose;
    for (let c = 0; c < TRAM_CARS; c++) {
      const o = 4 * c;
      const fh = from[o + 3] ?? 0;
      pose[o] = lerp(from[o] ?? 0, to[o] ?? 0, alpha);
      pose[o + 1] = lerp(from[o + 1] ?? 0, to[o + 1] ?? 0, alpha);
      pose[o + 2] = lerp(from[o + 2] ?? 0, to[o + 2] ?? 0, alpha);
      pose[o + 3] = fh + angleTo(fh, to[o + 3] ?? 0) * alpha;
      this.turn.setFromAxisAngle(this.up, pose[o + 3] ?? 0);
      this.at.set(pose[o] ?? 0, pose[o + 1] ?? 0, pose[o + 2] ?? 0);
      this.matrix.compose(this.at, this.turn, this.one);
      const kind = c === 0 ? 0 : c === TRAM_CARS - 1 ? 2 : 1;
      const index = kind === 1 ? slot * (TRAM_CARS - 2) + c - 1 : slot;
      cars[kind]?.[0]?.setMatrixAt(index, this.matrix);
      if (marked) {
        this.shell(fleet.bodies[kind]);
      }
      fleet.doors[kind]?.add(this.matrix, g.open, -1, near(this.at.x, this.at.y, this.at.z));
    }
    // Each joint sits between the back of one car and the front of the next, turned halfway.
    const half = TRAM_CAR_LENGTH / 2;
    for (let c = 0; c + 1 < TRAM_CARS; c++) {
      const a = 4 * c;
      const b = a + 4;
      const ha = pose[a + 3] ?? 0;
      const hb = pose[b + 3] ?? 0;
      this.at.set(
        ((pose[a] ?? 0) - half * Math.cos(ha) + (pose[b] ?? 0) + half * Math.cos(hb)) / 2,
        ((pose[a + 1] ?? 0) - half * Math.sin(ha) + (pose[b + 1] ?? 0) + half * Math.sin(hb)) / 2,
        ((pose[a + 2] ?? 0) + (pose[b + 2] ?? 0)) / 2,
      );
      this.turn.setFromAxisAngle(this.up, ha + angleTo(ha, hb) / 2);
      this.matrix.compose(this.at, this.turn, this.one);
      cars[3]?.[0]?.setMatrixAt(slot * (TRAM_CARS - 1) + c, this.matrix);
      if (marked) {
        this.shell(fleet.bodies[3]);
      }
    }
  }

  /** The laid track as rails, rebuilt when the network changes. */
  private buildRails(frame: TransitFrame): void {
    this.rails?.removeFromParent();
    this.rails?.geometry.dispose();
    this.rails = undefined;
    const track = frame.transit.track;
    if (track === undefined || track.lanes.length === 0) {
      return;
    }
    this.rails = railMesh(this.city, track, this.railMaterial);
    this.root.add(this.rails);
  }

  /** The tram cars in a line's livery, a set of meshes per kind of car, with room for `needed` trams. */
  private tramFleetFor(line: number, colour: number, needed: number): Fleet | undefined {
    const key = TRAM_KEY + line;
    const existing = this.fleets.get(key);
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
            this.materials,
            this.root,
            `tram-${String(line)}-${end}`,
            this.carLights,
            this.lights,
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
        const instanced = new InstancedMesh(toGeometry(mesh), this.materials[name].material, count);
        body.push(instanced.geometry);
        const first = meshes[0];
        if (first !== undefined) {
          instanced.instanceMatrix = first.instanceMatrix;
        }
        instanced.count = 0;
        instanced.frustumCulled = false;
        instanced.name = `tram-${String(line)}-${end}-${name}`;
        meshes.push(instanced);
        this.root.add(instanced);
      }
      const first = meshes[0];
      if (first !== undefined && end !== 'joint') {
        meshes.push(this.shadowFor(TRAM_CAR_LENGTH, TRAM_WIDTH, first.instanceMatrix, count));
      }
      if (first !== undefined && (end === 'front' || end === 'rear')) {
        const lamps = this.hazardsFor(tramHazards(TRAM_CAR_LENGTH, end), first, count);
        lamps.name = `tram-${String(line)}-${end}-hazard`;
        meshes.push(lamps);
        hazards.push(lamps.geometry.getAttribute('hazard') as InstancedBufferAttribute);
      }
      if (
        this.carLights !== undefined &&
        first !== undefined &&
        (end === 'front' || end === 'rear')
      ) {
        const splats = new InstancedMesh(
          carLightGeometry(TRAM_CAR_LENGTH),
          this.carLights.material,
          count,
        );
        splats.instanceMatrix = first.instanceMatrix;
        splats.count = 0;
        splats.frustumCulled = false;
        splats.name = `tram-${String(line)}-${end}-light`;
        meshes.push(splats);
        this.lights.add(splats);
      }
      return meshes;
    });
    const fleet: Fleet = { meshes: cars.flat(), capacity, cars, hazards, doors, bodies };
    this.fleets.set(key, fleet);
    return fleet;
  }

  dispose(): void {
    this.rails?.geometry.dispose();
    this.railMaterial.dispose();
    this.clearStops();
    this.clearFleets();
    this.clearDepots();
    this.setDepotGhost(undefined);
    for (const thing of [
      this.depotMaterial,
      this.hazardMaterial,
      this.signMaterial,
      this.signMarked,
      this.poleMaterial,
      this.poleGeometry,
      this.shedBody,
      this.shedGlow,
    ]) {
      thing.dispose();
    }
    this.signMaterial.map?.dispose();
    for (const mesh of this.ghostMeshes) {
      mesh.geometry.dispose();
    }
    for (const mesh of [this.routes, this.draft]) {
      mesh?.geometry.dispose();
    }
    this.ringGeometry.dispose();
    this.busRing.geometry.dispose();
    this.busRing.material.dispose();
    this.neonMaterial.dispose();
    this.routeMaterial.dispose();
    this.draftMaterial.dispose();
    this.ringMaterial.dispose();
    this.root.removeFromParent();
    this.lights.removeFromParent();
  }

  // --- Routes ---

  /**
   * A band per line in the lane it drives, with arrows sliding the way the
   * buses go: straight down each street, curving through each junction into
   * the next. Lines sharing a lane split it.
   */
  private buildRoutes(frame: TransitFrame): void {
    if (this.routes !== undefined) {
      this.root.remove(this.routes);
      this.routes.geometry.dispose();
      this.routes = undefined;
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
    const rails = track === undefined ? undefined : railPaths(this.city, track);
    const out = new RibbonWriter();
    for (const line of frame.transit.lines) {
      const { points, half } = this.routePoints(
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
      const dim = this.selection.line !== undefined && this.selection.line !== line.id;
      const [r, g, b] = srgb(line.colour);
      const k = dim ? ROUTE_DIM : 1;
      out.path(points, half - 0.05, [r * k, g * k, b * k]);
    }
    this.routes = out.mesh(this.routeMaterial);
    this.routes.name = 'transit-routes';
    this.root.add(this.routes);
  }

  /**
   * The band's centre for a route of directed edges: down each street in its
   * lane, round each corner into the next (along `rails` where a tram line
   * has them); back to the start when `closed`.
   */
  private routePoints(
    edges: Int32Array,
    lanes: Float32Array | undefined,
    id: number,
    perLane: ReadonlyMap<number, readonly number[]> | undefined,
    closed: boolean,
    rails?: ReadonlyMap<string, Connector>,
  ): { points: PathPoint[]; half: number } {
    const { city } = this;
    const lift = STREET_LIFT + ROUTE_LIFT;
    // Lines sharing a lane split it: this line's slot, metres left of the lane's middle.
    const width = (k: number): number => ROUTE_WIDTH / (perLane?.get(edges[k] ?? 0)?.length ?? 1);
    const slot = (k: number): number => {
      const sharing = perLane?.get(edges[k] ?? 0) ?? [id];
      return (sharing.indexOf(id) - (sharing.length - 1) / 2) * width(k);
    };
    const line = routeLine(streetLanes(city), edges, lanes, slot, closed, ROUTE_STEP, rails);
    const points = line.map((p): PathPoint => ({
      x: p.x,
      y: p.y,
      z: surfaceAt(city, p.edge, p.t, p.x, p.y) + lift,
    }));
    return { points, half: width(0) / 2 };
  }

  // --- Depots ---

  private clearDepots(): void {
    if (this.depots !== undefined) {
      this.root.remove(this.depots);
      this.depots.geometry.dispose();
      this.depots = undefined;
    }
    this.signs.clear();
    for (const mesh of this.shedMeshes) {
      mesh.geometry.dispose();
    }
    this.shedMeshes = [];
    this.sheds.clear();
    for (const door of this.doors) {
      door.material.dispose();
    }
    this.doors = [];
  }

  /** A glowing band round the lot, `half` either side of its edge, just over the ground. */
  private lotBand(out: RibbonWriter, lot: number, half: number, colour: readonly number[]): void {
    const { polygons } = this.city.lots;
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
        (x, y) => ground(this.city, x, y) + 0.5,
        colour as [number, number, number],
      );
    }
  }

  /**
   * Each depot: its lot ringed in light, a bus garage on it with its bay
   * door facing the gate, a drive from the door to the street, and a sign
   * on a pylon beside the drive, the picked one pink.
   */
  private buildDepots(frame: TransitFrame): void {
    this.clearDepots();
    const list = frame.transit.depots ?? [];
    if (list.length === 0) {
      return;
    }
    const out = new RibbonWriter();
    for (const depot of list) {
      const marked = depot.id === this.selection.depot;
      const colour = srgb(marked ? STOP_MARKED : DEPOT_COLOUR);
      this.lotBand(out, depot.lot, 0.6, colour);
      const len = Math.hypot(depot.gateX - depot.x, depot.gateY - depot.y) || 1;
      const ux = (depot.gateX - depot.x) / len;
      const uy = (depot.gateY - depot.y) / len;
      const shed = this.buildShed(depot, ux, uy);
      // The drive runs from the door to the kerb; the pylon stands beside
      // it, just off the street, where buses don't drive through it.
      const back = halfWidth(this.city, depot.edge) + 1;
      const kx = depot.gateX - ux * back;
      const ky = depot.gateY - uy * back;
      const aside = DOOR_WIDTH / 2 + 3;
      const px = kx - ux * 1.5 - uy * aside;
      const py = ky - uy * 1.5 + ux * aside;
      out.strip(
        [
          [depot.x + ux * shed, depot.y + uy * shed],
          [kx, ky],
        ],
        1.2,
        0,
        (x, y) => ground(this.city, x, y) + 0.5,
        colour.map((c) => c * 0.5) as [number, number, number],
      );
      const z = ground(this.city, px, py);
      const pole = new Mesh(this.poleGeometry, this.poleMaterial);
      pole.position.set(px, py, z + PYLON_HEIGHT / 2);
      const sign = new Sprite(marked ? this.signMarked : this.signMaterial);
      sign.position.set(px, py, z + PYLON_HEIGHT + SIGN_HEIGHT / 2);
      sign.scale.set(SIGN_WIDTH, SIGN_HEIGHT, 1);
      this.signs.add(pole, sign);
    }
    this.depots = out.mesh(this.depotMaterial);
    this.depots.name = 'depot-lots';
    this.root.add(this.depots);
  }

  /** The depot's garage; returns how far its front stands from the lot centre. */
  private buildShed(
    depot: { readonly lot: number; readonly x: number; readonly y: number; readonly z: number },
    ux: number,
    uy: number,
  ): number {
    const { polygons } = this.city.lots;
    const [begin, end] = polygonRange(polygons, depot.lot);
    const ring: [number, number][] = [];
    for (let k = begin; k < end; k++) {
      ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
    }
    const fit = fitShed(ring, depot.x, depot.y, ux, uy);
    let base = ground(this.city, depot.x, depot.y);
    for (const a of [-1, 1]) {
      for (const c of [-1, 1]) {
        base = Math.min(
          base,
          ground(
            this.city,
            depot.x + ux * fit.halfLength * a - uy * fit.halfWidth * c,
            depot.y + uy * fit.halfLength * a + ux * fit.halfWidth * c,
          ),
        );
      }
    }
    const shed = buildShed(fit, { x: depot.x, y: depot.y, z: depot.z, ux, uy, base });
    const level = uniform(DOOR_IDLE);
    const doorMaterial = new MeshBasicNodeMaterial();
    doorMaterial.colorNode = attribute('color', 'vec3').mul(level);
    doorMaterial.side = DoubleSide;
    for (const [part, material, name] of [
      [shed.body, this.shedBody, 'body'],
      [shed.glow, this.shedGlow, 'glow'],
      [shed.door, doorMaterial, 'door'],
    ] as const) {
      const mesh = new Mesh(trianglesGeometry(part), material);
      mesh.name = `depot-shed-${name}`;
      this.sheds.add(mesh);
      this.shedMeshes.push(mesh);
    }
    this.doors.push({ x: shed.doorX, y: shed.doorY, level, material: doorMaterial });
    return shed.front;
  }

  /** Rings the lot the Depot tool would take; undefined hides it. */
  setDepotGhost(ghost: DepotGhost | undefined): void {
    if (ghost?.lot === this.ghostLot) {
      return;
    }
    this.ghostLot = ghost?.lot;
    if (this.depotGhost !== undefined) {
      this.root.remove(this.depotGhost);
      this.depotGhost.geometry.dispose();
      this.depotGhost = undefined;
    }
    if (ghost === undefined) {
      return;
    }
    const out = new RibbonWriter();
    this.lotBand(out, ghost.lot, 0.9, srgb(DEPOT_GHOST));
    this.depotGhost = out.mesh(this.draftMaterial);
    this.depotGhost.name = 'depot-ghost';
    this.depotGhost.renderOrder = 10;
    this.root.add(this.depotGhost);
  }

  // --- Stops ---

  private clearStops(): void {
    for (const mesh of this.shelters) {
      this.root.remove(mesh);
      mesh.geometry.dispose();
    }
    this.shelters = [];
    if (this.rings !== undefined) {
      this.root.remove(this.rings);
      this.rings.dispose();
      this.rings = undefined;
    }
  }

  /**
   * Where a shelter stands for a stop at (x, y) on the centre line of
   * `edge`: on the kerb `side` of it (1 right of from → to, -1 left),
   * facing the road.
   */
  private shelterAt(
    edge: number,
    t: number,
    cx: number,
    cy: number,
    side: number,
    out: Matrix4,
  ): Matrix4 {
    const { city } = this;
    const a = city.edges.from[edge] ?? 0;
    const b = city.edges.to[edge] ?? 0;
    const dx = (city.nodes.x[b] ?? 0) - (city.nodes.x[a] ?? 0);
    const dy = (city.nodes.y[b] ?? 0) - (city.nodes.y[a] ?? 0);
    const len = Math.hypot(dx, dy) || 1;
    const nx = (dy / len) * side;
    const ny = (-dx / len) * side;
    const reach = halfWidth(city, edge) + SHELTER_SETBACK;
    const x = cx + nx * reach;
    const y = cy + ny * reach;
    // The model's road is at +y: turn it to face back across the street.
    this.turn.setFromAxisAngle(this.up, Math.atan2(nx, -ny));
    this.at.set(x, y, surfaceAt(city, edge, t, x, y) + STREET_LIFT);
    return out.compose(this.at, this.turn, this.one);
  }

  /**
   * The stop the Stop tool would place: a shelter on the kerb under the
   * cursor, so the player picks the side. Undefined hides it.
   */
  setGhost(ghost: StopGhost | undefined): void {
    if (ghost === undefined) {
      if (this.ghost !== undefined) {
        this.ghost.visible = false;
      }
      return;
    }
    if (this.ghost === undefined) {
      this.ghost = new Group();
      this.ghost.name = 'stop-ghost';
      for (const [name, mesh] of this.shelterModel.parts) {
        if (mesh.vertexCount > 0) {
          const part = new Mesh(toGeometry(mesh), this.materials[name].material);
          this.ghostMeshes.push(part);
          this.ghost.add(part);
        }
      }
      this.ghost.matrixAutoUpdate = false;
      this.root.add(this.ghost);
    }
    this.shelterAt(ghost.edge, ghost.t, ghost.x, ghost.y, ghost.side, this.ghost.matrix);
    this.ghost.matrixWorldNeedsUpdate = true;
    this.ghost.visible = true;
  }

  /** A shelter on the stop's kerb and a ring on the road. */
  private buildStops(frame: TransitFrame): void {
    this.clearStops();
    const { stops } = frame.transit;
    if (stops.length === 0) {
      return;
    }
    const matrices: Matrix4[] = [];
    for (const stop of stops) {
      matrices.push(this.shelterAt(stop.edge, stop.t, stop.x, stop.y, stop.side, new Matrix4()));
    }
    for (const [name, mesh] of this.shelterModel.parts) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const instanced = new InstancedMesh(
        toGeometry(mesh),
        this.materials[name].material,
        matrices.length,
      );
      matrices.forEach((m, i) => {
        instanced.setMatrixAt(i, m);
      });
      instanced.computeBoundingSphere();
      instanced.name = `stop-${name}`;
      this.shelters.push(instanced);
      this.root.add(instanced);
    }
    this.rings = new InstancedMesh(this.ringGeometry, this.ringMaterial, stops.length);
    this.rings.instanceMatrix.setUsage(DynamicDrawUsage);
    this.rings.frustumCulled = false;
    this.rings.name = 'stop-rings';
    this.root.add(this.rings);
  }

  /** Rings swell with the crowd waiting; the selected stop's is pink. */
  private paintRings(frame: TransitFrame): void {
    const rings = this.rings;
    if (rings === undefined) {
      return;
    }
    const colour = new Color();
    const plain = srgb(STOP_RING);
    const marked = srgb(STOP_MARKED);
    frame.transit.stops.forEach((stop, i) => {
      const waiting = frame.stopWaiting[i] ?? 0;
      const size = RING_RADIUS * (1 + 0.9 * Math.sqrt(Math.min(waiting, 80) / 80));
      const z = surfaceAt(this.city, stop.edge, stop.t, stop.x, stop.y) + STREET_LIFT + 0.2;
      this.matrix.makeScale(size, size, 1).setPosition(stop.x, stop.y, z);
      rings.setMatrixAt(i, this.matrix);
      const [r, g, b] = stop.id === this.selection.stop ? marked : plain;
      rings.setColorAt(i, colour.setRGB(r * 1.4, g * 1.4, b * 1.4));
    });
    rings.count = frame.transit.stops.length;
    rings.instanceMatrix.needsUpdate = true;
    if (rings.instanceColor !== null) {
      rings.instanceColor.needsUpdate = true;
    }
  }

  // --- Buses ---

  private clearFleets(): void {
    for (const fleet of this.fleets.values()) {
      dropFleet(fleet);
    }
    this.fleets.clear();
  }

  /** The bus model in each line's livery, with room for its buses. */
  private fleetFor(line: number, colour: number, needed: number): Fleet | undefined {
    const existing = this.fleets.get(line);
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
        this.materials[name].material,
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
      this.root.add(instanced);
    }
    const bodies = [meshes.map((m) => m.geometry)];
    const first = meshes[0];
    const hazards: InstancedBufferAttribute[] = [];
    if (first !== undefined) {
      meshes.push(this.shadowFor(BUS_LENGTH, BUS_WIDTH, first.instanceMatrix, capacity));
      const lamps = this.hazardsFor(busHazards(BUS_LENGTH), first, capacity);
      lamps.name = `bus-${String(line)}-hazard`;
      meshes.push(lamps);
      hazards.push(lamps.geometry.getAttribute('hazard') as InstancedBufferAttribute);
    }
    if (this.carLights !== undefined && first !== undefined) {
      // Headlights and taillights on the road, moving with the bus.
      const splats = new InstancedMesh(
        carLightGeometry(BUS_LENGTH),
        this.carLights.material,
        capacity,
      );
      splats.instanceMatrix = first.instanceMatrix;
      splats.count = 0;
      splats.frustumCulled = false;
      splats.name = `bus-${String(line)}-light`;
      meshes.push(splats);
      this.lights.add(splats);
    }
    const doors = new DoorSet(
      model,
      capacity,
      this.materials,
      this.root,
      `bus-${String(line)}`,
      this.carLights,
      this.lights,
    );
    const fleet = { meshes, capacity, hazards, doors: [doors], bodies };
    this.fleets.set(line, fleet);
    return fleet;
  }

  /** A fleet's hazard lamps, moving with `first` (sharing its matrices), each instance lit by its `hazard`. */
  private hazardsFor(lamps: MeshData, first: InstancedMesh, capacity: number): InstancedMesh {
    const geometry = toGeometry(lamps);
    geometry.setAttribute('hazard', new InstancedBufferAttribute(new Float32Array(capacity), 1));
    const mesh = new InstancedMesh(geometry, this.hazardMaterial, capacity);
    mesh.instanceMatrix = first.instanceMatrix;
    mesh.count = 0;
    mesh.frustumCulled = false;
    this.root.add(mesh);
    return mesh;
  }

  private setBuses(frame: TransitFrame, now: number): void {
    if (this.frameNumber > 0) {
      const gap = Math.min(Math.max(now - this.frameTime, 8), 1000);
      this.frameGap += (gap - this.frameGap) * 0.3;
    }
    const alpha = Math.min(1, Math.max(0, (now - this.frameTime) / this.frameGap));
    this.frameTime = now;
    this.frameNumber++;
    const stamp = this.frameNumber;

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
    for (const line of [...this.fleets.keys()]) {
      const own = line >= TRAM_KEY - 1 ? line - TRAM_KEY : line;
      if (!perLine.has(line) || !colours.has(own)) {
        const fleet = this.fleets.get(line);
        if (fleet !== undefined) {
          dropFleet(fleet);
        }
        this.fleets.delete(line);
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
      const g = this.glides.get(id);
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
        // A bus standing at a stop keeps facing the way it was.
        const moved = Math.hypot(x - g.tx, y - g.ty) > 0.05;
        Object.assign(g, { tx: x, ty: y, tz: z, th: moved ? h : g.th, seen: stamp, hazard });
      } else {
        this.glides.set(id, {
          fx: x,
          fy: y,
          fz: z,
          fh: h,
          tx: x,
          ty: y,
          tz: z,
          th: h,
          line,
          seen: stamp,
          hazard,
          ...(cars !== undefined && { cf: cars, ct: cars }),
          open: hazard ? 1 : 0,
        });
      }
    }
    for (const [id, g] of this.glides) {
      if (g.seen !== stamp) {
        this.glides.delete(id);
      }
    }
    this.update(now);
  }
}

/** Removes a fleet's meshes from the scene and frees their geometry. */
function dropFleet(fleet: Fleet): void {
  for (const mesh of [...fleet.meshes, ...fleet.doors.flatMap((d) => d.meshes)]) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
  }
}

interface PathPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Collects flat strips of quads with a colour per vertex, plus `along`
 * (metres down the strip from `start`) and `across` (-1 right to 1 left)
 * for the arrows.
 */
class RibbonWriter {
  private readonly positions: number[] = [];
  private readonly colours: number[] = [];
  private readonly alongs: number[] = [];
  private readonly acrosses: number[] = [];
  private readonly index: number[] = [];

  /**
   * A strip `half` either side of the polyline, shifted `offset` to its
   * left; `z(x, y, t)` is the height at each point, t from 0 to 1 along.
   */
  strip(
    points: readonly (readonly [number, number])[],
    half: number,
    offset: number,
    z: (x: number, y: number, t: number) => number,
    colour: readonly [number, number, number],
    start = 0,
    length = 0,
  ): void {
    const n = points.length;
    for (let i = 0; i < n; i++) {
      const [x, y] = points[i] ?? [0, 0];
      const [px, py] = points[Math.max(0, i - 1)] ?? [x, y];
      const [qx, qy] = points[Math.min(n - 1, i + 1)] ?? [x, y];
      const span = Math.hypot(qx - px, qy - py) || 1;
      const nx = -(qy - py) / span;
      const ny = (qx - px) / span;
      const t = n > 1 ? i / (n - 1) : 0;
      const v = this.positions.length / 3;
      for (const side of [1, -1]) {
        const sx = x + nx * (offset + side * half);
        const sy = y + ny * (offset + side * half);
        this.positions.push(sx, sy, z(sx, sy, t));
        this.colours.push(...colour);
        this.alongs.push(start + t * length);
        this.acrosses.push(side);
      }
      if (i > 0) {
        this.index.push(v - 2, v - 1, v + 1, v - 2, v + 1, v);
      }
    }
  }

  /** A strip `half` either side of a path with its own heights; `along` runs on from 0. */
  path(
    points: readonly PathPoint[],
    half: number,
    colour: readonly [number, number, number],
  ): void {
    const n = points.length;
    let along = 0;
    for (let i = 0; i < n; i++) {
      const p = points[i] ?? { x: 0, y: 0, z: 0 };
      const prev = points[Math.max(0, i - 1)] ?? p;
      const next = points[Math.min(n - 1, i + 1)] ?? p;
      const span = Math.hypot(next.x - prev.x, next.y - prev.y) || 1;
      const nx = -(next.y - prev.y) / span;
      const ny = (next.x - prev.x) / span;
      if (i > 0) {
        along += Math.hypot(p.x - prev.x, p.y - prev.y);
      }
      const v = this.positions.length / 3;
      for (const side of [1, -1]) {
        this.positions.push(p.x + nx * side * half, p.y + ny * side * half, p.z);
        this.colours.push(...colour);
        this.alongs.push(along);
        this.acrosses.push(side);
      }
      if (i > 0) {
        this.index.push(v - 2, v - 1, v + 1, v - 2, v + 1, v);
      }
    }
  }

  mesh(material: MeshBasicNodeMaterial): Mesh {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3));
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.colours), 3));
    geometry.setAttribute('along', new BufferAttribute(new Float32Array(this.alongs), 1));
    geometry.setAttribute('across', new BufferAttribute(new Float32Array(this.acrosses), 1));
    geometry.setIndex(this.index);
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
  }
}

/**
 * The route band: the line colour with dark chevrons every ARROW_SPACING
 * metres, sliding forward at ARROW_SPEED so the direction reads at a glance.
 */
function routeMaterial(glow: number): MeshBasicNodeMaterial {
  const material = glowMaterial(glow);
  const u = fract(attribute('along', 'float').sub(time.mul(ARROW_SPEED)).div(ARROW_SPACING));
  const v = abs(attribute('across', 'float'));
  // A ">" pointing forward: the tip at the middle is furthest ahead.
  const d = u.add(v.mul(0.35));
  const arrow = smoothstep(0.38, 0.42, d)
    .mul(oneMinus(smoothstep(0.58, 0.62, d)))
    .mul(oneMinus(smoothstep(0.7, 0.8, v)));
  material.colorNode = attribute('color', 'vec3').mul(mix(float(glow), float(0.12), arrow));
  return material;
}

/** Unlit, in the vertex colour times `glow`, drawn just over the street. */
function glowMaterial(glow: number): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(glow);
  material.side = DoubleSide;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -3;
  material.polygonOffsetUnits = -6;
  return material;
}

function trianglesGeometry(part: Triangles): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(part.positions), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(part.colors), 3));
  geometry.computeBoundingSphere();
  return geometry;
}

/** "DEPOT" in neon on a dark panel, for the signs. */
function signTexture(): CanvasTexture | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const g = canvas.getContext('2d');
  if (g === null) {
    return null;
  }
  g.fillStyle = '#05060c';
  g.fillRect(0, 0, 512, 128);
  g.strokeStyle = '#f4f8ff';
  g.lineWidth = 8;
  g.strokeRect(8, 8, 496, 112);
  g.font = 'bold 84px ui-monospace, Menlo, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = '#7fe9ff';
  g.shadowBlur = 16;
  g.fillStyle = '#f4f8ff';
  g.fillText('DEPOT', 256, 68);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = 'srgb';
  return texture;
}

function ground(city: City, x: number, y: number): number {
  return Math.max(heightAt(city, x, y), WATER_SURFACE);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The signed turn from angle a to angle b, the short way round. */
function angleTo(a: number, b: number): number {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}

/** Hazard lamps: their dim amber, all blinking together on the vehicles that have them on. */
function hazardMaterial(): MeshBasicNodeMaterial {
  const blink = step(0.5, fract(time.mul(HAZARD_HZ)));
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(
    float(1).add(
      attribute('hazard', 'float')
        .mul(blink)
        .mul(HAZARD_ON - 1),
    ),
  );
  return material;
}

/** The neon over a marked bus or tram, added to what's under it so it glows through. */
function neonShell(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.colorNode = markGlow();
  return material;
}
