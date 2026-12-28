import type { LampStyle, LightSpec } from '@neon-transit/assets';
import { HEX, light } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { StreetFlag, StreetKind } from '@neon-transit/core';
import { halfWidth, isBridge, surfaceAt } from './streets.ts';

/**
 * Street lamps along every street, and the pools of light they throw. A lamp
 * stands at the pavement edge with its arm over the road; boulevards get
 * double lamps down the middle. Old-core streets get sodium lanterns, newer
 * ones arms, mostly cold LED.
 */

export interface Lamp {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Radians about z; the lamp's arm points along local +y. */
  readonly rotation: number;
  readonly style: LampStyle;
  readonly sodium: boolean;
  /** Stands on a bridge deck rather than the ground. */
  readonly deck: boolean;
}

/** A pool of light on the ground: an additive disc, brightest in the middle. */
export interface Pool {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  /** Linear RGB times strength. */
  readonly color: readonly [number, number, number];
  /** Height of the surface it lands on when that isn't the ground (bridge decks). */
  readonly deck?: number;
}

/** Spacing in metres and where lamps go, by street kind. */
const LAYOUT: Readonly<
  Record<StreetKind, { spacing: number; sides: 'one' | 'alternate' | 'both' | 'middle' }>
> = {
  [StreetKind.lane]: { spacing: 26, sides: 'one' },
  [StreetKind.street]: { spacing: 30, sides: 'alternate' },
  [StreetKind.avenue]: { spacing: 32, sides: 'both' },
  [StreetKind.boulevard]: { spacing: 34, sides: 'middle' },
  [StreetKind.arterial]: { spacing: 38, sides: 'both' },
};

/** Lanes and streets this close to the old core get lanterns. */
const CORE_RADIUS = 650;
/** Keep lamps this far from junctions. */
const END_GAP = 7;

export function placeLamps(city: City): Lamp[] {
  const lamps: Lamp[] = [];
  const coreX = city.centres.x[0] ?? city.size / 2;
  const coreY = city.centres.y[0] ?? city.size / 2;
  const { nodes, edges } = city;
  for (let e = 0; e < edges.from.length; e++) {
    if (((edges.flags[e] ?? 0) & StreetFlag.stairs) !== 0) {
      continue;
    }
    const a = edges.from[e] ?? 0;
    const b = edges.to[e] ?? 0;
    const ax = nodes.x[a] ?? 0;
    const ay = nodes.y[a] ?? 0;
    const bx = nodes.x[b] ?? 0;
    const by = nodes.y[b] ?? 0;
    const length = Math.hypot(bx - ax, by - ay);
    const kind = (edges.kind[e] ?? 0) as StreetKind;
    const { spacing, sides } = LAYOUT[kind];
    const usable = length - 2 * END_GAP;
    if (usable < 0) {
      continue;
    }
    const count = Math.max(1, Math.round(usable / spacing));
    const nx = -(by - ay) / length;
    const ny = (bx - ax) / length;
    const w = halfWidth(city, e) - 0.7;
    const midX = (ax + bx) / 2;
    const midY = (ay + by) / 2;
    const fromCore = Math.hypot(midX - coreX, midY - coreY);
    const core = kind <= StreetKind.street && fromCore < CORE_RADIUS;
    // Sodium in and around the old core, LED further out.
    const sodium = core || fromCore < CORE_RADIUS * 1.6;
    const deck = isBridge(city, e);
    for (let k = 0; k < count; k++) {
      const t = (END_GAP + ((k + 0.5) * usable) / count) / length;
      const cx = ax + (bx - ax) * t;
      const cy = ay + (by - ay) * t;
      const put = (side: number, style: LampStyle): void => {
        const x = cx + nx * w * side;
        const y = cy + ny * w * side;
        // Local +y should point back across the road: toward -side * normal.
        const dx = -nx * side;
        const dy = -ny * side;
        lamps.push({
          x,
          y,
          z: surfaceAt(city, e, t, x, y),
          rotation: Math.atan2(-dx, dy),
          style,
          sodium: style === 'lantern' || sodium,
          deck,
        });
      };
      switch (sides) {
        case 'one':
          put(1, core ? 'lantern' : 'arm');
          break;
        case 'alternate':
          put(k % 2 === 0 ? 1 : -1, core ? 'lantern' : 'arm');
          break;
        case 'both':
          put(1, 'arm');
          put(-1, 'arm');
          break;
        case 'middle': {
          lamps.push({
            x: cx,
            y: cy,
            z: surfaceAt(city, e, t, cx, cy),
            rotation: Math.atan2(-nx, ny),
            style: 'double',
            sodium,
            deck,
          });
          break;
        }
      }
    }
  }
  return lamps;
}

/** Where a lamp's light lands: one pool per head, on the road under it. */
export function lampPools(lamps: readonly Lamp[]): Pool[] {
  const out: Pool[] = [];
  for (const lamp of lamps) {
    const [r, g, b] = light(lamp.sodium ? HEX.sodium : HEX.led, lamp.sodium ? 0.75 : 0.5);
    const reach = lamp.style === 'lantern' ? [0] : lamp.style === 'arm' ? [2] : [2.2, -2.2];
    const ux = -Math.sin(lamp.rotation);
    const uy = Math.cos(lamp.rotation);
    for (const k of reach) {
      out.push({
        x: lamp.x + ux * k,
        y: lamp.y + uy * k,
        radius: lamp.style === 'lantern' ? 10 : 15,
        color: [r, g, b],
        ...(lamp.deck ? { deck: lamp.z } : {}),
      });
    }
  }
  return out;
}

/** Pools under the buildings' own lights (door lamps), on the ground below them. */
export function lightPools(lights: readonly LightSpec[]): Pool[] {
  return lights.map((spec) => {
    const k = Math.min(0.6, spec.intensity / 200);
    return {
      x: spec.position[0],
      y: spec.position[1],
      radius: spec.range,
      color: [spec.color[0] * k, spec.color[1] * k, spec.color[2] * k],
    };
  });
}
