import type { AssetBuild, AssetMaterial, MaterialName } from '@neon-transit/assets';
import { createMaterials, MATERIALS } from '@neon-transit/assets';
import { lightOf, walkOf } from '@neon-transit/sim';
import type { BufferGeometry, InstancedMesh, Material } from 'three/webgpu';
import {
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  Matrix4,
  Quaternion,
  Vector3,
} from 'three/webgpu';
import type { StreetLight } from '../surfaces.ts';
import { lightBuildings } from '../surfaces.ts';
import { instancedMesh } from '../instanced.ts';
import { thickenShadow } from '../thin-shadow.ts';
import {
  beamModel,
  countdownFace,
  countdownModel,
  headModel,
  headModelMid,
  lensGeometry,
  pointGeometry,
  poleModel,
  walkHeadModel,
  walkLensGeometry,
} from './models.ts';
import { lensMaterial, pointMaterial } from './paint.ts';
import type { TrafficLights } from './placement.ts';
import { secondsLeft } from './timing.ts';

/**
 * The traffic lights drawn: per part (heads, lenses, poles, beams,
 * countdowns) an instanced mesh per level of detail, each light at the level
 * for its distance from the camera, as the street lamps. The lenses read
 * their light from a per-instance attribute set from the sim's clock, so a
 * change of lights rewrites a few floats, never a mesh.
 */

/** Metres from the camera where each level takes over: full, plain boxes, a lit point. */
const HEAD_FROM = [0, 70, 320];
/** Poles and beams: full, boxes, then gone (the lit points stand in). */
const MAST_FROM = [0, 70, 320];
/**
 * The lit points: from here out, over the mid heads till those go, so a
 * junction is a coloured pinprick even where a lens is under a pixel.
 */
const POINT_FROM = [0, 150];
/** A point stands this far in front of its head's centre, clear of the housing. */
const POINT_AHEAD = 0.25;
/** The walkers' heads: full, boxes, then gone (too small to see). */
const WALK_FROM = [0, 60, 220];
/** Countdowns: only near. */
const COUNT_FROM = [0, 70];
const SLACK = 0.06;
/** Parts are only sorted again once the camera has moved this far, metres. */
const RESORT = 2;
/**
 * The far points' radius per metre from the camera (about 2.5 px across on
 * a 1000 px tall view), the least and the most.
 */
const POINT_SCALE = 0.0013;
const POINT_MIN = 0.14;
const POINT_MAX = 6;

interface Unit {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotation: number;
  /** Scale along x and z (beam length, pole height). */
  readonly sx: number;
  readonly sz: number;
}

/** One kind of part: its units and per level the meshes that draw them. */
class Part {
  readonly levelOf: Uint8Array;
  /** Per level, which unit each instance slot draws. */
  readonly slots: Int32Array[];
  readonly counts: number[];
  /** Per level, the lenses' state attribute when the part has one. */
  readonly states: (InstancedBufferAttribute | undefined)[];
  readonly units: readonly Unit[];
  readonly from: readonly number[];
  /** Per level, the meshes; an empty list draws nothing there. */
  readonly meshes: readonly (readonly InstancedMesh[])[];
  /** Far level whose instances grow with distance, so a light stays a visible point. */
  readonly point: number;

  constructor(
    units: readonly Unit[],
    from: readonly number[],
    meshes: readonly (readonly InstancedMesh[])[],
    stateful: boolean,
    point = -1,
  ) {
    this.units = units;
    this.from = from;
    this.meshes = meshes;
    this.point = point;
    this.levelOf = new Uint8Array(units.length).fill(1);
    this.slots = meshes.map(() => new Int32Array(units.length));
    this.counts = meshes.map(() => 0);
    this.states = meshes.map((list) => {
      if (!stateful || list.length === 0) {
        return undefined;
      }
      const state = new InstancedBufferAttribute(new Float32Array(units.length * 2), 2);
      // Static usage: a DynamicDrawUsage buffer is uploaded whole in every pass that draws
      // it (the shadow pass too). paint() sets needsUpdate when the states change.
      for (const mesh of list) {
        if ('lens' in mesh.geometry.attributes || mesh.name.endsWith('point')) {
          mesh.geometry.setAttribute('signalState', state);
        }
      }
      return state;
    });
  }

