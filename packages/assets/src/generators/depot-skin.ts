/**
 * What a depot's walls are made of, in the terms the houses' shaders read:
 * brick laid in courses, dressed stone for plinth, cornice and arch, and a
 * grid of hall windows (no curtains) in either. The shed and the yard's walls
 * share these, so they match each other and the houses beside them.
 */
import { WALL_STYLES } from '../facade-dress.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { srgb, usePair } from '../palette.ts';
import type { Skin } from './depot-pen.ts';

/** Red brick of the older civic blocks, a darker one for the piers, pale stone for the trim. */
export const BRICK: Vec3 = srgb(0x6b3a2c);
export const PIER: Vec3 = srgb(0x5a3126);
export const PALE: Vec3 = srgb(0x7c766a);
/** Painted steel: the door frame, railings, masts. */
export const STEEL: Vec3 = srgb(0x222428);

/** The windows of a wall: a bay is `bay` metres wide, a window `winW` of it and `winH` of a storey. */
export interface WindowGrid {
  readonly bay: number;
  readonly storey: number;
  readonly winW: number;
  readonly winH: number;
  /** Where the wall's storeys count from, metres up its uv (0 unless the wall starts higher). */
  readonly ground?: number;
}

/** Of the windows of a hall, the share the shader leaves lit (it lights about 1.15 times this). */
const LIT = 0.62;

/** A wall in `style`, its grid of windows if it has one; `seed` rolls its stains. */
export function skin(
  colour: Vec3,
  style: keyof typeof WALL_STYLES,
  u0: number,
  seed: number,
  grid?: WindowGrid,
): Skin {
  return {
    u0,
    paint: {
      color: colour,
      facade: [grid?.bay ?? 7, grid?.storey ?? 8.5, grid?.ground ?? 0, seed],
      windows: [
        grid?.winW ?? 0,
        grid?.winH ?? 0,
        grid === undefined ? 0 : LIT,
        usePair('industry', 'industry', WALL_STYLES[style]),
      ],
    },
  };
}

/** The yard's own brick and dressed stone, with no windows. */
export const YARD_BRICK = skin(BRICK, 'brick', 0, 11);
export const YARD_STONE = skin(PALE, 'stone', 0, 13);

/**
 * The yard's paving, the grey of a shop's forecourt and the pavement: the paving shader lays its
 * flags, joints and puddles over this colour.
 */
export const PAVING: Paint = { color: srgb(0x363534) };
