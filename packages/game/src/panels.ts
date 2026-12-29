import type { DepotView, LineDay, StopView } from '@neon-transit/sim';
import { BusMode, SERVICE_PERIOD_NAMES, tuning } from '@neon-transit/sim';
import { TICKS_PER_SECOND } from '@neon-transit/core';
import type { Fleet, PanelLine, Rider } from './fleet.ts';
import { fleetIndex, FleetFlag } from './fleet.ts';
import { formatHeadway } from './service.ts';

/**
 * What the line, depot and bus panels show, worked out from the sim's last
 * output. Pure: it returns a description (a header, a row of actions, tabs
 * and the open tab's blocks) that panel.ts draws, and the actions name what
 * a button does, which the page turns into commands.
 */

export type Dot = 'ok' | 'warn' | 'bad';
export type Tone = 'warn' | 'bad' | 'good' | 'dim';

/** A button: what it does (and to what), and how it looks. */
export interface Act {
  readonly act: string;
  readonly arg?: number | undefined;
  /** The element id, for scripts; unique on the page. */
  readonly id?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly active?: boolean | undefined;
}

export interface Action extends Act {
  readonly icon: IconName;
  readonly tip: string;
}

export type IconName =
  | 'add-stop'
  | 'depot'
  | 'swap'
  | 'remove'
  | 'centre'
  | 'buy'
  | 'sell'
  | 'follow'
  | 'home'
  | 'close';

export interface ListRow {
  /** Clicking the row. */
  readonly open?: Act | undefined;
  readonly swatch?: string | undefined;
  readonly dot?: Dot | undefined;
  readonly title: string;
  /** A second, dimmer line under the title. */
  readonly sub?: string | undefined;
  readonly subTone?: Tone | undefined;
  /** Short figures on the right. */
  readonly figures?: readonly { readonly text: string; readonly tone?: Tone | undefined }[];
  readonly button?: (Act & { readonly icon: IconName; readonly tip: string }) | undefined;
}

export type Block =
  | { readonly kind: 'section'; readonly title: string }
  | {
      readonly kind: 'facts';
      readonly rows: readonly {
        readonly label: string;
        readonly value: string;
        readonly tone?: Tone | undefined;
        readonly open?: Act | undefined;
      }[];
    }
  | {
      readonly kind: 'table';
      readonly head: readonly string[];
      readonly rows: readonly {
        readonly label: string;
        readonly cells: readonly { readonly text: string; readonly tone?: Tone | undefined }[];
      }[];
    }
  | {
      readonly kind: 'stepper';
      readonly label: string;
      readonly value: string;
      readonly down: Act;
      readonly up: Act;
      readonly note?: string | undefined;
      readonly indent?: boolean | undefined;
    }
  | {
      readonly kind: 'toggle';
      readonly label: string;
      readonly options: readonly (Act & { readonly text: string })[];
    }
  | { readonly kind: 'list'; readonly rows: readonly ListRow[]; readonly empty: string }
  | { readonly kind: 'note'; readonly text: string; readonly tone?: Tone | undefined };

export interface PanelModel {
  /** Which thing it shows, e.g. "line:2": a new key resets the panel (tab, popover). */
  readonly key: string;
  /** Prefix for element ids: line, depot or bus. */
  readonly kind: 'line' | 'depot' | 'bus';
  readonly title: string;
  readonly swatch?: string | undefined;
  readonly status: string;
  readonly dot: Dot;
  readonly actions: readonly Action[];
  readonly tabs: readonly { readonly id: string; readonly label: string }[];
  readonly tab: string;
  readonly body: readonly Block[];
  /** A menu under the actions (the line's depot picker), when open. */
  readonly popover?: readonly Block[] | undefined;
}

/** What the panels read. */
export interface PanelContext {
  readonly stops: readonly StopView[];
  readonly lines: readonly PanelLine[];
  readonly depots: readonly DepotView[];
  /** The service period now. */
  readonly period: number;
  /** People waiting per stop, in `stops` order. */
  readonly waiting: ArrayLike<number>;
  /** People who gave up per stop today, in `stops` order. */
  readonly gaveUp: ArrayLike<number>;
  readonly fleet: Fleet;
  readonly tick: number;
  /** A depot's name with its district. */
  readonly depotName: (depot: DepotView) => string;
}

