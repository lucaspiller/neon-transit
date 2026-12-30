import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { MATERIALS } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, polygonRange, WATER_SURFACE } from '@neon-transit/core';
import { abs, attribute, float, floor, sin, step, time, uniform, uv, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  Sprite,
  SpriteNodeMaterial,
} from 'three/webgpu';

/** The picked person's badge: its width and height of its middle over their head, metres, and colour. */
const PIN_SIZE = 4;
const PIN_LIFT = 5;
const PIN_COLOUR = '#19e6ff';
/** Glow on the badge, so it blooms. */
const PIN_GLOW = 2.5;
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
 * Marks for the person in the front panel: a badge over their head (a
 * ring with a lightning bolt through it), seen through buildings; a beam
 * of light over the lot they're going to, its building glowing amber; and
 * a place picked in their panel, its building glowing pink. The glow is in the building materials (each vertex carries its
 * lot, see HiddenLots), so it changes the materials in place: pass the
 * city's building set.
 */
export class PersonMarks {
  readonly root = new Group();
  private readonly city: City;
  private readonly pin: Sprite;
  private readonly beam: Mesh;
  /** Lot + 1 lit in each colour; -1 is none. */
  private readonly lit = [uniform(-1), uniform(-1)];

  constructor(city: City, materials: Readonly<Record<MaterialName, AssetMaterial>>) {
    this.city = city;
    this.root.name = 'person-marks';
    this.pin = new Sprite(
      new SpriteNodeMaterial({
        map: badgeTexture(),
        color: new Color(PIN_GLOW, PIN_GLOW, PIN_GLOW),
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.pin.name = 'person-badge';
    this.pin.renderOrder = 12;
    this.pin.visible = false;
    this.pin.frustumCulled = false;
    this.root.add(this.pin);
    this.beam = new Mesh(beamGeometry(), beamMaterial(DEST_COLOUR));
    this.beam.name = 'person-beam';
    this.beam.renderOrder = 11;
    this.beam.visible = false;
    this.beam.frustumCulled = false;
    this.root.add(this.beam);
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
    this.pin.visible = p !== undefined;
    if (p !== undefined) {
      const grow = Math.max(1, far(p[0], p[1], p[2]) / PIN_REACH);
      const bob = Math.sin(performance.now() / 400) * 0.3;
      this.pin.scale.setScalar(PIN_SIZE * grow);
      this.pin.position.set(p[0], p[1], p[2] + (PIN_LIFT + bob) * grow);
    }
    // A place that is also where they're going glows once, in pink.
    const dest = state.dest === state.place ? undefined : state.dest;
    [dest, state.place].forEach((lot, k) => {
      const lit = this.lit[k];
      if (lit !== undefined) {
        lit.value = lot === undefined ? -1 : lot + 1;
      }
    });
    // Only where they're going gets a beam, to find it zoomed out.
    const at = dest === undefined ? undefined : lotMiddle(this.city, dest);
    this.beam.visible = at !== undefined;
    if (at !== undefined) {
      const r = Math.max(1, far(at[0], at[1], at[2]) / BEAM_REACH);
      this.beam.position.set(at[0], at[1], at[2]);
      this.beam.scale.set(r, r, 1);
    }
  }

  dispose(): void {
    this.pin.material.map?.dispose();
    this.pin.material.dispose();
    this.beam.geometry.dispose();
    (this.beam.material as MeshBasicNodeMaterial).dispose();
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
 * The badge: a ring with a lightning bolt through it, the bolt reaching a
 * fifth of the ring's width past it top and bottom. A dark edge round the
 * bolt keeps it apart from the ring where they cross. Null without a page.
 */
function badgeTexture(): CanvasTexture | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d');
  if (g === null) {
    return null;
  }
  const c = size / 2;
  const r = size * 0.3;
  g.shadowColor = PIN_COLOUR;
  g.shadowBlur = 12;
  g.strokeStyle = PIN_COLOUR;
  g.lineWidth = size * 0.075;
  g.beginPath();
  g.arc(c, c, r, 0, Math.PI * 2);
  g.stroke();
  // The bolt, in units of the ring's radius from the middle: 1.4 r up and down.
  const bolt: [number, number][] = [
    [0.42, -1.4],
    [-0.42, 0.12],
    [0.02, 0.12],
    [-0.42, 1.4],
    [0.42, -0.12],
    [-0.02, -0.12],
  ];
  g.beginPath();
  bolt.forEach(([x, y], k) => {
    const px = c + x * r;
    const py = c + y * r;
    if (k === 0) {
      g.moveTo(px, py);
    } else {
      g.lineTo(px, py);
    }
  });
  g.closePath();
  g.lineJoin = 'round';
  g.shadowBlur = 0;
  g.strokeStyle = '#04070c';
  g.lineWidth = size * 0.04;
  g.stroke();
  g.shadowBlur = 12;
  g.fillStyle = PIN_COLOUR;
  g.fill();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = 'srgb';
  return texture;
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
