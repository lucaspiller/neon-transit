import { describe, expect, it } from 'vitest';
import type { CitizenDetail, CostParts, JourneyBreakdown } from '@neon-transit/sim';
import { Activity, CitizenFlag, Job, Mode, Phase, TEST_MAPS, tuning } from '@neon-transit/sim';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import type { Fleet, PanelLine } from './fleet.ts';
import type { Block, PanelContext } from './panels.ts';
import { lotName, personPanel, personStatus } from './person-panel.ts';

const noFleet: Fleet = {
  count: 0,
  id: [],
  mode: [],
  flags: [],
  next: [],
  line: [],
  depot: [],
  condition: [],
  load: [],
  boardedToday: [],
  boarded: [],
};

function ctx(): PanelContext {
  return {
    stops: [],
    lines: [{ id: 2, colour: 0xff8800 } as unknown as PanelLine],
    depots: [],
    period: 0,
    waiting: [],
    gaveUp: [],
    fleet: noFleet,
    tick: Math.round(7 * TICKS_PER_HOUR),
    depotName: () => '',
  };
}

function cost(p: Partial<CostParts>): CostParts {
  const full = { walking: 0, waiting: 0, moving: 0, fixed: 0, fare: 0, parking: 0, ...p };
  return {
    ...full,
    total: full.walking + full.waiting + full.moving + full.fixed + full.fare + full.parking,
  };
}

/** The doc's example: walk 1,160, car 650, transit 565 with one change. */
const journey: JourneyBreakdown = {
  walk: cost({ walking: 1160 }),
  drive: cost({ walking: 40, moving: 250, fixed: 360, parking: 0 }),
  bus: cost({ walking: 210, waiting: 25, moving: 260, fixed: 30, fare: 40 }),
  shares: [0, 0.21, 0.79],
  rides: [
    { line: 1, from: 3, to: 8 },
    { line: 4, from: 30, to: 39 },
    { line: 2, from: 39, to: 44 },
  ],
  walksOn: false,
  direct: false,
  canDrive: true,
};

function detail(over: Partial<CitizenDetail> = {}): CitizenDetail {
  return {
    citizen: 41,
    phase: Phase.at,
    mode: Mode.walk,
    flags: 0,
    home: 10,
    work: 20,
    job: Job.office,
    shift: 0,
    lot: 10,
    activity: Activity.home,
    dest: 20,
    purpose: Activity.work,
    after: 10,
    departTick: Math.round(7.7 * TICKS_PER_HOUR),
    tripStart: 0,
    stop: -1,
    line: -1,
    alight: -1,
    bus: -1,
    toStop: false,
    drives: true,
    hours: { start: tuning.RHYTHM.officeIn, end: tuning.RHYTHM.officeOut },
    today: 0,
    errandDay: 0,
    nightDay: 0,
    journey,
    ...over,
  };
}

const place = (lot: number) => `Lot ${String(lot)}`;

function facts(blocks: readonly Block[], n = 0) {
  const found = blocks.filter((b) => b.kind === 'facts')[n];
  if (found?.kind !== 'facts') {
    throw new Error('no facts');
  }
  return Object.fromEntries(found.rows.map((r) => [r.label, r.value]));
}

