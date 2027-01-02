// The 3D city: a save or a seed built into terrain, streets, buildings and
// lamps, at night, in the real renderer. `yarn shot city` drives it through
// window.cityPage; people open /city.html?seed=1 and move round it
// like a city builder (see controls.ts).
import { generateCity } from '@neon-transit/citygen';
import type { City } from '@neon-transit/core';
import { BlockKind, cityRoads, heightAt, polygonRange, StreetKind } from '@neon-transit/core';
import type { AgentStats, CityScene, CitySceneStats } from '@neon-transit/render-3d';
import { FakeTraffic, surfaceAt } from '@neon-transit/render-3d';
import { decodeSave, isTestMap, TEST_MAPS } from '@neon-transit/sim';
import type { BufferGeometry } from 'three/webgpu';
import { Frustum, GPUTimer, InstancedMesh, Matrix4, Mesh } from 'three/webgpu';
import { CityView, ground } from './view.ts';
import { DebugPanel } from './debug-panel.ts';
import type { AbTiming } from './measure-ab.ts';
import { measureAB as measureAb } from './measure-ab.ts';
import type { PipelinedTiming } from './measure-pipelined.ts';
import { measurePipelined as measureFrames } from './measure-pipelined.ts';
import '../style.css';

/** Named camera positions, so shots of different cities frame the same way. */
const VIEWS = [
  'overview',
  'district',
  'street',
  'river',
  'avenue',
  'avenue-street',
  'avenue-high',
  'avenue-close',
  'airport',
  'airport-close',
  'airport-top',
] as const;
type View = (typeof VIEWS)[number];

