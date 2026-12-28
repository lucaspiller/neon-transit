// The asset viewer: one generated asset on a wet patch of ground at night,
// in the real renderer. `yarn shot asset` drives it through window.assetPage;
// people open /asset.html?asset=tenement&seed=3 and orbit with the mouse.
import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import {
  AssetBuilder,
  createMaterials,
  findGenerator,
  GENERATORS,
  polygon,
  shapes,
  sizeOf,
  summariseBuild,
  toObject3D,
  triangleCount,
} from '@neon-transit/assets';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { BufferGeometry, Group, Node } from 'three/webgpu';
import {
  ACESFilmicToneMapping,
  Box3,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshBasicNodeMaterial,
  NoToneMapping,
  PerspectiveCamera,
  RenderPipeline,
  Scene,
  Sphere,
  WebGPURenderer,
} from 'three/webgpu';
import { packNormalToRGB, float, normalView, pass, positionView, uniform, vec3 } from 'three/tsl';

/** What the viewer can show: the lit picture or one ingredient of it. */
const VIEWS = ['beauty', 'albedo', 'emissive', 'normals', 'depth', 'wireframe'] as const;
type View = (typeof VIEWS)[number];

export interface ShowRequest {
  readonly asset: string;
  readonly seed: number;
  readonly view?: View;
  /** Degrees round the asset; 0 is the generator's front view. */
  readonly yaw?: number;
  /** Degrees down from level. */
  readonly pitch?: number;
}

export interface ShowResult {
  readonly asset: string;
  readonly seed: number;
  readonly view: View;
  readonly triangles: number;
  readonly lights: number;
  /** Bounding box in metres: x, y (asset space, z up), height. */
  readonly size: readonly [number, number, number];
  readonly generateMs: number;
  /** The golden text reference for this build (see summariseBuild). */
  readonly summary: string;
}

interface AssetPageApi {
  readonly backend: string;
  readonly generators: readonly { name: string; kind: string; summary: string }[];
  readonly views: readonly string[];
  show(request: ShowRequest): Promise<ShowResult>;
}

declare global {
  interface Window {
    assetPage: AssetPageApi;
  }
}

const BACKGROUND = 0x0b0e1c;
const FOG = 0x0b0d1c;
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
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setClearColor(BACKGROUND);
renderer.toneMappingExposure = 1;

const scene = new Scene();
scene.background = new Color(BACKGROUND);
const camera = new PerspectiveCamera(35, 1, 0.1, 2000);
const controls = scripted ? undefined : new OrbitControls(camera, canvas);

// Night lighting: sky glow from above, a cool rim so roofs and edges read,
// a warm wash from below for the street lights a real street would have,
// and whatever lights the asset brings.
const sky = new HemisphereLight(0x3a4680, 0x0a0806, 2.2);
const rim = new DirectionalLight(0x8090ff, 0.9);
rim.position.set(-1, 2, -1.5);
const street = new DirectionalLight(0xff9a3c, 0.7);
street.position.set(0.4, -0.6, 1);
scene.add(sky, rim, street);

const materials = createMaterials();

// A patch of wet asphalt to stand on.
const groundBuild = new AssetBuilder()
  .add('roof', shapes.cap(polygon.rect(400, 400), -0.02, { color: [0.009, 0.0095, 0.013] }))
  .build();
const ground = toObject3D(groundBuild, materials);
scene.add(ground);

// --- Debug views: per-material stand-ins that draw one ingredient ---

const near = uniform(1);
const far = uniform(100);
const debugMaterials = new Map<string, MeshBasicNodeMaterial>();

function debugMaterial(view: View, name: MaterialName, made: AssetMaterial): MeshBasicNodeMaterial {
  const key = `${view}:${name}`;
  let material = debugMaterials.get(key);
  if (material !== undefined) {
    return material;
  }
  material = new MeshBasicNodeMaterial();
  let color: Node<'vec3'>;
  switch (view) {
    case 'albedo':
      color = made.nodes.color;
      break;
    case 'emissive':
      // Halved so light up to 2x white still shows its colour.
      color = made.nodes.emissive.mul(0.5);
      break;
    case 'normals':
      color = packNormalToRGB(normalView);
      break;
    case 'depth': {
      const d = positionView.z.negate().sub(near).div(far.sub(near)).clamp(0, 1);
      color = vec3(float(1).sub(d));
      break;
    }
    case 'wireframe':
      color = vec3(0.15, 0.85, 1);
      material.wireframe = true;
      break;
    case 'beauty':
      throw new Error('beauty uses the real materials');
  }
  material.colorNode = color;
  debugMaterials.set(key, material);
  return material;
}

function applyView(root: Group, view: View): void {
  root.traverse((object) => {
    if (!(object instanceof Mesh)) {
      return;
    }
    const name = object.name as MaterialName;
    const made = materials[name];
    object.material = view === 'beauty' ? made.material : debugMaterial(view, name, made);
  });
}

// --- Post-processing ---

const pipeline = new RenderPipeline(renderer);
const scenePass = pass(scene, camera);
const sceneColor = scenePass.getTextureNode();
// TSL's typings build nodes as intersections, which this rule can't follow.
// eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
const beautyOutput = sceneColor.add(bloom(sceneColor, 0.6, 0.4, 0.9));

function setPipeline(view: View): void {
  if (view === 'beauty') {
    pipeline.outputNode = beautyOutput;
    renderer.toneMapping = ACESFilmicToneMapping;
    scene.fog = new Fog(FOG, 60, 900);
    scene.background = new Color(BACKGROUND);
  } else {
    pipeline.outputNode = sceneColor;
    renderer.toneMapping = NoToneMapping;
    scene.fog = null;
    scene.background = new Color(0x000000);
  }
  pipeline.needsUpdate = true;
}

