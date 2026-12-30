import type { Node, PerspectiveCamera, WebGPURenderer } from 'three/webgpu';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  HalfFloatType,
  LinearFilter,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  RenderTarget,
  Scene,
  Vector3,
} from 'three/webgpu';
import {
  attribute,
  float,
  max,
  min,
  positionWorld,
  pow,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { MovingHighlights } from './wet.ts';

/**
 * Car headlights and taillights as light on the world, not just glowing
 * boxes. Every frame each car stamps a soft white cone ahead of it and a red
 * patch behind it into a top-down texture round the camera (one small extra
 * pass, a few hundred thousand pixels at most, however many cars there are),
 * and the road, the foot of every wall and the cars themselves read it at
 * their position, the way they read the lamp light map. No shadows: light
 * goes through whatever is in the way, which a top-down camera at night
 * doesn't show.
 */

type Vec3Node = Node<'vec3'>;

/** Texels per side of the car light map. */
export const CAR_LIGHT_SIZE = 1024;
/** Metres the map covers, closest and furthest zoom. */
const MIN_EXTENT = 384;
const MAX_EXTENT = 4096;
/** Map side per metre of camera height above the ground. */
const EXTENT_PER_HEIGHT = 4;

/** Headlight cone: from just ahead of the bumper, metres, and widths at each end. */
const HEAD_GAP = 0.2;
const HEAD_REACH = 15;
const HEAD_NEAR_WIDTH = 1.8;
const HEAD_FAR_WIDTH = 8;
/** Linear light at the cone's brightest. */
const HEAD_LIGHT: readonly [number, number, number] = [1.0, 1.08, 1.3];
/** Taillight patch: starts under the car, reaches this far back. */
const TAIL_UNDER = 0.4;
const TAIL_REACH = 4;
const TAIL_WIDTH = 2.4;
const TAIL_LIGHT: readonly [number, number, number] = [1.1, 0.07, 0.04];
/** Where many cones pile up (a jam), light rolls off instead of going white. */
const ROLL_OFF = 0.6;

/**
 * Splat geometry for a car `length` metres long facing +x, on z = 0 in its
 * own space: a widening cone ahead and a short patch behind. uv is (across,
 * -1 to 1; along, 0 at the car to 1 at the far end); color is the light.
 */
export function carLightGeometry(length: number): BufferGeometry {
  const front = length / 2 + HEAD_GAP;
  const back = -length / 2 + TAIL_UNDER;
  const quads: { x0: number; x1: number; w0: number; w1: number; c: readonly number[] }[] = [
    { x0: front, x1: front + HEAD_REACH, w0: HEAD_NEAR_WIDTH, w1: HEAD_FAR_WIDTH, c: HEAD_LIGHT },
    { x0: back, x1: back - TAIL_REACH, w0: TAIL_WIDTH * 0.8, w1: TAIL_WIDTH, c: TAIL_LIGHT },
  ];
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  for (const q of quads) {
    const base = positions.length / 3;
    positions.push(q.x0, -q.w0 / 2, 0, q.x0, q.w0 / 2, 0, q.x1, q.w1 / 2, 0, q.x1, -q.w1 / 2, 0);
    uvs.push(-1, 0, 1, 0, 1, 1, -1, 1);
    for (let i = 0; i < 4; i++) {
      colors.push(q.c[0] ?? 0, q.c[1] ?? 0, q.c[2] ?? 0);
    }
    // Wound to face +z either way round, though nothing culls them.
    if (q.x1 > q.x0) {
      index.push(base, base + 2, base + 1, base, base + 3, base + 2);
    } else {
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.setIndex(index);
  return geometry;
}

/** The light out of an open bus or tram door: warm, reaching across the kerb, metres. */
const DOOR_REACH = 3.2;
const DOOR_LIGHT: readonly [number, number, number] = [0.9, 0.7, 0.42];

/**
 * Splat geometry for the light out of an open doorway `width` wide, on z = 0:
 * from the vehicle's side (y = 0) out along -y, widening a little. uv and
 * color as carLightGeometry's.
 */
export function doorLightGeometry(width: number): BufferGeometry {
  const near = width * 0.6;
  const far = width * 1.6;
  const geometry = new BufferGeometry();
  const positions = [-near, 0, 0, near, 0, 0, far, -DOOR_REACH, 0, -far, -DOOR_REACH, 0];
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([-1, 0, 1, 0, 1, 1, -1, 1]), 2));
  geometry.setAttribute(
    'color',
    new BufferAttribute(new Float32Array([0, 1, 2, 3].flatMap(() => DOOR_LIGHT)), 3),
  );
  geometry.setIndex([0, 2, 1, 0, 3, 2]);
  return geometry;
}

/** Soft at the sides, fading in off the car and out at the far end. */
function splatMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  const p = attribute<'vec2'>('uv', 'vec2');
  const across = float(1).sub(p.x.mul(p.x));
  const along = smoothstep(0, 0.12, p.y).mul(pow(float(1).sub(p.y), 1.6));
  material.colorNode = attribute<'vec3'>('color', 'vec3').mul(across.mul(across).mul(along));
  material.blending = AdditiveBlending;
  material.transparent = true;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  return material;
}