interface CameraPose {
  /** City space: x east, y north, z up. */
  readonly eye: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface ShowResult {
  readonly view: View;
  readonly eye: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface FrameTiming {
  readonly frames: number;
  /** Milliseconds between frames. */
  readonly meanMs: number;
  readonly p95Ms: number;
  readonly fps: number;
  /** CPU time to submit one frame, ms. */
  readonly cpuMs: number;
  /** GPU time for one frame's passes, ms; null where the GPU can't time itself. */
  readonly gpuMs: number | null;
  readonly gpuP95Ms: number | null;
  /** Of gpuMs, the car light map's pass. */
  readonly carLightGpuMs: number;
  /** Triangles in the visible meshes at the end, levels of detail picked, before culling. */
  readonly shownTriangles: number;
  /** Of shownTriangles, the roads'. */
  readonly shownRoadTriangles: number;
  /** Triangles one more frame sent to the GPU for the scene, after culling. */
  readonly drawnTriangles: number;
}

/** Frame cost with the GPU waited for after every frame, so it does not depend on vsync. */
export interface SyncTiming {
  readonly frames: number;
  /** Per frame: the CPU submitting it, then the wait for the GPU to finish it. Milliseconds. */
  readonly cpuMs: readonly number[];
  readonly totalMs: readonly number[];
  /**
   * Draw calls and triangles of the last frame's scene after frustum culling,
   * counted from the scene graph (visible meshes, instances counted): the
   * city's static parts are render bundles, which renderer.info does not
   * count when they are replayed, so info is not used for these.
   */
  readonly drawCalls: number;
  readonly triangles: number;
  /** Visible meshes that cast shadows (an upper bound for a shadow pass's draws). */
  readonly shadowCasters: number;
  /** What renderer.info counted: only what was recorded this frame, not replayed bundles. */
  readonly infoDrawCalls: number;
  readonly infoTriangles: number;
  /** Render passes (renderer.info.render.frameCalls). */
  readonly renderPasses: number;
}

interface CityPageApi {
  readonly backend: string;
  readonly views: readonly string[];
  readonly stats: CitySceneStats;
  readonly city: { seed: number; size: number; generateMs: number | null; loadMs: number };
  show(view: View): Promise<ShowResult>;
  /** Points the camera from `eye` at `target`, city space, and draws a frame. */
  look(
    eye: readonly [number, number, number],
    target: readonly [number, number, number],
  ): Promise<void>;
  /** Where the camera is now, city space. */
  eye(): readonly [number, number, number];
  measure(frames: number): Promise<FrameTiming>;
  /**
   * The number to quote: `frames` frames on requestAnimationFrame as the game's loop draws them,
   * the CPU not waiting for the GPU, the queue drained at the end (measure-pipelined.ts).
   */
  measurePipelined(frames: number, warmup?: number): Promise<PipelinedTiming>;
  /**
   * The per-frame breakdown: `frames` frames back to back (after `warmup` unrecorded ones), each
   * waiting for the GPU to finish (queue.onSubmittedWorkDone), so the time is CPU plus GPU per
   * frame, with the GPU idle between frames; it reads well above what the game pays. measure()
   * is pinned to vsync.
   */
  measureSync(frames: number, warmup?: number): Promise<SyncTiming>;
  /** Debug: flips one setting of the debug panel block by block, in one page (measure-ab.ts). */
  measureAB(setting: string, pairs: number, frames: number, skip: number): Promise<AbTiming>;
  /**
   * One frame of a camera path: points the camera, draws (levels of detail
   * are picked as in play, not settled), waits for the GPU, then for a
   * presented frame so a screenshot sees it. Milliseconds for the draw alone.
   */
  step(
    eye: readonly [number, number, number],
    target: readonly [number, number, number],
  ): Promise<{ cpuMs: number; totalMs: number }>;
  /** Hour of day, 0 to 24 (sets daylight and the sun where the view has it); see ?hour=. */
  setHour(hour: number): void;
  /** Sky glow strength, live: 0 is a black sky, 1 the default. */
  setGlow(strength: number): void;
  /** Daylight, or the night. Day is the default; ?night=1 starts at night. */
  setDay(on: boolean): void;
  /** 0 night to 1 day, dusk and dawn between. */
  setDaylight(amount: number): void;
  /** See-through buildings. Off by default; ?solid=0 starts them see-through. */
  setSeeThrough(on: boolean): void;
  /** Pauses the car light map's pass (the materials still read it), to time the pass alone. */
  setCarLights(on: boolean): void;
  /**
   * Holds the staged elevated line's train at `seconds` on its loop, 'still'
   * for half in the station, or undefined to let it run. ?train= sets it at
   * the start: still for shots (?hud=0), running otherwise.
   */
  setTrainTime(seconds: number | 'still' | undefined): void;
  /** Wet roads, reflections and the cars' reflected lights (also ?wet=, ?reflect=, ?movinglights=). */
  setWetness(wetness: number | undefined): void;
  setWeather(weather: 'clear' | 'overcast' | 'mist' | 'rain'): void;
  setReflections(on: boolean): void;
  setMovingHighlights(on: boolean): void;
  /** Sets the traffic lights to `seconds` on their clock; left alone, they run on the page's. */
  setSignalTime(seconds: number): void;
  /** Shows or hides the traffic lights, to measure what they cost. */
  setTrafficLights(on: boolean): void;
  /** Car finish on the nearest levels: 0 none, 1 ultra, 2 ultra and high (needs ?carfinish=). */
  setCarFinish(levels: number): void;
  /** Tram track for the traffic lights (no rails drawn): the sim's TrackState. */
  setTrack(track: Parameters<CityScene['setTrack']>[0]): void;
  /** Visible meshes (draws before culling) and their triangles, instances counted. */
  shown(): { drawCalls: number; triangles: number };
  /** Made-up traffic drawn last frame (?traffic=N); zeros without it. */
  readonly agents: AgentStats;
}

declare global {
  interface Window {
    cityPage: CityPageApi;
  }
}

function element<T extends Element>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`Expected ${type.name} at ${selector}`);
  }
  return found;
}

const canvas = element('#view', HTMLCanvasElement);
const info = element('#info', HTMLDivElement);
const params = new URLSearchParams(window.location.search);
const scripted = params.get('hud') === '0';
info.hidden = scripted;

const glowParam = Number(params.get('glow') ?? '1');
const view3d = new CityView(canvas, {
  glow: Number.isFinite(glowParam) ? glowParam : 1,
  carLights: params.get('carlights') !== '0',
});
const { renderer, camera, pipeline, controls } = view3d;
const trafficParam = Number(params.get('traffic') ?? '0');
if (!Number.isInteger(trafficParam) || trafficParam < 0) {
  throw new Error(`traffic=${params.get('traffic') ?? ''} must be a whole number`);
}
const trafficSteps = Number(params.get('trafficsteps') ?? '0');
if (!Number.isInteger(trafficSteps) || trafficSteps < 0) {
  throw new Error(`trafficsteps=${params.get('trafficsteps') ?? ''} must be a whole number`);
}
// ?exposure=N: tone mapping exposure, fixed for comparisons (1 unless given).
const exposureParam = Number(params.get('exposure') ?? '1');
if (!(exposureParam > 0)) {
  throw new Error(`exposure=${params.get('exposure') ?? ''} must be above 0`);
}
renderer.toneMappingExposure = exposureParam;
let traffic: FakeTraffic | undefined;
/** The sim posts output about this often; made-up traffic does the same. */
const TRAFFIC_STEP_MS = 100;
let trafficAt = 0;
/** Made-up traffic stops stepping (the debug panel's pause); the cars finish their glide and stand. */
let trafficPaused = false;
/** Milliseconds the live loop spent stepping traffic and updating the agents, summed for the panel. */
const loopTimes = { sim: 0, agents: 0, render: 0, frames: 0 };