// --- Showing an asset ---

let current: Group | undefined;
let currentLights: Group | undefined;

function frameCamera(root: Group, yawDeg: number, pitchDeg: number): Sphere {
  const box = new Box3().setFromObject(root);
  const sphere = box.getBoundingSphere(new Sphere());
  const fov = (camera.fov * Math.PI) / 180;
  const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * camera.aspect));
  const distance = (sphere.radius / Math.sin(fit / 2)) * 1.02;
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  // Asset space: camera south of the asset at yaw 0. Three space is (x, z, -y).
  const ax = Math.sin(yaw) * Math.cos(pitch) * distance;
  const ay = -Math.cos(yaw) * Math.cos(pitch) * distance;
  const az = Math.sin(pitch) * distance;
  camera.position.set(sphere.center.x + ax, sphere.center.y + az, sphere.center.z - ay);
  camera.near = Math.max(0.05, distance - sphere.radius * 2);
  camera.far = distance + sphere.radius * 4 + 200;
  camera.lookAt(sphere.center);
  camera.updateProjectionMatrix();
  near.value = distance - sphere.radius;
  far.value = distance + sphere.radius;
  controls?.target.copy(sphere.center);
  controls?.update();
  return sphere;
}

function dispose(root: Group | undefined): void {
  root?.traverse((object) => {
    if (object instanceof Mesh) {
      (object.geometry as BufferGeometry).dispose();
    }
  });
  root?.removeFromParent();
}

async function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

function resize(): void {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

let lastRequest: ShowRequest | undefined;

async function show(request: ShowRequest): Promise<ShowResult> {
  const generator = findGenerator(request.asset);
  if (generator === undefined) {
    throw new Error(
      `Unknown asset "${request.asset}" (known: ${GENERATORS.map((g) => g.name).join(', ')})`,
    );
  }
  const view = request.view ?? 'beauty';
  if (!(VIEWS as readonly string[]).includes(view)) {
    throw new Error(`Unknown view "${view}" (known: ${VIEWS.join(', ')})`);
  }
  const started = performance.now();
  const build = generator.generate(request.seed);
  const generateMs = Math.round((performance.now() - started) * 10) / 10;

  dispose(current);
  dispose(currentLights);
  resize();
  current = toObject3D(build, materials);
  // Lights only in the lit view; debug views are unlit.
  currentLights = toObject3D({ parts: new Map(), lights: build.lights }, materials, {
    lights: view === 'beauty',
  });
  scene.add(current, currentLights);
  applyView(current, view);
  applyView(ground, view);
  sky.visible = view === 'beauty';
  rim.visible = view === 'beauty';
  street.visible = view === 'beauty';
  setPipeline(view);
  frameCamera(current, generator.front + (request.yaw ?? 0), request.pitch ?? 25);

  await renderer.compileAsync(scene, camera);
  pipeline.render();
  await nextFrame();
  await nextFrame();
  lastRequest = request;

  const result: ShowResult = {
    asset: generator.name,
    seed: request.seed,
    view,
    triangles: triangleCount(build),
    lights: build.lights.length,
    size: sizeOf(build),
    generateMs,
    summary: summariseBuild(build),
  };
  info.textContent = [
    `${result.asset} #${String(result.seed)} · ${view} · ${backendName()}`,
    `${result.triangles.toLocaleString('en')} tris · ${String(result.lights)} lights · ${result.size.join(' × ')} m`,
    'keys: 1-6 view · [ ] seed · , . asset',
  ].join('\n');
  return result;
}

function backendName(): string {
  // The types don't list the flag on the base Backend class.
  return 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl';
}

async function start(): Promise<void> {
  await renderer.init();
  window.assetPage = {
    get backend() {
      return backendName();
    },
    generators: GENERATORS.map((g) => ({ name: g.name, kind: g.kind, summary: g.summary })),
    views: VIEWS,
    show,
  };
  const asset = params.get('asset');
  if (asset !== null || !scripted) {
    await show({
      asset: asset ?? 'tenement',
      seed: Number(params.get('seed') ?? '1'),
      view: (params.get('view') ?? 'beauty') as View,
      yaw: Number(params.get('yaw') ?? '0'),
      pitch: Number(params.get('pitch') ?? '25'),
    });
  }
  document.documentElement.dataset['ready'] = 'true';
  if (controls !== undefined) {
    const loop = (): void => {
      controls.update();
      pipeline.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', (event) => {
      onKey(event.key);
    });
  }
}

function onKey(key: string): void {
  const request = lastRequest;
  if (request === undefined) {
    return;
  }
  const viewIndex = Number(key) - 1;
  const assetIndex = GENERATORS.findIndex((g) => g.name === request.asset);
  let next: ShowRequest | undefined;
  if (viewIndex >= 0 && viewIndex < VIEWS.length) {
    next = { ...request, view: VIEWS[viewIndex] ?? 'beauty' };
  } else if (key === ']' || key === '[') {
    next = { ...request, seed: Math.max(0, request.seed + (key === ']' ? 1 : -1)) };
  } else if (key === '.' || key === ',') {
    const step = key === '.' ? 1 : GENERATORS.length - 1;
    next = { ...request, asset: GENERATORS[(assetIndex + step) % GENERATORS.length]?.name ?? '' };
  }
  if (next !== undefined) {
    const yaw = request.yaw ?? 0;
    void show({ ...next, yaw }).catch(reportError);
  }
}

function reportError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  document.documentElement.dataset['error'] = message;
  info.hidden = false;
  info.textContent = message;
}

start().catch(reportError);
