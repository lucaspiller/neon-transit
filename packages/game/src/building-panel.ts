import type { City, LandUse } from '@neon-transit/core';
import { BlockKind, LAND_USES, polygonCount, polygonRange } from '@neon-transit/core';
import type { BuildingDetail, CommuteMix, DistrictCounts, PersonGlance } from '@neon-transit/sim';
import { Activity, Job, tuning } from '@neon-transit/sim';
import type { Action, Block, ListRow, PanelContext, PanelModel, SummaryItem } from './panels.ts';
import { colourHex, lineName, percent, stopName } from './panels.ts';
import { lotName, personStatus } from './person-panel.ts';

/**
 * The building panel: one lot. Building says what's in it, who lives and
 * works there, how they get about and which stops are in reach; People
 * lists some of them, to open.
 */

export const BUILDING_TABS = [
  { id: 'building', label: 'Building', tip: 'What’s in it, who uses it and how they get about' },
  { id: 'people', label: 'People', tip: 'Who’s in now, who lives here and who works here' },
] as const;

/** Stops further than this from a building, metres in a straight line, are out of walking reach. */
export const STOP_REACH = Math.round((tuning.MAX_STOP_WALK * tuning.WALK_SPEED) / 1.3);
/** Stops listed in reach, at most. */
const STOPS_SHOWN = 4;

/** What each use's capacity counts, as the building panel says it. */
const USE_ROWS: Record<LandUse, { label: string; unit: string; tip: string }> = {
  homes: { label: 'Homes', unit: 'residents', tip: 'Room for this many people to live here' },
  office: { label: 'Offices', unit: 'jobs', tip: 'Office jobs: desks for this many' },
  industry: { label: 'Works', unit: 'jobs', tip: 'Jobs in workshops, warehouses and plants' },
  school: { label: 'School', unit: 'places', tip: 'Places for pupils' },
  retail: { label: 'Shops', unit: 'shoppers', tip: 'Shoppers it holds at once' },
  leisure: { label: 'Bars and venues', unit: 'guests', tip: 'Guests it holds at once' },
};

/** The renderer's building shapes, as a person would say them. */
const SHAPE_NAMES: Record<string, string> = {
  house: 'House',
  tenement: 'Tenement',
  midrise: 'Mid-rise block',
  tower: 'Tower',
  shed: 'Shed',
};

/** What the page knows of a building without asking the sim. */
export interface BuildingSite {
  readonly lot: number;
  /** The renderer's archetype (house, tenement, midrise, tower, shed); undefined with no building. */
  readonly shape: string | undefined;
  /** The lot's middle, city space. */
  readonly x: number;
  readonly y: number;
}

/** A lot's middle and area, m². */
export function lotShape(city: City, lot: number): { x: number; y: number; area: number } {
  const { polygons } = city.lots;
  const [begin, end] = polygonRange(polygons, lot);
  let x = 0;
  let y = 0;
  let twice = 0;
  for (let k = begin; k < end; k++) {
    const ax = polygons.x[k] ?? 0;
    const ay = polygons.y[k] ?? 0;
    const bx = polygons.x[k + 1 < end ? k + 1 : begin] ?? 0;
    const by = polygons.y[k + 1 < end ? k + 1 : begin] ?? 0;
    x += ax;
    y += ay;
    twice += ax * by - bx * ay;
  }
  const n = Math.max(1, end - begin);
  return { x: x / n, y: y / n, area: Math.abs(twice) / 2 };
}

