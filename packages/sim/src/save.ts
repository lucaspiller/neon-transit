import type { City } from '@neon-transit/core';
import { StreetFlag, StreetKind } from '@neon-transit/core';
import { drives } from './citizens.ts';
import { withDepotRoads } from './save-depots.ts';
import type { SimSnapshot } from './simulation.ts';
import type { Buses } from './transit.ts';
import { BusMode, emptyTransit } from './transit.ts';
import { DEFAULT_PROFILE, START_MONEY } from './tuning.ts';

/**
 * A save is versioned JSON with typed arrays inlined as base64, so the same
 * file loads in the browser and in Node. It holds the generated city, so a
 * save survives changes to the generator.
 */
export const SAVE_FORMAT = 'neon-transit-save';
export const SAVE_VERSION = 17;
/** Version 3 is G2's: no stops, lines or money yet. It loads as a city with no bus network. */
const OLDEST_VERSION = 3;

export interface Save {
  readonly city: City;
  readonly sim: SimSnapshot;
}

const TYPED_ARRAYS = {
  Float64Array,
  Float32Array,
  Int32Array,
  Int16Array,
  Int8Array,
  Uint32Array,
  Uint16Array,
  Uint8Array,
} as const;
type TypedArrayName = keyof typeof TYPED_ARRAYS;

interface EncodedArray {
  readonly $array: TypedArrayName;
  readonly base64: string;
}

export function encodeSave(save: Save): string {
  return JSON.stringify(
    { format: SAVE_FORMAT, version: SAVE_VERSION, city: save.city, sim: save.sim },
    (_key, value: unknown) => {
      for (const name of Object.keys(TYPED_ARRAYS) as TypedArrayName[]) {
        if (value instanceof TYPED_ARRAYS[name]) {
          const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
          const encoded: EncodedArray = { $array: name, base64: bytes.toBase64() };
          return encoded;
        }
      }
      return value;
    },
  );
}

export function decodeSave(text: string): Save {
  const parsed: unknown = JSON.parse(text, (_key, value: unknown) =>
    isEncodedArray(value) ? decodeArray(value) : value,
  );
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Not a save file');
  }
  const record = parsed as Record<string, unknown>;
  if (record['format'] !== SAVE_FORMAT) {
    throw new Error('Not a Neon Transit save file');
  }
  const version = record['version'];
  if (typeof version !== 'number' || version < OLDEST_VERSION || version > SAVE_VERSION) {
    throw new Error(
      `Save version ${String(version)} isn't supported (expected ${String(OLDEST_VERSION)} to ${String(SAVE_VERSION)})`,
    );
  }
  // shortcut: shape is trusted past the version check; add validation when
  // saves come from outside this repo.
  const sim = record['sim'] as SimSnapshot;
  // Each step brings a save up one version, oldest first.
  let upgraded = sim;
  if (version === 3) {
    upgraded = fromVersion3(upgraded);
  }
  if (version === 4) {
    upgraded = fromVersion4(upgraded);
  }
  if (version <= 5) {
    upgraded = withCarFrom(upgraded);
  }
  // Version 3 gets an empty network that already has depots.
  if (version >= 4 && version <= 6) {
    upgraded = withDepots(upgraded);
  }
  if (version <= 7) {
    upgraded = withCrossing(upgraded);
  }
  if (version <= 8) {
    upgraded = withSide(upgraded);
  }
  if (version <= 9) {
    upgraded = withLanes(upgraded);
  }
  if (version <= 10) {
    upgraded = withParking(upgraded);
  }
  if (version <= 11) {
    upgraded = withLooked(upgraded);
  }
  if (version <= 12) {
    upgraded = withEdgeTick(upgraded);
  }
  const saved = record['city'] as City;
  const city = version <= 16 ? withOldPavements(saved) : saved;
  if (version <= 13) {
    upgraded = withDrives(upgraded, city);
  }
  if (version <= 14) {
    upgraded = withDriveway(upgraded);
  }
  // Last: it edits the city, so everything above must already be in the current shape.
  return version <= 15 ? withDepotRoads(city, upgraded) : { city, sim: upgraded };
}

/**
 * Before version 17 every street had the narrow pavement, and its lots were cut to fit: streets
 * keep it (StreetFlag.oldPavement), so they draw and walk as before. Avenues and boulevards have no
 * narrow kind and take their wider pavement, a metre or two over their lots' fronts.
 */
function withOldPavements(city: City): City {
  const flags = Uint8Array.from(city.edges.flags);
  city.edges.kind.forEach((kind, e) => {
    if (kind === StreetKind.street) {
      flags[e] = (flags[e] ?? 0) | StreetFlag.oldPavement;
    }
  });
  return { ...city, edges: { ...city.edges, flags } };
}

/** Adds what G3 added: the bus fields on citizens (nobody's on a bus) and an empty network. */
function fromVersion3(sim: SimSnapshot): SimSnapshot {
  const count = sim.citizens.count;
  const none = (): Int32Array<ArrayBuffer> => {
    const array = new Int32Array(count);
    array.fill(-1);
    return array;
  };
  return {
    ...sim,
    citizens: { ...sim.citizens, stop: none(), line: none(), alight: none(), bus: none() },
    transit: emptyTransit(START_MONEY),
  };
}

/**
 * Version 4 stops served both kerbs and lines could go there and back. Stops
 * take the right kerb; lines lose `loop` and are planned again as round
 * trips when the network loads (their buses start again spread along them).
 */
function fromVersion4(sim: SimSnapshot): SimSnapshot {
  const transit = sim.transit;
  return {
    ...sim,
    transit: {
      ...transit,
      stops: transit.stops.map((s) => ({ ...s, side: 1 as const })),
      lines: transit.lines.map((l) => {
        const { loop: _loop, ...rest } = l as typeof l & { loop?: boolean };
        return rest;
      }),
    },
  };
}

