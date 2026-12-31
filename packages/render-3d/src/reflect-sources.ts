import { HEX, srgb } from '@neon-transit/assets';
import type { Lamp, SignSource } from './lamps.ts';
import type { ReflectSource } from './wet.ts';

/**
 * The static lights wet roads reflect (see wet.ts): street lamp heads and
 * the rectangular sources signs give their LightSpec (`area`). Door lamps
 * and other point lights stay pools only.
 */

/** Lamp head above the lamp's foot, metres, by style; and how far its reflection reaches. */
const HEAD_HEIGHT = { lantern: 4.6, arm: 8.6, double: 8.6 } as const;
const LAMP_REACH = 24;
/** Candela-ish strength of a lamp head as reflected. */
const LAMP_STRENGTH = { sodium: 240, led: 200 } as const;

export function lampSources(lamps: readonly Lamp[]): ReflectSource[] {
  const out: ReflectSource[] = [];
  for (const lamp of lamps) {
    const base = srgb(lamp.sodium ? HEX.sodium : HEX.led);
    const k = lamp.sodium ? LAMP_STRENGTH.sodium : LAMP_STRENGTH.led;
    const color: [number, number, number] = [base[0] * k, base[1] * k, base[2] * k];
    // As lampPools: arms reach over the road, doubles either side of the middle.
    const reach = lamp.style === 'lantern' ? [0] : lamp.style === 'arm' ? [2] : [2.2, -2.2];
    const ux = -Math.sin(lamp.rotation);
    const uy = Math.cos(lamp.rotation);
    for (const r of reach) {
      out.push({
        x: lamp.x + ux * r,
        y: lamp.y + uy * r,
        z: lamp.z + HEAD_HEIGHT[lamp.style],
        // Shines down; a lantern's glass shows the same from every side, near enough.
        normal: [0, 0, -1],
        halfWidth: lamp.style === 'lantern' ? 0.25 : 0.4,
        halfHeight: lamp.style === 'lantern' ? 0.25 : 0.18,
        color,
        reach: LAMP_REACH,
      });
    }
  }
  return out;
}

/** Reach of a sign's reflection per metre of its light's range, and the least. */
const SIGN_REACH = 1.6;
const SIGN_MIN_REACH = 14;
/**
 * And per metre it's mounted above the ground: a high sign's reflection
 * lands further out into the street, the more so the lower the eye.
 */
const SIGN_LIFT_REACH = 2.2;
const SIGN_MAX_REACH = 80;
/** Wide faces reflect as strips this far apart, at most this many, each at most this half wide. */
const STRIP_SPACING = 1.4;
const MAX_STRIPS = 4;
const STRIP_HALF_WIDTH = 0.3;
/** Faces mounted lower than this (shop windows) reflect this share of their light. */
const LOW_FACE = 2.6;
const LOW_FACE_SHARE = 0.7;

/**
 * Signs' lit faces (signSources in lamps.ts) as reflected sources; `ground`
 * gives the ground height under a point.
 */
export function signReflections(
  signs: readonly SignSource[],
  ground: (x: number, y: number) => number = () => 0,
): ReflectSource[] {
  const out: ReflectSource[] = [];
  for (const s of signs) {
    const lift = s.z - ground(s.x, s.y);
    const reach = Math.min(
      SIGN_MAX_REACH,
      Math.max(SIGN_MIN_REACH, s.range * SIGN_REACH, lift * SIGN_LIFT_REACH),
    );
    // A wide face reflects as a few narrow strips across it, each its own streak, rather than
    // one sheet as wide as the face that floods the lane.
    const strips = Math.min(MAX_STRIPS, Math.max(1, Math.round(s.width / STRIP_SPACING)));
    const pitch = s.width / strips;
    // Along the face: its normal turned a quarter about z.
    const flat = Math.hypot(s.nx, s.ny);
    const ax = flat > 1e-6 ? -s.ny / flat : 1;
    const ay = flat > 1e-6 ? s.nx / flat : 0;
    // Shop windows, low and wide, smear more softly than the signs above them.
    const k = (lift < LOW_FACE ? LOW_FACE_SHARE : 1) / strips;
    for (let i = 0; i < strips; i++) {
      const along = (i + 0.5) * pitch - s.width / 2;
      out.push({
        x: s.x + ax * along,
        y: s.y + ay * along,
        z: s.z,
        normal: [s.nx, s.ny, s.nz],
        halfWidth: Math.min(pitch / 2, STRIP_HALF_WIDTH),
        halfHeight: s.height / 2,
        color: [s.color[0] * k, s.color[1] * k, s.color[2] * k],
        reach,
      });
    }
  }
  return out;
}
