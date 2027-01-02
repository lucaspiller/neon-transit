import type { CasterKind } from '@neon-transit/render-3d';
import {
  CASTER_KINDS,
  PCF_TAPS,
  SHADOW_MAPS,
  SunShadow,
  setAo,
  setCaster,
  setShadowTaps,
} from '@neon-transit/render-3d';
import type { CityView } from './view.ts';

/**
 * A/B timing in one page (cityPage.measureAB): a setting is flipped every few frames, shipped,
 * then off, off, shipped, ..., so both sides see the same machine load and the median of the
 * paired differences is what the setting costs. The settings are the debug panel's.
 */

/** Per block of frames, the frame times with the setting as shipped (on) and not (off), ms. */
export interface AbTiming {
  readonly setting: string;
  readonly on: number[][];
  readonly off: number[][];
  readonly onCpu: number[][];
  readonly offCpu: number[][];
}

/** One frame, drawn and waited for: CPU ms submitting it, and total ms with the GPU. */
export type TimedFrame = () => Promise<{ cpuMs: number; totalMs: number }>;

/**
 * `setting` is one of: pass (the shadow pass), shadow (the whole shadow, shaders rebuilt),
 * map:N, taps:N, ao, cast:kind,kind (those stop casting). The function switches it: true is as shipped.
 */
function switchFor(setting: string, view: CityView): (on: boolean) => void {
  const [name = '', arg = ''] = setting.split(':');
  const sun = (): SunShadow => {
    if (SunShadow.current === undefined) {
      throw new Error('measureAB: no sun shadow yet');
    }
    return SunShadow.current;
  };
  switch (name) {
    case 'pass':
      return (on) => {
        sun().setMode(on ? 'on' : 'pass', view.scene);
      };
    case 'shadow':
      return (on) => {
        sun().setMode(on ? 'on' : 'off', view.scene);
      };
    case 'map':
      return (on) => {
        sun().setMapSize(on ? (SHADOW_MAPS[0] ?? 2048) : Number(arg));
      };
    case 'taps':
      return (on) => {
        setShadowTaps(view.scene, on ? (PCF_TAPS[0] ?? 5) : Number(arg));
      };
    case 'ao':
      return (on) => {
        setAo(view.scene, on);
      };
    case 'cast': {
      const kinds = CASTER_KINDS.filter((kind: CasterKind) => arg.split(',').includes(kind));
      return (on) => {
        for (const kind of kinds) {
          setCaster(view.scene, kind, on);
        }
      };
    }
    default:
      throw new Error(`measureAB: unknown setting ${setting}`);
  }
}

export async function measureAB(
  setting: string,
  pairs: number,
  frames: number,
  skip: number,
  view: CityView,
  frame: TimedFrame,
): Promise<AbTiming> {
  const set = switchFor(setting, view);
  const result: AbTiming = { setting, on: [], off: [], onCpu: [], offCpu: [] };
  for (let block = 0; block < pairs * 2; block++) {
    // on, off, off, on, on, off ...: any drift in the load averages out.
    const on = (block + (Math.floor(block / 2) % 2)) % 2 === 0;
    set(on);
    const total: number[] = [];
    const cpu: number[] = [];
    for (let i = -skip; i < frames; i++) {
      const timed = await frame();
      if (i >= 0) {
        cpu.push(timed.cpuMs);
        total.push(timed.totalMs);
      }
    }
    (on ? result.on : result.off).push(total);
    (on ? result.onCpu : result.offCpu).push(cpu);
  }
  set(true);
  return result;
}