/**
 * Version 6 drives on Road Lab's lanes and keeps the edge a car came off, to
 * draw it through the junction: older saves have none (-1, from the kerb).
 */
function withCarFrom(sim: SimSnapshot): SimSnapshot {
  const from = new Int32Array(sim.citizens.count);
  from.fill(-1);
  return { ...sim, citizens: { ...sim.citizens, from } };
}

/**
 * Versions 4 to 6 had buses on lines and no depots. Buses are all out on
 * their lines, fresh, owned by no depot yet; lines get headway 0, which tells the
 * network on load to give the save a free depot near its first line and set
 * each line's headway from its old bus count (BusNetwork.addFirstDepot).
 */
function withDepots(sim: SimSnapshot): SimSnapshot {
  const transit = sim.transit;
  const old = transit.buses as Partial<Buses> & Pick<Buses, 'count'>;
  const n = old.count;
  const buses = {
    ...old,
    line: old.line ?? new Int32Array(n),
    depot: new Int32Array(n).fill(-1),
    mode: new Uint8Array(n).fill(BusMode.line),
    condition: new Float32Array(n).fill(1),
    boardedToday: new Int32Array(n),
    boarded: new Int32Array(n),
  } as Buses;
  return {
    ...sim,
    transit: {
      ...transit,
      buses,
      depots: [],
      trips: [],
      profile: [...DEFAULT_PROFILE],
      nextDepotId: 0,
      lines: transit.lines.map((l) => ({
        ...l,
        depot: -1,
        headway: 0,
        periods: null,
        nextDispatch: 0,
      })),
      stats: { ...transit.stats, emptySeconds: 0, serviced: 0 },
    },
  };
}

/** Version 8 has walkers stop at crossings: in older saves no one stands at or on one. */
function withCrossing(sim: SimSnapshot): SimSnapshot {
  return {
    ...sim,
    citizens: { ...sim.citizens, crossing: new Int32Array(sim.citizens.count) },
  };
}

/** Version 9 has walkers keep to a pavement: in older saves everyone is on the right. */
function withSide(sim: SimSnapshot): SimSnapshot {
  return {
    ...sim,
    citizens: { ...sim.citizens, side: new Int8Array(sim.citizens.count).fill(1) },
  };
}

/**
 * Version 10 drives in lane queues: older saves have cars standing still with
 * no lane picked yet, so traffic picks one on the first tick. Buses' lane
 * fields start at 0, which traffic reads as not placed yet.
 */
function withLanes(sim: SimSnapshot): SimSnapshot {
  const count = sim.citizens.count;
  return {
    ...sim,
    citizens: {
      ...sim.citizens,
      speed: new Float32Array(count),
      lane: new Int8Array(count).fill(-1),
      laneTo: new Int8Array(count).fill(-1),
      laneShift: new Float32Array(count),
      fromLane: new Int8Array(count),
    },
  };
}

/** Version 11 put parked cars in kerb spaces: nobody has one yet, and the sim spreads `parked` over the spaces. */
function withParking(sim: SimSnapshot): SimSnapshot {
  const count = sim.citizens.count;
  return {
    ...sim,
    citizens: {
      ...sim.citizens,
      flags: Uint16Array.from(sim.citizens.flags),
      space: new Int32Array(count),
      goal: new Float32Array(count),
      park: new Float32Array(count),
      aim: new Int32Array(count),
      // A look each (see SimOutput.agentLook): all 0 made every car on the road the same.
      car: Int32Array.from({ length: count }, (_, c) => Math.imul(c + 1, 0x9e3779b1) & 0x7fffffff),
    },
  };
}

/** Version 12 keeps where each driver last looked for a space: everyone looks again. */
function withLooked(sim: SimSnapshot): SimSnapshot {
  return {
    ...sim,
    citizens: { ...sim.citizens, looked: new Int32Array(sim.citizens.count) },
  };
}

/**
 * Version 15 keeps which driveway each car setting off out of one is in.
 * Left 0 here: Simulation works it out from where the car is, as it used to.
 */
function withDriveway(sim: SimSnapshot): SimSnapshot {
  return {
    ...sim,
    citizens: { ...sim.citizens, driveway: new Int32Array(sim.citizens.count) },
  };
}

/**
 * Version 13 keeps when each driver came onto their street: as if just now.
 * The router's drive time averages start empty (they're optional on SimSnapshot).
 */
function withEdgeTick(sim: SimSnapshot): SimSnapshot {
  return {
    ...sim,
    citizens: { ...sim.citizens, edgeTick: new Int32Array(sim.citizens.count).fill(sim.tick) },
  };
}

/**
 * Version 14 says who can drive. Older saves get it the way a new city
 * does, from the city seed, each citizen and their home's density, so the
 * same save loads the same every time.
 */
function withDrives(sim: SimSnapshot, city: City): SimSnapshot {
  const { count, home } = sim.citizens;
  const flags = Uint8Array.from({ length: count }, (_, c) =>
    drives(city, home[c] ?? 0, c) ? 1 : 0,
  );
  return { ...sim, citizens: { ...sim.citizens, drives: flags } };
}

function isEncodedArray(value: unknown): value is EncodedArray {
  return (
    typeof value === 'object' &&
    value !== null &&
    '$array' in value &&
    typeof value.$array === 'string' &&
    value.$array in TYPED_ARRAYS &&
    'base64' in value &&
    typeof value.base64 === 'string'
  );
}

function decodeArray(encoded: EncodedArray): ArrayBufferView {
  const bytes = Uint8Array.fromBase64(encoded.base64);
  const Type = TYPED_ARRAYS[encoded.$array];
  return new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
}
