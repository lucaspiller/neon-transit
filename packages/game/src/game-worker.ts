import './style.css';
import type { CallName, Calls, ToWorker } from './protocol.ts';
import { state } from './game-state.ts';

export const worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });

export const waiting = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (e: Error) => void;
    /** Told how far a long call is: ticks done of from..to. */
    progress?: (from: number, to: number, tick: number) => void;
  }
>();

export async function call<K extends CallName>(
  type: K,
  args: Calls[K]['args'],
  progress?: (from: number, to: number, tick: number) => void,
): Promise<Calls[K]['result']> {
  const id = state.nextId++;
  const message = { ...args, type, id } as ToWorker;
  return new Promise((resolve, reject) => {
    // The worker replies with the result type for this call name.
    waiting.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
      ...(progress === undefined ? {} : { progress }),
    });
    worker.postMessage(message);
  });
}

export function send(message: ToWorker): void {
  worker.postMessage(message);
}
