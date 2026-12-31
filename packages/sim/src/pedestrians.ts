import { PACE_SPREAD } from './sim-shared.ts';
import { SECONDS_PER_TICK, TICKS_PER_SECOND } from '@neon-transit/core';
import { CitizenFlag, Phase } from './citizens.ts';
import { Half } from './crossings.ts';
import { CAR_BODY, KERB_LOOK } from './tuning.ts';
import { walkState } from './walk-routes.ts';
import { hash } from './waiting.ts';
import { KERB_EPSILON } from './sim-output.ts';
import type { Simulation } from './simulation.ts';

/** Citizens on foot: pavements, crossings and the steps between. */
export class Pedestrians {
  private readonly w: Simulation;

  constructor(w: Simulation) {
    this.w = w;
  }

  /**
   * Rebuilds who stands at, walks over and drives over each crossing from
   * where everyone is. Returns the walkers and drivers, in citizen order.
   */
  countCrossings(): Int32Array {
    const ctz = this.w.citizens;
    const x = this.w.crossings;
    const moving = this.w.moving;
    let count = 0;
    x.clear();
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c];
      if (phase === Phase.walk) {
        moving[count++] = c;
        x.hold(ctz.crossing[c] ?? 0, 1);
        if (((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
          x.holdKerb(ctz.crossing[c] ?? 0, 1);
        }
      } else if (phase === Phase.drive) {
        moving[count++] = c;
        const e = ctz.edge[c] ?? -1;
        const from = ctz.from[c] ?? -1;
        const along = ctz.along[c] ?? 0;
        if (e >= 0 && from >= 0 && from !== e && x.near(from, e, along, CAR_BODY)) {
          x.occupy(from, e, along, this.w.driving.carConnector(c).length, CAR_BODY);
        }
      }
    }
    this.w.transit.countCrossings(x);
    return moving.subarray(0, count);
  }

