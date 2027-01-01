import type { City, LandUse, StreetKind } from '@neon-transit/core';
import {
  cityRoads,
  dominantUse,
  fromRoadLab,
  lotCells,
  polygonCount,
  ROAD_TYPE,
  StreetFlag,
} from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { types } from '@neon-transit/roadlab/network.ts';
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
  NearestFilter,
  RGBAFormat,
  UnsignedByteType,
} from 'three/webgpu';
import { attribute, floor, mix, mod, positionWorld, step, texture, uniform, vec2 } from 'three/tsl';
import { STREET_LIFT } from './streets.ts';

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
 * Buildings carry their lot's index per vertex and look its use up in a
 * table built once. The zone overlays read a texture of the zone grid by
 * world position, refilled from sim output and blended by the GPU so cells
 * fade into each other.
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

/** How bright the tint glows on a building, in multiples of white before tonemapping. */
const TINT_GLOW = 0.55;
/**
 * Traffic ribbon brightness as luminance, linear: empty streets at the
 * first, full ones at the second. Every colour is scaled to it, so yellow
 * doesn't outshine red, and both stay under the bloom threshold (0.85).
 */
const RIBBON_EMPTY = 0.18;
const RIBBON_FULL = 0.4;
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
  private city: City;
  private readonly useTexture: DataTexture;
  private zoneTexture: DataTexture;
  private readonly zoneTextureNode;
  private readonly useAmount = uniform(0);
  private readonly zoneAmount = uniform(0);
  private readonly dimAmount = uniform(0);
  private readonly zoneMetres = uniform(1);
  private ribbonEdges: number[] = [];
  private ribbonColors = new BufferAttribute(new Float32Array(0), 3);
  /** The city the ribbons were laid on: they wait till traffic shows (a road layout's work). */
  private ribbonsFor: City | undefined;
  /** Per zone cell: any lot's centre in it, so empty land and water stay untinted. */
  private built = new Uint8Array(0);
  private builtCols = 0;
  private current: CityOverlayName = 'none';
  private last: OverlayState | undefined;

  constructor(city: City) {
    this.city = city;
    this.useTexture = lotUseTable(city);
    this.zoneTexture = zoneTextureOf(1);
    const p = vec2(positionWorld.x, positionWorld.z.negate());
    const inside = step(0, p.x)
      .mul(step(p.x, city.size))
      .mul(step(0, p.y))
      .mul(step(p.y, city.size));
    // Each building's own lot, so a building is one colour however it overhangs.
    const id = floor(attribute('lot', 'float').add(0.5));
    const rows = this.useTexture.image.height;
    const uses = texture(
      this.useTexture,
      vec2(mod(id, USE_ROW).add(0.5).div(USE_ROW), floor(id.div(USE_ROW)).add(0.5).div(rows)),
    );
    this.zoneTextureNode = texture(this.zoneTexture, p.div(this.zoneMetres));
    const zone = this.zoneTextureNode;
    const glow = mix(
      uses.rgb.mul(uses.a).mul(this.useAmount),
      zone.rgb.mul(zone.a).mul(this.zoneAmount),
      this.zoneAmount,
    )
      .mul(inside)
      // Only buildings: lamps and bridges (lot 0) keep their own look.
      .mul(step(0.5, id))
      .mul(TINT_GLOW);
    this.nodes = { glow, dim: this.dimAmount };

    const material = new MeshBasicNodeMaterial();
    material.colorNode = attribute('color', 'vec3');
    material.side = DoubleSide;
    material.polygonOffset = true;
    material.polygonOffsetFactor = -2;
    material.polygonOffsetUnits = -4;
    this.ribbons = new Mesh(new BufferGeometry(), material);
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
    if (overlay === 'traffic') {
      this.layRibbons();
    }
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

  /**
   * The city was edited (its streets and lots; the same lots, see sameLand): the lots' uses and
   * the ribbons are made again, the materials kept.
   */
  setCity(city: City): void {
    this.city = city;
    const table = lotUseTable(city);
    (this.useTexture.image.data as Uint8Array).set(table.image.data as Uint8Array);
    this.useTexture.needsUpdate = true;
    table.dispose();
    this.builtCols = 0;
    if (this.current === 'traffic') {
      this.layRibbons();
    }
    if (this.last !== undefined) {
      this.setSim(this.last);
    }
  }

  /** Lays the ribbons on the city, unless they are on it. */
  private layRibbons(): void {
    if (this.ribbonsFor === this.city) {
      return;
    }
    this.ribbonsFor = this.city;
    this.ribbonEdges = [];
    const ribbons = buildRibbons(this.city, this.ribbonEdges);
    this.ribbons.geometry.dispose();
    this.ribbons.geometry = ribbons;
    this.ribbonColors = ribbons.getAttribute('color') as BufferAttribute;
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
      let target = 0.12;
      if (load < 0) {
        rgb[0] = closed[0];
        rgb[1] = closed[1];
        rgb[2] = closed[2];
      } else {
        const [lo, hi, k] = load < 0.5 ? [free, busy, load * 2] : [busy, full, (load - 0.5) * 2];
        for (let c = 0; c < 3; c++) {
          rgb[c] = (lo[c] ?? 0) * (1 - k) + (hi[c] ?? 0) * k;
        }
        // Busier is brighter as well as redder, so full streets read first.
        target = RIBBON_EMPTY + (RIBBON_FULL - RIBBON_EMPTY) * Math.min(1, load);
      }
      const scale = target / Math.max(1e-4, 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]);
      rgb[0] *= scale;
      rgb[1] *= scale;
      rgb[2] *= scale;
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

/** Row width of the lot-use table. */
const USE_ROW = 256;

/**
 * Each lot's main use colour in a table, at index lot + 1 (row by row,
 * USE_ROW a row); index 0 and lots with no use have alpha 0.
 */
function lotUseTable(city: City): DataTexture {
  const lots = polygonCount(city.lots.polygons);
  const rows = Math.max(1, Math.ceil((lots + 1) / USE_ROW));
  const data = new Uint8Array(USE_ROW * rows * 4);
  for (let lot = 0; lot < lots; lot++) {
    const use = dominantUse(city.lots, lot);
    if (use === undefined) {
      continue;
    }
    const [r, g, b] = srgb(USE_COLORS[use]);
    const m = Math.max(r, g, b, 1e-6);
    data.set(
      [Math.round((r / m) * 255), Math.round((g / m) * 255), Math.round((b / m) * 255), 255],
      (lot + 1) * 4,
    );
  }
  const table = new DataTexture(data, USE_ROW, rows, RGBAFormat, UnsignedByteType);
  table.magFilter = NearestFilter;
  table.minFilter = NearestFilter;
  table.needsUpdate = true;
  return table;
}

/**
 * A flat ribbon over every street but paths, narrower than the road and a
 * little above it, along Road Lab's centre line node to node and at its
 * heights. `edges` gets (edge, vertex count) pairs in vertex order, for
 * recolouring.
 */
function buildRibbons(city: City, edges: number[]): BufferGeometry {
  const positions: number[] = [];
  const index: number[] = [];
  const { network, layout } = cityRoads(city);
  for (let e = 0; e < city.edges.from.length; e++) {
    const rows = layout.samples[e] ?? [];
    if (((city.edges.flags[e] ?? 0) & StreetFlag.path) !== 0 || rows.length < 2) {
      continue;
    }
    const w = types[ROAD_TYPE[(city.edges.kind[e] ?? 0) as StreetKind]].half * 0.7;
    const field = roadField(network, layout, e);
    const first = positions.length / 3;
    let kept = 0;
    let along = -Infinity;
    for (const [i, row] of rows.entries()) {
      if (row.s - along < RIBBON_STEP && i < rows.length - 1) {
        continue;
      }
      along = row.s;
      const z = field.road(e, row.t, row.p) + STREET_LIFT + 0.12;
      for (const side of [1, -1]) {
        // Road Lab's left is (-dir.y, dir.x); in the city, y flipped.
        const p = fromRoadLab({
          x: row.p.x - row.dir.y * w * side,
          y: row.p.y + row.dir.x * w * side,
        });
        positions.push(p.x, p.y, z);
      }
      if (kept > 0) {
        const v = first + kept * 2;
        index.push(v - 2, v - 1, v + 1, v - 2, v + 1, v);
      }
      kept++;
    }
    edges.push(e, kept * 2);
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
