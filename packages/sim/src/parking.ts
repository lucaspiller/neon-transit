import type { StreetLanes } from './lanes.ts';
import { KERB_PER_CAR, PARKING_JUNCTION_CLEAR } from './tuning.ts';

/**
 * Kerb parking: spaces along the parking strip of each street that has one
 * (Road Lab's plain street), each kerb on its own directed edge, a car every
 * KERB_PER_CAR metres, none within PARKING_JUNCTION_CLEAR of a junction.
 * Cars belong to no one: a driver takes the nearest parked one and leaves it
 * in a space by where they're going, for the next.
 */

/** What a space holds. */
export const Space = {
  empty: 0,
  /** A car, nobody in it. */
  parked: 1,
  /** A car someone is walking to: still drawn as parked. */
  claimed: 2,
  /** Kept for a car in traffic: one pulling in, or one still in it with the driver in, pulling out. Drawn as that car. */
  held: 3,
} as const;

/** Metres from a car's middle to where its driver gets in, past the kerb side of the car. */
const DOOR_SIDE = 1.6;

export class Parking {
  readonly count: number;
  /** Per directed edge, CSR: its spaces, in order along it. */
  readonly start: Int32Array;
  /** Per space: the directed edge, metres into its lane of the car's middle, where the car stands and faces. */
  readonly edge: Int32Array;
  readonly along: Float64Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly heading: Float64Array;
  /** Per space: the street under the car and the share along it, for its height (see LanePlace). */
  readonly street: Int32Array;
  readonly t: Float64Array;
  /** Per space: where its driver gets in and out, on the pavement side. */
  readonly doorX: Float64Array;
  readonly doorY: Float64Array;
  /** Per space: a Space. */
  readonly state: Uint8Array;
  /** Per street edge (both kerbs): spaces, and spaces not empty. */
  readonly spacesOn: Int32Array;
  readonly takenOn: Int32Array;

  constructor(lanes: StreetLanes) {
    const m = lanes.edgeCount;
    this.start = new Int32Array(2 * m + 1);
    const edge: number[] = [];
    const along: number[] = [];
    for (let d = 0; d < 2 * m; d++) {
      if ((lanes.parkingRight[d >> 1] ?? 0) > 0 && lanes.lanes(d) > 0) {
        // Lane metres level with PARKING_JUNCTION_CLEAR from each end's node, a car's half in from there.
        const first = PARKING_JUNCTION_CLEAR - (lanes.laneFromNode[d] ?? 0) + KERB_PER_CAR / 2;
        const last =
          lanes.laneLength(d) -
          (PARKING_JUNCTION_CLEAR - (lanes.laneFromNode[d ^ 1] ?? 0)) -
          KERB_PER_CAR / 2;
        const from = Math.max(first, KERB_PER_CAR / 2);
        for (let a = from; a <= last; a += KERB_PER_CAR) {
          edge.push(d);
          along.push(a);
        }
      }
      this.start[d + 1] = edge.length;
    }
    const n = edge.length;
    this.count = n;
    this.edge = Int32Array.from(edge);
    this.along = Float64Array.from(along);
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.heading = new Float64Array(n);
    this.street = new Int32Array(n);
    this.t = new Float64Array(n);
    this.doorX = new Float64Array(n);
    this.doorY = new Float64Array(n);
    this.state = new Uint8Array(n);
    this.spacesOn = new Int32Array(m);
    this.takenOn = new Int32Array(m);
    for (let i = 0; i < n; i++) {
      const d = this.edge[i] ?? 0;
      const right = lanes.pulledIn(d);
      const spot = lanes.onLane(d, this.along[i] ?? 0, right);
      const door = lanes.onLane(d, this.along[i] ?? 0, right + DOOR_SIDE);
      this.x[i] = spot.x;
      this.y[i] = spot.y;
      this.heading[i] = spot.heading;
      this.street[i] = spot.edge;
      this.t[i] = spot.t;
      this.doorX[i] = door.x;
      this.doorY[i] = door.y;
      this.spacesOn[d >> 1] = (this.spacesOn[d >> 1] ?? 0) + 1;
    }
  }

  /** Puts space i in `state`, keeping the counts. */
  set(i: number, state: number): void {
    const was = this.state[i] ?? Space.empty;
    const e = (this.edge[i] ?? 0) >> 1;
    this.takenOn[e] =
      (this.takenOn[e] ?? 0) + (state !== Space.empty ? 1 : 0) - (was !== Space.empty ? 1 : 0);
    this.state[i] = state;
  }

  /** Every space as `states` has it (a save's). */
  load(states: Uint8Array): void {
    for (let i = 0; i < this.count; i++) {
      this.set(i, states[i] ?? Space.empty);
    }
  }

  /** A car in about `share` of each street's spaces, spread along it. */
  fill(share: number): void {
    for (let d = 0; d + 1 < this.start.length; d++) {
      const first = this.start[d] ?? 0;
      const end = this.start[d + 1] ?? 0;
      for (let i = first; i < end; i++) {
        const k = i - first;
        if (Math.floor((k + 1) * share) > Math.floor(k * share)) {
          this.set(i, Space.parked);
        }
      }
    }
  }

  /** Cars on street edge e's kerbs, as old saves count them: fills its first spaces. */
  fillStreet(e: number, cars: number): void {
    let left = cars;
    for (const d of [2 * e, 2 * e + 1]) {
      for (let i = this.start[d] ?? 0; i < (this.start[d + 1] ?? 0) && left > 0; i++, left--) {
        this.set(i, Space.parked);
      }
    }
  }
}
