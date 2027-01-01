import { DepotPieces } from './transit-depots.ts';
import { StopPieces } from './transit-stops.ts';
import { RoutePieces } from './transit-routes.ts';
import { Fleets } from './transit-fleets.ts';
import type {
  AssetBuild,
  AssetMaterial,
  LightSpec,
  MaterialName,
  ShedClock,
  Vec3,
} from '@neon-transit/assets';
import {
  boundsOf,
  busStop,
  createMaterials,
  DOOR_IDLE,
  SHED_HEIGHT,
  srgb,
} from '@neon-transit/assets';
import type { Footprint } from './marker.ts';
import type { City } from '@neon-transit/core';
import { routeLine, streetLanes } from '@neon-transit/sim';
import type { Connector, ShedRect } from '@neon-transit/sim';
import type { InstancedBufferAttribute, InstancedMesh } from 'three/webgpu';
import {
  Color,
  DoubleSide,
  Euler,
  Group,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  Quaternion,
  RingGeometry,
  Vector3,
} from 'three/webgpu';
import { attribute, time } from 'three/tsl';
import { carGlow } from './agents-paint.ts';
import type { CarLights } from './carlight.ts';
import type { RailTrack } from './rails.ts';
import { VEHICLE_SHADOW_LIFT, shadowMesh } from './shadows.ts';
import { vehicleShadowShape } from './vehicle-shadow.ts';
import { pitchOf } from './grade.ts';
import { BUS_SWAY, swayStep, swayWake } from './suspension.ts';
import { STREET_LIFT, halfWidth, surfaceAt } from './streets.ts';

import type { Fleet, Glide } from './transit-parts.ts';
import {
  BUS_RING_COLOUR,
  BUS_RING_INNER,
  BUS_RING_LIFT,
  BUS_RING_OUTER,
  DEPOT_GLOW,
  DOORWAY,
  DOOR_BUSY,
  DOOR_SECONDS,
  DRAFT_DASH,
  DRAFT_GLOW,
  NEON_GROW,
  ROUTE_GLOW,
  ROUTE_LIFT,
  ROUTE_STEP,
  ROUTE_WIDTH,
  SHELTER_SETBACK,
  TRAM_CARS,
  TRAM_CAR_LENGTH,
  BUS_LENGTH,
  TRAM_KEY,
  LEVEL_KEY,
  TRANSIT_DEFAULT_DETAIL,
  TRANSIT_INTERIOR_DETAIL,
  transitDetail,
  TRAM_PER_KIND,
} from './transit-parts.ts';
import type { PathPoint } from './transit-draw.ts';
import {
  RibbonWriter,
  angleTo,
  glowMaterial,
  ground,
  hazardMaterial,
  lerp,
  neonShell,
  routeMaterial,
} from './transit-draw.ts';

/** A draw key no ghost or lot list matches, so the next one redraws, even a hide. */
const STALE = '\0stale';

/** Half the width of the Track tool's ghost lines, metres: about a track bed's. */
const TRACK_GHOST_HALF = 0.9;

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
    /** Depots: the lots taken, the shed's centre and rectangle, its access road, where that meets the street (the gate) and where it ends at the shed (the door). */
    readonly depots?:
      | readonly {
          readonly id: number;
          /** What it keeps; buses when missing. */
          readonly mode?: 'bus' | 'tram' | undefined;
          /** The lot it was placed at, and every lot it takes. */
          readonly lot: number;
          readonly lots: readonly number[];
          /** Line ids that have it as home. */
          readonly lines?: readonly number[] | undefined;
          readonly shed: ShedRect;
          readonly x: number;
          readonly y: number;
          /** The floor's height: buses park here, inside the garage. */
          readonly z: number;
          readonly road: number;
          readonly gateX: number;
          readonly gateY: number;
          readonly endX: number;
          readonly endY: number;
        }[]
      | undefined;
    /** Tram track laid, drawn as rails. */
    readonly track?: RailTrack | undefined;
  };
  /** The sim's tick, for the depots' clocks; they stand still without it. */
  readonly tick?: number | undefined;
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
  /** 1 with its brake lights on (the sim's busBraking). */
  readonly busBraking?: Uint8Array | undefined;
  /**
   * Per vehicle, its cars as x, y, z, heading each (the sim's tramCars):
   * a tram is drawn car by car so it bends at its joints.
   */
  readonly tramCars?: Float32Array | undefined;
  /** Per vehicle, bit c set while its car c is still inside the depot's shed: not drawn (the sim's tramInShed). */
  readonly tramInShed?: Uint8Array | undefined;
}

