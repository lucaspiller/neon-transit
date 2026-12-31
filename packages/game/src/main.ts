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
import {
  CITY_OVERLAYS,
  fitLot,
  fitShed,
  lotMiddle,
  startSceneWorkers,
} from '@neon-transit/render-3d';
import type { MapOverlay, MapView } from '@neon-transit/render-map';
import { createMapView, MAP_OVERLAYS } from '@neon-transit/render-map';
import type { CityPoint } from './city/view.ts';
import { CityView, ground } from './city/view.ts';
import { DebugPanel } from './city/debug-panel.ts';
import type { CallName, Calls, FromWorker, OutputMessage, ToWorker } from './protocol.ts';
import type {
  BuildingDetail,
  CitizenDetail,
  Command,
  DepotView,
  TrackPick,
  VehicleMode,
} from '@neon-transit/sim';
import {
  AgentKind,
  depotSite,
  Phase,
  SERVICE_PERIOD_NAMES,
  trackDirection,
  trackPickAt,
} from '@neon-transit/sim';
import { DraftPlanner } from './draft-route.ts';
import type { Rider } from './fleet.ts';
import { fleetIndex, fleetOf, linesOf } from './fleet.ts';
import { ConfirmBox } from './confirm-box.ts';
import type { PanelRef, Selected } from './desk.ts';
import { inSelection, refOf, sameRef } from './desk.ts';
import type { Panel } from './panel.ts';
import { Desk } from './panel.ts';
import type { PanelContext, PanelModel } from './panels.ts';
import { busPanel, confirmFor, depotPanel, linePanel, withoutVisit } from './panels.ts';
import { lotName, personPanel } from './person-panel.ts';
import type { BuildingSite } from './building-panel.ts';
import { buildingPanel, lotAt, lotShape } from './building-panel.ts';
import type { Point, Rect } from './place.ts';
import { rectOf } from './place.ts';
import { installTooltips } from './tooltip.ts';
import type { Periods } from './service.ts';
import { stepBaseHeadway, stepPeriodHeadway, stepProfile, toggleOwnPeriods } from './service.ts';
import type { ToolHit, ToolName, TrackMode } from './tools.ts';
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
  /** The bus network: money, stops, lines and buses on each, depots and the service profile. */
  readonly transit: {
    money: number;
    stops: number;
    lines: {
      id: number;
      stops: number[];
      /** Out on the line or driving to it ("has"). */
      buses: number;
      needs: number;
      depot: number;
      fare: number;
      /** Real seconds between buses with the buses it has. */
      headway: number;
      /** Real seconds it's meant to run at now; 0 with no service. */
      targetHeadway: number;
      condition: number;
    }[];
    depots: {
      id: number;
      lot: number;
      x: number;
      y: number;
      buses: number;
      inDepot: number;
      spares: number;
      lines: number[];
    }[];
    profile: number[];
    /** The service period now: peak, day, evening or night. */
    period: string;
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
  /** 3D only: every finer level of detail the camera wants is built; false before the city is. */
  readonly detailSettled: boolean;
  /** Where the buses are, from the latest output, city space; mode 1 out to its line, 2 on it, 3 back. */
  readonly buses: {
    x: number;
    y: number;
    z: number;
    line: number;
    depot: number;
    mode: number;
    condition: number;
  }[];
  /** People out and about in the latest output (walking, driving, waiting): citizen number and where, city space. */
  readonly people: { id: number; x: number; y: number }[];
  hash(): Promise<string>;
}

/** A point on the ground, and the street it snaps to if one is close. */
interface CursorHit {
  readonly x: number;
  readonly y: number;
  readonly z: number | null;
  readonly street: { edge: number; t: number; x: number; y: number; side: 1 | -1 } | null;
  /** The Track tool's: the track lane under the point. */
  readonly track?: TrackPick | null;
}

declare global {
  interface Window {
    neonTransit: NeonTransitApi;
  }
}

const SPEEDS = [0, 1, 2, 4];
/** Slow motion, from the URL only (the movement viewer uses it). */
const SLOW_SPEEDS = [0.25, 0.5];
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
/** With junction numbers on (debug panel), the street and junction under the mouse, next to it. */
const cursorTag = document.createElement('div');
cursorTag.id = 'cursor-tag';
cursorTag.hidden = true;
document.body.append(cursorTag);
const hud = element('#hud', HTMLDivElement);
const clockText = element('#clock', HTMLDivElement);
const peopleText = element('#people', HTMLDivElement);
const overlayButtons = [...document.querySelectorAll<HTMLButtonElement>('#overlays button')];
const errorBox = element('#error', HTMLDivElement);
const saveButton = element('#save', HTMLButtonElement);
const debugButton = element('#debug', HTMLButtonElement);
const debugPanel = new DebugPanel(element('#debug-panel', HTMLDivElement));
debugPanel.shown = new URLSearchParams(window.location.search).get('debug') === '1';
debugButton.classList.toggle('active', debugPanel.shown);

function toggleDebug(): void {
  debugPanel.shown = !debugPanel.shown;
  debugButton.classList.toggle('active', debugPanel.shown);
}

debugButton.addEventListener('click', toggleDebug);
const loadButton = element('#load', HTMLButtonElement);
const loadFile = element('#load-file', HTMLInputElement);
const speedButtons = [...document.querySelectorAll<HTMLButtonElement>('#speeds button')];
const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('#modes button')];
const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('#tools button')];
const trackModeRow = element('#track-modes', HTMLDivElement);
const trackModeButtons = [...trackModeRow.querySelectorAll<HTMLButtonElement>('button')];
const vehicleRow = element('#vehicles', HTMLDivElement);
const vehicleButtons = [...vehicleRow.querySelectorAll<HTMLButtonElement>('button')];
const moneyText = element('#money', HTMLDivElement);
const hintText = element('#hint', HTMLDivElement);
const noticeBox = element('#notices', HTMLDivElement);
/** Must match the sim's notice for a line drawn with no depot. */
const DEPOT_HINT = 'Place a depot so this line can run';
const profilePanel = element('#profile-panel', HTMLDivElement);
const serviceButton = element('#service', HTMLButtonElement);
const periodText = element('#period', HTMLSpanElement);
/** Ms between asking the worker who's on the open bus. */
const RIDERS_POLL = 500;
/** Map span, metres, when following a bus without a view set. */
const FOLLOW_SPAN = 400;
/** How much of the way the 3D camera closes on a followed bus per 1/60 s. */
const FOLLOW_EASE = 0.12;
/** How near, metres, and how steeply, radians, the 3D camera closes in on a bus it starts following. */
const FOLLOW_CLOSE = { distance: 220, pitch: 1.05 };

// --- Worker calls ---

const worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (e: Error) => void }
>();

