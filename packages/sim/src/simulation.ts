import type { City, RngState } from '@neon-transit/core';
import { createRng, Hasher, nextInt, nextRange, SECONDS_PER_TICK } from '@neon-transit/core';
import type { Command, StampedCommand } from './commands.ts';
import { MAX_PROBES_PER_COMMAND } from './commands.ts';
import { StreetGraph } from './graph.ts';

/** Probe state, one typed array per field, indexed by probe. */
export interface ProbeState {
  count: number;
  /** Street edge the probe is on. */
  edge: Int32Array;
  /** 1 when travelling from edge.from to edge.to, 0 the other way. */
  forward: Uint8Array;
  /** Metres travelled along the current edge. */
  distance: Float64Array;
  /** Metres per real second. */
  speed: Float64Array;
}

export interface SimStats {
  commandsApplied: number;
  probesSpawned: number;
  /** Metres travelled by all probes. */
  distance: number;
}

/** Everything needed to resume a simulation exactly. Stored in saves. */
export interface SimSnapshot {
  readonly tick: number;
  readonly rng: Uint32Array;
  readonly probes: ProbeState;
  readonly stats: SimStats;
  readonly pending: readonly StampedCommand[];
}

/** What the views read: flat arrays, one per field. */
export interface SimOutput {
  readonly tick: number;
  readonly probeCount: number;
  readonly probeX: Float32Array;
  readonly probeY: Float32Array;
}

export class Simulation {
  readonly city: City;
  private readonly graph: StreetGraph;
  private tickNow: number;
  private readonly rng: RngState;
  private probes: ProbeState;
  private readonly stats: SimStats;
  private readonly pending: StampedCommand[];

  constructor(city: City, snapshot?: SimSnapshot) {
    this.city = city;
    this.graph = new StreetGraph(city);
    if (snapshot === undefined) {
      this.tickNow = 0;
      this.rng = createRng(city.seed);
      this.probes = emptyProbes(64);
      this.stats = { commandsApplied: 0, probesSpawned: 0, distance: 0 };
      this.pending = [];
    } else {
      this.tickNow = snapshot.tick;
      this.rng = Uint32Array.from(snapshot.rng);
      this.probes = copyProbes(snapshot.probes, Math.max(64, snapshot.probes.count));
      this.stats = { ...snapshot.stats };
      this.pending = [...snapshot.pending];
    }
  }

  get tick(): number {
    return this.tickNow;
  }

  get probeCount(): number {
    return this.probes.count;
  }

  get statistics(): Readonly<SimStats> {
    return this.stats;
  }

  /** Queue a command. It applies before `tick` is stepped. */
  enqueue(stamped: StampedCommand): void {
    if (!Number.isInteger(stamped.tick) || stamped.tick < this.tickNow) {
      throw new Error(
        `Command for tick ${String(stamped.tick)} arrived at tick ${String(this.tickNow)}`,
      );
    }
    // Stable: same-tick commands keep the order they were queued in.
    let at = this.pending.length;
    while (at > 0 && (this.pending[at - 1]?.tick ?? 0) > stamped.tick) {
      at--;
    }
    this.pending.splice(at, 0, stamped);
  }

  step(): void {
    while (this.pending.length > 0 && this.pending[0]?.tick === this.tickNow) {
      const next = this.pending.shift();
      if (next !== undefined) {
        this.apply(next.command);
      }
    }
    this.moveProbes();
    this.tickNow++;
  }

  runUntil(tick: number): void {
    while (this.tickNow < tick) {
      this.step();
    }
  }

  snapshot(): SimSnapshot {
    return {
      tick: this.tickNow,
      rng: Uint32Array.from(this.rng),
      probes: copyProbes(this.probes, this.probes.count),
      stats: { ...this.stats },
      pending: [...this.pending],
    };
  }

  /** A hash of the whole simulation state, for determinism checks. */
  hash(): string {
    const { count, edge, forward, distance, speed } = this.probes;
    return new Hasher()
      .number(this.tickNow)
      .bytes(this.rng)
      .number(count)
      .bytes(edge.subarray(0, count))
      .bytes(forward.subarray(0, count))
      .bytes(distance.subarray(0, count))
      .bytes(speed.subarray(0, count))
      .number(this.stats.commandsApplied)
      .number(this.stats.probesSpawned)
      .number(this.stats.distance)
      .number(this.pending.length)
      .bytes(Float64Array.from(this.pending.flatMap(commandNumbers)))
      .digest();
  }

