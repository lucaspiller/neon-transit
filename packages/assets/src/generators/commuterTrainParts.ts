import { Matrix4 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { box, cylinder, loft } from '../kit/shapes.ts';
import { HEX, scale, srgb } from '../palette.ts';
import type { Random } from '../random.ts';
import { ALONG_X } from './doors.ts';
import { solidTube } from './vehicle-tube.ts';

/** Shared with commuterTrain.ts: the body's underside and roof, metres above the rail head. */
export const ZB = 0.62;
export const ZT = 4.15;
export const SILVER = 0xc4c9d0;
const GAUGE_HALF = 0.7175;
const WHEEL_R = 0.46;

export function pick<T>(list: readonly T[], i: number): T {
  const value = list[i];
  if (value === undefined) {
    throw new Error(`commuterTrain: no item ${String(i)}`);
  }
  return value;
}

/** A cylinder with its axis along y, centred on (x, y, z). */
export function axleCylinder(
  r: number,
  len: number,
  paint: Paint,
  seg: number,
  rTop = r,
): MeshData {
  const out = new MeshData();
  out.append(cylinder(r, len, paint, seg, rTop), axisY(len));
  return out;
}

function axisY(len: number): Matrix4 {
  // z (0..len) becomes y (len/2..-len/2): centred.
  return new Matrix4()
    .makeRotationX(Math.PI / 2)
    .premultiply(new Matrix4().makeTranslation(0, len / 2, 0));
}

export function at(x: number, y: number, z: number, m: Matrix4): Matrix4 {
  return place(x, y, z).multiply(m);
}

/** One bogie, centred on x, rail head at z = 0: wheelsets, frame, springs, dampers, motors, brake and collector gear. */
export function bogie(
  b: AssetBuilder,
  x: number,
  powered: boolean,
  collector: boolean,
  simple = false,
): void {
  if (simple) {
    // Standard: a dark frame, a bolster and eight plain wheels.
    const frame: Paint = { color: srgb(0x23262c) };
    const wheel: Paint = { color: srgb(0x6d737b) };
    for (const ax of [-1.25, 1.25]) {
      b.add('metal', axleCylinder(WHEEL_R, 1.55, wheel, 6), at(x + ax, 0, WHEEL_R, new Matrix4()));
    }
    b.add('metal', box(0.5, 2.0, 0.26, frame), place(x, 0, 0.4));
    return;
  }
  const steel: Paint = { color: srgb(0x5b6169) };
  const frame: Paint = { color: srgb(0x23262c) };
  const wheel: Paint = { color: srgb(0x8d939b) };
  const rubber: Paint = { color: srgb(HEX.rubber) };
  for (const ax of [-1.25, 1.25]) {
    for (const s of [-1, 1]) {
      const y = s * (GAUGE_HALF + 0.03);
      // Tread with a flange, and a dark web disc on the outside.
      b.add('metal', axleCylinder(WHEEL_R, 0.15, wheel, 8), at(x + ax, y, WHEEL_R, new Matrix4()));
      b.add(
        'rubber',
        axleCylinder(0.34, 0.03, rubber, 6),
        at(x + ax, y + s * 0.09, WHEEL_R, new Matrix4()),
      );
    }
  }
  // Side frames, bolster and the motor.
  for (const s of [-1, 1]) {
    b.add('metal', box(3.3, 0.2, 0.3, frame), place(x, s * 0.97, 0.4));
  }
  b.add('metal', box(0.5, 2.0, 0.26, frame), place(x, 0, 0.4));
  if (powered) {
    b.add('metal', axleCylinder(0.24, 0.62, frame, 6), at(x, 0, WHEEL_R + 0.02, new Matrix4()));
  }
  if (collector) {
    for (const s of [-1, 1]) {
      b.add('rubber', box(0.14, 0.62, 0.07, rubber), place(x - 1.0, s * 1.25, 0.46));
      b.add('metal', box(0.4, 0.2, 0.05, steel), place(x - 1.0, s * 1.58, 0.14));
    }
  }
}

/** Equipment boxes and dark skirt panels along the underframe between the bogies, hung close under the floor. */
export function underframe(
  b: AssetBuilder,
  random: Random,
  _from: number,
  _to: number,
  simple = false,
): void {
  const grey = [0x59606a, 0x4c525b, 0x626972];
  const dark: Paint = { color: srgb(0x15171b) };
  const slots: [number, number, boolean][] = [
    [-5.9, 1.8, true],
    [-2.45, 1.9, true],
    [0, 2.7, false],
    [2.45, 1.9, true],
    [5.9, 1.8, true],
  ];
  slots.forEach(([x, len, equipment], i) => {
    if (simple && !(i === 1 || i === 3)) {
      return;
    }
    if (equipment) {
      const l = len - random.range(0, 0.15);
      const hgt = 0.5 + random.range(0, 0.04);
      b.add(
        'metal',
        box(l, 2.8, hgt, { color: srgb(pick(grey, i % grey.length)) }, 0.03),
        place(x, 0, ZB - hgt + 0.03),
      );
    } else {
      if (!simple) {
        for (const s of [-1, 1]) {
          b.add('rubber', box(len, 0.05, 0.36, dark), place(x, s * 1.42, ZB - 0.33));
        }
      }
      b.add(
        'metal',
        cylinder(0.2, len - 0.3, { color: srgb(0x6c727a) }, 6),
        place(x - (len - 0.3) / 2, 0, ZB - 0.27).multiply(new Matrix4().makeRotationY(Math.PI / 2)),
      );
    }
  });
  if (!simple) {
    b.add('rubber', box(13.6, 0.3, 0.1, dark), place(0, 0, ZB - 0.12));
  }
}

/** A smooth roof fairing over equipment, swept at both ends, from x0 to x1. */
export function fairing(
  b: AssetBuilder,
  x0: number,
  x1: number,
  half: number,
  height: number,
  paint: Paint,
  simple = false,
): void {
  const len = x1 - x0;
  const profile = simple
    ? ([
        [0, 0.3, 0.12],
        [0.12, 0.85, 0.8],
        [0.88, 0.85, 0.8],
        [1, 0.3, 0.12],
      ] as const)
    : ([
        [0, 0.3, 0.12],
        [0.05, 0.62, 0.5],
        [0.14, 0.92, 0.9],
        [0.3, 1, 1],
        [0.7, 1, 1],
        [0.86, 0.92, 0.9],
        [0.95, 0.62, 0.5],
        [1, 0.3, 0.12],
      ] as const);
  const outline = (w: number, h: number): [number, number][] =>
    simple
      ? [
          [-half * w, 0],
          [half * w, 0],
          [half * 0.6 * w, h * height],
          [-half * 0.6 * w, h * height],
        ]
      : [
          [-half * w, 0],
          [half * w, 0],
          [half * 0.8 * w, 0.5 * h * height],
          [half * 0.4 * w, h * height],
          [-half * 0.4 * w, h * height],
          [-half * 0.8 * w, 0.5 * h * height],
        ];
  const rings = profile.map(([f, w, h]) => ({ polygon: outline(w, h), z: f * len }));
  const seam: Paint = { color: srgb(0x30343b) };
  b.add(
    'paint',
    loft(rings, paint, { top: true, bottom: true }),
    place(x0, 0, ZT - 0.03).multiply(ALONG_X),
  );
  // A dark seam round the foot, and louvres along the crest.
  for (const s of simple ? [] : [-1, 1]) {
    b.add(
      'rubber',
      box(len * 0.82, 0.03, 0.045, seam),
      place(x0 + len / 2, s * (half + 0.004), ZT - 0.02),
    );
  }
  const n = 0;
  for (let k = 0; k < n; k++) {
    b.add(
      'rubber',
      box(0.07, half * 0.62, 0.012, seam),
      place(x0 + len * (0.22 + (0.56 * (k + 0.5)) / n), 0, ZT - 0.03 + height + 0.002),
    );
  }
}

export interface CommuterPantographOptions {
  /** 0 lowered and stowed (the default), 1 fully raised. */
  readonly raise?: number;
  /** Panto reach and height: arm length, metres. */
  readonly arm?: number;
  /** Standard detail: the well, a base frame and a flat arm only. */
  readonly simple?: boolean;
}

/**
 * A single-arm pantograph and the roof well it lies in, centred on the well, at the roof's height (z = 0
 * is the roof), facing +x. `raise` moves the arm from stowed (0) to up (1); metal and rubber only. No wire is drawn.
 */
export function commuterPantograph(options: CommuterPantographOptions = {}): AssetBuild {
  const raise = Math.min(1, Math.max(0, options.raise ?? 0));
  const arm = options.arm ?? 1.5;
  const b = new AssetBuilder();
  const steel: Paint = { color: srgb(0x6d737b) };
  const dark: Paint = { color: srgb(HEX.rubber) };
  const porcelain: Paint = { color: srgb(0x9aa0a8) };
  const rim: Paint = { color: scale(srgb(SILVER), 0.9) };
  if (options.simple === true) {
    b.add('rubber', box(3.0, 1.7, 0.02, dark), place(0, 0, 0));
    b.add('metal', box(2.1, 1.1, 0.08, steel), place(0, 0, 0.06));
    b.add('metal', box(1.6, 0.4, 0.05, steel), place(-0.1, 0, 0.12 + 0.1 * raise));
    return b.build();
  }
  // The well: a dark pan with a silver coaming round it.
  b.add('rubber', box(3.0, 1.7, 0.02, dark), place(0, 0, 0.0));
  for (const s of [-1, 1]) {
    b.add('paint', box(3.2, 0.12, 0.05, rim, 0.015), place(0, s * 0.9, 0));
    b.add('paint', box(0.12, 1.92, 0.05, rim, 0.015), place(s * 1.55, 0, 0));
  }
  // Base frame on four insulators.
  for (const sx of [-0.85, 0.85]) {
    for (const sy of [-0.5, 0.5]) {
      b.add('metal', cylinder(0.06, 0.06, porcelain, 8, 0.05), place(sx, sy, 0.02));
      for (const k of [0.07, 0.11]) {
        b.add('metal', cylinder(0.085, 0.015, porcelain, 8), place(sx, sy, 0.02 + k * 0.4));
      }
    }
  }
  for (const sy of [-0.5, 0.5]) {
    b.add('metal', box(2.1, 0.08, 0.07, steel), place(0, sy, 0.08));
  }
  for (const sx of [-0.85, 0.85]) {
    b.add('metal', box(0.08, 1.08, 0.07, steel), place(sx, 0, 0.08));
  }
  // The arm: lower arm leans forward, upper arm back.
  const pivot: Vec3 = [-0.35, 0, 0.17];
  const a1 = 0.02 + raise;
  const a2 = a1 * 0.9 + 0.02;
  const knee: Vec3 = [pivot[0] + arm * Math.cos(a1), 0, pivot[2] + arm * Math.sin(a1)];
  const head: Vec3 = [knee[0] - arm * Math.cos(a2), 0, knee[2] + arm * Math.sin(a2)];
  for (const s of [-1, 1]) {
    b.add(
      'metal',
      solidTube(
        [
          [pivot[0], s * 0.24, pivot[2]],
          [knee[0], s * 0.24, knee[2]],
        ],
        0.036,
        steel,
        6,
      ),
    );
    b.add(
      'metal',
      solidTube(
        [
          [pivot[0], s * 0.24, pivot[2]],
          [pivot[0], s * 0.5, 0.2],
        ],
        0.02,
        steel,
        4,
      ),
    );
  }
  b.add(
    'metal',
    solidTube(
      [
        [knee[0], -0.24, knee[2]],
        [knee[0], 0.24, knee[2]],
      ],
      0.034,
      steel,
      6,
    ),
  );
  b.add(
    'metal',
    solidTube(
      [
        [knee[0], 0, knee[2] + 0.05],
        [head[0], 0, head[2] + 0.02],
      ],
      0.032,
      steel,
      6,
    ),
  );
  b.add('metal', axleCylinder(0.05, 0.6, steel, 8), at(pivot[0], 0, pivot[2], new Matrix4()));
  // Actuator: the air bag that holds it down (or pushes it up).
  b.add(
    'metal',
    solidTube(
      [
        [pivot[0] + 0.25, 0, 0.12],
        [pivot[0] + 0.7, 0, pivot[2] + 0.7 * Math.tan(a1) * 0.7],
      ],
      0.026,
      porcelain,
      5,
    ),
  );
  // Collector head: a bar with two carbon strips and horns at both ends.
  const hz = head[2] + 0.06;
  b.add('metal', box(0.14, 1.9, 0.045, steel), place(head[0], 0, hz));
  for (const dx of [-0.045, 0.045]) {
    b.add('rubber', box(0.035, 1.7, 0.03, dark), place(head[0] + dx, 0, hz + 0.045));
  }
  for (const s of [-1, 1]) {
    b.add('rubber', box(0.12, 0.08, 0.06, dark), place(head[0], s * 0.98, hz));
  }
  return b.build();
}
