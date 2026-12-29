import type { Detail, MaterialName } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { TILE_SIZE } from './buildings.ts';
import type { PackedMesh } from './pack.ts';

/** What the page tells the tile worker: the city once, then a tile and level at a time. */
export type ToTileWorker =
  { readonly city: City } | { readonly tile: number; readonly detail: Detail };

/** A tile built at one level, from the worker. */
export interface FromTileWorker {
  readonly tile: number;
  readonly detail: Detail;
  readonly meshes: ReadonlyMap<MaterialName, PackedMesh>;
}

/**
 * Builds building tiles at the levels not built with the city (full and
 * medium) on a worker thread, one at a time, as the camera comes near them. One in hand at a time, so a tile the camera has
 * already passed is never started: the next one is picked when this one is
 * done. Builds nothing where there are no workers (Node, tests).
 */
export class LazyTiles {
  private readonly worker?: Worker;
  private readonly cols: number;
  private building = false;
  /** Called with each tile as it is done. */
  onDone: (
    ix: number,
    iy: number,
    detail: Detail,
    meshes: ReadonlyMap<MaterialName, PackedMesh>,
  ) => void = () => undefined;

  constructor(city: City) {
    this.cols = Math.ceil(city.size / TILE_SIZE);
    if (typeof Worker === 'undefined') {
      return;
    }
    this.worker = new Worker(new URL('./tiles.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onerror = (event) => {
      console.error(`Tile worker failed: ${event.message}`);
    };
    this.worker.onmessage = ({ data }: MessageEvent<FromTileWorker>) => {
      this.building = false;
      this.onDone(
        data.tile % this.cols,
        Math.floor(data.tile / this.cols),
        data.detail,
        data.meshes,
      );
    };
    this.worker.postMessage({ city } satisfies ToTileWorker);
  }

  /** Free to take a tile. */
  get idle(): boolean {
    return this.worker !== undefined && !this.building;
  }

  /** Starts building a tile at a level; only when idle. */
  build(ix: number, iy: number, detail: Detail): void {
    if (this.worker === undefined || this.building) {
      return;
    }
    this.building = true;
    this.worker.postMessage({ tile: iy * this.cols + ix, detail } satisfies ToTileWorker);
  }

  dispose(): void {
    this.worker?.terminate();
  }
}