  /** Puts every unit at the level for its distance from `eye`. */
  place(eye: readonly [number, number, number], matrix: Matrix4): void {
    const top = Math.min(this.from.length, this.meshes.length) - 1;
    const turn = new Quaternion();
    const at = new Vector3();
    const size = new Vector3();
    const z = new Vector3(0, 0, 1);
    this.counts.fill(0);
    this.units.forEach((unit, i) => {
      const d = Math.hypot(unit.x - eye[0], unit.y - eye[1], unit.z - eye[2]);
      let level = this.levelOf[i] ?? 1;
      while (level < top && d > (this.from[level + 1] ?? 0) * (1 + SLACK)) {
        level++;
      }
      while (level > 0 && d < (this.from[level] ?? 0) * (1 - SLACK)) {
        level--;
      }
      this.levelOf[i] = level;
      const slot = this.counts[level] ?? 0;
      this.counts[level] = slot + 1;
      const slots = this.slots[level];
      if (slots !== undefined) {
        slots[slot] = i;
      }
      const grow =
        level === this.point ? Math.min(POINT_MAX, Math.max(POINT_MIN, d * POINT_SCALE)) : 1;
      turn.setFromAxisAngle(z, unit.rotation);
      matrix.compose(
        at.set(unit.x, unit.y, unit.z),
        turn,
        size.set(unit.sx * grow, grow, unit.sz * grow),
      );
      for (const mesh of this.meshes[level] ?? []) {
        matrix.toArray(mesh.instanceMatrix.array as Float32Array, slot * 16);
      }
    });
    this.meshes.forEach((list, level) => {
      for (const mesh of list) {
        mesh.count = this.counts[level] ?? 0;
        mesh.visible = mesh.count > 0;
        mesh.instanceMatrix.needsUpdate = true;
      }
    });
  }

  /** Copies each drawn unit's two state floats from `per` (two per unit). */
  paint(per: Float32Array): void {
    this.states.forEach((state, level) => {
      if (state === undefined) {
        return;
      }
      const array = state.array as Float32Array;
      const slots = this.slots[level];
      const count = this.counts[level] ?? 0;
      for (let s = 0; s < count; s++) {
        const i = slots?.[s] ?? 0;
        array[s * 2] = per[i * 2] ?? 0;
        array[s * 2 + 1] = per[i * 2 + 1] ?? 0;
      }
      state.needsUpdate = true;
    });
  }
}

export class TrafficLightLayer {
  readonly root = new Group();
  /** With every light at its middle level, as the lamps count theirs. */
  readonly triangles: number;
  readonly draws: number;
  private readonly materials: Record<MaterialName, AssetMaterial>;
  private readonly own: { dispose(): void }[] = [];
  private readonly parts: Part[] = [];
  private readonly heads: Part;
  private readonly countdowns: Part;
  private readonly points: Part;
  private readonly walkers: Part;
  private readonly headState: Float32Array;
  private readonly walkState: Float32Array;
  private readonly countState: Float32Array;
  private readonly matrix = new Matrix4();
  private lastEye: readonly number[] | undefined;
  private lastSecond = Number.NaN;
  private placed = false;

  readonly lights: TrafficLights;

