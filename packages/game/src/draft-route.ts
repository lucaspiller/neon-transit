import type { City } from '@neon-transit/core';
import type { DraftRoute } from '@neon-transit/sim';
import { busTime, draftRoute, RoadNetwork, routeLeg } from '@neon-transit/sim';
import type { KeyedStop } from './tools.ts';

/**
 * Plans the line being drawn on the main thread, with the sim's own
 * planner (routeLeg, busLanes), so the draft shows the route the buses will
 * take. Legs are cached by their stops' keys, so a pointer move replans
 * only the 2 legs touching the stop under the cursor.
 */
export class DraftPlanner {
  private readonly network: RoadNetwork;
  private readonly kinds: Uint8Array;
  private closed: Uint8Array;
  private time: (d: number) => number;
  private readonly legs = new Map<string, Int32Array | undefined>();

  constructor(city: City) {
    this.network = new RoadNetwork(city);
    this.kinds = city.edges.kind;
    this.closed = new Uint8Array(this.network.edgeCount);
    this.time = busTime(this.network, this.closed);
  }

  /** Streets closed to vehicles, from the output's edgeLoad (-1 when closed). */
  setClosed(edgeLoad: ArrayLike<number>): void {
    let changed = false;
    for (let e = 0; e < this.closed.length; e++) {
      const closed = (edgeLoad[e] ?? 0) < 0 ? 1 : 0;
      if (this.closed[e] !== closed) {
        this.closed[e] = closed;
        changed = true;
      }
    }
    if (changed) {
      this.time = busTime(this.network, this.closed);
      this.legs.clear();
    }
  }

  plan(stops: readonly KeyedStop[], hover: KeyedStop | undefined): DraftRoute | undefined {
    const all = hover === undefined ? [...stops] : [...stops, hover];
    const first = all[0];
    const last = all.at(-1);
    if (first === undefined || last === undefined) {
      return undefined;
    }
    const legs = all.slice(1).map((b, k) => this.leg(all[k] ?? b, b));
    const closing = all.length > 1 ? this.leg(last, first) : undefined;
    return draftRoute(this.network, this.kinds, all, legs, closing, hover !== undefined);
  }

  private leg(a: KeyedStop, b: KeyedStop): Int32Array | undefined {
    const key = `${a.key}>${b.key}`;
    if (!this.legs.has(key)) {
      if (this.legs.size > 512) {
        this.legs.clear();
      }
      this.legs.set(key, routeLeg(this.network, this.time, a, b));
    }
    return this.legs.get(key);
  }
}
