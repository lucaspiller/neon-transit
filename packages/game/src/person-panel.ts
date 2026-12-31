import type { City } from '@neon-transit/core';
import { formatTimeOfDay, TICKS_PER_DAY, TICKS_PER_HOUR } from '@neon-transit/core';
import type { CitizenDetail, CostParts, JourneyBreakdown } from '@neon-transit/sim';
import { Activity, CitizenFlag, Job, Mode, Phase } from '@neon-transit/sim';
import type {
  Act,
  Action,
  Block,
  ListRow,
  PanelContext,
  PanelModel,
  SummaryItem,
  Tone,
} from './panels.ts';
import { colourHex, lineName, percent, stopName } from './panels.ts';

/**
 * The person panel: one citizen, from the `citizen` worker call. Person
 * says who they are and what their day looks like; Journey shows how they
 * weigh the ways of making the trip they're on or about to make.
 */

export const PERSON_TABS = [
  { id: 'person', label: 'Person', tip: 'Where they live and work, and their day' },
  { id: 'journey', label: 'Journey', tip: 'How they weigh walking, the car and transit' },
] as const;

/** A lot as a person panel names it: what it is and its district, e.g. "Flats · Old Town". */
export function lotName(city: City | undefined, lot: number): string {
  if (city === undefined || lot < 0) {
    return '--';
  }
  const uses = city.lots.uses;
  let best = 'homes' as keyof typeof uses;
  let most = -1;
  for (const use of Object.keys(uses) as (keyof typeof uses)[]) {
    const v = uses[use][lot] ?? 0;
    if (v > most) {
      most = v;
      best = use;
    }
  }
  const dense = (city.lots.density[lot] ?? 0) >= 0.5;
  const what = {
    homes: dense ? 'Flats' : 'Houses',
    office: 'Offices',
    industry: 'Works',
    school: 'School',
    retail: 'Shops',
    leisure: 'Bars and venues',
  }[best];
  const district = city.districts.name[city.lots.district[lot] ?? -1];
  return district === undefined ? what : `${what} · ${district}`;
}

/** Where a trip with this purpose goes, as the end of "driving to …". */
function where(purpose: number, job: number): string {
  switch (purpose) {
    case Activity.home:
      return 'home';
    case Activity.work:
      return job === Job.school ? 'school' : 'work';
    case Activity.dailyGoods:
      return 'the shops';
    case Activity.bigShop:
      return 'a big shop';
    case Activity.nightOut:
      return 'a night out';
    default:
      return 'somewhere';
  }
}

/** What they're doing at a lot. */
function atActivity(activity: number, job: number): string {
  switch (activity) {
    case Activity.home:
      return 'At home';
    case Activity.work:
      return job === Job.school ? 'At school' : 'At work';
    case Activity.dailyGoods:
      return 'At the shops';
    case Activity.bigShop:
      return 'Doing a big shop';
    case Activity.nightOut:
      return 'On a night out';
    default:
      return 'Somewhere';
  }
}

/** What someone's doing, in a line: "Driving to work", "Waiting at Stop 12 for Line 3". */
export function personStatus(
  d: Pick<
    CitizenDetail,
    'phase' | 'mode' | 'activity' | 'purpose' | 'job' | 'stop' | 'line' | 'alight' | 'toStop'
  >,
): string {
  const to = where(d.purpose, d.job);
  switch (d.phase) {
    case Phase.at:
      return atActivity(d.activity, d.job);
    case Phase.wait:
      return `Waiting at ${stopName(d.stop)} for ${lineName(d.line)}`;
    case Phase.ride:
      return `On ${lineName(d.line)} to ${stopName(d.alight)}`;
    case Phase.drive:
      return `Driving to ${to}`;
    default:
      if (d.mode === Mode.drive) {
        return d.phase === Phase.doorIn ? `Walking in to ${to}` : `Walking to the car, for ${to}`;
      }
      if (d.mode === Mode.bus && d.toStop) {
        return `Walking to ${stopName(d.stop)}, for ${to}`;
      }
      return `Walking to ${to}`;
  }
}

/** A tick as a clock time, with the day when it isn't today: "07:42", "tomorrow 07:42". */
function clock(tick: number, now: number): string {
  const days = Math.floor(tick / TICKS_PER_DAY) - Math.floor(now / TICKS_PER_DAY);
  const time = formatTimeOfDay(tick);
  return days === 0 ? time : days === 1 ? `tomorrow ${time}` : `in ${String(days)} days, ${time}`;
}