export const LINE_TABS = [
  { id: 'info', label: 'Info' },
  { id: 'stops', label: 'Stops' },
  { id: 'buses', label: 'Buses' },
] as const;
export const DEPOT_TABS = [
  { id: 'info', label: 'Info' },
  { id: 'buses', label: 'Buses' },
] as const;
export const BUS_TABS = [
  { id: 'info', label: 'Info' },
  { id: 'riders', label: 'Riders' },
] as const;

const BUS_VALUE = tuning.BUS_COST * tuning.BUS_RESALE;
/** Below this a bus shows as worn. */
const WORN = 0.5;

export function lineName(id: number): string {
  return `Line ${String(id + 1)}`;
}

export function stopName(id: number): string {
  return `Stop ${String(id + 1)}`;
}

export function busName(id: number): string {
  return `Bus ${String(id + 1)}`;
}

export function colourHex(colour: number): string {
  return `#${colour.toString(16).padStart(6, '0')}`;
}

export function money(value: number): string {
  return `${value < 0 ? '−' : ''}§${Math.abs(Math.round(value)).toLocaleString('en')}`;
}

/** Real seconds as m:ss. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, '0')}`;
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

function busDot(fleet: Fleet, i: number): Dot {
  const flags = fleet.flags[i] ?? 0;
  const condition = fleet.condition[i] ?? 1;
  if ((flags & FleetFlag.urgent) !== 0) {
    return 'bad';
  }
  return condition < WORN || (flags & FleetFlag.servicing) !== 0 ? 'warn' : 'ok';
}

function conditionTone(condition: number): Tone | undefined {
  return condition < 0.25 ? 'bad' : condition < WORN ? 'warn' : undefined;
}

/** The fleet indices matching `keep`, by bus id. */
function busesWhere(fleet: Fleet, keep: (i: number) => boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < fleet.count; i++) {
    if (keep(i)) {
      out.push(i);
    }
  }
  return out.sort((a, b) => (fleet.id[a] ?? 0) - (fleet.id[b] ?? 0));
}

function busRow(ctx: PanelContext, i: number, withLine: boolean, sell: boolean): ListRow {
  const { fleet } = ctx;
  const id = fleet.id[i] ?? 0;
  const condition = fleet.condition[i] ?? 1;
  const status = busStatus(fleet, i);
  const line = ctx.lines.find((l) => l.id === fleet.line[i]);
  const parked = (fleet.mode[i] ?? 0) === BusMode.depot;
  return {
    open: { act: 'openBus', arg: id },
    dot: busDot(fleet, i),
    title: busName(id),
    sub:
      withLine && line !== undefined && !parked
        ? `${lineName(line.id)} · ${status.text}`
        : status.text,
    subTone: status.tone,
    figures: [
      ...(parked ? [] : [{ text: `${String(fleet.load[i] ?? 0)}/${String(tuning.BUS_CAPACITY)}` }]),
      { text: percent(condition), tone: conditionTone(condition) },
    ],
    button: sell
      ? { act: 'sellBus', arg: id, icon: 'sell', tip: `Sell for ${money(BUS_VALUE)}` }
      : undefined,
  };
}

