import type { FleetOutput, LineLedgerView, LineView, SimOutput } from '@neon-transit/sim';
import { BusFlag, BusMode } from '@neon-transit/sim';

/**
 * The sim's fleet arrays and line books, as the panels read them: the
 * cached line views with each one's books for this output beside it.
 */

export type PanelLine = LineView & { readonly ledger?: LineLedgerView | undefined };

/** Every bus the player owns, parked or not, one index per bus. */
export interface Fleet {
  readonly count: number;
  readonly id: ArrayLike<number>;
  readonly depot: ArrayLike<number>;
  readonly line: ArrayLike<number>;
  readonly mode: ArrayLike<number>;
  readonly condition: ArrayLike<number>;
  readonly load: ArrayLike<number>;
  readonly flags: ArrayLike<number>;
  /** The stop it's heading to, -1 with none. */
  readonly next: ArrayLike<number>;
  readonly boardedToday: ArrayLike<number>;
  readonly boarded: ArrayLike<number>;
  /** 1 for a tram; buses when missing. */
  readonly tram?: ArrayLike<number>;
}

/** The output's fleet arrays, which the worker transfers. */
export const FLEET_KEYS = [
  'fleetId',
  'fleetDepot',
  'fleetLine',
  'fleetMode',
  'fleetCondition',
  'fleetLoad',
  'fleetFlags',
  'fleetNext',
  'fleetBoardedToday',
  'fleetBoarded',
  'fleetTram',
] as const satisfies readonly (keyof FleetOutput)[];

/** Someone on a bus: where they get off, and the tick they got on. */
export interface Rider {
  readonly citizen: number;
  readonly alight: number;
  readonly boardedTick: number;
}

/** Bits of fleetFlags the panels show. */
export const FleetFlag = {
  release: BusFlag.release,
  urgent: BusFlag.urgent,
  servicing: BusFlag.servicing,
  held: BusFlag.held,
} as const;

export function fleetOf(output: SimOutput): Fleet {
  return {
    count: output.fleetId.length,
    id: output.fleetId,
    depot: output.fleetDepot,
    line: output.fleetLine,
    mode: output.fleetMode,
    condition: output.fleetCondition,
    load: output.fleetLoad,
    flags: output.fleetFlags,
    next: output.fleetNext,
    boardedToday: output.fleetBoardedToday,
    boarded: output.fleetBoarded,
    tram: output.fleetTram,
  };
}

/** The lines with their books for this output. */
export function linesOf(output: SimOutput): PanelLine[] {
  return output.transit.lines.map((line, k) => ({
    ...line,
    ledger:
      output.lineLedgers[k]?.line === line.id
        ? output.lineLedgers[k]
        : output.lineLedgers.find((l) => l.line === line.id),
  }));
}

/** Where a bus is in the fleet arrays, or -1. */
export function fleetIndex(fleet: Fleet, bus: number): number {
  for (let i = 0; i < fleet.count; i++) {
    if (fleet.id[i] === bus) {
      return i;
    }
  }
  return -1;
}

/** Whether a fleet index is on the road (out, on its line or back), not parked. */
export function onRoad(fleet: Fleet, i: number): boolean {
  return (fleet.mode[i] ?? BusMode.depot) !== BusMode.depot;
}
