import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { MATERIALS } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, polygonRange, WATER_SURFACE } from '@neon-transit/core';
import { abs, attribute, float, floor, sin, step, time, uniform, uv, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  AdditiveBlending,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
} from 'three/webgpu';

/** Them, and the building they're in when not out: the neon a walker, car, bus or tram is marked in. */
const HERE_COLOUR = 0x19e6ff;
/** Where they're going, and a place picked in their panel. */
const DEST_COLOUR = 0xffb020;
const PLACE_COLOUR = 0xff40d8;
/** The beam over a marked lot: height and radius, metres. */
const BEAM_HEIGHT = 260;
const BEAM_RADIUS = 1.6;
/** Camera metres per metre of growth: far off, the beams widen so they still read zoomed out. */
const BEAM_REACH = 500;
/**
 * The beam over the person is faint up close, so it doesn't hide them:
 * BEAM_NEAR of its brightness with the camera BEAM_CLOSE metres off or
 * nearer, full from BEAM_CLEAR on.
 */
const BEAM_NEAR = 0.15;
const BEAM_CLOSE = 60;
const BEAM_CLEAR = 250;

/**
 * What PersonMarks shows, lots by index: the citizen (drawn in neon by
 * the agent layer) and where they are now, city space, under a beam; the
 * bus or tram they're riding (drawn in neon by the transit layer); the
 * building they're in when not out, where they're going, and a place
 * picked in their panel.
 */
export interface PersonMarkState {
  readonly citizen?: number | undefined;
  readonly at?: readonly [number, number, number] | undefined;
  readonly vehicle?: number | undefined;
  readonly here?: number | undefined;
  readonly dest?: number | undefined;
  readonly place?: number | undefined;
}

/**
 * Marks for the person in the front panel: a neon blue beam over them
 * (and the building they're in glowing it, when they're not out); where
 * they're going glows amber under a beam of light, and a place picked in
 * their panel the same in pink. The glow
 * is in the building materials (each vertex carries its lot, see
 * HiddenLots), so it changes the materials in place: pass the city's
 * building set. The person themselves is the agent layer's (marked).
 */
export class PersonMarks {
  readonly root = new Group();
  private readonly city: City;
  /** Beams over where they're going, the place picked, and them. */
  private readonly beams: Mesh[];
  /** Lot + 1 lit in each colour; -1 is none. */
  private readonly lit = [uniform(-1), uniform(-1), uniform(-1)];
  /** Each beam's brightness, 0 to 1: the person's fades up close. */
  private readonly strength = [uniform(1), uniform(1), uniform(1)];

  constructor(city: City, materials: Readonly<Record<MaterialName, AssetMaterial>>) {
    this.city = city;
    this.root.name = 'person-marks';
    this.beams = [DEST_COLOUR, PLACE_COLOUR, HERE_COLOUR].map((colour, k) => {
      const beam = new Mesh(beamGeometry(), beamMaterial(colour, this.strength[k] ?? float(1)));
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
    [DEST_COLOUR, PLACE_COLOUR, HERE_COLOUR].forEach((colour, k) => {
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

  /** Shows the marks; `eye` is the camera, city space, so far beams widen to stay in sight. */
  set(state: PersonMarkState, eye: readonly [number, number, number]): void {
    const far = (x: number, y: number, z: number) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
    // A place that is also where they're going glows once, in pink.
    const dest = state.dest === state.place ? undefined : state.dest;
    const here = this.lit[2];
    if (here !== undefined) {
      here.value = state.here === undefined ? -1 : state.here + 1;
    }
    [dest, state.place, undefined].forEach((lot, k) => {
      const lit = this.lit[k];
      const beam = this.beams[k];
      if (lit === undefined || beam === undefined) {
        return;
      }
      if (k < 2) {
        lit.value = lot === undefined ? -1 : lot + 1;
      }
      const at = k === 2 ? state.at : lot === undefined ? undefined : lotMiddle(this.city, lot);
      beam.visible = at !== undefined;
      if (at !== undefined) {
        const d = far(at[0], at[1], at[2]);
        const r = Math.max(1, d / BEAM_REACH);
        const strength = this.strength[k];
        if (k === 2 && strength !== undefined) {
          const t = Math.min(1, Math.max(0, (d - BEAM_CLOSE) / (BEAM_CLEAR - BEAM_CLOSE)));
          strength.value = BEAM_NEAR + (1 - BEAM_NEAR) * t * t * (3 - 2 * t);
        }
        beam.position.set(at[0], at[1], at[2]);
        beam.scale.set(r, r, 1);
      }
    });
  }

  dispose(): void {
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

/** An open tube standing on z = 0, BEAM_HEIGHT tall, BEAM_RADIUS wide. */
function beamGeometry(): CylinderGeometry {
  const geometry = new CylinderGeometry(BEAM_RADIUS, BEAM_RADIUS, BEAM_HEIGHT, 16, 1, true);
  geometry.rotateX(Math.PI / 2);
  geometry.translate(0, 0, BEAM_HEIGHT / 2);
  return geometry;
}

/** Bright at the foot, fading out to the top. */
function beamMaterial(colour: number, strength: Node<'float'>): MeshBasicNodeMaterial {
  const c = new Color(colour);
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  material.colorNode = vec3(c.r, c.g, c.b).mul(2);
  // rotateX(+90°) turns the cylinder's top (uv y = 1) to +z.
  material.opacityNode = float(1).sub(uv().y).pow(1.5).mul(0.85).mul(strength);
  return material;
}