function tallyRows(today?: Readonly<LineDay>, yesterday?: Readonly<LineDay>): Block {
  const cell = (
    t: Readonly<LineDay> | undefined,
    pick: (t: Readonly<LineDay>) => number,
    sign = 1,
  ) =>
    t === undefined
      ? { text: '--', tone: 'dim' as const }
      : { text: money(sign * pick(t)), tone: undefined };
  const net = (t: Readonly<LineDay> | undefined) =>
    t === undefined
      ? { text: '--', tone: 'dim' as const }
      : {
          text: money(t.fares - t.costs),
          tone: t.fares >= t.costs ? ('good' as const) : ('bad' as const),
        };
  return {
    kind: 'table',
    head: ['', 'Today', 'Yesterday'],
    rows: [
      { label: 'Income', cells: [cell(today, (t) => t.fares), cell(yesterday, (t) => t.fares)] },
      {
        label: 'Costs',
        cells: [cell(today, (t) => t.costs, -1), cell(yesterday, (t) => t.costs, -1)],
      },
      { label: 'Net', cells: [net(today), net(yesterday)] },
      {
        label: 'Boardings',
        cells: [today, yesterday].map((t) =>
          t === undefined
            ? { text: '--', tone: 'dim' as const }
            : { text: String(t.boardings), tone: undefined },
        ),
      },
    ],
  };
}

/** The line panel; `depotMenu` opens its depot picker. */
export function linePanel(
  ctx: PanelContext,
  line: PanelLine,
  tab: string,
  depotMenu: boolean,
): PanelModel {
  const depot = ctx.depots.find((d) => d.id === line.depot);
  const status =
    line.depot < 0
      ? 'No depot'
      : line.targetHeadway === 0
        ? `No service now · ${String(line.buses)} out`
        : `Running ${String(line.buses)} of ${String(line.needs)}`;
  const actions: Action[] = [
    {
      act: 'addStop',
      icon: 'add-stop',
      tip: 'Add a stop: click one, or a street',
      id: 'line-add-stop',
    },
    {
      act: 'openDepot',
      arg: line.depot,
      icon: 'depot',
      tip: 'Go to its depot',
      id: 'line-go-depot',
      disabled: depot === undefined,
    },
    { act: 'depotMenu', icon: 'swap', tip: 'Change depot', id: 'line-depot', active: depotMenu },
    { act: 'centre', icon: 'centre', tip: 'Centre the camera on it', id: 'line-centre' },
    { act: 'removeLine', arg: line.id, icon: 'remove', tip: 'Remove the line', id: 'line-remove' },
  ];
  let body: Block[];
  if (tab === 'stops') {
    body = lineStops(ctx, line, depot);
  } else if (tab === 'buses') {
    const rows = busesWhere(ctx.fleet, (i) => ctx.fleet.line[i] === line.id).map((i) =>
      busRow(ctx, i, false, false),
    );
    body = [{ kind: 'list', rows, empty: 'No buses on it yet' }];
  } else {
    body = lineInfo(ctx, line, depot);
  }
  return {
    key: `line:${String(line.id)}`,
    kind: 'line',
    title: lineName(line.id),
    swatch: colourHex(line.colour),
    status,
    dot: lineDot(line),
    actions,
    tabs: LINE_TABS,
    tab,
    body,
    popover: depotMenu ? depotPicker(ctx, line) : undefined,
  };
}

