// The 3D city: a save or a seed built into terrain, streets, buildings and
// lamps, at night, in the real renderer. `yarn shot city` drives it through
// window.cityPage; people open /city.html?seed=1 and move round it
// like a city builder (see controls.ts).
import { createMaterials } from '@neon-transit/assets';
import { generateCity } from '@neon-transit/citygen';
import type { City } from '@neon-transit/core';
import { heightAt, SEA_LEVEL, StreetKind } from '@neon-transit/core';
import type { CitySceneStats } from '@neon-transit/render-3d';
import { addSkyGlow, createCityScene } from '@neon-transit/render-3d';
import { decodeSave } from '@neon-transit/sim';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import {
  ACESFilmicToneMapping,
  DirectionalLight,
  GPUTimer,
  PerspectiveCamera,
  RenderPipeline,
  Scene,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import { pass } from 'three/tsl';
import { CityControls } from './controls.ts';

/** Named camera positions, so shots of different cities frame the same way. */
const VIEWS = ['overview', 'district', 'street', 'river'] as const;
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
  /** Sky glow strength, live: 0 is a black sky, 1 the default. */
  setGlow(strength: number): void;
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

const renderer = new WebGPURenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;

const scene = new Scene();
const glowParam = Number(params.get('glow') ?? '1');
const glow = addSkyGlow(scene, Number.isFinite(glowParam) ? glowParam : 1);
const camera = new PerspectiveCamera(45, 1, 0.5, 12_000);

// Night: sky glow fills from above, a cool moon rim picks out roof edges,
// and a low warm wash stands in for street light bouncing off everything.
const moon = new DirectionalLight(0x8090ff, 0.6);
moon.position.set(-1, 2, -1.5);
const bounce = new DirectionalLight(0xff9a3c, 0.35);
bounce.position.set(0.4, -0.6, 1);
scene.add(glow.fill, moon, bounce);

const pipeline = new RenderPipeline(renderer);
const scenePass = pass(scene, camera);
const sceneColor = scenePass.getTextureNode();
// TSL's typings build nodes as intersections, which this rule can't follow.
// eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
pipeline.outputNode = sceneColor.add(bloom(sceneColor, 0.7, 0.45, 0.85));

const controls = new CityControls(camera, canvas);

function resize(): void {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}

async function nextFrame(): Promise<number> {
  return new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
}

/** City space to three space: x stays, z becomes up, north becomes -z. */
function toThree([x, y, z]: readonly [number, number, number]): Vector3 {
  return new Vector3(x, z, -y);
}

function ground(city: City, x: number, y: number): number {
  return Math.max(heightAt(city, x, y), SEA_LEVEL);
}

/** The widest street near the old core: where the street view stands. */
function mainStreet(city: City, cx: number, cy: number): { a: number; b: number } {
  let best = { a: 0, b: 0 };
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
      best = { a, b };
    }
  }
  return best;
}

/** The lowest point near the middle third of the city: usually the river. */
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
      const { a, b } = mainStreet(city, cx, cy);
      const ax = city.nodes.x[a] ?? 0;
      const ay = city.nodes.y[a] ?? 0;
      const bx = city.nodes.x[b] ?? 0;
      const by = city.nodes.y[b] ?? 0;
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const ux = (bx - ax) / length;
      const uy = (by - ay) / length;
      // A little off the centre line, eye height a top-deck bus window.
      const ex = ax + ux * 8 - uy * 2;
      const ey = ay + uy * 8 + ux * 2;
      const tx = ax + ux * 120;
      const ty = ay + uy * 120;
      return {
        eye: [ex, ey, ground(city, ex, ey) + 4.5],
        target: [tx, ty, ground(city, tx, ty) + 6],
      };
    }
    case 'river': {
      const [x, y] = lowPoint(city);
      return { eye: [x - 300, y - 300, 60], target: [x + 100, y + 100, 0] };
    }
  }
}

let pose: CameraPose | undefined;

function applyPose(next: CameraPose): void {
  pose = next;
  controls.setPose(toThree(next.eye), toThree(next.target));
}

function backendName(): string {
  // The types don't list the flag on the base Backend class.
  return 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl';
}