  /**
   * Walker c going from `from` to `to` metres along segment e this tick:
   * how far they get. They stop at the kerb of each crossing on their drawn
   * path, look for KERB_LOOK, and step out once no vehicle is driving over
   * it. Vehicles wait for them meanwhile, and for the half of the road they
   * are still to clear once past the middle (see Crossings).
   */
  crossStep(c: number, e: number, from: number, to: number): number {
    const ctz = this.w.citizens;
    const length = this.w.network.lengthOf(e);
    const held = ctz.crossing[c] ?? 0;
    if (held === 0 && this.w.kerbEdge[c] === e && to < (this.w.kerbShare[c] ?? 0) * length) {
      return to;
    }
    if (held !== 0 && ((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
      const hold = ctz.hold[c] ?? 0;
      if (hold > 0) {
        ctz.hold[c] = hold - 1;
        return from;
      }
      if (!this.w.crossings.free(held >> 2)) {
        return from;
      }
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.atKerb;
      this.w.crossings.holdKerb(held, -1);
    }
    const path = this.w.walkPaths.drawPath(c, e);
    const total = path.at[path.at.length - 1] ?? 0;
    let next = Infinity;
    if (length > 0 && total > 0) {
      const u0 = (from / length) * total;
      const u1 = (to / length) * total;
      for (let k = 1; k < path.at.length; k++) {
        const over = path.cross[k] ?? -1;
        if (over < 0) {
          continue;
        }
        const arm = over >> 1;
        const start = path.at[k - 1] ?? 0;
        const end = path.at[k] ?? 0;
        if (held !== 0 && held >> 2 === arm && u0 >= start - KERB_EPSILON && u0 < end) {
          if (u1 < end) {
            // On it: past the middle, only the half ahead is still theirs.
            const ahead = (over & 1) === 1 ? Half.in : Half.out;
            this.holdCrossing(c, 4 * arm + (u1 >= (start + end) / 2 ? ahead : Half.in | Half.out));
            return to;
          }
          this.holdCrossing(c, 0);
          continue;
        }
        if (start > u1) {
          next = start / total;
          break;
        }
        if (start >= u0 - KERB_EPSILON) {
          this.holdCrossing(c, 4 * arm + (Half.in | Half.out));
          ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.atKerb;
          this.w.crossings.holdKerb(ctz.crossing[c] ?? 0, 1);
          ctz.hold[c] = Math.round(KERB_LOOK * TICKS_PER_SECOND);
          return (start / total) * length;
        }
      }
    }
    // Off any crossing; one no longer on the path (a route rebuild moved it) too.
    this.holdCrossing(c, 0);
    this.w.kerbEdge[c] = e;
    this.w.kerbShare[c] = next;
    return to;
  }

  /** Walker c's hold on a crossing becomes `hold` (see Crossings); 0 lets go. */
  holdCrossing(c: number, hold: number): void {
    const ctz = this.w.citizens;
    const was = ctz.crossing[c] ?? 0;
    if (was === hold) {
      return;
    }
    this.w.crossings.hold(was, -1);
    if (((ctz.flags[c] ?? 0) & CitizenFlag.atKerb) !== 0) {
      this.w.crossings.holdKerb(was, -1);
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.atKerb;
    }
    this.w.crossings.hold(hold, 1);
    ctz.crossing[c] = hold;
  }

  walkStep(c: number): void {
    const ctz = this.w.citizens;
    const net = this.w.network;
    let e = ctz.edge[c] ?? -1;
    let along = ctz.along[c] ?? 0;
    let side = ctz.side[c] ?? 1;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.alighting) !== 0) {
      if ((ctz.wake[c] ?? 0) > this.w.tickNow) {
        return; // Still on the bus, waiting their turn at the door.
      }
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.alighting;
      ctz.bus[c] = -1;
    }
    // Segment metres to a metre of what they're drawn walking along.
    let scale = 1;
    if (e >= 0) {
      // Their own pace, from who they are (so nothing to save): most near the middle.
      const pace = 1 + PACE_SPREAD * (hash(c, 20) + hash(c, 21) - 1);
      // At their pace along what's drawn (corners and crossings too), not the segment's length:
      // a short stub drawn round a junction would have them run.
      const length = net.lengthOf(e);
      scale = this.w.walkPaths.drawnScale(c, e, side);
      const to = along + (length / (net.walkTime[e] ?? 1)) * scale * pace * SECONDS_PER_TICK;
      along = this.crossStep(c, e, along, to);
      if (along >= this.w.walkPaths.doorAlong(c, e, side)) {
        this.w.trips.reachDoor(c);
        return;
      }
    }
    if (e < 0 || along >= net.lengthOf(e)) {
      this.holdCrossing(c, 0);
    }
    while (e < 0 || along >= net.lengthOf(e)) {
      // Drawn metres past the end, on into the next segment.
      const carry = e < 0 ? 0 : (along - net.lengthOf(e)) / scale;
      const at = e < 0 ? (ctz.node[c] ?? 0) : (net.head[e] ?? 0);
      const state = e < 0 ? -1 : walkState(e, side);
      if (((ctz.flags[c] ?? 0) & CitizenFlag.toCar) !== 0) {
        // At the end of the pavement in front of home, by the car: drive off.
        ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toCar;
        ctz.node[c] = at;
        ctz.edge[c] = -1;
        ctz.along[c] = 0;
        this.w.trips.takeCar(c, this.w.zones.lotZone[ctz.lot[c] ?? 0] ?? 0);
        ctz.phase[c] = Phase.drive;
        return;
      }
      let next = -1;
      if (((ctz.flags[c] ?? 0) & CitizenFlag.toStop) !== 0) {
        next = this.w.transit.nextTowardStop(c, at, state);
        if (next === -1) {
          return; // At the stop, waiting.
        }
      }
      if (next < 0) {
        next = this.w.walkPaths.nextWalkFrom(c, at, state);
      }
      if (next < 0) {
        // There, or cut off from it (never on a connected graph): step off here.
        ctz.node[c] = at;
        this.w.trips.reachZoneNode(c);
        return;
      }
      e = next >> 1;
      side = (next & 1) === 1 ? -1 : 1;
      scale = this.w.walkPaths.drawnScale(c, e, side);
      along = carry * scale;
      if (along >= this.w.walkPaths.doorAlong(c, e, side)) {
        ctz.edge[c] = e;
        ctz.side[c] = side;
        this.w.trips.reachDoor(c);
        return;
      }
    }
    ctz.edge[c] = e;
    ctz.along[c] = along;
    ctz.side[c] = side;
  }
}
