import './style.css';
import { StreetIndex } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { MapOverlay } from '@neon-transit/render-map';
import { createMapView } from '@neon-transit/render-map';
import type { CityPoint } from './city/view.ts';
import { CityView, ground } from './city/view.ts';
import { DraftPlanner } from './draft-route.ts';
import { reportError } from './main.ts';
import type { Mode } from './game-state.ts';
import { MODES, state, tools } from './game-state.ts';
import {
  canvas,
  canvas3d,
  errorBox,
  modeButtons,
  overlayButtons,
  speedButtons,
} from './game-dom.ts';
import { call, send } from './game-worker.ts';
import { showAgents, showToolState } from './game-show.ts';
import { cityOverlay } from './game-url.ts';

export function resize(): void {
  state.view?.resize(window.innerWidth, window.innerHeight);
  state.city3d?.resize(window.innerWidth, window.innerHeight);
  state.dirty = true;
}

/**
 * Where the 3D camera starts: looking north-ish at what the map has in the
 * middle of the screen, from far enough out to see about as much. Without a
 * map (the game opens in the city), where the map would open: on the focus,
 * or on the whole city.
 */
export function poseFromMap(city: City): { eye: CityPoint; target: CityPoint } {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const centre = state.view?.screenToWorld(w / 2, h / 2) ??
    state.focus ?? { x: city.size / 2, y: city.size / 2 };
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
export async function cityView(): Promise<CityView> {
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
export async function buildCity3d(city: City): Promise<void> {
  if (state.building?.city !== city) {
    // With the view made, straight away: the scene's workers get the city
    // before whatever the caller does next (the map view) takes the thread.
    const made = state.city3d;
    // One build at a time: a city edited while one is building waits its turn.
    const before = state.building?.over === false ? state.building.done : undefined;
    const building = {
      city,
      done:
        before !== undefined
          ? before.catch(() => undefined).then(async () => buildOn(await cityView(), city))
          : made === undefined
            ? cityView().then(async (view3d) => buildOn(view3d, city))
            : buildOn(made, city),
      over: false,
    };
    state.building = building;
    void building.done.finally(() => {
      building.over = true;
    });
  }
  return state.building.done;
}

export async function buildOn(view3d: CityView, city: City): Promise<void> {
  view3d.setOverlay(cityOverlay(state.overlay));
  // A city the simulation edited (a depot's road) patches the scene shown, materials and all;
  // its outputs are shown on it meanwhile.
  const patching = state.keepPose ? view3d.editCity(city) : undefined;
  if (patching === undefined) {
    await view3d.setCity(city);
  }
  state.city3dFor = city;
  if (state.lastOutput !== undefined) {
    view3d.setSim(state.lastOutput);
  }
  view3d.resize(window.innerWidth, window.innerHeight);
  // A city the simulation edited is the same place: the camera stays where it was.
  if (state.keepPose) {
    state.keepPose = false;
  } else {
    const pose = poseFromMap(city);
    view3d.look(pose.eye, pose.target);
  }
  if (patching === undefined) {
    await view3d.warmDetail();
    await view3d.renderer.compileAsync(view3d.scene, view3d.camera);
  } else {
    await patching;
  }
  if (state.lastOutput !== undefined) {
    showAgents(state.lastOutput);
  }
}

export async function setMode(next: Mode): Promise<void> {
  if (!MODES.includes(next)) {
    throw new Error(`Unknown mode "${next}" (known: ${MODES.join(', ')})`);
  }
  if (next === 'city' && state.currentCity !== undefined && state.city3dFor !== state.currentCity) {
    await buildCity3d(state.currentCity);
  }
  if (next === 'map' && state.view === undefined && state.currentCity !== undefined) {
    showMap(state.currentCity);
    // The draft, selection and open lots the tools set while there was no map.
    showToolState();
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

export function setSpeed(value: number): void {
  state.speed = value;
  send({ type: 'setSpeed', speed: state.speed });
  for (const button of speedButtons) {
    button.classList.toggle('active', Number(button.dataset['speed']) === state.speed);
  }
}

export function setOverlay(value: MapOverlay | undefined): void {
  state.overlay = value;
  state.view?.setOverlay(state.overlay ?? 'landuse');
  state.city3d?.setOverlay(cityOverlay(state.overlay));
  for (const button of overlayButtons) {
    button.classList.toggle('active', button.dataset['overlay'] === state.overlay);
  }
  state.dirty = true;
}

export function showError(message: string): void {
  document.documentElement.dataset['error'] = message;
  errorBox.textContent = message;
  errorBox.hidden = false;
}

/**
 * The current city's planner. It takes a quarter of a second to make, so
 * start-up leaves it till the first line or a quiet moment after.
 */
export function draftPlanner(): DraftPlanner | undefined {
  if (state.planner === undefined && state.currentCity !== undefined) {
    state.planner = new DraftPlanner(state.currentCity);
  }
  return state.planner;
}

/**
 * Shows the worker's new city: its map view in the map. In the city, or with `in3d` (the game
 * opens in the city once loaded), the map is left till it is first switched to (setMode): it
 * costs a third of a second of street layers and its WebGL context's memory.
 */
export function show(city: City, generateMs: number | null, in3d = false): void {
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
  state.view = undefined;
  if (state.mode === 'map' && !in3d) {
    showMap(city);
  }
  if (state.mode === 'city') {
    void setMode('city').catch(reportError);
  }
}

/** Builds the map view of `city`. */
function showMap(city: City): void {
  state.view = createMapView(canvas, city);
  state.view.setOverlay(state.overlay ?? 'landuse');
  state.view.setFocus(state.focus);
  if (state.lastOutput !== undefined) {
    state.view.setSim(state.lastOutput);
  }
  resize();
}

/**
 * The simulation edited its city (a depot's road cut into a street, see
 * DepotJunction): shows the new one the way a load does, with the camera where
 * it was, and drops what pointed at the old one's streets.
 */
export function replaceCity(city: City): void {
  state.keepPose = state.city3dFor !== undefined;
  state.lastHover = undefined;
  // Its arrays are per street of the old city; the output that goes with this one is next.
  state.lastOutput = undefined;
  tools.cityChanged();
  if (state.mode === 'city') {
    // Before the map view takes the thread: the 3D scene's workers start on the new city.
    void buildCity3d(city).catch(reportError);
  }
  show(city, state.citySummary?.generateMs ?? null);
}

/** Loads save text into the worker and shows its city; `in3d` as `generate` takes it. */
export async function load(text: string, in3d = false): Promise<number> {
  state.keepPose = false;
  const loaded = await call('load', { text });
  show(loaded.city, null, in3d);
  return loaded.tick;
}

/**
 * Generates the seed's city (or builds a test map) in the worker and shows it.
 * With `in3d`, starts building the 3D city as soon as the city arrives,
 * while the worker makes the simulation.
 */
export async function generate(
  seed: number,
  map: string | undefined,
  population: number | undefined,
  in3d: boolean,
): Promise<number> {
  const generating = call('generate', { seed, map });
  const populating = call('populate', { population });
  const { city, generateMs } = await generating;
  const built = in3d ? buildCity3d(city) : undefined;
  show(city, generateMs, in3d);
  const { tick: populated } = await populating;
  // Failures surface where start-up switches to the city and waits for it.
  built?.catch(() => undefined);
  return populated;
}
