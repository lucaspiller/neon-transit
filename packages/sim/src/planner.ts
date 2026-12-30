import type { RngState } from '@neon-transit/core';
import {
  nextFloat,
  nextInt,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  TICKS_PER_SECOND,
} from '@neon-transit/core';
import { expectedSeconds } from './choice.ts';
import type { Citizens } from './citizens.ts';
import { Activity, Job, searchCumulative } from './citizens.ts';
import type { RouteTable } from './router.ts';
import type { Window } from './tuning.ts';
import {
  AFTER_WORK_ERRAND_CHANCE,
  BIG_SHOP_SHARE,
  CAR_FIXED_COST,
  ERRAND_CHANCE_IDLE,
  ERRAND_CHANCE_WORKER,
  ERRAND_COST_SCALE,
  LATE_ALLOWANCE_HOURS,
  LUNCH_CHANCE,
  MIN_STAY_HOURS,
  NIGHT_OUT_CHANCE,
  RHYTHM,
  WALK_WEIGHT,
} from './tuning.ts';
import type { ZoneUse, Zones } from './zones.ts';
import { pickLot } from './zones.ts';
import { exp } from './exp.ts';

/** How many days ahead someone with nothing to do looks for something. */
const LOOKAHEAD_DAYS = 3;

/**
 * The daily rhythm. When someone arrives somewhere, the planner decides
 * their next trip: where, why, and when they leave. The clock sets the mood
 * (which kinds of trip start when). Commutes are planned to arrive on time:
 * they leave the usual trip time before the start window. Someone who
 * arrives somewhere after a window has passed joins in late or skips it. Writes dest, purpose, after and wake.
 */
export class Planner {
  private readonly citizens: Citizens;
  private readonly zones: Zones;
  private readonly rng: RngState;
  private readonly routes: () => RouteTable;

  constructor(citizens: Citizens, zones: Zones, rng: RngState, routes: () => RouteTable) {
    this.citizens = citizens;
    this.zones = zones;
    this.rng = rng;
    this.routes = routes;
  }

  /** Plans the next trip of a citizen who has just arrived at `lot` (or started the game there). */
  plan(c: number, tick: number): void {
    const activity = this.citizens.activity[c] ?? Activity.home;
    switch (activity) {
      case Activity.home:
        this.fromHome(c, tick);
        return;
      case Activity.work:
        this.fromWork(c, tick);
        return;
      default:
        this.fromErrand(c, tick, activity as Activity);
    }
  }

  private fromHome(c: number, tick: number): void {
    const ctz = this.citizens;
    const employed = (ctz.work[c] ?? -1) >= 0;
    const today = Math.floor(tick / TICKS_PER_DAY);
    for (let day = today; day <= today + LOOKAHEAD_DAYS; day++) {
      const dayStart = day * TICKS_PER_DAY;
      const earliest = Math.max(tick + hours(MIN_STAY_HOURS.home), dayStart);
      if (employed && (ctz.workDay[c] ?? -1) < day) {
        ctz.workDay[c] = day;
        const { start } = this.shiftWindows(c);
        // Aim to arrive in the start window: leave the usual trip time before.
        const work = ctz.work[c] ?? -1;
        const travel = Math.round(
          expectedSeconds(this.routes(), this.zones, ctz.lot[c] ?? 0, work) * TICKS_PER_SECOND,
        );
        const depart = sample(this.rng, start, dayStart) - travel;
        if (earliest <= dayStart + hours(start.to + LATE_ALLOWANCE_HOURS) - travel) {
          this.go(c, work, Activity.work, ctz.home[c] ?? 0, Math.max(earliest, depart));
          return;
        }
      }
      if ((ctz.errandDay[c] ?? -1) < day) {
        ctz.errandDay[c] = day;
        const window = employed ? RHYTHM.eveningErrands : RHYTHM.errands;
        const chance = employed ? ERRAND_CHANCE_WORKER : ERRAND_CHANCE_IDLE;
        if (earliest <= dayStart + hours(window.to) && nextFloat(this.rng) < chance) {
          const depart = Math.max(earliest, sample(this.rng, window, dayStart));
          if (this.errand(c, depart, ctz.home[c] ?? 0)) {
            return;
          }
        }
      }
      if ((ctz.nightDay[c] ?? -1) < day) {
        ctz.nightDay[c] = day;
        if (
          earliest <= dayStart + hours(RHYTHM.nightOut.to) &&
          nextFloat(this.rng) < NIGHT_OUT_CHANCE
        ) {
          const depart = Math.max(earliest, sample(this.rng, RHYTHM.nightOut, dayStart));
          const dest = this.attraction(c, this.zones.uses.leisure);
          if (dest >= 0) {
            this.go(c, dest, Activity.nightOut, ctz.home[c] ?? 0, depart);
            return;
          }
        }
      }
    }
    // Nothing to do for days: look again tomorrow, staying put.
    this.go(c, ctz.lot[c] ?? 0, Activity.home, ctz.home[c] ?? 0, (today + 1) * TICKS_PER_DAY);
  }

