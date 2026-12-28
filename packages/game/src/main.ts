import './style.css';
import {
  formatClock,
  nextTickAtTimeOfDay,
  parseTimeOfDay,
  STREET_KIND_NAMES,
  StreetIndex,
} from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { AgentStats, CityOverlayName } from '@neon-transit/render-3d';
import { CITY_OVERLAYS } from '@neon-transit/render-3d';
import type { MapOverlay, MapView } from '@neon-transit/render-map';
import { createMapView, MAP_OVERLAYS } from '@neon-transit/render-map';
import type { CityPoint } from './city/view.ts';
import { CityView, ground } from './city/view.ts';
import type { CallName, Calls, FromWorker, OutputMessage, ToWorker } from './protocol.ts';

/** The map from above, or the city in 3D. Both draw the same simulation. */
type Mode = 'map' | 'city';
const MODES: readonly Mode[] = ['map', 'city'];

/** The loaded city, for captions and scripts. */
interface CitySummary {
  readonly seed: number;
  readonly generator: number;
  readonly nodes: number;
  readonly edges: number;
  readonly blocks: number;
  readonly lots: number;
  readonly districts: readonly string[];
  /** Milliseconds generateCity took in the worker; null for a city from a save. */
  readonly generateMs: number | null;
}

/** What scripts (and people in the console) can read off the page. */
interface NeonTransitApi {
  readonly tick: number;
  readonly clock: string;
  /** Who's out: walking, driving, and of the drivers, held at a full street. */
  readonly moving: { walking: number; driving: number; stuck: number };
  readonly backend: string;
  /** Null until a city is loaded. */
  readonly city: CitySummary | null;
  readonly mode: Mode;
  /** Switches view; the first switch to the city builds it, which takes a few seconds. */
  setMode(mode: Mode): Promise<void>;
  /** 3D only: points the camera from `eye` at `target`, city space, and draws. */
  look(eye: CityPoint, target: CityPoint): Promise<void>;
  /** What's under a point of the screen (CSS pixels) in the current view. */
  pick(px: number, py: number): CursorHit | undefined;
  /** Moving agents the 3D view drew last frame; null before it's built. */
  readonly agents: AgentStats | null;
  hash(): Promise<string>;
}

/** A point on the ground, and the street it snaps to if one is close. */
interface CursorHit {
  readonly x: number;
  readonly y: number;
  readonly z: number | null;
  readonly street: { edge: number; t: number; x: number; y: number } | null;
}

declare global {
  interface Window {
    neonTransit: NeonTransitApi;
  }
}

const SPEEDS = [0, 1, 2, 4];
/** How close, metres, the cursor has to be for a street to count as under it. */
const SNAP_RADIUS = 15;
/** Movement, CSS pixels, that turns a click into a drag. */
const CLICK_SLOP = 4;

function element<T extends Element>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`Expected ${type.name} at ${selector}`);
  }
  return found;
}

const canvas = element('#map', HTMLCanvasElement);
const canvas3d = element('#city', HTMLCanvasElement);
const cursorText = element('#cursor', HTMLDivElement);
const hud = element('#hud', HTMLDivElement);
const clockText = element('#clock', HTMLDivElement);
const peopleText = element('#people', HTMLDivElement);
const overlayButtons = [...document.querySelectorAll<HTMLButtonElement>('#overlays button')];
const errorBox = element('#error', HTMLDivElement);
const saveButton = element('#save', HTMLButtonElement);
const loadButton = element('#load', HTMLButtonElement);
const loadFile = element('#load-file', HTMLInputElement);
const speedButtons = [...document.querySelectorAll<HTMLButtonElement>('#speeds button')];
const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('#modes button')];

// --- Worker calls ---

const worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (e: Error) => void }
>();
let nextId = 1;

async function call<K extends CallName>(
  type: K,
  args: Calls[K]['args'],
): Promise<Calls[K]['result']> {
  const id = nextId++;
  const message = { ...args, type, id } as ToWorker;
  return new Promise((resolve, reject) => {
    // The worker replies with the result type for this call name.
    waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
    worker.postMessage(message);
  });
}

