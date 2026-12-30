import { layout } from '@neon-transit/roadlab/geometry.ts';
import type { Layout } from '@neon-transit/roadlab/geometry.ts';
import { layoutMemo } from '@neon-transit/roadlab/memo.ts';
import type { Network } from '@neon-transit/roadlab/network.ts';
import { chunkPieces } from './chunks.ts';
import type { ToWorker } from './pool.ts';

// Builds road chunks off the page (see pool.ts). It lays the network out itself, as soon as it
// is sent, so it is ready by the time the page asks for chunks; a chunk's key says whether it came
// out as the page wanted.

let current: { version: number; graph: Network; layout: Layout } | undefined;
const memo = layoutMemo();

addEventListener('message', (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'graph') {
    current = undefined;
    // Laid out the way the page lays out an edit, keeping the rule breaks rather than throwing.
    const built = layout(message.graph, { problems: [], memo });
    current = { version: message.version, graph: message.graph, layout: built };
    return;
  }
  // A cell it can't build goes back without meshes, and the page builds it.
  let chunk: ReturnType<typeof chunkPieces>;
  try {
    if (current?.version === message.version) {
      chunk = chunkPieces(current.graph, current.layout, message.cell);
    }
  } catch {
    chunk = undefined;
  }
  const transfer = chunk?.pieces.flatMap(({ positions, shades }) => [
    positions.buffer,
    shades.buffer,
  ]);
  postMessage(
    { version: message.version, cell: message.cell, ...chunk },
    { transfer: transfer ?? [] },
  );
});
