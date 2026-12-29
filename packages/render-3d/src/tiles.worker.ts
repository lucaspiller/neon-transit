import type { TileJobs } from './buildings.ts';
import { tileJobs } from './buildings.ts';
import type { FromTileWorker, ToTileWorker } from './full-tiles.ts';
import { packedBuffers } from './pack.ts';

/** Builds tiles at full detail for FullTiles: given the city, then a tile at a time. */
interface Scope {
  onmessage: ((event: MessageEvent<ToTileWorker>) => void) | null;
  postMessage(message: FromTileWorker, transfer: Transferable[]): void;
}

const scope = self as unknown as Scope;
let jobs: TileJobs | undefined;

scope.onmessage = ({ data }) => {
  if ('city' in data) {
    jobs = tileJobs(data.city);
    return;
  }
  if (jobs === undefined) {
    throw new Error('Tile worker got a tile before its city');
  }
  const meshes = jobs.buildAt(data.tile, 'full');
  scope.postMessage({ tile: data.tile, meshes }, packedBuffers(meshes.values()));
};
