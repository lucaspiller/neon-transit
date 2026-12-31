import { cityRoads, gameMinutes } from '@neon-transit/core';
import { types } from '@neon-transit/roadlab/network.ts';
import type { Command } from './commands.ts';
import { firstDrive } from './router.ts';
import type { Simulation } from './simulation.ts';

/** Options for `scenarioNetwork`. */
export interface ScenarioNetworkOptions {
  /** Bus lines, each on one of the busiest commutes, with a depot of its own (8). */
  readonly busLines?: number;
  readonly busesPerLine?: number;
  /** Tram loops, each through three busy zones, one way round on track of its own. */
  readonly tramLines?: number;
  readonly tramsPerLine?: number;
  /** Metres between stops. */
  readonly spacing?: number;
  /** Game minutes between vehicles. */
  readonly headway?: number;
}

/** What `buildScenarioNetwork` made. */
export interface ScenarioNetwork {
  readonly busLines: number;
  readonly tramLines: number;
  /** Ticks it took: each part is applied, then read back. */
  readonly ticks: number;
}

/**
 * Builds a working transit network on a generated city, as a busy player
 * might: bus lines both ways along the busiest commutes, each from a depot
 * of its own, and tram loops on track of their own. For benchmarks and soak
 * tests, so buses, trams and their riders cost what they would in a real
 * game. It steps the sim a few ticks per line to apply each part and read
 * back the ids it got; parts the game refuses (a stop too close to another,
 * a tram link with no room) are left out, and so is a line left with fewer
 * than two stops.
 */
export function buildScenarioNetwork(
  sim: Simulation,
  options: ScenarioNetworkOptions = {},
): ScenarioNetwork {
  const spacing = options.spacing ?? 400;
  const headway = gameMinutes(options.headway ?? 8);
  const start = sim.tick;
  const apply = (commands: readonly Command[]): void => {
    for (const command of commands) {
      sim.enqueue({ tick: sim.tick, command });
    }
    sim.step();
  };
  const newIds = (
    list: () => readonly { readonly id: number }[],
    commands: readonly Command[],
  ): number[] => {
    const before = new Set(list().map((x) => x.id));
    apply(commands);
    return list()
      .map((x) => x.id)
      .filter((id) => !before.has(id))
      .sort((p, q) => p - q);
  };
  const view = (): ReturnType<Simulation['transit']['transitView']> => sim.transit.transitView();
  /** A line through `stops`, from a new depot at the first: whether it was made. */
  const line = (
    spots: readonly { x: number; y: number }[],
    stopCommands: Command[],
    mode: 'bus' | 'tram',
    vehicles: number,
  ): boolean => {
    const stops = newIds(() => view().stops, stopCommands);
    const first = spots[0];
    if (stops.length < 2 || first === undefined) {
      return false;
    }
    const [depot] = newIds(
      () => view().depots,
      [{ type: 'placeDepot', x: first.x, y: first.y, mode }],
    );
    if (depot === undefined) {
      return false;
    }
    const [made] = newIds(
      () => view().lines,
      [
        { type: 'buyBuses', depot, count: vehicles },
        { type: 'createLine', stops, mode },
      ],
    );
    if (made === undefined) {
      return false;
    }
    apply([
      { type: 'setLineDepot', line: made, depot },
      { type: 'setLineHeadway', line: made, headway },
    ]);
    return true;
  };

  const pairs = commutes(sim);
  const used = new Set<number>();
  let next = 0;
  const pair = (): { from: number; to: number } | undefined => {
    while (next < pairs.length) {
      const p = pairs[next++];
      if (p !== undefined && !used.has(p.from) && !used.has(p.to)) {
        used.add(p.from);
        used.add(p.to);
        return p;
      }
    }
    return undefined;
  };

  let busLines = 0;
  for (let tries = 0; busLines < (options.busLines ?? 8) && tries < 50; tries++) {
    const p = pair();
    if (p === undefined) {
      break;
    }
    const spots = stopSpots(sim, drivePath(sim, p.from, p.to), spacing);
    const stops: Command[] = [
      ...spots.map(({ x, y, d }): Command => ({ type: 'placeStop', x, y, side: kerb(d) })),
      ...[...spots]
        .reverse()
        .map(({ x, y, d }): Command => ({ type: 'placeStop', x, y, side: kerb(d) === 1 ? -1 : 1 })),
    ];
    if (line(spots, stops, 'bus', options.busesPerLine ?? 25)) {
      busLines++;
    }
  }

  const roads = cityRoads(sim.city).network.roads;
  // Road Lab's lanes count from the right-hand kerb, forward ones in the right half: the
  // innermost each way is where track goes (a boulevard's tram slots).
  const lane = (d: number): number => {
    const road = roads[d >> 1];
    const lanes = road === undefined ? 2 : types[road.type].lanes;
    return (d & 1) === 0 ? lanes >> 1 : (lanes >> 1) - 1;
  };
  let tramLines = 0;
  for (let tries = 0; tramLines < (options.tramLines ?? 2) && tries < 20; tries++) {
    const a = pair();
    const b = pair();
    if (a === undefined || b === undefined) {
      break;
    }
    // A loop a → b → c → a, one way round: no tram has to turn back on itself.
    const loop = withoutBacktracks([
      ...drivePath(sim, a.from, a.to),
      ...drivePath(sim, a.to, b.to),
      ...drivePath(sim, b.to, a.from),
    ]);
    if (loop.length < 3) {
      continue;
    }
    apply(
      loop.map((d, k): Command => {
        const e = loop[(k + 1) % loop.length] ?? d;
        return {
          type: 'linkTrack',
          from: { road: d >> 1, lane: lane(d), t: (d & 1) === 0 ? 1 : 0 },
          to: { road: e >> 1, lane: lane(e), t: (e & 1) === 0 ? 0 : 1 },
        };
      }),
    );
    const spots = stopSpots(sim, loop, spacing);
    const stops = spots.map(({ x, y, d }): Command => ({ type: 'placeStop', x, y, side: kerb(d) }));
    if (line(spots, stops, 'tram', options.tramsPerLine ?? 15)) {
      tramLines++;
    }
  }
  return { busLines, tramLines, ticks: sim.tick - start };
}

