import type { Citizens } from './citizens.ts';
import { Phase } from './citizens.ts';
import { MAX_AHEAD } from './traffic.ts';

/** The car plans a save keeps: those made with the route table in use, the rest with edge -1. */
export interface CarPlansSnapshot {
  readonly edge: Int32Array;
  readonly dest: Int32Array;
  readonly next: Int32Array;
  readonly count: Uint8Array;
  readonly after: Int32Array;
}

/** The lanes to be in for a plan (Traffic.routeMasks), worked out again for a loaded one. */
export type PlanMasks = (
  edge: number,
  next: number,
  after: Int32Array,
  count: number,
) => { mask: number; want: number };

/**
 * Per citizen, the way on their car plans from the street it is on: the next
 * edge and those after it (see Simulation.findWay). A plan holds while the car
 * is on the street it was made for, going to the same place, with the route
 * table it was made with. When the hourly refresh brings in a new table, a car
 * keeps its plan to the end of the street it is on, so not every car plans
 * again on that one tick; after an edit (a closed street, a new line) all do.
 */
export class CarPlans {
  readonly edge: Int32Array;
  readonly dest: Int32Array;
  /** The route table (Simulation.routesBuilt) the plan holds for. */
  readonly routes: Int32Array;
  readonly next: Int32Array;
  readonly count: Uint8Array;
  readonly after: Int32Array;
  /** And the lanes to be in for it, on this edge and the next (Traffic.routeMasks). */
  readonly mask: Int32Array;
  readonly want: Int32Array;

  constructor(citizens: number) {
    this.edge = new Int32Array(citizens).fill(-1);
    this.dest = new Int32Array(citizens);
    this.routes = new Int32Array(citizens).fill(-1);
    this.next = new Int32Array(citizens);
    this.count = new Uint8Array(citizens);
    this.after = new Int32Array(citizens * MAX_AHEAD);
    this.mask = new Int32Array(citizens);
    this.want = new Int32Array(citizens);
  }

  /** Whether citizen c's plan is for edge e and destination dest with table `routes`. */
  holds(c: number, e: number, dest: number, routes: number): boolean {
    return this.edge[c] === e && this.dest[c] === dest && this.routes[c] === routes;
  }

  /**
   * The hourly refresh brought in table `routes`: drivers keep the plan they
   * have for the street they are on now. Any other plan is made again.
   */
  keepOnStreet(citizens: Citizens, routes: number): void {
    for (let c = 0; c < citizens.count; c++) {
      if (
        this.routes[c] === routes - 1 &&
        citizens.phase[c] === Phase.drive &&
        citizens.edge[c] === this.edge[c]
      ) {
        this.routes[c] = routes;
      }
    }
  }

  snapshot(routes: number): CarPlansSnapshot {
    const edge = Int32Array.from(this.edge);
    for (let c = 0; c < edge.length; c++) {
      if (this.routes[c] !== routes) {
        edge[c] = -1;
      }
    }
    return {
      edge,
      dest: Int32Array.from(this.dest),
      next: Int32Array.from(this.next),
      count: Uint8Array.from(this.count),
      after: Int32Array.from(this.after),
    };
  }

  /** A saved snapshot's plans, all for table `routes`. */
  load(saved: CarPlansSnapshot, routes: number, masks: PlanMasks): void {
    this.edge.set(saved.edge);
    this.dest.set(saved.dest);
    this.next.set(saved.next);
    this.count.set(saved.count);
    this.after.set(saved.after);
    for (let c = 0; c < this.edge.length; c++) {
      const e = this.edge[c] ?? -1;
      if (e < 0) {
        continue;
      }
      this.routes[c] = routes;
      const next = this.next[c] ?? -1;
      if (next >= 0) {
        const { mask, want } = masks(
          e,
          next,
          this.after.subarray(c * MAX_AHEAD),
          this.count[c] ?? 0,
        );
        this.mask[c] = mask;
        this.want[c] = want;
      }
    }
  }
}
