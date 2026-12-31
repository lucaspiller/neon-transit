import type { LandUse } from '@neon-transit/core';
import { LAND_USES } from '@neon-transit/core';
import type { Vec3 } from './kit/mesh.ts';

/** An sRGB hex colour as linear RGB, for albedo. */
export function srgb(hex: number): Vec3 {
  const channel = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return [channel((hex >> 16) & 255), channel((hex >> 8) & 255), channel(hex & 255)];
}

/** An sRGB hex colour as linear HDR light at `intensity` times white. */
export function light(hex: number, intensity: number): Vec3 {
  const [r, g, b] = srgb(hex);
  return [r * intensity, g * intensity, b * intensity];
}

export function scale(color: Vec3, k: number): Vec3 {
  return [color[0] * k, color[1] * k, color[2] * k];
}

export function mixColor(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Lit-window colours by land use, matching the 2D map (docs/art/style.md). */
export const USE_HEX: Readonly<Record<LandUse, number>> = {
  homes: 0xffa63d,
  office: 0x24e1ff,
  industry: 0xff4a1c,
  school: 0xd2c4ff,
  retail: 0xff2bd6,
  leisure: 0xb4ff2b,
};

/** A land use's index, as the facade shader reads it. */
export function useIndex(use: LandUse): number {
  return LAND_USES.indexOf(use);
}

/**
 * The facade shader's land-use pair: most windows get `first`, some `second`.
 * `style` is the wall's dressing (WALL_STYLES in facade-dress.ts, 0 plain),
 * carried 64 above the pair.
 */
export function usePair(first: LandUse, second: LandUse = first, style = 0): number {
  return useIndex(first) + 8 * useIndex(second) + 64 * style;
}

/** Named colours from the style bible, as sRGB hex. */
export const HEX = {
  sodium: 0xff9a3c,
  led: 0xcfe6ff,
  sky: 0x141a33,
  asphalt: 0x0a0b12,
  glass: 0x05070d,
  stoneDark: 0x2a2624,
  stoneLight: 0x4a4440,
  concreteDark: 0x2b2e33,
  concreteLight: 0x45494f,
  metal: 0x1b1d22,
  rubber: 0x0b0b0d,
  aircraft: 0xff2020,
} as const;