/** Moves made-up traffic on when a step is due, and the agents to `now`. */
function moveTraffic(now: number): void {
  const agents = view3d.agents;
  if (traffic === undefined || agents === undefined) {
    return;
  }
  if (!trafficPaused && now - trafficAt >= TRAFFIC_STEP_MS) {
    const began = performance.now();
    const frame = traffic.step(TRAFFIC_STEP_MS / 1000);
    loopTimes.sim += performance.now() - began;
    agents.setFrame(frame, now);
    trafficAt = now;
  }
  const began = performance.now();
  agents.update(now, view3d.eye());
  loopTimes.agents += performance.now() - began;
}

/** For stills: agents exactly where the last frame put them, no glide. */
function settleTraffic(): void {
  view3d.agents?.update(Infinity, view3d.eye());
}

function resize(): void {
  view3d.resize(window.innerWidth, window.innerHeight);
}

async function nextFrame(): Promise<number> {
  return new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
}

/** The widest street near the old core: where the street view stands. */
function mainStreet(city: City, cx: number, cy: number): { e: number; a: number; b: number } {
  let best = { e: 0, a: 0, b: 0 };
  let bestScore = -Infinity;
  for (let e = 0; e < city.edges.from.length; e++) {
    const a = city.edges.from[e] ?? 0;
    const b = city.edges.to[e] ?? 0;
    const ax = city.nodes.x[a] ?? 0;
    const ay = city.nodes.y[a] ?? 0;
    const bx = city.nodes.x[b] ?? 0;
    const by = city.nodes.y[b] ?? 0;
    const length = Math.hypot(bx - ax, by - ay);
    const kind = city.edges.kind[e] ?? 0;
    if (kind < StreetKind.street || length < 60) {
      continue;
    }
    const distance = Math.hypot((ax + bx) / 2 - cx, (ay + by) / 2 - cy);
    const score = kind * 100 + Math.min(length, 200) - distance * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = { e, a, b };
    }
  }
  return best;
}

/** The lowest point near the middle third of the city: usually the river. */
/** The terminal lot's middle and the airport block's, or the city's middle when there is none. */
function airportAim(city: City): { t: readonly [number, number]; c: readonly [number, number] } {
  const mid = [city.size / 2, city.size / 2] as const;
  const block = Array.from(city.blocks.kind).indexOf(BlockKind.airport);
  if (block < 0) {
    return { t: mid, c: mid };
  }
  const middle = (polygons: City['lots']['polygons'], i: number): readonly [number, number] => {
    const [begin, end] = polygonRange(polygons, i);
    let x = 0;
    let y = 0;
    for (let k = begin; k < end; k++) {
      x += (polygons.x[k] ?? 0) / (end - begin);
      y += (polygons.y[k] ?? 0) / (end - begin);
    }
    return [x, y];
  };
  const c = middle(city.blocks.polygons, block);
  for (let lot = 0; lot < city.lots.block.length; lot++) {
    if (city.lots.block[lot] === block && (city.lots.uses.retail[lot] ?? 0) > 0) {
      return { t: middle(city.lots.polygons, lot), c };
    }
  }
  return { t: c, c };
}

function lowPoint(city: City): readonly [number, number] {
  let best: readonly [number, number] = [city.size / 2, city.size / 2];
  let bestHeight = Infinity;
  for (let y = city.size * 0.3; y <= city.size * 0.7; y += 50) {
    for (let x = city.size * 0.3; x <= city.size * 0.7; x += 50) {
      const h = heightAt(city, x, y);
      if (h < bestHeight) {
        bestHeight = h;
        best = [x, y];
      }
    }
  }
  return best;
}

/**
 * The junction the avenue poses look across: nightAvenue's and grid's are
 * known; in a generated city, the far end of the main street near the core.
 */
