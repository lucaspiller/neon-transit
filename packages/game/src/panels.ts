import type { Command, DepotView, LineDay } from '@neon-transit/sim';
import { BusMode, SERVICE_PERIOD_NAMES, tuning } from '@neon-transit/sim';
import type { PanelLine } from './fleet.ts';
import { fleetIndex } from './fleet.ts';
import { formatHeadway } from './service.ts';
export { depotPanel, busPanel } from './panels-fleet.ts';
export {
  LINE_TABS,
  DEPOT_TABS,
  BUS_TABS,
  lineName,
  stopName,
  busName,
  colourHex,
  money,
  gameTime,
  offsetTime,
  percent,
  lineDot,
  lineDotTip,
  busStatus,
} from './panels-format.ts';
export type {
  Dot,
  Tone,
  Act,
  Action,
  IconName,
  ListRow,
  Figure,
  Block,
  PanelModel,
  PanelContext,
  SummaryItem,
} from './panels-types.ts';

import type {
  Action,
  Block,
  ListRow,
  PanelContext,
  PanelModel,
  SummaryItem,
} from './panels-types.ts';
import {
  BUS_VALUE,
  LINE_TABS,
  TRAM_VALUE,
  busDot,
  busDotTip,
  busName,
  busStatus,
  busesWhere,
  colourHex,
  conditionTone,
  gameTime,
  lineDot,
  lineDotTip,
  lineName,
  money,
  offsetTime,
  percent,
  stopName,
} from './panels-format.ts';
import { depotPicker } from './panels-fleet.ts';

/**
 * What the line, depot and bus panels show, worked out from the sim's last
 * output. Pure: it returns a description (a header, a row of actions, tabs
 * and the open tab's blocks) that panel.ts draws, and the actions name what
 * a button does, which the page turns into commands.
 */