async function call<K extends CallName>(
  type: K,
  args: Calls[K]['args'],
): Promise<Calls[K]['result']> {
  const id = state.nextId++;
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

/** What the game is showing and doing, shared by the parts of main (they all read and write it). */
export const state = {
  profileOpen: false,
  nextId: 1,
  view: undefined as MapView | undefined,
  city3d: undefined as CityView | undefined,
  city3dFor: undefined as City | undefined,
  currentCity: undefined as City | undefined,
  streets: undefined as StreetIndex | undefined,
  mode: 'map' as Mode,
  tick: 0,
  moving: { walking: 0, driving: 0, stuck: 0 },
  speed: 1,
  overlay: undefined as MapOverlay | undefined,
  focus: undefined as UrlOptions['focus'],
  citySummary: null as CitySummary | null,
  dirty: false,
  lastOutput: undefined as OutputMessage | undefined,
  planner: undefined as DraftPlanner | undefined,
  lastHover: undefined as CursorHit | undefined,
  selectedBefore: {} as Selected,
  following: undefined as PanelRef | undefined,
  followPans: 0,
  followZoom: undefined as typeof FOLLOW_CLOSE | undefined,
  placeLit: undefined as { person: number; lot: number } | undefined,
  lastFrame: performance.now(),
  cityViewReady: undefined as Promise<CityView> | undefined,
  building: undefined as { city: City; done: Promise<void> } | undefined,
  press: undefined as { x: number; y: number } | undefined,
};

/** The city the 3D view was built for; it's rebuilt when this changes. */
/**
 * The overlay button picked, if any; clicking it again turns it off. Off,
 * the map shows land use (its normal look) and the 3D city its own lights.
 */
/** Kept so a view made after the output arrived (on load) can show it. */
/** Plans the line being drawn with the sim's planner; per city, made when first needed (draftPlanner). */
/** Where the pointer last was, for the draft's pending leg. */
/** The tools' selection before the latest output updated it. */
const tools = new Tools();

const TOOL_HINTS: Readonly<Record<ToolName, string>> = {
  select: 'Click a line or stop to see it · V switches map and city',
  stop: 'Click a street to put a stop on it (300) · shift-click a stop to remove it',
  line: 'Click stops in order · Enter or the last again to finish; buses come back round · Esc drops it',
  close: 'Click a street to close it to cars, shift-click to open it',
  depot: 'Click a big lot on a main street to make it a depot · shift-click a depot to close it',
  track: 'Track · lay: click a lane to lay track along it, one way · shift-click takes it up',
};

/** The Track tool's hint, step by step as in Road Lab. */
function trackHint(): string {
  if (tools.trackMode === 'lay') {
    return TOOL_HINTS.track;
  }
  const start = tools.trackStart;
  if (start === undefined) {
    return 'Track · link, step 1 of 2: click a lane where it runs into a junction';
  }
  const way = state.currentCity === undefined ? 1 : trackDirection(state.currentCity, start.road, start.lane);
  return `Track · link, step 2 of 2: click the lane to turn onto (from street ${String(start.road)}, ${way > 0 ? 'with' : 'against'} it) · Esc drops it`;
}

/** The Line and Depot tools' hint for trams. */
const TRAM_HINTS: Partial<Record<ToolName, string>> = {
  line: 'Tram line: click stops in order on laid track · trams only take linked track · Enter finishes',
  depot: 'Tram depot: click a big lot on a street with track · trams leave and come back by track',
};

window.neonTransit = {
  get tick() {
    return state.tick;
  },
  get clock() {
    return formatClock(state.tick);
  },
  get moving() {
    return state.moving;
  },
  get backend() {
    return state.view?.backend ?? 'none';
  },
  get city() {
    return state.citySummary;
  },
  get mode() {
    return state.mode;
  },
  setMode,
  look: async (eye, target) => {
    if (state.city3d === undefined || state.mode !== 'city') {
      throw new Error('look() needs the city view: setMode("city") first');
    }
    state.city3d.look(eye, target);
    state.city3d.frame(performance.now(), 0);
    await nextFrame();
    state.city3d.frame(performance.now(), 0);
    await nextFrame();
  },
  pick,
  get transit() {
    const o = state.lastOutput;
    return {
      money: o?.economy.money ?? 0,
      stops: o?.transit.stops.length ?? 0,
      lines: (o?.transit.lines ?? []).map((l) => ({
        id: l.id,
        stops: [...l.stops],
        buses: l.buses,
        needs: l.needs,
        depot: l.depot,
        fare: l.fare,
        headway: l.headway,
        targetHeadway: l.targetHeadway,
        condition: l.condition,
      })),
      depots: (o?.transit.depots ?? []).map((d) => ({
        id: d.id,
        lot: d.lot,
        x: d.x,
        y: d.y,
        buses: d.buses,
        inDepot: d.inDepot,
        spares: d.spares,
        lines: [...d.lines],
      })),
      profile: [...(o?.transit.profile ?? [])],
      period: SERVICE_PERIOD_NAMES[o?.transit.period ?? 1] ?? 'day',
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
    // Where it is on screen, so a panel opens beside it and a confirm points at it.
    const at =
      state.mode === 'city' && state.city3d !== undefined && state.currentCity !== undefined
        ? state.city3d.toScreen(x, y, ground(state.currentCity, x, y))
        : (state.view?.worldToScreen(x, y) ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const lot =
      tools.tool === 'select' && state.currentCity !== undefined ? lotAt(state.currentCity, x, y) : undefined;
    clickTool({ x, y, street: snap(x, y), track: trackAt(x, y), lot }, shift, at);
  },
  key(key) {
    sendCommands(tools.key(key));
    showToolState();
  },
  command(...commands) {
    sendCommands(commands);
  },
  async advance(ticks) {
    await call('advanceTo', { tick: state.tick + ticks });
    await window.neonTransit.settle();
  },
  async settle() {
    // Replies come in order, so once this one is back every output before it has arrived.
    await call('hash', {});
    if (state.mode === 'map') {
      state.view?.render();
      state.dirty = false;
    }
    await nextFrame();
  },
  setView(next) {
    state.focus = next;
    state.view?.setFocus(next);
    state.dirty = true;
  },
  get agents() {
    return state.city3d?.agents?.stats ?? null;
  },
  get detailSettled() {
    return state.city3d?.built?.settled ?? false;
  },
  get buses() {
    const o = state.lastOutput;
    return Array.from({ length: o?.busCount ?? 0 }, (_, i) => ({
      x: o?.busX[i] ?? 0,
      y: o?.busY[i] ?? 0,
      z: o?.busZ[i] ?? 0,
      line: o?.busLine[i] ?? -1,
      depot: o?.busDepot[i] ?? -1,
      mode: o?.busMode[i] ?? 0,
      condition: o?.busCondition[i] ?? 1,
    }));
  },
  get people() {
    return state.lastOutput === undefined ? [] : peopleOf(state.lastOutput);
  },
  hash: async () => call('hash', {}),
};

worker.onmessage = (event: MessageEvent<FromWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'output':
      state.lastOutput = message;
      state.tick = message.tick;
      state.moving = {
        walking: message.counts.walking,
        driving: message.counts.driving,
        stuck: message.counts.stuck,
      };
      state.view?.setSim(message);
      if (state.city3dFor === state.currentCity) {
        state.city3d?.setSim(message);
      }
      showAgents(message);
      state.selectedBefore = tools.selection;
      tools.setBuses(
        Array.from({ length: message.busCount }, (_, i) => ({
          id: message.busId[i] ?? -1,
          x: message.busX[i] ?? 0,
          y: message.busY[i] ?? 0,
          line: message.busLine[i] ?? -1,
        })),
        new Set(message.fleetId),
      );
      tools.setPeople(peopleOf(message));
      showTransit(message);
      clockText.textContent = formatClock(state.tick);
      periodText.textContent = SERVICE_PERIOD_NAMES[message.transit.period] ?? '--';
      peopleText.textContent = `${String(state.moving.walking)} walking · ${String(state.moving.driving)} driving · ${String(state.moving.stuck)} stuck`;
      state.dirty = true;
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

/** Money, notices and the selected line's panel; and the tools' view of the network. */
function showTransit(output: OutputMessage): void {
  tools.update(output.transit);
  // A line or depot the sim just made for the tools opens; one taken away doesn't open its parent.
  openPicked(state.selectedBefore, undefined);
  sendCommands(tools.drain());
  const { economy } = output;
  moneyText.textContent = `${money(economy.money)}${economy.locked ? ' · credit used up' : ''} · ${String(output.counts.waiting)} waiting · ${String(output.counts.riding)} on buses`;
  moneyText.classList.toggle('debt', economy.money < 0);
  // The hint to place a depot is stale once every line has one.
  if (output.transit.lines.every((l) => l.depot >= 0)) {
    for (const item of noticeBox.querySelectorAll('div')) {
      if (item.textContent === DEPOT_HINT) {
        item.remove();
      }
    }
  }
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
  const stops = tools.routeStops(state.lastHover, pickRadius());
  const planner = draftPlanner();
  if (draft === undefined || stops === undefined || planner === undefined) {
    return draft;
  }
  if (state.lastOutput !== undefined) {
    planner.setClosed(state.lastOutput.edgeLoad);
  }
  const route = planner.plan(stops.stops, stops.hover);
  return route === undefined ? draft : { ...draft, ...route };
}

function showToolState(): void {
  state.view?.setDraft(tools.draft());
  state.view?.setSelection(tools.selection);
  state.city3d?.setDraft(plannedDraft());
  state.city3d?.setSelection(tools.selection);
  showPanels();
  showProfile();
  for (const button of toolButtons) {
    button.classList.toggle('active', button.dataset['tool'] === tools.tool);
  }
  hintText.textContent =
    tools.tool === 'track'
      ? trackHint()
      : ((tools.vehicle === 'tram' ? TRAM_HINTS[tools.tool] : undefined) ?? TOOL_HINTS[tools.tool]);
  trackModeRow.hidden = tools.tool !== 'track';
  for (const button of trackModeButtons) {
    button.classList.toggle('active', button.dataset['trackMode'] === tools.trackMode);
  }
  vehicleRow.hidden = tools.tool !== 'line' && tools.tool !== 'depot';
  for (const button of vehicleButtons) {
    button.classList.toggle('active', button.dataset['vehicle'] === tools.vehicle);
  }
  state.dirty = true;
}

/** A depot's name: its number and the district it's in. */
function depotLabel(depot: DepotView | undefined): string {
  if (depot === undefined) {
    return 'none';
  }
  const district = state.currentCity?.lots.district[depot.lot] ?? -1;
  const name = state.currentCity?.districts.name[district];
  return `Depot ${String(depot.id + 1)}${name === undefined ? '' : ` · ${name}`}`;
}

// --- The line, depot and bus panel ---

const desk = new Desk(panelAct, showToolState, frontChanged, panelClosed);
const confirmBox = new ConfirmBox();
installTooltips();
/** The bus or person the camera follows; its panel owns the follow, and closing it lets go. */
/** CityControls' pan count when following began: a pan since lets go. */
/** While following starts in 3D: the distance the camera is closing in to, once. */
/** Who's on each open bus panel's bus, as last asked, and when. */
const riders = new Map<number, { list: readonly Rider[]; asked: number }>();
/** Each open person panel's citizen, as last asked, and when. */
const people = new Map<number, { detail: CitizenDetail | undefined; asked: number }>();
/** Each open building panel's lot, as last asked, and when; and what the page knows of it. */
const buildings = new Map<
  number,
  { detail: BuildingDetail | undefined; asked: number; site: BuildingSite }
>();
/** A place lit from a person panel's row (home, work, where they're going), by lot. */

/** Everyone out and about in an output (walking, driving, waiting), for clicks; parked cars aren't people. */
function peopleOf(output: OutputMessage): { id: number; x: number; y: number }[] {
  const out: { id: number; x: number; y: number }[] = [];
  for (let i = 0; i < output.agentCount; i++) {
    const kind = output.agentKind[i];
    if (kind !== AgentKind.parkedCar) {
      out.push({ id: output.agentId[i] ?? -1, x: output.agentX[i] ?? 0, y: output.agentY[i] ?? 0 });
    }
  }
  return out;
}

function panelContext(output: OutputMessage): PanelContext {
  return {
    stops: output.transit.stops,
    lines: linesOf(output),
    depots: output.transit.depots,
    period: output.transit.period,
    waiting: output.stopWaiting,
    gaveUp: output.stopGaveUp,
    fleet: fleetOf(output),
    tick: output.tick,
    depotName: depotLabel,
  };
}

/** What a panel shows now; undefined once its thing is gone. */
function panelModel(panel: Panel, ctx: PanelContext): PanelModel | undefined {
  const { kind, id } = panel.ref;
  switch (kind) {
    case 'bus':
      return busPanel(
        ctx,
        id,
        panel.tab,
        sameRef(state.following, panel.ref),
        riders.get(id)?.list ?? [],
      );
    case 'person':
      return personPanel(
        ctx,
        id,
        people.get(id)?.detail,
        panel.tab,
        sameRef(state.following, panel.ref),
        (lot) => lotName(state.currentCity, lot),
      );
    case 'building': {
      const site = buildingSite(id);
      return state.currentCity === undefined || site === undefined
        ? undefined
        : buildingPanel(ctx, state.currentCity, site, buildings.get(id)?.detail, panel.tab);
    }
    case 'line': {
      const l = ctx.lines.find((x) => x.id === id);
      return l === undefined ? undefined : linePanel(ctx, l, panel.tab, panel.menu);
    }
    case 'depot': {
      const d = ctx.depots.find((x) => x.id === id);
      return d === undefined ? undefined : depotPanel(ctx, d, panel.tab);
    }
  }
}

function showPanels(): void {
  const output = state.lastOutput;
  if (output === undefined) {
    return;
  }
  const ctx = panelContext(output);
  desk.render((panel) => panelModel(panel, ctx));
  for (const panel of desk.all) {
    const id = panel.ref.id;
    const asked = people.get(id);
    if (panel.ref.kind === 'person' && performance.now() - (asked?.asked ?? 0) > RIDERS_POLL) {
      people.set(id, { detail: asked?.detail, asked: performance.now() });
      call('citizen', { citizen: id }).then((detail) => {
        const now = people.get(id);
        if (now !== undefined) {
          people.set(id, { ...now, detail: detail ?? undefined });
          showPanels();
        }
      }, reportError);
    }
    const lotKnown = buildings.get(id);
    if (
      panel.ref.kind === 'building' &&
      lotKnown !== undefined &&
      performance.now() - lotKnown.asked > RIDERS_POLL
    ) {
      lotKnown.asked = performance.now();
      call('building', { lot: id }).then((detail) => {
        const now = buildings.get(id);
        if (now !== undefined) {
          now.detail = detail ?? undefined;
          showPanels();
        }
      }, reportError);
    }
    const bus = panel.ref.id;
    const known = riders.get(bus);
    if (
      panel.ref.kind !== 'bus' ||
      panel.tab !== 'riders' ||
      performance.now() - (known?.asked ?? 0) <= RIDERS_POLL
    ) {
      continue;
    }
    riders.set(bus, { list: known?.list ?? [], asked: performance.now() });
    call('riders', { bus }).then((list) => {
      const now = riders.get(bus);
      if (now !== undefined) {
        riders.set(bus, { ...now, list });
        showPanels();
      }
    }, reportError);
  }
}

/** The map highlights what the front panel shows (keeping a stop picked on its line). */
function frontChanged(panel: Panel | undefined): void {
  const ref = panel?.ref;
  if (sameRef(refOf(tools.selection), ref)) {
    return;
  }
  if (ref === undefined) {
    tools.selection = {};
  } else if (ref.kind === 'bus') {
    const fleet = state.lastOutput === undefined ? undefined : fleetOf(state.lastOutput);
    const line = fleet?.line[fleetIndex(fleet, ref.id)] ?? -1;
    tools.selection = { bus: ref.id, line: line < 0 ? undefined : line };
  } else {
    tools.selection = { [ref.kind]: ref.id };
  }
  showToolState();
}

function panelClosed(ref: PanelRef): void {
  if (ref.kind === 'bus') {
    riders.delete(ref.id);
  }
  if (ref.kind === 'building') {
    buildings.delete(ref.id);
  }
  if (ref.kind === 'person') {
    people.delete(ref.id);
    if (state.placeLit?.person === ref.id) {
      state.placeLit = undefined;
    }
  }
  if (sameRef(state.following, ref)) {
    stopFollowing();
  }
}

/** Opens what the tools just picked (a click, or a line or depot the sim just made), if it's new. */
function openPicked(before: Selected, at: Point | undefined): void {
  const ref = refOf(tools.selection);
  if (ref !== undefined && !inSelection(before, ref)) {
    desk.open(ref, 'map', at ?? screenOf(ref));
  }
}

/** Where a thing is on screen, for a panel opened without a click. */
function screenOf(ref: PanelRef): Point | undefined {
  const at = centreOf(ref);
  if (at === undefined) {
    return undefined;
  }
  return state.mode === 'city' ? state.city3d?.toScreen(at.x, at.y, at.z) : state.view?.worldToScreen(at.x, at.y);
}

/** A panel button: a command for the sim, or something on the page. */
function panelAct(panel: Panel, act: string, arg: number | undefined, from: HTMLElement): void {
  const output = state.lastOutput;
  if (output === undefined) {
    return;
  }
  const n = arg ?? -1;
  const { kind, id } = panel.ref;
  const line = kind === 'line' ? linesOf(output).find((l) => l.id === id) : undefined;
  const beside = { beside: rectOf(panel.root.getBoundingClientRect()) };
  const commands: Command[] = [];
  switch (act) {
    case 'close':
      desk.close(panel);
      break;
    case 'openLine':
      desk.open({ kind: 'line', id: n }, 'panel', beside);
      break;
    case 'openDepot':
      desk.open({ kind: 'depot', id: n }, 'panel', beside);
      break;
    case 'openBus':
      desk.open({ kind: 'bus', id: n }, 'panel', beside);
      break;
    case 'openPerson':
      desk.open({ kind: 'person', id: n }, 'panel', beside);
      break;
    case 'showStop': {
      // From a line's panel the line stays picked; from elsewhere, the first line calling there.
      const on = output.transit.lines.find((l) => l.stops.includes(n))?.id;
      tools.selection = { line: kind === 'line' ? id : on, stop: n };
      const stop = output.transit.stops.find((s) => s.id === n);
      if (stop !== undefined) {
        centreOn(stop);
      }
      break;
    }
    case 'showLot': {
      // A second click on the lit place puts it out.
      if (state.placeLit?.person === id && state.placeLit.lot === n) {
        state.placeLit = undefined;
        break;
      }
      state.placeLit = { person: id, lot: n };
      const at = lotCentre(n);
      if (at !== undefined) {
        if (sameRef(state.following, panel.ref)) {
          stopFollowing();
        }
        centreOn(at);
      }
      break;
    }
    case 'centre': {
      const at = centreOf(panel.ref);
      if (at !== undefined) {
        centreOn(at);
      }
      break;
    }
    case 'follow':
      if (sameRef(state.following, panel.ref)) {
        stopFollowing();
      } else {
        state.following = panel.ref;
        state.followPans = state.city3d?.controls.pans ?? 0;
        state.followZoom = FOLLOW_CLOSE;
      }
      break;
    case 'addStop':
      if (line !== undefined) {
        tools.addStops(line.id);
      }
      break;
    case 'depotMenu':
      panel.menu = !panel.menu;
      break;
    case 'setDepot':
      panel.menu = false;
      if (line !== undefined) {
        commands.push({ type: 'setLineDepot', line: line.id, depot: n });
      }
      break;
    case 'pickDepot':
      panel.menu = false;
      if (line !== undefined) {
        tools.pickDepot(line.id);
      }
      break;
    case 'removeLine':
      commands.push({ type: 'removeLine', line: n });
      break;
    case 'removeVisit': {
      const stops = line === undefined ? undefined : withoutVisit(line, n);
      if (line !== undefined && stops !== undefined) {
        commands.push({ type: 'editLine', line: line.id, stops });
      }
      break;
    }
    case 'headway':
      if (line !== undefined) {
        commands.push(stepBaseHeadway(line, n));
      }
      break;
    case 'ownPeriods':
      if (line !== undefined && (n === 1) !== (line.periods !== null)) {
        commands.push(toggleOwnPeriods(line, currentProfile()));
      }
      break;
    case 'periodDown':
    case 'periodUp':
      if (line !== undefined) {
        commands.push(stepPeriodHeadway(line, n, act === 'periodUp' ? 1 : -1));
      }
      break;
    case 'fare':
      if (line !== undefined) {
        commands.push({ type: 'setLineFare', line: line.id, fare: line.fare + n * 0.5 });
      }
      break;
    case 'buyBus':
      commands.push({ type: 'buyBuses', depot: n, count: 1 });
      break;
    case 'sellSpare':
      commands.push({ type: 'sellBuses', depot: n, count: 1 });
      break;
    case 'removeDepot':
      commands.push({ type: 'removeDepot', depot: n });
      break;
    case 'sendHome':
      commands.push({ type: 'sendBusToDepot', bus: n });
      break;
    case 'sellBus':
      commands.push({ type: 'sellBus', bus: n });
      break;
  }
  sendOrAsk(commands, rectOf(from.getBoundingClientRect()));
  showToolState();
}

function stopFollowing(): void {
  state.following = undefined;
}

/** Where a bus is now, city space: as drawn in 3D, else its last output position. */
function busPosition(id: number): { x: number; y: number; z: number } | undefined {
  if (state.mode === 'city') {
    const at = state.city3d?.busAt(id);
    if (at !== undefined) {
      return { x: at[0], y: at[1], z: at[2] };
    }
  }
  const o = state.lastOutput;
  if (o === undefined) {
    return undefined;
  }
  for (let i = 0; i < o.busCount; i++) {
    if (o.busId[i] === id) {
      return { x: o.busX[i] ?? 0, y: o.busY[i] ?? 0, z: o.busZ[i] ?? 0 };
    }
  }
  return undefined;
}

/** The middle of what a panel shows: a bus (or the depot it's parked in), a line's stops, or a depot. */
function centreOf(ref: PanelRef): { x: number; y: number; z: number } | undefined {
  const output = state.lastOutput;
  if (output === undefined) {
    return undefined;
  }
  const { kind, id } = ref;
  if (kind === 'person') {
    return personPosition(id);
  }
  if (kind === 'building') {
    return lotCentre(id);
  }
  if (kind === 'bus') {
    const at = busPosition(id);
    if (at !== undefined) {
      return at;
    }
    const fleet = fleetOf(output);
    const home = fleet.depot[fleetIndex(fleet, id)];
    return output.transit.depots.find((d) => d.id === home);
  }
  if (kind === 'line') {
    const line = output.transit.lines.find((l) => l.id === id);
    const stops = output.transit.stops.filter((s) => line?.stops.includes(s.id) === true);
    if (stops.length === 0) {
      return undefined;
    }
    const mean = (pick: (s: (typeof stops)[number]) => number) =>
      stops.reduce((t, s) => t + pick(s), 0) / stops.length;
    return { x: mean((s) => s.x), y: mean((s) => s.y), z: mean((s) => s.z) };
  }
  return output.transit.depots.find((d) => d.id === id);
}

function centreOn(at: { x: number; y: number; z: number }): void {
  if (state.mode === 'city') {
    state.city3d?.moveTo(at.x, at.y, at.z, 0);
  } else {
    state.focus = { x: at.x, y: at.y, span: state.focus?.span ?? FOLLOW_SPAN };
    state.view?.setFocus(state.focus);
    state.dirty = true;
  }
}

/**
 * Where a person is now, city space: on their bus, as their agent in the
 * last output, or at the lot they're at.
 */
function personPosition(id: number): { x: number; y: number; z: number } | undefined {
  const detail = people.get(id)?.detail;
  if (detail?.phase === Phase.ride) {
    return busPosition(detail.bus);
  }
  if (state.mode === 'city' && detail?.phase !== Phase.at) {
    const at = state.city3d?.agentAt(id);
    if (at !== undefined) {
      return { x: at[0], y: at[1], z: at[2] };
    }
  }
  const o = state.lastOutput;
  if (o !== undefined && detail?.phase !== Phase.at) {
    for (let i = 0; i < o.agentCount; i++) {
      if (o.agentId[i] === id && o.agentKind[i] !== AgentKind.parkedCar) {
        return { x: o.agentX[i] ?? 0, y: o.agentY[i] ?? 0, z: o.agentZ[i] ?? 0 };
      }
    }
  }
  return detail === undefined ? undefined : lotCentre(detail.lot);
}

/** What the page knows of a lot for its panel, worked out once while its panel is open. */
function buildingSite(lot: number): BuildingSite | undefined {
  const city = state.currentCity;
  if (city === undefined || lot < 0 || lot >= city.lots.block.length) {
    return undefined;
  }
  let known = buildings.get(lot);
  if (known === undefined) {
    const { x, y } = lotShape(city, lot);
    const site = { lot, shape: fitLot(city, lot)?.archetype, x, y };
    known = { detail: undefined, asked: 0, site };
    buildings.set(lot, known);
  }
  return known.site;
}

/** The middle of a lot, on the ground. */
function lotCentre(lot: number): { x: number; y: number; z: number } | undefined {
  const at = state.currentCity === undefined ? undefined : lotMiddle(state.currentCity, lot);
  return at === undefined ? undefined : { x: at[0], y: at[1], z: at[2] };
}

/** Each frame: the front person panel's person in neon under a beam (or the bus they're on, or the building they're in), where they're going, and a place lit from it. */
function showPersonMarks(): void {
  if (state.mode !== 'city' || state.city3d === undefined) {
    return;
  }
  const id = tools.selection.person;
  const detail = id === undefined ? undefined : people.get(id)?.detail;
  if (id === undefined) {
    // A building in the front panel glows, with its beam.
    state.city3d.setPersonMarks({ place: tools.selection.building });
    return;
  }
  const at = personPosition(id);
  state.city3d.setPersonMarks({
    citizen: id,
    at: at === undefined ? undefined : [at.x, at.y, at.z],
    vehicle: detail?.phase === Phase.ride ? detail.bus : undefined,
    here: detail?.phase === Phase.at ? detail.lot : undefined,
    dest: detail !== undefined && detail.dest !== detail.lot ? detail.dest : undefined,
    place: state.placeLit?.person === id ? state.placeLit.lot : undefined,
  });
}

/** Each frame while following: keeps the bus or person in the middle, until a pan, Esc or they're gone. */
function follow(dt: number): void {
  if (state.following === undefined) {
    return;
  }
  if (desk.find(state.following) === undefined || (state.city3d?.controls.pans ?? 0) !== state.followPans) {
    stopFollowing();
    showToolState();
    return;
  }
  const at = state.following.kind === 'person' ? personPosition(state.following.id) : busPosition(state.following.id);
  if (at === undefined) {
    return;
  }
  if (state.mode === 'city') {
    // Closes in once, then leaves the zoom to the wheel.
    const off = state.city3d?.moveTo(at.x, at.y, at.z, dt, FOLLOW_EASE, state.followZoom) ?? 0;
    if (off < 1) {
      state.followZoom = undefined;
    }
  } else {
    state.focus = { x: at.x, y: at.y, span: state.focus?.span ?? FOLLOW_SPAN };
    state.view?.setFocus(state.focus);
    state.dirty = true;
  }
}

function showProfile(): void {
  const profile = state.lastOutput?.transit.profile;
  if (!state.profileOpen || profile === undefined) {
    return;
  }
  for (const row of profilePanel.querySelectorAll<HTMLElement>('[data-period]')) {
    const value = row.querySelector('.value');
    const factor = profile[Number(row.dataset['period'])] ?? 1;
    if (value !== null) {
      value.textContent = factor === 0 ? 'off' : `×${String(factor)}`;
    }
  }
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
  return state.mode === 'map' && state.view !== undefined ? Math.max(state.view.metresPerPixel * 10, 12) : 20;
}

function useTool(px: number, py: number, shift: boolean): void {
  const hit = pick(px, py);
  if (hit !== undefined) {
    clickTool({ ...hit, lot: tools.tool === 'select' ? lotUnder(px, py, hit) : undefined }, shift, {
      x: px,
      y: py,
    });
  }
}

/** The building under a click: in 3D the one the ray meets first, on the map the lot the point's in. */
function lotUnder(px: number, py: number, hit: CursorHit): number | undefined {
  if (state.mode === 'city') {
    return state.city3d?.pickLot(px, py);
  }
  return state.currentCity === undefined ? undefined : lotAt(state.currentCity, hit.x, hit.y);
}

/** A tool click at `hit`, `at` on screen: what it opens goes beside it, and a removal asks first. */
function clickTool(hit: ToolHit, shift: boolean, at: Point): void {
  const before = tools.selection;
  const commands = tools.click(hit, shift, pickRadius());
  openPicked(before, at);
  sendOrAsk(commands, { ...at, w: 0, h: 0 });
  showToolState();
}

/** Sends `commands`, first asking (by `anchor`, on screen) when they take something away. */
function sendOrAsk(commands: readonly Command[], anchor: Rect): void {
  const ask = state.lastOutput === undefined ? undefined : confirmFor(panelContext(state.lastOutput), commands);
  if (ask === undefined) {
    sendCommands(commands);
    return;
  }
  confirmBox.ask(ask, anchor, () => {
    sendCommands(commands);
    showToolState();
  });
}

/** Hands the sim's moving things to the 3D view. */
function showAgents(output: OutputMessage): void {
  const agents = state.city3d?.agents;
  if (agents === undefined || state.city3dFor !== state.currentCity) {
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
      signal: output.agentSignal,
      look: output.agentLook,
    },
    performance.now(),
  );
}

/**
 * ?mark=car:12 (or walker:, bus:, tram:, stop:, by citizen, bus or stop id): an
 * arrow over it in the 3D view, so the movement viewer's clips say which one to watch.
 */
const markWanted = /^(car|walker|bus|tram|stop):(\d+)$/.exec(
  new URLSearchParams(window.location.search).get('mark') ?? '',
);
const markTag = document.createElement('div');
markTag.id = 'mark';
markTag.hidden = true;
document.body.append(markTag);

/** Metres above the ground the mark floats, by what it marks. */
const MARK_HEIGHT: Readonly<Record<string, number>> = {
  car: 2.5,
  walker: 2.6,
  bus: 4.2,
  tram: 4.6,
  stop: 4,
};

function showMark(): void {
  if (markWanted === null || state.mode !== 'city' || state.city3d === undefined) {
    markTag.hidden = true;
    return;
  }
  const [, kind = '', idText = ''] = markWanted;
  const id = Number(idText);
  let at: { x: number; y: number; z: number } | undefined;
  if (kind === 'car' || kind === 'walker') {
    const p = state.city3d.agentAt(id);
    at = p === undefined ? undefined : { x: p[0], y: p[1], z: p[2] };
  } else if (kind === 'stop') {
    at = state.lastOutput?.transit.stops.find((s) => s.id === id);
  } else {
    at = busPosition(id);
  }
  markTag.hidden = at === undefined;
  if (at !== undefined) {
    const p = state.city3d.toScreen(at.x, at.y, at.z + (MARK_HEIGHT[kind] ?? 3));
    markTag.style.transform = `translate(${String(p.x)}px, ${String(p.y)}px)`;
  }
}


function frame(now: number): void {
  const dt = Math.min(0.1, (now - state.lastFrame) / 1000);
  state.lastFrame = now;
  follow(dt);
  showPersonMarks();
  if (state.mode === 'city') {
    state.city3d?.frame(performance.now(), dt);
    debugPanel.update(state.city3d, now);
    showMark();
  } else if (state.dirty && state.view !== undefined) {
    state.view.render();
    state.dirty = false;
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
  state.view?.resize(window.innerWidth, window.innerHeight);
  state.city3d?.resize(window.innerWidth, window.innerHeight);
  state.dirty = true;
}

/**
 * Where the 3D camera starts: looking north-ish at what the map has in the
 * middle of the screen, from far enough out to see about as much.
 */
function poseFromMap(city: City): { eye: CityPoint; target: CityPoint } {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const centre = state.view?.screenToWorld(w / 2, h / 2) ?? { x: city.size / 2, y: city.size / 2 };
  const left = state.view?.screenToWorld(0, h / 2) ?? { x: 0, y: 0 };
  // With view= in the URL, as close as it says (the movement viewer's clips).
  const span =
    state.focus === undefined
      ? Math.min(Math.max(2 * Math.abs(centre.x - left.x), 150), city.size)
      : state.focus.span;
  const g = ground(city, centre.x, centre.y);
  return {
    eye: [centre.x - span * 0.25, centre.y - span * 0.6, g + span * 0.6],
    target: [centre.x, centre.y, g],
  };
}


/** The 3D view, made and its renderer started once; it can start before there's a city. */
async function cityView(): Promise<CityView> {
  state.cityViewReady ??= (async () => {
    const made = new CityView(canvas3d, { leftRotates: false });
    await made.init();
    state.city3d = made;
    return made;
  })();
  return state.cityViewReady;
}


/**
 * Builds the 3D city for `city`, once: start-up begins it while the worker is
 * still making the simulation, and the switch to the city waits for it.
 */
async function buildCity3d(city: City): Promise<void> {
  if (state.building?.city !== city) {
    // With the view made, straight away: the scene's workers get the city
    // before whatever the caller does next (the map view) takes the thread.
    const made = state.city3d;
    state.building = {
      city,
      done:
        made === undefined
          ? cityView().then(async (view3d) => buildOn(view3d, city))
          : buildOn(made, city),
    };
  }
  return state.building.done;
}

async function buildOn(view3d: CityView, city: City): Promise<void> {
  view3d.setOverlay(cityOverlay(state.overlay));
  await view3d.setCity(city);
  state.city3dFor = city;
  if (state.lastOutput !== undefined) {
    view3d.setSim(state.lastOutput);
  }
  view3d.resize(window.innerWidth, window.innerHeight);
  const pose = poseFromMap(city);
  view3d.look(pose.eye, pose.target);
  await view3d.renderer.compileAsync(view3d.scene, view3d.camera);
  if (state.lastOutput !== undefined) {
    showAgents(state.lastOutput);
  }
}

async function setMode(next: Mode): Promise<void> {
  if (!MODES.includes(next)) {
    throw new Error(`Unknown mode "${next}" (known: ${MODES.join(', ')})`);
  }
  if (next === 'city' && state.currentCity !== undefined && state.city3dFor !== state.currentCity) {
    await buildCity3d(state.currentCity);
  }
  state.mode = next;
  canvas.hidden = state.mode !== 'map';
  canvas3d.hidden = state.mode !== 'city';
  if (state.city3d !== undefined) {
    state.city3d.controls.enabled = state.mode === 'city';
  }
  for (const button of modeButtons) {
    button.classList.toggle('active', button.dataset['mode'] === state.mode);
  }
  state.dirty = true;
  if (state.mode === 'city') {
    state.city3d?.frame(performance.now(), 0);
  }
}

function pick(px: number, py: number): CursorHit | undefined {
  let point: { x: number; y: number; z: number | null } | undefined;
  if (state.mode === 'city') {
    const hit = state.city3d?.pick(px, py);
    point = hit === undefined ? undefined : { x: hit[0], y: hit[1], z: hit[2] };
  } else if (state.view !== undefined) {
    point = { ...state.view.screenToWorld(px, py), z: null };
  }
  if (point === undefined) {
    return undefined;
  }
  return { ...point, street: snap(point.x, point.y), track: trackAt(point.x, point.y) };
}

/** With the Track tool: the lane under (x, y). Others don't pay for the pick. */
function trackAt(x: number, y: number): TrackPick | null {
  if (tools.tool !== 'track' || state.currentCity === undefined) {
    return null;
  }
  return trackPickAt(state.currentCity, x, y) ?? null;
}

/** The street point under (x, y), and which kerb (x, y) is on: where a stop placed there goes. */
function snap(x: number, y: number): CursorHit['street'] {
  const near = state.streets?.nearest(x, y, SNAP_RADIUS);
  if (near === undefined || state.currentCity === undefined) {
    return null;
  }
  return {
    edge: near.edge,
    t: near.t,
    x: near.x,
    y: near.y,
    side: stopSide(state.currentCity, near.edge, x, y),
  };
}

function showCursor(hit: CursorHit | undefined, event?: MouseEvent): void {
  showCursorTag(hit, event);
  if (hit === undefined) {
    cursorText.textContent = '--';
    return;
  }
  const at = `${hit.x.toFixed(0)}, ${hit.y.toFixed(0)} m`;
  const kind = hit.street === null ? undefined : state.currentCity?.edges.kind[hit.street.edge];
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

/** The street (S) and junction (J) under the mouse, by it, as the junction numbers label them. */
function showCursorTag(hit: CursorHit | undefined, event: MouseEvent | undefined): void {
  const parts: string[] = [];
  if (
    hit !== undefined &&
    event !== undefined &&
    state.mode === 'city' &&
    state.city3d?.junctionNumbers === true
  ) {
    const edge = hit.street?.edge;
    const kind = edge === undefined ? undefined : state.currentCity?.edges.kind[edge];
    if (edge !== undefined) {
      parts.push(`S${String(edge)} ${STREET_KIND_NAMES[kind ?? 1] ?? 'street'}`);
    }
    const node = nearNode(hit.x, hit.y);
    if (node !== undefined) {
      parts.push(`J${String(node.id)} ${node.streets > 2 ? 'junction' : 'bend'}`);
    }
  }
  cursorTag.hidden = parts.length === 0;
  if (event !== undefined && parts.length > 0) {
    cursorTag.textContent = parts.join(' · ');
    cursorTag.style.transform = `translate(${String(event.clientX + 14)}px, ${String(event.clientY + 14)}px)`;
  }
}

/** How near a junction or bend node the cursor has to be to name it. */
const NODE_RADIUS = 15;

/** The junction or bend node nearest (x, y) within NODE_RADIUS, with how many streets meet there. */
function nearNode(x: number, y: number): { id: number; streets: number } | undefined {
  const city = state.currentCity;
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
  state.speed = value;
  send({ type: 'setSpeed', speed: state.speed });
  for (const button of speedButtons) {
    button.classList.toggle('active', Number(button.dataset['speed']) === state.speed);
  }
}

function setOverlay(value: MapOverlay | undefined): void {
  state.overlay = value;
  state.view?.setOverlay(state.overlay ?? 'landuse');
  state.city3d?.setOverlay(cityOverlay(state.overlay));
  for (const button of overlayButtons) {
    button.classList.toggle('active', button.dataset['overlay'] === state.overlay);
  }
  state.dirty = true;
}

function showError(message: string): void {
  document.documentElement.dataset['error'] = message;
  errorBox.textContent = message;
  errorBox.hidden = false;
}

/**
 * The current city's planner. It takes a quarter of a second to make, so
 * start-up leaves it till the first line or a quiet moment after.
 */
function draftPlanner(): DraftPlanner | undefined {
  if (state.planner === undefined && state.currentCity !== undefined) {
    state.planner = new DraftPlanner(state.currentCity);
  }
  return state.planner;
}

/** Builds a map view for the worker's new city. */
function show(city: City, generateMs: number | null): void {
  state.citySummary = {
    seed: city.seed,
    generator: city.generator,
    nodes: city.nodes.x.length,
    edges: city.edges.from.length,
    blocks: city.blocks.kind.length,
    lots: city.lots.block.length,
    districts: [...city.districts.name],
    generateMs: generateMs === null ? null : Math.round(generateMs),
  };
  state.currentCity = city;
  state.streets = new StreetIndex(city);
  state.planner = undefined;
  state.view?.dispose();
  state.view = createMapView(canvas, city, { shedFit: fitShed });
  state.view.setOverlay(state.overlay ?? 'landuse');
  state.view.setFocus(state.focus);
  if (state.lastOutput !== undefined) {
    state.view.setSim(state.lastOutput);
  }
  resize();
  if (state.mode === 'city') {
    void setMode('city').catch(reportError);
  }
}

/** Loads save text into the worker and shows its city. */
async function load(text: string): Promise<number> {
  const loaded = await call('load', { text });
  show(loaded.city, null);
  return loaded.tick;
}

/**
 * Generates the seed's city (or builds a test map) in the worker and shows it.
 * With `in3d`, starts building the 3D city as soon as the city arrives,
 * while the worker makes the simulation.
 */
async function generate(
  seed: number,
  map: string | undefined,
  population: number | undefined,
  in3d: boolean,
): Promise<number> {
  const generating = call('generate', { seed, map });
  const populating = call('populate', { population });
  const { city, generateMs } = await generating;
  const built = in3d ? buildCity3d(city) : undefined;
  show(city, generateMs);
  const { tick: populated } = await populating;
  // Failures surface where start-up switches to the city and waits for it.
  built?.catch(() => undefined);
  return populated;
}

// --- Start-up from the URL ---

interface UrlOptions {
  /** A save name, or a seed to generate when there's no save. */
  source: { save: string } | { seed: number; map?: string; population?: number };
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
  if (!SPEEDS.includes(speedValue) && !SLOW_SPEEDS.includes(speedValue)) {
    throw new Error(`speed=${speedParam} must be one of ${[...SLOW_SPEEDS, ...SPEEDS].join(', ')}`);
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
  // The crowd for a generated city or a test map; their own default without it.
  const populationParam = params.get('population');
  const population = populationParam === null ? undefined : Number(populationParam);
  if (population !== undefined && !(Number.isInteger(population) && population >= 0)) {
    throw new Error(`population=${String(populationParam)} must be a whole number`);
  }
  const crowd = population === undefined ? {} : { population };
  let source: UrlOptions['source'] = { save: saveParam ?? 'demo.json' };
  if (saveParam === null && seedParam !== null) {
    const seed = Number(seedParam);
    if (!/^\d+$/.test(seedParam) || seed > 0xffffffff) {
      throw new Error(`seed=${seedParam} must be a whole number below 2^32`);
    }
    source = { seed, ...crowd };
  }
  // A small hand-built map for watching traffic (TEST_MAPS in the sim).
  const mapParam = params.get('map');
  if (mapParam !== null) {
    source = { seed: 1, map: mapParam, ...crowd };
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
  state.focus = options.focus;
  if (options.mode === 'city') {
    // The renderer and the scene's threads start while the worker makes the city.
    cityView().catch(() => undefined);
    startSceneWorkers();
  }
  let saveTick: number;
  if ('seed' in options.source) {
    const { seed, map, population } = options.source;
    saveTick = await generate(seed, map, population, options.mode === 'city');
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
  state.view?.render();
  state.dirty = false;
  if (options.mode === 'city') {
    await setMode('city');
  }
  await nextFrame();
  document.documentElement.dataset['ready'] = 'true';
  setSpeed(options.speed);
  // Safari may not have requestIdleCallback.
  if ('requestIdleCallback' in window) {
    requestIdleCallback(() => draftPlanner(), { timeout: 5000 });
  } else {
    setTimeout(() => draftPlanner(), 2000);
  }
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
  state.lastHover = hit;
  showCursor(hit, event);
  showDepotGhost(hit);
  if (state.mode === 'city') {
    state.city3d?.setGhost(stopGhost(hit));
    if (tools.tool === 'line') {
      state.city3d?.setDraft(plannedDraft());
    }
  }
}

/** With the Depot tool: outlines the lot a click would take, and says what it costs. */
function showDepotGhost(hit: CursorHit | undefined): void {
  if (tools.tool !== 'depot' || hit === undefined || state.currentCity === undefined) {
    state.view?.setDepotGhost(undefined);
    state.city3d?.setDepotGhost(undefined);
    if (tools.tool === 'depot') {
      hintText.textContent = TOOL_HINTS.depot;
    }
    return;
  }
  const onDepot = tools.depotNear(hit, pickRadius());
  const site =
    onDepot === undefined ? depotSite(state.currentCity, hit.x, hit.y, tools.depotLots()) : undefined;
  const ghost = site === undefined ? undefined : { lot: site.lot };
  state.view?.setDepotGhost(ghost);
  state.city3d?.setDepotGhost(ghost);
  state.dirty = true;
  const afford = site !== undefined && (state.lastOutput?.economy.money ?? 0) >= site.cost;
  hintText.textContent =
    onDepot !== undefined
      ? `${depotLabel(onDepot)} · click to look, shift-click to close it`
      : site === undefined
        ? 'No lot for a depot here: it needs a big lot on a street buses can use, outside the old lanes'
        : `Depot here: ${money(site.cost)}${afford ? '' : ' (more than you have)'}`;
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
canvas3d.addEventListener('pointerdown', (event) => {
  state.press = event.button === 0 ? { x: event.clientX, y: event.clientY } : undefined;
});
canvas3d.addEventListener('pointerup', (event) => {
  if (
    event.button === 0 &&
    state.press !== undefined &&
    Math.hypot(event.clientX - state.press.x, event.clientY - state.press.y) <= CLICK_SLOP
  ) {
    clickAt(canvas3d, event);
  }
  state.press = undefined;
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
    setMode(state.mode === 'map' ? 'city' : 'map').catch(reportError);
    return;
  }
  if (event.key === '`') {
    toggleDebug();
    return;
  }
  const digit = Number(event.key);
  const tool = TOOL_NAMES[digit - 1];
  if (tool !== undefined) {
    setTool(tool);
    return;
  }
  // Esc: a tool's own step back first, then following, then the front panel.
  const toolBusy =
    tools.tool === 'line' ||
    tools.inserting !== undefined ||
    tools.pickingFor !== undefined ||
    tools.trackStart !== undefined;
  if (event.key === 'Escape' && !toolBusy && state.following !== undefined) {
    stopFollowing();
    showToolState();
    return;
  }
  const front = desk.front;
  if (event.key === 'Escape' && !toolBusy && front !== undefined) {
    desk.close(front);
    showToolState();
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
for (const button of trackModeButtons) {
  button.addEventListener('click', () => {
    tools.setTrackMode(button.dataset['trackMode'] as TrackMode);
    showToolState();
  });
}
for (const button of vehicleButtons) {
  button.addEventListener('click', () => {
    tools.setVehicle(button.dataset['vehicle'] as VehicleMode);
    showToolState();
  });
}

function currentProfile(): Periods {
  return state.lastOutput?.transit.profile ?? [1, 1, 1, 1];
}

serviceButton.addEventListener('click', () => {
  state.profileOpen = !state.profileOpen;
  profilePanel.hidden = !state.profileOpen;
  serviceButton.classList.toggle('active', state.profileOpen);
  showProfile();
});
for (const row of profilePanel.querySelectorAll<HTMLElement>('[data-period]')) {
  const period = Number(row.dataset['period']);
  for (const [cls, steps] of [
    ['.down', -1],
    ['.up', 1],
  ] as const) {
    row.querySelector(cls)?.addEventListener('click', () => {
      sendCommands([stepProfile(currentProfile(), period, steps)]);
    });
  }
}

for (const button of overlayButtons) {
  button.addEventListener('click', () => {
    const value = button.dataset['overlay'] ?? '';
    if (isOverlay(value)) {
      setOverlay(state.overlay === value ? undefined : value);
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
    link.download = `neon-transit-tick-${String(state.tick)}.json`;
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
      setSpeed(state.speed);
    }, reportError);
});

function reportError(error: unknown): void {
  showError(error instanceof Error ? error.message : String(error));
}

window.addEventListener('resize', resize);
requestAnimationFrame(frame);
start().catch(reportError);
