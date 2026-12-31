import type { LampStyle, LightSpec } from '@neon-transit/assets';
import { HEX, light, SIGN_INTENSITY } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab, ROAD_TYPE, StreetFlag, StreetKind } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import type { Station } from '@neon-transit/roadlab/math.ts';
import { types } from '@neon-transit/roadlab/network.ts';

/**
 * Street lamps along every street, and the pools of light they throw. A lamp
 * stands on the pavement just behind the kerb of Road Lab's street, with its
 * arm over the road; boulevards get double lamps down the planted middle. Old-core streets get sodium lanterns, newer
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
  /**
   * Thrown by a lit face (a sign) rather than a lamp overhead: it lands only
   * in front of the face, peaks a little way out and spreads and dims the
   * higher the face is mounted. (x, y) is under the face's centre.
   */
  readonly face?: PoolFace;
}

/** Where a face that throws a pool is and which way it looks, city space. */
export interface PoolFace {
  /** Height of the face's centre, metres (the ground under it is found in the bake). */
  readonly z: number;
  /** Unit, out of the face. */
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

/**
 * A lit face as the road's reflections need it: where it is, which way it
 * looks, its size and how bright it is, city space (z up).
 */
export interface SignSource {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly width: number;
  readonly height: number;
  /** Linear RGB times intensity: what the face throws in all. */
  readonly color: readonly [number, number, number];
  /** Linear RGB: the face's mean brightness, glyph gaps included, as a mirror would show it. */
  readonly radiance: readonly [number, number, number];
  /** Metres to zero. */
  readonly range: number;
}

/** Spacing in metres and where lamps go, by street kind. */
const LAYOUT: Readonly<
  Record<StreetKind, { spacing: number; sides: 'one' | 'alternate' | 'both' | 'middle' }>
> = {
  [StreetKind.lane]: { spacing: 26, sides: 'one' },
  [StreetKind.street]: { spacing: 30, sides: 'alternate' },
  [StreetKind.avenue]: { spacing: 32, sides: 'both' },
  [StreetKind.boulevard]: { spacing: 34, sides: 'middle' },
  [StreetKind.sixLane]: { spacing: 38, sides: 'both' },
};

/** Lanes and streets this close to the old core get lanterns. */
const CORE_RADIUS = 650;
/** Keep lamps this far from where a street's own stretch ends at a junction or bend. */
const END_GAP = 4;
/** Lamp posts stand this far out from the kerb, on the pavement. */
const KERB_SETBACK = 0.5;
/** A street this far above the ground is on a deck: its lamps light the deck, not the ground. */
const DECK_HEIGHT = 2;
/** Pavement and kerb tops above the road line, as Road Lab draws them. */
const KERB_TOP = 0.15;

export function placeLamps(city: City): Lamp[] {
  const lamps: Lamp[] = [];
  const coreX = city.centres.x[0] ?? city.size / 2;
  const coreY = city.centres.y[0] ?? city.size / 2;
  const { network, layout } = cityRoads(city);
  const { edges } = city;
  for (let e = 0; e < edges.from.length; e++) {
    const rows = layout.streets[e]?.rows ?? [];
    const first = rows[0];
    const last = rows.at(-1);
    if (
      ((edges.flags[e] ?? 0) & StreetFlag.path) !== 0 ||
      first === undefined ||
      last === undefined
    ) {
      continue;
    }
    const kind = (edges.kind[e] ?? 0) as StreetKind;
    const { spacing, sides } = LAYOUT[kind];
    const usable = last.s - first.s - 2 * END_GAP;
    if (usable < 0) {
      continue;
    }
    const count = Math.max(1, Math.round(usable / spacing));
    const field = roadField(network, layout, e);
    const out = types[ROAD_TYPE[kind]].half + KERB_SETBACK;
    const middle = fromRoadLab(atDistance(rows, first.s + (last.s - first.s) / 2).p);
    const fromCore = Math.hypot(middle.x - coreX, middle.y - coreY);
    const core = kind <= StreetKind.street && fromCore < CORE_RADIUS;
    // Sodium in and around the old core, LED further out.
    const sodium = core || fromCore < CORE_RADIUS * 1.6;
    for (let k = 0; k < count; k++) {
      const row = atDistance(rows, first.s + END_GAP + ((k + 0.5) * usable) / count);
      // The street's direction and its left, in city space (Road Lab's y runs south).
      const dx = row.dir.x;
      const dy = -row.dir.y;
      const centre = fromRoadLab(row.p);
      const h = field.at(row.p);
      const deck = h - field.ground(row.p) > DECK_HEIGHT;
      const put = (side: number, style: LampStyle): void => {
        const x = centre.x - dy * out * side;
        const y = centre.y + dx * out * side;
        // The arm (local +y) points back across the road, toward -side times the left.
        lamps.push({
          x,
          y,
          z: h + KERB_TOP,
          rotation: Math.atan2(-dy * side, -dx * side),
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
        case 'middle':
          // On the boulevard's planted middle, heads either side.
          lamps.push({
            ...centre,
            z: h + KERB_TOP,
            rotation: Math.atan2(dy, dx),
            style: 'double',
            sodium,
            deck,
          });
          break;
      }
    }
  }
  return lamps;
}

/** The station `s` metres along a street's rows. */
function atDistance(rows: readonly Station[], s: number): Station {
  const i = Math.max(
    1,
    rows.findIndex((row) => row.s >= s),
  );
  const a = rows[i - 1] ?? rows[0];
  const b = rows[i] ?? a;
  if (a === undefined || b === undefined) {
    return { t: 0, s: 0, p: { x: 0, y: 0 }, dir: { x: 1, y: 0 } };
  }
  const u = b.s === a.s ? 0 : Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s)));
  return {
    t: a.t + (b.t - a.t) * u,
    s,
    p: { x: a.p.x + (b.p.x - a.p.x) * u, y: a.p.y + (b.p.y - a.p.y) * u },
    dir: a.dir,
  };
}

