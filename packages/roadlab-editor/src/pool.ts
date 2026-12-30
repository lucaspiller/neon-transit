import type { Point } from '@neon-transit/roadlab/math.ts';
import type { Network } from '@neon-transit/roadlab/network.ts';
import type { RoadPiece } from '@neon-transit/roadlab/roads3d.ts';
import { cellCentre } from './chunks.ts';
import type { ChunkSource } from './chunks.ts';

// Road chunks built by a few workers (chunk-worker.ts), so a big city fills in without holding up
// the page. Each worker is sent every network as it comes and is handed one cell at a time, the
// waiting cell nearest the camera, so the view fills in from the middle out and follows a pan.

export type ToWorker =
  | { type: 'graph'; version: number; graph: Network }
  | { type: 'build'; version: number; cell: string };
export interface FromWorker {
  version: number;
  cell: string;
  key?: string;
  pieces?: RoadPiece[];
}

export class ChunkPool implements ChunkSource {
  // Each worker and the cell it is building, if any.
  private readonly workers: { worker: Worker; cell?: string; dead?: boolean }[] = [];
  private graph: Network | undefined;
  private version = 0;
  private waiting: string[] = [];
  private done: (cell: string, built?: { key: string; pieces: RoadPiece[] }) => void = () =>
    undefined;
  private readonly focus: () => Point;

  constructor(size: number, focus: () => Point) {
    this.focus = focus;
    for (let i = 0; i < size; i++) {
      const worker = new Worker(new URL('./chunk-worker.ts', import.meta.url), { type: 'module' });
      const slot: (typeof this.workers)[number] = { worker };
      worker.addEventListener('message', (event: MessageEvent<FromWorker>) => {
        delete slot.cell;
        const { version, cell, key, pieces } = event.data;
        if (version === this.version) {
          this.done(cell, key === undefined || pieces === undefined ? undefined : { key, pieces });
        }
        this.pump();
      });
      // A worker that breaks is dropped, and the cell it had is handed back unbuilt.
      worker.addEventListener('error', () => {
        slot.dead = true;
        const cell = slot.cell;
        delete slot.cell;
        if (cell !== undefined) this.done(cell);
        this.pump();
      });
      this.workers.push(slot);
    }
  }

  // Sends a network ahead, so the workers lay it out while the page does.
  prepare(g: Network): void {
    if (this.graph === g) return;
    this.graph = g;
    this.version++;
    const message: ToWorker = { type: 'graph', version: this.version, graph: g };
    for (const { worker } of this.workers) worker.postMessage(message);
  }

  request(
    g: Network,
    cells: readonly string[],
    done: (cell: string, built?: { key: string; pieces: RoadPiece[] }) => void,
  ): void {
    this.prepare(g);
    this.waiting = [...cells];
    this.done = done;
    this.pump();
  }

  // Hands each idle worker the waiting cell nearest the camera. With no worker left, the cells
  // go back unbuilt.
  private pump(): void {
    if (this.workers.every(({ dead }) => dead === true)) {
      for (const cell of this.waiting.splice(0)) this.done(cell);
      return;
    }
    for (const slot of this.workers) {
      if (slot.dead === true || slot.cell !== undefined || this.waiting.length === 0) continue;
      const { x, y } = this.focus();
      let best = 0;
      let least = Infinity;
      for (const [i, cell] of this.waiting.entries()) {
        const c = cellCentre(cell);
        const d = (c.x - x) ** 2 + (c.y - y) ** 2;
        if (d < least) [best, least] = [i, d];
      }
      const [cell] = this.waiting.splice(best, 1);
      if (cell === undefined) continue;
      slot.cell = cell;
      const message: ToWorker = { type: 'build', version: this.version, cell };
      slot.worker.postMessage(message);
    }
  }
}