function avenueJunction(city: City): readonly [number, number] {
  const map = params.get('map');
  if (map === 'nightAvenue') {
    return [400, 400];
  }
  if (map === 'grid') {
    return [400, 250];
  }
  const cx = city.centres.x[0] ?? city.size / 2;
  const cy = city.centres.y[0] ?? city.size / 2;
  const { b } = mainStreet(city, cx, cy);
  return [city.nodes.x[b] ?? cx, city.nodes.y[b] ?? cy];
}

/**
 * Where the avenue poses aim and which way they face (degrees east of north).
 * On nightAvenue, a little north-east of the junction and 33° round, so the
 * crossing is in the middle and the whole station in the upper right.
 */
function avenueAim(city: City): { at: readonly [number, number]; heading: number } {
  if (params.get('map') === 'nightAvenue') {
    return { at: [425, 412], heading: 33 };
  }
  return { at: avenueJunction(city), heading: 20 };
}

/** Looking at `at` from `heading`, `height` metres above the road and `pitch` degrees down. */
function avenuePose(
  aim: { at: readonly [number, number]; heading: number },
  g: number,
  height: number,
  pitch: number,
): CameraPose {
  const heading = (aim.heading * Math.PI) / 180;
  const back = height / Math.tan((pitch * Math.PI) / 180);
  const [x, y] = aim.at;
  return {
    eye: [x - Math.sin(heading) * back, y - Math.cos(heading) * back, g + height],
    target: [x, y, g],
  };
}

function poseFor(city: City, view: View): CameraPose {
  const cx = city.centres.x[0] ?? city.size / 2;
  const cy = city.centres.y[0] ?? city.size / 2;
  const mid = city.size / 2;
  switch (view) {
    case 'overview':
      // From the south, high and steep, the whole city in frame.
      return {
        eye: [mid, -city.size * 0.12, city.size * 0.75],
        target: [mid, mid * 1.08, 0],
      };
    case 'district': {
      const g = ground(city, cx, cy);
      return { eye: [cx - 260, cy - 380, g + 220], target: [cx, cy, g] };
    }
    case 'street': {
      const { e, a, b } = mainStreet(city, cx, cy);
      const ax = city.nodes.x[a] ?? 0;
      const ay = city.nodes.y[a] ?? 0;
      const bx = city.nodes.x[b] ?? 0;
      const by = city.nodes.y[b] ?? 0;
      const length = Math.max(1, Math.hypot(bx - ax, by - ay));
      const ux = (bx - ax) / length;
      const uy = (by - ay) / length;
      // Where the street's own stretch starts, past the junction at its end.
      const start = (cityRoads(city).layout.streets[e]?.rows[0]?.t ?? 0) * length;
      const eyeAt = Math.min(length / 2, start + 4);
      const targetAt = Math.min(length, eyeAt + 120);
      // A little off the centre line, eye height a top-deck bus window.
      const ex = ax + ux * eyeAt - uy * 2;
      const ey = ay + uy * eyeAt + ux * 2;
      return {
        eye: [ex, ey, surfaceAt(city, e, eyeAt / length) + 4.5],
        target: [ax + ux * targetAt, ay + uy * targetAt, surfaceAt(city, e, targetAt / length) + 6],
      };
    }
    case 'river': {
      const [x, y] = lowPoint(city);
      return { eye: [x - 300, y - 300, 60], target: [x + 100, y + 100, 0] };
    }
    case 'avenue':
    case 'avenue-high': {
      const aim = avenueAim(city);
      const g = ground(city, aim.at[0], aim.at[1]);
      return view === 'avenue' ? avenuePose(aim, g, 80, 35) : avenuePose(aim, g, 220, 50);
    }
    case 'avenue-close': {
      // The hero shot: closer and lower, up the avenue over the crossing to the station.
      const aim =
        params.get('map') === 'nightAvenue'
          ? { at: [430, 438] as const, heading: 20 }
          : { at: avenueJunction(city), heading: 20 };
      const g = ground(city, aim.at[0], aim.at[1]);
      return avenuePose(aim, g, 56, 35);
    }
    case 'airport-top': {
      // Straight down on the terminal and the apron in front of it.
      const { t, c } = airportAim(city);
      const len = Math.max(1, Math.hypot(c[0] - t[0], c[1] - t[1]));
      const x = t[0] + ((c[0] - t[0]) / len) * 50;
      const y = t[1] + ((c[1] - t[1]) / len) * 50;
      const g = ground(city, x, y);
      return { eye: [x, y - 1, g + 260], target: [x, y, g] };
    }
    case 'airport':
    case 'airport-close': {
      // From behind the terminal over the field, or from the apron back at the terminal.
      const { t, c } = airportAim(city);
      const len = Math.max(1, Math.hypot(c[0] - t[0], c[1] - t[1]));
      const dx = (c[0] - t[0]) / len;
      const dy = (c[1] - t[1]) / len;
      const g = ground(city, t[0], t[1]);
      return view === 'airport'
        ? {
            eye: [t[0] - dx * 220 + dy * 120, t[1] - dy * 220 - dx * 120, g + 170],
            target: [t[0] + dx * 60, t[1] + dy * 60, g],
          }
        : {
            eye: [t[0] + dx * 110 + dy * 50, t[1] + dy * 110 - dx * 50, g + 30],
            target: [t[0], t[1], g + 8],
          };
    }
    case 'avenue-street': {
      // At a bus window's height on the near pavement, looking up the avenue at the junction.
      const [x, y] = avenueJunction(city);
      const g = ground(city, x, y);
      // On nightAvenue, just clear of the median's lamp post, which otherwise splits the frame.
      return params.get('map') === 'nightAvenue'
        ? { eye: [x - 7, y - 74, g + 4.5], target: [x + 5, y, g + 5] }
        : { eye: [x - 9, y - 70, g + 4.5], target: [x + 4, y, g + 5] };
    }
  }
}

