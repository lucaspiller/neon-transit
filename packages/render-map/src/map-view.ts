import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import type { TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { DataTexture, OrthographicCamera, Scene, WebGLRenderer } from 'three';
export { USE_COLORS } from './map-style.ts';

import { BACKGROUND, MARGIN, setUniform } from './map-style.ts';
import { createBlocks, createGround, createLots } from './map-ground.ts';
import { createSegments, createStreetLayers, districtBoundaries } from './map-streets.ts';
import { createAgents, createDemand, createLabels, createTraffic } from './map-agents.ts';
import { createTransit } from './map-transit.ts';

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
    /** Depots: the lots taken, the shed's rectangle, its centre, and the two ends of its access road: the gate on the street and the shed's door. */
    readonly depots?:
      | readonly {
          readonly id: number;
          readonly lots: readonly number[];
          readonly shed: {
            readonly x: number;
            readonly y: number;
            readonly dx: number;
            readonly dy: number;
            readonly width: number;
            readonly depth: number;
          };
          readonly x: number;
          readonly y: number;
          readonly road: number;
          readonly gateX: number;
          readonly gateY: number;
          readonly endX: number;
          readonly endY: number;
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

/** The lots the Depot tool would take, and where its access road would run (metres), if known. */
export interface MapDepotGhost {
  readonly lots: readonly number[];
  /** Where the road would leave the street, and where it would end inside the lot. */
  readonly junction?: { readonly x: number; readonly y: number } | undefined;
  readonly end?: { readonly x: number; readonly y: number } | undefined;
}

/** The Track tool's ghost: lines along lanes and link curves (metres), each in its colour. */
export interface MapTrackGhost {
  readonly lines: readonly {
    readonly points: readonly { readonly x: number; readonly y: number }[];
    readonly colour: number;
  }[];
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
  /** Outlines the lots a depot would take, or none. */
  setDepotGhost(ghost: MapDepotGhost | undefined): void;
  /** The Track tool's ghost, or none. */
  setTrackGhost(ghost: MapTrackGhost | undefined): void;
  /** Outlines the lots a depot could go on, faintly, or none. */
  setDepotOpen(lots: readonly number[] | undefined): void;
  readonly backend: string;
  dispose(): void;
}

export function createMapView(canvas: HTMLCanvasElement, city: City): MapView {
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
  const transit = createTransit(city);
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
    setDepotOpen: transit.setDepotOpen,
    setTrackGhost: transit.setTrackGhost,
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

// --- Blocks and lots ---

// --- Streets and lines ---

// --- District labels ---

// --- People and traffic ---

// --- Helpers ---

// --- Bus network ---
