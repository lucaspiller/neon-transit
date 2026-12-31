import type { City, CityRoads, StreetKind } from '@neon-transit/core';
import {
  STREET_KIND_NAMES,
  STREET_WIDTH,
  StreetFlag,
  fromRoadLab,
  polygonCount,
  polygonRange,
} from '@neon-transit/core';
import { draw } from '@neon-transit/roadlab/draw.ts';
import { pathWidth } from '@neon-transit/roadlab/network.ts';
import type { Coat } from '@neon-transit/roadlab/draw.ts';
import type { Surface } from '@neon-transit/roadlab/geometry.ts';
import type { Point, Station } from '@neon-transit/roadlab/math.ts';
import type { Blending } from 'three';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Mesh,
  NormalBlending,
  ShaderMaterial,
  ShapeUtils,
  Vector2,
  Vector3,
} from 'three';
import {
  BOUNDARY_COLOR,
  BRIDGE_CASING,
  MARKING_COLOR,
  MEDIAN_COLOR,
  PATH_COLOR,
  PAVEMENT_COLOR,
  STREET_COLOR,
  STREET_GLOW,
  STREET_MINOR,
  STREET_STYLE,
  rgb,
} from './map-style.ts';
import { emptyFill, fillMesh, pushVertex } from './map-ground.ts';

/** A straight piece of line with its own width and colour. */
/** Road Lab's tram track colour, #efb582. */
export const TRACK_COLOUR = new Vector3(0xef / 255, 0xb5 / 255, 0x82 / 255);

export interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Width in metres. */
  width: number;
  /** Never thinner than this on screen, so lines survive zooming out. */
  minPixels: number;
  /** Colour already scaled by brightness. */
  color: Vector3;
  /** Dashed in screen space. */
  dashed: boolean;
  /** How far along its line the segment starts, in metres, so dashes run on across segments. */
  start?: number;
}

export interface SegmentStyle {
  /** glow: soft falloff, added on top; solid: an antialiased line. */
  profile: 'glow' | 'solid';
  widthScale: number;
  opacity: number;
  /** How far past each end the quad reaches, in half widths, so joins have no notches. */
  cap?: number;
}

/** The city's street centre lines and surfaces as Road Lab lays them out. */
export interface StreetGeometry {
  readonly city: City;
  readonly roads: CityRoads;
}

/** A polyline from Road Lab stations in city coordinates, dropping points on straight runs. */
export function cityLine(rows: readonly Station[]): Vector2[] {
  const out: Vector2[] = [];
  rows.forEach(({ p, dir }, i) => {
    const before = rows[i - 1]?.dir;
    const after = rows[i + 1];
    // A point between two that run the same way adds nothing.
    if (
      before !== undefined &&
      after !== undefined &&
      Math.abs(before.x * dir.y - before.y * dir.x) < 1e-5 &&
      Math.abs(after.dir.x * dir.y - after.dir.y * dir.x) < 1e-5 &&
      before.x * dir.x + before.y * dir.y > 0
    ) {
      return;
    }
    const q = fromRoadLab(p);
    out.push(new Vector2(q.x, q.y));
  });
  return out;
}

/** A polyline as segments; each starts where the last ended along the line, so dashes run on. */
export function lineSegments(
  points: readonly Vector2[],
  style: Omit<Segment, 'ax' | 'ay' | 'bx' | 'by' | 'start'>,
): Segment[] {
  const out: Segment[] = [];
  let start = 0;
  points.forEach((a, i) => {
    const b = points[i + 1];
    if (b === undefined) {
      return;
    }
    out.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, start, ...style });
    start += a.distanceTo(b);
  });
  return out;
}

/**
 * Each street's centre line from node to node, as Road Lab curves it, for
 * the streets `pick` styles; `trimmed` stops it where the street's own
 * surface ends at a junction or bend. `edges` holds the street edge of each
 * segment.
 */
export function streetLines(
  { city, roads }: StreetGeometry,
  pick: (
    edge: number,
    kind: StreetKind,
    flags: number,
  ) => Omit<Segment, 'ax' | 'ay' | 'bx' | 'by' | 'start'> | undefined,
  trimmed = false,
): { segments: Segment[]; edges: number[] } {
  const { kind, flags } = city.edges;
  const segments: Segment[] = [];
  const edges: number[] = [];
  const lines = trimmed ? roads.layout.streets.map(({ rows }) => rows) : roads.layout.samples;
  lines.forEach((rows, e) => {
    const style = pick(e, (kind[e] ?? 0) as StreetKind, flags[e] ?? 0);
    if (style === undefined) {
      return;
    }
    const pieces = lineSegments(cityLine(rows), style);
    segments.push(...pieces);
    edges.push(...pieces.map(() => e));
  });
  return { segments, edges };
}