/**
 * A closed walk of directed edges with every there-and-back (an edge, then
 * the same street the other way) cut out, the ends counting as neighbours:
 * what's left is still closed, and a tram never turns back on itself.
 */
function withoutBacktracks(loop: readonly number[]): number[] {
  const out: number[] = [];
  for (const d of loop) {
    if (out.length > 0 && out[out.length - 1] === (d ^ 1)) {
      out.pop();
    } else {
      out.push(d);
    }
  }
  while (out.length > 1 && out[0] === ((out[out.length - 1] ?? 0) ^ 1)) {
    out.shift();
    out.pop();
  }
  return out;
}

/** Side 1 is the kerb of a street's from → to direction. */
function kerb(d: number): 1 | -1 {
  return (d & 1) === 0 ? 1 : -1;
}

/** Pairs of zones people commute between, 1.5 to 4 km apart, busiest first. */
function commutes(sim: Simulation): { from: number; to: number }[] {
  const zones = sim.zones;
  const net = sim.network;
  const ctz = sim.people;
  const Z = zones.count;
  const counts = new Map<number, number>();
  for (let c = 0; c < ctz.count; c++) {
    const work = ctz.work[c] ?? -1;
    if (work < 0) {
      continue;
    }
    const oz = zones.lotZone[ctz.home[c] ?? 0] ?? 0;
    const dz = zones.lotZone[work] ?? 0;
    const a = zones.node[oz] ?? 0;
    const b = zones.node[dz] ?? 0;
    const d = Math.hypot(net.x(a) - net.x(b), net.y(a) - net.y(b));
    if (d >= 1500 && d <= 4000) {
      counts.set(oz * Z + dz, (counts.get(oz * Z + dz) ?? 0) + 1);
    }
  }
  return [...counts]
    .sort((p, q) => q[1] - p[1] || p[0] - q[0])
    .map(([key]) => ({ from: Math.floor(key / Z), to: key % Z }));
}

/** The directed edges of the drive the route table gives from zone `from` to zone `to`. */
function drivePath(sim: Simulation, from: number, to: number): number[] {
  const net = sim.network;
  const table = sim.routeTable;
  const target = sim.zones.node[to] ?? 0;
  let node = sim.zones.node[from] ?? 0;
  const path: number[] = [];
  const D = 2 * net.edgeCount;
  let d = -1;
  for (let i = 0; i < 1000 && node !== target; i++) {
    d = d < 0 ? firstDrive(table, net, to, node) : (table.nextAfter[to * D + d] ?? -1);
    if (d < 0) {
      break;
    }
    path.push(d);
    node = net.head[d] ?? 0;
  }
  return path;
}

/** A stop mid-street every `spacing` metres along a path, on streets over 30 m. */
function stopSpots(
  sim: Simulation,
  path: readonly number[],
  spacing: number,
): { x: number; y: number; d: number }[] {
  const net = sim.network;
  const spots: { x: number; y: number; d: number }[] = [];
  let length = 0;
  let next = 0;
  for (const d of path) {
    const l = net.lengthOf(d);
    if (length + l / 2 >= next && l > 30) {
      const a = net.tail[d] ?? 0;
      const b = net.head[d] ?? 0;
      spots.push({ x: (net.x(a) + net.x(b)) / 2, y: (net.y(a) + net.y(b)) / 2, d });
      next = length + l / 2 + spacing;
    }
    length += l;
  }
  return spots;
}
