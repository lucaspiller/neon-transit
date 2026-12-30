import type { City, CityRoads, StreetKind } from '@neon-transit/core';
import {
  BlockKind,
  cityRoads,
  dominantUse,
  fromRoadLab,
  LAND_USES,
  lotCells,
  polygonCount,
  polygonRange,
  STREET_KIND_NAMES,
  STREET_WIDTH,
  StreetFlag,
} from '@neon-transit/core';
import type { LandUse } from '@neon-transit/core';
import { draw } from '@neon-transit/roadlab/draw.ts';
import { pathWidth } from '@neon-transit/roadlab/network.ts';
import type { TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { linkTrack, visibleLaneTrack } from '@neon-transit/roadlab/tram.ts';
import type { Coat } from '@neon-transit/roadlab/draw.ts';
import type { Surface } from '@neon-transit/roadlab/geometry.ts';
import type { Point, Station } from '@neon-transit/roadlab/math.ts';
import type { Blending } from 'three';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  FloatType,
  Group,
  LinearFilter,
  Mesh,
  NormalBlending,
  OrthographicCamera,
  Points,
  RGFormat,
  Scene,
  ShaderMaterial,
  ShapeUtils,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';

/**
 * What the map colours: land use, districts, nothing but streets and
 * terrain, how full each street is, where trips start and end, or how
 * well stops serve each part of the city.
 */
export const MAP_OVERLAYS = [
  'landuse',
  'districts',
  'plain',
  'traffic',
  'demand',
  'coverage',
] as const;
export type MapOverlay = (typeof MAP_OVERLAYS)[number];

/** The bus network the map draws; the sim's output has this shape. */
export interface MapTransitState {
  /** Stops and lines as plain data; `version` changes whenever they do. */
  readonly transit: {
    readonly version: number;
    readonly stops: readonly { readonly id: number; readonly x: number; readonly y: number }[];
    readonly lines: readonly {
      readonly id: number;
      /** 0xRRGGBB. */
      readonly colour: number;
      /** The street centre line the buses drive, x, y, z triples. */
      readonly points: Float32Array;
    }[];
    /** Depots: the lot taken, its centre, and the gate on the street it fronts. */
    readonly depots?:
      | readonly {
          readonly id: number;
          readonly lot: number;
          readonly x: number;
          readonly y: number;
          readonly gateX: number;
          readonly gateY: number;
        }[]
      | undefined;
    /** Tram track laid, in Road Lab's terms: drawn as Road Lab draws it. */
    readonly track?:
      { readonly lanes: readonly TramLane[]; readonly links: readonly TramLink[] } | undefined;
  };
  /** Per stop, in transit.stops order: people waiting. */
  readonly stopWaiting: Uint16Array;
  readonly busCount: number;
  /** Stable per bus, for picking one out. */
  readonly busId?: Int32Array | undefined;
  readonly busX: Float32Array;
  readonly busY: Float32Array;
  /** Radians, atan2 of the travel direction. */
  readonly busHeading: Float32Array;
  readonly busLine: Int32Array;
  readonly busLoad: Uint16Array;
  readonly busCapacity: Uint16Array;
  /** The sim's BusMode: 1 driving out to its line, 2 on it, 3 back to its depot. On the line when missing. */
  readonly busMode?: Uint8Array | undefined;
  /** 1 fresh, 0 worn out. Fresh when missing. */
  readonly busCondition?: Float32Array | undefined;
}

/** The lot the Depot tool would take. */
export interface MapDepotGhost {
  readonly lot: number;
}

/** What's picked: a line, a stop, a depot, a bus by id. */
export interface MapSelection {
  readonly line?: number | undefined;
  readonly stop?: number | undefined;
  readonly depot?: number | undefined;
  readonly bus?: number | undefined;
}

/** A line being drawn with the line tool: the stops so far, dashed. */
export interface MapDraft {
  readonly points: readonly { readonly x: number; readonly y: number }[];
  readonly colour: number;
}

/** The simulation arrays the map draws; the sim's output has this shape. */
export interface MapSimState extends MapTransitState {
  readonly agentCount: number;
  /** Positions in metres; the first agentCount entries are drawn. */
  readonly agentX: Float32Array;
  readonly agentY: Float32Array;
  /** The sim's AgentKind: 1 walker, 2 car, 3 car held at a full street, 4 waiting at a stop, 5 parked car. */
  readonly agentKind: Uint8Array;
  /** Per street edge: vehicles over capacity in the fuller direction, 0 to 1; -1 when closed. */
  readonly edgeLoad: Float32Array;
  /** A grid of square cells from (0, 0): cells per side and cell size in metres. */
  readonly zoneCols: number;
  readonly zoneSize: number;
  /** Per cell, row by row from the south: recent trip starts and destinations. */
  readonly demandOut: Float32Array;
  readonly demandIn: Float32Array;
  /** Per cell, 0 (no stop in walking reach) to 1 (well served); missing reads as 0. */
  readonly coverage?: Float32Array | undefined;
}

/**
 * The 2D neon map: terrain, water, blocks, lots, streets, districts, people
 * and traffic seen straight down, x east and y north in metres. A view only:
 * it draws what it is given.
 */
export interface MapView {
  setSim(state: MapSimState): void;
  setOverlay(overlay: MapOverlay): void;
  /** Centres the view on (x, y) showing `span` metres across the shorter side; no args shows the whole city. */
  setFocus(focus?: { x: number; y: number; span: number }): void;
  /** Canvas size in CSS pixels. */
  resize(width: number, height: number): void;
  render(): void;
  /** CSS pixels relative to the canvas to world metres. */
  screenToWorld(px: number, py: number): { x: number; y: number };
  /** Where a map point is on the canvas, CSS pixels. */
  worldToScreen(x: number, y: number): { x: number; y: number };
  /** Metres one CSS pixel covers at the current zoom, for pick radii. */
  readonly metresPerPixel: number;
  /** Shows a line being drawn, or none. */
  setDraft(draft: MapDraft | undefined): void;
  /** Brings one line forward and dims the others, or none; marks a stop or a depot, or none. */
  setSelection(selection: MapSelection): void;
  /** Outlines the lot a depot would take, or none. */
  setDepotGhost(ghost: MapDepotGhost | undefined): void;
  readonly backend: string;
  dispose(): void;
}

const BACKGROUND = 0x04040a;
const GROUND_LOW = 0x07080f;
const GROUND_HIGH = 0x161b2e;
const CONTOUR = 0x2a3460;
const WATER_SHALLOW = 0x061a3d;
const WATER_DEEP = 0x020a1e;
const SHORE = 0x3fa8ff;
const WALKER = 0x9ff6ff;
const CAR = 0xffc23d;
const STUCK_CAR = 0xff3350;
/** Traffic overlay, empty to full; closed streets are dashed in grey. */
const TRAFFIC_FREE = 0x1fae6b;
const TRAFFIC_BUSY = 0xffd23d;
const TRAFFIC_FULL = 0xff2a3c;
const TRAFFIC_CLOSED = 0x8a8fa3;
/** Demand overlay: where trips start and where they end. */
const DEMAND_OUT = 0xffa63d;
const DEMAND_IN = 0x24e1ff;
/** Coverage overlay: unserved to well served. */
const COVERAGE_NONE = 0xff3a2a;
const COVERAGE_GOOD = 0x3dff5a;

/** Land-use colours: what lit windows of that use look like from the air. */
export const USE_COLORS: Readonly<Record<LandUse, number>> = {
  homes: 0xffa63d,
  office: 0x24e1ff,
  industry: 0xff4a1c,
  school: 0xd2c4ff,
  retail: 0xff2bd6,
  leisure: 0xb4ff2b,
};

/** Fill per block kind; built blocks are near the ground, the lots carry them. */
const BLOCK_COLORS: Readonly<Record<BlockKind, number>> = {
  [BlockKind.built]: 0x0d0f1b,
  [BlockKind.square]: 0x23212e,
  [BlockKind.park]: 0x0f3519,
  [BlockKind.market]: 0x2e2420,
  [BlockKind.airport]: 0x1c2433,
};

/** Districts by index, cycling past the end. */
const DISTRICT_COLORS = [
  0xff2bd6, 0x24e1ff, 0xffa63d, 0xb4ff2b, 0x8a5cff, 0xff5a3c, 0x2bffa0, 0xffe14d, 0x4d8bff,
  0xff7aa8,
];

/** Streets by kind: asphalt and glow brightness, and the traffic line's minimum pixels. */
const STREET_STYLE: Readonly<Record<StreetKind, { light: number; px: number }>> = {
  0: { light: 0.5, px: 0.7 },
  1: { light: 0.65, px: 0.9 },
  2: { light: 0.8, px: 1.3 },
  3: { light: 1, px: 2 },
  4: { light: 1, px: 1.8 },
};
const STREET_COLOR = 0xc8e6ff;
const STREET_GLOW = 0x2f6bff;
const STREET_MINOR = 0x5a8cff;
const PAVEMENT_COLOR = 0x2a3456;
const MEDIAN_COLOR = 0x1d4a34;
const MARKING_COLOR = 0x0a1024;
const BRIDGE_CASING = 0xf4f8ff;
const PATH_COLOR = 0x9d8cff;
const BOUNDARY_COLOR = 0xe6dcff;

/** Margin around the city, as a fraction of its size. */
const MARGIN = 0.03;
/** Contour line spacing in metres of height. */
const CONTOUR_STEP = 5;
/** Slope (rise over run) above which ground is drawn as too steep to build on. */
const STEEP = 0.35;

/**
 * How big a depot's garage is, from its lot outline, its centre and the
 * unit direction to its gate: render-3d's fitShed, passed in so the map and
 * the 3D view draw the same shed.
 */
export type ShedFitter = (
  ring: readonly (readonly [number, number])[],
  cx: number,
  cy: number,
  ux: number,
  uy: number,
) => { readonly halfLength: number; readonly halfWidth: number };

export interface MapViewOptions {
  readonly shedFit?: ShedFitter | undefined;
}

export function createMapView(
  canvas: HTMLCanvasElement,
  city: City,
  options: MapViewOptions = {},
): MapView {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setClearColor(BACKGROUND);

  const scene = new Scene();
  const camera = new OrthographicCamera(0, 1, 1, 0, -10, 10);
  let cssWidth = 1;
  let cssHeight = 1;
  let metresPerPixel = 1;
  let focus: { x: number; y: number; span: number } | undefined;
  let overlay: MapOverlay = 'landuse';

  const ground = createGround(city);
  const blocks = createBlocks(city);
  const lots = createLots(city);
  const streetGeometry = { city, roads: cityRoads(city) };
  const streets = createStreetLayers(streetGeometry);
  const boundaries = createSegments(districtBoundaries(city), {
    profile: 'solid',
    widthScale: 1,
    opacity: 0.4,
  });
  const demand = createDemand(city);
  const traffic = createTraffic(streetGeometry);
  const agents = createAgents();
  const transit = createTransit(city, options.shedFit);
  const layers = [
    ground,
    blocks,
    lots,
    demand.mesh,
    ...streets,
    traffic.mesh,
    boundaries,
    agents.points,
  ];
  layers.forEach((layer, order) => {
    layer.renderOrder = order;
  });
  scene.add(...layers);
  // Above everything: the player's network is what the game is about.
  transit.group.renderOrder = layers.length;
  scene.add(transit.group);
  const pixelMaterials = [...streets, traffic.mesh, boundaries].map((mesh) => mesh.material);
  let lastState: MapSimState | undefined;
  const labels = createLabels(canvas, city);

  function applyOverlay(): void {
    const mode = overlay === 'districts' ? 1 : 0;
    const coloured = overlay === 'landuse' || overlay === 'districts';
    blocks.visible = coloured;
    lots.visible = coloured;
    boundaries.visible = coloured;
    traffic.mesh.visible = overlay === 'traffic';
    demand.mesh.visible = overlay === 'demand' || overlay === 'coverage';
    if (lastState !== undefined) {
      updateSim(lastState);
    }
    setUniform(blocks.material, 'mode', mode);
    setUniform(lots.material, 'mode', mode);
    setUniform(boundaries.material, 'opacity', overlay === 'districts' ? 0.9 : 0.3);
    labels.setStyle(overlay);
  }

  function resize(width: number, height: number): void {
    cssWidth = Math.max(width, 1);
    cssHeight = Math.max(height, 1);
    renderer.setSize(cssWidth, cssHeight, false);
    const centreX = focus?.x ?? city.size / 2;
    const centreY = focus?.y ?? city.size / 2;
    const span = focus?.span ?? city.size * (1 + 2 * MARGIN);
    metresPerPixel = span / Math.min(cssWidth, cssHeight);
    const halfW = (cssWidth * metresPerPixel) / 2;
    const halfH = (cssHeight * metresPerPixel) / 2;
    camera.left = centreX - halfW;
    camera.right = centreX + halfW;
    camera.top = centreY + halfH;
    camera.bottom = centreY - halfH;
    camera.updateProjectionMatrix();
    for (const material of pixelMaterials) {
      setUniform(material, 'metresPerPixel', metresPerPixel);
    }
    setUniform(agents.points.material, 'pixelRatio', renderer.getPixelRatio());
    setUniform(agents.points.material, 'metresPerPixel', metresPerPixel);
    transit.resize(metresPerPixel, renderer.getPixelRatio());
    labels.place(canvas, cssWidth, cssHeight, (x, y) => ({
      left: (x - camera.left) / metresPerPixel,
      top: (camera.top - y) / metresPerPixel,
    }));
  }

  function updateSim(state: MapSimState): void {
    lastState = state;
    agents.set(state);
    transit.set(state);
    // The overlays only cost work while they show.
    if (traffic.mesh.visible) {
      traffic.set(state.edgeLoad);
    }
    if (demand.mesh.visible) {
      demand.set(state, overlay === 'coverage');
    }
  }

  applyOverlay();
  resize(canvas.clientWidth, canvas.clientHeight);

  return {
    setSim: updateSim,
    setOverlay(next) {
      overlay = next;
      applyOverlay();
    },
    setFocus(next) {
      focus = next;
      resize(cssWidth, cssHeight);
    },
    resize,
    render() {
      renderer.render(scene, camera);
    },
    screenToWorld(px, py) {
      return { x: camera.left + px * metresPerPixel, y: camera.top - py * metresPerPixel };
    },
    worldToScreen(x, y) {
      return { x: (x - camera.left) / metresPerPixel, y: (camera.top - y) / metresPerPixel };
    },
    get metresPerPixel() {
      return metresPerPixel;
    },
    setDraft: transit.setDraft,
    setSelection: transit.setSelection,
    setDepotGhost: transit.setDepotGhost,
    // three's WebGLRenderer is WebGL 2 only.
    backend: 'webgl2',
    dispose() {
      for (const object of layers) {
        object.geometry.dispose();
        object.material.dispose();
      }
      for (const material of [ground.material, demand.mesh.material]) {
        for (const uniform of Object.values(material.uniforms)) {
          const value: unknown = uniform.value;
          if (value instanceof DataTexture) {
            value.dispose();
          }
        }
      }
      transit.dispose();
      labels.dispose();
      renderer.dispose();
    },
  };
}

// --- Ground and water ---

/**
 * One quad over the city. Heights and slopes come from a texture sampled
 * bilinearly in the shader, the same way heightAt does, so the shoreline
 * drawn is exactly where isWater says the water is.
 */
function createGround(city: City): Mesh<BufferGeometry, ShaderMaterial> {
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

// --- Blocks and lots ---

/**
 * Polygons filled with one shader. Each vertex carries a land-use colour and
 * a district colour (the overlay picks one) and `rim`, 0 at the polygon's
 * centre and 1 on its outline, which the shader turns into a hairline gap
 * of constant pixel width that fades out when the polygon gets too small.
 */
interface FillBuffers {
  position: number[];
  colorA: number[];
  colorB: number[];
  rim: number[];
  index: number[];
}

function emptyFill(): FillBuffers {
  return { position: [], colorA: [], colorB: [], rim: [], index: [] };
}

function pushVertex(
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

function createBlocks(city: City): Mesh<BufferGeometry, ShaderMaterial> {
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

function createLots(city: City): Mesh<BufferGeometry, ShaderMaterial> {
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

function fillMesh(out: FillBuffers, outline: number): Mesh<BufferGeometry, ShaderMaterial> {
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

// --- Streets and lines ---

/** A straight piece of line with its own width and colour. */
/** Road Lab's tram track colour, #efb582. */
const TRACK_COLOUR = new Vector3(0xef / 255, 0xb5 / 255, 0x82 / 255);

interface Segment {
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

interface SegmentStyle {
  /** glow: soft falloff, added on top; solid: an antialiased line. */
  profile: 'glow' | 'solid';
  widthScale: number;
  opacity: number;
  /** How far past each end the quad reaches, in half widths, so joins have no notches. */
  cap?: number;
}

/** The city's street centre lines and surfaces as Road Lab lays them out. */
interface StreetGeometry {
  readonly city: City;
  readonly roads: CityRoads;
}

/** A polyline from Road Lab stations in city coordinates, dropping points on straight runs. */
function cityLine(rows: readonly Station[]): Vector2[] {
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
function lineSegments(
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
function streetLines(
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
function kindOf(type: string): StreetKind {
  return Math.max(
    0,
    STREET_KIND_NAMES.indexOf(type as (typeof STREET_KIND_NAMES)[number]),
  ) as StreetKind;
}

/** Asphalt colour per kind: minor streets lean blue and dim, so the major ones read brightest. */
function asphaltColor(kind: StreetKind): Vector3 {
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
function createRoadSurfaces(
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
function markingSegments(coats: readonly Coat[]): Segment[] {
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
function createStreetLayers(streets: StreetGeometry): Mesh<BufferGeometry, ShaderMaterial>[] {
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
function districtBoundaries(city: City): Segment[] {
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
function createSegments(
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

// --- District labels ---

interface Labels {
  place(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    toScreen: (x: number, y: number) => { left: number; top: number },
  ): void;
  setStyle(overlay: MapOverlay): void;
  dispose(): void;
}

/**
 * District names as HTML over the canvas: crisp text for free, and page
 * screenshots include them. The layer tracks the canvas box on resize.
 */
function createLabels(canvas: HTMLCanvasElement, city: City): Labels {
  const layer = document.createElement('div');
  layer.className = 'map-labels';
  Object.assign(layer.style, {
    position: 'absolute',
    overflow: 'hidden',
    pointerEvents: 'none',
    fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    textTransform: 'uppercase',
    whiteSpace: 'nowrap',
  });
  canvas.insertAdjacentElement('afterend', layer);
  const { name, labelX, labelY } = city.districts;
  const items = name.map((text, d) => {
    const label = document.createElement('div');
    label.textContent = text;
    const color = hex(districtColor(d));
    Object.assign(label.style, {
      position: 'absolute',
      transform: 'translate(-50%, -50%)',
      letterSpacing: '0.25em',
    });
    label.dataset['color'] = color;
    layer.append(label);
    return { label, x: labelX[d] ?? 0, y: labelY[d] ?? 0 };
  });
  let size = 12;
  let overlay: MapOverlay = 'landuse';

  function restyle(): void {
    layer.hidden = overlay === 'plain';
    for (const { label } of items) {
      const districts = overlay === 'districts';
      const color = districts ? (label.dataset['color'] ?? '#fff') : '#e6dcff';
      Object.assign(label.style, {
        fontSize: `${String(Math.round(districts ? size * 1.3 : size))}px`,
        fontWeight: districts ? '700' : '500',
        color,
        opacity: districts ? '1' : '0.8',
        textShadow: `0 0 ${String(Math.round(size * 0.5))}px ${color}, 0 0 2px #000, 0 0 4px #000`,
      });
    }
  }

  return {
    place(target, width, height, toScreen) {
      Object.assign(layer.style, {
        left: `${String(target.offsetLeft)}px`,
        top: `${String(target.offsetTop)}px`,
        width: `${String(width)}px`,
        height: `${String(height)}px`,
      });
      size = Math.max(9, Math.round(Math.min(width, height) / 75));
      for (const { label, x, y } of items) {
        const { left, top } = toScreen(x, y);
        label.style.left = `${left.toFixed(1)}px`;
        label.style.top = `${top.toFixed(1)}px`;
      }
      restyle();
    },
    setStyle(next) {
      overlay = next;
      restyle();
    },
    dispose() {
      layer.remove();
    },
  };
}

// --- People and traffic ---

/**
 * Everyone moving, one point each: walkers small and pale, cars larger and
 * amber, cars held at a full street red, parked cars dim amber. Points grow a little as you zoom
 * in, so a car reads as a car up close and the crowd as a glow far out.
 */
function createAgents(): {
  points: Points<BufferGeometry, ShaderMaterial>;
  set: (state: MapSimState) => void;
} {
  const geometry = new BufferGeometry();
  let positions = new Float32Array(64 * 3);
  let kinds = new Float32Array(64);
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('kind', new BufferAttribute(kinds, 1));
  geometry.setDrawRange(0, 0);
  const material = new ShaderMaterial({
    uniforms: {
      walker: { value: rgb(WALKER) },
      car: { value: rgb(CAR) },
      stuck: { value: rgb(STUCK_CAR) },
      pixelRatio: { value: 1 },
      metresPerPixel: { value: 1 },
    },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      uniform vec3 walker, car, stuck;
      attribute float kind;
      varying vec3 vColor;
      varying float vBright;
      void main() {
        // Walkers, and people waiting at a stop (kind 4).
        bool isWalker = kind < 1.5 || (kind > 3.5 && kind < 4.5);
        // Metres across: a person, a car; never smaller than a few pixels.
        float metres = isWalker ? 2.0 : 5.0;
        float floorPx = isWalker ? 2.0 : 3.5;
        gl_PointSize = max(metres / metresPerPixel, floorPx) * pixelRatio;
        vColor = isWalker ? walker : (kind < 2.5 || kind > 4.5 ? car : stuck);
        // Parked cars (kind 5) dim, so the moving traffic still reads.
        vBright = kind > 4.5 ? 0.3 : 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vBright;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        vec3 c = mix(vec3(1.0), vColor, smoothstep(0.0, 0.5, r));
        gl_FragColor = vec4(c * vBright, 1.0 - smoothstep(0.6, 1.0, r));
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const points = new Points(geometry, material);
  // The positions change every frame; skip bounding volumes.
  points.frustumCulled = false;
  return {
    points,
    set({ agentCount: count, agentX: x, agentY: y, agentKind: kind }) {
      if (kinds.length < count) {
        positions = new Float32Array(count * 2 * 3);
        kinds = new Float32Array(count * 2);
        geometry.setAttribute('position', new BufferAttribute(positions, 3));
        geometry.setAttribute('kind', new BufferAttribute(kinds, 1));
      }
      for (let p = 0; p < count; p++) {
        positions[p * 3] = x[p] ?? 0;
        positions[p * 3 + 1] = y[p] ?? 0;
        kinds[p] = kind[p] ?? 0;
      }
      geometry.getAttribute('position').needsUpdate = true;
      geometry.getAttribute('kind').needsUpdate = true;
      geometry.setDrawRange(0, count);
    },
  };
}

/** Every street (not paths) coloured by how full it is. */
function createTraffic(streets: StreetGeometry): {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  set: (edgeLoad: Float32Array) => void;
} {
  const free = rgb(TRAFFIC_FREE);
  const { segments, edges } = streetLines(streets, (_e, kind, flags) =>
    (flags & StreetFlag.path) !== 0
      ? undefined
      : {
          width: STREET_WIDTH[kind] * 0.5,
          minPixels: STREET_STYLE[kind].px + 1.5,
          color: free,
          dashed: false,
        },
  );
  const mesh = createSegments(segments, { profile: 'solid', widthScale: 1, opacity: 0.95, cap: 1 });
  const tint = mesh.geometry.getAttribute('tint') as BufferAttribute;
  const colors = tint.array as Float32Array;
  const busy = rgb(TRAFFIC_BUSY);
  const full = rgb(TRAFFIC_FULL);
  const closed = rgb(TRAFFIC_CLOSED);
  const scratch = new Vector3();
  return {
    mesh,
    set(edgeLoad) {
      edges.forEach((e, i) => {
        const load = edgeLoad[e] ?? 0;
        let dashed = 0;
        if (load < 0) {
          scratch.copy(closed);
          dashed = 1;
        } else if (load < 0.5) {
          // Empty streets stay dim, so the busy ones stand out.
          scratch
            .copy(free)
            .multiplyScalar(0.45 + load)
            .lerp(busy, load * 2 * load * 2);
        } else {
          scratch.copy(busy).lerp(full, (load - 0.5) * 2);
        }
        for (let k = 0; k < 4; k++) {
          colors.set([scratch.x, scratch.y, scratch.z, dashed], (i * 4 + k) * 4);
        }
      });
      tint.needsUpdate = true;
    },
  };
}

/**
 * Trip starts (amber) and destinations (cyan) per zone, as a soft grid over
 * the city; where both are high it burns white. Scaled to the busiest cell.
 */
function createDemand(city: City): {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  set: (state: MapSimState, coverage: boolean) => void;
} {
  let texture = new DataTexture(new Float32Array(2), 1, 1, RGFormat, FloatType);
  const material = new ShaderMaterial({
    uniforms: {
      demand: { value: texture },
      gridMetres: { value: city.size },
      scale: { value: 1 },
      outColor: { value: rgb(DEMAND_OUT) },
      inColor: { value: rgb(DEMAND_IN) },
      coverage: { value: 0 },
      noneColor: { value: rgb(COVERAGE_NONE) },
      goodColor: { value: rgb(COVERAGE_GOOD) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vWorld;
      void main() {
        vWorld = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D demand;
      uniform float gridMetres, scale, coverage;
      uniform vec3 outColor, inColor, noneColor, goodColor;
      varying vec2 vWorld;
      void main() {
        if (coverage > 0.5) {
          // r is coverage, g is 1 where the cell has lots to serve.
          vec2 c = texture2D(demand, vWorld / gridMetres).rg;
          gl_FragColor = vec4(mix(noneColor, goodColor, c.r) * 0.8, c.g * 0.6);
          return;
        }
        vec2 d = texture2D(demand, vWorld / gridMetres).rg * scale;
        // Square roots, so quiet cells still show next to the busiest.
        vec2 s = sqrt(clamp(d, 0.0, 1.0));
        vec3 c = outColor * s.x + inColor * s.y;
        gl_FragColor = vec4(c, max(s.x, s.y) * 0.85);
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const geometry = new BufferGeometry();
  const mesh = new Mesh(geometry, material);
  let cols = 0;
  let built = new Uint8Array(0);
  return {
    mesh,
    set(state, coverage) {
      if (state.zoneCols !== cols) {
        cols = state.zoneCols;
        texture.dispose();
        texture = new DataTexture(
          new Float32Array(cols * cols * 2),
          cols,
          cols,
          RGFormat,
          FloatType,
        );
        texture.magFilter = LinearFilter;
        texture.minFilter = LinearFilter;
        material.uniforms['demand'] = { value: texture };
        const metres = cols * state.zoneSize;
        setUniform(material, 'gridMetres', metres);
        geometry.setAttribute(
          'position',
          new BufferAttribute(
            new Float32Array([0, 0, 0, metres, 0, 0, metres, metres, 0, 0, metres, 0]),
            3,
          ),
        );
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        built = lotCells(city, cols, state.zoneSize);
      }
      const data = texture.image.data as Float32Array;
      setUniform(material, 'coverage', coverage ? 1 : 0);
      if (coverage) {
        for (let i = 0; i < cols * cols; i++) {
          data[i * 2] = Math.min(Math.max(state.coverage?.[i] ?? 0, 0), 1);
          data[i * 2 + 1] = built[i] ?? 0;
        }
        texture.needsUpdate = true;
        return;
      }
      let peak = 0;
      for (let i = 0; i < cols * cols; i++) {
        const out = state.demandOut[i] ?? 0;
        const into = state.demandIn[i] ?? 0;
        data[i * 2] = out;
        data[i * 2 + 1] = into;
        peak = Math.max(peak, out, into);
      }
      texture.needsUpdate = true;
      setUniform(material, 'scale', peak > 0 ? 1 / peak : 1);
    },
  };
}

// --- Helpers ---

function districtColor(district: number): number {
  return DISTRICT_COLORS[district % DISTRICT_COLORS.length] ?? 0xffffff;
}

function setUniform(material: ShaderMaterial, name: string, value: number): void {
  const uniform = material.uniforms[name];
  if (uniform !== undefined) {
    uniform.value = value;
  }
}

/** A hex colour as shader RGB, as written (the shaders work in display space). */
function rgb(color: number): Vector3 {
  return new Vector3(((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255);
}

function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

// --- Bus network ---

const BUS_LENGTH = 12;
const STOP_RING = 0xf4f8ff;
/** Depots: white like the stops, the picked one pink, the Depot tool's lot dashed. */
const DEPOT_COLOR = 0xf4f8ff;
const DEPOT_MARKED = 0xff40d8;
const DEPOT_GHOST = 0xffd400;
/** A bus with no line (driving home from one removed). */
const NO_LINE = 0x8a8fa3;
/** The garage's bay door, metres wide (render-3d's DOOR_WIDTH). */
const SHED_DOOR = 5.2;
/** Buses driving between their depot and their line, against ones on it. */
const OFF_LINE_DIM = 0.45;

/**
 * The player's network over the map: each line's route as a glowing
 * stroke in its colour, stops as rings that swell with the queue, buses as
 * small oriented bodies that fill up from the back as they load.
 */
function createTransit(
  city: City,
  shedFit: ShedFitter | undefined,
): {
  group: Group;
  set: (state: MapTransitState) => void;
  setDraft: (draft: MapDraft | undefined) => void;
  setSelection: (selection: MapSelection) => void;
  setDepotGhost: (ghost: MapDepotGhost | undefined) => void;
  resize: (metresPerPixel: number, pixelRatio: number) => void;
  dispose: () => void;
} {
  const group = new Group();
  let routes: Mesh<BufferGeometry, ShaderMaterial>[] = [];
  let draft: Mesh<BufferGeometry, ShaderMaterial> | undefined;
  let depotGhost: Mesh<BufferGeometry, ShaderMaterial> | undefined;
  let ghostLot: number | undefined;
  let version = -1;
  let selectedLine: number | undefined;
  let selectedStop: number | undefined;
  let selectedBus: number | undefined;
  let selectedDepot: number | undefined;
  let lastState: MapTransitState | undefined;
  let scale = { metresPerPixel: 1, pixelRatio: 1 };

  const stopGeometry = new BufferGeometry();
  const stopMaterial = new ShaderMaterial({
    uniforms: {
      ring: { value: rgb(STOP_RING) },
      pixelRatio: { value: 1 },
      metresPerPixel: { value: 1 },
    },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      attribute float waiting, marked;
      varying float vMarked;
      void main() {
        // 10 m across, never under 9 px, swelling to about twice that with a crowd.
        float grow = 1.0 + 0.9 * sqrt(min(waiting, 80.0) / 80.0);
        gl_PointSize = max(10.0 / metresPerPixel, 9.0) * grow * (1.0 + 0.35 * marked) * pixelRatio;
        vMarked = marked;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 ring;
      varying float vMarked;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        float band = smoothstep(0.55, 0.65, r) * (1.0 - smoothstep(0.88, 1.0, r));
        vec3 inside = mix(vec3(0.02, 0.02, 0.06), vec3(1.0, 0.25, 0.85), vMarked);
        gl_FragColor = vec4(mix(inside, ring, band), max(band, 0.85 * (1.0 - smoothstep(0.55, 0.65, r))));
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const stops = new Points(stopGeometry, stopMaterial);
  stops.frustumCulled = false;

  const busGeometry = new BufferGeometry();
  const busMaterial = new ShaderMaterial({
    uniforms: { pixelRatio: { value: 1 }, metresPerPixel: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      attribute vec3 tint;
      attribute float heading, fill, worn;
      varying vec3 vColor;
      varying float vHeading, vFill, vWorn;
      void main() {
        vWorn = worn;
        // The sprite holds the bus at any heading: its length, never under 22 px.
        gl_PointSize = max(${BUS_LENGTH.toFixed(1)} * 1.3 / metresPerPixel, 22.0) * pixelRatio;
        vColor = tint;
        vHeading = heading;
        vFill = fill;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vHeading, vFill, vWorn;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        p.y = -p.y;
        float c = cos(vHeading), s = sin(vHeading);
        // Into the bus's frame: x forward, y to the left.
        vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
        vec2 extent = vec2(0.4, 0.15);
        vec2 d = abs(q) - extent;
        float outside = max(d.x, d.y);
        if (outside > 0.07) discard;
        // A dark outline lifts the bus off its own route, drawn in the same colour.
        float edge = 1.0 - smoothstep(0.05, 0.07, outside);
        float shell = smoothstep(-0.01, 0.01, outside);
        // Loaded from the back: the filled share burns white-hot.
        float loaded = step((q.x + extent.x) / (2.0 * extent.x), vFill);
        vec3 body = mix(mix(vColor, vec3(1.0), 0.25), vec3(1.0), loaded * 0.85);
        // A worn bus's outline smoulders from dark to rust red.
        vec3 outline = mix(vec3(0.01, 0.01, 0.04), vec3(0.85, 0.18, 0.05), vWorn);
        gl_FragColor = vec4(mix(body, outline, shell), edge);
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const buses = new Points(busGeometry, busMaterial);
  buses.frustumCulled = false;

  // A depot's glyph: a rounded square with a garage door, at the lot centre.
  const depotGeometry = new BufferGeometry();
  const depotMaterial = new ShaderMaterial({
    uniforms: { pixelRatio: { value: 1 }, metresPerPixel: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      attribute vec3 tint;
      varying vec3 vColor;
      void main() {
        // A fixed size, so up close it sits small inside the garage's footprint.
        gl_PointSize = 16.0 * pixelRatio;
        vColor = tint;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        vec2 p = (gl_PointCoord - 0.5) * 2.0;
        vec2 d = abs(p) - vec2(0.72);
        float box = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 0.18;
        if (box > 0.06) discard;
        float rim = smoothstep(-0.2, -0.12, box);
        // Door slats across the lower part (point coordinates run downwards).
        float door = step(abs(p.x), 0.5) * step(-0.25, p.y) * step(p.y, 0.62);
        float slat = door * step(0.5, fract((p.y + 0.25) * 4.5));
        vec3 dark = vec3(0.02, 0.02, 0.06);
        vec3 c = mix(dark, vColor, max(rim, slat * 0.85));
        gl_FragColor = vec4(c, 1.0 - smoothstep(0.0, 0.06, box));
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const depotGlyphs = new Points(depotGeometry, depotMaterial);
  depotGlyphs.frustumCulled = false;
  let depotLines: Mesh<BufferGeometry, ShaderMaterial>[] = [];
  group.add(stops, buses, depotGlyphs);

  function order(): void {
    let n = 0;
    for (const mesh of routes) {
      mesh.renderOrder = 100 + n++;
    }
    for (const mesh of depotLines) {
      mesh.renderOrder = 100 + n++;
    }
    if (depotGhost !== undefined) {
      depotGhost.renderOrder = 100 + n++;
    }
    if (draft !== undefined) {
      draft.renderOrder = 100 + n++;
    }
    depotGlyphs.renderOrder = 100 + n++;
    stops.renderOrder = 100 + n++;
    buses.renderOrder = 100 + n;
  }

  /** The lot's outline as segments. */
  function lotOutline(lot: number, color: Vector3, width: number, dashed: boolean): Segment[] {
    const { polygons } = city.lots;
    const [begin, end] = polygonRange(polygons, lot);
    const out: Segment[] = [];
    for (let k = begin; k < end; k++) {
      const j = k + 1 < end ? k + 1 : begin;
      out.push({
        ax: polygons.x[k] ?? 0,
        ay: polygons.y[k] ?? 0,
        bx: polygons.x[j] ?? 0,
        by: polygons.y[j] ?? 0,
        width,
        minPixels: 2,
        color,
        dashed,
      });
    }
    return out;
  }

  /**
   * The garage's footprint as the 3D view builds it, its front broken by
   * the bay door with a bright post either side. Returns how far the front
   * stands from the lot centre (0 with no shed fitter).
   */
  function shedOutline(
    depot: NonNullable<MapTransitState['transit']['depots']>[number],
    color: Vector3,
    out: Segment[],
  ): number {
    if (shedFit === undefined) {
      return 0;
    }
    const len = Math.hypot(depot.gateX - depot.x, depot.gateY - depot.y) || 1;
    const ux = (depot.gateX - depot.x) / len;
    const uy = (depot.gateY - depot.y) / len;
    const { polygons } = city.lots;
    const [begin, end] = polygonRange(polygons, depot.lot);
    const ring: [number, number][] = [];
    for (let k = begin; k < end; k++) {
      ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
    }
    const { halfLength: L, halfWidth: W } = shedFit(ring, depot.x, depot.y, ux, uy);
    const door = Math.min(SHED_DOOR / 2, W - 1);
    const at = (a: number, c: number): [number, number] => [
      depot.x + ux * a - uy * c,
      depot.y + uy * a + ux * c,
    ];
    const wall = color.clone().multiplyScalar(0.75);
    const line = (p: [number, number], q: [number, number], c: Vector3, width: number): void => {
      out.push({
        ax: p[0],
        ay: p[1],
        bx: q[0],
        by: q[1],
        width,
        minPixels: 1.5,
        color: c,
        dashed: false,
      });
    };
    line(at(-L, -W), at(-L, W), wall, 1.4);
    line(at(-L, W), at(L, W), wall, 1.4);
    line(at(L, -W), at(-L, -W), wall, 1.4);
    line(at(L, W), at(L, door), wall, 1.4);
    line(at(L, -door), at(L, -W), wall, 1.4);
    // Door posts, sticking out a little so the opening reads at any zoom.
    line(at(L - 1.5, door), at(L + 1.5, door), color, 2.2);
    line(at(L - 1.5, -door), at(L + 1.5, -door), color, 2.2);
    return L;
  }

  /** Each depot's lot outlined, its garage, a drive to its gate, and its glyph. */
  function buildDepots(state: MapTransitState): void {
    for (const mesh of depotLines) {
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    depotLines = [];
    const list = state.transit.depots ?? [];
    const glows: Segment[] = [];
    const cores: Segment[] = [];
    const positions = new Float32Array(list.length * 3);
    const tint = new Float32Array(list.length * 3);
    list.forEach((depot, i) => {
      const color = rgb(depot.id === selectedDepot ? DEPOT_MARKED : DEPOT_COLOR);
      glows.push(...lotOutline(depot.lot, color.clone().multiplyScalar(0.45), 8, false));
      cores.push(...lotOutline(depot.lot, color, 1.6, false));
      const front = shedOutline(depot, color, cores);
      const ux0 = depot.gateX - depot.x;
      const uy0 = depot.gateY - depot.y;
      const u0 = Math.hypot(ux0, uy0) || 1;
      // The drive from the shed's door out to the street, ending in a tick across it at the gate.
      cores.push({
        ax: depot.x + (ux0 / u0) * front,
        ay: depot.y + (uy0 / u0) * front,
        bx: depot.gateX,
        by: depot.gateY,
        width: 1.6,
        minPixels: 1.5,
        color: color.clone().multiplyScalar(0.8),
        dashed: true,
      });
      const len = Math.hypot(depot.gateX - depot.x, depot.gateY - depot.y) || 1;
      const nx = (depot.gateX - depot.x) / len;
      const ny = (depot.gateY - depot.y) / len;
      cores.push({
        ax: depot.gateX - ny * 6,
        ay: depot.gateY + nx * 6,
        bx: depot.gateX + ny * 6,
        by: depot.gateY - nx * 6,
        width: 2.5,
        minPixels: 2.5,
        color,
        dashed: false,
      });
      positions.set([depot.x, depot.y, 0], i * 3);
      tint.set([color.x, color.y, color.z], i * 3);
    });
    if (list.length > 0) {
      depotLines = [
        createSegments(glows, { profile: 'glow', widthScale: 1, opacity: 0.8, cap: 1 }),
        createSegments(cores, { profile: 'solid', widthScale: 1, opacity: 1, cap: 1 }),
      ];
      for (const mesh of depotLines) {
        setUniform(mesh.material, 'metresPerPixel', scale.metresPerPixel);
      }
      group.add(...depotLines);
    }
    depotGeometry.setAttribute('position', new BufferAttribute(positions, 3));
    depotGeometry.setAttribute('tint', new BufferAttribute(tint, 3));
    depotGeometry.setDrawRange(0, list.length);
    order();
  }

  function buildRoutes(state: MapTransitState): void {
    for (const mesh of routes) {
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    const glows: Segment[] = [];
    const cores: Segment[] = [];
    // Tram track under the lines, in Road Lab's track colour.
    const track = state.transit.track;
    if (track !== undefined && track.lanes.length > 0) {
      const roads = cityRoads(city);
      const graph = { ...roads.network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
      const runs = track.lanes.map((lane) => visibleLaneTrack(graph, roads.layout, lane));
      for (const link of track.links) {
        try {
          runs.push(linkTrack(graph, roads.layout, link));
        } catch {
          // The roads no longer fit this link.
        }
      }
      for (const rows of runs) {
        for (let i = 1; i < rows.length; i++) {
          const a = rows[i - 1]?.p ?? { x: 0, y: 0 };
          const b = rows[i]?.p ?? a;
          cores.push({
            ax: a.x,
            ay: -a.y,
            bx: b.x,
            by: -b.y,
            width: 1.8,
            minPixels: 1.5,
            color: TRACK_COLOUR,
            dashed: false,
          });
        }
      }
    }
    for (const line of state.transit.lines) {
      const dim = selectedLine !== undefined && selectedLine !== line.id;
      const colour = rgb(line.colour).multiplyScalar(dim ? 0.3 : 1);
      const p = line.points;
      for (let i = 0; i + 5 < p.length; i += 3) {
        const ends = { ax: p[i] ?? 0, ay: p[i + 1] ?? 0, bx: p[i + 3] ?? 0, by: p[i + 4] ?? 0 };
        glows.push({
          ...ends,
          width: 16,
          minPixels: 12,
          color: colour.clone().multiplyScalar(0.5),
          dashed: false,
        });
        cores.push({ ...ends, width: 4, minPixels: 3, color: colour, dashed: false });
      }
    }
    routes = [
      createSegments(glows, { profile: 'glow', widthScale: 1, opacity: 0.8, cap: 1 }),
      createSegments(cores, { profile: 'solid', widthScale: 1, opacity: 1, cap: 1 }),
    ];
    for (const mesh of routes) {
      setUniform(mesh.material, 'metresPerPixel', scale.metresPerPixel);
    }
    group.add(...routes);
    order();
  }

  function setStops(state: MapTransitState): void {
    const list = state.transit.stops;
    const positions = new Float32Array(list.length * 3);
    const waiting = new Float32Array(list.length);
    const marked = new Float32Array(list.length);
    list.forEach((stop, i) => {
      positions.set([stop.x, stop.y, 0], i * 3);
      waiting[i] = state.stopWaiting[i] ?? 0;
      marked[i] = stop.id === selectedStop ? 1 : 0;
    });
    stopGeometry.setAttribute('position', new BufferAttribute(positions, 3));
    stopGeometry.setAttribute('waiting', new BufferAttribute(waiting, 1));
    stopGeometry.setAttribute('marked', new BufferAttribute(marked, 1));
    stopGeometry.setDrawRange(0, list.length);
  }

  function setBuses(state: MapTransitState): void {
    const n = state.busCount;
    const colours = new Map(state.transit.lines.map((l) => [l.id, l.colour]));
    const positions = new Float32Array(n * 3);
    const tint = new Float32Array(n * 3);
    const heading = new Float32Array(n);
    const fill = new Float32Array(n);
    const worn = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      positions.set([state.busX[i] ?? 0, state.busY[i] ?? 0, 0], i * 3);
      const line = state.busLine[i] ?? -1;
      // A picked bus stands out from the rest; else the picked line's buses do.
      const dim =
        selectedBus !== undefined
          ? state.busId?.[i] !== selectedBus
          : selectedLine !== undefined && selectedLine !== line;
      const offLine = (state.busMode?.[i] ?? 2) !== 2;
      const c = rgb(colours.get(line) ?? NO_LINE)
        .multiplyScalar(dim ? 0.4 : 1)
        .multiplyScalar(offLine ? OFF_LINE_DIM : 1);
      tint.set([c.x, c.y, c.z], i * 3);
      heading[i] = state.busHeading[i] ?? 0;
      fill[i] = (state.busLoad[i] ?? 0) / Math.max(state.busCapacity[i] ?? 1, 1);
      // Nothing until it's due for the depot (0.6), full rust by 0.2.
      const condition = state.busCondition?.[i] ?? 1;
      worn[i] = Math.min(Math.max((0.6 - condition) / 0.4, 0), 1);
    }
    busGeometry.setAttribute('position', new BufferAttribute(positions, 3));
    busGeometry.setAttribute('tint', new BufferAttribute(tint, 3));
    busGeometry.setAttribute('heading', new BufferAttribute(heading, 1));
    busGeometry.setAttribute('fill', new BufferAttribute(fill, 1));
    busGeometry.setAttribute('worn', new BufferAttribute(worn, 1));
    busGeometry.setDrawRange(0, n);
  }

  function set(state: MapTransitState): void {
    lastState = state;
    if (state.transit.version !== version) {
      version = state.transit.version;
      buildRoutes(state);
      buildDepots(state);
    }
    setStops(state);
    setBuses(state);
  }

  return {
    group,
    set,
    setDraft(next) {
      if (draft !== undefined) {
        group.remove(draft);
        draft.geometry.dispose();
        draft.material.dispose();
        draft = undefined;
      }
      if (next === undefined || next.points.length === 0) {
        return;
      }
      const colour = rgb(next.colour);
      const pts = next.points;
      const segments: Segment[] = [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i] ?? { x: 0, y: 0 };
        const b = pts[i + 1] ?? { x: 0, y: 0 };
        segments.push({
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          width: 3,
          minPixels: 3,
          color: colour,
          dashed: true,
        });
      }
      draft = createSegments(segments, { profile: 'solid', widthScale: 1, opacity: 0.9 });
      setUniform(draft.material, 'metresPerPixel', scale.metresPerPixel);
      group.add(draft);
      order();
    },
    setSelection(selection) {
      selectedLine = selection.line;
      selectedStop = selection.stop;
      selectedDepot = selection.depot;
      selectedBus = selection.bus;
      if (lastState !== undefined) {
        buildRoutes(lastState);
        buildDepots(lastState);
        set(lastState);
      }
    },
    setDepotGhost(ghost) {
      if (ghost?.lot === ghostLot) {
        return;
      }
      ghostLot = ghost?.lot;
      if (depotGhost !== undefined) {
        group.remove(depotGhost);
        depotGhost.geometry.dispose();
        depotGhost.material.dispose();
        depotGhost = undefined;
      }
      if (ghost === undefined) {
        return;
      }
      depotGhost = createSegments(lotOutline(ghost.lot, rgb(DEPOT_GHOST), 2.5, true), {
        profile: 'solid',
        widthScale: 1,
        opacity: 1,
        cap: 1,
      });
      setUniform(depotGhost.material, 'metresPerPixel', scale.metresPerPixel);
      group.add(depotGhost);
      order();
    },
    resize(metresPerPixel, pixelRatio) {
      scale = { metresPerPixel, pixelRatio };
      for (const mesh of [...routes, ...depotLines, ...(draft === undefined ? [] : [draft])]) {
        setUniform(mesh.material, 'metresPerPixel', metresPerPixel);
      }
      if (depotGhost !== undefined) {
        setUniform(depotGhost.material, 'metresPerPixel', metresPerPixel);
      }
      for (const material of [stopMaterial, busMaterial, depotMaterial]) {
        setUniform(material, 'metresPerPixel', metresPerPixel);
        setUniform(material, 'pixelRatio', pixelRatio);
      }
    },
    dispose() {
      for (const mesh of [
        ...routes,
        ...depotLines,
        ...(draft === undefined ? [] : [draft]),
        ...(depotGhost === undefined ? [] : [depotGhost]),
      ]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      stopGeometry.dispose();
      stopMaterial.dispose();
      busGeometry.dispose();
      busMaterial.dispose();
      depotGeometry.dispose();
      depotMaterial.dispose();
    },
  };
}
