import { float, smoothstep, uniform, uv, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  OctahedronGeometry,
} from 'three/webgpu';

/** A thing to mark: its ground footprint (centre, heading, length × width) and height, city space. */
export interface Footprint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Radians, 0 along +x. */
  readonly h: number;
  readonly length: number;
  readonly width: number;
  readonly height: number;
}

/** Distance bands, metres from the camera: brackets close, diamond in the middle, beam far. */
export const MARK_CLOSE = 60;
export const MARK_FAR = 200;
/** Metres each band takes to blend into the next. */
export const MARK_BLEND = 20;
/** No input for this long, ms, and the marker fades out. */
export const MARK_IDLE_MS = 5000;
/** How long the idle fade takes, ms. */
export const MARK_FADE_MS = 1000;

/** The beam over a far mark: height and radius, metres. */
const BEAM_HEIGHT = 260;
const BEAM_RADIUS = 1.6;
/** Camera metres per metre of growth: far off, the beams widen so they still read zoomed out. */
const BEAM_REACH = 500;
/** Metres between the top of the thing and the diamond or the beam's foot. */
const MARK_GAP = 3;
/** Bracket line width and the glow's, metres; how far out from the footprint. */
const BRACKET_LINE = 0.14;
const BRACKET_GLOW = 0.9;
const BRACKET_PAD = 0.5;
/** The diamond's size as a share of its distance: about the same size on screen. */
const DIAMOND_SCREEN = 0.011;

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Each band's strength at `d` metres: brackets, diamond, beam; each 0 to 1, blended over MARK_BLEND. */
export function markBands(d: number): { brackets: number; diamond: number; beam: number } {
  const h = MARK_BLEND / 2;
  const mid = smooth(MARK_CLOSE - h, MARK_CLOSE + h, d);
  const far = smooth(MARK_FAR - h, MARK_FAR + h, d);
  return { brackets: 1 - far, diamond: mid * (1 - far), beam: far };
}

/** The marker's idle strength: 1 until MARK_IDLE_MS after the last input, then down to 0 over MARK_FADE_MS. */
export function idleFade(now: number, lastInput: number): number {
  const quiet = now - lastInput - MARK_IDLE_MS;
  return quiet <= 0 ? 1 : Math.max(0, 1 - quiet / MARK_FADE_MS);
}

/**
 * One selection marker in one colour: corner brackets on the ground round
 * the footprint, a diamond over it, a beam far off. Never touches the
 * thing's own materials.
 */
export class Marker {
  readonly root = new Group();
  private readonly brackets: Mesh;
  private readonly glow: Mesh;
  private readonly diamond: Mesh;
  private readonly beam: Mesh;
  private readonly bracketOn = uniform(1);
  private readonly diamondOn = uniform(1);
  private readonly beamOn = uniform(1);
  private readonly positions = new Float32Array(8 * 4 * 3);
  private readonly glowPositions = new Float32Array(8 * 4 * 3);

  constructor(colour: number) {
    const c = new Color(colour);
    const rgb = vec3(c.r, c.g, c.b);
    this.brackets = new Mesh(bracketGeometry(this.positions), flat(rgb.mul(2.2), this.bracketOn));
    this.glow = new Mesh(
      bracketGeometry(this.glowPositions),
      flat(rgb.mul(0.5), this.bracketOn, true),
    );
    this.diamond = new Mesh(new OctahedronGeometry(1, 0), solid(rgb.mul(2.4), this.diamondOn));
    this.diamond.scale.set(0.6, 0.6, 1);
    this.beam = new Mesh(beamGeometry(), beamMaterial(rgb, this.beamOn));
    for (const mesh of [this.glow, this.brackets, this.diamond, this.beam]) {
      mesh.frustumCulled = false;
      mesh.renderOrder = 11;
      this.root.add(mesh);
    }
    this.root.name = 'marker';
    this.root.visible = false;
  }