/** The street kind of a Road Lab road type. */
export function kindOf(type: string): StreetKind {
  return Math.max(
    0,
    STREET_KIND_NAMES.indexOf(type as (typeof STREET_KIND_NAMES)[number]),
  ) as StreetKind;
}

/** Asphalt colour per kind: minor streets lean blue and dim, so the major ones read brightest. */
export function asphaltColor(kind: StreetKind): Vector3 {
  const { light } = STREET_STYLE[kind];
  return rgb(STREET_COLOR)
    .lerp(rgb(STREET_MINOR), 1 - light)
    .multiplyScalar(light);
}

/**
 * Road Lab's road surfaces, flat: pavements, then asphalt coloured by street
 * kind, then boulevard medians. Junctions take the colour of their biggest
 * street. Paths have no surface here; they are drawn as solid lines.
 */
export function createRoadSurfaces(
  { city, roads }: StreetGeometry,
  coats: readonly Coat[],
): Mesh<BufferGeometry, ShaderMaterial> {
  const { layout, network } = roads;
  const { from, to, kind, flags } = city.edges;
  const isPath = (e: number): boolean => ((flags[e] ?? 0) & StreetFlag.path) !== 0;
  // Per node, the biggest street kind meeting there; -1 for paths only.
  const nodeKind = new Int8Array(network.nodes.length).fill(-1);
  for (let e = 0; e < from.length; e++) {
    if (isPath(e)) {
      continue;
    }
    for (const n of [from[e] ?? 0, to[e] ?? 0]) {
      nodeKind[n] = Math.max(nodeKind[n] ?? -1, kind[e] ?? 0);
    }
  }
  const areas: { surface: Surface; kind: StreetKind }[] = [];
  layout.streets.forEach((surface, e) => {
    if (!isPath(e)) {
      areas.push({ surface, kind: (kind[e] ?? 0) as StreetKind });
    }
  });
  for (const bend of layout.bends) {
    if (bend.type !== 'path') {
      areas.push({ surface: bend, kind: kindOf(bend.type) });
    }
  }
  for (const transition of layout.transitions) {
    const [a, b] = transition.types;
    areas.push({ surface: transition, kind: Math.max(kindOf(a), kindOf(b)) as StreetKind });
  }
  for (const junction of layout.junctions) {
    const k = nodeKind[junction.node] ?? -1;
    if (k >= 0) {
      areas.push({ surface: junction, kind: k as StreetKind });
    }
  }
  const out = emptyFill();
  const fill = (polygon: readonly Point[], color: Vector3): void => {
    const contour = polygon.map((p) => {
      const q = fromRoadLab(p);
      return new Vector2(q.x, q.y);
    });
    if (contour.length < 3) {
      return;
    }
    const first = out.rim.length;
    for (const p of contour) {
      pushVertex(out, p.x, p.y, color, color, 0);
    }
    for (const [i, j, k] of ShapeUtils.triangulateShape(contour, [])) {
      out.index.push(first + (i ?? 0), first + (j ?? 0), first + (k ?? 0));
    }
  };
  const pavement = rgb(PAVEMENT_COLOR);
  for (const { surface } of areas) {
    fill(surface.pavement, pavement);
  }
  const asphalt = STREET_KIND_NAMES.map((_, k) => asphaltColor(k as StreetKind));
  for (const { surface, kind: k } of areas) {
    fill(surface.asphalt, asphalt[k] ?? pavement);
  }
  const median = rgb(MEDIAN_COLOR);
  for (const polygon of coats.find(({ id }) => id === 'reservation')?.fills ?? []) {
    fill(polygon, median);
  }
  const mesh = fillMesh(out, 0);
  // Opaque meshes draw before every transparent one; this has to sit between the glow and the paint.
  mesh.material.transparent = true;
  return mesh;
}