/** A line being drawn: straight between its stops so far. */
/** A depot as a frame gives it. */
export type FrameDepot = NonNullable<TransitFrame['transit']['depots']>[number];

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

/** The lots the Depot tool would take, and where its access road would run (metres), if known. */
export interface DepotGhost {
  readonly lots: readonly number[];
  /** Where the road would leave the street, and where it would end inside the lot. */
  readonly junction?: { readonly x: number; readonly y: number } | undefined;
  readonly end?: { readonly x: number; readonly y: number } | undefined;
}

/** The Track tool's ghost: lines along lanes and link curves (city metres), each in its colour. */
export interface TrackGhost {
  readonly lines: readonly {
    readonly points: readonly { readonly x: number; readonly y: number }[];
    readonly colour: number;
  }[];
}

export interface TransitSelection {
  readonly line?: number | undefined;
  readonly stop?: number | undefined;
  readonly depot?: number | undefined;
  /** A bus by id: a ring hangs over it, seen through buildings. */
  readonly bus?: number | undefined;
}

export class TransitLayer {
  readonly depotsOf = new DepotPieces(this);
  readonly stopsOf = new StopPieces(this);
  readonly routesOf = new RoutePieces(this);
  readonly fleetsOf = new Fleets(this);
  readonly root = new Group();
  /** The buses' light splats, city space, drawn into the car light map (see carlight.ts). */
  readonly lights = new Group();
  city: City;
  readonly carLights: CarLights | undefined;
  readonly materials: Readonly<Record<MaterialName, AssetMaterial>>;
  readonly routeMaterial: MeshBasicNodeMaterial;
  readonly draftMaterial: MeshBasicNodeMaterial;
  readonly ringMaterial: MeshBasicNodeMaterial;
  readonly ringGeometry = new RingGeometry(0.78, 1, 32);
  readonly shelterModel: AssetBuild;
  shelterBox: ReturnType<typeof boundsOf> | undefined;
  routes: Mesh | undefined;
  rails: Mesh | undefined;
  readonly railMaterial: MeshBasicNodeMaterial;
  draft: Mesh | undefined;
  rings: InstancedMesh | undefined;
  ghost: Group | undefined;
  readonly ghostMeshes: Mesh[] = [];
  shelters: InstancedMesh[] = [];
  depots: Mesh | undefined;
  depotGhost: Mesh | undefined;
  trackGhost: Mesh | undefined;
  trackGhostKey: string | undefined;
  /** What the ghost shows now (its lot and road), so an unchanged one isn't rebuilt. */
  ghostKey: string | undefined;
  /** The lots a depot could go on, lit faintly while the Depot tool is out, and which they are. */
  depotOpen: Mesh | undefined;
  openKey: string | undefined;
  readonly depotMaterial: MeshBasicNodeMaterial;
  readonly hazardMaterial = hazardMaterial();
  readonly busGlow = carGlow(time);
  /** The depots' own set of the city's materials: the view lights it as it does the buildings. */
  readonly depotMaterials = createMaterials();
  readonly sheds = new Group();
  /** What the depots' yards light, and a count that goes up when it changes. */
  depotLights: readonly LightSpec[] = [];
  depotLightsVersion = 0;
  shedMeshes: Mesh[] = [];
  /** Each shed's door light, brightened while a bus is in the doorway. */
  doors: {
    x: number;
    y: number;
    level: { value: number };
    material: MeshBasicNodeMaterial;
  }[] = [];
  /** Each shed's clock hands, turned to the sim's time, about the shed's origin. */
  clocks: { clock: ShedClock; origin: Vec3; hour: Mesh; minute: Mesh }[] = [];
  /** Where the buses are drawn this frame, x y pairs, for the door lights. */
  readonly drawn: number[] = [];
  readonly fleets = new Map<number, Fleet>();
  readonly glides = new Map<number, Glide>();
  version = -1;
  selection: TransitSelection = {};
  selectedBus: number | undefined;
  last: TransitFrame | undefined;
  frameNumber = 0;
  frameTime = 0;
  frameGap = 100;
  /** When update() last ran, ms, to move the doors by. */
  lastUpdate: number | undefined;
  /** Counts update() calls, to wake a bus's springs when it comes near (see Glide.swayedAt). */
  private updates = 0;
  /** The camera update() was last given, for the updates set() makes. */
  eye: readonly [number, number, number] | undefined;
  readonly matrix = new Matrix4();
  readonly turn = new Quaternion();
  readonly tilt = new Euler();
  /** placeTram's cars where they are drawn this frame, x, y, z, heading each. */
  readonly tramPose = new Float32Array(4 * TRAM_CARS);
  readonly at = new Vector3();
  readonly one = new Vector3(1, 1, 1);
  readonly none = new Vector3(0, 0, 0);
  readonly grow = new Vector3(NEON_GROW, NEON_GROW, NEON_GROW);
  readonly up = new Vector3(0, 0, 1);
  /** A bus or tram to draw in neon (a citizen's ride); undefined for none. */
  marked: number | undefined;
  /** Neon shells over the marked vehicle's parts, reused frame to frame. */
  readonly neon = new Group();
  readonly neonMaterial = neonShell();
  neonUsed = 0;
  readonly busRing = new Mesh(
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
    this.sheds.name = 'depot-sheds';
    this.root.add(this.sheds);
  }