describe('person panel', () => {
  it('says what someone is doing in a line', () => {
    expect(personStatus(detail())).toBe('At home');
    expect(personStatus(detail({ activity: Activity.work, job: Job.school }))).toBe('At school');
    expect(personStatus(detail({ phase: Phase.drive, mode: Mode.drive }))).toBe('Driving to work');
    expect(personStatus(detail({ phase: Phase.walk, mode: Mode.drive }))).toBe(
      'Walking to the car, for work',
    );
    expect(personStatus(detail({ phase: Phase.wait, mode: Mode.bus, stop: 11, line: 2 }))).toBe(
      'Waiting at Stop 12 for Line 3',
    );
    expect(personStatus(detail({ phase: Phase.ride, mode: Mode.bus, line: 2, alight: 19 }))).toBe(
      'On Line 3 to Stop 20',
    );
    expect(personStatus(detail({ phase: Phase.walk, mode: Mode.bus, toStop: true, stop: 4 }))).toBe(
      'Walking to Stop 5, for work',
    );
    expect(
      personStatus(detail({ phase: Phase.walk, mode: Mode.walk, purpose: Activity.home })),
    ).toBe('Walking to home');
  });

  it('has follow and centre, and waits for the first answer', () => {
    const model = personPanel(ctx(), 41, undefined, 'person', false, place);
    expect(model.key).toBe('person:41');
    expect(model.kind).toBe('person');
    expect(model.title).toBe('Person 42');
    expect(model.actions.map((a) => a.act)).toEqual(['follow', 'centre']);
    expect(model.tabs.map((t) => t.id)).toEqual(['person', 'journey']);
    expect(model.status).toBe('Looking them up…');
    expect(personPanel(ctx(), 41, detail(), 'person', true, place).actions[0]?.active).toBe(true);
  });

  it('shows home, work, the next trip and their day', () => {
    const model = personPanel(ctx(), 41, detail(), 'person', false, place);
    expect(model.status).toBe('At home');
    expect(facts(model.body)).toEqual({
      Home: 'Lot 10',
      Work: 'Lot 20',
      Drives: 'Yes',
      Now: 'At home',
      Next: 'Lot 20 · leaves 07:42',
    });
    expect(facts(model.body, 1)).toEqual({ Starts: '06:30 to 09:30', Ends: '16:00 to 19:00' });
  });

  it('links each place to its building', () => {
    const block = personPanel(ctx(), 41, detail(), 'person', false, place).body[0];
    const rows = block?.kind === 'facts' ? block.rows : [];
    const links = Object.fromEntries(rows.map((r) => [r.label, r.open?.arg]));
    expect(links).toEqual({ Home: 10, Work: 20, Drives: undefined, Now: undefined, Next: 20 });
    expect(rows[0]?.open?.act).toBe('showLot');
  });

  it('shows a planned errand and where they go after, and no job', () => {
    const model = personPanel(
      ctx(),
      41,
      detail({
        work: -1,
        job: Job.none,
        hours: null,
        purpose: Activity.bigShop,
        after: 10,
        lot: 20,
        dest: 30,
        departTick: Math.round(31 * TICKS_PER_HOUR),
      }),
      'person',
      false,
      place,
    );
    expect(facts(model.body)['Work']).toBe('No job');
    expect(facts(model.body, 1)).toEqual({
      Errand: 'a big shop, leaves tomorrow 07:00',
      Then: 'Lot 10',
    });
  });

  it('marks someone who gave up in a jam', () => {
    const model = personPanel(
      ctx(),
      41,
      detail({ phase: Phase.walk, flags: CitizenFlag.gaveUp }),
      'person',
      false,
      place,
    );
    expect(model.dot).toBe('warn');
  });

  it('breaks each way’s cost into its parts, with the chances', () => {
    const model = personPanel(
      ctx(),
      41,
      detail({ phase: Phase.drive, mode: Mode.drive }),
      'journey',
      false,
      place,
    );
    const table = model.body.find((b) => b.kind === 'table');
    if (table?.kind !== 'table') {
      throw new Error('no table');
    }
    expect(table.head.map((h) => h.text)).toEqual(['', 'Walk', 'Car', 'Transit']);
    const rows = Object.fromEntries(table.rows.map((r) => [r.label, r.cells.map((c) => c.text)]));
    expect(rows).toEqual({
      Walking: ['1,160', '40', '210'],
      Waiting: ['', '', '25'],
      Moving: ['', '250', '260'],
      Fixed: ['', '360', '30'],
      'Fare, fuel': ['', '', '40'],
      Parking: ['', '', ''],
      Total: ['1,160', '650', '565'],
      Chance: ['0%', '21% ✓', '79%'],
    });
    const title = model.body.find((b) => b.kind === 'section');
    expect(title?.kind === 'section' && title.title).toBe('To work, by car');
  });

  it('shows the car as no way for someone who doesn’t drive', () => {
    const noCar: JourneyBreakdown = {
      ...journey,
      drive: cost({}),
      shares: [0, 0, 1],
      canDrive: false,
    };
    const model = personPanel(
      ctx(),
      41,
      detail({ drives: false, journey: { ...noCar, drive: { ...noCar.drive, total: Infinity } } }),
      'journey',
      false,
      place,
    );
    const table = model.body.find((b) => b.kind === 'table');
    if (table?.kind !== 'table') {
      throw new Error('no table');
    }
    const rows = Object.fromEntries(table.rows.map((r) => [r.label, r.cells.map((c) => c.text)]));
    expect(rows['Total']).toEqual(['1,160', 'no car', '565']);
    expect(
      facts(personPanel(ctx(), 41, detail({ drives: false }), 'person', false, place).body)[
        'Drives'
      ],
    ).toBe('No');
  });

  it('lists the transit plan stop by stop, walking between stops for a change', () => {
    const model = personPanel(ctx(), 41, detail(), 'journey', false, place);
    const lists = model.body.filter((b) => b.kind === 'list');
    const rows = lists[0]?.kind === 'list' ? lists[0].rows : [];
    expect(rows.map((r) => r.title)).toEqual([
      'Walk to Stop 4',
      'Line 2 to Stop 9',
      'Walk to Stop 31',
      'Line 5 to Stop 40',
      'Change at Stop 40',
      'Line 3 to Stop 45',
      'Walk on to work',
    ]);
    // The line's colour, from the panels' lines.
    expect(rows[5]?.swatch).toBe('#ff8800');
    const title = model.body.find((b) => b.kind === 'section');
    expect(title?.kind === 'section' && title.title).toBe('Next: to work, leaving 07:42');
  });

  it('says when there is no transit way, no trip, or only a walk', () => {
    const none = personPanel(
      ctx(),
      41,
      detail({ journey: { ...journey, bus: { ...cost({}), total: Infinity }, rides: [] } }),
      'journey',
      false,
      place,
    );
    expect(none.body.some((b) => b.kind === 'note' && b.text.startsWith('No transit way'))).toBe(
      true,
    );
    const stay = personPanel(ctx(), 41, detail({ journey: null }), 'journey', false, place);
    expect(stay.body).toEqual([
      { kind: 'note', text: 'No trip to make: staying put for now.', tone: 'dim' },
    ]);
    const walksOn = personPanel(
      ctx(),
      41,
      detail({ journey: { ...journey, walksOn: true } }),
      'journey',
      false,
      place,
    );
    expect(walksOn.body.some((b) => b.kind === 'note' && b.tone === 'warn')).toBe(true);
  });

  it('names a lot by its biggest use and its district', () => {
    // The grid: homes in the west, offices with some shops in the east.
    const city = TEST_MAPS.grid();
    const names = new Set(
      Array.from(
        { length: city.lots.district.length },
        (_, lot) => lotName(city, lot).split(' · ')[0],
      ),
    );
    expect([...names].sort((a, b) => (a ?? '').localeCompare(b ?? ''))).toEqual([
      'Houses',
      'Offices',
    ]);
    expect(lotName(undefined, 0)).toBe('--');
  });
});
