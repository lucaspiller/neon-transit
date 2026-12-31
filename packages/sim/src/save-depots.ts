import { middle } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import { remapSnapshot } from './city-edit.ts';
import { depotJunction } from './depot-junction.ts';
import { removeLots } from './lot-removal.ts';
import type { SimSnapshot } from './simulation.ts';
import { Simulation } from './simulation.ts';
import type { Buses, DepotState } from './transit.ts';
import { BUS_FIELD_NAMES, BusMode, copyBuses } from './transit.ts';
import { depotTrack } from './transit-track.ts';

/** A depot as saves before version 16 kept it: a lot fronting a street, with no road of its own. */
interface FrontedDepot {
  readonly id: number;
  readonly lot: number;
  readonly edge: number;
  readonly spaces: number;
  readonly mode?: DepotState['mode'];
}

/**
 * Every vehicle that is on its way out of its depot or back to it is parked in it
 * again, with no trip: in the old model they crossed a yard that no longer exists.
 */
function parkInDepots(sim: SimSnapshot): SimSnapshot {
  const buses: Buses = copyBuses(sim.transit.buses);
  const parked = new Set<number>();
  for (let i = 0; i < buses.count; i++) {
    const mode = buses.mode[i];
    const yard = (buses as Partial<Record<'yard', Int32Array>>).yard?.[i] ?? 0;
    if (buses.depot[i] === -1 || (mode !== BusMode.out && mode !== BusMode.back && yard === 0)) {
      continue;
    }
    const kept = {
      id: buses.id[i] ?? 0,
      depot: buses.depot[i] ?? -1,
      condition: buses.condition[i] ?? 1,
      boardedToday: buses.boardedToday[i] ?? 0,
      boarded: buses.boarded[i] ?? 0,
    };
    for (const name of BUS_FIELD_NAMES) {
      buses[name][i] = 0;
    }
    buses.id[i] = kept.id;
    buses.depot[i] = kept.depot;
    buses.condition[i] = kept.condition;
    buses.boardedToday[i] = kept.boardedToday;
    buses.boarded[i] = kept.boarded;
    buses.line[i] = -1;
    buses.mode[i] = BusMode.depot;
    parked.add(kept.id);
  }
  return {
    ...sim,
    transit: {
      ...sim.transit,
      buses,
      trips: sim.transit.trips.filter((trip) => !parked.has(trip.bus)),
    },
  };
}

/**
 * Brings a save from before depots had roads (version 15 and older) up to date: each
 * depot's road is cut into the city at its lot (and the lots beside it that it now takes: their people
 * move elsewhere, see removeLots), one after the other, each on the city the
 * last one made, and the snapshot follows every edit (see remapSnapshot). Vehicles out or
 * mid-yard are parked in their depots. A depot whose lot can't take a road any more (or a
 * tram depot whose track can't reach it) is closed: its buses are sold, and its lines
 * go to the nearest depot left, as when the player closes one.
 */
export function withDepotRoads(city: City, sim: SimSnapshot): { city: City; sim: SimSnapshot } {
  const old = sim.transit.depots as unknown as readonly FrontedDepot[];
  if (old.length === 0) {
    return { city, sim };
  }
  let now = city;
  let snapshot = parkInDepots(sim);
  const taken = new Set<number>();
  const lost: number[] = [];
  const depots = old.map((depot): DepotState => {
    const { id, lot, mode } = depot;
    const [x, y] = middle(now, lot);
    const found = depotJunction(now, x, y, taken, mode ?? 'bus');
    const track = snapshot.transit.track;
    const placed =
      !('reason' in found) &&
      found.site.lot === lot &&
      (mode !== 'tram' ||
        (track !== undefined && depotTrack(found.city, track, found.junction) !== undefined));
    if (!placed) {
      lost.push(id);
      // Stands in till the depot is closed below.
      const shed = { x, y, dx: 0, dy: 1, width: 0, depth: 0 };
      return {
        id,
        lot,
        lots: [lot],
        shed,
        road: depot.edge,
        spaces: depot.spaces,
        ...(mode && { mode }),
      };
    }
    snapshot = remapSnapshot(snapshot, now, found.city, found.junction);
    const laid = snapshot.transit.track;
    if (mode === 'tram' && laid !== undefined) {
      snapshot = {
        ...snapshot,
        transit: {
          ...snapshot.transit,
          track: depotTrack(found.city, laid, found.junction) ?? laid,
        },
      };
    }
    // The depot's lots are no longer anyone's home or job.
    const cleared = removeLots(found.city, snapshot, found.junction.takenLots);
    now = cleared.city;
    snapshot = cleared.snapshot;
    for (const taking of found.lots) {
      taken.add(taking);
    }
    // It holds what fits its shed, and the buses it already had at least.
    const owned = (sim.transit.buses.depot.slice(0, sim.transit.buses.count) as Int32Array).filter(
      (d) => d === id,
    ).length;
    return {
      id,
      lot,
      lots: found.lots,
      shed: found.shed,
      road: found.junction.road,
      spaces: Math.max(found.capacity, owned),
      ...(mode && { mode }),
    };
  });
  const migrated = { ...snapshot, transit: { ...snapshot.transit, depots } };
  if (lost.length === 0) {
    return { city: now, sim: migrated };
  }
  const running = new Simulation(now, migrated);
  for (const depot of lost) {
    running.enqueue({ tick: running.tick, command: { type: 'removeDepot', depot } });
  }
  running.applyDue();
  return { city: running.city, sim: running.snapshot() };
}