/** Game hours as a clock time: 6.5 → "06:30"; 26.5 → "02:30". */
function hourClock(hours: number): string {
  return formatTimeOfDay(Math.round(hours * TICKS_PER_HOUR));
}

/** A place row's link: lights the building and takes the camera there. */
function showLot(lot: number): Act {
  return { act: 'showLot', arg: lot, tip: 'Light up the building and go there' };
}

/** The person panel; `detail` is the citizen as last asked (undefined until the first answer). */
export function personPanel(
  ctx: PanelContext,
  citizen: number,
  detail: CitizenDetail | undefined,
  tab: string,
  following: boolean,
  place: (lot: number) => string,
): PanelModel {
  const actions: Action[] = [
    {
      act: 'follow',
      icon: 'follow',
      tip: following ? 'Stop following (Esc)' : 'Follow them with the camera',
      id: 'person-follow',
      active: following,
    },
    { act: 'centre', icon: 'centre', tip: 'Centre the camera on them', id: 'person-centre' },
  ];
  const gaveUp = detail !== undefined && (detail.flags & CitizenFlag.gaveUp) !== 0;
  const base = {
    key: `person:${String(citizen)}`,
    kind: 'person' as const,
    title: `Person ${String(citizen + 1)}`,
    actions,
    tabs: PERSON_TABS,
    // The panel opens on 'info'; for a person that's the first tab.
    tab: tab === 'journey' ? tab : 'person',
  };
  if (detail === undefined) {
    return {
      ...base,
      status: 'Looking them up…',
      dot: 'ok',
      dotTip: 'Asking the simulation',
      body: [{ kind: 'note', text: 'Looking them up…', tone: 'dim' }],
    };
  }
  const line = ctx.lines.find((l) => l.id === detail.line);
  const onLine = detail.phase === Phase.wait || detail.phase === Phase.ride;
  return {
    ...base,
    swatch: onLine && line !== undefined ? colourHex(line.colour) : undefined,
    badge: gaveUp ? 'Gave up' : undefined,
    summary: personSummary(detail),
    status: personStatus(detail),
    dot: gaveUp ? 'warn' : 'ok',
    dotTip: gaveUp
      ? 'Gave up in a jam this trip and walked on'
      : 'On their way, or where they mean to be',
    body: tab === 'journey' ? journeyBlocks(ctx, detail, place) : personBlocks(ctx, detail, place),
  };
}

/** The person at a glance: their job, whether they drive, and how they're getting about now. */
function personSummary(d: CitizenDetail): SummaryItem[] {
  const school = d.job === Job.school;
  const onTrip = d.phase !== Phase.at;
  const way = [
    { icon: 'walk', text: 'On foot' },
    { icon: 'car', text: 'By car' },
    { icon: 'bus', text: 'Transit' },
  ] as const;
  const now = way[d.mode];
  return [
    {
      kind: 'tile',
      icon: school ? 'school' : 'work',
      label: school ? 'School' : 'Work',
      value: d.work < 0 ? 'None' : school ? 'Pupil' : 'Job',
      tone: d.work < 0 ? 'dim' : undefined,
      tip: school ? 'Where they go to school' : 'Whether they have a job',
    },
    {
      kind: 'tile',
      icon: 'car',
      label: 'Drives',
      value: d.drives ? 'Yes' : 'No',
      tone: d.drives ? undefined : 'dim',
      tip: 'Whether they drive at all: people who don’t walk or take transit',
    },
    {
      kind: 'tile',
      icon: onTrip && now !== undefined ? now.icon : 'home',
      label: 'Now',
      value: onTrip && now !== undefined ? now.text : 'Stopped',
      tip: 'How they’re getting about',
    },
  ];
}

