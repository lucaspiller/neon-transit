import type { StreetLanes } from './lanes.ts';
import { ZEBRA_STOP_GAP } from './lanes.ts';
import type { Signals } from './signals.ts';
import { Light } from './signals.ts';

/**
 * Who has the pedestrian crossings. Every place walkers cross a street at a
 * node (a zebra, or where the street starts when it has none) is a crossing
 * where vehicles give way: a walker walks to the kerb, stops, and steps out
 * once no vehicle is on it or committed to it; a vehicle waits, its front
 * short of the crossing, while anyone stands at the kerb of, or is still to
 * clear, the half of it the vehicle would drive over.
 *
 * Crossings are named as Walkways' arms: by the directed edge leaving the
 * node along the street crossed. Each has two halves, as traffic keeps
 * right: `out` over the lanes leaving the node along the arm, `in` over
 * the lanes coming in on it. A vehicle going from directed edge d to n
 * through their node passes the `in` half of arm d ^ 1 first, at its stop
 * line (the gate), then the `out` half of arm n, inside the junction (the
 * wait), so a turning vehicle gives way to walkers on the street it turns
 * into once it gets there, as a driver who can see them would.
 *
 * Vehicles start through the junction at the gate: from then on they are
 * on n, `along` counting up from minus the connector and what is left of
 * d's lane (see StreetLanes.place). A body is how far a vehicle reaches
 * ahead of and behind the spot `along` names.
 *
 * A walker's hold on a crossing is `4 * arm + halves`, halves a bit mask
 * of Half (never 0, so 0 is none): both from the kerb to the middle, then
 * just the half still ahead of them.
 *
 * At traffic lights walkers have their own: they cross the arm while its
 * traffic has red, and stay at the kerb otherwise. Drivers with green go
 * on past those waiting there, but still give way to anyone on the road.
 *
 * Counts only: rebuilt from citizens and buses each tick, and kept up as
 * they move within it, so nothing here goes into a snapshot.
 */
export const Half = { in: 1, out: 2 } as const;

export interface Body {
  readonly front: number;
  readonly back: number;
}

export class Crossings {
  private readonly lanes: StreetLanes;
  /** Per arm and half (2 * arm + 0 for in, + 1 for out): walkers holding it. */
  private readonly walkers: Int32Array;
  /** The same, of those still at the kerb looking (counted in `walkers` too). */
  private readonly kerb: Int32Array;
  /** Per arm: vehicles on it, or committed to it. */
  private readonly driving: Int32Array;
  /** Per arm: claimed by a driver who has waited its turn (claim), carried into the next tick. */
  readonly claims: Uint8Array;
  /** Per arm: 1 while its walkers' light is red (see setLights). */
  private readonly dontWalk: Uint8Array;

  constructor(lanes: StreetLanes) {
    this.lanes = lanes;
    this.walkers = new Int32Array(4 * lanes.edgeCount);
    this.kerb = new Int32Array(4 * lanes.edgeCount);
    this.driving = new Int32Array(2 * lanes.edgeCount);
    this.claims = new Uint8Array(2 * lanes.edgeCount);
    this.dontWalk = new Uint8Array(2 * lanes.edgeCount);
  }

  /**
   * The walkers' lights `seconds` into the simulation (Signals.walk): green over an arm while
   * the traffic coming in along it (arm ^ 1) has red, till its clearance before that red ends.
   */
  setLights(signals: Signals, seconds: number): void {
    for (let arm = 0; arm < this.dontWalk.length; arm++) {
      const shown = signals.walk(arm, seconds);
      this.dontWalk[arm] = shown === Light.none || shown === Light.green ? 0 : 1;
    }
  }

  clear(): void {
    this.walkers.fill(0);
    this.kerb.fill(0);
    // Last tick's claims hold till the drivers making them say so again (walkers move before vehicles).
    for (let arm = 0; arm < this.claims.length; arm++) {
      this.driving[arm] = this.claims[arm] ?? 0;
    }
    this.claims.fill(0);
  }

  /** A driver who has waited its turn takes arm's crossing: no more walkers step out, this tick or next. */
  claim(arm: number): void {
    if ((this.claims[arm] ?? 0) === 0) {
      this.claims[arm] = 1;
      this.drive(arm);
    }
  }

  /** Adds (`by` 1) or takes away (-1) a walker's hold, `4 * arm + halves`; 0 holds nothing. */
  hold(hold: number, by: number): void {
    if (hold <= 0) {
      return;
    }
    const at = 2 * (hold >> 2);
    if ((hold & Half.in) !== 0) {
      this.walkers[at] = (this.walkers[at] ?? 0) + by;
    }
    if ((hold & Half.out) !== 0) {
      this.walkers[at + 1] = (this.walkers[at + 1] ?? 0) + by;
    }
  }

  /** As hold, for walkers still at the kerb looking (who hold it too). */
  holdKerb(hold: number, by: number): void {
    if (hold <= 0) {
      return;
    }
    const at = 2 * (hold >> 2);
    if ((hold & Half.in) !== 0) {
      this.kerb[at] = (this.kerb[at] ?? 0) + by;
    }
    if ((hold & Half.out) !== 0) {
      this.kerb[at + 1] = (this.kerb[at + 1] ?? 0) + by;
    }
  }

  /** Where on d's lane a vehicle stops, its front at the stop line, before going through the junction. */
  gate(d: number, body: Body): number {
    return Math.max(0, this.lanes.laneLength(d) - body.front);
  }