function send(message: ToWorker): void {
  worker.postMessage(message);
}

// --- State and drawing ---

let view: MapView | undefined;
let city3d: CityView | undefined;
/** The city the 3D view was built for; it's rebuilt when this changes. */
let city3dFor: City | undefined;
let currentCity: City | undefined;
let streets: StreetIndex | undefined;
let mode: Mode = 'map';
let tick = 0;
let moving = { walking: 0, driving: 0, stuck: 0 };
let speed = 1;
/**
 * The overlay button picked, if any; clicking it again turns it off. Off,
 * the map shows land use (its normal look) and the 3D city its own lights.
 */
let overlay: MapOverlay | undefined;
let focus: UrlOptions['focus'];
let citySummary: CitySummary | null = null;
let dirty = false;
/** Kept so a view made after the output arrived (on load) can show it. */
let lastOutput: OutputMessage | undefined;

window.neonTransit = {
  get tick() {
    return tick;
  },
  get clock() {
    return formatClock(tick);
  },
  get moving() {
    return moving;
  },
  get backend() {
    return view?.backend ?? 'none';
  },
  get city() {
    return citySummary;
  },
  get mode() {
    return mode;
  },
  setMode,
  look: async (eye, target) => {
    if (city3d === undefined || mode !== 'city') {
      throw new Error('look() needs the city view: setMode("city") first');
    }
    city3d.look(eye, target);
    city3d.frame(performance.now(), 0);
    await nextFrame();
    city3d.frame(performance.now(), 0);
    await nextFrame();
  },
  pick,
  get agents() {
    return city3d?.agents?.stats ?? null;
  },
  hash: async () => call('hash', {}),
};

worker.onmessage = (event: MessageEvent<FromWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'output':
      lastOutput = message;
      tick = message.tick;
      moving = {
        walking: message.counts.walking,
        driving: message.counts.driving,
        stuck: message.counts.stuck,
      };
      view?.setSim(message);
      if (city3dFor === currentCity) {
        city3d?.setSim(message);
      }
      showAgents(message);
      clockText.textContent = formatClock(tick);
      peopleText.textContent = `${String(moving.walking)} walking · ${String(moving.driving)} driving · ${String(moving.stuck)} stuck`;
      dirty = true;
      return;
    case 'result':
      waiting.get(message.id)?.resolve(message.value);
      waiting.delete(message.id);
      return;
    case 'failed':
      waiting.get(message.id)?.reject(new Error(message.message));
      waiting.delete(message.id);
      return;
  }
};

worker.onerror = (event) => {
  showError(`Simulation worker failed: ${event.message}`);
};

/** Hands the sim's moving things to the 3D view. */
function showAgents(output: OutputMessage): void {
  const agents = city3d?.agents;
  if (agents === undefined || city3dFor !== currentCity) {
    return;
  }
  agents.setFrame(
    {
      count: output.agentCount,
      x: output.agentX,
      y: output.agentY,
      kind: output.agentKind,
      id: output.agentId,
      z: output.agentZ,
      heading: output.agentHeading,
    },
    performance.now(),
  );
}

let lastFrame = performance.now();

function frame(now: number): void {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (mode === 'city') {
    city3d?.frame(performance.now(), dt);
  } else if (dirty && view !== undefined) {
    view.render();
    dirty = false;
  }
  requestAnimationFrame(frame);
}

async function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

function resize(): void {
  view?.resize(window.innerWidth, window.innerHeight);
  city3d?.resize(window.innerWidth, window.innerHeight);
  dirty = true;
}

/**
 * Where the 3D camera starts: looking north-ish at what the map has in the
 * middle of the screen, from far enough out to see about as much.
 */
function poseFromMap(city: City): { eye: CityPoint; target: CityPoint } {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const centre = view?.screenToWorld(w / 2, h / 2) ?? { x: city.size / 2, y: city.size / 2 };
  const left = view?.screenToWorld(0, h / 2) ?? { x: 0, y: 0 };
  const span = Math.min(Math.max(2 * Math.abs(centre.x - left.x), 150), city.size);
  const g = ground(city, centre.x, centre.y);
  return {
    eye: [centre.x - span * 0.25, centre.y - span * 0.6, g + span * 0.6],
    target: [centre.x, centre.y, g],
  };
}