function personBlocks(
  ctx: PanelContext,
  d: CitizenDetail,
  place: (lot: number) => string,
): Block[] {
  const school = d.job === Job.school;
  const job = school ? 'School' : 'Work';
  const onTrip = d.phase !== Phase.at;
  const rows: Extract<Block, { kind: 'facts' }>['rows'][number][] = [
    { label: 'Home', tip: 'Where they live', value: place(d.home), open: showLot(d.home) },
    {
      label: job,
      tip: school ? 'Where they go to school' : 'Where they work',
      value: d.work < 0 ? 'No job' : place(d.work),
      tone: d.work < 0 ? 'dim' : undefined,
      open: d.work < 0 ? undefined : showLot(d.work),
    },
    {
      label: 'Drives',
      tip: 'Whether they drive at all: people who don’t walk or take transit',
      value: d.drives ? 'Yes' : 'No',
      tone: d.drives ? undefined : 'dim',
    },
    { label: 'Now', tip: 'What they’re doing', value: personStatus(d) },
  ];
  if (d.lot !== d.dest) {
    rows.push({
      label: onTrip ? 'Going to' : 'Next',
      tip: onTrip ? 'Where this trip ends' : 'Their next trip, and when they leave',
      value: `${place(d.dest)}${onTrip ? '' : ` · leaves ${clock(d.departTick, ctx.tick)}`}`,
      open: showLot(d.dest),
    });
  }
  const day: Extract<Block, { kind: 'facts' }>['rows'][number][] = [];
  if (d.hours !== null) {
    const shift =
      d.job === Job.industry ? (d.shift === 0 ? ' (early shift)' : ' (late shift)') : '';
    day.push(
      {
        label: 'Starts',
        tip: `When they get to ${school ? 'school' : 'work'}: somewhere in this window`,
        value: `${hourClock(d.hours.start.from)} to ${hourClock(d.hours.start.to)}${shift}`,
      },
      {
        label: 'Ends',
        tip: 'When they leave for home: somewhere in this window',
        value: `${hourClock(d.hours.end.from)} to ${hourClock(d.hours.end.to)}`,
      },
    );
  }
  const errand =
    d.purpose === Activity.dailyGoods ||
    d.purpose === Activity.bigShop ||
    d.purpose === Activity.nightOut;
  if (errand && d.lot !== d.dest) {
    day.push({
      label: d.purpose === Activity.nightOut ? 'Night out' : 'Errand',
      tip: 'Planned on top of the usual day',
      value: `${where(d.purpose, d.job)}${onTrip ? ', on the way' : `, leaves ${clock(d.departTick, ctx.tick)}`}`,
    });
    if (d.after !== d.dest) {
      day.push({
        label: 'Then',
        tip: 'Where they go after it',
        value: place(d.after),
        open: showLot(d.after),
      });
    }
  } else if (d.hours === null) {
    day.push({
      label: 'Day',
      tip: 'Without a job, their day is errands and nights out',
      value: 'No job: errands and the odd night out',
      tone: 'dim',
    });
  }
  return [
    { kind: 'facts', rows },
    { kind: 'section', title: 'Their day' },
    { kind: 'facts', rows: day },
  ];
}

const SHAPES = ['walk', 'drive', 'bus'] as const;
const MODE_OF = { walk: Mode.walk, drive: Mode.drive, bus: Mode.bus } as const;

/** Weighted seconds, rounded: "1,120". */
function seconds(value: number): string {
  return Math.round(value).toLocaleString('en');
}

function journeyBlocks(
  ctx: PanelContext,
  d: CitizenDetail,
  place: (lot: number) => string,
): Block[] {
  const j = d.journey;
  if (j === null) {
    return [{ kind: 'note', text: 'No trip to make: staying put for now.', tone: 'dim' }];
  }
  const onTrip = d.phase !== Phase.at;
  const by = ['on foot', 'by car', 'by transit'][d.mode] ?? '';
  const heading = onTrip
    ? `To ${where(d.purpose, d.job)}, ${by}`
    : `Next: to ${where(d.purpose, d.job)}, leaving ${clock(d.departTick, ctx.tick)}`;
  const blocks: Block[] = [
    { kind: 'section', title: heading },
    { kind: 'note', text: `${place(d.lot)} → ${place(d.dest)}`, tone: 'dim' },
  ];
  if (j.direct) {
    blocks.push(costTable(j, onTrip ? d.mode : -1), {
      kind: 'note',
      text: 'A short walk round the corner: no other way to go.',
      tone: 'dim',
    });
    return blocks;
  }
  blocks.push(costTable(j, onTrip ? d.mode : -1), {
    kind: 'note',
    text: 'Weighted seconds: what each part feels like to them. Each way’s chance comes from the totals, cheapest most likely.',
    tone: 'dim',
  });
  blocks.push({ kind: 'section', title: 'Transit plan' });
  blocks.push(...transitPlan(ctx, j, d));
  return blocks;
}

