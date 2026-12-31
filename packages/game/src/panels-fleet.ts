import type { DepotView } from '@neon-transit/sim';
import { BusMode, tuning } from '@neon-transit/sim';
import { TICKS_PER_SECOND } from '@neon-transit/core';
import type { PanelLine, Rider } from './fleet.ts';
import { FleetFlag, fleetIndex } from './fleet.ts';
import { busRow } from './panels.ts';
import type {
  Action,
  Block,
  ListRow,
  PanelContext,
  PanelModel,
  SummaryItem,
} from './panels-types.ts';
import {
  BUS_TABS,
  BUS_VALUE,
  DEPOT_TABS,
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
  percent,
  stopName,
} from './panels-format.ts';

/** The depots a line could take its buses from. */
export function depotPicker(ctx: PanelContext, line: PanelLine): Block[] {
  const rows: ListRow[] = ctx.depots.map((d) => {
    const seconds = line.depotTimes.find((t) => t.depot === d.id)?.seconds ?? Infinity;
    const away = Number.isFinite(seconds) ? `${gameTime(seconds)} away` : 'no way there';
    return {
      open: {
        act: 'setDepot',
        arg: d.id,
        active: d.id === line.depot,
        tip: d.id === line.depot ? 'Its depot now' : 'Take its buses from here',
      },
      dot: d.id === line.depot ? 'ok' : undefined,
      dotTip: d.id === line.depot ? 'Its depot now' : undefined,
      title: ctx.depotName(d),
      sub: `${String(d.spares)} spare · ${away}`,
      subTone: d.spares === 0 ? 'warn' : 'dim',
    };
  });
  rows.push({
    open: { act: 'pickDepot', id: 'line-pick-depot', tip: 'Click a depot on the map' },
    title: 'Pick on map…',
  });
  return [{ kind: 'list', rows, empty: '' }];
}