  constructor(
    lights: TrafficLights,
    lit: StreetLight,
    geometryFor: (build: AssetBuild, name: MaterialName) => BufferGeometry | undefined,
  ) {
    this.lights = lights;
    this.root.name = 'traffic-lights';
    this.materials = createMaterials();
    lightBuildings(this.materials, lit);
    const lens = lensMaterial(lit.day);
    const point = pointMaterial(lit.day);
    this.own.push(lens, point);
    let triangles = 0;
    let draws = 0;
    const meshesOf = (
      name: string,
      count: number,
      pieces: readonly { geometry: BufferGeometry; material: Material }[],
      counted: boolean,
      casts = false,
    ): InstancedMesh[] =>
      pieces.map(({ geometry, material }, k) => {
        this.own.push(geometry);
        const mesh = instancedMesh(geometry, material, Math.max(1, count));
        mesh.name = `traffic-light-${name}-${String(k)}${material === point ? '-point' : ''}`;
        // Static usage: place() sets needsUpdate when the lights are re-sorted, and three
        // then uploads once, where a dynamic buffer goes up again in every pass.
        mesh.frustumCulled = false;
        // The housings and poles cast the sun's shadow, not the lenses or the lit points.
        mesh.castShadow = casts && material !== lens && material !== point;
        if (mesh.castShadow) {
          material.shadowSide = DoubleSide;
          thickenShadow(material);
        }
        mesh.count = 0;
        mesh.visible = false;
        this.root.add(mesh);
        if (counted && count > 0) {
          const index = geometry.getIndex();
          const vertices = index === null ? geometry.getAttribute('position').count : index.count;
          triangles += (vertices / 3) * count;
          draws++;
        }
        return mesh;
      });
    const built = (build: AssetBuild): { geometry: BufferGeometry; material: Material }[] =>
      MATERIALS.flatMap((name) => {
        const geometry = build.parts.has(name) ? geometryFor(build, name) : undefined;
        return geometry === undefined
          ? []
          : [{ geometry, material: this.materials[name].material }];
      });
    const { heads, masts, beams, countdowns } = lights;
    const headUnits = heads.map((h) => ({ ...h, sx: 1, sz: 1 }));
    this.heads = new Part(
      headUnits,
      HEAD_FROM,
      [
        meshesOf(
          'head',
          heads.length,
          [...built(headModel()), { geometry: lensGeometry(true), material: lens }],
          false,
          true,
        ),
        meshesOf(
          'head-mid',
          heads.length,
          [...built(headModelMid()), { geometry: lensGeometry(false), material: lens }],
          true,
          true,
        ),
        [],
      ],
      true,
    );
    const pointUnits = heads.map((h) => ({
      ...h,
      x: h.x - Math.sin(h.rotation) * POINT_AHEAD,
      y: h.y + Math.cos(h.rotation) * POINT_AHEAD,
      sx: 1,
      sz: 1,
    }));
    this.points = new Part(
      pointUnits,
      POINT_FROM,
      [
        [],
        meshesOf('point', heads.length, [{ geometry: pointGeometry(), material: point }], false),
      ],
      true,
      1,
    );
    const mastUnits = masts.map((m) => ({ ...m, rotation: 0, sx: 1, sz: m.height }));
    const beamUnits = beams.map((b) => ({ ...b, sx: b.length, sz: 1 }));
    const countUnits = countdowns.map((c) => ({ ...c, sx: 1, sz: 1 }));
    this.countdowns = new Part(
      countUnits,
      COUNT_FROM,
      [
        meshesOf(
          'countdown',
          countdowns.length,
          [...built(countdownModel()), { geometry: countdownFace(), material: lens }],
          false,
        ),
        [],
      ],
      true,
    );
    const { walkers } = lights;
    this.walkers = new Part(
      walkers.map((w) => ({ ...w, sx: 1, sz: 1 })),
      WALK_FROM,
      [
        meshesOf(
          'walk',
          walkers.length,
          [...built(walkHeadModel(true)), { geometry: walkLensGeometry(true), material: lens }],
          false,
          true,
        ),
        meshesOf(
          'walk-mid',
          walkers.length,
          [...built(walkHeadModel(false)), { geometry: walkLensGeometry(false), material: lens }],
          true,
          true,
        ),
        [],
      ],
      true,
    );
    this.parts.push(
      this.walkers,
      this.heads,
      this.points,
      new Part(
        mastUnits,
        MAST_FROM,
        [
          meshesOf('pole', masts.length, built(poleModel(true)), false, true),
          meshesOf('pole-mid', masts.length, built(poleModel(false)), true, true),
          [],
        ],
        false,
      ),
      new Part(
        beamUnits,
        MAST_FROM,
        [
          meshesOf('beam', beams.length, built(beamModel(true)), false, true),
          meshesOf('beam-mid', beams.length, built(beamModel(false)), true, true),
          [],
        ],
        false,
      ),
      this.countdowns,
    );
    this.headState = new Float32Array(heads.length * 2);
    heads.forEach((h, i) => {
      this.headState[i * 2 + 1] = h.shape;
    });
    this.countState = new Float32Array(countdowns.length * 2);
    this.walkState = new Float32Array(walkers.length * 2);
    walkers.forEach((w, i) => {
      this.walkState[i * 2 + 1] = w.shape;
    });
    this.triangles = Math.round(triangles);
    this.draws = draws;
  }

  /**
   * Sets the lights to `seconds` into the simulation (the sim's tick times its
   * seconds), to the whole second. Returns the time the lights are shown at
   * when that moved on, else undefined.
   */
  setTime(seconds: number): number | undefined {
    const second = Math.floor(seconds);
    if (second === this.lastSecond) {
      return undefined;
    }
    this.lastSecond = second;
    const { plans, heads, countdowns, walkers } = this.lights;
    walkers.forEach((w, i) => {
      const plan = plans[w.plan];
      this.walkState[i * 2] =
        plan === undefined ? -1 : walkOf(plan, w.phase, w.clear ?? 0, second + 0.5);
    });
    heads.forEach((h, i) => {
      const plan = plans[h.plan];
      this.headState[i * 2] = plan === undefined ? -1 : lightOf(plan, h.phase, second + 0.5);
    });
    countdowns.forEach((c, i) => {
      const plan = plans[c.plan];
      this.countState[i * 2] = plan === undefined ? 0 : secondsLeft(plan, c.phase, second + 0.5);
    });
    if (this.placed) {
      this.heads.paint(this.headState);
      this.points.paint(this.headState);
      this.walkers.paint(this.walkState);
      this.countdowns.paint(this.countState);
    }
    return second + 0.5;
  }

  /** Draws each light at the level for its distance from `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void {
    const last = this.lastEye;
    if (
      last !== undefined &&
      Math.hypot(eye[0] - (last[0] ?? 0), eye[1] - (last[1] ?? 0), eye[2] - (last[2] ?? 0)) < RESORT
    ) {
      return;
    }
    this.lastEye = [...eye];
    for (const part of this.parts) {
      part.place(eye, this.matrix);
    }
    this.placed = true;
    this.heads.paint(this.headState);
    this.points.paint(this.headState);
    this.walkers.paint(this.walkState);
    this.countdowns.paint(this.countState);
  }

  dispose(): void {
    for (const item of this.own) {
      item.dispose();
    }
    for (const name of MATERIALS) {
      this.materials[name].material.dispose();
    }
  }
}
