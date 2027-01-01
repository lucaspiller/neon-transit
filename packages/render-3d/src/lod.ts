import type { Detail } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { BufferGeometry, Object3D } from 'three/webgpu';
import { Mesh } from 'three/webgpu';
import type { PackedMesh, TileMesh } from './pack.ts';
import type { TileDone } from './buildings.ts';
import type { RoadBlock } from './roads.ts';
import type { TerrainChunk } from './terrain.ts';
import type { TexelWindow } from './lawn-mask.ts';
import type { Lamp } from './lamps.ts';
import type { RailTrack } from './rails.ts';
import type { TrafficLights } from './traffic-lights/placement.ts';
import type { FromSceneWorker, LayerJobs, ToSceneWorker } from './parts.ts';
import { buildLod, layerJobs, newSceneWorker } from './parts.ts';

/**
 * Levels of detail built on demand. A city loads with each layer's coarsest
 * level only (the overview, where it opens, sees little else); the finer ones
 * are built on worker threads for the units (building tiles, road blocks,
 * terrain chunks) the camera comes near, nearest first across every layer,
 * and kept for when it comes back, up to a cap per level.
 */

/**
 * Bytes of finer levels let into the scene per frame (dispatch), nearest first. A level goes to
 * the GPU on the main thread the first frame it is drawn, at roughly 100 MB/s, so a zoom to street
 * level (100-170 MB coming back in a second or two) froze frames for 0.1-3 s when all of it was
 * shown as it came. At least one level goes each frame, however big.
 */
const UPLOAD_BUDGET = 8_000_000;

/** A unit switches level only this far past the line, so one on it doesn't flicker. */
const DETAIL_SLACK = 0.06;

/** Distance from `eye` to the nearest point of a box (min x, y, z, max x, y, z), city space. */
export function boxDistance(
  eye: readonly [number, number, number],
  box: readonly number[],
): number {
  const gap = (axis: number): number => {
    const e = eye[axis] ?? 0;
    return Math.max((box[axis] ?? 0) - e, 0, e - (box[axis + 3] ?? 0));
  };
  return Math.hypot(gap(0), gap(1), gap(2));
}

/**
 * The level for something `distance` away that was at level `was`, given
 * where each level takes over (`from`, nearest first, from[0] = 0). Moves
 * only once past a line by DETAIL_SLACK, so one on it doesn't flicker.
 */
export function detailLevel(distance: number, was: number, from: readonly number[]): number {
  let level = was;
  while (level < from.length - 1 && distance > (from[level + 1] ?? 0) * (1 + DETAIL_SLACK)) {
    level++;
  }
  while (level > 0 && distance < (from[level] ?? 0) * (1 - DETAIL_SLACK)) {
    level--;
  }
  return level;
}

/** Debug paint per level, as the cars': green, cyan, yellow, magenta, nearest first. */
export const DETAIL_TINT: readonly (readonly [number, number, number])[] = [
  [0.1, 1, 0.1],
  [0.1, 0.8, 1],
  [1, 0.9, 0.1],
  [1, 0.1, 0.9],
];

/** A unit at a level, for a worker to build. */
export type LodJob =
  | { readonly kind: 'tile'; readonly tile: number; readonly detail: Detail }
  | { readonly kind: 'road'; readonly i: number; readonly j: number; readonly level: number }
  | { readonly kind: 'terrain'; readonly chunk: number; readonly level: number }
  /** A building tile as the city loads with it: its levels and its lights (an edit's rebuild). */
  | { readonly kind: 'tilePart'; readonly tile: number }
  /** The lawn mask's texels in a window (an edit's), as lawnMask gives them. */
  | { readonly kind: 'lawns'; readonly at: TexelWindow }
  /** The whole city's street lamps and traffic lights (an edit's): the worker has its roads laid out. */
  | { readonly kind: 'street'; readonly track: RailTrack | undefined };

