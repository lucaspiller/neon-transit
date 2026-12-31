import { TICKS_PER_SECOND } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { SimOutput, TestMapName } from '@neon-transit/sim';
import { generateCity } from '@neon-transit/citygen';
import {
  decodeSave,
  encodeSave,
  isTestMap,
  Simulation,
  TEST_MAPS,
  setUpTestMap,
  testMapOptions,
} from '@neon-transit/sim';
import { FLEET_KEYS } from './fleet.ts';
import type { CallMessage, Calls, FromWorker, ToWorker } from './protocol.ts';

/**
 * Owns the simulation. Steps it at TICKS_PER_SECOND times the speed in real
 * time and posts the output arrays to the page about once per frame.
 */
const INTERVAL_MS = 1000 / 60;
/** At most this much real time is caught up after a stall; the rest is dropped. */
const MAX_CATCH_UP_SECONDS = 0.25;

let sim: Simulation | undefined;
/** The city `generate` made, waiting for `populate`. */
let generated: { city: City; map: TestMapName | undefined } | undefined;
let speed = 0;
let owed = 0;
let last = performance.now();
let scratch: SimOutput | undefined;

function post(message: FromWorker, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

function current(): Simulation {
  if (sim === undefined) {
    throw new Error('No save loaded');
  }
  return sim;
}

function postOutput(): void {
  const output = current().output(scratch);
  scratch = output;
  // Copies, so the page owns them and they can be transferred.
  const n = output.agentCount;
  const message: FromWorker = {
    ...output,
    type: 'output',
    agentX: output.agentX.slice(0, n),
    agentY: output.agentY.slice(0, n),
    agentKind: output.agentKind.slice(0, n),
    agentId: output.agentId.slice(0, n),
    agentZ: output.agentZ.slice(0, n),
    agentHeading: output.agentHeading.slice(0, n),
    agentSignal: output.agentSignal.slice(0, n),
    agentLook: output.agentLook.slice(0, n),
    parkedPerEdge: output.parkedPerEdge.slice(),
    edgeLoad: output.edgeLoad.slice(),
    demandOut: output.demandOut.slice(),
    demandIn: output.demandIn.slice(),
    coverage: output.coverage.slice(),
    // Reused between outputs; the bus arrays are new each time.
    stopWaiting: output.stopWaiting.slice(),
  };
  post(message, [
    message.agentX.buffer,
    message.agentY.buffer,
    message.agentKind.buffer,
    message.agentId.buffer,
    message.agentZ.buffer,
    message.agentHeading.buffer,
    message.agentSignal.buffer,
    message.agentLook.buffer,
    message.parkedPerEdge.buffer,
    message.edgeLoad.buffer,
    message.demandOut.buffer,
    message.demandIn.buffer,
    message.coverage.buffer,
    message.stopWaiting.buffer,
    message.busId.buffer,
    message.busX.buffer,
    message.busY.buffer,
    message.busZ.buffer,
    message.busHeading.buffer,
    message.busLine.buffer,
    message.busLoad.buffer,
    message.busCapacity.buffer,
    message.busDwelling.buffer,
    message.busCondition.buffer,
    message.busMode.buffer,
    message.busDepot.buffer,
    message.busTram.buffer,
    message.tramCars.buffer,
    message.stopGaveUp.buffer,
    ...FLEET_KEYS.map((key) => message[key].buffer),
  ]);
  // The bus arrays in scratch are now detached; output() never reuses them.
}

function call(message: CallMessage): Calls[CallMessage['type']]['result'] {
  switch (message.type) {
    case 'load': {
      const save = decodeSave(message.text);
      sim = new Simulation(save.city, save.sim);
      scratch = undefined;
      speed = 0;
      owed = 0;
      return { city: save.city, tick: sim.tick };
    }
    case 'generate': {
      const started = performance.now();
      const map = message.map;
      if (map !== undefined && !isTestMap(map)) {
        throw new Error(`map=${map} must be one of ${Object.keys(TEST_MAPS).join(', ')}`);
      }
      const city = map === undefined ? generateCity(message.seed) : TEST_MAPS[map]();
      generated = { city, map };
      return { city, generateMs: performance.now() - started };
    }
    case 'populate': {
      if (generated === undefined) {
        throw new Error('populate needs a generated city first');
      }
      const { city, map } = generated;
      generated = undefined;
      sim = new Simulation(city, undefined, {
        ...(map === undefined
          ? { population: message.population }
          : testMapOptions(message.population, map)),
        startTick: message.startTick,
      });
      if (map !== undefined) {
        setUpTestMap(sim, map);
      }
      scratch = undefined;
      speed = 0;
      owed = 0;
      return { tick: sim.tick };
    }
    case 'advanceTo':
      throw new Error('advanceTo runs in slices (see advance)');
    case 'save': {
      const simulation = current();
      return encodeSave({ city: simulation.city, sim: simulation.snapshot() });
    }
    case 'hash':
      return current().hash();
    case 'riders':
      return current().ridersOn(message.bus);
    case 'citizen':
      return current().citizenDetail(message.citizen) ?? null;
    case 'building':
      return current().buildingDetail(message.lot) ?? null;
  }
}

/** Real time one slice of a long advance runs for before the worker looks up. */
const SLICE_MS = 50;
/** An advance that runs this long starts reporting progress. */
const PROGRESS_AFTER_MS = 1000;
/** Messages that came in during an advance, handled in order after it. */
let advancing: MessageEvent<ToWorker>[] | undefined;

/** Steps up to `message.tick` a slice at a time, so `progress` gets out and nothing waits blind. */
async function advance(message: Extract<CallMessage, { type: 'advanceTo' }>): Promise<void> {
  const simulation = current();
  const from = simulation.tick;
  const began = performance.now();
  advancing = [];
  try {
    while (simulation.tick < message.tick) {
      const sliceEnd = performance.now() + SLICE_MS;
      while (simulation.tick < message.tick && performance.now() < sliceEnd) {
        // Not each tick: the clock is slow beside a tick on a small map.
        simulation.runUntil(Math.min(message.tick, simulation.tick + 20));
      }
      if (simulation.tick < message.tick) {
        if (performance.now() - began > PROGRESS_AFTER_MS) {
          post({ type: 'progress', id: message.id, from, to: message.tick, tick: simulation.tick });
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    postOutput();
    post({ type: 'result', id: message.id, value: simulation.tick });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    post({ type: 'failed', id: message.id, message: text });
  }
  const later = advancing;
  advancing = undefined;
  for (const event of later) {
    handle(event);
  }
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  if (advancing !== undefined) {
    advancing.push(event);
    return;
  }
  handle(event);
};

function handle(event: MessageEvent<ToWorker>): void {
  const message = event.data;
  switch (message.type) {
    case 'command': {
      const simulation = current();
      simulation.enqueue({ tick: simulation.tick, command: message.command });
      // Applied now, so the player sees it at once, paused or not.
      simulation.applyDue();
      postOutput();
      return;
    }
    case 'setSpeed':
      speed = message.speed;
      owed = 0;
      return;
    case 'load':
    case 'generate':
    case 'populate':
    case 'save':
    case 'hash':
    case 'riders':
    case 'citizen':
    case 'building':
      try {
        post({ type: 'result', id: message.id, value: call(message) });
        // The first output of a new simulation comes after its city, so the
        // page builds the city while it is made: on a busy save it builds
        // every walker's way to their door, which takes a good part of a second.
        if (message.type === 'load' || message.type === 'populate') {
          postOutput();
        }
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        post({ type: 'failed', id: message.id, message: text });
      }
      return;
    case 'advanceTo':
      void advance(message);
  }
}

setInterval(() => {
  const now = performance.now();
  const elapsed = (now - last) / 1000;
  last = now;
  if (sim === undefined || speed === 0 || advancing !== undefined) {
    return;
  }
  const rate = TICKS_PER_SECOND * speed;
  owed = Math.min(owed + elapsed * rate, Math.max(rate * MAX_CATCH_UP_SECONDS, 1));
  if (owed < 1) {
    return;
  }
  while (owed >= 1) {
    sim.step();
    owed--;
  }
  postOutput();
}, INTERVAL_MS);
