import type { AssetBuild, AssetMaterial, MaterialName } from '@neon-transit/assets';
import { bus, busStop, srgb, toGeometry } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, LANE_CHANGE, laneAt, polygonRange, SEA_LEVEL } from '@neon-transit/core';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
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
import { abs, attribute, float, fract, mix, oneMinus, smoothstep, time, uniform } from 'three/tsl';
import type { CarLights } from './carlight.ts';
import { carLightGeometry } from './carlight.ts';
import type { Triangles } from './depot-shed.ts';
import { buildShed, DOOR_WIDTH, fitShed } from './depot-shed.ts';
import { halfWidth, STREET_LIFT, surfaceAt } from './streets.ts';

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
    }[];
    readonly lines: readonly {
      readonly id: number;
      /** 0xRRGGBB. */
      readonly colour: number;
      readonly buses: number;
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

/** The map's stop ring, and the selected one. */
const STOP_RING = 0xf4f8ff;
const STOP_MARKED = 0xff40d8;
/** Ring radius, metres, before it swells with a crowd (up to 1.9x at 80 waiting). */
const RING_RADIUS = 4.5;
/** Route band: width of one lane's band and how brightly it glows. */
const ROUTE_WIDTH = 2.4;
/** Buses drive this far right of the centre line, at most half the half-width (the sim's CAR_LANE_OFFSET). */
const LANE_OFFSET = 1.8;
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
/** Each street's band stops this far short of a junction for the corner, metres. */
const JUNCTION_TRIM = 7;
const CORNER_STEPS = 8;
/** Further than this between outputs is a jump, not a drive. */
const SNAP_DISTANCE = 60;
/** Bus length, metres: the model and its light splats. */
const BUS_LENGTH = 12;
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
const DOOR_BUSY = 2.6;
/** A bus this near the door, metres, is in the doorway. */
const DOORWAY = 9;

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
}

/** One line's buses: the bus model in its livery, a mesh per material sharing one matrix buffer. */
interface Fleet {
  readonly meshes: InstancedMesh[];
  readonly capacity: number;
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
  private draft: Mesh | undefined;
  private rings: InstancedMesh | undefined;
  private ghost: Group | undefined;
  private readonly ghostMeshes: Mesh[] = [];
  private shelters: InstancedMesh[] = [];
  private depots: Mesh | undefined;
  private depotGhost: Mesh | undefined;
  private ghostLot: number | undefined;
  private readonly signs = new Group();
  private readonly depotMaterial: MeshBasicNodeMaterial;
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
  private readonly matrix = new Matrix4();
  private readonly turn = new Quaternion();
  private readonly at = new Vector3();
  private readonly one = new Vector3(1, 1, 1);
  private readonly up = new Vector3(0, 0, 1);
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
    this.shelterModel = busStop(3);
    this.routeMaterial = routeMaterial(ROUTE_GLOW);
    this.draftMaterial = glowMaterial(DRAFT_GLOW);
    // The draft shows through buildings: it's straight between stops, not along streets.
    this.draftMaterial.depthTest = false;
    this.draftMaterial.transparent = true;
    this.draftMaterial.opacity = 0.9;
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