async function loadCity(): Promise<{ city: City; generateMs: number | null }> {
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
  const timer = new GPUTimer(renderer);
  let cpu = 0;
  let last = await nextFrame();
  for (let i = 0; i < frames; i++) {
    // Nudge the camera so nothing gets cached between frames.
    camera.rotation.y += i % 2 === 0 ? 1e-4 : -1e-4;
    const before = performance.now();
    timer.begin();
    pipeline.render();
    gpu.push(timer.end());
    cpu += performance.now() - before;
    const now = await nextFrame();
    gaps.push(now - last);
    last = now;
  }
  gaps.sort((p, q) => p - q);
  const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  const round = (n: number): number => Math.round(n * 100) / 100;
  const gpuTimes = (await Promise.all(gpu))
    .flatMap((t) => (t === null || t.delta <= 0 ? [] : [t.delta]))
    .sort((p, q) => p - q);
  const gpuMean =
    gpuTimes.length === 0 ? null : gpuTimes.reduce((sum, t) => sum + t, 0) / gpuTimes.length;
  return {
    gpuMs: gpuMean === null ? null : round(gpuMean),
    gpuP95Ms: gpuMean === null ? null : round(gpuTimes[Math.floor(gpuTimes.length * 0.95)] ?? 0),
    frames,
    meanMs: round(mean),
    p95Ms: round(gaps[Math.floor(gaps.length * 0.95)] ?? mean),
    fps: round(1000 / mean),
    cpuMs: round(cpu / frames),
  };
}

function hud(stats: CitySceneStats, view: string): void {
  info.textContent = [
    `city ${view} · ${backendName()}`,
    `${stats.buildings.buildings.toLocaleString('en')} buildings · ${stats.triangles.toLocaleString('en')} tris · ${String(stats.drawables)} draws · built in ${String(stats.buildMs)} ms`,
    'wheel zoom · right drag pan · left drag turn and tilt · WASD pan · Q/E turn · 1-4 views',
  ].join('\n');
}

async function start(): Promise<void> {
  await renderer.init();
  const loadStarted = performance.now();
  const { city, generateMs } = await loadCity();
  const built = createCityScene(city, createMaterials());
  scene.add(built.root);
  const loadMs = Math.round(performance.now() - loadStarted);
  controls.floor = (x, z) => ground(city, x, -z);

  resize();
  const firstView = (params.get('view') ?? 'overview') as View;
  if (!VIEWS.includes(firstView)) {
    throw new Error(`Unknown view "${firstView}" (known: ${VIEWS.join(', ')})`);
  }
  applyPose(poseFor(city, firstView));
  await renderer.compileAsync(scene, camera);

  const show = async (view: View): Promise<ShowResult> => {
    if (!VIEWS.includes(view)) {
      throw new Error(`Unknown view "${view}" (known: ${VIEWS.join(', ')})`);
    }
    resize();
    applyPose(poseFor(city, view));
    hud(built.stats, view);
    pipeline.render();
    await nextFrame();
    pipeline.render();
    await nextFrame();
    const current = pose ?? poseFor(city, view);
    return { view, eye: current.eye, target: current.target };
  };

  window.cityPage = {
    get backend() {
      return backendName();
    },
    views: VIEWS,
    stats: built.stats,
    city: { seed: city.seed, size: city.size, generateMs, loadMs },
    show,
    look: async (eye, target) => {
      applyPose({ eye, target });
      pipeline.render();
      await nextFrame();
      pipeline.render();
      await nextFrame();
    },
    eye: () => [camera.position.x, -camera.position.z, camera.position.y],
    measure,
    setGlow: (strength) => {
      glow.setStrength(strength);
    },
  };
  await show(firstView);
  document.documentElement.dataset['ready'] = 'true';

  if (!scripted) {
    let last = performance.now();
    const loop = (now: number): void => {
      controls.update(Math.min(0.1, (now - last) / 1000));
      last = now;
      pipeline.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', (event) => {
      const view = VIEWS[Number(event.key) - 1];
      if (view !== undefined) {
        void show(view).catch(reportError);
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