async function setMode(next: Mode): Promise<void> {
  if (!MODES.includes(next)) {
    throw new Error(`Unknown mode "${next}" (known: ${MODES.join(', ')})`);
  }
  if (next === 'city' && currentCity !== undefined && city3dFor !== currentCity) {
    if (city3d === undefined) {
      city3d = new CityView(canvas3d, { leftRotates: false });
      await city3d.init();
    }
    city3d.setOverlay(cityOverlay(overlay));
    city3d.setCity(currentCity);
    city3dFor = currentCity;
    if (lastOutput !== undefined) {
      city3d.setSim(lastOutput);
    }
    city3d.resize(window.innerWidth, window.innerHeight);
    const pose = poseFromMap(currentCity);
    city3d.look(pose.eye, pose.target);
    await city3d.renderer.compileAsync(city3d.scene, city3d.camera);
    if (lastOutput !== undefined) {
      showAgents(lastOutput);
    }
  }
  mode = next;
  canvas.hidden = mode !== 'map';
  canvas3d.hidden = mode !== 'city';
  if (city3d !== undefined) {
    city3d.controls.enabled = mode === 'city';
  }
  for (const button of modeButtons) {
    button.classList.toggle('active', button.dataset['mode'] === mode);
  }
  dirty = true;
  if (mode === 'city') {
    city3d?.frame(performance.now(), 0);
  }
}

function pick(px: number, py: number): CursorHit | undefined {
  let point: { x: number; y: number; z: number | null } | undefined;
  if (mode === 'city') {
    const hit = city3d?.pick(px, py);
    point = hit === undefined ? undefined : { x: hit[0], y: hit[1], z: hit[2] };
  } else if (view !== undefined) {
    point = { ...view.screenToWorld(px, py), z: null };
  }
  if (point === undefined) {
    return undefined;
  }
  const near = streets?.nearest(point.x, point.y, SNAP_RADIUS);
  return {
    ...point,
    street: near === undefined ? null : { edge: near.edge, t: near.t, x: near.x, y: near.y },
  };
}

function showCursor(hit: CursorHit | undefined): void {
  if (hit === undefined) {
    cursorText.textContent = '--';
    return;
  }
  const at = `${hit.x.toFixed(0)}, ${hit.y.toFixed(0)} m`;
  const kind = hit.street === null ? undefined : currentCity?.edges.kind[hit.street.edge];
  cursorText.textContent =
    hit.street === null || kind === undefined
      ? at
      : `${at} · ${STREET_KIND_NAMES[kind] ?? 'street'} ${String(hit.street.edge)}`;
}

function setSpeed(value: number): void {
  speed = value;
  send({ type: 'setSpeed', speed });
  for (const button of speedButtons) {
    button.classList.toggle('active', Number(button.dataset['speed']) === speed);
  }
}

function setOverlay(value: MapOverlay | undefined): void {
  overlay = value;
  view?.setOverlay(overlay ?? 'landuse');
  city3d?.setOverlay(cityOverlay(overlay));
  for (const button of overlayButtons) {
    button.classList.toggle('active', button.dataset['overlay'] === overlay);
  }
  dirty = true;
}

function showError(message: string): void {
  document.documentElement.dataset['error'] = message;
  errorBox.textContent = message;
  errorBox.hidden = false;
}

/** Builds a map view for the worker's new city. */
function show(city: City, generateMs: number | null): void {
  citySummary = {
    seed: city.seed,
    generator: city.generator,
    nodes: city.nodes.x.length,
    edges: city.edges.from.length,
    blocks: city.blocks.kind.length,
    lots: city.lots.block.length,
    districts: [...city.districts.name],
    generateMs: generateMs === null ? null : Math.round(generateMs),
  };
  currentCity = city;
  streets = new StreetIndex(city);
  view?.dispose();
  view = createMapView(canvas, city);
  view.setOverlay(overlay ?? 'landuse');
  view.setFocus(focus);
  if (lastOutput !== undefined) {
    view.setSim(lastOutput);
  }
  resize();
  if (mode === 'city') {
    void setMode('city').catch(reportError);
  }
}