  /** Where on n (negative: in the junction) a vehicle come through the junction waits for n's crossing. */
  waitAt(n: number, body: Body): number {
    const lanes = this.lanes;
    return (lanes.crossNear[n] ?? 0) - ZEBRA_STOP_GAP - body.front - (lanes.laneFromNode[n] ?? 0);
  }

  /**
   * Whether a vehicle starting through the junction onto n at `along` can
   * wait inside it for n's crossing; when it can't (a small junction, or a
   * short lane) it gives way to both crossings at the gate.
   */
  waitsInside(n: number, along: number, body: Body): boolean {
    const wait = this.waitAt(n, body);
    return along < wait && wait < this.gate(n, body);
  }

  /** Metres into n's lane past which a vehicle's back is clear of n's crossing (negative when it's in the junction). */
  clearAfter(n: number): number {
    const lanes = this.lanes;
    return (lanes.crossFar[n] ?? 0) + ZEBRA_STOP_GAP - (lanes.laneFromNode[n] ?? 0);
  }

  /**
   * Whether walkers hold the half of arm d ^ 1 a vehicle leaving d crosses.
   * A driver who has waited long enough (`firm`) goes on past those still
   * at the kerb, who then wait for it.
   */
  blockedIn(d: number, firm = false): boolean {
    if (d < 0) {
      return false;
    }
    const at = 2 * (d ^ 1);
    const kerb = firm || this.dontWalk[d ^ 1] === 1 ? (this.kerb[at] ?? 0) : 0;
    return (this.walkers[at] ?? 0) - kerb > 0;
  }

  /** Whether walkers hold the half of arm n a vehicle going onto n crosses (`firm` as blockedIn). */
  blockedOut(n: number, firm = false): boolean {
    const at = 2 * n + 1;
    const kerb = firm || this.dontWalk[n] === 1 ? (this.kerb[at] ?? 0) : 0;
    return (this.walkers[at] ?? 0) - kerb > 0;
  }

  /** A vehicle is on or committed to arm `arm` from now. */
  drive(arm: number): void {
    this.driving[arm] = (this.driving[arm] ?? 0) + 1;
  }

  /**
   * Which crossings a vehicle `along` metres onto n, come through the
   * junction from d over a connector `connector` metres long, is on or
   * committed to: bit Half.in for arm d ^ 1, Half.out for arm n.
   */
  over(d: number, n: number, along: number, connector: number, body: Body): number {
    const lanes = this.lanes;
    let bits = 0;
    if (d >= 0) {
      const arm = d ^ 1;
      const past = along + connector;
      const lane = lanes.laneFromNode[arm] ?? 0;
      // Committed to d's crossing from the gate on, until its back is over it.
      if (lane - past + body.back > (lanes.crossNear[arm] ?? 0)) {
        bits |= Half.in;
      }
      // Committed to n's crossing once past the wait, until its back is over it.
      const behind = (lanes.laneFromNode[n] ?? 0) + along - body.back;
      if (along > this.waitAt(n, body) && behind < (lanes.crossFar[n] ?? 0)) {
        bits |= Half.out;
      }
    }
    return bits;
  }

  /** Whether a vehicle `along` metres onto n may be on or committed to a crossing, before working out its connector. */
  near(d: number, n: number, along: number, body: Body): boolean {
    const lanes = this.lanes;
    const reach = Math.max(
      (lanes.crossFar[n] ?? 0) - (lanes.laneFromNode[n] ?? 0),
      (lanes.laneFromNode[d ^ 1] ?? 0) - (lanes.crossNear[d ^ 1] ?? 0),
    );
    return along - body.back < reach;
  }

  /** Counts a vehicle into the crossings it is on or committed to (see over). */
  occupy(d: number, n: number, along: number, connector: number, body: Body): void {
    const bits = this.over(d, n, along, connector, body);
    if ((bits & Half.in) !== 0) {
      this.drive(d ^ 1);
    }
    if ((bits & Half.out) !== 0) {
      this.drive(n);
    }
  }

  /**
   * Where to draw a queued vehicle `along` metres onto n, come from d over
   * a connector `connector` metres long, so its body stays off the
   * crossings of n and d: moved back behind any it would stand on. The
   * model counts the cars on a street, so a queue longer than its lane
   * runs back past them into the junction.
   */
  clearOf(d: number, n: number, along: number, connector: number, body: Body): number {
    const lanes = this.lanes;
    const x = (lanes.laneFromNode[n] ?? 0) + along;
    let out = along;
    if (
      x + body.front > (lanes.crossNear[n] ?? 0) - ZEBRA_STOP_GAP &&
      x - body.back < (lanes.crossFar[n] ?? 0) + ZEBRA_STOP_GAP
    ) {
      out = this.waitAt(n, body);
    }
    if (d < 0 || d === n) {
      return out;
    }
    const arm = d ^ 1;
    const y = (lanes.laneFromNode[arm] ?? 0) - out - connector;
    if (
      y - body.front < (lanes.crossFar[arm] ?? 0) + ZEBRA_STOP_GAP &&
      y + body.back > (lanes.crossNear[arm] ?? 0) - ZEBRA_STOP_GAP
    ) {
      const clear = (lanes.crossFar[arm] ?? 0) + ZEBRA_STOP_GAP + body.front;
      out = (lanes.laneFromNode[arm] ?? 0) - clear - connector;
    }
    return out;
  }

  /** Whether a vehicle is on or committed to arm's crossing. */
  driven(arm: number): boolean {
    return (this.driving[arm] ?? 0) > 0;
  }

  /** Whether a walker at arm's kerb may step out: no red man, and no vehicle on it or committed to it. */
  free(arm: number): boolean {
    return this.dontWalk[arm] !== 1 && (this.driving[arm] ?? 0) === 0;
  }
}