  /** Moves the buses to `now`. */
  update(now: number): void {
    const alpha = Math.min(1, Math.max(0, (now - this.frameTime) / this.frameGap));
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
    for (const [, g] of this.glides) {
      const fleet = this.fleets.get(g.line);
      if (fleet === undefined) {
        continue;
      }
      const slot = used.get(g.line) ?? 0;
      if (slot >= fleet.capacity) {
        continue;
      }
      used.set(g.line, slot + 1);
      const h = g.fh + angleTo(g.fh, g.th) * alpha;
      this.turn.setFromAxisAngle(this.up, h);
      this.at.set(lerp(g.fx, g.tx, alpha), lerp(g.fy, g.ty, alpha), lerp(g.fz, g.tz, alpha));
      this.drawn.push(this.at.x, this.at.y);
      this.matrix.compose(this.at, this.turn, this.one);
      fleet.meshes[0]?.setMatrixAt(slot, this.matrix);
    }
    for (const [line, fleet] of this.fleets) {
      const count = used.get(line) ?? 0;
      for (const mesh of fleet.meshes) {
        mesh.count = count;
      }
      const first = fleet.meshes[0];
      if (first !== undefined) {
        first.instanceMatrix.needsUpdate = true;
      }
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

  dispose(): void {
    this.clearStops();
    this.clearFleets();
    this.clearDepots();
    this.setDepotGhost(undefined);
    for (const thing of [
      this.depotMaterial,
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
    const out = new RibbonWriter();
    for (const line of frame.transit.lines) {
      const { points, half } = this.routePoints(line.edges, line.lanes, line.id, perLane, true);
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
   * lane, round each corner into the next; back to the start when `closed`.
   */
  private routePoints(
    edges: Int32Array,
    lanes: Float32Array | undefined,
    id: number,
    perLane: ReadonlyMap<number, readonly number[]> | undefined,
    closed: boolean,
  ): { points: PathPoint[]; half: number } {
    const { city } = this;
    const lift = STREET_LIFT + ROUTE_LIFT;
    const legs: Leg[] = [];
    edges.forEach((d, k) => {
      const e = d >> 1;
      const reverse = (d & 1) === 1;
      const a = (reverse ? city.edges.to : city.edges.from)[e] ?? 0;
      const b = (reverse ? city.edges.from : city.edges.to)[e] ?? 0;
      const ax = city.nodes.x[a] ?? 0;
      const ay = city.nodes.y[a] ?? 0;
      const length = Math.hypot((city.nodes.x[b] ?? 0) - ax, (city.nodes.y[b] ?? 0) - ay);
      if (length < 0.01) {
        return;
      }
      const sharing = perLane?.get(d) ?? [id];
      const half = halfWidth(city, e);
      const width = Math.min(ROUTE_WIDTH, half * 0.9) / sharing.length;
      const slot = (sharing.indexOf(id) - (sharing.length - 1) / 2) * width;
      const lane = Math.min(LANE_OFFSET, half / 2);
      legs.push({
        e,
        reverse,
        ax,
        ay,
        ux: ((city.nodes.x[b] ?? 0) - ax) / length,
        uy: ((city.nodes.y[b] ?? 0) - ay) / length,
        length,
        trim: Math.min(JUNCTION_TRIM, length * 0.35),
        enter: (lanes?.[2 * k] ?? lane) - slot,
        leave: (lanes?.[2 * k + 1] ?? lane) - slot,
        half: width / 2,
      });
    });
    const points: PathPoint[] = [];
    legs.forEach((leg, k) => {
      const run = leg.length - 2 * leg.trim;
      const steps = Math.max(1, Math.ceil(run / ROUTE_STEP));
      const alongs: number[] = [];
      for (let s = 0; s <= steps; s++) {
        alongs.push(leg.trim + (run * s) / steps);
      }
      // A sample where the lane change starts, so the band bends where the bus does.
      const turn = leg.length - Math.min(LANE_CHANGE, leg.length);
      if (leg.enter !== leg.leave && turn > leg.trim && turn < leg.length - leg.trim) {
        alongs.push(turn);
        alongs.sort((a, b) => a - b);
      }
      for (const along of alongs) {
        const right = laneAt(leg.enter, leg.leave, along, leg.length);
        const x = leg.ax + leg.ux * along + leg.uy * right;
        const y = leg.ay + leg.uy * along - leg.ux * right;
        const t = along / leg.length;
        points.push({ x, y, z: surfaceAt(city, leg.e, leg.reverse ? 1 - t : t, x, y) + lift });
      }
      // Round the corner into the next leg; the last leg runs into the first.
      const next = legs[(k + 1) % legs.length];
      const last = points.at(-1);
      if (
        next === undefined ||
        last === undefined ||
        legs.length < 2 ||
        (!closed && k === legs.length - 1)
      ) {
        return;
      }
      const qx = next.ax + next.ux * next.trim + next.uy * next.enter;
      const qy = next.ay + next.uy * next.trim - next.ux * next.enter;
      const tq = next.trim / next.length;
      const qz = surfaceAt(city, next.e, next.reverse ? 1 - tq : tq, qx, qy) + lift;
      const corner = cornerPoint(last.x, last.y, leg.ux, leg.uy, qx, qy, next.ux, next.uy);
      for (let s = 1; s < CORNER_STEPS; s++) {
        const f = s / CORNER_STEPS;
        const g = 1 - f;
        points.push({
          x: g * g * last.x + 2 * g * f * corner.x + f * f * qx,
          y: g * g * last.y + 2 * g * f * corner.y + f * f * qy,
          z: last.z + (qz - last.z) * f,
        });
      }
    });
    const first = points[0];
    if (closed && first !== undefined) {
      points.push(first);
    }
    return { points, half: legs[0]?.half ?? ROUTE_WIDTH / 2 };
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
      for (const mesh of fleet.meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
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
      for (const mesh of existing.meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
    }
    const capacity = Math.max(8, Math.ceil(needed * 1.5));
    const build = bus({ seed: 11, lineColor: colour, length: BUS_LENGTH });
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
    const first = meshes[0];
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
    const fleet = { meshes, capacity };
    this.fleets.set(line, fleet);
    return fleet;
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
    for (let i = 0; i < frame.busCount; i++) {
      const line = frame.busLine[i] ?? -1;
      perLine.set(line, (perLine.get(line) ?? 0) + 1);
    }
    const colours = new Map(frame.transit.lines.map((l) => [l.id, l.colour]));
    colours.set(-1, NO_LINE);
    for (const [line, count] of perLine) {
      this.fleetFor(line, colours.get(line) ?? 0xffffff, count);
    }
    for (const line of [...this.fleets.keys()]) {
      if (!perLine.has(line) || !colours.has(line)) {
        for (const mesh of this.fleets.get(line)?.meshes ?? []) {
          mesh.removeFromParent();
          mesh.geometry.dispose();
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
      const g = this.glides.get(id);
      if (
        g?.seen === stamp - 1 &&
        g.line === line &&
        Math.hypot(x - g.tx, y - g.ty) < SNAP_DISTANCE
      ) {
        // Carry on from where it's drawn now.
        g.fx = lerp(g.fx, g.tx, alpha);
        g.fy = lerp(g.fy, g.ty, alpha);
        g.fz = lerp(g.fz, g.tz, alpha);
        g.fh += angleTo(g.fh, g.th) * alpha;
        // A bus standing at a stop keeps facing the way it was.
        const moved = Math.hypot(x - g.tx, y - g.ty) > 0.05;
        Object.assign(g, { tx: x, ty: y, tz: z, th: moved ? h : g.th, seen: stamp });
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

interface PathPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** One street of a line's route, as the band draws it. */
interface Leg {
  readonly e: number;
  readonly reverse: boolean;
  readonly ax: number;
  readonly ay: number;
  /** Unit direction of travel. */
  readonly ux: number;
  readonly uy: number;
  readonly length: number;
  /** Metres cut off each end for the corner. */
  readonly trim: number;
  /** Metres right of the centre line at the start and the end. */
  readonly enter: number;
  readonly leave: number;
  readonly half: number;
}

/**
 * The control point for a corner from p heading u to q heading w: where the
 * two lanes would cross. Straight on, or turning back at a dead end, it
 * bulges forward from the middle instead.
 */
function cornerPoint(
  px: number,
  py: number,
  ux: number,
  uy: number,
  qx: number,
  qy: number,
  wx: number,
  wy: number,
): { x: number; y: number } {
  const cross = ux * wy - uy * wx;
  if (Math.abs(cross) > 0.05) {
    const s = ((qx - px) * wy - (qy - py) * wx) / cross;
    if (s > 0 && s < 2 * JUNCTION_TRIM + 20) {
      return { x: px + ux * s, y: py + uy * s };
    }
  }
  const bulge = ux * wx + uy * wy < 0 ? JUNCTION_TRIM : 0;
  return { x: (px + qx) / 2 + ux * bulge, y: (py + qy) / 2 + uy * bulge };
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
  return Math.max(heightAt(city, x, y), SEA_LEVEL);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The signed turn from angle a to angle b, the short way round. */
function angleTo(a: number, b: number): number {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}
