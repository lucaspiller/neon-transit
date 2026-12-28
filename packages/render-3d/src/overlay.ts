import type { City, LandUse, StreetKind } from '@neon-transit/core';
import {
  dominantUse,
  lotCells,
  polygonCount,
  polygonRange,
  STREET_WIDTH,
  StreetFlag,
} from '@neon-transit/core';
import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { MATERIALS, srgb } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  RGBAFormat,
  UnsignedByteType,
} from 'three/webgpu';
import { attribute, mix, positionWorld, step, texture, uniform, vec2 } from 'three/tsl';
import { halfWidth, STREET_LIFT, surfaceAt } from './streets.ts';

/**
 * Data overlays over the 3D city, the way Cities in Motion does them: the
 * buildings go dark and glow in a colour that says something about where
 * they stand, or the streets light up by how full they are.
 *
 * - landuse: each building in its lot's main use, the map's colours.
 * - traffic: a glowing ribbon over every street, green to yellow to red.
 * - demand: trip starts (amber) and destinations (cyan) per zone cell.
 * - coverage: how well served by stops each zone cell is, red to green.
 *
 * Buildings read 2 textures over the city by world position: one of lot
 * uses, built once, and one of the zone grid, refilled from sim output and
 * blended by the GPU so cells fade into each other.
 */
export const CITY_OVERLAYS = ['none', 'landuse', 'traffic', 'demand', 'coverage'] as const;
export type CityOverlayName = (typeof CITY_OVERLAYS)[number];

/** The sim output the overlays read; the sim's output has this shape. */
export interface OverlayState {
  /** Per street edge: the fuller direction's load, 0 to 1; -1 when closed. */
  readonly edgeLoad: Float32Array;
  /** The zone grid from (0, 0): cells per side and cell size in metres. */
  readonly zoneCols: number;
  readonly zoneSize: number;
  readonly demandOut: Float32Array;
  readonly demandIn: Float32Array;
  /** Per zone cell, 0 (no stop in walking reach) to 1 (well served). Missing reads as 0. */
  readonly coverage?: Float32Array | undefined;
}

/** The map's land-use colours (render-map's USE_COLORS). */
const USE_COLORS: Readonly<Record<LandUse, number>> = {
  homes: 0xffa63d,
  office: 0x24e1ff,
  industry: 0xff4a1c,
  school: 0xd2c4ff,
  retail: 0xff2bd6,
  leisure: 0xb4ff2b,
};
/** Traffic, empty to full, and closed; the map's colours. */
const TRAFFIC_FREE = 0x1fae6b;
const TRAFFIC_BUSY = 0xffd23d;
const TRAFFIC_FULL = 0xff2a3c;
const TRAFFIC_CLOSED = 0x8a8fa3;
const DEMAND_OUT = 0xffa63d;
const DEMAND_IN = 0x24e1ff;
const COVERAGE_NONE = 0xff3a2a;
const COVERAGE_SOME = 0xffd23d;
const COVERAGE_GOOD = 0x3dff5a;

/** Metres per texel of the lot-use texture. */
const USE_TEXEL = 4;
/** How bright the tint glows on a building, in multiples of white before tonemapping. */
const TINT_GLOW = 0.55;
/** And the traffic ribbons. */
const RIBBON_GLOW = 2.2;
/** Ribbon cut length, metres, so it follows the ground like the street under it. */
const RIBBON_STEP = 8;

type Vec3Node = Node<'vec3'>;
type FloatNode = Node<'float'>;

/** What the building materials mix in: a tint, and how much to darken what's there. */
export interface OverlayNodes {
  /** Light to add, linear HDR. */
  readonly glow: Vec3Node;
  /** 0 with no overlay; up to 1 to darken the building's own colour and windows. */
  readonly dim: FloatNode;
}

export class CityOverlay {
  readonly nodes: OverlayNodes;
  /** The traffic ribbons, city space; hidden unless traffic shows. */
  readonly ribbons: Mesh;
  private readonly city: City;
  private readonly useTexture: DataTexture;
  private zoneTexture: DataTexture;
  private readonly zoneTextureNode;
  private readonly useAmount = uniform(0);
  private readonly zoneAmount = uniform(0);
  private readonly dimAmount = uniform(0);
  private readonly zoneMetres = uniform(1);
  private readonly ribbonEdges: number[] = [];
  private readonly ribbonColors: BufferAttribute;
  /** Per zone cell: any lot's centre in it, so empty land and water stay untinted. */
  private built = new Uint8Array(0);
  private builtCols = 0;
  private current: CityOverlayName = 'none';
  private last: OverlayState | undefined;