/** Furthest ahead of the camera, metres, that moving reflections centre their pick. */
const FOCUS_MAX = 400;

export class CarLights {
  /** Car light falling at the current fragment, linear HDR; zero outside the map. */
  readonly light: Vec3Node;
  /** The splat material every car's light mesh uses. */
  readonly material = splatMaterial();
  private readonly scene = new Scene();
  /** City space (z up), turned into three's y-up like the city's root. */
  private readonly root = new Group();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 1, 20_000);
  private readonly target: RenderTarget;
  private readonly center = uniform(vec2(0, 0));
  private readonly extent = uniform(MIN_EXTENT);
  private readonly strength = uniform(1);
  private readonly eye = new Vector3();
  private readonly look = new Vector3();
  private readonly clearColor = new Color();
  enabled = true;
  /** The cars nearest the camera, for their lights' reflections on wet roads (wet.ts). */
  readonly highlights = new MovingHighlights();

  constructor(size = CAR_LIGHT_SIZE) {
    this.target = new RenderTarget(size, size, {
      type: HalfFloatType,
      depthBuffer: false,
      magFilter: LinearFilter,
      minFilter: LinearFilter,
      generateMipmaps: false,
    });
    this.root.rotation.x = -Math.PI / 2;
    this.scene.add(this.root);
    // Looking straight down with north up the map: map x is east, map y north.
    this.camera.up.set(0, 0, -1);

    const p = vec2(positionWorld.x, positionWorld.z.negate()).sub(this.center).div(this.extent);
    // Render targets come back with row 0 at the top: north is v = 0.
    const uvAt = vec2(p.x.add(0.5), float(0.5).sub(p.y));
    const edge = min(min(uvAt.x, float(1).sub(uvAt.x)), min(uvAt.y, float(1).sub(uvAt.y)));
    const c = texture(this.target.texture, uvAt).rgb.mul(smoothstep(0, 0.06, edge));
    const peak = max(max(c.x, c.y), c.z);
    this.light = c.div(peak.mul(ROLL_OFF).add(1)).mul(this.strength);
  }

  /** Adds a group of light splats, city space (the agent layer's `lights`). */
  add(group: Group): void {
    this.root.add(group);
  }

  /** Redraws the map round what `view` looks at. Call before each frame's render. */
  update(
    renderer: WebGPURenderer,
    view: PerspectiveCamera,
    groundAt: (x: number, y: number) => number,
  ): void {
    if (!this.enabled) {
      this.strength.value = 0;
      return;
    }
    this.strength.value = 1;
    // City space: three's (x, y, z) is the city's (x, -z, y).
    view.getWorldPosition(this.eye);
    view.getWorldDirection(this.look);
    const ex = this.eye.x;
    const ey = -this.eye.z;
    const fx = this.look.x;
    const fy = -this.look.z;
    const fz = this.look.y;
    const height = Math.max(1, this.eye.y - groundAt(ex, ey));
    const raw = Math.min(MAX_EXTENT, Math.max(MIN_EXTENT, height * EXTENT_PER_HEIGHT));
    // Quarter octaves, so a camera holding still keeps one scale.
    const extent = 2 ** (Math.round(Math.log2(raw) * 4) / 4);
    const flat = Math.hypot(fx, fy);
    // Where the view meets the ground, but never so far ahead the camera's feet fall off the map.
    const ahead = flat < 1e-3 ? 0 : Math.min(extent * 0.38, (height / Math.max(-fz, 0.05)) * flat);
    // Moving reflections pick the cars round where the view meets the ground.
    const reach = flat < 1e-3 ? 0 : Math.min(FOCUS_MAX, (height / Math.max(-fz, 0.05)) * flat);
    const gx = ex + (flat < 1e-3 ? 0 : (fx / flat) * reach);
    const gy = ey + (flat < 1e-3 ? 0 : (fy / flat) * reach);
    this.highlights.focus = [gx, gy, groundAt(gx, gy)];
    const texel = extent / this.target.width;
    const cx = Math.round((ex + (flat < 1e-3 ? 0 : (fx / flat) * ahead)) / texel) * texel;
    const cy = Math.round((ey + (flat < 1e-3 ? 0 : (fy / flat) * ahead)) / texel) * texel;
    this.center.value.set(cx, cy);
    this.extent.value = extent;

    const half = extent / 2;
    this.camera.left = -half;
    this.camera.right = half;
    this.camera.top = half;
    this.camera.bottom = -half;
    this.camera.position.set(cx, 10_000, -cy);
    this.camera.lookAt(cx, 0, -cy);
    this.camera.updateProjectionMatrix();

    const before = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    // The render clears the target itself (autoClear); a separate clear() is a pass of its own.
    const autoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(before);
    renderer.setClearColor(this.clearColor, clearAlpha);
  }

  dispose(): void {
    this.target.dispose();
    this.material.dispose();
    this.root.removeFromParent();
  }
}

/** Zero light, for materials made without car lights. */
export const NO_CAR_LIGHT: Vec3Node = vec3(0, 0, 0);
