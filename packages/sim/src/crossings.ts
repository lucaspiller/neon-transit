/**
 * Who has the pedestrian crossings. Every place walkers cross a street at a
 * node (a zebra, or where the street starts when it has none) is a crossing
 * where vehicles give way: a walker walks to the kerb, stops, and steps out
 * once no vehicle is driving over it; a vehicle at its stop line waits while
 * anyone stands at the kerb of, or is still to clear, the half of a crossing
 * its way through the node passes.
 *
 * Crossings are named as Walkways' arms: by the directed edge leaving the
 * node along the street crossed. Each has two halves, as traffic keeps
 * right: `out` over the lanes leaving the node along the arm, `in` over
 * the lanes coming in on it. A vehicle going from directed edge d to n
 * through their node passes the `in` half of arm d ^ 1 and the `out` half
 * of arm n.
 *
 * A walker's hold on a crossing is `4 * arm + halves`, halves a bit mask
 * of Half (never 0, so 0 is none): both from the kerb to the middle, then
 * just the half still ahead of them.
 *
 * Counts only: rebuilt from citizens and buses each tick, and kept up as
 * they move within it, so nothing here goes into a snapshot.
 */
export const Half = { in: 1, out: 2 } as const;

export class Crossings {
  /** Per arm and half (2 * arm + 0 for in, + 1 for out): walkers holding it. */
  private readonly walkers: Int32Array;
  /** Per arm: vehicles on a connector through the node that passes over it. */
  private readonly driving: Int32Array;

  constructor(directedEdges: number) {
    this.walkers = new Int32Array(2 * directedEdges);
    this.driving = new Int32Array(directedEdges);
  }

  clear(): void {
    this.walkers.fill(0);
    this.driving.fill(0);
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

  /** Whether a vehicle at the end of d must wait before going on to n. */
  blocked(d: number, n: number): boolean {
    return d >= 0 && ((this.walkers[2 * (d ^ 1)] ?? 0) > 0 || (this.walkers[2 * n + 1] ?? 0) > 0);
  }

  /** A vehicle starts through the node from d to n. */
  enter(d: number, n: number): void {
    if (d >= 0) {
      this.driving[d ^ 1] = (this.driving[d ^ 1] ?? 0) + 1;
      this.driving[n] = (this.driving[n] ?? 0) + 1;
    }
  }

  /** Whether a walker at arm's kerb may step out: nothing is driving over it. */
  free(arm: number): boolean {
    return (this.driving[arm] ?? 0) === 0;
  }
}
