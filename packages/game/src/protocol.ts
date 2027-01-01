import type { City } from '@neon-transit/core';
import type { BuildingDetail, CitizenDetail, Command, SimOutput } from '@neon-transit/sim';

/**
 * Messages between the page and the simulation worker. Calls carry an id and
 * get exactly one reply; the rest are fire-and-forget.
 */
export interface Calls {
  /** Replaces the simulation with the save's; it starts paused. */
  load: { args: { text: string }; result: { city: City; tick: number } };
  /**
   * Generates the seed's city (or builds the named test map) for `populate`.
   * Its own call so the page can start drawing the city while the
   * simulation is built.
   */
  generate: {
    args: { seed: number; map?: string | undefined };
    result: { city: City; generateMs: number };
  };
  /** Starts a fresh simulation, paused, on the city `generate` made, with `population` people. */
  populate: { args: { population?: number | undefined }; result: { tick: number } };
  /** Steps synchronously up to a tick (never backwards); posts output first. */
  advanceTo: { args: { tick: number }; result: number };
  /** The current state as save file text. */
  save: { args: object; result: string };
  hash: { args: object; result: string };
  /** Who is on a bus, for its panel. */
  riders: {
    args: { bus: number };
    result: { citizen: number; alight: number; boardedTick: number }[];
  };
  /** A citizen, for their panel; null for no such citizen. */
  citizen: { args: { citizen: number }; result: CitizenDetail | null };
  /** A lot, for its building panel; null for no such lot. */
  building: { args: { lot: number }; result: BuildingDetail | null };
}

export type CallName = keyof Calls;

export type CallMessage = {
  [K in CallName]: { type: K; id: number } & Calls[K]['args'];
}[CallName];

export type ToWorker =
  | CallMessage
  /** The worker stamps it with its next tick. */
  | { type: 'command'; command: Command }
  /** 0 pauses. */
  | { type: 'setSpeed'; speed: number };

/** What stepping the sim cost over the last second, for the debug panel. */
export interface SimLoad {
  /** Milliseconds of each real second spent stepping: near 1000, the worker can't keep up. */
  readonly msPerSecond: number;
  /** Milliseconds one tick took, on average. */
  readonly msPerTick: number;
  /** The speed the clock actually ran at: below the chosen speed, the sim is falling behind. */
  readonly speed: number;
}

/** The sim's output, copied so the page owns it; agent arrays hold exactly agentCount. */
export type OutputMessage = { type: 'output'; load: SimLoad } & SimOutput;

export type FromWorker =
  | OutputMessage
  /**
   * The simulation edited its city (a depot's road cut into a street). Sent before the first
   * output that belongs to it: everything the page built from the old city is stale.
   */
  | { type: 'city'; city: City }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'failed'; id: number; message: string };
