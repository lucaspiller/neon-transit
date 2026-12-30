import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { MATERIALS } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, polygonRange, WATER_SURFACE } from '@neon-transit/core';
import {
  abs,
  attribute,
  float,
  floor,
  mix,
  normalLocal,
  sin,
  step,
  time,
  uniform,
  uv,
  vec3,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  AdditiveBlending,
  Color,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  Shape,
} from 'three/webgpu';

/** The picked person's bolt: its height, thickness and height of its middle over their head, metres, and colour. */
const BOLT_HEIGHT = 3.4;
const BOLT_DEPTH = 0.45;
const PIN_LIFT = 5;
const PIN_COLOUR = 0x19e6ff;
/** Glow on the bolt's faces, so it blooms; its sides are darker, so it reads as solid. */
const PIN_GLOW = 2.5;
const PIN_SIDE = 0.8;
/** How much of it shows through buildings. */
const PIN_GHOST = 0.35;
/** Seconds for the bolt to turn once round. */
const SPIN_PERIOD = 12;
/** How it rides, as if on water: metres up and down, and radians of rock. */
const BOB = 0.4;
const ROCK = 0.08;
/** Where they're going, and a place picked in their panel. */
const DEST_COLOUR = 0xffb020;
const PLACE_COLOUR = 0xff40d8;
/** The beam over a marked lot: height and radius, metres. */
const BEAM_HEIGHT = 260;
const BEAM_RADIUS = 1.6;
/**
 * Camera metres per metre of growth: far off, the pin and beams grow so
 * they still read from a zoomed-out view.
 */
const PIN_REACH = 90;
const BEAM_REACH = 500;

/** What PersonMarks shows: the person (city space), where they're going, a place picked; lots by index. */
export interface PersonMarkState {
  readonly person?: readonly [number, number, number] | undefined;
  readonly dest?: number | undefined;
  readonly place?: number | undefined;
}

/**
 * Marks for the person in the front panel: a solid lightning bolt over
 * their head, turning and bobbing, faintly seen through buildings; a beam
 * of light over the lot they're going to, its building glowing amber; and
 * the same in pink for a place picked in their panel. The glow is
 * in the building materials (each vertex carries its lot, see
 * HiddenLots), so it changes the materials in place: pass the city's
 * building set.
 */
export class PersonMarks {
  readonly root = new Group();
  private readonly city: City;
  /** The bolt: drawn solid, and again faintly over everything so it shows through buildings. */
  private readonly bolt = new Group();
  private readonly boltMeshes: Mesh[];
  /** Beams over where they're going and the place picked. */
  private readonly beams: Mesh[];
  /** Lot + 1 lit in each colour; -1 is none. */
  private readonly lit = [uniform(-1), uniform(-1)];

  constructor(city: City, materials: Readonly<Record<MaterialName, AssetMaterial>>) {
    this.city = city;
    this.root.name = 'person-marks';
    const geometry = boltGeometry();
    const ghost = new Mesh(geometry, boltMaterial(false));
    ghost.renderOrder = 12;
    const solid = new Mesh(geometry, boltMaterial(true));
    solid.renderOrder = 13;
    this.bolt.name = 'person-bolt';
    this.bolt.visible = false;
    this.bolt.add(ghost, solid);
    this.boltMeshes = [ghost, solid];
    this.root.add(this.bolt);
    this.beams = [DEST_COLOUR, PLACE_COLOUR].map((colour) => {
      const beam = new Mesh(beamGeometry(), beamMaterial(colour));
      beam.name = 'person-beam';
      beam.renderOrder = 11;
      beam.visible = false;
      beam.frustumCulled = false;
      this.root.add(beam);
      return beam;
    });
    // The buildings on the marked lots glow, pulsing.
    const id = floor(attribute('lot', 'float').add(0.5));
    const pulse = sin(time.mul(3)).mul(0.35).add(0.65);
    let glow: Node<'vec3'> = vec3(0, 0, 0);
    [DEST_COLOUR, PLACE_COLOUR].forEach((colour, k) => {
      const c = new Color(colour);
      const on = step(abs(id.sub(this.lit[k] ?? float(-1))), float(0.25));
      glow = glow.add(vec3(c.r, c.g, c.b).mul(on.mul(pulse).mul(0.9)));
    });
    for (const name of MATERIALS) {
      const { material, nodes } = materials[name];
      const emissive = (material.emissiveNode ?? nodes.emissive) as Node<'vec3'>;
      material.emissiveNode = emissive.add(glow);
      material.needsUpdate = true;
    }
  }

