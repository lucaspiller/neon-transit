import { TICKS_PER_SECOND, cityRoadProblems } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { Command, SimOutput, TestMapName } from '@neon-transit/sim';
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
/** Milliseconds the last tick took, sent with each output. */
let tickMs = 0;
/** The city the page has: the one a load or populate replied with, or the last one posted. */
let posted: City | undefined;
/** The city an edit being prepared will make, posted to the page ahead of it. */
let coming: City | undefined;
/**
 * Commands held back, in order, while the first, a city edit (a depot), is prepared in the
 * frames' spare time (see Simulation.prepare), so traffic keeps moving until it lands.
 */
let held: Command[] = [];
let preparing: { prep: Generator<void, void, void>; until: number } | undefined;
/** Milliseconds of each frame an edit is prepared in, and the longest it is held. */
const PREPARE_MS = 8;
const HOLD_MS = 5000;

/** Runs `prep` on for about `budgetMs`, at least a piece; whether it is done. */
function prepareFor(prep: Generator<void, void, void>, budgetMs: number): boolean {
  const until = performance.now() + budgetMs;
  do {
    if (prep.next().done === true) {
      return true;
    }
  } while (performance.now() < until);
  return false;
}

/**
 * Applies the held commands, up to a city edit while the game runs, which is prepared for
 * about `budgetMs` first (all of them at once when `all`); whether any was applied.
 */
function release(budgetMs: number, all = false): boolean {
  const simulation = current();
  let applied = false;
  for (let command = held[0]; command !== undefined; command = held[0]) {
    if (!all && speed > 0 && command.type === 'placeDepot') {
      preparing ??= {
        prep: simulation.prepare(command, (city, shed) => {
          coming = city;
          post({ type: 'coming', city, shed });
        }),
        until: performance.now() + HOLD_MS,
      };
      if (!prepareFor(preparing.prep, budgetMs) && performance.now() < preparing.until) {
        return applied;
      }
    }
    preparing = undefined;
    held.shift();
    simulation.enqueue({ tick: simulation.tick, command });
    simulation.applyDue();
    applied = true;
  }
  return applied;
}

/** Drops the held commands, for a new simulation. */
function dropHeld(): void {
  held = [];
  preparing = undefined;
}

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
  const simulation = current();
  if (simulation.city !== posted) {
    posted = simulation.city;
    // The page has the city already when it was posted as coming.
    post({ type: 'city', city: posted === coming ? 'coming' : posted });
    coming = undefined;
  }
  const output = simulation.output(scratch);
  scratch = output;
  // Copies, so the page owns them and they can be transferred.
  const n = output.agentCount;
  const message: FromWorker = {
    ...output,
    type: 'output',
    tickMs,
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
    message.busBraking.buffer,
    message.busCondition.buffer,
    message.busMode.buffer,
    message.busDepot.buffer,
    message.busTram.buffer,
    message.tramCars.buffer,
    message.tramInShed.buffer,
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
      dropHeld();
      posted = save.city;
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
      sim = new Simulation(
        city,
        undefined,
        map === undefined
          ? { population: message.population }
          : testMapOptions(message.population, map),
      );
      if (map !== undefined) {
        setUpTestMap(sim, map);
      }
      dropHeld();
      posted = city;
      scratch = undefined;
      speed = 0;
      owed = 0;
      return { tick: sim.tick };
    }
    case 'advanceTo': {
      const simulation = current();
      release(0, true);
      simulation.runUntil(message.tick);
      postOutput();
      return simulation.tick;
    }
    case 'save': {
      const simulation = current();
      release(0, true);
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

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'command': {
      // Applied now, so the player sees it at once, paused or not; behind a held edit, after it.
      held.push(message.command);
      if (release(0)) {
        postOutput();
      }
      return;
    }
    case 'setSpeed':
      speed = message.speed;
      owed = 0;
      // Paused, nothing moves: a held edit may as well land now.
      if (speed === 0 && held.length > 0 && release(0, true)) {
        postOutput();
      }
      return;
    case 'load':
    case 'generate':
    case 'populate':
    case 'advanceTo':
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
          // Road Lab's check of the city, which the first depot's is compared with: a quarter of a
          // second in one piece, done now, while the city loads, not as a stall when it's placed.
          cityRoadProblems(current().city);
        }
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        post({ type: 'failed', id: message.id, message: text });
      }
  }
};

/** Whether a held edit landed last frame, so this one outputs. */
let landedBefore = false;

setInterval(() => {
  const now = performance.now();
  const elapsed = (now - last) / 1000;
  last = now;
  if (sim === undefined || speed === 0) {
    return;
  }
  const rate = TICKS_PER_SECOND * speed;
  owed = Math.min(owed + elapsed * rate, Math.max(rate * MAX_CATCH_UP_SECONDS, 1));
  const stepped = owed >= 1;
  while (owed >= 1) {
    const began = performance.now();
    sim.step();
    tickMs = performance.now() - began;
    owed--;
  }
  if (stepped || landedBefore) {
    postOutput();
  }
  // Every frame, stepped or not: a held edit is prepared in the time left. One that lands is
  // output next frame, so applying it and the new city's first output are two tasks, not one.
  landedBefore = held.length > 0 && release(PREPARE_MS);
}, INTERVAL_MS);
