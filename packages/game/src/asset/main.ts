// The asset viewer: one generated asset on a wet patch of ground at night
// (or on dry asphalt by day, with ?day=1), in the real renderer. `yarn shot asset` drives it through window.assetPage;
// people open /asset.html?asset=tenement&seed=3 and orbit with the mouse.
// With ?grid=1 (or g) it draws every detail level at night, by day and in
// one debug view side by side, all from the same camera.
import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import {
  AssetBuilder,
  createMaterials,
  detailsOf,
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
import type { AssetGenerator } from '@neon-transit/assets';
import type { BufferGeometry, Node, Object3D } from 'three/webgpu';
import {
  ACESFilmicToneMapping,
  Box3,
  CanvasTarget,
  Color,
  DirectionalLight,
  Fog,
  Group,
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
  /** Metres from the camera to the asset's centre; fitted to the frame when not given. */
  readonly distance?: number;
  /** Times the fitted distance, when `distance` isn't given: how far the viewer zoomed. */
  readonly zoom?: number;
  /** Daylight, as the city draws it by day, instead of night. */
  readonly day?: boolean;
  /** One of the generator's variants (a car's body type); the seed picks when not given. */
  readonly variant?: string;
  /** One of the generator's detail levels; the one the city draws when not given. */
  readonly detail?: string;
  /**
   * Every detail level as a row, drawn at night, by day and, unless `view`
   * is beauty, in `view`, all from one camera.
   */
  readonly grid?: boolean;
}

/** One cell of the picture: a detail level drawn one way. */
export interface CellResult {
  readonly detail?: string;
  readonly look: string;
  readonly triangles: number;
}

export interface ShowResult {
  readonly asset: string;
  readonly seed: number;
  readonly view: View;
  readonly day: boolean;
  readonly variant?: string;
  readonly detail?: string;
  /** Of the default detail level's build. */
  readonly triangles: number;
  readonly lights: number;
  /** Bounding box in metres: x, y (asset space, z up), height. */
  readonly size: readonly [number, number, number];
  readonly generateMs: number;
  /** The golden text reference for this build (see summariseBuild). */
  readonly summary: string;
  readonly cells: readonly CellResult[];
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
/** The city's daytime horizon (see render-3d's atmosphere), for sky and haze. */
const DAY_SKY = 0xd4dee8;
function element<T extends Element>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`Expected ${type.name} at ${selector}`);
  }
  return found;
}

const canvas = element('#view', HTMLCanvasElement);
const gridElement = element('#grid', HTMLDivElement);
const info = element('#info', HTMLDivElement);
const params = new URLSearchParams(window.location.search);
const scripted = params.get('hud') === '0';
info.hidden = scripted;

const renderer = new WebGPURenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setClearColor(BACKGROUND);
renderer.toneMappingExposure = 1;

/** The page's own canvas; grid cells each get one of their own. */
const mainTarget = renderer.getCanvasTarget();

const camera = new PerspectiveCamera(35, 1, 0.1, 2000);
// On the page, not the canvas, so a drag on any grid cell turns them all.
const controls = scripted ? undefined : new OrbitControls(camera, document.body);
if (controls !== undefined) {
  // Not below the ground.
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.autoRotateSpeed = 4;
}

// Night lighting: sky glow from above, a cool rim so roofs and edges read,
// a warm wash from below for the street lights a real street would have,
// and whatever lights the asset brings.
function nightLights(): Object3D[] {
  const sky = new HemisphereLight(0x3a4680, 0x0a0806, 2.2);
  const rim = new DirectionalLight(0x8090ff, 0.9);
  rim.position.set(-1, 2, -1.5);
  const street = new DirectionalLight(0xff9a3c, 0.7);
  street.position.set(0.4, -0.6, 1);
  return [sky, rim, street];
}
// Daylight, as the city's day: a high sun and a bright sky.
function dayLights(): Object3D[] {
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(-0.4, 3, -1);
  return [sun, new HemisphereLight(0xdde8ff, 0x807060, 1.2)];
}

const materials = createMaterials();

// A patch of wet asphalt to stand on.
const nightGround = new AssetBuilder()
  .add('roof', shapes.cap(polygon.rect(400, 400), -0.02, { color: [0.009, 0.0095, 0.013] }))
  .build();