/** Road Lab's lane and edge lines, dashes cut on the CPU since their gaps are in metres. */
export function markingSegments(coats: readonly Coat[]): Segment[] {
  const color = rgb(MARKING_COLOR);
  const out: Segment[] = [];
  for (const stroke of coats.find(({ id }) => id === 'markings')?.strokes ?? []) {
    const style = { width: stroke.width, minPixels: 0, color, dashed: false };
    const points = stroke.points.map((p) => {
      const q = fromRoadLab(p);
      return new Vector2(q.x, q.y);
    });
    if (stroke.dash === undefined) {
      out.push(...lineSegments(points, style));
      continue;
    }
    const [dash, gap] = stroke.dash;
    const period = dash + gap;
    // Distance into the pattern at the line's start.
    let phase = stroke.offset ?? 0;
    points.forEach((a, i) => {
      const b = points[i + 1];
      if (b === undefined) {
        return;
      }
      const length = a.distanceTo(b);
      let at = 0;
      while (at < length) {
        const into = (((phase + at) % period) + period) % period;
        const step =
          into < dash ? Math.min(dash - into, length - at) : Math.min(period - into, length - at);
        if (into < dash && step > 1e-3) {
          const p = a.clone().lerp(b, at / length);
          const q = a.clone().lerp(b, (at + step) / length);
          out.push({ ax: p.x, ay: p.y, bx: q.x, by: q.y, ...style });
        }
        at += Math.max(step, 1e-3);
      }
      phase += length;
    });
  }
  return out;
}

/**
 * Bottom to top: a glow under the major streets, a bright casing under
 * bridges, Road Lab's road surfaces, their painted lines, then paths as solid
 * lines along the middle, from pavement to pavement.
 */
export function createStreetLayers(
  streets: StreetGeometry,
): Mesh<BufferGeometry, ShaderMaterial>[] {
  const isPath = (flags: number): boolean => (flags & StreetFlag.path) !== 0;
  const isBridge = (flags: number): boolean => (flags & StreetFlag.bridge) !== 0;
  const coats = draw(streets.roads.network, streets.roads.layout);
  const glow = createSegments(
    streetLines(streets, (_e, kind, flags) =>
      kind < 2 || isPath(flags)
        ? undefined
        : {
            width: STREET_WIDTH[kind] * 2.2,
            minPixels: 7,
            color: rgb(STREET_GLOW).multiplyScalar(STREET_STYLE[kind].light),
            dashed: false,
          },
    ).segments,
    { profile: 'glow', widthScale: 1, opacity: 0.35 },
  );
  const casing = createSegments(
    streetLines(
      streets,
      (_e, kind, flags) =>
        isBridge(flags)
          ? {
              width: STREET_WIDTH[kind] + 6,
              minPixels: 3,
              color: rgb(BRIDGE_CASING),
              dashed: false,
            }
          : undefined,
      true,
    ).segments,
    { profile: 'solid', widthScale: 1, opacity: 1, cap: 0 },
  );
  const surfaces = createRoadSurfaces(streets, coats);
  const markings = createSegments(markingSegments(coats), {
    profile: 'solid',
    widthScale: 1,
    opacity: 0.8,
  });
  const paths = createSegments(
    streetLines(streets, (_e, _kind, flags) =>
      isPath(flags)
        ? { width: pathWidth, minPixels: 1.2, color: rgb(PATH_COLOR), dashed: false }
        : undefined,
    ).segments,
    { profile: 'solid', widthScale: 1, opacity: 0.9, cap: 0 },
  );
  return [glow, casing, surfaces, markings, paths];
}

/**
 * Edges between blocks of different districts, found by matching block
 * outlines: neighbouring blocks share the street between them.
 */
export function districtBoundaries(city: City): Segment[] {
  const { polygons, district } = city.blocks;
  const seen = new Map<string, number>();
  const out: Segment[] = [];
  const color = rgb(BOUNDARY_COLOR);
  const key = (x: number, y: number): string => `${x.toFixed(1)},${y.toFixed(1)}`;
  for (let b = 0; b < polygonCount(polygons); b++) {
    const [begin, end] = polygonRange(polygons, b);
    const d = district[b] ?? 0;
    for (let v = begin; v < end; v++) {
      const w = v + 1 < end ? v + 1 : begin;
      const ax = polygons.x[v] ?? 0;
      const ay = polygons.y[v] ?? 0;
      const bx = polygons.x[w] ?? 0;
      const by = polygons.y[w] ?? 0;
      const ka = key(ax, ay);
      const kb = key(bx, by);
      const edge = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const other = seen.get(edge);
      if (other === undefined) {
        seen.set(edge, d);
      } else if (other !== d) {
        out.push({ ax, ay, bx, by, width: 3, minPixels: 1.4, color, dashed: true });
      }
    }
  }
  return out;
}

