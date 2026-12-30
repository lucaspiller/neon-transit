import { describe, expect, it } from 'vitest';
import type { BuildingDetail, StopView } from '@neon-transit/sim';
import { Activity, Job, TEST_MAPS } from '@neon-transit/sim';
import { LAND_USES, polygonCount } from '@neon-transit/core';
import { buildingPanel, lotAt, lotShape, STOP_REACH, stopsNear } from './building-panel.ts';
import type { Fleet, PanelLine } from './fleet.ts';
import type { Block, PanelContext } from './panels.ts';

const city = TEST_MAPS.grid();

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

function ctx(stops: StopView[] = [], lines: PanelLine[] = []): PanelContext {
  return {
    stops,
    lines,
    depots: [],
    period: 0,
    waiting: [],
    gaveUp: [],
    fleet: noFleet,
    tick: 0,
    depotName: () => '',
  };
}

function stopAt(id: number, x: number, y: number): StopView {
  return { id, x, y, z: 0, edge: 0, t: 0.5, side: 1, dir: 0, kerbX: x, kerbY: y, buildOut: null };
}

/** A built lot with homes on the grid. */
const lot =
  Array.from({ length: polygonCount(city.lots.polygons) }, (_, l) => l).find(
    (l) => (city.lots.uses.homes[l] ?? 0) >= 1,
  ) ?? -1;
const middle = lotShape(city, lot);
const site = { lot, shape: 'tenement', x: middle.x, y: middle.y };

const detail: BuildingDetail = {
  lot,
  residents: 10,
  drivers: 4,
  employed: 5,
  pupils: 2,
  workers: 3,
  workersByJob: [0, 3, 0, 0],
  inside: [6, 3, 1, 0, 0],
  coming: 2,
  out: 4,
  residentCommute: [3.5, 2.1, 1.4],
  workerCommute: [1, 2, 0],
  workIn: [{ district: 0, people: 7 }],
  liveIn: [],
  someResidents: [
    {
      citizen: 41,
      phase: 0,
      mode: 0,
      activity: Activity.home,
      purpose: 0,
      job: Job.office,
      stop: -1,
      line: -1,
      alight: -1,
      toStop: false,
    },
  ],
  someWorkers: [],
  someInside: [],
};

const text = (blocks: readonly Block[]) => JSON.stringify(blocks);

describe('buildingPanel', () => {
  it('says what’s in it, who lives and works there and how they get about', () => {
    const m = buildingPanel(ctx(), city, site, detail, 'building');
    expect(m.key).toBe(`building:${String(lot)}`);
    expect(m.status).toBe('10 live here · 3 work here · 10 in now');
    const body = text(m.body);
    expect(body).toContain('Tenement');
    expect(body).toContain('Living here');
    expect(body).toContain('"value":"4 (40%)"');
    expect(body).toContain('Working here');
    // 3.5 of 7 commuters walk.
    expect(body).toContain('"text":"50%"');
    // No stop near: a warning.
    expect(m.dot).toBe('warn');
    expect(body).toContain('No stop within');
  });

  it('lists the stops in reach with their lines', () => {
    const near = stopAt(3, site.x + 100, site.y);
    const far = stopAt(4, site.x + STOP_REACH + 50, site.y);
    const line = { id: 1, colour: 0x00ff00, stops: [3] } as unknown as PanelLine;
    expect(stopsNear(ctx([near, far]), site).map((s) => s.id)).toEqual([3]);
    const m = buildingPanel(ctx([near, far], [line]), city, site, detail, 'building');
    expect(m.dot).toBe('ok');
    expect(text(m.body)).toContain('Line 2');
  });

  it('lists people to open on the People tab', () => {
    const m = buildingPanel(ctx(), city, site, detail, 'people');
    const body = text(m.body);
    expect(body).toContain('"act":"openPerson","arg":41');
    expect(body).toContain('At home');
    expect(body).toContain('and 9 more');
  });

  it('waits for the sim before the counts', () => {
    const m = buildingPanel(ctx(), city, site, undefined, 'building');
    expect(text(m.body)).toContain('Looking it up');
  });
});

describe('lotAt', () => {
  it('finds a lot from its middle and nothing in a street', () => {
    expect(lotAt(city, middle.x, middle.y)).toBe(lot);
    expect(lotAt(city, -50, -50)).toBeUndefined();
    // Every built lot is found from its middle (convex enough on the grid).
    const n = polygonCount(city.lots.polygons);
    for (let l = 0; l < n; l++) {
      if (LAND_USES.some((u) => (city.lots.uses[u][l] ?? 0) > 0)) {
        const at = lotShape(city, l);
        expect(lotAt(city, at.x, at.y)).toBe(l);
      }
    }
  });
});
