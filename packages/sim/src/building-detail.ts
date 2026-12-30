import type { City } from '@neon-transit/core';
import { journeyCosts, modeShares } from './choice.ts';
import type { Citizens } from './citizens.ts';
import { CitizenFlag, Job, Phase } from './citizens.ts';
import type { RouteTable } from './router.ts';
import type { Zones } from './zones.ts';

/** People of a building listed in its panel, at most, each kind. */
export const BUILDING_LIST = 12;
/** Districts listed for where people come from or go to, at most. */
const TOP_DISTRICTS = 3;

/** How many go each way to work, as expected chances summed over them: walk, car, transit. */
export type CommuteMix = readonly [walk: number, drive: number, bus: number];

/** Districts by how many people, most first. */
export type DistrictCounts = readonly { readonly district: number; readonly people: number }[];

/** Someone listed in a building's panel: enough to say what they're doing in a line. */
export interface PersonGlance {
  readonly citizen: number;
  readonly phase: number;
  readonly mode: number;
  readonly activity: number;
  readonly purpose: number;
  readonly job: number;
  readonly stop: number;
  readonly line: number;
  readonly alight: number;
  readonly toStop: boolean;
}

/**
 * Everything the building panel shows about one lot from the simulation
 * (the `building` worker call). What the city says about it (its uses,
 * capacity, district) the page reads itself.
 */
export interface BuildingDetail {
  readonly lot: number;
  /** People whose home is here; of them, who drive, who work and who go to school. */
  readonly residents: number;
  readonly drivers: number;
  readonly employed: number;
  readonly pupils: number;
  /** People whose work (or school) is here, by Job. */
  readonly workers: number;
  readonly workersByJob: readonly number[];
  /** In the building now, by the Activity they're there for. */
  readonly inside: readonly number[];
  /** On a trip that ends here. */
  readonly coming: number;
  /** Residents out now (on a trip or at another lot). */
  readonly out: number;
  /** Residents' journeys to work or school, and workers' journeys here, as the route table prices them. */
  readonly residentCommute: CommuteMix;
  readonly workerCommute: CommuteMix;
  /** Where residents work, and where workers live; by district, the top few. */
  readonly workIn: DistrictCounts;
  readonly liveIn: DistrictCounts;
  /** A few of each, by citizen number, for the panel to open. */
  readonly someResidents: readonly PersonGlance[];
  readonly someWorkers: readonly PersonGlance[];
  readonly someInside: readonly PersonGlance[];
}

/** Reads lot `lot` for the building panel; changes nothing. */
export function buildingDetail(
  city: City,
  ctz: Citizens,
  zones: Zones,
  routes: RouteTable,
  walkCost: number,
  lot: number,
): BuildingDetail {
  let residents = 0;
  let drivers = 0;
  let employed = 0;
  let pupils = 0;
  let workers = 0;
  let coming = 0;
  let out = 0;
  const workersByJob = [0, 0, 0, 0];
  const inside = [0, 0, 0, 0, 0];
  const residentCommute: [number, number, number] = [0, 0, 0];
  const workerCommute: [number, number, number] = [0, 0, 0];
  const workIn = new Map<number, number>();
  const liveIn = new Map<number, number>();
  const someResidents: PersonGlance[] = [];
  const someWorkers: PersonGlance[] = [];
  const someInside: PersonGlance[] = [];
  const glance = (c: number): PersonGlance => ({
    citizen: c,
    phase: ctz.phase[c] ?? 0,
    mode: ctz.mode[c] ?? 0,
    activity: ctz.activity[c] ?? 0,
    purpose: ctz.purpose[c] ?? 0,
    job: ctz.job[c] ?? 0,
    stop: ctz.stop[c] ?? -1,
    line: ctz.line[c] ?? -1,
    alight: ctz.alight[c] ?? -1,
    toStop: ((ctz.flags[c] ?? 0) & CitizenFlag.toStop) !== 0,
  });
  const district = (l: number) => city.lots.district[l] ?? -1;
  const commute = (into: number[], home: number, work: number, drives: boolean) => {
    const shares = modeShares(journeyCosts(routes, zones, home, work, walkCost, drives));
    for (let k = 0; k < 3; k++) {
      into[k] = (into[k] ?? 0) + (shares[k] ?? 0);
    }
  };
  for (let c = 0; c < ctz.count; c++) {
    const home = ctz.home[c] ?? -1;
    const work = ctz.work[c] ?? -1;
    const at = (ctz.phase[c] ?? 0) === Phase.at;
    const here = at && ctz.lot[c] === lot;
    const drives = ctz.drives[c] === 1;
    if (here) {
      const activity = ctz.activity[c] ?? 0;
      inside[activity] = (inside[activity] ?? 0) + 1;
      if (someInside.length < BUILDING_LIST) {
        someInside.push(glance(c));
      }
    } else if (!at && ctz.dest[c] === lot) {
      coming++;
    }
    if (home === lot) {
      residents++;
      if (drives) {
        drivers++;
      }
      if (!here) {
        out++;
      }
      if (someResidents.length < BUILDING_LIST) {
        someResidents.push(glance(c));
      }
      if (work >= 0) {
        if (ctz.job[c] === Job.school) {
          pupils++;
        } else {
          employed++;
        }
        commute(residentCommute, home, work, drives);
        const d = district(work);
        workIn.set(d, (workIn.get(d) ?? 0) + 1);
      }
    }
    if (work === lot) {
      workers++;
      const job = ctz.job[c] ?? 0;
      workersByJob[job] = (workersByJob[job] ?? 0) + 1;
      if (someWorkers.length < BUILDING_LIST) {
        someWorkers.push(glance(c));
      }
      commute(workerCommute, home, work, drives);
      const d = district(home);
      liveIn.set(d, (liveIn.get(d) ?? 0) + 1);
    }
  }
  return {
    lot,
    residents,
    drivers,
    employed,
    pupils,
    workers,
    workersByJob,
    inside,
    coming,
    out,
    residentCommute,
    workerCommute,
    workIn: top(workIn),
    liveIn: top(liveIn),
    someResidents,
    someWorkers,
    someInside,
  };
}

function top(counts: Map<number, number>): DistrictCounts {
  return [...counts]
    .map(([district, people]) => ({ district, people }))
    .sort((a, b) => b.people - a.people || a.district - b.district)
    .slice(0, TOP_DISTRICTS);
}