export function busRow(ctx: PanelContext, i: number, withLine: boolean, sell: boolean): ListRow {
  const { fleet } = ctx;
  const id = fleet.id[i] ?? 0;
  const condition = fleet.condition[i] ?? 1;
  const status = busStatus(fleet, i);
  const line = ctx.lines.find((l) => l.id === fleet.line[i]);
  const parked = (fleet.mode[i] ?? 0) === BusMode.depot;
  const tram = fleet.tram?.[i] === 1;
  return {
    open: { act: 'openBus', arg: id, tip: tram ? 'Open the tram' : 'Open the bus' },
    dot: busDot(fleet, i),
    dotTip: busDotTip(fleet, i),
    title: busName(id, tram),
    sub:
      withLine && line !== undefined && !parked
        ? `${lineName(line.id)} · ${status.text}`
        : status.text,
    subTone: status.tone,
    figures: [
      ...(parked
        ? []
        : [
            {
              text: `${String(fleet.load[i] ?? 0)}/${String(tram ? tuning.TRAM_CAPACITY : tuning.BUS_CAPACITY)}`,
              tip: 'On board, of the seats',
            },
          ]),
      { text: percent(condition), tone: conditionTone(condition), tip: 'Condition' },
    ],
    button: sell
      ? {
          act: 'sellBus',
          arg: id,
          icon: 'sell',
          tip: `Sell for ${money(tram ? TRAM_VALUE : BUS_VALUE)}`,
        }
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
    head: [
      { text: '' },
      { text: 'Today', tip: 'Since midnight' },
      { text: 'Yesterday', tip: 'The whole of yesterday' },
    ],
    rows: [
      {
        label: 'Income',
        tip: 'Fares taken',
        cells: [cell(today, (t) => t.fares), cell(yesterday, (t) => t.fares)],
      },
      {
        label: 'Costs',
        tip: 'What its buses cost to run',
        cells: [cell(today, (t) => t.costs, -1), cell(yesterday, (t) => t.costs, -1)],
      },
      { label: 'Net', tip: 'Income less costs', cells: [net(today), net(yesterday)] },
      {
        label: 'Boardings',
        tip: 'People who got on',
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
      tip:
        depot === undefined ? 'No depot yet: place one with the Depot tool (5)' : 'Open its depot',
      id: 'line-go-depot',
      disabled: depot === undefined,
    },
    { act: 'depotMenu', icon: 'swap', tip: 'Change depot', id: 'line-depot', active: depotMenu },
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
    title: line.mode === 'tram' ? `${lineName(line.id)} · tram` : lineName(line.id),
    swatch: colourHex(line.colour),
    badge: line.mode === 'tram' ? 'Tram' : 'Bus',
    status,
    dot: lineDot(line),
    dotTip: lineDotTip(line),
    actions,
    tabs: LINE_TABS,
    tab,
    summary: lineSummary(line),
    body,
    popover: depotMenu ? depotPicker(ctx, line) : undefined,
  };
}

/** The line at a glance: today's takings, riders, buses out and their wear. */
function lineSummary(line: PanelLine): SummaryItem[] {
  const today = line.ledger?.today;
  const net = today === undefined ? undefined : today.fares - today.costs;
  return [
    {
      kind: 'tile',
      icon: 'money',
      label: 'Net today',
      value: net === undefined ? '--' : money(net),
      tone: net === undefined ? 'dim' : net >= 0 ? 'good' : 'bad',
      tip: 'Fares taken today, less what its buses cost to run',
    },
    {
      kind: 'tile',
      icon: 'boarding',
      label: 'Riders today',
      value: today === undefined ? '--' : String(today.boardings),
      tip: 'People who got on today',
    },
    {
      kind: 'tile',
      icon: line.mode === 'tram' ? 'tram' : 'bus',
      label: 'Running',
      value: `${String(line.buses)}/${String(line.needs)}`,
      tone: line.buses < line.needs ? 'warn' : undefined,
      tip: 'Vehicles running, of those the wait needs',
    },
    {
      kind: 'meter',
      label: 'Condition',
      text: percent(line.condition),
      fraction: line.condition,
      tone: conditionTone(line.condition),
      tip: 'Its vehicles’ average wear: 100% is new',
    },
  ];
}

function lineInfo(ctx: PanelContext, line: PanelLine, depot: DepotView | undefined): Block[] {
  const own = line.periods !== null;
  const ownTip = 'Set for each time of day below, or switch to City profile';
  const period = SERVICE_PERIOD_NAMES[ctx.period] ?? 'day';
  const blocks: Block[] = [
    { kind: 'section', title: 'Money' },
    tallyRows(line.ledger?.today, line.ledger?.yesterday),
    {
      kind: 'facts',
      rows: [
        {
          label: 'Since opened',
          tip: 'Every ride, and the money made, since the line opened',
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
          tip: 'How long the route is, all the way round',
          value: `${(line.length / 1000).toFixed(1)} km`,
        },
        {
          label: 'Round trip',
          tip: 'How long a bus takes to go all the way round',
          value: gameTime(line.roundTrip),
        },
        { label: 'Stops', tip: 'How many stops it calls at', value: String(line.stops.length) },
      ],
    },
    { kind: 'section', title: 'Service' },
    {
      kind: 'stepper',
      label: 'Every',
      tip: 'The wait between buses; the city profile scales it through the day',
      value: formatHeadway(line.baseHeadway),
      down: {
        act: 'headway',
        arg: -1,
        id: 'headway-down',
        disabled: own,
        tip: own ? ownTip : 'Buses more often',
      },
      up: {
        act: 'headway',
        arg: 1,
        id: 'headway-up',
        disabled: own,
        tip: own ? ownTip : 'Buses less often',
      },
      note: `${period} ${formatHeadway(line.targetHeadway)}`,
    },
    {
      kind: 'toggle',
      label: 'Periods',
      tip: 'How the wait changes through the day',
      options: [
        {
          act: 'ownPeriods',
          arg: 0,
          text: 'City profile',
          active: !own,
          id: 'line-profile',
          tip: 'Follow the city’s profile (Service)',
        },
        {
          act: 'ownPeriods',
          arg: 1,
          text: 'Own',
          active: own,
          id: 'line-own',
          tip: 'Set the wait for each time of day',
        },
      ],
    },
  ];
  if (own) {
    SERVICE_PERIOD_NAMES.forEach((name, p) => {
      blocks.push({
        kind: 'stepper',
        label: name,
        tip: `The wait between buses in the ${name}`,
        value: formatHeadway(line.periods?.[p] ?? 0),
        down: { act: 'periodDown', arg: p, tip: 'Buses more often' },
        up: { act: 'periodUp', arg: p, tip: 'Buses less often' },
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
          tip: 'Buses needed for this wait, now and at the busiest time',
          value: `${String(line.needs)} now · ${String(line.peakNeeds)} at peak`,
          tone: short ? 'warn' : undefined,
        },
        {
          label: 'Running',
          tip: 'The wait between buses as they run now',
          value: Number.isFinite(line.headway) ? `every ${gameTime(line.headway)}` : 'no buses',
        },
        {
          label: 'Depot',
          tip: 'Where its buses come from and go for service',
          value: depot === undefined ? 'None: place one (5)' : ctx.depotName(depot),
          tone: depot === undefined ? 'bad' : undefined,
          open:
            depot === undefined
              ? undefined
              : { act: 'openDepot', arg: depot.id, tip: 'Open the depot' },
        },
        {
          label: 'Condition',
          tip: 'Its buses’ average wear: 100% is new',
          value: percent(line.condition),
          tone: conditionTone(line.condition),
        },
      ],
    },
    {
      kind: 'stepper',
      label: 'Fare',
      tip: 'What each rider pays',
      value: money(line.fare),
      down: { act: 'fare', arg: -1, id: 'fare-down', tip: 'Lower the fare by §0.50' },
      up: { act: 'fare', arg: 1, id: 'fare-up', tip: 'Raise the fare by §0.50' },
    },
  );
  return blocks;
}

function lineStops(ctx: PanelContext, line: PanelLine, depot: DepotView | undefined): Block[] {
  const index = new Map(ctx.stops.map((s, i) => [s.id, i]));
  const { visits } = line;
  const rows: ListRow[] = [
    depot === undefined
      ? {
          title: 'No depot',
          sub: 'Place one with the Depot tool (5)',
          subTone: 'bad',
          dot: 'bad',
          dotTip: 'No depot, so no buses can run',
        }
      : {
          open: { act: 'openDepot', arg: depot.id, tip: 'Open the depot' },
          title: ctx.depotName(depot),
          sub: `${String(depot.spares)} of ${String(depot.buses)} available`,
          subTone: depot.spares === 0 ? 'warn' : 'dim',
          dot: depot.spares === 0 && line.buses < line.needs ? 'warn' : 'ok',
          dotTip:
            depot.spares === 0 && line.buses < line.needs
              ? 'No spare buses, and the line is short'
              : 'Buses come from here',
        },
  ];
  const removable = line.stops.length > 2;
  visits.forEach((visit, k) => {
    const at = index.get(visit.stop);
    const waiting = at === undefined ? 0 : (ctx.waiting[at] ?? 0);
    const gaveUp = at === undefined ? 0 : (ctx.gaveUp[at] ?? 0);
    rows.push({
      open: { act: 'showStop', arg: visit.stop, tip: 'Show the stop on the map' },
      title: stopName(visit.stop),
      sub: gaveUp > 0 ? `${String(gaveUp)} gave up today` : undefined,
      subTone: gaveUp > 0 ? 'warn' : undefined,
      figures: [
        { text: offsetTime(visit.offset), tone: 'dim', tip: 'Time from the first stop' },
        {
          text: `${String(waiting)} waiting`,
          tone: waiting > 0 ? undefined : 'dim',
          tip: 'People waiting here now',
        },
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

/** "A", "A and B", "A, B and C". */
export function listed(items: readonly string[]): string {
  return items.length < 2
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;
}

/** What a confirm popover asks, and its button. */
export interface Confirm {
  readonly text: string;
  readonly ok: string;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/**
 * The question to ask before `commands` go to the sim, when they take
 * something away (a stop, a line, a depot, a bus); undefined when they
 * don't, and they can go straight away.
 */
export function confirmFor(ctx: PanelContext, commands: readonly Command[]): Confirm | undefined {
  for (const c of commands) {
    switch (c.type) {
      case 'removeStop': {
        const on = ctx.lines.filter((l) => l.stops.includes(c.stop));
        const gone = on.filter((l) => new Set(l.stops.filter((s) => s !== c.stop)).size < 2);
        const kept = on.filter((l) => !gone.includes(l));
        const parts = [
          kept.length === 0
            ? ''
            : ` ${listed(kept.map((l) => lineName(l.id)))} no longer ${kept.length === 1 ? 'calls' : 'call'} there.`,
          gone.length === 0
            ? ''
            : ` ${listed(gone.map((l) => lineName(l.id)))} ${gone.length === 1 ? 'is' : 'are'} left with one stop and removed.`,
        ];
        return { text: `Remove ${stopName(c.stop)}?${parts.join('')}`, ok: 'Remove' };
      }
      case 'editLine': {
        const line = ctx.lines.find((l) => l.id === c.line);
        if (line === undefined || c.stops.length >= line.stops.length) {
          break;
        }
        const dropped = [...new Set(line.stops.filter((s) => !c.stops.includes(s)))];
        return {
          text: `Take ${listed(dropped.map(stopName))} off ${lineName(line.id)}? The stop stays for other lines.`,
          ok: 'Take off',
        };
      }
      case 'removeLine': {
        const line = ctx.lines.find((l) => l.id === c.line);
        const out = line?.buses ?? 0;
        return {
          text: `Remove ${lineName(c.line)}?${out === 0 ? '' : ` Its ${plural(out, 'bus', 'buses')} ${out === 1 ? 'drives' : 'drive'} back to the depot, riders get off.`} Its stops stay.`,
          ok: 'Remove',
        };
      }
      case 'removeDepot': {
        const depot = ctx.depots.find((d) => d.id === c.depot);
        if (depot === undefined) {
          break;
        }
        const lines = ctx.lines.filter((l) => l.depot === depot.id);
        const others = ctx.depots.length > 1;
        const sold =
          depot.buses === 0
            ? ''
            : ` Its ${plural(depot.buses, 'bus', 'buses')} ${depot.buses === 1 ? 'is' : 'are'} sold for ${money(depot.buses * BUS_VALUE)}.`;
        const moved =
          lines.length === 0
            ? ''
            : ` ${listed(lines.map((l) => lineName(l.id)))} ${others ? `${lines.length === 1 ? 'moves' : 'move'} to the nearest other depot, with no buses yet` : `${lines.length === 1 ? 'loses its depot and stops' : 'lose their depot and stop'} running`}.`;
        return { text: `Close ${ctx.depotName(depot)}?${sold}${moved}`, ok: 'Close depot' };
      }
      case 'sellBus': {
        const i = fleetIndex(ctx.fleet, c.bus);
        const load = i < 0 ? 0 : (ctx.fleet.load[i] ?? 0);
        const line = i < 0 ? undefined : ctx.lines.find((l) => l.id === ctx.fleet.line[i]);
        const tram = i >= 0 && ctx.fleet.tram?.[i] === 1;
        return {
          text: `Sell ${busName(c.bus, tram)} for ${money(tram ? TRAM_VALUE : BUS_VALUE)}?${load === 0 ? '' : ` Its ${plural(load, 'rider')} get off where it is.`}${line === undefined ? '' : ` ${lineName(line.id)} runs one bus short until a spare takes over.`}`,
          ok: 'Sell',
        };
      }
      case 'sellBuses': {
        const depot = ctx.depots.find((d) => d.id === c.depot);
        const n = Math.min(c.count, depot?.inDepot ?? c.count);
        return {
          text: `Sell ${n === 1 ? 'a bus' : plural(n, 'bus', 'buses')} parked in ${depot === undefined ? 'the depot' : ctx.depotName(depot)} for ${money(n * BUS_VALUE)}? The most worn ${n === 1 ? 'goes' : 'go'} first.`,
          ok: 'Sell',
        };
      }
      // These add or change, and take nothing away.
      case 'buyBuses':
      case 'closeStreet':
      case 'createLine':
      case 'placeDepot':
      case 'placeStop':
      case 'sendBusToDepot':
      case 'setLineDepot':
      case 'setLineFare':
      case 'setLineHeadway':
      case 'setServiceProfile':
      case 'layTrack':
      case 'linkTrack':
        break;
      // Taken up at once like a closed street: the sim refuses track a line or depot uses.
      case 'removeTrack':
        break;
    }
  }
  return undefined;
}