function lineInfo(ctx: PanelContext, line: PanelLine, depot: DepotView | undefined): Block[] {
  const own = line.periods !== null;
  const period = SERVICE_PERIOD_NAMES[ctx.period] ?? 'day';
  const blocks: Block[] = [
    { kind: 'section', title: 'Money' },
    tallyRows(line.ledger?.today, line.ledger?.yesterday),
    {
      kind: 'facts',
      rows: [
        {
          label: 'Since opened',
          value:
            line.ledger === undefined
              ? '--'
              : `${String(line.ledger.total.boardings)} rides · ${money(line.ledger.total.fares - line.ledger.total.costs)} net`,
        },
      ],
    },
    { kind: 'section', title: 'Route' },
    {
      kind: 'facts',
      rows: [
        {
          label: 'Length',
          value: `${(line.length / 1000).toFixed(1)} km`,
        },
        {
          label: 'Round trip',
          value: Number.isFinite(line.roundTrip) ? clock(line.roundTrip) : '--',
        },
        { label: 'Stops', value: String(line.stops.length) },
      ],
    },
    { kind: 'section', title: 'Service' },
    {
      kind: 'stepper',
      label: 'Every',
      value: formatHeadway(line.baseHeadway),
      down: { act: 'headway', arg: -1, id: 'headway-down', disabled: own },
      up: { act: 'headway', arg: 1, id: 'headway-up', disabled: own },
      note: `${period} ${formatHeadway(line.targetHeadway)}`,
    },
    {
      kind: 'toggle',
      label: 'Periods',
      options: [
        { act: 'ownPeriods', arg: 0, text: 'City profile', active: !own, id: 'line-profile' },
        { act: 'ownPeriods', arg: 1, text: 'Own', active: own, id: 'line-own' },
      ],
    },
  ];
  if (own) {
    SERVICE_PERIOD_NAMES.forEach((name, p) => {
      blocks.push({
        kind: 'stepper',
        label: name,
        value: formatHeadway(line.periods?.[p] ?? 0),
        down: { act: 'periodDown', arg: p },
        up: { act: 'periodUp', arg: p },
        note: p === ctx.period ? 'now' : undefined,
        indent: true,
      });
    });
  }
  const short = line.buses < line.needs;
  blocks.push(
    {
      kind: 'facts',
      rows: [
        {
          label: 'Needs',
          value: `${String(line.needs)} now · ${String(line.peakNeeds)} at peak`,
          tone: short ? 'warn' : undefined,
        },
        {
          label: 'Running',
          value: Number.isFinite(line.headway) ? `every ${clock(line.headway)}` : 'no buses',
        },
        {
          label: 'Depot',
          value: depot === undefined ? 'None: place one (5)' : ctx.depotName(depot),
          tone: depot === undefined ? 'bad' : undefined,
          open: depot === undefined ? undefined : { act: 'openDepot', arg: depot.id },
        },
        {
          label: 'Condition',
          value: percent(line.condition),
          tone: conditionTone(line.condition),
        },
      ],
    },
    {
      kind: 'stepper',
      label: 'Fare',
      value: money(line.fare),
      down: { act: 'fare', arg: -1, id: 'fare-down' },
      up: { act: 'fare', arg: 1, id: 'fare-up' },
    },
  );
  return blocks;
}

function lineStops(ctx: PanelContext, line: PanelLine, depot: DepotView | undefined): Block[] {
  const index = new Map(ctx.stops.map((s, i) => [s.id, i]));
  const { visits } = line;
  const rows: ListRow[] = [
    depot === undefined
      ? { title: 'No depot', sub: 'Place one with the Depot tool (5)', subTone: 'bad', dot: 'bad' }
      : {
          open: { act: 'openDepot', arg: depot.id },
          title: ctx.depotName(depot),
          sub: `${String(depot.spares)} of ${String(depot.buses)} available`,
          subTone: depot.spares === 0 ? 'warn' : 'dim',
          dot: depot.spares === 0 && line.buses < line.needs ? 'warn' : 'ok',
        },
  ];
  const removable = line.stops.length > 2;
  visits.forEach((visit, k) => {
    const at = index.get(visit.stop);
    const waiting = at === undefined ? 0 : (ctx.waiting[at] ?? 0);
    const gaveUp = at === undefined ? 0 : (ctx.gaveUp[at] ?? 0);
    rows.push({
      open: { act: 'showStop', arg: visit.stop },
      title: stopName(visit.stop),
      sub: gaveUp > 0 ? `${String(gaveUp)} gave up today` : undefined,
      subTone: gaveUp > 0 ? 'warn' : undefined,
      figures: [
        { text: `+${clock(visit.offset)}`, tone: 'dim' },
        { text: `${String(waiting)} waiting`, tone: waiting > 0 ? undefined : 'dim' },
      ],
      button: {
        act: 'removeVisit',
        arg: k,
        icon: 'remove',
        tip: removable ? 'Take this stop off the line' : 'A line needs at least 2 stops',
        disabled: !removable,
      },
    });
  });
  return [{ kind: 'list', rows, empty: '' }];
}

