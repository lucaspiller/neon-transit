import { BusMode, tuning } from '@neon-transit/sim';
import { formatGameDuration } from '@neon-transit/core';
import type { Fleet, PanelLine } from './fleet.ts';
import { FleetFlag } from './fleet.ts';
import type { Dot, Tone } from './panels-types.ts';

export const LINE_TABS = [
  { id: 'info', label: 'Info', tip: 'Money, route and service' },
  { id: 'stops', label: 'Stops', tip: 'Its stops in order, and who’s waiting' },
  { id: 'buses', label: 'Buses', tip: 'The buses on this line' },
] as const;

export const DEPOT_TABS = [
  { id: 'info', label: 'Info', tip: 'Its buses, their value and the lines it serves' },
  { id: 'buses', label: 'Buses', tip: 'Every bus this depot owns' },
] as const;

export const BUS_TABS = [
  { id: 'info', label: 'Info', tip: 'What it’s doing and where it belongs' },
  { id: 'riders', label: 'Riders', tip: 'Who’s on board and where they’re going' },
] as const;

export const BUS_VALUE = tuning.BUS_COST * tuning.BUS_RESALE;

export const TRAM_VALUE = tuning.TRAM_COST * tuning.BUS_RESALE;

/** Below this a bus shows as worn. */
export const WORN = 0.5;

export function lineName(id: number): string {
  return `Line ${String(id + 1)}`;
}

export function stopName(id: number): string {
  return `Stop ${String(id + 1)}`;
}

export function busName(id: number, tram = false): string {
  return `${tram ? 'Tram' : 'Bus'} ${String(id + 1)}`;
}

export function colourHex(colour: number): string {
  return `#${colour.toString(16).padStart(6, '0')}`;
}

export function money(value: number): string {
  return `${value < 0 ? '−' : ''}§${Math.abs(Math.round(value)).toLocaleString('en')}`;
}

/** Real seconds as game time: "25 min", "1 h 20 min"; "--" when it never gets there. */
export function gameTime(seconds: number): string {
  return Number.isFinite(seconds) ? formatGameDuration(Math.max(0, seconds)) : '--';
}

/** A time into the route, short for a list column: "+25 min", "+1 h 20". */
export function offsetTime(seconds: number): string {
  return `+${gameTime(seconds).replace(/ h (\d+) min$/, ' h $1')}`;
}

export function percent(fraction: number): string {
  return `${String(Math.round(fraction * 100))}%`;
}

/** Green when it runs as asked, amber when short or people gave up today, red with no depot. */
export function lineDot(line: PanelLine): Dot {
  if (line.depot < 0) {
    return 'bad';
  }
  return line.buses < line.needs || (line.ledger?.gaveUp ?? 0) > 0 ? 'warn' : 'ok';
}

/** Why a line's dot is the colour it is. */
export function lineDotTip(line: PanelLine): string {
  const gaveUp = line.ledger?.gaveUp ?? 0;
  if (line.depot < 0) {
    return 'No depot, so no buses can run';
  }
  if (line.buses < line.needs) {
    return `Short of buses: ${String(line.buses)} running, ${String(line.needs)} needed`;
  }
  return gaveUp > 0
    ? `${String(gaveUp)} ${gaveUp === 1 ? 'person' : 'people'} gave up waiting today`
    : 'Running as planned';
}

/** What a bus is doing, in a few words. */
export function busStatus(fleet: Fleet, i: number): { text: string; tone?: Tone } {
  const mode = fleet.mode[i] ?? BusMode.depot;
  const flags = fleet.flags[i] ?? 0;
  const next = fleet.next[i] ?? -1;
  const to = next >= 0 ? `to ${stopName(next)}` : 'on its line';
  switch (mode) {
    case BusMode.depot:
      return (flags & (FleetFlag.servicing | FleetFlag.held)) !== 0
        ? { text: 'In for service', tone: 'warn' }
        : { text: 'In depot', tone: 'dim' };
    case BusMode.out:
      return { text: 'Driving out' };
    case BusMode.back:
      return (flags & FleetFlag.urgent) !== 0
        ? { text: 'Urgent · heading to depot', tone: 'bad' }
        : { text: 'Heading to depot', tone: 'dim' };
    default:
      if ((flags & FleetFlag.urgent) !== 0) {
        return { text: `Urgent · ${to}`, tone: 'bad' };
      }
      if ((flags & (FleetFlag.release | FleetFlag.held)) !== 0) {
        return { text: `Going in · ${to}`, tone: 'dim' };
      }
      return { text: to.charAt(0).toUpperCase() + to.slice(1) };
  }
}

export function busDot(fleet: Fleet, i: number): Dot {
  const flags = fleet.flags[i] ?? 0;
  const condition = fleet.condition[i] ?? 1;
  if ((flags & FleetFlag.urgent) !== 0) {
    return 'bad';
  }
  return condition < WORN || (flags & FleetFlag.servicing) !== 0 ? 'warn' : 'ok';
}

export function busDotTip(fleet: Fleet, i: number): string {
  const flags = fleet.flags[i] ?? 0;
  if ((flags & FleetFlag.urgent) !== 0) {
    return 'Worn out: it needs the depot now';
  }
  if ((flags & FleetFlag.servicing) !== 0) {
    return 'In for service';
  }
  return (fleet.condition[i] ?? 1) < WORN ? 'Worn: due a service soon' : 'In good shape';
}

export function conditionTone(condition: number): Tone | undefined {
  return condition < 0.25 ? 'bad' : condition < WORN ? 'warn' : undefined;
}

/** The fleet indices matching `keep`, by bus id. */
export function busesWhere(fleet: Fleet, keep: (i: number) => boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < fleet.count; i++) {
    if (keep(i)) {
      out.push(i);
    }
  }
  return out.sort((a, b) => (fleet.id[a] ?? 0) - (fleet.id[b] ?? 0));
}