// Dry asphalt for the day.
const dayGround = new AssetBuilder()
  .add('roof', shapes.cap(polygon.rect(400, 400), -0.02, { color: [0.05, 0.052, 0.06] }))
  .build();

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

function applyView(root: Object3D, view: View): void {
  root.traverse((object) => {
    if (!(object instanceof Mesh)) {
      return;
    }
    const name = object.name as MaterialName;
    const made = materials[name];
    object.material = view === 'beauty' ? made.material : debugMaterial(view, name, made);
  });
}

// --- Looks: the scenes a cell can be drawn in ---

/** How a cell is drawn: lit at night or by day, or one unlit debug view. */
type Look = 'night' | 'day' | Exclude<View, 'beauty'>;

/**
 * A look's own scene, so cells drawn different ways don't swap fog, lights
 * or materials every frame.
 */
interface Stage {
  readonly scene: Scene;
  readonly lit: boolean;
  /**
   * Post-processing for each row: a scene pass draws once a frame, so
   * cells sharing the scene each need their own. Each cell's bloom stays
   * inside it.
   */
  readonly pipelines: RenderPipeline[];
}

const stages = new Map<Look, Stage>();

function lookOf(view: View, day: boolean): Look {
  if (view !== 'beauty') {
    return view;
  }
  return day ? 'day' : 'night';
}

function stageFor(look: Look): Stage {
  const found = stages.get(look);
  if (found !== undefined) {
    return found;
  }
  const lit = look === 'night' || look === 'day';
  const scene = new Scene();
  const ground = toObject3D(look === 'day' ? dayGround : nightGround, materials);
  scene.add(ground);
  if (look === 'night') {
    scene.add(...nightLights());
    scene.fog = new Fog(FOG, 60, 900);
    scene.background = new Color(BACKGROUND);
  } else if (look === 'day') {
    scene.add(...dayLights());
    scene.fog = new Fog(DAY_SKY, 150, 2000);
    scene.background = new Color(DAY_SKY);
  } else {
    applyView(ground, look);
    scene.background = new Color(0x000000);
  }
  const stage = { scene, lit, pipelines: [] };
  stages.set(look, stage);
  return stage;
}

function pipelineFor(stage: Stage, row: number): RenderPipeline {
  const found = stage.pipelines[row];
  if (found !== undefined) {
    return found;
  }
  const pipeline = new RenderPipeline(renderer);
  const color = pass(stage.scene, camera).getTextureNode();
  // TSL's typings build nodes as intersections, which this rule can't follow.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  pipeline.outputNode = stage.lit ? color.add(bloom(color, 0.6, 0.4, 0.9)) : color;
  stage.pipelines[row] = pipeline;
  return pipeline;
}

// --- Cells: one detail level in one look, each on its own canvas ---

interface Cell {
  readonly stage: Stage;
  readonly pipeline: RenderPipeline;
  readonly look: Look;
  readonly detail: string | undefined;
  /** The asset, with its own lights when the look is lit. */
  readonly root: Group;
  readonly target: CanvasTarget;
  readonly triangles: number;
}

/** A grid cell's canvas and caption, kept from one asset to the next. */
interface Slot {
  readonly box: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  readonly caption: HTMLDivElement;
  readonly target: CanvasTarget;
}

let cells: Cell[] = [];
let columns = 1;
const slots: Slot[] = [];

function slot(index: number): Slot {
  const found = slots[index];
  if (found !== undefined) {
    return found;
  }
  const box = document.createElement('div');
  box.className = 'cell';
  const cellCanvas = document.createElement('canvas');
  const caption = document.createElement('div');
  caption.className = 'caption';
  box.append(cellCanvas, caption);
  gridElement.append(box);
  const made = { box, canvas: cellCanvas, caption, target: new CanvasTarget(cellCanvas) };
  slots[index] = made;
  return made;
}