/** The depots a line could take its buses from. */
function depotPicker(ctx: PanelContext, line: PanelLine): Block[] {
  const rows: ListRow[] = ctx.depots.map((d) => {
    const seconds = line.depotTimes.find((t) => t.depot === d.id)?.seconds ?? Infinity;
    const away = Number.isFinite(seconds)
      ? `${String(Math.max(1, Math.round(seconds / 60)))} min away`
      : 'no way there';
    return {
      open: { act: 'setDepot', arg: d.id, active: d.id === line.depot },
      dot: d.id === line.depot ? 'ok' : undefined,
      title: ctx.depotName(d),
      sub: `${String(d.spares)} spare · ${away}`,
      subTone: d.spares === 0 ? 'warn' : 'dim',
    };
  });
  rows.push({ open: { act: 'pickDepot', id: 'line-pick-depot' }, title: 'Pick on map…' });
  return [{ kind: 'list', rows, empty: '' }];
}

/** The depot panel. */
export function depotPanel(ctx: PanelContext, depot: DepotView, tab: string): PanelModel {
  const actions: Action[] = [
    {
      act: 'buyBus',
      arg: depot.id,
      icon: 'buy',
      tip: `Buy a bus (${money(tuning.BUS_COST)})`,
      id: 'depot-buy',
    },
    {
      act: 'sellSpare',
      arg: depot.id,
      icon: 'sell',
      tip: `Sell a spare for ${money(BUS_VALUE)}`,
      id: 'depot-sell',
      disabled: depot.spares === 0,
    },
    { act: 'centre', icon: 'centre', tip: 'Centre the camera on it', id: 'depot-centre' },
    {
      act: 'removeDepot',
      arg: depot.id,
      icon: 'remove',
      tip: 'Close the depot',
      id: 'depot-remove',
    },
  ];
  const served = ctx.lines.filter((l) => l.depot === depot.id);
  let body: Block[];
  if (tab === 'buses') {
    const rows = busesWhere(ctx.fleet, (i) => ctx.fleet.depot[i] === depot.id).map((i) =>
      busRow(ctx, i, true, true),
    );
    body = [{ kind: 'list', rows, empty: 'No buses: buy some' }];
  } else {
    body = [
      {
        kind: 'facts',
        rows: [
          { label: 'Buses', value: `${String(depot.buses)} of ${String(depot.spaces)} spaces` },
          { label: 'In depot', value: `${String(depot.inDepot)} · ${String(depot.spares)} ready` },
          { label: 'Value', value: money(depot.buses * BUS_VALUE) },
        ],
      },
      { kind: 'section', title: 'Lines' },
      {
        kind: 'list',
        rows: served.map((l) => ({
          open: { act: 'openLine', arg: l.id },
          swatch: colourHex(l.colour),
          title: lineName(l.id),
          figures: [
            {
              text: `${String(l.buses)} of ${String(l.needs)}`,
              tone: l.buses < l.needs ? 'warn' : undefined,
            },
          ],
          dot: lineDot(l),
        })),
        empty: 'Serves no lines yet',
      },
    ];
  }
  const short = served.some((l) => l.buses < l.needs);
  return {
    key: `depot:${String(depot.id)}`,
    kind: 'depot',
    title: ctx.depotName(depot),
    status: `${String(depot.spares)} of ${String(depot.buses)} available`,
    dot: depot.buses === 0 ? 'bad' : short && depot.spares === 0 ? 'warn' : 'ok',
    actions,
    tabs: DEPOT_TABS,
    tab,
    body,
  };
}