/** The depot panel. */
export function depotPanel(ctx: PanelContext, depot: DepotView, tab: string): PanelModel {
  const tram = depot.mode === 'tram';
  const what = tram ? 'tram' : 'bus';
  const actions: Action[] = [
    {
      act: 'buyBus',
      arg: depot.id,
      icon: 'buy',
      tip: `Buy a ${what} (${money(tram ? tuning.TRAM_COST : tuning.BUS_COST)})`,
      id: 'depot-buy',
    },
    {
      act: 'sellSpare',
      arg: depot.id,
      icon: 'sell',
      tip:
        depot.inDepot === 0
          ? `No ${tram ? 'trams' : 'buses'} parked here to sell`
          : `Sell a parked ${what} for ${money(tram ? TRAM_VALUE : BUS_VALUE)}`,
      id: 'depot-sell',
      disabled: depot.inDepot === 0,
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
          {
            label: 'Buses',
            tip: 'Buses it owns, of the spaces it has',
            value: `${String(depot.buses)} of ${String(depot.spaces)} spaces`,
          },
          {
            label: 'In depot',
            tip: 'Parked here now, and how many of those are ready to go out',
            value: `${String(depot.inDepot)} · ${String(depot.spares)} ready`,
          },
          {
            label: 'Value',
            tip: 'What its buses would sell for',
            value: money(depot.buses * BUS_VALUE),
          },
        ],
      },
      { kind: 'section', title: 'Lines' },
      {
        kind: 'list',
        rows: served.map((l) => ({
          open: { act: 'openLine', arg: l.id, tip: 'Open the line' },
          swatch: colourHex(l.colour),
          title: lineName(l.id),
          figures: [
            {
              text: `${String(l.buses)} of ${String(l.needs)}`,
              tone: l.buses < l.needs ? 'warn' : undefined,
              tip: 'Buses running, of those needed',
            },
          ],
          dot: lineDot(l),
          dotTip: lineDotTip(l),
        })),
        empty: 'Serves no lines yet',
      },
    ];
  }
  const short = served.some((l) => l.buses < l.needs);
  return {
    key: `depot:${String(depot.id)}`,
    kind: 'depot',
    title: tram ? `${ctx.depotName(depot)} · trams` : ctx.depotName(depot),
    badge: tram ? 'Tram depot' : 'Depot',
    summary: [
      {
        kind: 'tile',
        icon: tram ? 'tram' : 'bus',
        label: tram ? 'Trams' : 'Buses',
        value: String(depot.buses),
        tip: 'Vehicles it owns',
      },
      {
        kind: 'tile',
        icon: 'depot',
        label: 'Ready',
        value: `${String(depot.spares)}/${String(depot.inDepot)}`,
        tone: depot.spares === 0 && depot.buses > 0 ? 'warn' : undefined,
        tip: 'Ready to go out, of those parked here now',
      },
      {
        kind: 'tile',
        icon: 'money',
        label: 'Value',
        value: money(depot.buses * (tram ? TRAM_VALUE : BUS_VALUE)),
        tip: 'What its vehicles would sell for',
      },
      {
        kind: 'meter',
        label: 'Spaces',
        text: `${String(depot.buses)} / ${String(depot.spaces)}`,
        fraction: depot.spaces > 0 ? depot.buses / depot.spaces : 0,
        tone: depot.spaces > 0 && depot.buses >= depot.spaces ? 'warn' : undefined,
        tip: 'Vehicles it owns, of the spaces it has',
      },
    ] satisfies SummaryItem[],
    status: `${String(depot.spares)} of ${String(depot.buses)} available`,
    dot: depot.buses === 0 ? 'bad' : short && depot.spares === 0 ? 'warn' : 'ok',
    dotTip:
      depot.buses === 0
        ? 'No buses: buy some'
        : short && depot.spares === 0
          ? 'Its lines are short and it has no spares'
          : 'Has the buses its lines need',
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
      tip: parked
        ? 'Already in the depot'
        : goingIn
          ? 'Already heading to the depot'
          : 'Send it to its depot',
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
            open: { act: 'openPerson', arg: r.citizen, tip: 'Open their panel' },
            title: `To ${stopName(r.alight)}`,
            figures: [
              {
                text: `on ${gameTime((now - r.boardedTick) / TICKS_PER_SECOND)}`,
                tone: 'dim' as const,
                tip: 'Time on board',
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
          { label: 'Status', tip: 'What it’s doing now', value: status.text, tone: status.tone },
          {
            label: 'Condition',
            tip: '100% is new; it goes in for service when worn',
            value: percent(condition),
            tone: conditionTone(condition),
          },
          {
            label: 'Value',
            tip: 'What it sells for',
            value: money(fleet.tram?.[i] === 1 ? TRAM_VALUE : BUS_VALUE),
          },
          {
            label: 'Line',
            tip: 'The line it runs on',
            value: line === undefined ? 'None' : lineName(line.id),
            open:
              line === undefined
                ? undefined
                : { act: 'openLine', arg: line.id, tip: 'Open the line' },
          },
          {
            label: 'Depot',
            tip: 'Where it parks and is serviced',
            value: depot === undefined ? 'None' : ctx.depotName(depot),
            open:
              depot === undefined
                ? undefined
                : { act: 'openDepot', arg: depot.id, tip: 'Open the depot' },
          },
          {
            label: 'Boarded',
            tip: 'People who got on, today and since it was bought',
            value: `${String(fleet.boardedToday[i] ?? 0)} today · ${String(fleet.boarded[i] ?? 0)} total`,
          },
        ],
      },
    ];
  }
  return {
    key: `bus:${String(bus)}`,
    kind: 'bus',
    title: busName(bus, fleet.tram?.[i] === 1),
    swatch: line === undefined ? undefined : colourHex(line.colour),
    badge: fleet.tram?.[i] === 1 ? 'Tram' : 'Bus',
    summary: busSummary(ctx, i, parked),
    status: parked
      ? status.text
      : `${String(fleet.load[i] ?? 0)} / ${String(fleet.tram?.[i] === 1 ? tuning.TRAM_CAPACITY : tuning.BUS_CAPACITY)} on board`,
    dot: busDot(fleet, i),
    dotTip: busDotTip(fleet, i),
    actions,
    tabs: BUS_TABS,
    tab,
    body,
  };
}

/** The vehicle at a glance: how full and how worn it is, and what it has earned. */
function busSummary(ctx: PanelContext, i: number, parked: boolean): SummaryItem[] {
  const { fleet } = ctx;
  const tram = fleet.tram?.[i] === 1;
  const capacity = tram ? tuning.TRAM_CAPACITY : tuning.BUS_CAPACITY;
  const load = fleet.load[i] ?? 0;
  const condition = fleet.condition[i] ?? 1;
  return [
    {
      kind: 'tile',
      icon: 'boarding',
      label: 'Today',
      value: String(fleet.boardedToday[i] ?? 0),
      tip: 'People who got on today',
    },
    {
      kind: 'tile',
      icon: 'people',
      label: 'Total',
      value: (fleet.boarded[i] ?? 0).toLocaleString('en'),
      tip: 'People who got on since it was bought',
    },
    {
      kind: 'tile',
      icon: 'money',
      label: 'Value',
      value: money(tram ? TRAM_VALUE : BUS_VALUE),
      tip: 'What it sells for',
    },
    ...(parked
      ? []
      : [
          {
            kind: 'meter' as const,
            label: 'On board',
            text: `${String(load)} / ${String(capacity)}`,
            fraction: load / capacity,
            tone: load >= capacity ? ('warn' as const) : undefined,
            tip: 'Riders, of the places it has',
          },
        ]),
    {
      kind: 'meter',
      label: 'Condition',
      text: percent(condition),
      fraction: condition,
      tone: conditionTone(condition),
      tip: '100% is new; it goes in for service when worn',
    },
  ];
}