/** Sizes the canvases to the window and the camera to a cell. */
function layout(): void {
  const grid = cells.length > 0 && cells[0]?.target !== mainTarget;
  canvas.hidden = grid;
  gridElement.hidden = !grid;
  let width = window.innerWidth;
  let height = window.innerHeight;
  if (grid) {
    const rows = Math.ceil(cells.length / columns);
    const gap = 4;
    const top = info.hidden === true ? gap : 56;
    width = Math.max(1, Math.floor((window.innerWidth - gap * (columns + 1)) / columns));
    height = Math.max(1, Math.floor((window.innerHeight - top - gap * rows) / rows));
    gridElement.style.paddingTop = `${String(top)}px`;
    gridElement.style.gridTemplateColumns = `repeat(${String(columns)}, ${String(width)}px)`;
  }
  const targets = grid ? cells.map((cell) => cell.target) : [mainTarget];
  for (const target of targets) {
    renderer.setCanvasTarget(target);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(width, height, grid);
  }
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function renderCells(): void {
  for (const cell of cells) {
    for (const other of cells) {
      if (other.stage === cell.stage) {
        other.root.visible = other === cell;
      }
    }
    renderer.setCanvasTarget(cell.target);
    renderer.toneMapping = cell.stage.lit ? ACESFilmicToneMapping : NoToneMapping;
    cell.pipeline.render();
  }
}

// --- Showing an asset ---

/** The fitted distance of the last framing, so a zoom can be carried to the next asset. */
let fitted = 1;
/** The last asset's bounds, to tell whether the next one is about the same size. */
let lastRadius = 0;

/**
 * Points the camera at the asset. With `hold`, an asset about the size of
 * the last one (another seed or detail level) keeps the camera exactly
 * where it is, so the two compare like for like.
 */
function frameCamera(
  sphere: Sphere,
  yawDeg: number,
  pitchDeg: number,
  at?: number,
  zoom = 1,
  hold = false,
): void {
  const fov = (camera.fov * Math.PI) / 180;
  const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * camera.aspect));
  const ratio = sphere.radius / Math.max(lastRadius, 1e-6);
  lastRadius = sphere.radius;
  if (hold && controls !== undefined && ratio > 0.8 && ratio < 1.25) {
    const distance = camera.position.distanceTo(controls.target);
    camera.near = Math.max(0.05, distance - sphere.radius * 2);
    camera.far = distance + sphere.radius * 4 + 200;
    camera.updateProjectionMatrix();
    near.value = distance - sphere.radius;
    far.value = distance + sphere.radius;
    return;
  }
  fitted = (sphere.radius / Math.sin(fit / 2)) * 1.02;
  const distance = at ?? fitted * zoom;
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
}

function dispose(root: Group): void {
  root.traverse((object) => {
    if (object instanceof Mesh) {
      (object.geometry as BufferGeometry).dispose();
    }
  });
  root.removeFromParent();
}

async function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

/** The asked-for detail level if the generator has it, else the one the city draws. */
function detailFor(generator: AssetGenerator, asked: string | undefined): string | undefined {
  return asked !== undefined && generator.details?.includes(asked) === true
    ? asked
    : generator.detail;
}

let lastRequest: ShowRequest | undefined;