/** The bus panel; `riders` is who's on board, as last asked. */
export function busPanel(
  ctx: PanelContext,
  bus: number,
  tab: string,
  following: boolean,
  riders: readonly Rider[],
): PanelModel | undefined {
  const { fleet } = ctx;
  const i = fleetIndex(fleet, bus);
  if (i < 0) {
    return undefined;
  }
  const status = busStatus(fleet, i);
  const condition = fleet.condition[i] ?? 1;
  const line = ctx.lines.find((l) => l.id === fleet.line[i]);
  const depot = ctx.depots.find((d) => d.id === fleet.depot[i]);
  const parked = (fleet.mode[i] ?? 0) === BusMode.depot;
  const goingIn =
    parked ||
    (fleet.mode[i] ?? 0) === BusMode.back ||
    ((fleet.flags[i] ?? 0) & FleetFlag.held) !== 0;
  const actions: Action[] = [
    {
      act: 'follow',
      icon: 'follow',
      tip: following ? 'Stop following (Esc)' : 'Follow it with the camera',
      id: 'bus-follow',
      active: following,
    },
    {
      act: 'sendHome',
      arg: bus,
      icon: 'home',
      tip: 'Send it to its depot',
      id: 'bus-home',
      disabled: goingIn,
    },
    { act: 'centre', icon: 'centre', tip: 'Centre the camera on it', id: 'bus-centre' },
    { act: 'sellBus', arg: bus, icon: 'sell', tip: `Sell for ${money(BUS_VALUE)}`, id: 'bus-sell' },
  ];
  let body: Block[];
  if (tab === 'riders') {
    const now = ctx.tick;
    body = [
      {
        kind: 'list',
        rows: [...riders]
          .sort((a, b) => a.boardedTick - b.boardedTick)
          .map((r) => ({
            title: `To ${stopName(r.alight)}`,
            figures: [
              {
                text: `on ${clock((now - r.boardedTick) / TICKS_PER_SECOND)}`,
                tone: 'dim' as const,
              },
            ],
          })),
        empty: parked ? 'Parked: nobody on board' : 'Nobody on board',
      },
    ];
  } else {
    body = [
      {
        kind: 'facts',
        rows: [
          { label: 'Status', value: status.text, tone: status.tone },
          { label: 'Condition', value: percent(condition), tone: conditionTone(condition) },
          { label: 'Value', value: money(BUS_VALUE) },
          {
            label: 'Line',
            value: line === undefined ? 'None' : lineName(line.id),
            open: line === undefined ? undefined : { act: 'openLine', arg: line.id },
          },
          {
            label: 'Depot',
            value: depot === undefined ? 'None' : ctx.depotName(depot),
            open: depot === undefined ? undefined : { act: 'openDepot', arg: depot.id },
          },
          {
            label: 'Boarded',
            value: `${String(fleet.boardedToday[i] ?? 0)} today · ${String(fleet.boarded[i] ?? 0)} total`,
          },
        ],
      },
    ];
  }
  return {
    key: `bus:${String(bus)}`,
    kind: 'bus',
    title: busName(bus),
    swatch: line === undefined ? undefined : colourHex(line.colour),
    status: parked
      ? status.text
      : `${String(fleet.load[i] ?? 0)} / ${String(tuning.BUS_CAPACITY)} on board`,
    dot: busDot(fleet, i),
    actions,
    tabs: BUS_TABS,
    tab,
    body,
  };
}

/**
 * The line's stops with one call taken off: `visit` indexes `visits` when
 * the line has them, else its stops. Undefined when that would leave fewer
 * than 2.
 */
export function withoutVisit(line: PanelLine, visit: number): number[] | undefined {
  const stops = line.stops.filter((_, k) => k !== visit);
  return stops.length < 2 ? undefined : stops;
}

/**
 * Where a new stop goes in a loop of stops so the detour is smallest:
 * the index to insert it at. `at` gives a stop's position.
 */
export function insertAt(
  stops: readonly number[],
  point: { x: number; y: number },
  at: (stop: number) => { x: number; y: number } | undefined,
): number {
  let best = stops.length;
  let bestCost = Infinity;
  for (let k = 0; k < stops.length; k++) {
    const a = at(stops[k] ?? -1);
    const b = at(stops[(k + 1) % stops.length] ?? -1);
    if (a === undefined || b === undefined) {
      continue;
    }
    const cost =
      Math.hypot(point.x - a.x, point.y - a.y) +
      Math.hypot(point.x - b.x, point.y - b.y) -
      Math.hypot(a.x - b.x, a.y - b.y);
    if (cost < bestCost) {
      bestCost = cost;
      best = k + 1;
    }
  }
  return best;
}
