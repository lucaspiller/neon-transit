import { TICKS_PER_SECOND } from '@neon-transit/core';
import type { SimOutput } from '@neon-transit/sim';
import { generateCity } from '@neon-transit/citygen';
import { decodeSave, encodeSave, Simulation } from '@neon-transit/sim';
import type { CallMessage, Calls, FromWorker, ToWorker } from './protocol.ts';

/**
 * Owns the simulation. Steps it at TICKS_PER_SECOND times the speed in real
 * time and posts the output arrays to the page about once per frame.
 */
const INTERVAL_MS = 1000 / 60;
/** At most this much real time is caught up after a stall; the rest is dropped. */
const MAX_CATCH_UP_SECONDS = 0.25;

let sim: Simulation | undefined;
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
    parkedPerEdge: output.parkedPerEdge.slice(),
    edgeLoad: output.edgeLoad.slice(),
    demandOut: output.demandOut.slice(),
    demandIn: output.demandIn.slice(),
  };
  post(message, [
    message.agentX.buffer,
    message.agentY.buffer,
    message.agentKind.buffer,
    message.agentId.buffer,
    message.agentZ.buffer,
    message.agentHeading.buffer,
    message.parkedPerEdge.buffer,
    message.edgeLoad.buffer,
    message.demandOut.buffer,
    message.demandIn.buffer,
  ]);
}

function call(message: CallMessage): Calls[CallMessage['type']]['result'] {
  switch (message.type) {
    case 'load': {
      const save = decodeSave(message.text);
      sim = new Simulation(save.city, save.sim);
      scratch = undefined;
      speed = 0;
      owed = 0;
      postOutput();
      return { city: save.city, tick: sim.tick };
    }
    case 'generate': {
      const started = performance.now();
      const city = generateCity(message.seed);
      const generateMs = performance.now() - started;
      sim = new Simulation(city);
      scratch = undefined;
      speed = 0;
      owed = 0;
      postOutput();
      return { city, tick: sim.tick, generateMs };
    }
    case 'advanceTo': {
      const simulation = current();
      simulation.runUntil(message.tick);
      postOutput();
      return simulation.tick;
    }
    case 'save': {
      const simulation = current();
      return encodeSave({ city: simulation.city, sim: simulation.snapshot() });
    }
    case 'hash':
      return current().hash();
  }
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'command': {
      const simulation = current();
      simulation.enqueue({ tick: simulation.tick, command: message.command });
      return;
    }
    case 'setSpeed':
      speed = message.speed;
      owed = 0;
      return;
    case 'load':
    case 'generate':
    case 'advanceTo':
    case 'save':
    case 'hash':
      try {
        post({ type: 'result', id: message.id, value: call(message) });
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        post({ type: 'failed', id: message.id, message: text });
      }
  }
};

setInterval(() => {
  const now = performance.now();
  const elapsed = (now - last) / 1000;
  last = now;
  if (sim === undefined || speed === 0) {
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