/** Loads save text into the worker and shows its city. */
async function load(text: string): Promise<number> {
  const loaded = await call('load', { text });
  show(loaded.city, null);
  return loaded.tick;
}

/** Generates the seed's city in the worker and shows it. */
async function generate(seed: number): Promise<number> {
  const generated = await call('generate', { seed });
  show(generated.city, generated.generateMs);
  return generated.tick;
}

// --- Start-up from the URL ---

interface UrlOptions {
  /** A save name, or a seed to generate when there's no save. */
  source: { save: string } | { seed: number };
  target: (saveTick: number) => number;
  speed: number;
  overlay: MapOverlay | undefined;
  /** Centre and span in metres; undefined shows the whole city. */
  focus: { x: number; y: number; span: number } | undefined;
  mode: Mode;
}

/** The map's overlays the 3D city has too; the rest (districts, plain) show its own look. */
function cityOverlay(value: MapOverlay | undefined): CityOverlayName {
  return (CITY_OVERLAYS as readonly string[]).includes(value ?? '')
    ? (value as CityOverlayName)
    : 'none';
}

function isOverlay(value: string): value is MapOverlay {
  return (MAP_OVERLAYS as readonly string[]).includes(value);
}

function urlOptions(): UrlOptions {
  const params = new URLSearchParams(window.location.search);
  const tickParam = params.get('tick');
  const timeParam = params.get('time');
  const speedParam = params.get('speed') ?? '1';
  const speedValue = Number(speedParam);
  if (!SPEEDS.includes(speedValue)) {
    throw new Error(`speed=${speedParam} must be one of ${SPEEDS.join(', ')}`);
  }
  let target = (saveTick: number): number => saveTick;
  if (tickParam !== null) {
    const absolute = Number(tickParam);
    if (!Number.isInteger(absolute) || absolute < 0) {
      throw new Error(`tick=${tickParam} must be a whole number`);
    }
    target = () => absolute;
  } else if (timeParam !== null) {
    const timeOfDay = parseTimeOfDay(timeParam);
    if (timeOfDay === undefined) {
      throw new Error(`time=${timeParam} must be HH:MM`);
    }
    target = (saveTick) => nextTickAtTimeOfDay(saveTick, timeOfDay);
  }
  const overlayParam = params.get('overlay') ?? undefined;
  if (overlayParam !== undefined && !isOverlay(overlayParam)) {
    throw new Error(`overlay=${overlayParam} must be one of ${MAP_OVERLAYS.join(', ')}`);
  }
  const saveParam = params.get('save');
  const seedParam = params.get('seed');
  let source: UrlOptions['source'] = { save: saveParam ?? 'demo.json' };
  if (saveParam === null && seedParam !== null) {
    const seed = Number(seedParam);
    if (!/^\d+$/.test(seedParam) || seed > 0xffffffff) {
      throw new Error(`seed=${seedParam} must be a whole number below 2^32`);
    }
    source = { seed };
  }
  const viewParam = params.get('view');
  let focus: UrlOptions['focus'];
  if (viewParam !== null) {
    const [x, y, span] = viewParam.split(',').map(Number);
    if (
      x === undefined ||
      y === undefined ||
      span === undefined ||
      ![x, y, span].every(Number.isFinite) ||
      span <= 0
    ) {
      throw new Error(`view=${viewParam} must be x,y,span in metres`);
    }
    focus = { x, y, span };
  }
  const modeParam = params.get('mode') ?? 'map';
  if (!(MODES as readonly string[]).includes(modeParam)) {
    throw new Error(`mode=${modeParam} must be one of ${MODES.join(', ')}`);
  }
  return {
    source,
    target,
    speed: speedValue,
    overlay: overlayParam,
    focus,
    mode: modeParam as Mode,
  };
}