  /** Places it on `at`, seen from `eye`, at `fade` strength (the idle fade); undefined hides it. */
  set(at: Footprint | undefined, eye: readonly [number, number, number], fade: number): void {
    this.root.visible = at !== undefined && fade > 0;
    if (at === undefined || fade <= 0) {
      return;
    }
    const top = at.z + at.height;
    const d = Math.hypot(at.x - eye[0], at.y - eye[1], top - eye[2]);
    const bands = markBands(d);
    this.bracketOn.value = bands.brackets * fade;
    this.diamondOn.value = bands.diamond * fade;
    this.beamOn.value = bands.beam * fade;
    this.brackets.visible = bands.brackets > 0;
    this.glow.visible = bands.brackets > 0;
    this.diamond.visible = bands.diamond > 0;
    this.beam.visible = bands.beam > 0;
    if (this.brackets.visible) {
      writeBrackets(this.positions, at, BRACKET_LINE, 0);
      writeBrackets(this.glowPositions, at, BRACKET_GLOW, (BRACKET_GLOW - BRACKET_LINE) / 2);
      for (const mesh of [this.brackets, this.glow]) {
        const p = mesh.geometry.getAttribute('position') as BufferAttribute;
        p.needsUpdate = true;
      }
    }
    if (this.diamond.visible) {
      const s = Math.max(0.4, d * DIAMOND_SCREEN);
      this.diamond.scale.set(0.6 * s, 0.6 * s, s);
      this.diamond.position.set(at.x, at.y, top + MARK_GAP + s);
      this.diamond.rotation.z = performance.now() / 900;
    }
    if (this.beam.visible) {
      const r = Math.max(1, d / BEAM_REACH);
      this.beam.position.set(at.x, at.y, top + MARK_GAP);
      this.beam.scale.set(r, r, 1);
    }
  }

  dispose(): void {
    for (const mesh of [this.glow, this.brackets, this.diamond, this.beam]) {
      mesh.geometry.dispose();
      (mesh.material as MeshBasicNodeMaterial).dispose();
    }
  }
}

/** Eight quads, two per corner; positions written each frame. */
function bracketGeometry(positions: Float32Array): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  const across = new Float32Array(8 * 4 * 2);
  const index: number[] = [];
  for (let q = 0; q < 8; q++) {
    const v = q * 4;
    index.push(v, v + 1, v + 2, v, v + 2, v + 3);
    // uv y runs across the line, 0 to 1, for the glow's soft edges.
    across.set([0, 0, 1, 0, 1, 1, 0, 1], q * 8);
  }
  geometry.setAttribute('uv', new BufferAttribute(across, 2));
  geometry.setIndex(index);
  return geometry;
}

/** The corner brackets round `at`, `line` wide, grown by `out` past the thin line's outer edge. */
function writeBrackets(out: Float32Array, at: Footprint, line: number, out2: number): void {
  const c = Math.cos(at.h);
  const s = Math.sin(at.h);
  const hl = at.length / 2 + BRACKET_PAD + out2;
  const hw = at.width / 2 + BRACKET_PAD + out2;
  const arm = Math.min(2.5, 0.3 * Math.min(at.length, at.width) + 0.6) + out2;
  const z = at.z + 0.06;
  let o = 0;
  const put = (u: number, v: number): void => {
    out[o++] = at.x + u * c - v * s;
    out[o++] = at.y + u * s + v * c;
    out[o++] = z;
  };
  // A quad from (u0, v0) to (u1, v1) in the footprint's frame.
  const quad = (u0: number, v0: number, u1: number, v1: number): void => {
    put(u0, v0);
    put(u1, v0);
    put(u1, v1);
    put(u0, v1);
  };
  for (const su of [-1, 1]) {
    for (const sv of [-1, 1]) {
      const u = su * hl;
      const v = sv * hw;
      // Along the length, then along the width, each `line` wide inside the corner.
      quad(u, v, u - su * arm, v - sv * line);
      quad(u, v - sv * line, u - su * line, v - sv * arm);
    }
  }
}

/** Ground lines: additive, on top of the road, `on` strong; soft-edged for the glow. */
function flat(colour: Node<'vec3'>, on: Node<'float'>, soft = false): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  material.polygonOffset = true;
  material.polygonOffsetFactor = -4;
  material.polygonOffsetUnits = -8;
  material.colorNode = colour;
  material.opacityNode = soft ? on.mul(float(0.5).sub(uv().y.sub(0.5).abs()).mul(2)) : on;
  return material;
}

function solid(colour: Node<'vec3'>, on: Node<'float'>): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  material.colorNode = colour;
  material.opacityNode = on.mul(0.95);
  return material;
}

/** An open tube standing on z = 0, BEAM_HEIGHT tall, BEAM_RADIUS wide. */
function beamGeometry(): CylinderGeometry {
  const geometry = new CylinderGeometry(BEAM_RADIUS, BEAM_RADIUS, BEAM_HEIGHT, 16, 1, true);
  geometry.rotateX(Math.PI / 2);
  geometry.translate(0, 0, BEAM_HEIGHT / 2);
  return geometry;
}

/** Fades in over its first few metres, then out to the top. */
function beamMaterial(colour: Node<'vec3'>, on: Node<'float'>): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  material.colorNode = colour.mul(2);
  // rotateX(+90°) turns the cylinder's top (uv y = 1) to +z.
  const y = uv().y;
  material.opacityNode = float(1)
    .sub(y)
    .pow(1.5)
    .mul(smoothstep(0, 0.05, y))
    .mul(0.85)
    .mul(on);
  return material;
}
