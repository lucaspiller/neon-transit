/* eslint-disable @typescript-eslint/explicit-module-boundary-types -- the callbacks are typed by Choice and Toggle */
import type { CasterKind, ShadowMode } from '@neon-transit/render-3d';
import {
  CASTER_KINDS,
  PCF_TAPS,
  SHADOW_MAPS,
  SHADOW_MODES,
  SunShadow,
  knobs,
  setAo,
  setCaster,
  setShadowTaps,
} from '@neon-transit/render-3d';
import type { CityView } from './view.ts';

/**
 * The debug panel's switches for measuring what the daytime shadows and AO cost (the same values
 * as ?shadows=, ?shadowmap=, ?pcf=, ?casters= and ?ao=). They apply on the next frame; the ones
 * that change what the shaders are made of rebuild them, which takes a moment.
 */

/** A checkbox: its label, and how to read and set it on the view. */
export interface Toggle {
  readonly label: string;
  get(view: CityView): boolean;
  set(view: CityView, on: boolean): void;
}

/** A row of buttons, one of which is on. */
export interface Choice {
  readonly label: string;
  readonly options: readonly string[];
  /** The index of the option that is on. */
  get(): number;
  set(view: CityView, index: number): void;
}

const MODE_LABELS: Record<ShadowMode, string> = { on: 'On', pass: 'No pass', off: 'Off' };

const CASTER_LABELS: Record<CasterKind, string> = {
  buildings: 'buildings',
  merged: 'merged buildings',
  lamps: 'lamps',
  forest: 'forest',
  fleets: 'buses and trams',
};

export const PERF_CHOICES: readonly Choice[] = [
  {
    // On; no pass (the map isn't drawn, the shaders still sample it); off (no shadow code at all).
    label: 'Sun shadow',
    options: SHADOW_MODES.map((mode) => MODE_LABELS[mode]),
    get: () => SHADOW_MODES.indexOf(knobs.shadows),
    set: (view, i) => {
      SunShadow.current?.setMode(SHADOW_MODES[i] ?? 'on', view.scene);
    },
  },
  {
    label: 'Shadow map',
    options: SHADOW_MAPS.map(String),
    get: () => SHADOW_MAPS.indexOf(knobs.map),
    set: (_view, i) => {
      SunShadow.current?.setMapSize(SHADOW_MAPS[i] ?? 2048);
    },
  },
  {
    label: 'Shadow taps',
    options: PCF_TAPS.map(String),
    get: () => PCF_TAPS.indexOf(knobs.taps),
    set: (view, i) => {
      setShadowTaps(view.scene, PCF_TAPS[i] ?? 5);
    },
  },
];

export const PERF_TOGGLES: readonly Toggle[] = [
  ...CASTER_KINDS.map((kind): Toggle => ({
    label: `Shadows from ${CASTER_LABELS[kind]}`,
    get: () => knobs.casters.has(kind),
    set: (view, on) => {
      setCaster(view.scene, kind, on);
    },
  })),
  {
    label: 'Building AO',
    get: () => knobs.ao,
    set: (view, on) => {
      setAo(view.scene, on);
    },
  },
];
