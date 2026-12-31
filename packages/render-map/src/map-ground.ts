import type { City, LandUse } from '@neon-transit/core';
import { BlockKind, LAND_USES, dominantUse, polygonCount, polygonRange } from '@neon-transit/core';
import type { Vector3 } from 'three';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  FloatType,
  Mesh,
  RGFormat,
  ShaderMaterial,
  ShapeUtils,
  Vector2,
} from 'three';
import {
  BLOCK_COLORS,
  CONTOUR,
  CONTOUR_STEP,
  GROUND_HIGH,
  GROUND_LOW,
  SHORE,
  STEEP,
  USE_COLORS,
  WATER_DEEP,
  WATER_SHALLOW,
  districtColor,
  rgb,
} from './map-style.ts';

/**
 * One quad over the city. Heights and slopes come from a texture sampled
 * bilinearly in the shader, the same way heightAt does, so the shoreline
 * drawn is exactly where isWater says the water is.
 */
export function createGround(city: City): Mesh<BufferGeometry, ShaderMaterial> {
  const { samples, heights } = city.terrain;
  const cell = city.size / (samples - 1);
  const at = (i: number, j: number): number =>
    heights[
      Math.min(Math.max(j, 0), samples - 1) * samples + Math.min(Math.max(i, 0), samples - 1)
    ] ?? 0;
  // Height and slope (rise over run) per sample.
  const texels = new Float32Array(samples * samples * 2);
  let low = Infinity;
  let high = -Infinity;
  for (let j = 0; j < samples; j++) {
    for (let i = 0; i < samples; i++) {
      const h = at(i, j);
      low = Math.min(low, h);
      high = Math.max(high, h);
      const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * cell);
      const dy = (at(i, j + 1) - at(i, j - 1)) / (2 * cell);
      texels[(j * samples + i) * 2] = h;
      texels[(j * samples + i) * 2 + 1] = Math.hypot(dx, dy);
    }
  }
  const texture = new DataTexture(texels, samples, samples, RGFormat, FloatType);
  texture.needsUpdate = true;
  const size = city.size;
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([0, 0, 0, size, 0, 0, size, size, 0, 0, size, 0]), 3),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new ShaderMaterial({
    uniforms: {
      terrain: { value: texture },
      samples: { value: samples },
      size: { value: size },
      low: { value: Math.max(low, 0) },
      range: { value: Math.max(high - Math.max(low, 0), 1) },
      lowColor: { value: rgb(GROUND_LOW) },
      highColor: { value: rgb(GROUND_HIGH) },
      contourColor: { value: rgb(CONTOUR) },
      contourStep: { value: CONTOUR_STEP },
      waterShallow: { value: rgb(WATER_SHALLOW) },
      waterDeep: { value: rgb(WATER_DEEP) },
      shoreColor: { value: rgb(SHORE) },
      steep: { value: STEEP },
    },
    vertexShader: /* glsl */ `
      varying vec2 vWorld;
      void main() {
        vWorld = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D terrain;
      uniform float samples, size, low, range, contourStep, steep;
      uniform vec3 lowColor, highColor, contourColor, waterShallow, waterDeep, shoreColor;
      varying vec2 vWorld;
      // Bilinear between samples, as heightAt does.
      vec2 terrainAt(vec2 p) {
        float last = samples - 1.0;
        vec2 g = clamp(p / size * last, 0.0, last);
        vec2 g0 = min(floor(g), last - 1.0);
        vec2 f = g - g0;
        ivec2 i = ivec2(g0);
        vec2 south = mix(texelFetch(terrain, i, 0).rg, texelFetch(terrain, i + ivec2(1, 0), 0).rg, f.x);
        vec2 north = mix(texelFetch(terrain, i + ivec2(0, 1), 0).rg, texelFetch(terrain, i + ivec2(1, 1), 0).rg, f.x);
        return mix(south, north, f.y);
      }
      float contour(float h) {
        return 1.0 - clamp(abs(fract(h - 0.5) - 0.5) / max(fwidth(h), 1e-5), 0.0, 1.0);
      }
      void main() {
        vec2 t = terrainAt(vWorld);
        float height = t.x;
        // Pixels from the shoreline, signed: negative in the water.
        float shorePx = height / max(fwidth(height), 1e-5);
        vec3 color;
        if (height < 0.0) {
          color = mix(waterShallow, waterDeep, clamp(-height / 8.0, 0.0, 1.0));
          // A soft halo off the shore, a few pixels wide at any zoom.
          color += shoreColor * 0.22 * exp(shorePx / 3.0);
        } else {
          color = mix(lowColor, highColor, clamp((height - low) / range, 0.0, 1.0));
          // Too steep to build on: darker, with a fine hatch.
          float s = smoothstep(steep, steep * 1.3, t.y);
          float hatch = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 5.0));
          color *= 1.0 - s * (0.35 + 0.25 * hatch);
          // Contours: one pixel wide at any zoom.
          float minor = contour(height / contourStep);
          float major = contour(height / (contourStep * 5.0));
          color = mix(color, contourColor, max(minor * 0.4, major * 0.8));
        }
        float shore = 1.0 - clamp(abs(shorePx) - 0.3, 0.0, 1.0);
        color = mix(color, shoreColor, shore * 0.75);
        gl_FragColor = vec4(color, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  return new Mesh(geometry, material);
}

/**
 * Polygons filled with one shader. Each vertex carries a land-use colour and
 * a district colour (the overlay picks one) and `rim`, 0 at the polygon's
 * centre and 1 on its outline, which the shader turns into a hairline gap
 * of constant pixel width that fades out when the polygon gets too small.
 */
export interface FillBuffers {
  position: number[];
  colorA: number[];
  colorB: number[];
  rim: number[];
  index: number[];
}

export function emptyFill(): FillBuffers {
  return { position: [], colorA: [], colorB: [], rim: [], index: [] };
}

export function pushVertex(
  out: FillBuffers,
  x: number,
  y: number,
  a: Vector3,
  b: Vector3,
  rim: number,
): number {
  const v = out.rim.length;
  out.position.push(x, y, 0);
  out.colorA.push(a.x, a.y, a.z);
  out.colorB.push(b.x, b.y, b.z);
  out.rim.push(rim);
  return v;
}

export function createBlocks(city: City): Mesh<BufferGeometry, ShaderMaterial> {
  const { polygons, kind, district } = city.blocks;
  const out = emptyFill();
  for (let b = 0; b < polygonCount(polygons); b++) {
    const [begin, end] = polygonRange(polygons, b);
    const contour: Vector2[] = [];
    for (let v = begin; v < end; v++) {
      contour.push(new Vector2(polygons.x[v] ?? 0, polygons.y[v] ?? 0));
    }
    if (contour.length < 3) {
      continue;
    }
    const blockKind = (kind[b] ?? 0) as BlockKind;
    const a = rgb(BLOCK_COLORS[blockKind]);
    const tint = rgb(districtColor(district[b] ?? 0)).multiplyScalar(0.13);
    const bColor = blockKind === BlockKind.park ? a.clone().lerp(tint, 0.5) : tint;
    const first = out.rim.length;
    for (const p of contour) {
      pushVertex(out, p.x, p.y, a, bColor, 0);
    }
    // Blocks aren't convex: ear clipping.
    for (const [i, j, k] of ShapeUtils.triangulateShape(contour, [])) {
      out.index.push(first + (i ?? 0), first + (j ?? 0), first + (k ?? 0));
    }
  }
  return fillMesh(out, 0);
}

export function createLots(city: City): Mesh<BufferGeometry, ShaderMaterial> {
  const lots = city.lots;
  const { polygons } = lots;
  const out = emptyFill();
  const useColors = Object.fromEntries(
    LAND_USES.map((use) => [use, rgb(USE_COLORS[use])]),
  ) as Record<LandUse, Vector3>;
  const empty = rgb(0x30303c);
  for (let l = 0; l < polygonCount(polygons); l++) {
    const [begin, end] = polygonRange(polygons, l);
    if (end - begin < 3) {
      continue;
    }
    const density = lots.density[l] ?? 0;
    const use = dominantUse(lots, l);
    // Denser lots glow brighter; never quite black, never quite full.
    const a = (use === undefined ? empty : useColors[use])
      .clone()
      .multiplyScalar(0.16 + 0.36 * density);
    const b = rgb(districtColor(lots.district[l] ?? 0)).multiplyScalar(0.2 + 0.35 * density);
    // Convex: a fan around the centroid, so rim runs 0 to 1 towards the outline.
    let cx = 0;
    let cy = 0;
    for (let v = begin; v < end; v++) {
      cx += polygons.x[v] ?? 0;
      cy += polygons.y[v] ?? 0;
    }
    const centre = pushVertex(out, cx / (end - begin), cy / (end - begin), a, b, 0);
    for (let v = begin; v < end; v++) {
      pushVertex(out, polygons.x[v] ?? 0, polygons.y[v] ?? 0, a, b, 1);
    }
    const count = end - begin;
    for (let k = 0; k < count; k++) {
      out.index.push(centre, centre + 1 + k, centre + 1 + ((k + 1) % count));
    }
  }
  return fillMesh(out, 1);
}

export function fillMesh(out: FillBuffers, outline: number): Mesh<BufferGeometry, ShaderMaterial> {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(out.position), 3));
  geometry.setAttribute('colorA', new BufferAttribute(Float32Array.from(out.colorA), 3));
  geometry.setAttribute('colorB', new BufferAttribute(Float32Array.from(out.colorB), 3));
  geometry.setAttribute('rim', new BufferAttribute(Float32Array.from(out.rim), 1));
  geometry.setIndex(new BufferAttribute(Uint32Array.from(out.index), 1));
  const material = new ShaderMaterial({
    uniforms: { mode: { value: 0 }, outline: { value: outline } },
    vertexShader: /* glsl */ `
      attribute vec3 colorA, colorB;
      attribute float rim;
      uniform float mode;
      varying vec3 vColor;
      varying float vRim;
      void main() {
        vColor = mix(colorA, colorB, mode);
        vRim = rim;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float outline;
      varying vec3 vColor;
      varying float vRim;
      void main() {
        float w = fwidth(vRim);
        // Roughly pixels in from the outline.
        float px = (1.0 - vRim) / max(w, 1e-6);
        float edge = 1.0 - smoothstep(0.4, 1.4, px);
        // Below about 8 pixels across, a gap per lot is noise: let lots merge.
        float shown = outline * (1.0 - smoothstep(0.14, 0.3, w));
        gl_FragColor = vec4(mix(vColor, vColor * 0.2, edge * shown), 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  return new Mesh(geometry, material);
}