  /** The city was edited (a depot's road): routes, stops and depots are drawn on it again. */
  setCity(city: City): void {
    this.city = city;
    this.version = -1;
    // Not undefined: that reads as "nothing drawn" and a hide would leave the old rings up.
    this.ghostKey = STALE;
    this.openKey = STALE;
    this.setTrackGhost(undefined);
    if (this.last !== undefined) {
      this.set(this.last, performance.now());
    }
    // The next output draws again: the edited city's simulation may give the version this had.
    this.version = -1;
  }

  /** Takes a sim output, `now` in milliseconds (performance.now()). */
  set(frame: TransitFrame, now: number): void {
    this.last = frame;
    if (frame.transit.version !== this.version) {
      this.version = frame.transit.version;
      this.routesOf.buildRoutes(frame);
      this.routesOf.buildRails(frame);
      this.stopsOf.buildStops(frame);
      this.depotsOf.buildDepots(frame);
    }
    this.stopsOf.paintRings(frame);
    this.fleetsOf.setBuses(frame, now);
    if (frame.tick !== undefined) {
      this.depotsOf.setClocks(frame.tick);
    }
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
      this.routesOf.buildRoutes(this.last);
      this.stopsOf.paintRings(this.last);
      this.depotsOf.buildDepots(this.last);
    }
  }

  /** A bus or tram's footprint at `now` for the selection marker; undefined when it isn't on the road. */
  footprintOf(id: number, now: number): Footprint | undefined {
    const g = this.glides.get(id);
    if (g === undefined) {
      return undefined;
    }
    const alpha = Math.min(1, Math.max(0, (now - this.frameTime) / this.frameGap));
    const ct = g.ct;
    const cf = g.cf ?? ct;
    if (ct !== undefined && cf !== undefined && ct.length >= 8) {
      const n = Math.floor(ct.length / 4);
      const car = (c: number, k: number) => lerp(cf[c * 4 + k] ?? 0, ct[c * 4 + k] ?? 0, alpha);
      const ax = car(0, 0);
      const ay = car(0, 1);
      const bx = car(n - 1, 0);
      const by = car(n - 1, 1);
      return {
        x: (ax + bx) / 2,
        y: (ay + by) / 2,
        z: (car(0, 2) + car(n - 1, 2)) / 2,
        h: Math.atan2(ay - by, ax - bx),
        length: Math.hypot(ax - bx, ay - by) + TRAM_CAR_LENGTH,
        width: 2.65,
        height: 3.6,
      };
    }
    return {
      x: lerp(g.fx, g.tx, alpha),
      y: lerp(g.fy, g.ty, alpha),
      z: lerp(g.fz, g.tz, alpha),
      h: g.fh + angleTo(g.fh, g.th) * alpha,
      length: BUS_LENGTH,
      width: 2.55,
      height: 3.3,
    };
  }

  /** A stop's shelter footprint, by stop id. */
  stopFootprint(id: number): Footprint | undefined {
    const stop = this.last?.transit.stops.find((s) => s.id === id);
    if (stop === undefined) {
      return undefined;
    }
    this.shelterAt(stop.edge, stop.t, stop.x, stop.y, stop.side, this.matrix);
    const e = this.matrix.elements;
    this.shelterBox ??= boundsOf(this.shelterModel);
    const { min, max } = this.shelterBox;
    const h = Math.atan2(e[1], e[0]);
    // The model's box may sit off its origin: centre on the box.
    const mx = (min[0] + max[0]) / 2;
    const my = (min[1] + max[1]) / 2;
    return {
      x: e[12] + mx * Math.cos(h) - my * Math.sin(h),
      y: e[13] + mx * Math.sin(h) + my * Math.cos(h),
      z: e[14],
      h,
      length: max[0] - min[0],
      width: max[1] - min[1],
      height: max[2] - min[2],
    };
  }

  /** A depot's shed as a footprint, for the teal marker a picked building gets. */
  depotFootprint(id: number): Footprint | undefined {
    const depot = this.last?.transit.depots?.find((d) => d.id === id);
    if (depot === undefined) {
      return undefined;
    }
    const { x, y, dx, dy, width, depth } = depot.shed;
    return {
      x,
      y,
      z: ground(this.city, x, y),
      h: Math.atan2(dy, dx),
      length: depth,
      width,
      height: SHED_HEIGHT,
    };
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

  /**
   * A fleet's contact shadows (see vehicle-shadow.ts), on its matrices, day
   * and night; removed with the fleet's meshes.
   */
  shadowFor(
    build: AssetBuild,
    matrices: InstancedBufferAttribute,
    capacity: number,
  ): InstancedMesh {
    const shape = vehicleShadowShape(build, VEHICLE_SHADOW_LIFT, 0.4);
    const mesh = shadowMesh(shape, matrices, capacity);
    mesh.visible = true;
    // The fleet's meshes are dropped with their geometry; the material goes with it.
    mesh.addEventListener('removed', () => {
      shape.material.dispose();
    });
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
    this.updates++;
    for (const fleet of this.fleets.values()) {
      for (const doors of fleet.doors) {
        doors.begin();
      }
    }
    const seen = eye ?? this.eye;
    this.eye = seen;
    const used = new Map<number, number>();
    this.drawn.length = 0;
    const picked = this.selectedBus === undefined ? undefined : this.glides.get(this.selectedBus);
    this.busRing.visible = false;
    if (picked !== undefined) {
      this.busRing.position.set(
        lerp(picked.fx, picked.tx, alpha),
        lerp(picked.fy, picked.ty, alpha),
        lerp(picked.fz, picked.tz, alpha) + BUS_RING_LIFT,
      );
    }
    this.stopsOf.updateBadges(seen);
    this.neonUsed = 0;
    for (const g of this.glides.values()) {
      if (seen !== undefined) {
        // A tram is as close as its nearest car.
        let d = Math.hypot(g.tx - seen[0], g.ty - seen[1], g.tz - seen[2]);
        for (let c = 0; g.ct !== undefined && c + 2 < g.ct.length; c += 4) {
          const x = g.ct[c] ?? 0;
          const y = g.ct[c + 1] ?? 0;
          const z = g.ct[c + 2] ?? 0;
          d = Math.min(d, Math.hypot(x - seen[0], y - seen[1], z - seen[2]));
        }
        g.level = transitDetail(d, g.level);
      }
      const level = g.level ?? TRANSIT_DEFAULT_DETAIL;
      const far = g.ct !== undefined ? TRAM_KEY + g.line : g.line;
      const key = level * LEVEL_KEY + far;
      // Interiors through open doors only at high and nearer.
      const near = level <= TRANSIT_INTERIOR_DETAIL;
      const fleet = this.fleets.get(key);
      if (fleet === undefined) {
        continue;
      }
      const slot = used.get(key) ?? 0;
      if (slot >= fleet.capacity) {
        continue;
      }
      used.set(key, slot + 1);
      fleet.hazards.forEach((lit) => (lit.array[slot] = g.hazard ? 1 : 0));
      fleet.tramBrakes.forEach((lit) => (lit.array[slot] = g.brake ? 1 : 0));
      if (fleet.brakes !== undefined) fleet.brakes.array[slot * 3] = g.braking ? 1 : 0;
      g.open = Math.min(1, Math.max(0, g.open + ((g.hazard ? 1 : -1) * dt) / DOOR_SECONDS));
      if (g.ct !== undefined && fleet.cars !== undefined) {
        this.placeTram(g, fleet, slot, alpha, near, false);
        continue;
      }
      const h = g.fh + angleTo(g.fh, g.th) * alpha;
      // Near ones ride their springs (suspension.ts); the rest sit level on the road.
      let pitch = 0;
      let roll = 0;
      let heave = 0;
      if (near) {
        const rise = alpha < 1 ? (g.tz - g.fz) / (this.frameGap / 1000) : 0;
        if (g.swayedAt !== this.updates - 1) {
          swayWake(g.sway, 0, rise);
        }
        g.swayedAt = this.updates;
        swayStep(BUS_SWAY, g.sway, 0, dt, rise);
        [pitch, roll, heave] = [g.sway[0] ?? 0, g.sway[2] ?? 0, g.sway[4] ?? 0];
      }
      this.face(h, lerp(g.fp, g.tp, alpha) + pitch, roll);
      this.at.set(
        lerp(g.fx, g.tx, alpha),
        lerp(g.fy, g.ty, alpha),
        lerp(g.fz, g.tz, alpha) + heave,
      );
      this.drawn.push(this.at.x, this.at.y);
      this.matrix.compose(this.at, this.turn, this.one);
      fleet.meshes[0]?.setMatrixAt(slot, this.matrix);
      fleet.doors[0]?.add(this.matrix, g.open, -1, near);
    }
    this.neon.children.forEach((mesh, k) => {
      mesh.visible = k < this.neonUsed;
    });
    for (const [line, fleet] of this.fleets) {
      for (const doors of fleet.doors) {
        doors.end();
      }
      const count = used.get(line) ?? 0;
      const lit = [...fleet.hazards, ...fleet.tramBrakes, ...(fleet.brakes ? [fleet.brakes] : [])];
      lit.forEach((attribute) => (attribute.needsUpdate = true));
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

  /** Sets `turn` to face `heading`, tilted nose up by `pitch` and leaning right side down by `roll` (radians). */
  private face(heading: number, pitch: number, roll = 0): void {
    this.turn.setFromEuler(this.tilt.set(roll, -pitch, heading, 'ZYX'));
  }

  /** Tram `slot`'s cars, each between its from and to place: the cab first, then the middles, then the rear cab. */
  placeTram(
    g: Glide,
    fleet: Fleet,
    slot: number,
    alpha: number,
    near: boolean,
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
    }
    for (let c = 0; c < TRAM_CARS; c++) {
      const o = 4 * c;
      // Each car tilts to the climb from the one behind it to the one in front (cab first).
      const ahead = 4 * Math.max(c - 1, 0);
      const behind = 4 * Math.min(c + 1, TRAM_CARS - 1);
      const run = Math.hypot(
        (pose[ahead] ?? 0) - (pose[behind] ?? 0),
        (pose[ahead + 1] ?? 0) - (pose[behind + 1] ?? 0),
      );
      const rise = (pose[ahead + 2] ?? 0) - (pose[behind + 2] ?? 0);
      this.face(pose[o + 3] ?? 0, run > 0.1 ? pitchOf(rise, run) : 0);
      this.at.set(pose[o] ?? 0, pose[o + 1] ?? 0, pose[o + 2] ?? 0);
      const hidden = (g.inShed & (1 << c)) !== 0;
      // A car still in the shed isn't drawn: its instance is scaled to nothing.
      this.matrix.compose(this.at, this.turn, hidden ? this.none : this.one);
      const kind = c === 0 ? 0 : c === TRAM_CARS - 1 ? 2 : 1;
      const index = kind === 1 ? slot * (TRAM_CARS - 2) + c - 1 : slot;
      cars[kind]?.[0]?.setMatrixAt(index, this.matrix);
      if (hidden) {
        continue;
      }
      this.drawn.push(this.at.x, this.at.y);
      if (marked) {
        this.routesOf.shell(fleet.bodies[kind]);
      }
      fleet.doors[kind]?.add(this.matrix, g.open, -1, near);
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
      const run = Math.hypot(
        (pose[a] ?? 0) - (pose[b] ?? 0),
        (pose[a + 1] ?? 0) - (pose[b + 1] ?? 0),
      );
      const rise = (pose[a + 2] ?? 0) - (pose[b + 2] ?? 0);
      this.face(ha + angleTo(ha, hb) / 2, run > 0.1 ? pitchOf(rise, run) : 0);
      const hidden = (g.inShed & (3 << c)) !== 0;
      this.matrix.compose(this.at, this.turn, hidden ? this.none : this.one);
      cars[3]?.[0]?.setMatrixAt(slot * (TRAM_CARS - 1) + c, this.matrix);
      if (marked && !hidden) {
        this.routesOf.shell(fleet.bodies[3]);
      }
    }
  }

  dispose(): void {
    this.rails?.geometry.dispose();
    this.railMaterial.dispose();
    this.stopsOf.clearStops();
    this.fleetsOf.clearFleets();
    this.depotsOf.clearDepots();
    this.depotsOf.setDepotGhost(undefined);
    this.depotsOf.setDepotOpen(undefined);
    this.setTrackGhost(undefined);
    const own = [this.depotMaterial, this.hazardMaterial, this.fleetsOf.brakeLamps, this.busGlow];
    for (const thing of own) {
      thing.dispose();
    }
    for (const { material } of Object.values(this.depotMaterials)) {
      material.dispose();
    }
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
   * The band's centre for a route of directed edges: down each street in its
   * lane, round each corner into the next (along `rails` where a tram line
   * has them); back to the start when `closed`.
   */
  routePoints(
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

  // --- Stops ---

  /**
   * Where a shelter stands for a stop at (x, y) on the centre line of
   * `edge`: on the kerb `side` of it (1 right of from → to, -1 left),
   * facing the road.
   */
  shelterAt(edge: number, t: number, cx: number, cy: number, side: number, out: Matrix4): Matrix4 {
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

  // --- Buses ---

  setDepotGhost(ghost: DepotGhost | undefined): void {
    this.depotsOf.setDepotGhost(ghost);
  }

  /** Lights the lots a depot could go on, faintly; undefined hides them. */
  setDepotOpen(lots: readonly number[] | undefined): void {
    this.depotsOf.setDepotOpen(lots);
  }

  setGhost(ghost: StopGhost | undefined): void {
    this.stopsOf.setGhost(ghost);
  }

  /** The Track tool's ghost: the picked lane, and what a click would lay or link; undefined hides it. */
  setTrackGhost(ghost: TrackGhost | undefined): void {
    const key = ghost === undefined ? undefined : JSON.stringify(ghost);
    if (key === this.trackGhostKey) {
      return;
    }
    this.trackGhostKey = key;
    if (this.trackGhost !== undefined) {
      this.root.remove(this.trackGhost);
      this.trackGhost.geometry.dispose();
      this.trackGhost = undefined;
    }
    if (ghost === undefined) {
      return;
    }
    const out = new RibbonWriter();
    for (const line of ghost.lines) {
      if (line.points.length > 1) {
        out.strip(
          line.points.map((p) => [p.x, p.y] as const),
          TRACK_GHOST_HALF,
          0,
          (x, y) => ground(this.city, x, y) + 0.5,
          srgb(line.colour),
        );
      }
    }
    this.trackGhost = out.mesh(this.draftMaterial);
    this.trackGhost.name = 'track-ghost';
    this.trackGhost.renderOrder = 10;
    this.root.add(this.trackGhost);
  }
}
