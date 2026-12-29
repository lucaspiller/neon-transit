import './style.css';
import {
  formatClock,
  nextTickAtTimeOfDay,
  parseTimeOfDay,
  STREET_KIND_NAMES,
  StreetIndex,
  stopSide,
} from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { AgentStats, CityOverlayName, StopGhost, TransitDraft } from '@neon-transit/render-3d';
import { CITY_OVERLAYS } from '@neon-transit/render-3d';
import type { MapOverlay, MapView } from '@neon-transit/render-map';
import { createMapView, MAP_OVERLAYS } from '@neon-transit/render-map';
import type { CityPoint } from './city/view.ts';
import { CityView, ground } from './city/view.ts';
import type { CallName, Calls, FromWorker, OutputMessage, ToWorker } from './protocol.ts';
import type { Command, LineView } from '@neon-transit/sim';
import { DraftPlanner } from './draft-route.ts';
import type { ToolName } from './tools.ts';
import { TOOL_NAMES, Tools } from './tools.ts';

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
  /** The bus network: money, stops, lines and buses on each. */
  readonly transit: {
    money: number;
    stops: number;
    lines: {
      id: number;
      stops: number[];
      buses: number;
      fare: number;
      headway: number;
    }[];
    boardings: number;
    riding: number;
    waiting: number;
  };
  readonly tool: ToolName;
  setTool(tool: ToolName): void;
  /** Clicks with the current tool at a screen point (CSS pixels), as a person would. */
  click(px: number, py: number, shift?: boolean): void;
  /** Clicks with the current tool at a map point, metres, snapping to a street as the cursor does. */
  clickWorld(x: number, y: number, shift?: boolean): void;
  /** Presses a key for the tools (Enter, Escape, Backspace). */
  key(key: string): void;
  /** Sends sim commands straight to the worker. */
  command(...commands: Command[]): void;
  /** Runs the sim on by `ticks` and draws. */
  advance(ticks: number): Promise<void>;
  /** Resolves once the worker has handled everything sent so far and the page has drawn it. */
  settle(): Promise<void>;
  /** Map only: centre and span in metres, or the whole city. */
  setView(focus?: { x: number; y: number; span: number }): void;
  /** Moving agents the 3D view drew last frame; null before it's built. */
  readonly agents: AgentStats | null;
  /** Where the buses are, from the latest output, city space. */
  readonly buses: { x: number; y: number; z: number; line: number }[];
  hash(): Promise<string>;
}

/** A point on the ground, and the street it snaps to if one is close. */
interface CursorHit {
  readonly x: number;
  readonly y: number;
  readonly z: number | null;
  readonly street: { edge: number; t: number; x: number; y: number; side: 1 | -1 } | null;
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
const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('#tools button')];
const moneyText = element('#money', HTMLDivElement);
const hintText = element('#hint', HTMLDivElement);
const noticeBox = element('#notices', HTMLDivElement);
const linePanel = element('#line-panel', HTMLDivElement);
const lineSwatch = element('#line-swatch', HTMLSpanElement);
const lineName = element('#line-name', HTMLSpanElement);
const lineRoute = element('#line-route', HTMLDivElement);
const lineBuses = element('#line-buses', HTMLSpanElement);
const lineFare = element('#line-fare', HTMLSpanElement);
const lineTiming = element('#line-timing', HTMLDivElement);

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
/** Plans the line being drawn with the sim's planner; per city. */
let planner: DraftPlanner | undefined;
/** Where the pointer last was, for the draft's pending leg. */
let lastHover: CursorHit | undefined;
const tools = new Tools();

