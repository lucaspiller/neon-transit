import type { DriveStyle } from './tuning.ts';
import { BUS_DRIVE, CAR_DRIVE, LANE_CHANGE_MIN, LANE_CHANGE_TIME, TRAM_DRIVE } from './tuning.ts';

/** Every lane, as a mask of ranks. */
export const ALL = -1;

export const STYLES: readonly DriveStyle[] = [CAR_DRIVE, BUS_DRIVE, TRAM_DRIVE];

/** Metres always kept to the vehicle ahead, whatever the model says. */
export const MIN_SPACING = 0.3;

/** At most this many streets past the next are looked at for the lane to be in (VehicleSpec.after). */
export const MAX_AHEAD = 6;

/** Metres a car waiting for a meeting point keeps its front short of it. */
export const CONFLICT_ROOM = 0.5;

/** Seconds to cover `dist` metres from `v` m/s, speeding up at `accel` to at most `top`. */
export function eta(dist: number, v: number, top: number, accel: number): number {
  if (dist <= 0) {
    return 0;
  }
  const vmax = Math.max(top, v, 0.1);
  const tUp = (vmax - v) / accel;
  const dUp = v * tUp + 0.5 * accel * tUp * tUp;
  if (dUp >= dist) {
    return (-v + Math.sqrt(v * v + 2 * accel * dist)) / accel;
  }
  return tUp + (dist - dUp) / vmax;
}

/** Seconds to spare after someone is through a meeting point before another gets there. */
export const CONFLICT_MARGIN = 0.4;

export const PICK_LANE = -1;

/** No lane: a tram on its own track. As a next lane: pick one. */
export const NO_LANE = -2;

/** A street shorter than this, metres, has no room to move over on: drivers pick their lane for it on the one before. */
export const SHORT_STREET = 3 * LANE_CHANGE_MIN;

export const VehicleKind = { car: 0, bus: 1, tram: 2 } as const;

/** Seconds of the speed of a car coming up behind that one pulling out from the kerb wants clear. */
export const PULL_OUT_LOOK = 2.5;

/** Discretionary lane changes (overtaking, a faster lane) are weighed every this many ticks per vehicle. */
export const CHOOSE_EVERY = 10;

/** What held a vehicle back (Traffic.outHeld). */
export const Held = {
  free: 0,
  following: 1,
  wrongLane: 2,
  walkers: 3,
  noRoom: 4,
  stop: 5,
  giveWay: 6,
  signal: 7,
} as const;

/** Who goes first at a junction, by VehicleKind: trams, then buses, then cars. */
export const PRIORITY: readonly number[] = [0, 1, 2];

/**
 * The Intelligent Driver Model: acceleration at speed v towards v0 with
 * `gap` metres to the vehicle ahead, closing on it at dv m/s.
 */
export function idm(v: number, v0: number, gap: number, dv: number, style: DriveStyle): number {
  const want =
    style.gap +
    Math.max(0, v * style.headway + (v * dv) / (2 * Math.sqrt(style.accel * style.brake)));
  const s = Math.max(gap, 0.05);
  const r = v0 > 0.01 ? v / v0 : 2;
  const free = Math.max(-style.brake / style.accel, 1 - r * r * r * r);
  const q = want / s;
  return style.accel * (free - q * q);
}

/** Metres over which a vehicle at speed v moves over a lane, no more than `room` (but at least a little). */
export function changeSpan(v: number, room: number): number {
  const span = Math.max(LANE_CHANGE_MIN, v * LANE_CHANGE_TIME);
  return room > 3 ? Math.min(span, room) : Math.min(span, 3);
}

/** The free road term of the model: towards v0, braking comfortably when over it. */
export function freeAcc(v: number, v0: number, style: DriveStyle): number {
  if (v0 <= 0.01) {
    return -style.brake;
  }
  const r = v / v0;
  return Math.max(-style.brake, style.accel * (1 - r * r * r * r));
}