  constructor(city: City) {
    this.city = city;
    this.useTexture = lotUseTexture(city);
    this.zoneTexture = zoneTextureOf(1);
    const p = vec2(positionWorld.x, positionWorld.z.negate());
    const inside = step(0, p.x)
      .mul(step(p.x, city.size))
      .mul(step(0, p.y))
      .mul(step(p.y, city.size));
    const uses = texture(this.useTexture, p.div(city.size));
    this.zoneTextureNode = texture(this.zoneTexture, p.div(this.zoneMetres));
    const zone = this.zoneTextureNode;
    const glow = mix(
      uses.rgb.mul(uses.a).mul(this.useAmount),
      zone.rgb.mul(zone.a).mul(this.zoneAmount),
      this.zoneAmount,
    )
      .mul(inside)
      .mul(TINT_GLOW);
    this.nodes = { glow, dim: this.dimAmount };

    const ribbons = buildRibbons(city, this.ribbonEdges);
    this.ribbonColors = ribbons.getAttribute('color') as BufferAttribute;
    const material = new MeshBasicNodeMaterial();
    material.colorNode = attribute('color', 'vec3').mul(RIBBON_GLOW);
    material.side = DoubleSide;
    material.polygonOffset = true;
    material.polygonOffsetFactor = -2;
    material.polygonOffsetUnits = -4;
    this.ribbons = new Mesh(ribbons, material);
    this.ribbons.name = 'traffic-overlay';
    this.ribbons.visible = false;
    this.ribbons.frustumCulled = false;
  }

  get overlay(): CityOverlayName {
    return this.current;
  }

  set(overlay: CityOverlayName): void {
    this.current = overlay;
    this.useAmount.value = overlay === 'landuse' ? 1 : 0;
    const zone = overlay === 'demand' || overlay === 'coverage';
    this.zoneAmount.value = zone ? 1 : 0;
    this.dimAmount.value = overlay === 'none' ? 0 : overlay === 'traffic' ? 0.6 : 0.8;
    this.ribbons.visible = overlay === 'traffic';
    if (this.last !== undefined) {
      this.setSim(this.last);
    }
  }

  /** Takes sim output; only the overlay showing does any work. */
  setSim(state: OverlayState): void {
    this.last = state;
    if (this.current === 'traffic') {
      this.paintTraffic(state.edgeLoad);
    } else if (this.current === 'demand' || this.current === 'coverage') {
      this.paintZones(state, this.current);
    }
  }

  dispose(): void {
    this.useTexture.dispose();
    this.zoneTexture.dispose();
    this.ribbons.geometry.dispose();
    (this.ribbons.material as MeshBasicNodeMaterial).dispose();
  }