const TOOL_HINTS: Readonly<Record<ToolName, string>> = {
  select: 'Click a line or stop to see it · V switches map and city',
  stop: 'Click a street to put a stop on it (300) · shift-click a stop to remove it',
  line: 'Click stops in order · Enter or the last again to finish; buses come back round · Esc drops it',
  close: 'Click a street to close it to cars, shift-click to open it',
};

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
  get transit() {
    const o = lastOutput;
    return {
      money: o?.economy.money ?? 0,
      stops: o?.transit.stops.length ?? 0,
      lines: (o?.transit.lines ?? []).map((l) => ({
        id: l.id,
        stops: [...l.stops],
        buses: l.buses,
        fare: l.fare,
        headway: l.headway,
      })),
      boardings: o?.economy.stats.boardings ?? 0,
      riding: o?.counts.riding ?? 0,
      waiting: o?.counts.waiting ?? 0,
    };
  },
  get tool() {
    return tools.tool;
  },
  setTool,
  click(px, py, shift = false) {
    useTool(px, py, shift);
  },
  clickWorld(x, y, shift = false) {
    sendCommands(tools.click({ x, y, street: snap(x, y) }, shift, pickRadius()));
    showToolState();
  },
  key(key) {
    sendCommands(tools.key(key));
    showToolState();
  },
  command(...commands) {
    sendCommands(commands);
  },
  async advance(ticks) {
    await call('advanceTo', { tick: tick + ticks });
    await window.neonTransit.settle();
  },
  async settle() {
    // Replies come in order, so once this one is back every output before it has arrived.
    await call('hash', {});
    if (mode === 'map') {
      view?.render();
      dirty = false;
    }
    await nextFrame();
  },
  setView(next) {
    focus = next;
    view?.setFocus(next);
    dirty = true;
  },
  get agents() {
    return city3d?.agents?.stats ?? null;
  },
  get buses() {
    const o = lastOutput;
    return Array.from({ length: o?.busCount ?? 0 }, (_, i) => ({
      x: o?.busX[i] ?? 0,
      y: o?.busY[i] ?? 0,
      z: o?.busZ[i] ?? 0,
      line: o?.busLine[i] ?? -1,
    }));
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
      showTransit(message);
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

function sendCommands(commands: readonly Command[]): void {
  for (const command of commands) {
    send({ type: 'command', command });
  }
}

function money(value: number): string {
  return `${value < 0 ? '−' : ''}§${Math.abs(Math.round(value)).toLocaleString('en')}`;
}

function minutes(seconds: number): string {
  return Number.isFinite(seconds) ? `${(seconds / 60).toFixed(1)} min` : '--';
}

/** Money, notices and the selected line's panel; and the tools' view of the network. */
function showTransit(output: OutputMessage): void {
  tools.update(output.transit);
  const { economy } = output;
  moneyText.textContent = `${money(economy.money)}${economy.locked ? ' · credit used up' : ''} · ${String(output.counts.waiting)} waiting · ${String(output.counts.riding)} on buses`;
  moneyText.classList.toggle('debt', economy.money < 0);
  for (const notice of output.notices) {
    const item = document.createElement('div');
    item.textContent = notice;
    noticeBox.append(item);
    setTimeout(() => {
      item.remove();
    }, 5000);
  }
  showToolState();
}

/** The line being drawn, with the route the buses would drive (to the stop under the cursor too). */
function plannedDraft(): TransitDraft | undefined {
  const draft = tools.draft();
  const stops = tools.routeStops(lastHover, pickRadius());
  if (draft === undefined || stops === undefined || planner === undefined) {
    return draft;
  }
  if (lastOutput !== undefined) {
    planner.setClosed(lastOutput.edgeLoad);
  }
  const route = planner.plan(stops.stops, stops.hover);
  return route === undefined ? draft : { ...draft, ...route };
}

function showToolState(): void {
  view?.setDraft(tools.draft());
  view?.setSelection(tools.selection);
  city3d?.setDraft(plannedDraft());
  city3d?.setSelection(tools.selection);
  const line = tools.selectedLine();
  linePanel.hidden = line === undefined;
  if (line !== undefined) {
    const colour = `#${line.colour.toString(16).padStart(6, '0')}`;
    lineSwatch.style.background = colour;
    lineSwatch.style.color = colour;
    lineName.textContent = `Line ${String(line.id + 1)}`;
    lineRoute.textContent = `${String(line.stops.length)} stops · loop`;
    lineBuses.textContent = String(line.buses);
    lineFare.textContent = money(line.fare);
    lineTiming.textContent = `Every ${minutes(line.headway)} · round trip ${minutes(line.roundTrip)}`;
  }
  for (const button of toolButtons) {
    button.classList.toggle('active', button.dataset['tool'] === tools.tool);
  }
  hintText.textContent = TOOL_HINTS[tools.tool];
  dirty = true;
}

function setTool(tool: ToolName): void {
  if (!TOOL_NAMES.includes(tool)) {
    throw new Error(`Unknown tool "${tool}" (known: ${TOOL_NAMES.join(', ')})`);
  }
  tools.setTool(tool);
  showToolState();
}

/** Metres that count as "on" a stop or line under the cursor. */
function pickRadius(): number {
  return mode === 'map' && view !== undefined ? Math.max(view.metresPerPixel * 10, 12) : 20;
}

function useTool(px: number, py: number, shift: boolean): void {
  const hit = pick(px, py);
  if (hit !== undefined) {
    sendCommands(tools.click(hit, shift, pickRadius()));
    showToolState();
  }
}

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
  return { ...point, street: snap(point.x, point.y) };
}

/** The street point under (x, y), and which kerb (x, y) is on: where a stop placed there goes. */
function snap(x: number, y: number): CursorHit['street'] {
  const near = streets?.nearest(x, y, SNAP_RADIUS);
  if (near === undefined || currentCity === undefined) {
    return null;
  }
  return {
    edge: near.edge,
    t: near.t,
    x: near.x,
    y: near.y,
    side: stopSide(currentCity, near.edge, x, y),
  };
}