let pose: CameraPose | undefined;

function applyPose(next: CameraPose): void {
  pose = next;
  view3d.look(next.eye, next.target);
}

async function loadCity(): Promise<{ city: City; generateMs: number | null }> {
  const map = params.get('map');
  if (map !== null) {
    if (!isTestMap(map)) {
      throw new Error(`Unknown map "${map}" (known: ${Object.keys(TEST_MAPS).join(', ')})`);
    }
    const started = performance.now();
    const city = TEST_MAPS[map]();
    return { city, generateMs: Math.round(performance.now() - started) };
  }
  const save = params.get('save');
  const seedParam = params.get('seed');
  if (save === null) {
    const seed = Number(seedParam ?? '1');
    if (!/^\d+$/.test(seedParam ?? '1') || seed > 0xffffffff) {
      throw new Error(`seed=${seedParam ?? ''} must be a whole number below 2^32`);
    }
    const started = performance.now();
    const city = generateCity(seed);
    return { city, generateMs: Math.round(performance.now() - started) };
  }
  const response = await fetch(`/saves/${encodeURIComponent(save)}`);
  if (!response.ok) {
    throw new Error(`Can't load save ${save}: ${await response.text()}`);
  }
  return { city: decodeSave(await response.text()).city, generateMs: null };
}

async function measure(frames: number): Promise<FrameTiming> {
  const gaps: number[] = [];
  const gpu: Promise<{ delta: number } | null>[] = [];
  const lightGpu: Promise<{ delta: number } | null>[] = [];
  const timer = new GPUTimer(renderer);
  const lightTimer = new GPUTimer(renderer);
  let cpu = 0;
  let last = await nextFrame();
  for (let i = 0; i < frames; i++) {
    // Nudge the camera so nothing gets cached between frames.
    camera.rotation.y += i % 2 === 0 ? 1e-4 : -1e-4;
    const before = performance.now();
    moveTraffic(before);
    view3d.updateDetail();
    // Timed apart: one timer runs from its first pass's start to its last's
    // end, so across both it would count the CPU gap between them as GPU time.
    lightTimer.begin();
    view3d.renderCarLights();
    lightGpu.push(lightTimer.end());
    timer.begin();
    pipeline.render();
    gpu.push(timer.end());
    cpu += performance.now() - before;
    const now = await nextFrame();
    gaps.push(now - last);
    last = now;
  }
  view3d.render();
  const drawnTriangles = view3d.drawn.triangles;
  gaps.sort((p, q) => p - q);
  const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  const round = (n: number): number => Math.round(n * 100) / 100;
  const lightTimes = (await Promise.all(lightGpu)).map((t) => t?.delta ?? 0);
  const sceneTimes = (await Promise.all(gpu)).map((t) => t?.delta ?? 0);
  const gpuTimes = sceneTimes
    .flatMap((t, i) => (t <= 0 ? [] : [t + (lightTimes[i] ?? 0)]))
    .sort((p, q) => p - q);
  const carLightGpu = lightTimes.reduce((sum, t) => sum + t, 0) / Math.max(1, lightTimes.length);
  const gpuMean =
    gpuTimes.length === 0 ? null : gpuTimes.reduce((sum, t) => sum + t, 0) / gpuTimes.length;
  return {
    gpuMs: gpuMean === null ? null : round(gpuMean),
    gpuP95Ms: gpuMean === null ? null : round(gpuTimes[Math.floor(gpuTimes.length * 0.95)] ?? 0),
    carLightGpuMs: round(carLightGpu),
    shownTriangles: view3d.sceneTriangles(),
    shownRoadTriangles: view3d.sceneTriangles('road-'),
    drawnTriangles,
    frames,
    meanMs: round(mean),
    p95Ms: round(gaps[Math.floor(gaps.length * 0.95)] ?? mean),
    fps: round(1000 / mean),
    cpuMs: round(cpu / frames),
  };
}

