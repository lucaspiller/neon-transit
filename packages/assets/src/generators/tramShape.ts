import type { MeshData, Paint } from '../kit/mesh.ts';

/** The windscreen: bottom and top where the first side window's glass ends, and its stations along the nose. */
export const GLASS_LO = 1.23;
export const GLASS_HI = 2.22;
export const A_PILLAR = 0.5 / 2.4;
export const GLASS_FLAT = 0.3;
export const GLASS_END = 0.56;

export const WIDTH = 2.4;
export const CLEARANCE = 0.35;

/** Doorway size, metres. */
export const DOOR_WIDTH = 1.3;
export const DOOR_HEIGHT = 2.15;

export const HALF_WIDTH = WIDTH / 2;
/** Body underside and roof, metres. The roof fairing rises a little above. */
export const ZB = CLEARANCE;
export const ZT = 3.25;
/** The glass band along the sides: bottom and top. */
export const BAND_LOW = 1.15;
export const BAND_HIGH = 2.3;
/** Cab nose: how far it reaches out of the straight car, and the ring stations along it. */
export const NOSE = 2.4;
export const STATIONS = [0, 0.15, 0.3, 0.6, 0.8, 1] as const;
/** The close-up build's finer, rounder stations. */
export const ULTRA_STATIONS = [0, 0.08, 0.15, 0.22, 0.3, 0.45, 0.6, 0.7, 0.8, 0.9, 1] as const;

/** Half-width of the side wall as a share of the full one, at share u of the body's height: skirt, waist, then tumblehome. */
export const WALL_U = [0, 0.1, 0.4, 0.78, 1] as const;
export const WALL_M = [0.8, 0.97, 1, 0.94, 0.76] as const;

export function pick<T>(list: readonly T[], i: number): T {
  const value = list[i];
  if (value === undefined) {
    throw new Error(`tram: no item ${String(i)}`);
  }
  return value;
}

export function wallShare(u: number): number {
  for (let i = 1; i < WALL_U.length; i++) {
    const u1 = pick(WALL_U, i);
    if (u <= u1) {
      const u0 = pick(WALL_U, i - 1);
      const t = (u - u0) / (u1 - u0);
      return pick(WALL_M, i - 1) + (pick(WALL_M, i) - pick(WALL_M, i - 1)) * t;
    }
  }
  return pick(WALL_M, WALL_M.length - 1);
}

/** Half-width of the straight body's side wall at height z. */
export function wallAt(z: number): number {
  return HALF_WIDTH * wallShare((z - ZB) / (ZT - ZB));
}

/**
 * One cross-section of the body, counter-clockwise (x across, y = z up),
 * from share u0 to u1 of its height: `sx` narrows it, `zb` and `zt` are its
 * underside and roof, `grow` pushes it out for a skin over the body, `zOff`
 * moves it down for a section centred on the origin.
 */
export function section(
  sx: number,
  zb: number,
  zt: number,
  u0 = 0,
  u1 = 1,
  grow = 0,
  zOff = 0,
): [number, number][] {
  const us = [u0, ...WALL_U.filter((u) => u > u0 && u < u1), u1];
  const right = us.map(
    (u) =>
      [HALF_WIDTH * sx * wallShare(u) + grow, zb + u * (zt - zb) + grow * u - zOff] as [
        number,
        number,
      ],
  );
  const left = right.map(([x, y]) => [-x, y] as [number, number]).reverse();
  return [...right, ...left];
}

/** The nose's profile at station t (0 at the straight car, 1 at the tip): width share, underside and roof. */
export function noseAt(t: number): { sx: number; zb: number; zt: number } {
  const sx = Math.sqrt(1 - 0.8 * t * t);
  const zb = ZB + 0.3 * t ** 3;
  let zt = ZT;
  if (t > 0.15 && t <= 0.6) {
    const s = (t - 0.15) / 0.45;
    zt = ZT - (ZT - 1.45) * s * (1.35 - 0.35 * s);
  } else if (t > 0.6) {
    zt = 1.45 - 0.5 * ((t - 0.6) / 0.4);
  }
  return { sx, zb, zt };
}

/** A skin on the straight body's side wall, x0 to x1 and z0 to z1, following the tumblehome, off metres proud. */
export function wallSkin(
  mesh: MeshData,
  side: 1 | -1,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  off: number,
  paint: Paint,
): void {
  const stops = [z0, ...WALL_U.map((u) => ZB + u * (ZT - ZB)).filter((z) => z > z0 && z < z1), z1];
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i] ?? z0;
    const c = stops[i + 1] ?? z1;
    const ya = side * (wallAt(a) + off);
    const yc = side * (wallAt(c) + off);
    if (side < 0) {
      mesh.quad([x0, ya, a], [x1, ya, a], [x1, yc, c], [x0, yc, c], paint);
    } else {
      mesh.quad([x1, ya, a], [x0, ya, a], [x0, yc, c], [x1, yc, c], paint);
    }
  }
}