/** A built job, as it comes back. */
export type LodDone =
  | { readonly kind: 'tile'; readonly meshes: ReadonlyMap<TileMesh, PackedMesh> }
  /** Undefined for a block with no roads at that level. */
  | { readonly kind: 'road'; readonly block: RoadBlock | undefined }
  | { readonly kind: 'terrain'; readonly chunk: TerrainChunk }
  | { readonly kind: 'tilePart'; readonly done: TileDone }
  | { readonly kind: 'lawns'; readonly texels: Uint8Array }
  | { readonly kind: 'street'; readonly lamps: Lamp[]; readonly lights: TrafficLights };

interface Offer {
  readonly distance: number;
  readonly job: LodJob;
  readonly arrive: (done: LodDone) => void;
  readonly start: () => void;
  /** The worker threw building it; the layer keeps what it has. */
  readonly fail: () => void;
  /** From `run`: delivered as it comes, past the upload budget. */
  readonly urgent?: boolean;
}

/**
 * A few worker threads building LodJobs, one in hand each. Layers offer the
 * units they want each update; `dispatch` then gives the nearest offers to the
 * idle workers and forgets the rest (they are offered again next update, if
 * still wanted). Builds nothing where there are no workers (Node, tests).
 */
export class LodWorkers {
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private offers: Offer[] = [];
  /** Jobs `run` was asked for: handed out before any offer. */
  private readonly urgent: Offer[] = [];
  /** Offers' levels back from the workers, waiting for room in a frame's upload budget. */
  private arrived: { readonly offer: Offer; readonly done: LodDone; readonly bytes: number }[] = [];
  private readonly inHand = new Map<Worker, Offer>();
  /** Where there are no workers: the city, and its jobs once `run` needs them. */
  private city: City;
  private local: LayerJobs | undefined;
  /** Jobs a worker threw on, never retried. */
  failed = 0;
  /** The layers keep their coarsest level and ask for no finer ones (CitySceneOptions.coarsestOnly). */
  coarsestOnly = false;

  /**
   * Takes over `given`, scene workers that already have the city (the ones
   * that built the parts), as far as `threads`; ends the rest, and starts
   * new ones if they are too few.
   */
  constructor(city: City, given: readonly Worker[] = [], threads = defaultThreads()) {
    this.city = city;
    if (typeof Worker === 'undefined') {
      return;
    }
    for (const worker of given.slice(threads)) {
      worker.terminate();
    }
    const workers = given.slice(0, threads);
    while (workers.length < threads) {
      const worker = newSceneWorker();
      worker.postMessage({ city } satisfies ToSceneWorker);
      workers.push(worker);
    }
    for (const worker of workers) {
      // A throw in the worker's handler: the worker lives on, the job is lost.
      worker.onerror = (event) => {
        const offer = this.inHand.get(worker);
        console.error(
          `Detail worker failed${offer === undefined ? '' : ` on ${JSON.stringify(offer.job)}`}: ${event.message}`,
        );
        if (offer !== undefined) {
          this.inHand.delete(worker);
          this.idle.push(worker);
          this.failed++;
          offer.fail();
        }
        if (this.urgent.length > 0) {
          this.dispatch();
        }
      };
      worker.onmessage = ({ data }: MessageEvent<FromSceneWorker>) => {
        if (!('lod' in data)) {
          return;
        }
        const offer = this.inHand.get(worker);
        this.inHand.delete(worker);
        this.idle.push(worker);
        if (offer?.urgent === true) {
          // An edit's job: its caller waits on it and swaps it in with the rest of the edit.
          offer.arrive(data.lod);
        } else if (offer !== undefined) {
          this.arrived.push({ offer, done: data.lod, bytes: data.bytes });
        }
        if (this.urgent.length > 0) {
          this.dispatch();
        }
      };
      this.workers.push(worker);
      this.idle.push(worker);
    }
  }

  /** Nothing building and nothing waiting to be. */
  get settled(): boolean {
    return (
      this.inHand.size === 0 &&
      this.offers.length === 0 &&
      this.urgent.length === 0 &&
      this.arrived.length === 0
    );
  }

  /**
   * The city was edited: every job from here on is built from this one. A job a worker has in
   * hand still comes back from the old city; the layers drop those of units the edit rebuilt.
   */
  setCity(city: City): void {
    if (city === this.city) {
      return;
    }
    this.city = city;
    this.local = undefined;
    for (const worker of this.workers) {
      worker.postMessage({ city } satisfies ToSceneWorker);
    }
  }