/** Waits for everything submitted so far to finish on the GPU. */
async function gpuIdle(): Promise<void> {
  const device = (
    renderer.backend as { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } }
  ).device;
  if (device === undefined) {
    throw new Error('No WebGPU device to wait on');
  }
  await device.queue.onSubmittedWorkDone();
}

const cullFrustum = new Frustum();
const cullMatrix = new Matrix4();

/** Draw calls and triangles the camera sees: visible meshes inside its frustum. */
function culledDraws(): { drawCalls: number; triangles: number; shadowCasters: number } {
  camera.updateMatrixWorld();
  cullMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  cullFrustum.setFromProjectionMatrix(cullMatrix);
  let drawCalls = 0;
  let triangles = 0;
  let shadowCasters = 0;
  view3d.scene.traverseVisible((object) => {
    if (!(object instanceof Mesh)) {
      return;
    }
    const instances = object instanceof InstancedMesh ? object.count : 1;
    if (instances === 0 || (object.frustumCulled && !cullFrustum.intersectsObject(object))) {
      return;
    }
    const geometry = object.geometry as BufferGeometry;
    const vertices = geometry.index?.count ?? geometry.getAttribute('position').count;
    drawCalls++;
    triangles += (vertices / 3) * instances;
    if (object.castShadow) {
      shadowCasters++;
    }
  });
  return { drawCalls, triangles, shadowCasters };
}

let frameCount = 0;

/** One frame drawn and waited for, the camera nudged so it isn't a repeat. */
async function syncFrame(): Promise<{ cpuMs: number; totalMs: number }> {
  camera.rotation.y += frameCount++ % 2 === 0 ? 1e-4 : -1e-4;
  const before = performance.now();
  moveTraffic(before);
  // The scene pass renders once per node frame, and the renderer's own loop only
  // starts a new one on requestAnimationFrame: without this most frames draw nothing.
  renderer.updateFrame();
  view3d.render();
  const submitted = performance.now();
  await gpuIdle();
  return { cpuMs: submitted - before, totalMs: performance.now() - before };
}

async function measureAB(
  setting: string,
  pairs: number,
  frames: number,
  skip: number,
): Promise<AbTiming> {
  await gpuIdle();
  return measureAb(setting, pairs, frames, skip, view3d, syncFrame);
}

async function measureSync(frames: number, warmup = 10): Promise<SyncTiming> {
  const cpuMs: number[] = [];
  const totalMs: number[] = [];
  await gpuIdle();
  for (let i = -warmup; i < frames; i++) {
    const timed = await syncFrame();
    if (i >= 0) {
      cpuMs.push(timed.cpuMs);
      totalMs.push(timed.totalMs);
    }
  }
  const { render } = renderer.info;
  return {
    frames,
    cpuMs,
    totalMs,
    ...culledDraws(),
    infoDrawCalls: render.drawCalls,
    infoTriangles: render.triangles,
    renderPasses: render.frameCalls,
  };
}

async function measurePipelined(frames: number, warmup = 30): Promise<PipelinedTiming> {
  return measureFrames(
    frames,
    warmup,
    () => {
      camera.rotation.y += frameCount++ % 2 === 0 ? 1e-4 : -1e-4;
      moveTraffic(performance.now());
      view3d.render();
    },
    gpuIdle,
    nextFrame,
  );
}

async function step(
  eye: readonly [number, number, number],
  target: readonly [number, number, number],
): Promise<{ cpuMs: number; totalMs: number }> {
  const before = performance.now();
  applyPose({ eye, target });
  settleTraffic();
  renderer.updateFrame();
  view3d.render();
  const submitted = performance.now();
  await gpuIdle();
  const done = performance.now();
  await nextFrame();
  return { cpuMs: submitted - before, totalMs: done - before };
}

