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
  /** At a stop's build-out: no car, and none may park. */
  closed: 4,
} as const;

/** A stretch of kerb closed to parking: metres into directed edge `d`'s lane, from and to. */
export interface KerbStretch {
  readonly d: number;
  readonly from: number;
  readonly to: number;
}

/** Metres from a car's middle to where its driver gets in, past the kerb side of the car. */
const DOOR_SIDE = 1.6;
/** Metres into a lane, from either end, a driveway is at least. */
const DRIVEWAY_END = 3;
/** Metres a side of the cells spaces are found by. */
const CELL = 50;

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
  /** Per space: the look of the car in it (see SimOutput.agentLook), kept as it's driven off and parked again. */
  readonly look: Int32Array;
  /** Per space: 1 where a stop's build-out is (see close). */
  readonly closedAt: Uint8Array;
  /** Per street edge (both kerbs): spaces not closed, and spaces with a car. */
  readonly spacesOn: Int32Array;
  readonly takenOn: Int32Array;
  /** Spaces by their door's cell (CSR over cells, row by row), for near(). */
  private readonly cellStart: Int32Array;
  private readonly cellSpaces: Int32Array;
  private readonly minX: number;
  private readonly minY: number;
  private readonly cols: number;
  private readonly rows: number;

  /** Per directed edge, CSR: lots' driveways off it, metres into its lane, in order; nobody parks across one. */
  readonly drivewayStart: Int32Array;
  readonly driveway: Float64Array;

  /** `driveways`: per directed edge, metres into its lane the lots along it want a driveway at. */
  constructor(lanes: StreetLanes, driveways: readonly (readonly number[])[]) {
    const m = lanes.edgeCount;
    this.start = new Int32Array(2 * m + 1);
    this.drivewayStart = new Int32Array(2 * m + 1);
    const edge: number[] = [];
    const along: number[] = [];
    const gaps: number[] = [];
    for (let d = 0; d < 2 * m; d++) {
      const want = [...(driveways[d] ?? [])].sort((a, b) => a - b);
      const length = lanes.laneLength(d);
      const mine: number[] = [];
      const add = (a: number): void => {
        if (mine.at(-1) !== a) {
          mine.push(a);
        }
      };
      if ((lanes.parkingRight[d >> 1] ?? 0) > 0 && lanes.lanes(d) > 0) {
        // Lane metres level with PARKING_JUNCTION_CLEAR from each end's node, a car's half in from there.
        const first = PARKING_JUNCTION_CLEAR - (lanes.laneFromNode[d] ?? 0) + KERB_PER_CAR / 2;
        const last =
          lanes.laneLength(d) -
          (PARKING_JUNCTION_CLEAR - (lanes.laneFromNode[d ^ 1] ?? 0)) -
          KERB_PER_CAR / 2;
        const from = Math.max(first, KERB_PER_CAR / 2);
        let k = 0;
        for (let a = from; a <= last; a += KERB_PER_CAR) {
          // Driveways short of this space: where they are; one across it: the space is its gap instead.
          while (k < want.length && (want[k] ?? 0) < a - KERB_PER_CAR / 2) {
            add(Math.min(Math.max(want[k++] ?? 0, DRIVEWAY_END), length - DRIVEWAY_END));
          }
          if (k < want.length && (want[k] ?? 0) < a + KERB_PER_CAR / 2) {
            add(a);
            while (k < want.length && (want[k] ?? 0) < a + KERB_PER_CAR / 2) {
              k++;
            }
            continue;
          }
          edge.push(d);
          along.push(a);
        }
        while (k < want.length) {
          add(Math.min(Math.max(want[k++] ?? 0, DRIVEWAY_END), length - DRIVEWAY_END));
        }
      } else {
        for (const w of want) {
          add(Math.min(Math.max(w, DRIVEWAY_END), length - DRIVEWAY_END));
        }
      }
      this.start[d + 1] = edge.length;
      gaps.push(...mine);
      this.drivewayStart[d + 1] = gaps.length;
    }
    this.driveway = Float64Array.from(gaps);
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
    this.closedAt = new Uint8Array(n);
    this.look = Int32Array.from({ length: n }, (_, i) => i);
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
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, this.doorX[i] ?? 0);
      minY = Math.min(minY, this.doorY[i] ?? 0);
      maxX = Math.max(maxX, this.doorX[i] ?? 0);
      maxY = Math.max(maxY, this.doorY[i] ?? 0);
    }
    this.minX = n > 0 ? minX : 0;
    this.minY = n > 0 ? minY : 0;
    this.cols = n > 0 ? Math.floor((maxX - minX) / CELL) + 1 : 1;
    this.rows = n > 0 ? Math.floor((maxY - minY) / CELL) + 1 : 1;
    const cellOf = Int32Array.from({ length: n }, (_, i) =>
      this.cellAt(this.doorX[i] ?? 0, this.doorY[i] ?? 0),
    );
    this.cellStart = new Int32Array(this.cols * this.rows + 1);
    for (const cell of cellOf) {
      this.cellStart[cell + 1] = (this.cellStart[cell + 1] ?? 0) + 1;
    }
    for (let k = 0; k < this.cols * this.rows; k++) {
      this.cellStart[k + 1] = (this.cellStart[k + 1] ?? 0) + (this.cellStart[k] ?? 0);
    }
    const fill = this.cellStart.slice(0, -1);
    this.cellSpaces = new Int32Array(n);
    cellOf.forEach((cell, i) => {
      const k = fill[cell] ?? 0;
      fill[cell] = k + 1;
      this.cellSpaces[k] = i;
    });
  }

  private cellAt(x: number, y: number): number {
    const cx = Math.min(Math.max(Math.floor((x - this.minX) / CELL), 0), this.cols - 1);
    const cy = Math.min(Math.max(Math.floor((y - this.minY) / CELL), 0), this.rows - 1);
    return cy * this.cols + cx;
  }

  /** Calls `visit` with each space whose door is within about `r` metres of (x, y) (whole cells: check the distance), in a fixed order. */
  near(x: number, y: number, r: number, visit: (i: number) => void): void {
    const x0 = Math.max(Math.floor((x - r - this.minX) / CELL), 0);
    const x1 = Math.min(Math.floor((x + r - this.minX) / CELL), this.cols - 1);
    const y0 = Math.max(Math.floor((y - r - this.minY) / CELL), 0);
    const y1 = Math.min(Math.floor((y + r - this.minY) / CELL), this.rows - 1);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const cell = cy * this.cols + cx;
        for (let k = this.cellStart[cell] ?? 0; k < (this.cellStart[cell + 1] ?? 0); k++) {
          visit(this.cellSpaces[k] ?? 0);
        }
      }
    }
  }

  /** The driveway (index) off d nearest `along` metres into its lane, -1 for none. */
  drivewayNear(d: number, along: number): number {
    let best = -1;
    for (let i = this.drivewayStart[d] ?? 0; i < (this.drivewayStart[d + 1] ?? 0); i++) {
      if (
        best < 0 ||
        Math.abs((this.driveway[i] ?? 0) - along) < Math.abs((this.driveway[best] ?? 0) - along)
      ) {
        best = i;
      }
    }
    return best;
  }

  /** The first driveway off d at least `along` metres into its lane, -1 for none. */
  drivewayAhead(d: number, along: number): number {
    for (let i = this.drivewayStart[d] ?? 0; i < (this.drivewayStart[d + 1] ?? 0); i++) {
      if ((this.driveway[i] ?? 0) >= along) {
        return this.driveway[i] ?? 0;
      }
    }
    return -1;
  }

  /**
   * Puts space i in `state`, keeping the counts. A space at a build-out
   * left empty, or with a car left in it (one held before the stop came),
   * is closed: the car goes, as those parked there did.
   */
  set(i: number, state: number): void {
    const was = this.state[i] ?? Space.empty;
    const left = state === Space.empty || state === Space.parked;
    const now = left && this.closedAt[i] === 1 ? Space.closed : state;
    const e = (this.edge[i] ?? 0) >> 1;
    const car = (s: number): number => (s === Space.empty || s === Space.closed ? 0 : 1);
    const shut = (s: number): number => (s === Space.closed ? 1 : 0);
    this.takenOn[e] = (this.takenOn[e] ?? 0) + car(now) - car(was);
    this.spacesOn[e] = (this.spacesOn[e] ?? 0) - shut(now) + shut(was);
    this.state[i] = now;
  }

  /**
   * Closes the spaces touching `stretches` (the stops' build-outs) and opens
   * the rest again. A parked car in one goes; one someone is walking to or
   * driving in or out of stays until it leaves.
   */
  close(stretches: readonly KerbStretch[]): void {
    const shut = new Uint8Array(this.count);
    for (const { d, from, to } of stretches) {
      for (let i = this.start[d] ?? 0; i < (this.start[d + 1] ?? 0); i++) {
        const a = this.along[i] ?? 0;
        if (a + KERB_PER_CAR / 2 > from && a - KERB_PER_CAR / 2 < to) {
          shut[i] = 1;
        }
      }
    }
    for (let i = 0; i < this.count; i++) {
      this.closedAt[i] = shut[i] ?? 0;
      const state = this.state[i] ?? Space.empty;
      if (shut[i] === 1 && (state === Space.empty || state === Space.parked)) {
        this.set(i, Space.closed);
      } else if (shut[i] === 0 && state === Space.closed) {
        this.set(i, Space.empty);
      }
    }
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
