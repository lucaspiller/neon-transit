import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshBasicNodeMaterial,
} from 'three/webgpu';
import { cameraPosition, exp, float, positionWorld, uv, vec3 } from 'three/tsl';
import type { Landscape } from './surroundings-field.ts';
import { hash2 } from './surroundings-noise.ts';
import { woodsAt } from './surroundings-cover.ts';

/**
 * A few villages' lights on the hillsides, for the night: each a loose cluster of warm
 * glows (crossed, additive quads, a few triangles apiece, all one draw) on gentle open
 * slopes a kilometre or more from the city. Hidden by day. Made up, seeded, nowhere in
 * particular.
 */

const VILLAGES = 14;
const SPACING = 1000;
/** Metres from the city's edge a village may stand at. */
const NEAREST = 700;
const FURTHEST = 5200;
/** A light's size, metres, and how fast it dims with distance from the eye (per metre). */
const GLOW = 12;
const DIM = 1 / 9000;

export interface Villages {
  readonly root: Group;
  /** Where the villages stand, city metres. */
  readonly centres: readonly (readonly [number, number])[];
  setDay(on: boolean): void;
  dispose(): void;
  readonly stats: { readonly triangles: number; readonly draws: number };
}

export function createVillages(land: Landscape, seed: number, size: number): Villages {
  const lights: number[] = [];
  const centres: [number, number][] = [];
  for (let n = 0; n < 900 && centres.length < VILLAGES; n++) {
    const x = (hash2(n, 1, seed + 71) * 2 - 0.5) * (size + 2 * FURTHEST) - FURTHEST + size * 0.25;
    const y = (hash2(n, 2, seed + 71) * 2 - 0.5) * (size + 2 * FURTHEST) - FURTHEST + size * 0.25;
    const d = land.outside(x, y);
    const h = land.height(x, y);
    if (d < NEAREST || d > FURTHEST || h < 6 || h > 380) {
      continue;
    }
    const dh = 40;
    const slope = Math.hypot(land.height(x + dh, y) - h, land.height(x, y + dh) - h) / dh;
    if (slope > 0.3 || woodsAt(seed, x, y, h, slope, d) > 0.55) {
      continue;
    }
    if (centres.some(([cx, cy]) => Math.hypot(cx - x, cy - y) < SPACING)) {
      continue;
    }
    centres.push([x, y]);
    const count = 12 + Math.floor(hash2(n, 3, seed) * 20);
    const radius = 50 + hash2(n, 4, seed) * 80;
    for (let k = 0; k < count; k++) {
      const a = hash2(n, k + 10, seed + 5) * Math.PI * 2;
      // Thicker at the middle.
      const r = radius * hash2(n, k + 10, seed + 6) ** 1.5;
      const lx = x + Math.cos(a) * r;
      const ly = y + Math.sin(a) * r;
      const lh = land.height(lx, ly);
      if (lh > 3) {
        lights.push(lx, ly, lh + 3, 0.7 + hash2(n, k, seed + 7) * 0.6);
      }
    }
  }
  const count = lights.length / 4;
  // Two crossed quads standing on the origin, z up.
  const pos = new Float32Array([
    -0.5, 0, 0, 0.5, 0, 0, 0.5, 0, 1, -0.5, 0, 1, 0, -0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1,
  ]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1]);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  material.transparent = true;
  material.depthWrite = false;
  material.blending = AdditiveBlending;
  const centre = uv().sub(0.5).mul(2);
  const fall = float(1).sub(centre.length()).max(0);
  const shine = fall.mul(fall).mul(fall);
  const eye = positionWorld.sub(cameraPosition).length();
  material.colorNode = vec3(2.6, 1.5, 0.6)
    .mul(shine)
    .mul(exp(eye.mul(-DIM)));
  material.opacityNode = float(1);
  const mesh = new InstancedMesh(geometry, material, Math.max(1, count));
  const m = new Matrix4();
  for (let n = 0; n < count; n++) {
    const s = GLOW * (lights[n * 4 + 3] ?? 1);
    m.makeScale(s, s, s).setPosition(
      lights[n * 4] ?? 0,
      lights[n * 4 + 1] ?? 0,
      lights[n * 4 + 2] ?? 0,
    );
    mesh.setMatrixAt(n, m);
  }
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.frustumCulled = false;
  mesh.name = 'village-lights';
  const root = new Group();
  root.name = 'villages';
  root.add(mesh);
  return {
    root,
    centres,
    setDay(on) {
      root.visible = !on;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.dispose();
    },
    stats: { triangles: count * 4, draws: count > 0 ? 1 : 0 },
  };
}
