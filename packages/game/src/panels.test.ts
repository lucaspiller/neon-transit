import { describe, expect, it } from 'vitest';
import type { DepotView, StopView } from '@neon-transit/sim';
import { BusFlag, BusMode } from '@neon-transit/sim';
import type { Fleet, PanelLine } from './fleet.ts';
import type { Block, PanelContext } from './panels.ts';
import {
  busPanel,
  busStatus,
  clock,
  depotPanel,
  insertAt,
  lineDot,
  linePanel,
  money,
  withoutVisit,
} from './panels.ts';

function line(over: Partial<PanelLine> = {}): PanelLine {
  return {
    id: 0,
    colour: 0x19e6ff,
    stops: [0, 1, 2],
    fare: 2,
    buses: 3,
    needs: 3,
    depot: 0,
    baseHeadway: 180,
    periods: null,
    targetHeadway: 180,
    headway: 180,
    roundTrip: 540,
    condition: 0.9,
    points: new Float32Array(0),
    edges: new Int32Array(0),
    lanes: new Float32Array(0),
    peakNeeds: 5,
    length: 4200,
    visits: [
      { stop: 0, offset: 0 },
      { stop: 1, offset: 95 },
      { stop: 2, offset: 250 },
    ],
    depotTimes: [
      { depot: 0, seconds: 130 },
      { depot: 1, seconds: Infinity },
    ],
    ...over,
  };
}

function depot(id: number, spares = 2): DepotView {
  return { id, spares, buses: 5, inDepot: spares, spaces: 8, lines: [0] } as unknown as DepotView;
}

/** One bus per entry: [id, mode, flags, next stop, line]. */
function fleet(buses: [number, number, number, number, number][]): Fleet {
  return {
    count: buses.length,
    id: buses.map((b) => b[0]),
    mode: buses.map((b) => b[1]),
    flags: buses.map((b) => b[2]),
    next: buses.map((b) => b[3]),
    line: buses.map((b) => b[4]),
    depot: buses.map(() => 0),
    condition: buses.map(() => 0.8),
    load: buses.map(() => 12),
    boardedToday: buses.map(() => 30),
    boarded: buses.map(() => 300),
  };
}

function ctx(over: Partial<PanelContext> = {}): PanelContext {
  return {
    stops: [0, 1, 2].map((id) => ({ id, x: id * 100, y: 0 }) as unknown as StopView),
    lines: [line()],
    depots: [depot(0), depot(1, 0)],
    period: 1,
    waiting: [4, 0, 7],
    gaveUp: [0, 3, 0],
    fleet: fleet([
      [2, BusMode.line, 0, 1, 0],
      [0, BusMode.depot, 0, -1, -1],
    ]),
    tick: 600,
    depotName: (d) => `Depot ${String(d.id + 1)}`,
    ...over,
  };
}

function list(blocks: readonly Block[]) {
  const found = blocks.find((b) => b.kind === 'list');
  if (found?.kind !== 'list') {
    throw new Error('no list');
  }
  return found.rows;
}

describe('panels', () => {
  it('formats money and m:ss', () => {
    expect(money(-1234.4)).toBe('−§1,234');
    expect(clock(95)).toBe('1:35');
  });

  it('dots a line green, amber when short or people gave up, red with no depot', () => {
    expect(lineDot(line())).toBe('ok');
    expect(lineDot(line({ buses: 2 }))).toBe('warn');
    expect(
      lineDot(
        line({
          ledger: {
            line: 0,
            today: { boardings: 0, fares: 0, costs: 0 },
            yesterday: { boardings: 0, fares: 0, costs: 0 },
            total: { boardings: 0, fares: 0, costs: 0 },
            gaveUp: 2,
          },
        }),
      ),
    ).toBe('warn');
    expect(lineDot(line({ depot: -1 }))).toBe('bad');
  });

  it('says what a bus is doing', () => {
    const f = fleet([
      [0, BusMode.line, 0, 4, 0],
      [1, BusMode.line, BusFlag.urgent, 4, 0],
      [2, BusMode.depot, BusFlag.servicing, -1, -1],
      [3, BusMode.out, 0, -1, 0],
      [4, BusMode.back, 0, -1, 0],
    ]);
    expect([0, 1, 2, 3, 4].map((i) => busStatus(f, i).text)).toEqual([
      'To Stop 5',
      'Urgent · to Stop 5',
      'In for service',
      'Driving out',
      'Heading to depot',
    ]);
  });

  it("lists a line's depot first, then each stop with its offset, waiting and give-ups", () => {
    const rows = list(linePanel(ctx(), line(), 'stops', false).body);
    expect(rows.map((r) => r.title)).toEqual(['Depot 1', 'Stop 1', 'Stop 2', 'Stop 3']);
    expect(rows[0]?.sub).toBe('2 of 5 available');
    expect(rows[2]?.figures?.map((f) => f.text)).toEqual(['+1:35', '0 waiting']);
    expect(rows[2]?.sub).toBe('3 gave up today');
    expect(rows[1]?.button?.disabled).toBe(false);
  });

  it("can't take a stop off a two-stop line", () => {
    const two = line({ stops: [0, 1], visits: line().visits.slice(0, 2) });
    expect(list(linePanel(ctx(), two, 'stops', false).body)[1]?.button?.disabled).toBe(true);
    expect(withoutVisit(two, 0)).toBeUndefined();
    expect(withoutVisit(line(), 1)).toEqual([0, 2]);
  });

  it('offers each depot with its drive, and picking on the map', () => {
    const menu = linePanel(ctx(), line(), 'info', true).popover ?? [];
    expect(list(menu).map((r) => r.sub ?? r.title)).toEqual([
      '2 spare · 2 min away',
      '0 spare · no way there',
      'Pick on map…',
    ]);
  });

  it("lists a depot's buses, parked too, by id with a sell button each", () => {
    const rows = list(depotPanel(ctx(), depot(0), 'buses').body);
    expect(rows.map((r) => r.title)).toEqual(['Bus 1', 'Bus 3']);
    expect(rows[1]?.sub).toBe('Line 1 · To Stop 2');
    expect(rows.every((r) => r.button?.act === 'sellBus')).toBe(true);
  });

  it("shows a bus's riders oldest first with time on board", () => {
    const model = busPanel(ctx(), 2, 'riders', false, [
      { citizen: 9, alight: 2, boardedTick: 540 },
      { citizen: 4, alight: 0, boardedTick: 0 },
    ]);
    expect(model?.status).toBe('12 / 60 on board');
    expect(list(model?.body ?? []).map((r) => r.title)).toEqual(['To Stop 1', 'To Stop 3']);
    expect(busPanel(ctx(), 99, 'info', false, [])).toBeUndefined();
  });

  it('puts a new stop where the detour is smallest', () => {
    const at = (id: number) =>
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ][id];
    expect(insertAt([0, 1, 2], { x: 50, y: 5 }, at)).toBe(1);
    expect(insertAt([0, 1, 2], { x: 110, y: 50 }, at)).toBe(2);
  });
});