  /** Builds a job ahead of every offer; here, at once, where there are no workers. */
  async run(job: LodJob): Promise<LodDone> {
    if (this.workers.length === 0) {
      this.local ??= layerJobs(this.city);
      return buildLod(this.local, job);
    }
    return new Promise<LodDone>((resolve, reject) => {
      const fail = (): void => {
        reject(new Error(`Detail worker failed on ${JSON.stringify(job)}`));
      };
      this.urgent.push({
        distance: 0,
        job,
        start: () => undefined,
        arrive: resolve,
        fail,
        urgent: true,
      });
      this.dispatch();
    });
  }

  /** A unit some layer wants at a level, `distance` from the camera; till the next dispatch. */
  offer(
    distance: number,
    job: LodJob,
    start: () => void,
    arrive: (done: LodDone) => void,
    fail: () => void,
  ): void {
    if (this.workers.length > 0) {
      this.offers.push({ distance, job, start, arrive, fail });
    }
  }

  /**
   * Once a frame: lets the nearest levels that came back into the scene, up to the upload budget,
   * then hands the nearest offers to the idle workers; the others lapse.
   */
  dispatch(): void {
    this.deliver();
    while (this.idle.length > 0 && this.urgent.length > 0) {
      this.hand(this.urgent.shift());
    }
    if (this.idle.length > 0 && this.offers.length > 0) {
      this.offers.sort((a, b) => a.distance - b.distance);
      for (const offer of this.offers) {
        const worker = this.idle.pop();
        if (worker === undefined) {
          break;
        }
        offer.start();
        this.inHand.set(worker, offer);
        worker.postMessage({ lod: offer.job } satisfies ToSceneWorker);
      }
    }
    this.offers = [];
  }

  /** The nearest levels back from the workers, up to UPLOAD_BUDGET bytes and at least one. */
  private deliver(): void {
    if (this.arrived.length === 0) {
      return;
    }
    this.arrived.sort((a, b) => a.offer.distance - b.offer.distance);
    let spent = 0;
    let taken = 0;
    for (const { offer, done, bytes } of this.arrived) {
      if (taken > 0 && spent + bytes > UPLOAD_BUDGET) {
        break;
      }
      spent += bytes;
      taken++;
      offer.arrive(done);
    }
    this.arrived = this.arrived.slice(taken);
  }

  private hand(offer: Offer | undefined): void {
    const worker = this.idle.pop();
    if (offer === undefined || worker === undefined) {
      return;
    }
    this.inHand.set(worker, offer);
    worker.postMessage({ lod: offer.job } satisfies ToSceneWorker);
  }

  dispose(): void {
    for (const worker of this.workers) {
      worker.terminate();
    }
  }
}

function defaultThreads(): number {
  const cores = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency;
  return Math.max(1, Math.min(3, cores - 2));
}

interface Unit {
  box: readonly number[];
  /** Bumped when an edit rebuilds it: a level built before then is dropped when it comes. */
  epoch: number;
  /** Per level, nearest first, once built. */
  readonly objects: (Object3D | undefined)[];
  /** Per level, a worker is building it. */
  readonly building: boolean[];
  /** Per level, a worker threw building it: not asked again, a coarser level stands in. */
  readonly failed: boolean[];
  /** Per level, the update it was last wanted at, to let go the stalest first. */
  readonly wanted: number[];
  readonly job: (level: number) => LodJob;
  /** The level its distance asks for. */
  level: number;
  /** The level drawn: the nearest built at or coarser than `level`. */
  shown: number;
}

export interface LodOptions {
  /** Metres from the camera to a unit's box at which each level takes over, nearest first. */
  readonly from: readonly number[];
  /** Per level, units kept built at most (past it, the one wanted longest ago goes); left out, all. */
  readonly keep?: Readonly<Partial<Record<number, number>>>;
  /** Turns a built job into the unit's object at that level, hidden; undefined if empty. */
  readonly make: (unit: number, level: number, done: LodDone) => Object3D | undefined;
}

