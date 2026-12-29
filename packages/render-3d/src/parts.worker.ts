import type { FromPartWorker, PartDone, PartJobs, ToPartWorker } from './parts.ts';
import { partJobs } from './parts.ts';

/** Builds scene parts for `buildPartsInWorkers`: given the city, then job numbers. */
interface Scope {
  onmessage: ((event: MessageEvent<ToPartWorker>) => void) | null;
  postMessage(message: FromPartWorker, transfer: Transferable[]): void;
}

const scope = self as unknown as Scope;
let jobs: PartJobs | undefined;

scope.onmessage = ({ data }) => {
  if ('city' in data) {
    jobs = partJobs(data.city);
    return;
  }
  if (jobs === undefined) {
    throw new Error('Scene worker got a job before its city');
  }
  const part = jobs.build(data.job);
  scope.postMessage({ job: data.job, part }, buffersOf(part));
};

/** Every typed array's buffer in a part, once each, to hand over rather than copy. */
function buffersOf(part: PartDone): ArrayBuffer[] {
  const views: ArrayBufferView[] = [];
  if (part.kind === 'terrain') {
    for (const { positions, normals, uvs, levels } of part.chunks) {
      views.push(positions, normals, uvs, ...levels);
    }
  } else if (part.kind === 'tile') {
    for (const mesh of part.done.tile?.levels.flatMap((level) => [...level.values()]) ?? []) {
      const { positions, normals, uvs, colors, lots, facade, windows } = mesh;
      views.push(positions, normals, uvs, colors);
      for (const view of [lots, facade, windows]) {
        if (view !== undefined) {
          views.push(view);
        }
      }
    }
  } else {
    for (const { positions, shades } of part.pieces.flatMap((piece) => piece.levels)) {
      views.push(positions, shades);
    }
  }
  const buffers = new Set<ArrayBuffer>();
  for (const view of views) {
    if (view.buffer instanceof ArrayBuffer) {
      buffers.add(view.buffer);
    }
  }
  return [...buffers];
}
