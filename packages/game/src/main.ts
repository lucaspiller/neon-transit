import './style.css';
import { formatClock, nextTickAtTimeOfDay, parseTimeOfDay } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { MapOverlay, MapView } from '@neon-transit/render-map';
import { createMapView, MAP_OVERLAYS } from '@neon-transit/render-map';
import type { CallName, Calls, FromWorker, OutputMessage, ToWorker } from './protocol.ts';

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
  hash(): Promise<string>;
}

declare global {
  interface Window {
    neonTransit: NeonTransitApi;
  }
}

const SPEEDS = [0, 1, 2, 4];

function element<T extends Element>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`Expected ${type.name} at ${selector}`);
  }
  return found;
}

const canvas = element('#map', HTMLCanvasElement);
const hud = element('#hud', HTMLDivElement);
const clockText = element('#clock', HTMLDivElement);
const peopleText = element('#people', HTMLDivElement);
const overlayButtons = [...document.querySelectorAll<HTMLButtonElement>('#overlays button')];
const errorBox = element('#error', HTMLDivElement);
const saveButton = element('#save', HTMLButtonElement);
const loadButton = element('#load', HTMLButtonElement);
const loadFile = element('#load-file', HTMLInputElement);
const speedButtons = [...document.querySelectorAll<HTMLButtonElement>('#speeds button')];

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
let tick = 0;
let moving = { walking: 0, driving: 0, stuck: 0 };
let speed = 1;
let overlay: MapOverlay = 'landuse';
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

function frame(): void {
  if (dirty && view !== undefined) {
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
  dirty = true;
}

function setSpeed(value: number): void {
  speed = value;
  send({ type: 'setSpeed', speed });
  for (const button of speedButtons) {
    button.classList.toggle('active', Number(button.dataset['speed']) === speed);
  }
}

function setOverlay(value: MapOverlay): void {
  overlay = value;
  view?.setOverlay(overlay);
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
  view?.dispose();
  view = createMapView(canvas, city);
  view.setOverlay(overlay);
  view.setFocus(focus);
  if (lastOutput !== undefined) {
    view.setSim(lastOutput);
  }
  resize();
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
  overlay: MapOverlay;
  /** Centre and span in metres; undefined shows the whole city. */
  focus: { x: number; y: number; span: number } | undefined;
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
  const overlayParam = params.get('overlay') ?? 'landuse';
  if (!isOverlay(overlayParam)) {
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
  return { source, target, speed: speedValue, overlay: overlayParam, focus };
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
  await nextFrame();
  document.documentElement.dataset['ready'] = 'true';
  setSpeed(options.speed);
}

// --- Input ---

canvas.addEventListener('click', (event) => {
  if (view === undefined) {
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const { x, y } = view.screenToWorld(event.clientX - rect.left, event.clientY - rect.top);
  // Click closes the nearest street to cars; shift-click opens it again.
  send({ type: 'command', command: { type: 'closeStreet', x, y, closed: !event.shiftKey } });
});

for (const button of overlayButtons) {
  button.addEventListener('click', () => {
    const value = button.dataset['overlay'] ?? '';
    if (isOverlay(value)) {
      setOverlay(value);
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