  private paintTraffic(edgeLoad: Float32Array): void {
    const free = srgb(TRAFFIC_FREE);
    const busy = srgb(TRAFFIC_BUSY);
    const full = srgb(TRAFFIC_FULL);
    const closed = srgb(TRAFFIC_CLOSED);
    const colors = this.ribbonColors.array as Float32Array;
    let v = 0;
    const rgb: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < this.ribbonEdges.length; i += 2) {
      const e = this.ribbonEdges[i] ?? 0;
      const vertices = this.ribbonEdges[i + 1] ?? 0;
      const load = edgeLoad[e] ?? 0;
      if (load < 0) {
        rgb[0] = closed[0] * 0.4;
        rgb[1] = closed[1] * 0.4;
        rgb[2] = closed[2] * 0.4;
      } else if (load < 0.5) {
        // Empty streets stay dim, so the busy ones stand out.
        const k = load * 2 * load * 2;
        const lift = 0.35 + load;
        for (let c = 0; c < 3; c++) {
          rgb[c] = (free[c] ?? 0) * lift * (1 - k) + (busy[c] ?? 0) * k;
        }
      } else {
        const k = (load - 0.5) * 2;
        for (let c = 0; c < 3; c++) {
          rgb[c] = (busy[c] ?? 0) * (1 - k) + (full[c] ?? 0) * k;
        }
      }
      for (let n = 0; n < vertices; n++) {
        colors[v++] = rgb[0];
        colors[v++] = rgb[1];
        colors[v++] = rgb[2];
      }
    }
    this.ribbonColors.needsUpdate = true;
  }

  private paintZones(state: OverlayState, overlay: 'demand' | 'coverage'): void {
    const cols = state.zoneCols;
    if (cols <= 0) {
      return;
    }
    if (this.zoneTexture.image.width !== cols) {
      this.zoneTexture.dispose();
      this.zoneTexture = zoneTextureOf(cols);
      this.zoneTextureNode.value = this.zoneTexture;
    }
    this.zoneMetres.value = cols * state.zoneSize;
    if (this.builtCols !== cols) {
      this.built = lotCells(this.city, cols, state.zoneSize);
      this.builtCols = cols;
    }
    const data = this.zoneTexture.image.data as Uint8Array;
    const out = srgb(DEMAND_OUT);
    const into = srgb(DEMAND_IN);
    const none = srgb(COVERAGE_NONE);
    const some = srgb(COVERAGE_SOME);
    const good = srgb(COVERAGE_GOOD);
    let peak = 0;
    if (overlay === 'demand') {
      for (let i = 0; i < cols * cols; i++) {
        peak = Math.max(peak, state.demandOut[i] ?? 0, state.demandIn[i] ?? 0);
      }
    }
    const scale = peak > 0 ? 1 / peak : 1;
    for (let i = 0; i < cols * cols; i++) {
      let r: number;
      let g: number;
      let b: number;
      let a: number;
      if (overlay === 'demand') {
        // Square roots, so quiet cells still show next to the busiest.
        const so = Math.sqrt(Math.min(1, (state.demandOut[i] ?? 0) * scale));
        const si = Math.sqrt(Math.min(1, (state.demandIn[i] ?? 0) * scale));
        r = out[0] * so + into[0] * si;
        g = out[1] * so + into[1] * si;
        b = out[2] * so + into[2] * si;
        a = Math.max(0.15, Math.max(so, si));
      } else {
        const c = Math.min(Math.max(state.coverage?.[i] ?? 0, 0), 1);
        const [lo, hi, k] = c < 0.5 ? [none, some, c * 2] : [some, good, (c - 0.5) * 2];
        r = lo[0] + (hi[0] - lo[0]) * k;
        g = lo[1] + (hi[1] - lo[1]) * k;
        b = lo[2] + (hi[2] - lo[2]) * k;
        a = 1;
      }
      const m = Math.max(r, g, b, 1);
      const shown = this.built[i] === 1 ? a : 0;
      data[i * 4] = Math.round((r / m) * 255);
      data[i * 4 + 1] = Math.round((g / m) * 255);
      data[i * 4 + 2] = Math.round((b / m) * 255);
      data[i * 4 + 3] = Math.round(shown * 255);
    }
    this.zoneTexture.needsUpdate = true;
  }
}