/**
 * One quad per segment, all in one mesh. The shader sets the width, so it
 * can keep a minimum size in pixels and dash in screen space.
 */
export function createSegments(
  segments: readonly Segment[],
  style: SegmentStyle,
): Mesh<BufferGeometry, ShaderMaterial> {
  const count = segments.length;
  const centre = new Float32Array(count * 4 * 3);
  const side = new Float32Array(count * 4 * 2);
  const along = new Float32Array(count * 4 * 2);
  const across = new Float32Array(count * 4);
  const distance = new Float32Array(count * 4);
  const width = new Float32Array(count * 4 * 2);
  const color = new Float32Array(count * 4 * 4);
  const index = new Uint32Array(count * 6);
  segments.forEach((s, e) => {
    const length = Math.hypot(s.bx - s.ax, s.by - s.ay) || 1;
    const dx = (s.bx - s.ax) / length;
    const dy = (s.by - s.ay) / length;
    // Corners: start-left, start-right, end-right, end-left.
    const corners = [
      [s.ax, s.ay, 1, -1, s.start ?? 0],
      [s.ax, s.ay, -1, -1, s.start ?? 0],
      [s.bx, s.by, -1, 1, (s.start ?? 0) + length],
      [s.bx, s.by, 1, 1, (s.start ?? 0) + length],
    ] as const;
    corners.forEach(([cx, cy, sideSign, end, d], k) => {
      const v = e * 4 + k;
      centre.set([cx, cy, 0], v * 3);
      side.set([-dy * sideSign, dx * sideSign], v * 2);
      along.set([dx * end, dy * end], v * 2);
      across[v] = sideSign;
      distance[v] = d;
      width.set([s.width * style.widthScale, s.minPixels], v * 2);
      color.set([s.color.x, s.color.y, s.color.z, s.dashed ? 1 : 0], v * 4);
    });
    index.set([e * 4, e * 4 + 1, e * 4 + 2, e * 4, e * 4 + 2, e * 4 + 3], e * 6);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(centre, 3));
  geometry.setAttribute('side', new BufferAttribute(side, 2));
  geometry.setAttribute('along', new BufferAttribute(along, 2));
  geometry.setAttribute('across', new BufferAttribute(across, 1));
  geometry.setAttribute('distance', new BufferAttribute(distance, 1));
  geometry.setAttribute('widths', new BufferAttribute(width, 2));
  geometry.setAttribute('tint', new BufferAttribute(color, 4));
  geometry.setIndex(new BufferAttribute(index, 1));
  const glow = style.profile === 'glow';
  const blending: Blending = glow ? AdditiveBlending : NormalBlending;
  const material = new ShaderMaterial({
    uniforms: {
      cap: { value: style.cap ?? 0 },
      metresPerPixel: { value: 1 },
      opacity: { value: style.opacity },
    },
    defines: glow ? { GLOW: 1 } : {},
    vertexShader: /* glsl */ `
      uniform float metresPerPixel, cap;
      attribute vec2 side, along, widths;
      attribute float across, distance;
      attribute vec4 tint;
      varying float vAcross, vHalfPx, vDistancePx, vDashed;
      varying vec3 vColor;
      void main() {
        float halfWidth = max(widths.x, widths.y * metresPerPixel) * 0.5;
        // At least a pixel and a half wide, so thin lines antialias instead of vanishing.
        float drawn = max(halfWidth, 0.75 * metresPerPixel);
        vec2 p = position.xy + (side + along * cap) * drawn;
        vAcross = across * drawn / halfWidth;
        vHalfPx = halfWidth / metresPerPixel;
        vDistancePx = distance / metresPerPixel;
        vDashed = tint.w;
        vColor = tint.rgb;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float opacity;
      varying float vAcross, vHalfPx, vDistancePx, vDashed;
      varying vec3 vColor;
      void main() {
        if (vDashed > 0.5 && fract(vDistancePx / 7.0) > 0.55) discard;
      #ifdef GLOW
        float d = clamp(1.0 - abs(vAcross), 0.0, 1.0);
        float alpha = d * d;
      #else
        // Coverage of a line antialiased over a pixel; one thinner than a
        // pixel fades rather than shrinking.
        float fromCentre = abs(vAcross) * vHalfPx;
        float alpha = clamp(vHalfPx - fromCentre + 0.5, 0.0, 1.0) * min(vHalfPx * 2.0, 1.0);
      #endif
        gl_FragColor = vec4(vColor, opacity * alpha);
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending,
  });
  return new Mesh(geometry, material);
}