function hud(stats: CitySceneStats, view: string): void {
  info.textContent = [
    `city ${view} · ${view3d.backend}`,
    `${stats.buildings.buildings.toLocaleString('en')} buildings · ${stats.triangles.toLocaleString('en')} tris · ${String(stats.drawables)} draws · built in ${String(stats.buildMs)} ms`,
    ...(traffic === undefined ? [] : [`${String(traffic.frame.count)} made-up agents`]),
    'wheel zoom · right drag pan · left drag turn and tilt · WASD pan · Q/E turn · 1-4 views',
    `N ${view3d.day ? 'day' : 'night'} · B ${view3d.seeThrough ? 'see-through' : 'solid'} buildings · L car detail ${view3d.detailTint ? 'colours on' : 'colours off'}`,
  ].join('\n');
}

async function start(): Promise<void> {
  await view3d.init();
  const loadStarted = performance.now();
  const { city, generateMs } = await loadCity();
  const built = await view3d.setCity(city);
  const loadMs = Math.round(performance.now() - loadStarted);
  if (trafficParam > 0) {
    traffic = new FakeTraffic(city, trafficParam, city.seed);
    // ?trafficsteps=N: drive N fixed steps first, so stills show traffic spread over the streets, the same every run.
    for (let i = 0; i < trafficSteps; i++) {
      traffic.step(TRAFFIC_STEP_MS / 1000);
    }
    view3d.agents?.setFrame(traffic.frame, 0);
    settleTraffic();
  }

  const setTrainTime = (seconds: number | 'still' | undefined): void => {
    view3d.setTrainTime(seconds === 'still' ? view3d.elevatedLine?.stillTime : seconds);
  };
  const trainParam = params.get('train') ?? (scripted ? 'still' : 'run');
  if (trainParam !== 'run') {
    const seconds = trainParam === 'still' ? 'still' : Number(trainParam);
    if (seconds !== 'still' && !Number.isFinite(seconds)) {
      throw new Error(`train=${trainParam} must be still, run or seconds`);
    }
    setTrainTime(seconds);
  }

  resize();
  const firstView = (params.get('view') ?? 'overview') as View;
  if (!VIEWS.includes(firstView)) {
    throw new Error(`Unknown view "${firstView}" (known: ${VIEWS.join(', ')})`);
  }
  applyPose(poseFor(city, firstView));
  await view3d.warmDetail();
  await renderer.compileAsync(view3d.scene, camera);

  /**
   * Renders till every finer level of detail the camera wants is in (they are
   * built on workers as it comes near), or 30 s, so a shot or timing sees
   * what a player would once settled.
   */
  const settleDetail = async (): Promise<void> => {
    const until = performance.now() + 30_000;
    for (;;) {
      view3d.render();
      if (built.detailFailures > 0) {
        throw new Error(
          `${String(built.detailFailures)} finer levels of detail failed to build (see the console)`,
        );
      }
      if (built.settled || performance.now() > until) {
        break;
      }
      await nextFrame();
    }
  };

  const show = async (view: View): Promise<ShowResult> => {
    if (!VIEWS.includes(view)) {
      throw new Error(`Unknown view "${view}" (known: ${VIEWS.join(', ')})`);
    }
    resize();
    applyPose(poseFor(city, view));
    hud(built.stats, view);
    settleTraffic();
    await settleDetail();
    view3d.render();
    await nextFrame();
    const current = pose ?? poseFor(city, view);
    return { view, eye: current.eye, target: current.target };
  };

  window.cityPage = {
    get backend() {
      return view3d.backend;
    },
    views: VIEWS,
    stats: built.stats,
    city: { seed: city.seed, size: city.size, generateMs, loadMs },
    show,
    look: async (eye, target) => {
      applyPose({ eye, target });
      settleTraffic();
      await settleDetail();
      view3d.render();
      await nextFrame();
    },
    eye: () => view3d.eye(),
    measure,
    measurePipelined,
    measureSync,
    measureAB,
    step,
    setHour: (hour) => {
      view3d.autoDaylight = false;
      // CityView.setHour arrives with the sun work; until then a pose's hour only picks day or night.
      const setHour = (view3d as { setHour?: (hour: number) => void }).setHour;
      if (setHour === undefined) {
        view3d.setDay(hour >= 7 && hour < 19);
      } else {
        setHour.call(view3d, hour);
      }
    },
    setGlow: (strength) => {
      view3d.glow.setStrength(strength);
    },
    setCarLights: (on) => {
      view3d.carLights.enabled = on;
    },
    setDay: (on) => {
      view3d.autoDaylight = false;
      view3d.setDay(on);
    },
    setDaylight: (amount) => {
      view3d.autoDaylight = false;
      view3d.setDaylight(amount);
    },
    setSeeThrough: (on) => {
      view3d.setSeeThrough(on);
    },
    setTrainTime,
    setWeather: (weather) => {
      view3d.setWeather(weather);
    },
    setWetness: (wetness) => {
      view3d.setWetness(wetness);
    },
    setReflections: (on) => {
      view3d.setReflections(on);
    },
    setMovingHighlights: (on) => {
      view3d.setMovingHighlights(on);
    },
    setSignalTime: (seconds) => {
      built.setSignalTime(seconds);
    },
    setTrack: (track) => {
      built.setTrack(track);
    },
    shown: () => {
      let drawCalls = 0;
      view3d.scene.traverseVisible((object) => {
        if (object instanceof Mesh && !(object instanceof InstancedMesh && object.count === 0)) {
          drawCalls++;
        }
      });
      return { drawCalls, triangles: view3d.sceneTriangles() };
    },
    setCarFinish: (levels) => {
      if (view3d.agents !== undefined) {
        view3d.agents.carFinish = levels;
      }
    },
    setTrafficLights: (on) => {
      const lights = view3d.scene.getObjectByName('traffic-lights');
      if (lights !== undefined) {
        lights.visible = on;
      }
    },
    get agents() {
      return view3d.agents?.stats ?? { cars: 0, carsByDetail: [], walkers: 0, dropped: 0 };
    },
  };
  await show(firstView);
  document.documentElement.dataset['ready'] = 'true';

  if (!scripted) {
    // The game's debug panel (frame and GPU time, draws, cars per level); ` or ?debug=0 hides it.
    const debugPanel = new DebugPanel(element('#debug-panel', HTMLDivElement), {
      label: 'Pause traffic (p)',
      get: () => trafficPaused,
      set: (on) => {
        trafficPaused = on;
      },
    });
    debugPanel.shown = params.get('debug') !== '0';
    let last = performance.now();
    let nextDue = 0;
    const loop = (now: number): void => {
      if (debugPanel.limitFps) {
        // As the game's loop: at most 60 a second, on a 60 fps grid.
        if (now < nextDue - 1) {
          requestAnimationFrame(loop);
          return;
        }
        nextDue = now - nextDue > 1000 / 60 ? now + 1000 / 60 : nextDue + 1000 / 60;
      }
      controls.update(Math.min(0.1, (now - last) / 1000));
      last = now;
      moveTraffic(now);
      built.setSignalTime(now / 1000);
      const began = performance.now();
      view3d.render();
      loopTimes.render += performance.now() - began;
      loopTimes.frames++;
      debugPanel.update(view3d, now, () => {
        const per = (ms: number): string => `${(ms / Math.max(1, loopTimes.frames)).toFixed(2)} ms`;
        const rows: [string, string][] = [
          ['sim', trafficPaused ? 'paused' : per(loopTimes.sim)],
          ['agents', per(loopTimes.agents)],
          ['render cpu', per(loopTimes.render)],
        ];
        loopTimes.sim = 0;
        loopTimes.agents = 0;
        loopTimes.render = 0;
        loopTimes.frames = 0;
        return rows;
      });
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', (event) => {
      const view = VIEWS[Number(event.key) - 1];
      if (view !== undefined) {
        void show(view).catch(reportError);
      } else if (event.key === 'n') {
        view3d.autoDaylight = false;
        view3d.setDay(!view3d.day);
        hud(built.stats, 'live');
      } else if (event.key === 'b') {
        view3d.setSeeThrough(!view3d.seeThrough);
        hud(built.stats, 'live');
      } else if (event.key === 'l') {
        view3d.setDetailTint(!view3d.detailTint);
        hud(built.stats, 'live');
      } else if (event.key === '`') {
        debugPanel.shown = !debugPanel.shown;
      } else if (event.key === 'p') {
        trafficPaused = !trafficPaused;
      }
    });
  }
}

function reportError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  document.documentElement.dataset['error'] = message;
  info.hidden = false;
  info.textContent = message;
}

start().catch(reportError);