/**
 * One layer's units: per unit an object per level, some built with the city
 * and the rest built (by `workers`) when the camera first wants them. Each
 * update shows every unit at the level for its distance, or the nearest built
 * coarser one while that is building. Objects go under `root`; their
 * geometries are the cache's to dispose.
 */
export class LodUnits {
  private readonly units: Unit[] = [];
  /** Each unit's number, by the key it was added with. */
  private readonly byKey = new Map<number, number>();
  private readonly root: Object3D;
  private readonly workers: LodWorkers | undefined;
  private readonly options: LodOptions;
  private updates = 0;

  constructor(root: Object3D, options: LodOptions, workers?: LodWorkers) {
    this.root = root;
    this.options = options;
    this.workers = workers;
  }

  get count(): number {
    return this.units.length;
  }

  /**
   * A unit, with what was built of it with the city (per level, undefined for
   * those to build later), and how to ask a worker for a level. Shown at its
   * coarsest built level till the first update. Returns its number.
   */
  add(
    box: readonly number[],
    built: readonly (Object3D | undefined)[],
    job: (level: number) => LodJob,
    key = this.units.length,
  ): number {
    const levels = this.options.from.length;
    const objects = Array.from({ length: levels }, (_, level) => built[level]);
    let shown = levels - 1;
    while (shown > 0 && objects[shown] === undefined) {
      shown--;
    }
    for (const object of objects) {
      if (object !== undefined) {
        object.visible = false;
        this.root.add(object);
      }
    }
    const first = objects[shown];
    if (first !== undefined) {
      first.visible = true;
    }
    const building = objects.map(() => false);
    const failed = objects.map(() => false);
    const wanted = objects.map(() => 0);
    this.units.push({ box, epoch: 0, objects, building, failed, wanted, job, level: shown, shown });
    this.byKey.set(key, this.units.length - 1);
    return this.units.length - 1;
  }

  /** The unit added with `key`, if any. */
  find(key: number): number | undefined {
    return this.byKey.get(key);
  }

  /** The level a unit shows now. */
  shownLevel(u: number): number | undefined {
    return this.units[u]?.shown;
  }

  /** The unit's box: min x, y, z, then max x, y, z, city space. */
  boxOf(u: number): readonly number[] | undefined {
    return this.units[u]?.box;
  }

  /**
   * The levels to build a unit again at after an edit: the coarsest, which stands in for the
   * others, and the one its distance asked for at the last update, so it doesn't change look.
   */
  editLevels(u: number | undefined): number[] {
    const coarsest = this.options.from.length - 1;
    const wanted = u === undefined ? coarsest : (this.units[u]?.level ?? coarsest);
    return wanted === coarsest ? [coarsest] : [coarsest, wanted];
  }

  /**
   * Swaps a unit's levels for ones built from an edited city (undefined for those to build
   * later), disposing the old ones; it shows the nearest of them to the level it wants.
   */
  replace(u: number, box: readonly number[], built: readonly (Object3D | undefined)[]): void {
    const unit = this.units[u];
    if (unit === undefined) {
      return;
    }
    unit.objects.forEach((object, level) => {
      if (object !== undefined) {
        this.root.remove(object);
        disposeGeometries(object);
      }
      const next = built[level];
      unit.objects[level] = next;
      if (next !== undefined) {
        next.visible = false;
        this.root.add(next);
      }
      unit.building[level] = false;
      unit.failed[level] = false;
    });
    unit.box = box;
    unit.epoch++;
    // Nothing of it is shown now: show() puts up the nearest built level.
    unit.shown = -1;
    this.show(unit);
  }

  /** Shows each unit at the level for its distance from `eye`, city space (z up), and offers the missing ones to the workers. */
  update(eye: readonly [number, number, number]): void {
    this.updates++;
    this.units.forEach((unit, u) => {
      const distance = boxDistance(eye, unit.box);
      unit.level =
        this.workers?.coarsestOnly === true
          ? this.options.from.length - 1
          : detailLevel(distance, unit.level, this.options.from);
      unit.wanted[unit.level] = this.updates;
      this.show(unit);
      const level = unit.level;
      if (
        unit.objects[level] === undefined &&
        unit.building[level] !== true &&
        unit.failed[level] !== true
      ) {
        const epoch = unit.epoch;
        this.workers?.offer(
          distance,
          unit.job(level),
          () => {
            unit.building[level] = true;
          },
          (done) => {
            if (unit.epoch === epoch) {
              unit.building[level] = false;
              this.arrive(u, level, done);
            }
          },
          () => {
            if (unit.epoch === epoch) {
              unit.building[level] = false;
              unit.failed[level] = true;
            }
          },
        );
      }
    });
  }