function zoneTextureOf(cols: number): DataTexture {
  const texture = new DataTexture(
    new Uint8Array(cols * cols * 4),
    cols,
    cols,
    RGBAFormat,
    UnsignedByteType,
  );
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Each lot's main use painted over the city, USE_TEXEL metres a texel; alpha 0 off lots. */
function lotUseTexture(city: City): DataTexture {
  const size = Math.max(1, Math.ceil(city.size / USE_TEXEL));
  const data = new Uint8Array(size * size * 4);
  const { polygons } = city.lots;
  const lots = polygonCount(polygons);
  for (let lot = 0; lot < lots; lot++) {
    const use = dominantUse(city.lots, lot);
    if (use === undefined) {
      continue;
    }
    const [r, g, b] = srgb(USE_COLORS[use]);
    const m = Math.max(r, g, b, 1e-6);
    const [start, end] = polygonRange(polygons, lot);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let k = start; k < end; k++) {
      const x = polygons.x[k] ?? 0;
      const y = polygons.y[k] ?? 0;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    const i0 = Math.max(0, Math.floor(x0 / USE_TEXEL));
    const i1 = Math.min(size - 1, Math.floor(x1 / USE_TEXEL));
    const j0 = Math.max(0, Math.floor(y0 / USE_TEXEL));
    const j1 = Math.min(size - 1, Math.floor(y1 / USE_TEXEL));
    for (let j = j0; j <= j1; j++) {
      const py = (j + 0.5) * USE_TEXEL;
      for (let i = i0; i <= i1; i++) {
        const px = (i + 0.5) * USE_TEXEL;
        if (inside(polygons.x, polygons.y, start, end, px, py)) {
          const o = (j * size + i) * 4;
          data[o] = Math.round((r / m) * 255);
          data[o + 1] = Math.round((g / m) * 255);
          data[o + 2] = Math.round((b / m) * 255);
          data[o + 3] = 255;
        }
      }
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Even-odd point in polygon over points[start..end). */
function inside(
  xs: Float64Array,
  ys: Float64Array,
  start: number,
  end: number,
  x: number,
  y: number,
): boolean {
  let hit = false;
  for (let k = start, prev = end - 1; k < end; prev = k++) {
    const xk = xs[k] ?? 0;
    const yk = ys[k] ?? 0;
    const xp = xs[prev] ?? 0;
    const yp = ys[prev] ?? 0;
    if (yk > y !== yp > y && x < ((xp - xk) * (y - yk)) / (yp - yk) + xk) {
      hit = !hit;
    }
  }
  return hit;
}

/**
 * A flat ribbon over every street but stairs, narrower than the road and a
 * little above it, cut every few metres so it follows the ground. `edges`
 * gets (edge, vertex count) pairs in vertex order, for recolouring.
 */
function buildRibbons(city: City, edges: number[]): BufferGeometry {
  const positions: number[] = [];
  const index: number[] = [];
  const { nodes } = city;
  for (let e = 0; e < city.edges.from.length; e++) {
    if (((city.edges.flags[e] ?? 0) & StreetFlag.stairs) !== 0) {
      continue;
    }
    const a = city.edges.from[e] ?? 0;
    const b = city.edges.to[e] ?? 0;
    const ax = nodes.x[a] ?? 0;
    const ay = nodes.y[a] ?? 0;
    const bx = nodes.x[b] ?? 0;
    const by = nodes.y[b] ?? 0;
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 0.01) {
      continue;
    }
    const w = Math.min(
      halfWidth(city, e),
      STREET_WIDTH[(city.edges.kind[e] ?? 0) as StreetKind] * 0.35,
    );
    const nx = (-(by - ay) / length) * w;
    const ny = ((bx - ax) / length) * w;
    const steps = Math.max(1, Math.ceil(length / RIBBON_STEP));
    const first = positions.length / 3;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = ax + (bx - ax) * t;
      const cy = ay + (by - ay) * t;
      for (const side of [1, -1]) {
        const x = cx + nx * side;
        const y = cy + ny * side;
        positions.push(x, y, surfaceAt(city, e, t, x, y) + STREET_LIFT + 0.12);
      }
      if (s > 0) {
        const v = first + s * 2;
        index.push(v - 2, v - 1, v + 1, v - 2, v + 1, v);
      }
    }
    edges.push(e, (steps + 1) * 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(positions.length), 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** Asset materials that take the tint; the rest (lights, signs, clear glass) only dim. */
const TINTED: readonly MaterialName[] = ['facade', 'roof', 'stone', 'metal', 'paint', 'glass'];

/**
 * Wires an overlay into a city's building materials: darkens them by
 * `dim` and adds the tint. Call after createCityScene, which sets the
 * emissive these build on. Changes the materials in place.
 */
export function tintBuildings(
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  overlay: OverlayNodes,
): void {
  const keep = overlay.dim.oneMinus();
  for (const name of MATERIALS) {
    const { material, nodes } = materials[name];
    const emissive = (material.emissiveNode ?? nodes.emissive) as Vec3Node;
    material.colorNode = nodes.color.mul(keep);
    material.emissiveNode = TINTED.includes(name)
      ? emissive.mul(keep).add(overlay.glow)
      : emissive.mul(keep.mul(0.6).add(0.4));
  }
}