  /** Shows the marks; `eye` is the camera, city space, so far marks grow to stay in sight. */
  set(state: PersonMarkState, eye: readonly [number, number, number]): void {
    const far = (x: number, y: number, z: number) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
    const p = state.person;
    this.bolt.visible = p !== undefined;
    if (p !== undefined) {
      const grow = Math.max(1, far(p[0], p[1], p[2]) / PIN_REACH);
      const t = performance.now() / 1000;
      // Two slow swells out of step, so it rides like a float, not a spring.
      const bob = BOB * (Math.sin(t * 1.9) * 0.7 + Math.sin(t * 1.1 + 1.3) * 0.3);
      const rock = ROCK * (Math.sin(t * 1.4 + 0.6) * 0.7 + Math.sin(t * 0.9) * 0.3);
      this.bolt.scale.setScalar(grow);
      this.bolt.position.set(p[0], p[1], p[2] + (PIN_LIFT + bob) * grow);
      // Turns on the upright axis, rocking a little off it.
      this.bolt.rotation.set(rock, 0, (t / SPIN_PERIOD) * Math.PI * 2, 'ZXY');
    }
    // A place that is also where they're going glows once, in pink.
    const dest = state.dest === state.place ? undefined : state.dest;
    [dest, state.place].forEach((lot, k) => {
      const lit = this.lit[k];
      const beam = this.beams[k];
      if (lit === undefined || beam === undefined) {
        return;
      }
      lit.value = lot === undefined ? -1 : lot + 1;
      const at = lot === undefined ? undefined : lotMiddle(this.city, lot);
      beam.visible = at !== undefined;
      if (at !== undefined) {
        const r = Math.max(1, far(at[0], at[1], at[2]) / BEAM_REACH);
        beam.position.set(at[0], at[1], at[2]);
        beam.scale.set(r, r, 1);
      }
    });
  }

  dispose(): void {
    this.boltMeshes[0]?.geometry.dispose();
    for (const mesh of this.boltMeshes) {
      (mesh.material as MeshBasicNodeMaterial).dispose();
    }
    for (const beam of this.beams) {
      beam.geometry.dispose();
      (beam.material as MeshBasicNodeMaterial).dispose();
    }
  }
}

/** A lot's middle on the ground, city space. */
export function lotMiddle(city: City, lot: number): [number, number, number] | undefined {
  const polygons = city.lots.polygons;
  if (lot < 0 || lot + 1 >= polygons.start.length) {
    return undefined;
  }
  const [begin, end] = polygonRange(polygons, lot);
  if (end <= begin) {
    return undefined;
  }
  let x = 0;
  let y = 0;
  for (let k = begin; k < end; k++) {
    x += polygons.x[k] ?? 0;
    y += polygons.y[k] ?? 0;
  }
  x /= end - begin;
  y /= end - begin;
  return [x, y, Math.max(heightAt(city, x, y), WATER_SURFACE)];
}

/**
 * A lightning bolt, BOLT_HEIGHT tall and BOLT_DEPTH thick, standing
 * upright (z) with its middle at the origin, its faces to ±y.
 */
function boltGeometry(): ExtrudeGeometry {
  // In halves of its height from the middle, x across and y up.
  const points: [number, number][] = [
    [0.3, 1],
    [-0.3, -0.09],
    [0.01, -0.09],
    [-0.3, -1],
    [0.3, 0.09],
    [-0.01, 0.09],
  ];
  const half = BOLT_HEIGHT / 2;
  const shape = new Shape();
  points.forEach(([x, y], k) => {
    if (k === 0) {
      shape.moveTo(x * half, y * half);
    } else {
      shape.lineTo(x * half, y * half);
    }
  });
  shape.closePath();
  const bevel = 0.06;
  const geometry = new ExtrudeGeometry(shape, {
    depth: BOLT_DEPTH - 2 * bevel,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
  });
  geometry.translate(0, 0, -(BOLT_DEPTH - 2 * bevel) / 2);
  // Shape y up becomes z up; the faces turn to ±y.
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

/**
 * The bolt, unlit: bright faces and darker sides, so it reads as solid by
 * night. `solid` depth-tests as usual; otherwise a faint copy over
 * everything, for seeing it behind buildings.
 */
function boltMaterial(solid: boolean): MeshBasicNodeMaterial {
  const c = new Color(PIN_COLOUR);
  const material = new MeshBasicNodeMaterial({
    transparent: !solid,
    opacity: solid ? 1 : PIN_GHOST,
    depthTest: solid,
    depthWrite: solid,
  });
  // After rotateX the faces point along ±y.
  material.colorNode = vec3(c.r, c.g, c.b).mul(
    mix(float(PIN_SIDE), float(PIN_GLOW), abs(normalLocal.y)),
  );
  return material;
}

/** An open tube standing on z = 0, BEAM_HEIGHT tall, BEAM_RADIUS wide. */
function beamGeometry(): CylinderGeometry {
  const geometry = new CylinderGeometry(BEAM_RADIUS, BEAM_RADIUS, BEAM_HEIGHT, 16, 1, true);
  geometry.rotateX(Math.PI / 2);
  geometry.translate(0, 0, BEAM_HEIGHT / 2);
  return geometry;
}

/** Bright at the foot, fading out to the top. */
function beamMaterial(colour: number): MeshBasicNodeMaterial {
  const c = new Color(colour);
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  material.colorNode = vec3(c.r, c.g, c.b).mul(2);
  // rotateX(+90°) turns the cylinder's top (uv y = 1) to +z.
  material.opacityNode = float(1).sub(uv().y).pow(1.5).mul(0.85);
  return material;
}