async function show(request: ShowRequest, hold = false): Promise<ShowResult> {
  const generator = findGenerator(request.asset);
  if (generator === undefined) {
    throw new Error(
      `Unknown asset "${request.asset}" (known: ${GENERATORS.map((g) => g.name).join(', ')})`,
    );
  }
  const view = request.view ?? 'beauty';
  const day = request.day === true;
  if (!(VIEWS as readonly string[]).includes(view)) {
    throw new Error(`Unknown view "${view}" (known: ${VIEWS.join(', ')})`);
  }
  const grid = request.grid === true;
  const variant =
    request.variant !== undefined && generator.variants?.includes(request.variant) === true
      ? request.variant
      : undefined;
  const detail = detailFor(generator, request.detail);
  const details = grid ? detailsOf(generator) : [detail];
  const looks: Look[] = grid
    ? ['night', 'day', ...(view === 'beauty' ? [] : [view])]
    : [lookOf(view, day)];

  let generateMs = 0;
  const builds = details.map((level) => {
    const started = performance.now();
    const build = generator.generate(request.seed, {
      ...(variant === undefined ? {} : { variant }),
      ...(level === undefined ? {} : { detail: level }),
    });
    if (level === detail) {
      generateMs = Math.round((performance.now() - started) * 10) / 10;
    }
    return build;
  });

  for (const cell of cells) {
    dispose(cell.root);
  }
  cells = [];
  columns = looks.length;
  details.forEach((level, row) => {
    const build = builds[row];
    if (build === undefined) {
      return;
    }
    looks.forEach((look, column) => {
      const stage = stageFor(look);
      // Asset and lights side by side: each is turned from asset space on its own.
      const root = new Group();
      const asset = toObject3D(build, materials);
      applyView(asset, look === 'night' || look === 'day' ? 'beauty' : look);
      root.add(asset);
      if (stage.lit) {
        root.add(
          toObject3D({ parts: new Map(), lights: build.lights }, materials, { lights: true }),
        );
      }
      stage.scene.add(root);
      const target = grid ? slot(row * looks.length + column).target : mainTarget;
      cells.push({
        stage,
        pipeline: pipelineFor(stage, row),
        look,
        detail: level,
        root,
        target,
        triangles: triangleCount(build),
      });
    });
  });
  slots.forEach((s, index) => {
    const cell = grid ? cells[index] : undefined;
    s.box.hidden = cell === undefined;
    if (cell !== undefined) {
      const level = cell.detail === undefined ? '' : `${cell.detail} · `;
      s.caption.textContent = `${level}${cell.look} · ${cell.triangles.toLocaleString('en')} tris`;
    }
  });
  layout();

  // Framed on the first column: every detail level, so none is cut off.
  const box = new Box3();
  for (const cell of cells.filter((_, index) => index % columns === 0)) {
    box.expandByObject(cell.root);
  }
  frameCamera(
    box.getBoundingSphere(new Sphere()),
    generator.front + (request.yaw ?? 0),
    request.pitch ?? 25,
    request.distance,
    request.zoom,
    hold,
  );

  for (const look of new Set(looks)) {
    await renderer.compileAsync(stageFor(look).scene, camera);
  }
  renderCells();
  await nextFrame();
  await nextFrame();
  lastRequest = request;

  const main = builds[details.indexOf(detail)] ?? builds[0];
  if (main === undefined) {
    throw new Error(`"${generator.name}" built nothing`);
  }
  const result: ShowResult = {
    asset: generator.name,
    seed: request.seed,
    view,
    day,
    ...(variant === undefined ? {} : { variant }),
    ...(detail === undefined ? {} : { detail }),
    triangles: triangleCount(main),
    lights: main.lights.length,
    size: sizeOf(main),
    generateMs,
    summary: summariseBuild(main),
    cells: cells.map((cell) => ({
      ...(cell.detail === undefined ? {} : { detail: cell.detail }),
      look: cell.look,
      triangles: cell.triangles,
    })),
  };
  const name = [result.asset, variant, grid ? undefined : detail].filter((p) => p !== undefined);
  const how = grid ? `grid · ${looks.join(', ')}` : `${view}${day ? ' · day' : ''}`;
  const keys = [
    '1-6 view',
    '[ ] seed',
    ', . asset',
    ...(grid ? [] : ['d day']),
    ...(generator.variants === undefined ? [] : ['t type']),
    ...(generator.details === undefined || grid ? [] : ['l detail']),
    'g grid',
    'r spin',
  ];
  info.textContent = [
    `${name.join(' ')} #${String(result.seed)} · ${how} · ${backendName()}`,
    grid
      ? `${String(details.length)} detail level${details.length === 1 ? '' : 's'} × ${String(looks.length)} looks · ${result.size.join(' × ')} m`
      : `${result.triangles.toLocaleString('en')} tris · ${String(result.lights)} lights · ${result.size.join(' × ')} m`,
    `keys: ${keys.join(' · ')}`,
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
    const grid = params.get('grid') === '1';
    const view = (params.get('view') ?? (grid ? 'wireframe' : 'beauty')) as View;
    await show({
      asset: asset ?? 'tenement',
      seed: Number(params.get('seed') ?? '1'),
      view,
      yaw: Number(params.get('yaw') ?? '0'),
      pitch: Number(params.get('pitch') ?? '25'),
      day: params.get('day') === '1',
      grid,
      ...(params.get('type') === null ? {} : { variant: params.get('type') ?? '' }),
      ...(params.get('detail') === null ? {} : { detail: params.get('detail') ?? '' }),
    });
  }
  document.documentElement.dataset['ready'] = 'true';
  if (controls !== undefined) {
    controls.autoRotate = params.get('spin') === '1';
    const loop = (): void => {
      controls.update();
      renderCells();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.addEventListener('resize', layout);
    window.addEventListener('keydown', (event) => {
      onKey(event.key);
    });
  }
}

/** The next of `values` after `at` (`undefined` counting as one more), `back` for the one before. */
function cycle(
  values: readonly string[],
  at: string | undefined,
  back: boolean,
  withNone: boolean,
): string | undefined {
  const all: (string | undefined)[] = withNone ? [undefined, ...values] : [...values];
  const index = Math.max(0, all.indexOf(at));
  return all[(index + (back ? all.length - 1 : 1)) % all.length];
}

function onKey(key: string): void {
  const request = lastRequest;
  if (request === undefined) {
    return;
  }
  const generator = findGenerator(request.asset);
  const viewIndex = Number(key) - 1;
  const assetIndex = GENERATORS.findIndex((g) => g.name === request.asset);
  let next: ShowRequest | undefined;
  if (viewIndex >= 0 && viewIndex < VIEWS.length) {
    next = { ...request, view: VIEWS[viewIndex] ?? 'beauty' };
  } else if (key === ']' || key === '[') {
    next = { ...request, seed: Math.max(0, request.seed + (key === ']' ? 1 : -1)) };
  } else if ((key === 't' || key === 'T') && generator?.variants !== undefined) {
    // Through the variants and back to the seed's pick; T goes backwards.
    const variant = cycle(generator.variants, request.variant, key === 'T', true);
    const { variant: _, ...rest } = request;
    next = variant === undefined ? rest : { ...rest, variant };
  } else if ((key === 'l' || key === 'L') && generator?.details !== undefined) {
    const at = detailFor(generator, request.detail);
    next = { ...request, detail: cycle(generator.details, at, key === 'L', false) ?? '' };
  } else if (key === 'g') {
    // Into the grid with a debug column; beauty alone would repeat the night column.
    const grid = request.grid !== true;
    const view = grid && (request.view ?? 'beauty') === 'beauty' ? 'wireframe' : request.view;
    next = { ...request, grid, ...(view === undefined ? {} : { view }) };
    if (!grid) {
      next = { ...next, view: 'beauty' };
    }
  } else if (key === 'r' && controls !== undefined) {
    controls.autoRotate = !controls.autoRotate;
  } else if (key === 'd') {
    next = { ...request, day: request.day !== true };
  } else if (key === '.' || key === ',') {
    const step = key === '.' ? 1 : GENERATORS.length - 1;
    next = { ...request, asset: GENERATORS[(assetIndex + step) % GENERATORS.length]?.name ?? '' };
  }
  if (next !== undefined) {
    void show({ ...next, ...orbitAngles(next.asset) }, true).catch(reportError);
  }
}

/**
 * Where the mouse left the camera, as the next request's yaw, pitch and
 * zoom, so switching asset, seed, view or day keeps the same angle. Yaw
 * is kept in the world, not against each asset's front view.
 */
function orbitAngles(to: string): { yaw: number; pitch: number; zoom: number } {
  const target = controls?.target;
  const offset = camera.position.clone().sub(target ?? camera.position);
  const length = offset.length();
  // Three space (x, y, z) is asset space (x, z, -y).
  const ax = offset.x;
  const ay = -offset.z;
  const az = offset.y;
  const deg = 180 / Math.PI;
  const yaw = Math.atan2(ax, -ay) * deg - (findGenerator(to)?.front ?? 0);
  return {
    yaw,
    pitch: length > 0 ? Math.asin(az / length) * deg : 25,
    zoom: length > 0 ? length / fitted : 1,
  };
}

function reportError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  document.documentElement.dataset['error'] = message;
  info.hidden = false;
  info.textContent = message;
}

start().catch(reportError);
