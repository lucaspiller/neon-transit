import { Matrix4 } from 'three';
import type { Vec3 } from './mesh.ts';
import { MeshData } from './mesh.ts';
import type { Polygon } from './polygon.ts';
import { alongEdge, ccw, edgeNormal } from './polygon.ts';
import { dropHidden } from './hidden.ts';

/**
 * The materials every asset draws from. Each part of an asset names one,
 * and parts with the same material merge into one geometry.
 *
 * - `facade`: walls, with the window shader where the paint has a facade.
 * - `roof`: roofs and other wet, mostly horizontal surfaces.
 * - `stone`: plaster, stone and concrete trim without windows.
 * - `metal`: poles, fittings, plant.
 * - `paint`: vehicle bodies and painted metal, a little glossier.
 * - `rubber`: tyres, seals, the black bits.
 * - `glass`: dark opaque glass.
 * - `clear`: see-through glass (shelters, shopfronts).
 * - `paving`: wet flagstones, the flags and their joints drawn by the shader
 *   on uv in metres (x across, y along): one quad paves a whole path.
 * - `glow`: plain light; the vertex colour is HDR light.
 * - `sign`: light with a glyph pattern, for signs and screens.
 * - `cabin`: a vehicle's windows onto its lit cabin: dark smoked glass by day, the vertex
 *   colour as HDR glow at night.
 */
export const MATERIALS = [
  'facade',
  'roof',
  'paving',
  'stone',
  'metal',
  'paint',
  'rubber',
  'glass',
  'clear',
  'glow',
  'sign',
  'cabin',
] as const;
export type MaterialName = (typeof MATERIALS)[number];

/**
 * A flat, lit face that casts light, such as a sign: it lights only what is
 * in front of it, and wet ground reflects it as a shape, not a point.
 */
export interface LightArea {
  /** Unit, pointing out of the lit face, in the asset's z-up space. */
  readonly normal: Vec3;
  /** Metres across the face (horizontal for a wall sign). */
  readonly width: number;
  /** Metres up the face. */
  readonly height: number;
}

/**
 * A light the asset casts. The view bakes it into the ground's light map;
 * with `area` it is a lit face (a sign) and `position` is the face's centre.
 */
export interface LightSpec {
  readonly position: Vec3;
  /** Linear RGB. */
  readonly color: Vec3;
  /** Candela: PointLight intensity with physical falloff. A street lamp is a few hundred. */
  readonly intensity: number;
  /** Metres to zero. */
  readonly range: number;
  /**
   * A rectangular source facing one way. Its intensity is the face's mean
   * lit strength times its area (dark gaps between glyph strokes count as
   * dark), so a thin stroke on a black board lights little.
   */
  readonly area?: LightArea;
}

/** A generated asset: one mesh per material plus its lights, z-up, metres. */
export interface AssetBuild {
  readonly parts: ReadonlyMap<MaterialName, MeshData>;
  readonly lights: readonly LightSpec[];
}

export class AssetBuilder {
  private readonly meshes = new Map<MaterialName, MeshData>();
  private readonly lightList: LightSpec[] = [];

  /** Adds a mesh in the given material, moved by `matrix` if given. */
  add(material: MaterialName, mesh: MeshData, matrix?: Matrix4): this {
    let target = this.meshes.get(material);
    if (target === undefined) {
      target = new MeshData();
      this.meshes.set(material, target);
    }
    target.append(mesh, matrix);
    return this;
  }

  light(spec: LightSpec, matrix?: Matrix4): this {
    if (matrix === undefined) {
      this.lightList.push(spec);
    } else {
      const m = matrix.elements;
      const [x, y, z] = spec.position;
      const position: Vec3 = [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
      ];
      const area = spec.area;
      if (area === undefined) {
        this.lightList.push({ ...spec, position });
      } else {
        // The normal turns with the matrix but doesn't move. Lit faces are
        // placed by rigid frames (place, edgeFrame), so the size stays put.
        const [nx, ny, nz] = area.normal;
        const tx = m[0] * nx + m[4] * ny + m[8] * nz;
        const ty = m[1] * nx + m[5] * ny + m[9] * nz;
        const tz = m[2] * nx + m[6] * ny + m[10] * nz;
        const length = Math.hypot(tx, ty, tz) || 1;
        this.lightList.push({
          ...spec,
          position,
          area: { ...area, normal: [tx / length, ty / length, tz / length] },
        });
      }
    }
    return this;
  }

  /** Copies another build in, moved by `matrix`. */
  include(build: AssetBuild, matrix?: Matrix4): this {
    for (const [material, mesh] of build.parts) {
      this.add(material, mesh, matrix);
    }
    for (const light of build.lights) {
      this.light(light, matrix);
    }
    return this;
  }

  /** The asset, without the faces its solid parts hide (see hidden.ts). */
  build(): AssetBuild {
    const opaque = [...this.meshes].filter(([name]) => name !== 'clear').map(([, m]) => m);
    dropHidden(this.meshes.values(), opaque);
    return { parts: this.meshes, lights: this.lightList };
  }
}

/** Translate, then rotate about z (radians), then scale. */
export function place(x: number, y: number, z: number, rotZ = 0, scale: Vec3 = [1, 1, 1]): Matrix4 {
  return new Matrix4()
    .makeTranslation(x, y, z)
    .multiply(new Matrix4().makeRotationZ(rotZ))
    .multiply(new Matrix4().makeScale(scale[0], scale[1], scale[2]));
}

/**
 * A frame on edge i of a footprint, a share t along it: x runs along the
 * edge, y points out of the building, z up, origin on the edge at height z.
 * Components (shopfronts, signs, AC units) are modelled in this frame.
 */
export function edgeFrame(polygon: Polygon, i: number, t: number, z = 0, out = 0): Matrix4 {
  const shape = ccw(polygon);
  const [px, py] = alongEdge(shape, i, t);
  const [nx, ny] = edgeNormal(shape, i);
  // x is the normal turned a quarter right, so x, y, z stay right-handed
  // (x then runs from the edge's end back toward its start).
  const ex = ny;
  const ey = -nx;
  return new Matrix4().set(
    ex,
    nx,
    0,
    px + nx * out,
    ey,
    ny,
    0,
    py + ny * out,
    0,
    0,
    1,
    z,
    0,
    0,
    0,
    1,
  );
}

export function triangleCount(build: AssetBuild): number {
  let sum = 0;
  for (const mesh of build.parts.values()) {
    sum += mesh.triangleCount;
  }
  return sum;
}