  /**
   * Builds every level not built yet of the `count` units nearest `point` (city space), at once,
   * for the loading screen to draw a frame of: each level's first draw makes the GPU's pipelines
   * for its materials and meshes, a stall of up to about 100 ms that would otherwise come the
   * first time the camera goes near. Returns the new objects, hidden; they are kept as levels.
   */
  async prepare(point: readonly [number, number, number], count: number): Promise<Object3D[]> {
    const workers = this.workers;
    if (workers === undefined || workers.coarsestOnly) {
      return [];
    }
    const nearest = this.units
      .map((unit, u) => ({ u, distance: boxDistance(point, unit.box) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, count);
    const jobs = nearest.flatMap(({ u }) => {
      const unit = this.units[u];
      if (unit === undefined) {
        return [];
      }
      return unit.objects.flatMap((object, level) =>
        object === undefined ? [{ u, unit, level, epoch: unit.epoch }] : [],
      );
    });
    const made = await Promise.all(
      jobs.map(async ({ u, unit, level, epoch }) => {
        const done = await workers.run(unit.job(level)).catch(() => undefined);
        return done === undefined || unit.epoch !== epoch ? undefined : this.arrive(u, level, done);
      }),
    );
    return made.filter((object) => object !== undefined);
  }

  /** A unit's level from a worker: shown if still wanted, and past the level's cap the stalest let go (never one shown). */
  private arrive(u: number, level: number, done: LodDone): Object3D | undefined {
    const unit = this.units[u];
    if (unit === undefined || unit.objects[level] !== undefined) {
      return undefined;
    }
    const object = this.options.make(u, level, done);
    if (object === undefined) {
      // Nothing at this level: a coarser one stands in for good, and it isn't asked for again.
      unit.failed[level] = true;
      return undefined;
    }
    object.visible = false;
    this.root.add(object);
    unit.objects[level] = object;
    this.show(unit);
    const keep = this.options.keep?.[level];
    if (keep === undefined) {
      return object;
    }
    const built = this.units.filter((t) => t.objects[level] !== undefined);
    const spare = built.filter((t) => t.shown !== level);
    spare.sort((a, b) => (a.wanted[level] ?? 0) - (b.wanted[level] ?? 0));
    for (let i = 0; i < built.length - keep && i < spare.length; i++) {
      const stale = spare[i];
      if (stale !== undefined) {
        const gone = stale.objects[level];
        stale.objects[level] = undefined;
        if (gone !== undefined) {
          this.root.remove(gone);
          disposeGeometries(gone);
        }
      }
    }
    // Undefined if it was the stalest itself (wanted by no update yet, past the cap).
    return unit.objects[level];
  }

  /** Shows a unit at its level, or the nearest built level coarser, else finer. */
  private show(unit: Unit): void {
    const levels = unit.objects.length;
    let shown = unit.level;
    while (unit.objects[shown] === undefined && shown < levels - 1) {
      shown++;
    }
    if (unit.objects[shown] === undefined) {
      shown = unit.level;
      while (unit.objects[shown] === undefined && shown > 0) {
        shown--;
      }
    }
    if (shown === unit.shown) {
      return;
    }
    const old = unit.objects[unit.shown];
    const now = unit.objects[shown];
    if (old !== undefined) {
      old.visible = false;
    }
    if (now !== undefined) {
      now.visible = true;
    }
    unit.shown = shown;
  }

  dispose(): void {
    for (const unit of this.units) {
      for (const object of unit.objects) {
        if (object !== undefined) {
          disposeGeometries(object);
        }
      }
    }
  }
}

function disposeGeometries(object: Object3D): void {
  object.traverse((child) => {
    if (child instanceof Mesh) {
      (child.geometry as BufferGeometry).dispose();
    }
  });
}