/** The built lot (not a park's) that (x, y) is in, city space; undefined in a street, a park or the water. */
export function lotAt(city: City, x: number, y: number): number | undefined {
  const { polygons, block, uses } = city.lots;
  const n = polygonCount(polygons);
  for (let lot = 0; lot < n; lot++) {
    const [begin, end] = polygonRange(polygons, lot);
    let inside = false;
    for (let k = begin, j = end - 1; k < end; j = k++) {
      const xi = polygons.x[k] ?? 0;
      const yi = polygons.y[k] ?? 0;
      const xj = polygons.x[j] ?? 0;
      const yj = polygons.y[j] ?? 0;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    if (inside) {
      const park = city.blocks.kind[block[lot] ?? -1] === BlockKind.park;
      const empty = LAND_USES.every((u) => (uses[u][lot] ?? 0) === 0);
      return park || empty ? undefined : lot;
    }
  }
  return undefined;
}

/** Whole numbers with thousands commas. */
function count(n: number): string {
  return Math.round(n).toLocaleString('en');
}

/** "3 people", "1 person". */
function people(n: number): string {
  return `${count(n)} ${Math.round(n) === 1 ? 'person' : 'people'}`;
}

/** "12 of 15" against the room there is, or "53 · room for 15" past it; just the count with no room. */
function ofRoom(n: number, room: number): { value: string; tone?: 'warn' } {
  if (room < 0.5) {
    return { value: count(n) };
  }
  return n > Math.ceil(room)
    ? { value: `${count(n)} · room for ${count(room)}`, tone: 'warn' }
    : { value: `${count(n)} of ${count(room)}` };
}

/** "14 (40%)" of a total; just the count when the total is 0. */
function share(n: number, of: number): string {
  return of > 0 ? `${count(n)} (${percent(n / of)})` : count(n);
}

function districtName(city: City, d: number): string {
  return city.districts.name[d] ?? 'Out of town';
}

/** The top districts as one line: "Old Town 12 · Harbour 5". */
function districts(city: City, list: DistrictCounts): string {
  return list.map((d) => `${districtName(city, d.district)} ${count(d.people)}`).join(' · ');
}

/** The building panel; `detail` is the lot as last asked of the sim (undefined until the first answer). */
export function buildingPanel(
  ctx: PanelContext,
  city: City,
  site: BuildingSite,
  detail: BuildingDetail | undefined,
  tab: string,
): PanelModel {
  const { lot } = site;
  const actions: Action[] = [
    { act: 'centre', icon: 'centre', tip: 'Centre the camera on it', id: 'building-centre' },
  ];
  const name = lotName(city, lot);
  const [what] = name.split(' · ');
  const base = {
    key: `building:${String(lot)}`,
    kind: 'building' as const,
    title: what ?? name,
    actions,
    tabs: BUILDING_TABS,
    tab: tab === 'people' ? tab : 'building',
  };
  if (detail === undefined) {
    return {
      ...base,
      status: districtName(city, city.lots.district[lot] ?? -1),
      dot: 'ok',
      dotTip: 'Asking the simulation',
      body: [{ kind: 'note', text: 'Looking it up…', tone: 'dim' }],
    };
  }
  const stops = stopsNear(ctx, site);
  const status = [
    detail.residents > 0 ? `${count(detail.residents)} live here` : undefined,
    detail.workers > 0
      ? `${count(detail.workers)} ${(detail.workersByJob[Job.school] ?? 0) === detail.workers ? 'at school' : 'work'} here`
      : undefined,
    `${count(insideNow(detail))} in now`,
  ]
    .filter((s) => s !== undefined)
    .join(' · ');
  return {
    ...base,
    badge: districtName(city, city.lots.district[lot] ?? -1),
    summary: buildingSummary(city, lot, detail),
    status,
    dot: stops.length === 0 ? 'warn' : 'ok',
    dotTip:
      stops.length === 0
        ? `No stop within ${String(STOP_REACH)} m: transit can’t win anyone’s trip here`
        : 'A stop in walking reach',
    body: tab === 'people' ? peopleBlocks(detail) : buildingBlocks(ctx, city, site, detail, stops),
  };
}

/** The building at a glance: who lives, works and is in it, and how full its homes are. */
function buildingSummary(city: City, lot: number, d: BuildingDetail): SummaryItem[] {
  const school = d.workers > 0 && (d.workersByJob[Job.school] ?? 0) === d.workers;
  const room = city.lots.uses.homes[lot] ?? 0;
  const items: SummaryItem[] = [
    {
      kind: 'tile',
      icon: 'people',
      label: 'Live here',
      value: count(d.residents),
      tip: 'People whose home is here',
    },
    {
      kind: 'tile',
      icon: school ? 'school' : 'work',
      label: school ? 'Pupils' : 'Workers',
      value: count(d.workers),
      tip: school ? 'People who go to school here' : 'People who work here',
    },
    {
      kind: 'tile',
      icon: 'building',
      label: 'In now',
      value: count(insideNow(d)),
      tip: 'In the building now',
    },
  ];
  if (room >= 0.5) {
    items.push({
      kind: 'meter',
      label: 'Homes',
      text: ofRoom(d.residents, room).value,
      fraction: d.residents / room,
      tone: d.residents > Math.ceil(room) ? 'warn' : undefined,
      tip: 'Residents, of the room there is',
    });
  }
  return items;
}

function insideNow(d: BuildingDetail): number {
  return d.inside.reduce((a, b) => a + b, 0);
}

function buildingBlocks(
  ctx: PanelContext,
  city: City,
  site: BuildingSite,
  d: BuildingDetail,
  stops: readonly { id: number; metres: number }[],
): Block[] {
  const { lot } = site;
  const lots = city.lots;
  const { area } = lotShape(city, lot);
  const blocks: Block[] = [];

  // The building itself.
  const about: Extract<Block, { kind: 'facts' }>['rows'][number][] = [];
  if (site.shape !== undefined) {
    about.push({
      label: 'Building',
      tip: 'The kind of building on the lot',
      value: SHAPE_NAMES[site.shape] ?? site.shape,
    });
  }
  about.push(
    {
      label: 'District',
      tip: 'The part of town it’s in',
      value: districtName(city, lots.district[lot] ?? -1),
    },
    { label: 'Lot', tip: 'The plot of land it stands on', value: `${count(area)} m²` },
    {
      label: 'Density',
      tip: 'How built up its part of town is: villages low, the old core high',
      value: densityWord(lots.density[lot] ?? 0),
    },
    {
      label: 'Footfall',
      tip: 'How central and passed-by its street is',
      value: footfallWord(lots.accessibility[lot] ?? 0),
    },
  );
  blocks.push({ kind: 'facts', rows: about });

  // What it has room for.
  const total = LAND_USES.reduce((t, u) => t + (lots.uses[u][lot] ?? 0), 0);
  const uses = LAND_USES.filter((u) => (lots.uses[u][lot] ?? 0) >= 0.5);
  if (uses.length > 0) {
    blocks.push({ kind: 'section', title: 'What’s in it' });
    blocks.push({
      kind: 'facts',
      rows: uses.map((u) => {
        const v = lots.uses[u][lot] ?? 0;
        const row = USE_ROWS[u];
        return {
          label: row.label,
          tip: row.tip,
          value: `${count(v)} ${row.unit}${uses.length > 1 ? ` · ${percent(v / total)}` : ''}`,
        };
      }),
    });
  }

  // Who lives here.
  if (d.residents > 0 || (lots.uses.homes[lot] ?? 0) >= 0.5) {
    const room = lots.uses.homes[lot] ?? 0;
    const home = d.inside[Activity.home] ?? 0;
    const rows: Extract<Block, { kind: 'facts' }>['rows'][number][] = [
      {
        label: 'Residents',
        tip: 'People whose home is here, and the room there is',
        ...ofRoom(d.residents, room),
        ...(d.residents === 0 ? { tone: 'dim' as const } : {}),
      },
    ];
    if (d.residents > 0) {
      rows.push(
        {
          label: 'Working',
          tip: 'Residents with a job',
          value: share(d.employed, d.residents),
        },
        {
          label: 'At school',
          tip: 'Residents who go to school',
          value: share(d.pupils, d.residents),
        },
        {
          label: 'No job',
          tip: 'Residents with no job or school: their days are errands and nights out',
          value: share(d.residents - d.employed - d.pupils, d.residents),
          tone: 'dim',
        },
        {
          label: 'Drivers',
          tip: 'Residents who can drive; the rest walk or take transit',
          value: share(d.drivers, d.residents),
        },
        {
          label: 'Home now',
          tip: 'Residents in the building now; the rest are out',
          value: `${count(home)} · ${count(d.out)} out`,
        },
      );
      if (d.workIn.length > 0) {
        rows.push({
          label: 'Work in',
          tip: 'The districts most residents go to for work or school',
          value: districts(city, d.workIn),
        });
      }
    }
    blocks.push({ kind: 'section', title: 'Living here' }, { kind: 'facts', rows });
  }

  // Who works here.
  if (d.workers > 0) {
    const pupils = d.workersByJob[Job.school] ?? 0;
    const school = pupils === d.workers;
    const room = (['office', 'industry', 'school'] as const).reduce(
      (t, u) => t + (lots.uses[u][lot] ?? 0),
      0,
    );
    const rows: Extract<Block, { kind: 'facts' }>['rows'][number][] = [
      {
        label: school ? 'Pupils' : 'Workers',
        tip: school
          ? 'People who go to school here, and the places there are'
          : 'People whose job is here, and the jobs there are',
        ...ofRoom(d.workers, room),
      },
    ];
    const office = d.workersByJob[Job.office] ?? 0;
    const industry = d.workersByJob[Job.industry] ?? 0;
    if (!school && [office, industry, pupils].filter((n) => n > 0).length > 1) {
      rows.push({
        label: 'Jobs',
        tip: 'Of them: office, works and school',
        value: [
          office > 0 ? `${count(office)} office` : '',
          industry > 0 ? `${count(industry)} works` : '',
          pupils > 0 ? `${count(pupils)} school` : '',
        ]
          .filter((s) => s !== '')
          .join(' · '),
      });
    }
    rows.push({
      label: school ? 'In class' : 'At work',
      tip: 'In the building now for work or school',
      value: count(d.inside[Activity.work] ?? 0),
    });
    if (d.liveIn.length > 0) {
      rows.push({
        label: 'Live in',
        tip: 'The districts most of them come from',
        value: districts(city, d.liveIn),
      });
    }
    blocks.push(
      { kind: 'section', title: school ? 'School' : 'Working here' },
      { kind: 'facts', rows },
    );
  }

  // Visitors.
  const shopping = (d.inside[Activity.dailyGoods] ?? 0) + (d.inside[Activity.bigShop] ?? 0);
  const night = d.inside[Activity.nightOut] ?? 0;
  const visits: Extract<Block, { kind: 'facts' }>['rows'][number][] = [];
  if (shopping > 0 || (lots.uses.retail[lot] ?? 0) >= 0.5) {
    visits.push({ label: 'Shopping', tip: 'In now for the shops', value: people(shopping) });
  }
  if (night > 0 || (lots.uses.leisure[lot] ?? 0) >= 0.5) {
    visits.push({ label: 'Night out', tip: 'In now for a night out', value: people(night) });
  }
  visits.push({
    label: 'On the way',
    tip: 'On a trip that ends here',
    value: people(d.coming),
    tone: d.coming === 0 ? 'dim' : undefined,
  });
  blocks.push({ kind: 'section', title: 'Coming and going' }, { kind: 'facts', rows: visits });

  // How they get about.
  const mixRows = [
    commuteRow(
      'Residents',
      'How residents would get to work or school, as each weighs it now',
      d.residentCommute,
      d.employed + d.pupils,
    ),
    commuteRow(
      d.workersByJob[Job.school] === d.workers ? 'Pupils' : 'Workers',
      'How the people who work here would get in, as each weighs it now',
      d.workerCommute,
      d.workers,
    ),
  ].filter((r) => r !== undefined);
  if (mixRows.length > 0) {
    blocks.push(
      { kind: 'section', title: 'Getting there' },
      {
        kind: 'table',
        head: [
          { text: '' },
          { text: 'Walk', tip: 'Walking all the way' },
          { text: 'Car', tip: 'Driving' },
          { text: 'Transit', tip: 'Your buses and trams' },
        ],
        rows: mixRows,
      },
      {
        kind: 'note',
        text: 'Chances from their trip’s costs, summed over everyone: what a stop or line nearby would change.',
        tone: 'dim',
      },
    );
  }

  // Transit in reach.
  blocks.push({ kind: 'section', title: 'Stops nearby' });
  if (stops.length === 0) {
    blocks.push({
      kind: 'note',
      text: `No stop within ${String(STOP_REACH)} m: nobody here takes transit.`,
      tone: 'warn',
    });
  } else {
    blocks.push({ kind: 'list', rows: stops.map((s) => stopRow(ctx, s)), empty: '' });
  }
  return blocks;
}

function commuteRow(
  label: string,
  tip: string,
  mix: CommuteMix,
  of: number,
): Extract<Block, { kind: 'table' }>['rows'][number] | undefined {
  if (of <= 0) {
    return undefined;
  }
  const best = Math.max(...mix);
  return {
    label,
    tip,
    cells: mix.map((v) => ({
      text: percent(v / of),
      tone: v === best && v > 0 ? ('good' as const) : v === 0 ? ('dim' as const) : undefined,
    })),
  };
}

function densityWord(d: number): string {
  if (d < 0.2) {
    return 'Village';
  }
  if (d < 0.4) {
    return 'Suburb';
  }
  if (d < 0.65) {
    return 'Town';
  }
  return d < 0.85 ? 'City' : 'Old core';
}

function footfallWord(a: number): string {
  if (a < 0.25) {
    return 'Quiet back street';
  }
  if (a < 0.5) {
    return 'Side street';
  }
  return a < 0.75 ? 'Through street' : 'Busy high street';
}

/** Stops in walking reach of the building, nearest first. */
export function stopsNear(
  ctx: PanelContext,
  site: { x: number; y: number },
): { id: number; metres: number }[] {
  return ctx.stops
    .map((s) => ({ id: s.id, metres: Math.hypot(s.kerbX - site.x, s.kerbY - site.y) }))
    .filter((s) => s.metres <= STOP_REACH)
    .sort((a, b) => a.metres - b.metres)
    .slice(0, STOPS_SHOWN);
}

function stopRow(ctx: PanelContext, s: { id: number; metres: number }): ListRow {
  const lines = ctx.lines.filter((l) => l.stops.includes(s.id));
  const first = lines[0];
  return {
    open: { act: 'showStop', arg: s.id, tip: 'Show the stop on the map' },
    swatch: first === undefined ? undefined : colourHex(first.colour),
    title: stopName(s.id),
    sub: lines.length === 0 ? 'No line calls here' : lines.map((l) => lineName(l.id)).join(', '),
    subTone: lines.length === 0 ? 'warn' : 'dim',
    figures: [{ text: `${count(s.metres)} m`, tip: 'As the crow flies' }],
  };
}

function peopleBlocks(d: BuildingDetail): Block[] {
  const list = (who: readonly PersonGlance[], total: number, empty: string): Block[] => {
    const blocks: Block[] = [{ kind: 'list', rows: who.map(personRow), empty }];
    if (total > who.length) {
      blocks.push({ kind: 'note', text: `and ${count(total - who.length)} more`, tone: 'dim' });
    }
    return blocks;
  };
  const school = d.workers > 0 && (d.workersByJob[Job.school] ?? 0) === d.workers;
  const blocks: Block[] = [
    { kind: 'section', title: 'In now' },
    ...list(d.someInside, insideNow(d), 'Nobody’s in.'),
  ];
  if (d.residents > 0) {
    blocks.push({ kind: 'section', title: 'Live here' }, ...list(d.someResidents, d.residents, ''));
  }
  if (d.workers > 0) {
    blocks.push(
      { kind: 'section', title: school ? 'Go to school here' : 'Work here' },
      ...list(d.someWorkers, d.workers, ''),
    );
  }
  return blocks;
}

function personRow(p: PersonGlance): ListRow {
  return {
    open: { act: 'openPerson', arg: p.citizen, tip: 'Open their panel' },
    title: `Person ${String(p.citizen + 1)}`,
    sub: personStatus(p),
    subTone: 'dim',
  };
}