  /** Fill (or allocate) the output arrays with the current state. */
  output(previous?: SimOutput): SimOutput {
    const count = this.probes.count;
    const fits = previous !== undefined && previous.probeX.length >= count;
    const probeX = fits ? previous.probeX : new Float32Array(Math.max(64, count * 2));
    const probeY = fits ? previous.probeY : new Float32Array(probeX.length);
    const { x, y } = this.city.nodes;
    for (let p = 0; p < count; p++) {
      const e = this.probes.edge[p] ?? 0;
      const forward = this.probes.forward[p] === 1;
      const a = forward ? this.graph.from(e) : this.graph.to(e);
      const b = forward ? this.graph.to(e) : this.graph.from(e);
      const t = (this.probes.distance[p] ?? 0) / this.graph.length(e);
      probeX[p] = (x[a] ?? 0) + ((x[b] ?? 0) - (x[a] ?? 0)) * t;
      probeY[p] = (y[a] ?? 0) + ((y[b] ?? 0) - (y[a] ?? 0)) * t;
    }
    return { tick: this.tickNow, probeCount: count, probeX, probeY };
  }

  private apply(command: Command): void {
    this.stats.commandsApplied++;
    // One command type so far; this becomes a switch when the second arrives.
    this.spawnProbes(command.x, command.y, command.count);
  }

  private spawnProbes(x: number, y: number, requested: number): void {
    const count = Math.min(Math.max(Math.floor(requested), 0), MAX_PROBES_PER_COMMAND);
    const node = this.graph.nearestNode(x, y);
    for (let i = 0; i < count; i++) {
      const edges = this.graph.edgesAt(node);
      const e = edges[nextInt(this.rng, edges.length)] ?? 0;
      const p = this.addProbe();
      this.probes.edge[p] = e;
      this.probes.forward[p] = this.graph.from(e) === node ? 1 : 0;
      this.probes.distance[p] = 0;
      this.probes.speed[p] = nextRange(this.rng, 6, 11);
    }
    this.stats.probesSpawned += count;
  }

  private addProbe(): number {
    if (this.probes.count === this.probes.edge.length) {
      this.probes = copyProbes(this.probes, this.probes.edge.length * 2);
    }
    return this.probes.count++;
  }

  private moveProbes(): void {
    const { count, edge, forward, distance, speed } = this.probes;
    for (let p = 0; p < count; p++) {
      const step = (speed[p] ?? 0) * SECONDS_PER_TICK;
      this.stats.distance += step;
      let travelled = (distance[p] ?? 0) + step;
      let e = edge[p] ?? 0;
      let length = this.graph.length(e);
      while (travelled >= length) {
        travelled -= length;
        const arrivedAt = forward[p] === 1 ? this.graph.to(e) : this.graph.from(e);
        const options = this.graph.edgesAt(arrivedAt);
        // Don't turn straight back unless it's a dead end.
        let next = options[nextInt(this.rng, options.length)] ?? e;
        if (next === e && options.length > 1) {
          next = options[(options.indexOf(e) + 1) % options.length] ?? e;
        }
        e = next;
        forward[p] = this.graph.from(e) === arrivedAt ? 1 : 0;
        length = this.graph.length(e);
      }
      edge[p] = e;
      distance[p] = travelled;
    }
  }
}

function commandNumbers({ tick, command }: StampedCommand): number[] {
  return [tick, command.x, command.y, command.count];
}

function emptyProbes(capacity: number): ProbeState {
  return {
    count: 0,
    edge: new Int32Array(capacity),
    forward: new Uint8Array(capacity),
    distance: new Float64Array(capacity),
    speed: new Float64Array(capacity),
  };
}

function copyProbes(source: ProbeState, capacity: number): ProbeState {
  const target = emptyProbes(capacity);
  target.count = source.count;
  target.edge.set(source.edge.subarray(0, source.count));
  target.forward.set(source.forward.subarray(0, source.count));
  target.distance.set(source.distance.subarray(0, source.count));
  target.speed.set(source.speed.subarray(0, source.count));
  return target;
}