  private fromWork(c: number, tick: number): void {
    const ctz = this.citizens;
    const today = Math.floor(tick / TICKS_PER_DAY);
    const work = ctz.work[c] ?? 0;
    const home = ctz.home[c] ?? 0;
    if (ctz.job[c] === Job.office && (ctz.lunchDay[c] ?? -1) < today) {
      ctz.lunchDay[c] = today;
      const dayStart = today * TICKS_PER_DAY;
      const earliest = tick + hours(1);
      if (earliest <= dayStart + hours(RHYTHM.lunch.to) && nextFloat(this.rng) < LUNCH_CHANCE) {
        const dest = this.nearestShop(c);
        if (dest >= 0) {
          this.go(
            c,
            dest,
            Activity.dailyGoods,
            work,
            Math.max(earliest, sample(this.rng, RHYTHM.lunch, dayStart)),
          );
          return;
        }
      }
    }
    // The shift's end: today's, or the next one if it's already past (night shifts).
    const { end } = this.shiftWindows(c);
    const earliest = tick + hours(MIN_STAY_HOURS.work);
    const workedFrom = (ctz.workDay[c] ?? today) * TICKS_PER_DAY;
    const depart = Math.max(earliest, sample(this.rng, end, workedFrom));
    if (nextFloat(this.rng) < AFTER_WORK_ERRAND_CHANCE && this.errand(c, depart, home)) {
      return;
    }
    this.go(c, home, Activity.home, home, depart);
  }

  private fromErrand(c: number, tick: number, activity: Activity): void {
    const ctz = this.citizens;
    const after = ctz.after[c] ?? ctz.home[c] ?? 0;
    const purpose = after === ctz.work[c] && after !== ctz.home[c] ? Activity.work : Activity.home;
    let depart: number;
    if (activity === Activity.nightOut) {
      // The night that began before midnight ends by the last bus home.
      const hour = (tick % TICKS_PER_DAY) / TICKS_PER_HOUR;
      const evening = (Math.floor(tick / TICKS_PER_DAY) - (hour < 12 ? 1 : 0)) * TICKS_PER_DAY;
      depart = Math.max(
        tick + hours(MIN_STAY_HOURS.nightOut),
        sample(this.rng, RHYTHM.lastHome, evening),
      );
    } else {
      const stay =
        activity === Activity.bigShop ? MIN_STAY_HOURS.bigShop : MIN_STAY_HOURS.dailyGoods;
      depart = tick + hours(stay * (1 + nextFloat(this.rng)));
    }
    this.go(c, after, purpose, after, depart);
  }

  /** An errand from where they are, then on to `after`; false when there's nowhere to go. */
  private errand(c: number, depart: number, after: number): boolean {
    const big = nextFloat(this.rng) < BIG_SHOP_SHARE;
    const dest = big ? this.attraction(c, this.zones.uses.retail) : this.nearestShop(c);
    if (dest < 0) {
      return false;
    }
    this.go(c, dest, big ? Activity.bigShop : Activity.dailyGoods, after, depart);
    return true;
  }

  private go(c: number, dest: number, purpose: Activity, after: number, depart: number): void {
    const ctz = this.citizens;
    ctz.dest[c] = dest;
    ctz.purpose[c] = purpose;
    ctz.after[c] = after;
    ctz.wake[c] = depart;
  }

  private shiftWindows(c: number): { start: Window; end: Window } {
    return shiftWindows(this.citizens.job[c] ?? Job.none, this.citizens.shift[c] ?? 0);
  }

  /** Daily goods: one of the few shops nearest where they are. */
  private nearestShop(c: number): number {
    const shops = this.zones.nearestShops[this.zones.lotZone[this.citizens.lot[c] ?? 0] ?? 0];
    if (shops === undefined || shops.length === 0) {
      return -1;
    }
    return shops[nextInt(this.rng, shops.length)] ?? -1;
  }

  /**
   * Big shops and nights out: a zone weighted by how much of the use it has
   * against the cheaper of walking or driving there, then a lot in it.
   */
  private attraction(c: number, use: ZoneUse): number {
    const routes = this.routes();
    const Z = this.zones.count;
    const from = this.zones.lotZone[this.citizens.lot[c] ?? 0] ?? 0;
    const cumulative = new Float64Array(Z);
    let sum = 0;
    for (let z = 0; z < Z; z++) {
      const size = use.total[z] ?? 0;
      if (size > 0) {
        const pair = from * Z + z;
        const cost = Math.min(
          WALK_WEIGHT * (routes.walk[pair] ?? Infinity),
          (routes.drive[pair] ?? Infinity) + CAR_FIXED_COST,
        );
        sum += cost === Infinity ? 0 : size * exp(-cost / ERRAND_COST_SCALE);
      }
      cumulative[z] = sum;
    }
    const zone = searchCumulative(cumulative, nextFloat(this.rng));
    return zone < 0 ? -1 : pickLot(use, zone, nextFloat(this.rng));
  }
}

/** When a job's day starts and ends: the windows people arrive in and leave in, game hours. */
export function shiftWindows(job: number, shift: number): { start: Window; end: Window } {
  switch (job) {
    case Job.industry:
      return shift === 0
        ? { start: RHYTHM.earlyShiftIn, end: RHYTHM.earlyShiftOut }
        : { start: RHYTHM.lateShiftIn, end: RHYTHM.lateShiftOut };
    case Job.school:
      return { start: RHYTHM.schoolIn, end: RHYTHM.schoolOut };
    default:
      return { start: RHYTHM.officeIn, end: RHYTHM.officeOut };
  }
}

function hours(h: number): number {
  return Math.round(h * TICKS_PER_HOUR);
}

/** A tick in the window on the day starting at dayStart, bunched toward the middle. */
function sample(rng: RngState, window: Window, dayStart: number): number {
  const t = (nextFloat(rng) + nextFloat(rng)) / 2;
  return dayStart + hours(window.from + (window.to - window.from) * t);
}