/** The cost table: a column per way, a row per part, then the total and the chance. */
function costTable(j: JourneyBreakdown, chosen: number): Block {
  const possible = (p: CostParts) => p.total !== Infinity;
  const cheapest = Math.min(...SHAPES.map((s) => j[s].total));
  const none = (shape: (typeof SHAPES)[number]) =>
    shape === 'drive' && !j.canDrive ? 'no car' : '--';
  const cell = (shape: (typeof SHAPES)[number], text: (p: CostParts) => string) => {
    const p = j[shape];
    return possible(p) ? { text: text(p) } : { text: none(shape), tone: 'dim' as const };
  };
  const part = (pick: (p: CostParts) => number) => (p: CostParts) => {
    const v = pick(p);
    return v === 0 ? '' : seconds(v);
  };
  return {
    kind: 'table',
    head: [
      { text: '' },
      { text: 'Walk', tip: 'Walking all the way' },
      {
        text: 'Car',
        tip: j.canDrive
          ? 'Out to a car, drive, park and walk in'
          : 'They don’t drive: walking or transit only',
      },
      { text: 'Transit', tip: 'Walk to a stop, ride (changing if it pays), walk on' },
    ],
    rows: [
      {
        label: 'Walking',
        tip: 'On foot: door to street, to and from stops, or all the way',
        cells: SHAPES.map((s) =>
          cell(
            s,
            part((p) => p.walking),
          ),
        ),
      },
      {
        label: 'Waiting',
        tip: 'At stops: half of each line’s headway, weighted',
        cells: SHAPES.map((s) =>
          cell(
            s,
            part((p) => p.waiting),
          ),
        ),
      },
      {
        label: 'Moving',
        tip: 'In the car, or on board',
        cells: SHAPES.map((s) =>
          cell(
            s,
            part((p) => p.moving),
          ),
        ),
      },
      {
        label: 'Fixed',
        tip: 'The car’s flat cost; transit’s hassle of each boarding',
        cells: SHAPES.map((s) =>
          cell(
            s,
            part((p) => p.fixed),
          ),
        ),
      },
      {
        label: 'Fare, fuel',
        tip: 'Each line’s fare, or the car’s fuel, as time',
        cells: SHAPES.map((s) =>
          cell(
            s,
            part((p) => p.fare),
          ),
        ),
      },
      {
        label: 'Parking',
        tip: 'Finding a space at the far end, and paying for it where parking is paid',
        cells: SHAPES.map((s) =>
          cell(
            s,
            part((p) => p.parking),
          ),
        ),
      },
      {
        label: 'Total',
        tip: 'What the way costs them, all in',
        cells: SHAPES.map((s) => {
          const p = j[s];
          return possible(p)
            ? { text: seconds(p.total), tone: p.total === cheapest ? ('good' as const) : undefined }
            : { text: none(s), tone: 'dim' as const };
        }),
      },
      {
        label: 'Chance',
        tip: 'How likely they are to pick each way; the one they picked is marked',
        cells: SHAPES.map((s, k) => {
          const share = j.shares[k] ?? 0;
          const tone: Tone | undefined = share === 0 ? 'dim' : undefined;
          return {
            text: `${percent(share)}${MODE_OF[s] === chosen ? ' ✓' : ''}`,
            tone: MODE_OF[s] === chosen ? 'good' : tone,
          };
        }),
      },
    ],
  };
}

/** Transit stop by stop: walk to the first stop, each ride (walking between stops for a change), walk on. */
function transitPlan(ctx: PanelContext, j: JourneyBreakdown, d: CitizenDetail): Block[] {
  if (j.rides.length === 0) {
    return [
      {
        kind: 'note',
        text: 'No transit way: no stop with a line in walking reach of both ends.',
        tone: 'dim',
      },
    ];
  }
  const rows: ListRow[] = [];
  const walkTo = (stop: number) => {
    rows.push({
      open: { act: 'showStop', arg: stop, tip: 'Show the stop on the map' },
      title: `Walk to ${stopName(stop)}`,
    });
  };
  j.rides.forEach((ride, k) => {
    const before = j.rides[k - 1];
    if (before?.to !== ride.from) {
      walkTo(ride.from);
    } else {
      rows.push({ title: `Change at ${stopName(ride.from)}`, sub: 'Same stop', subTone: 'dim' });
    }
    const line = ctx.lines.find((l) => l.id === ride.line);
    rows.push({
      open: { act: 'openLine', arg: ride.line, tip: 'Open the line' },
      swatch: line === undefined ? undefined : colourHex(line.colour),
      title: `${lineName(ride.line)} to ${stopName(ride.to)}`,
    });
  });
  rows.push({ title: `Walk on to ${where(d.purpose, d.job)}` });
  const blocks: Block[] = [{ kind: 'list', rows, empty: '' }];
  if (j.walksOn) {
    blocks.push({
      kind: 'note',
      text: `Priced as this ride, but at ${stopName(j.rides[0]?.from ?? -1)} walking on is cheaper than waiting and riding, so whoever picks transit walks the rest from there.`,
      tone: 'warn',
    });
  }
  return blocks;
}