/** Where a lamp's light lands: one pool per head, on the road under it. */
export function lampPools(lamps: readonly Lamp[]): Pool[] {
  const out: Pool[] = [];
  for (const lamp of lamps) {
    // Pools a paler amber than the lamp head: sodium's full orange over a whole pool flattened
    // the street into one colour.
    const [r, g, b] = light(lamp.sodium ? POOL_SODIUM : HEX.led, lamp.sodium ? 0.7 : 0.45);
    const reach = lamp.style === 'lantern' ? [0] : lamp.style === 'arm' ? [2] : [2.2, -2.2];
    const ux = -Math.sin(lamp.rotation);
    const uy = Math.cos(lamp.rotation);
    for (const k of reach) {
      out.push({
        x: lamp.x + ux * k,
        y: lamp.y + uy * k,
        radius: lamp.style === 'lantern' ? 10 : 16,
        color: [r, g, b],
        ...(lamp.deck ? { deck: lamp.z } : {}),
      });
    }
  }
  return out;
}

/**
 * How much of a lit face's intensity lands in its pool: a shop sign of
 * about 100 peaks near half a street lamp's pool, a couple of metres out.
 */
export const SIGN_SPILL = 0.25;

/** A sodium pool's colour: the lamp's amber, paler. */
const POOL_SODIUM = 0xffa860;

/**
 * Warm faces (lit shop rooms, amber signs) spill this much more than SIGN_SPILL, and cold
 * saturated ones (cyan, blue, magenta) this much less: the street reads warm at its feet, with
 * neon as accents rather than washes.
 */
const WARM_SPILL = 3.6;
const COLD_SPILL = 0.35;

/** 1 for a warm colour (red well over blue, green not far behind), 0 for a cold one. */
function warmth([r, g, b]: readonly [number, number, number]): number {
  const top = Math.max(r, g, b, 1e-6);
  const redOverBlue = (r - b) / top;
  const greenShare = g / Math.max(r, 1e-6);
  return (
    Math.min(1, Math.max(0, (redOverBlue - 0.15) / 0.35)) *
    Math.min(1, Math.max(0, (greenShare - 0.3) / 0.3))
  );
}

export interface LightPoolOptions {
  /** Pools under signs and other lit faces; off, only the lamps' pools. Default on. */
  readonly signs?: boolean;
}

/**
 * Pools under the buildings' own lights: door lamps on the ground below
 * them, signs on the ground in front of them.
 */
export function lightPools(lights: readonly LightSpec[], options: LightPoolOptions = {}): Pool[] {
  const signs = options.signs ?? true;
  const out: Pool[] = [];
  for (const spec of lights) {
    const [x, y, z] = spec.position;
    const area = spec.area;
    if (area !== undefined) {
      if (!signs) {
        continue;
      }
      const w = warmth(spec.color);
      const k = spec.intensity * SIGN_SPILL * (COLD_SPILL + (WARM_SPILL - COLD_SPILL) * w);
      // Warm spill lands amber, not cream: a white pool at a shop's foot read as a floodlight.
      const tone = [1, 1 - 0.15 * w, 1 - 0.55 * w] as const;
      const [nx, ny, nz] = area.normal;
      out.push({
        x,
        y,
        radius: spec.range,
        color: [
          spec.color[0] * k * tone[0],
          spec.color[1] * k * tone[1],
          spec.color[2] * k * tone[2],
        ],
        face: { z, nx, ny, nz },
      });
      continue;
    }
    const k = Math.min(0.6, spec.intensity / 200);
    out.push({
      x,
      y,
      radius: spec.range,
      color: [spec.color[0] * k, spec.color[1] * k, spec.color[2] * k],
    });
  }
  return out;
}

/** The lit faces among some lights, for reflections; in the order given. */
export function signSources(lights: readonly LightSpec[]): SignSource[] {
  const out: SignSource[] = [];
  for (const spec of lights) {
    const area = spec.area;
    if (area === undefined) {
      continue;
    }
    const [r, g, b] = spec.color;
    const k = spec.intensity;
    // Intensity over area is the face's mean brightness (as SIGN_INTENSITY made it), less its units.
    const m = k / (Math.max(1e-6, area.width * area.height) * SIGN_INTENSITY);
    out.push({
      x: spec.position[0],
      y: spec.position[1],
      z: spec.position[2],
      nx: area.normal[0],
      ny: area.normal[1],
      nz: area.normal[2],
      width: area.width,
      height: area.height,
      color: [r * k, g * k, b * k],
      radiance: [r * m, g * m, b * m],
      range: spec.range,
    });
  }
  return out;
}