function showCursor(hit: CursorHit | undefined): void {
  if (hit === undefined) {
    cursorText.textContent = '--';
    return;
  }
  const at = `${hit.x.toFixed(0)}, ${hit.y.toFixed(0)} m`;
  const kind = hit.street === null ? undefined : currentCity?.edges.kind[hit.street.edge];
  const street =
    hit.street === null || kind === undefined
      ? at
      : `${at} · ${STREET_KIND_NAMES[kind] ?? 'street'} ${String(hit.street.edge)}`;
  const node = nearNode(hit.x, hit.y);
  cursorText.textContent =
    node === undefined
      ? street
      : `${street} · ${node.streets > 2 ? 'junction' : 'bend'} ${String(node.id)}`;
}

/** How near a junction or bend node the cursor has to be to name it. */
const NODE_RADIUS = 15;

/** The junction or bend node nearest (x, y) within NODE_RADIUS, with how many streets meet there. */
function nearNode(x: number, y: number): { id: number; streets: number } | undefined {
  const city = currentCity;
  if (city === undefined) {
    return undefined;
  }
  let best = -1;
  let bestDistance = NODE_RADIUS;
  for (let n = 0; n < city.nodes.x.length; n++) {
    const distance = Math.hypot((city.nodes.x[n] ?? 0) - x, (city.nodes.y[n] ?? 0) - y);
    if (distance < bestDistance) {
      best = n;
      bestDistance = distance;
    }
  }
  if (best < 0) {
    return undefined;
  }
  let streets = 0;
  for (let e = 0; e < city.edges.from.length; e++) {
    if (city.edges.from[e] === best || city.edges.to[e] === best) {
      streets++;
    }
  }
  return streets < 2 ? undefined : { id: best, streets };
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
  planner = new DraftPlanner(city);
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

/** A click with the current tool. */
function clickAt(target: HTMLCanvasElement, event: MouseEvent): void {
  const rect = target.getBoundingClientRect();
  useTool(event.clientX - rect.left, event.clientY - rect.top, event.shiftKey);
}

function hover(target: HTMLCanvasElement, event: MouseEvent): void {
  const rect = target.getBoundingClientRect();
  const hit = pick(event.clientX - rect.left, event.clientY - rect.top);
  lastHover = hit;
  showCursor(hit);
  if (mode === 'city') {
    city3d?.setGhost(stopGhost(hit));
    if (tools.tool === 'line') {
      city3d?.setDraft(plannedDraft());
    }
  }
}

/** With the Stop or Line tool over a street: the stop a click would place, on the kerb the cursor is nearer. */
function stopGhost(hit: CursorHit | undefined): StopGhost | undefined {
  const street = hit?.street;
  if (
    hit === undefined ||
    street === null ||
    street === undefined ||
    (tools.tool !== 'stop' && tools.tool !== 'line')
  ) {
    return undefined;
  }
  return { edge: street.edge, t: street.t, x: street.x, y: street.y, side: street.side };
}

canvas.addEventListener('click', (event) => {
  clickAt(canvas, event);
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
    clickAt(canvas3d, event);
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
  if (event.metaKey || event.ctrlKey || event.target instanceof HTMLInputElement) {
    return;
  }
  if (event.code === 'KeyV' && !event.repeat) {
    setMode(mode === 'map' ? 'city' : 'map').catch(reportError);
    return;
  }
  const digit = Number(event.key);
  const tool = TOOL_NAMES[digit - 1];
  if (tool !== undefined) {
    setTool(tool);
    return;
  }
  const commands = tools.key(event.key);
  if (event.key === 'Backspace' || event.key === 'Enter') {
    event.preventDefault();
  }
  sendCommands(commands);
  showToolState();
});

for (const button of toolButtons) {
  button.addEventListener('click', () => {
    setTool(button.dataset['tool'] as ToolName);
  });
}

/** Changes the selected line: buses or fare by a step. */
function lineButton(selector: string, change: (line: LineView) => Command): void {
  element(selector, HTMLButtonElement).addEventListener('click', () => {
    const line = tools.selectedLine();
    if (line !== undefined) {
      sendCommands([change(line)]);
    }
  });
}
lineButton('#buses-down', (l) => ({
  type: 'setLineBuses',
  line: l.id,
  count: Math.max(l.buses - 1, 0),
}));
lineButton('#buses-up', (l) => ({ type: 'setLineBuses', line: l.id, count: l.buses + 1 }));
lineButton('#fare-down', (l) => ({ type: 'setLineFare', line: l.id, fare: l.fare - 0.5 }));
lineButton('#fare-up', (l) => ({ type: 'setLineFare', line: l.id, fare: l.fare + 0.5 }));
lineButton('#line-remove', (l) => ({ type: 'removeLine', line: l.id }));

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
