import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { City } from '@neon-transit/core';
import { StreetFlag } from '@neon-transit/core';
import type { Ring } from './geometry.ts';
import { signedArea } from './geometry.ts';

/** A face of the street graph: the half-edges round it, street on the outside. */
export interface Face {
  /** Half-edge ids, 2e for edge e from→to and 2e+1 to→from, CCW. */
  readonly halfEdges: number[];
  /** The ring of node positions, CCW, dead-end spikes kept. */
  readonly ring: Ring;
  readonly area: number;
}

/**
 * Faces of the planar street graph with bridges left out: each block is the
 * land enclosed by streets. The unbounded outer face (negative area) is
 * dropped. Dead-end streets inside a block appear twice in its walk.
 */
export function findFaces(nodes: City['nodes'], edges: City['edges']): Face[] {
  const nodeCount = nodes.x.length;
  const edgeCount = edges.from.length;
  const out: number[][] = Array.from({ length: nodeCount }, () => []);
  const tail = (h: number): number => ((h & 1) === 0 ? edges.from[h >> 1] : edges.to[h >> 1]) ?? 0;
  const head = (h: number): number => ((h & 1) === 0 ? edges.to[h >> 1] : edges.from[h >> 1]) ?? 0;
  const usable = (e: number): boolean => ((edges.flags[e] ?? 0) & StreetFlag.bridge) === 0;
  for (let e = 0; e < edgeCount; e++) {
    if (usable(e)) {
      out[edges.from[e] ?? 0]?.push(2 * e);
      out[edges.to[e] ?? 0]?.push(2 * e + 1);
    }
  }
  const angle = (h: number): number => {
    const a = tail(h);
    const b = head(h);
    return PortableMath.atan2(
      (nodes.y[b] ?? 0) - (nodes.y[a] ?? 0),
      (nodes.x[b] ?? 0) - (nodes.x[a] ?? 0),
    );
  };
  const position = new Int32Array(edgeCount * 2);
  for (const list of out) {
    list.sort((p, q) => angle(p) - angle(q));
    list.forEach((h, i) => {
      position[h] = i;
    });
  }
  // The next half-edge round a face: at the head, the one just clockwise
  // of the way back.
  const next = (h: number): number => {
    const list = out[head(h)] ?? [];
    const k = position[h ^ 1] ?? 0;
    return list[(k - 1 + list.length) % list.length] ?? 0;
  };

  const visited = new Uint8Array(edgeCount * 2);
  const faces: Face[] = [];
  for (let e = 0; e < edgeCount; e++) {
    if (!usable(e)) {
      continue;
    }
    for (const start of [2 * e, 2 * e + 1]) {
      if (visited[start] === 1) {
        continue;
      }
      const halfEdges: number[] = [];
      const ring: Ring = [];
      let h = start;
      for (let guard = 0; guard < edgeCount * 2 && visited[h] !== 1; guard++) {
        visited[h] = 1;
        halfEdges.push(h);
        const t = tail(h);
        ring.push(nodes.x[t] ?? 0, nodes.y[t] ?? 0);
        h = next(h);
      }
      const area = signedArea(ring);
      if (area > 1) {
        faces.push({ halfEdges, ring, area });
      }
    }
  }
  return faces;
}

/** The ring with dead-end spikes (a, b, a) folded away, for drawing and tests. */
export function withoutSpikes(ring: Ring): Ring {
  const pts: [number, number][] = [];
  for (let k = 0; k < ring.length; k += 2) {
    pts.push([ring[k] ?? 0, ring[k + 1] ?? 0]);
  }
  const same = (p: [number, number] | undefined, q: [number, number] | undefined): boolean =>
    p !== undefined && p[0] === q?.[0] && p[1] === q[1];
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const nextPt = pts[(i + 1) % pts.length];
      if (same(prev, nextPt) || same(pts[i], nextPt)) {
        // Drop the tip and one copy of the base.
        pts.splice(i, 1);
        pts.splice(i % pts.length, 1);
        changed = true;
        break;
      }
    }
  }
  return pts.flat();
}
