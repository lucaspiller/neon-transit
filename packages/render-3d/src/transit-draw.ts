import type { City } from '@neon-transit/core';
import { WATER_SURFACE, heightAt } from '@neon-transit/core';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  MeshBasicNodeMaterial,
} from 'three/webgpu';
import { abs, attribute, float, fract, mix, oneMinus, smoothstep, step, time } from 'three/tsl';
import type { ShedTriangles as Triangles } from '@neon-transit/assets';
import { markGlow } from './agents-paint.ts';
import type { Fleet } from './transit-parts.ts';
import { ARROW_SPACING, ARROW_SPEED, BRAKE_GAIN, HAZARD_HZ, HAZARD_ON } from './transit-parts.ts';

/** Removes a fleet's meshes from the scene and frees their geometry. */
export function dropFleet(fleet: Fleet): void {
  for (const mesh of [...fleet.meshes, ...fleet.doors.flatMap((d) => d.meshes)]) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
  }
}

export interface PathPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Collects flat strips of quads with a colour per vertex, plus `along`
 * (metres down the strip from `start`) and `across` (-1 right to 1 left)
 * for the arrows.
 */
export class RibbonWriter {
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
export function routeMaterial(glow: number): MeshBasicNodeMaterial {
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
export function glowMaterial(glow: number): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(glow);
  material.side = DoubleSide;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -3;
  material.polygonOffsetUnits = -6;
  return material;
}

export function trianglesGeometry(part: Triangles): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(part.positions), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(part.colors), 3));
  geometry.computeBoundingSphere();
  return geometry;
}

export function ground(city: City, x: number, y: number): number {
  return Math.max(heightAt(city, x, y), WATER_SURFACE);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The signed turn from angle a to angle b, the short way round. */
export function angleTo(a: number, b: number): number {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}

/** Hazard lamps: their dim amber, all blinking together on the vehicles that have them on. */
export function hazardMaterial(): MeshBasicNodeMaterial {
  const blink = step(0.5, fract(time.mul(HAZARD_HZ)));
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(
    float(1).add(
      attribute('hazard', 'float')
        .mul(blink)
        .mul(HAZARD_ON - 1),
    ),
  );
  return material;
}

/** Brake lamps: their tail-lamp red, brighter on the vehicles braking. */
export function brakeMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(
    float(1).add(attribute('brake', 'float').mul(BRAKE_GAIN - 1)),
  );
  return material;
}

/** The neon over a marked bus or tram, added to what's under it so it glows through. */
export function neonShell(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.colorNode = markGlow();
  return material;
}
