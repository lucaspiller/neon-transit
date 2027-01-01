import './style.css';
import { loadStage } from './loading-screen.ts';
import { nextTickAtTimeOfDay, parseTimeOfDay } from '@neon-transit/core';
import type { CityOverlayName } from '@neon-transit/render-3d';
import { CITY_OVERLAYS, startSceneWorkers } from '@neon-transit/render-3d';
import type { MapOverlay } from '@neon-transit/render-map';
import { MAP_OVERLAYS } from '@neon-transit/render-map';
import type { Mode } from './game-state.ts';
import { MODES, SLOW_SPEEDS, state } from './game-state.ts';
import { hud } from './game-dom.ts';
import { call } from './game-worker.ts';
import { nextFrame } from './game-show.ts';
import {
  cityView,
  draftPlanner,
  generate,
  load,
  setMode,
  setOverlay,
  setSpeed,
} from './game-city.ts';

export interface UrlOptions {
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
export function cityOverlay(value: MapOverlay | undefined): CityOverlayName {
  return (CITY_OVERLAYS as readonly string[]).includes(value ?? '')
    ? (value as CityOverlayName)
    : 'none';
}

export function isOverlay(value: string): value is MapOverlay {
  return (MAP_OVERLAYS as readonly string[]).includes(value);
}

/** The city the game opens without ?seed= or ?save=. */
const DEFAULT_SEED = 42;
/** When a fresh city opens: people are already out, and the morning rush is still to come. */
const START_TIME = parseTimeOfDay('04:00') ?? 0;

export function urlOptions(): UrlOptions {
  const params = new URLSearchParams(window.location.search);
  const tickParam = params.get('tick');
  const timeParam = params.get('time');
  const speedParam = params.get('speed') ?? '1';
  const speedValue = Number(speedParam);
  // Any whole number, for testing (?speed=100); the buttons offer only SPEEDS (game-state.ts).
  if (!(Number.isInteger(speedValue) && speedValue >= 0) && !SLOW_SPEEDS.includes(speedValue)) {
    throw new Error(
      `speed=${speedParam} must be a whole number or one of ${SLOW_SPEEDS.join(', ')}`,
    );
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
  // A small hand-built map for watching traffic (TEST_MAPS in the sim).
  const mapParam = params.get('map');
  let source: UrlOptions['source'];
  if (mapParam !== null) {
    source = { seed: 1, map: mapParam, ...crowd };
  } else if (saveParam !== null) {
    source = { save: saveParam };
  } else {
    // A fresh city, seed 42 without one.
    const seedText = seedParam ?? String(DEFAULT_SEED);
    const seed = Number(seedText);
    if (!/^\d+$/.test(seedText) || seed > 0xffffffff) {
      throw new Error(`seed=${seedText} must be a whole number below 2^32`);
    }
    source = { seed, ...crowd };
    // It starts at 04:00, run there behind the loading screen, so the streets aren't empty.
    if (tickParam === null && timeParam === null) {
      target = (saveTick) => nextTickAtTimeOfDay(saveTick, START_TIME);
    }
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
  const modeParam = params.get('mode') ?? 'city';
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

export async function start(): Promise<void> {
  hud.hidden = new URLSearchParams(window.location.search).get('hud') === '0';
  const options = urlOptions();
  setOverlay(options.overlay);
  state.focus = options.focus;
  if (options.mode === 'city') {
    // The renderer and the scene's threads start while the worker makes the city.
    cityView().catch(() => undefined);
    startSceneWorkers();
  }
  loadStage('generate');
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
    saveTick = await load(await response.text(), options.mode === 'city');
  }
  const target = options.target(saveTick);
  if (target < saveTick) {
    throw new Error(`tick=${String(target)} is before the save's tick ${String(saveTick)}`);
  }
  loadStage('advance');
  await call('advanceTo', { tick: target });
  // The output for `target` arrived before the reply; draw it, then let it reach the screen.
  state.view?.render();
  state.dirty = false;
  loadStage('scene');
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
