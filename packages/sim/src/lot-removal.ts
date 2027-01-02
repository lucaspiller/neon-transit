import type { City, LandUse } from '@neon-transit/core';
import { LAND_USES, middle } from '@neon-transit/core';
import { Activity, Job, copyCitizens } from './citizens.ts';
import type { SimSnapshot } from './simulation.ts';

/** How many of the nearest lots of a use the people of a removed lot are shared out over. */
const SPREAD = 6;

/** One citizen's place on a removed lot, to be given another lot of the same use. */
interface Move {
  readonly citizen: number;
  readonly field: 'home' | 'work' | 'lot' | 'dest' | 'after';
  readonly lot: number;
  readonly use: LandUse;
}

const lastWithout = new WeakMap<City, { readonly lots: string; readonly city: City }>();

/** `city` with `lots` out of use (their uses zeroed), or `city` with none; the last answer per city is kept. */
export function withoutLots(city: City, lots: readonly number[]): City {
  if (lots.length === 0) {
    return city;
  }
  const key = lots.join(',');
  const last = lastWithout.get(city);
  if (last?.lots === key) {
    return last.city;
  }
  const uses = {} as Record<LandUse, Float32Array>;
  for (const use of LAND_USES) {
    const kept = Float32Array.from(city.lots.uses[use]);
    for (const lot of lots) {
      kept[lot] = 0;
    }
    uses[use] = kept;
  }
  const next: City = { ...city, lots: { ...city.lots, uses } };
  lastWithout.set(city, { lots: key, city: next });
  return next;
}

/**
 * Takes lots out of use: they stop being homes, jobs, shops or anything else (their uses are
 * zeroed in the new city, so its zones and destinations are built without them), and everyone
 * with a place on them goes on living, working or shopping, elsewhere. Each person is given
 * one of the SPREAD nearest other lots of the same use, shared out in proportion to the lots'
 * capacity, in citizen order, so the same lots always give the same result. Someone inside a
 * taken building is now inside the new one, at its door; someone on their way to one is on
 * their way to the new one, and plans the rest of the trip again. A worker with no lot of their
 * kind left loses the job; a resident with no home left to go to stays put. The city and the
 * snapshot passed in aren't touched.
 */
export function removeLots(
  city: City,
  snapshot: SimSnapshot,
  lots: readonly number[],
): { city: City; snapshot: SimSnapshot } {
  if (lots.length === 0) {
    return { city, snapshot };
  }
  const taken = new Set(lots);
  const next = withoutLots(city, lots);
  const citizens = copyCitizens(snapshot.citizens);
  const oldHome = Int32Array.from(citizens.home);
  const oldWork = Int32Array.from(citizens.work);

  // First their homes and jobs.
  const places: Move[] = [];
  for (let c = 0; c < citizens.count; c++) {
    const home = citizens.home[c] ?? -1;
    const work = citizens.work[c] ?? -1;
    if (taken.has(home)) {
      places.push({ citizen: c, field: 'home', lot: home, use: 'homes' });
    }
    if (taken.has(work)) {
      places.push({ citizen: c, field: 'work', lot: work, use: jobUse(citizens.job[c] ?? 0) });
    }
  }
  const placed = choose(next, places);
  places.forEach((move, i) => {
    const lot = placed[i] ?? -1;
    if (move.field === 'work') {
      citizens.work[move.citizen] = lot;
      if (lot < 0) {
        citizens.job[move.citizen] = Job.none;
      }
    } else if (lot >= 0) {
      citizens.home[move.citizen] = lot;
    }
  });

  // Then where they are or are going: their own home or job moved with them, anywhere else is a visit.
  const visits: Move[] = [];
  const fields = [
    ['lot', citizens.lot, citizens.activity],
    ['dest', citizens.dest, citizens.purpose],
    ['after', citizens.after, undefined],
  ] as const;
  for (let c = 0; c < citizens.count; c++) {
    for (const [field, values, why] of fields) {
      const lot = values[c] ?? -1;
      if (!taken.has(lot)) {
        continue;
      }
      const activity = why?.[c] ?? Activity.home;
      if (activity === Activity.home || lot === oldHome[c]) {
        values[c] = citizens.home[c] ?? lot;
      } else if (activity === Activity.work && lot === oldWork[c]) {
        values[c] =
          (citizens.work[c] ?? -1) >= 0 ? (citizens.work[c] ?? lot) : (citizens.home[c] ?? lot);
      } else {
        visits.push({ citizen: c, field, lot, use: activityUse(activity, citizens.job[c] ?? 0) });
      }
    }
  }
  const visited = choose(next, visits);
  visits.forEach((move, i) => {
    const lot = visited[i] ?? -1;
    const values =
      move.field === 'lot' ? citizens.lot : move.field === 'dest' ? citizens.dest : citizens.after;
    values[move.citizen] = lot >= 0 ? lot : (citizens.home[move.citizen] ?? move.lot);
  });
  return { city: next, snapshot: { ...snapshot, citizens } };
}

/**
 * The lot each move goes to, or -1 when no lot of its use has capacity: the moves off one lot
 * for one use are shared, in order, over the nearest lots of it as the lots' capacity says.
 */
function choose(city: City, moves: readonly Move[]): number[] {
  const groups = new Map<string, number[]>();
  moves.forEach((move, i) => {
    const key = `${String(move.lot)}:${move.use}`;
    const list = groups.get(key);
    if (list === undefined) {
      groups.set(key, [i]);
    } else {
      list.push(i);
    }
  });
  const chosen = new Array<number>(moves.length).fill(-1);
  const centres = new Map<number, [number, number]>();
  const centre = (lot: number): [number, number] => {
    let c = centres.get(lot);
    if (c === undefined) {
      c = middle(city, lot);
      centres.set(lot, c);
    }
    return c;
  };
  for (const list of groups.values()) {
    const first = moves[list[0] ?? 0];
    if (first === undefined) {
      continue;
    }
    const capacity = city.lots.uses[first.use];
    const [x, y] = centre(first.lot);
    const near: { lot: number; d: number }[] = [];
    for (let lot = 0; lot < capacity.length; lot++) {
      if ((capacity[lot] ?? 0) <= 0) {
        continue;
      }
      const [lx, ly] = centre(lot);
      near.push({ lot, d: Math.hypot(lx - x, ly - y) });
    }
    near.sort((p, q) => p.d - q.d || p.lot - q.lot);
    near.length = Math.min(near.length, SPREAD);
    let total = 0;
    const running = near.map((n) => (total += capacity[n.lot] ?? 0));
    list.forEach((index, k) => {
      const mark = ((k + 0.5) / list.length) * total;
      const pick = running.findIndex((r) => r > mark);
      chosen[index] = near[pick < 0 ? near.length - 1 : pick]?.lot ?? -1;
    });
  }
  return chosen;
}

/** The use of lot a job is at. */
function jobUse(job: number): LandUse {
  return job === Job.industry ? 'industry' : job === Job.school ? 'school' : 'office';
}

/** The use of lot an activity happens at. */
function activityUse(activity: number, job: number): LandUse {
  switch (activity) {
    case Activity.work:
      return jobUse(job);
    case Activity.dailyGoods:
    case Activity.bigShop:
      return 'retail';
    case Activity.nightOut:
      return 'leisure';
    default:
      return 'homes';
  }
}