async function start(): Promise<void> {
  hud.hidden = new URLSearchParams(window.location.search).get('hud') === '0';
  const options = urlOptions();
  setOverlay(options.overlay);
  focus = options.focus;
  let saveTick: number;
  if ('seed' in options.source) {
    saveTick = await generate(options.source.seed);
  } else {
    const { save } = options.source;
    const response = await fetch(`/saves/${encodeURIComponent(save)}`);
    if (!response.ok) {
      throw new Error(`Couldn't load save ${save}: HTTP ${String(response.status)}`);
    }
    saveTick = await load(await response.text());
  }
  const target = options.target(saveTick);
  if (target < saveTick) {
    throw new Error(`tick=${String(target)} is before the save's tick ${String(saveTick)}`);
  }
  await call('advanceTo', { tick: target });
  // The output for `target` arrived before the reply; draw it, then let it reach the screen.
  view?.render();
  dirty = false;
  if (options.mode === 'city') {
    await setMode('city');
  }
  await nextFrame();
  document.documentElement.dataset['ready'] = 'true';
  setSpeed(options.speed);
}

// --- Input ---

/** Click closes the street under the cursor to cars; shift-click opens it again. */
function closeStreetAt(target: HTMLCanvasElement, event: MouseEvent): void {
  const rect = target.getBoundingClientRect();
  const hit = pick(event.clientX - rect.left, event.clientY - rect.top);
  if (hit !== undefined) {
    // The snapped point, so the sim picks the street the HUD shows.
    const { x, y } = hit.street ?? hit;
    send({ type: 'command', command: { type: 'closeStreet', x, y, closed: !event.shiftKey } });
  }
}

function hover(target: HTMLCanvasElement, event: MouseEvent): void {
  const rect = target.getBoundingClientRect();
  showCursor(pick(event.clientX - rect.left, event.clientY - rect.top));
}

canvas.addEventListener('click', (event) => {
  closeStreetAt(canvas, event);
});
canvas.addEventListener('pointermove', (event) => {
  hover(canvas, event);
});

// In 3D, left click is the tools'; a left press that moves is ignored, so a
// slip of the hand doesn't close a street.
let press: { x: number; y: number } | undefined;
canvas3d.addEventListener('pointerdown', (event) => {
  press = event.button === 0 ? { x: event.clientX, y: event.clientY } : undefined;
});
canvas3d.addEventListener('pointerup', (event) => {
  if (
    event.button === 0 &&
    press !== undefined &&
    Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP
  ) {
    closeStreetAt(canvas3d, event);
  }
  press = undefined;
});
canvas3d.addEventListener('pointermove', (event) => {
  hover(canvas3d, event);
});

for (const button of modeButtons) {
  button.addEventListener('click', () => {
    setMode(button.dataset['mode'] as Mode).catch(reportError);
  });
}

window.addEventListener('keydown', (event) => {
  if (event.code === 'KeyV' && !event.repeat && !event.metaKey && !event.ctrlKey) {
    setMode(mode === 'map' ? 'city' : 'map').catch(reportError);
  }
});

for (const button of overlayButtons) {
  button.addEventListener('click', () => {
    const value = button.dataset['overlay'] ?? '';
    if (isOverlay(value)) {
      setOverlay(overlay === value ? undefined : value);
    }
  });
}

for (const button of speedButtons) {
  button.addEventListener('click', () => {
    setSpeed(Number(button.dataset['speed']));
  });
}

saveButton.addEventListener('click', () => {
  void call('save', {}).then((text) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = `neon-transit-tick-${String(tick)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  }, reportError);
});

loadButton.addEventListener('click', () => {
  loadFile.click();
});

loadFile.addEventListener('change', () => {
  const file = loadFile.files?.[0];
  loadFile.value = '';
  if (file === undefined) {
    return;
  }
  void file
    .text()
    .then(load)
    .then(() => {
      errorBox.hidden = true;
      delete document.documentElement.dataset['error'];
      setSpeed(speed);
    }, reportError);
});

function reportError(error: unknown): void {
  showError(error instanceof Error ? error.message : String(error));
}

window.addEventListener('resize', resize);
requestAnimationFrame(frame);
start().catch(reportError);
