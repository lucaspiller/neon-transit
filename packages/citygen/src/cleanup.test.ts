import { StreetFlag, StreetKind } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { cleanupGraph } from './cleanup.ts';
import { createFields } from './fields.ts';
import { Graph } from './graph.ts';

const SIZE = 200;
const flat = createFields(new Float32Array(9).fill(10), 3, SIZE);

/** A street running north along x, every 30 m; returns its node ids. */
function northward(g: Graph, x: number): number[] {
  const nodes = [10, 40, 70, 100, 130, 160, 190].map((y) => g.addNode(x, y));
  for (let i = 1; i < nodes.length; i++) {
    g.addEdge(nodes[i - 1] ?? 0, nodes[i] ?? 0, StreetKind.street);
  }
  return nodes;
}

function bridges(g: Graph): number {
  let count = 0;
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] === true && ((g.flags[e] ?? 0) & StreetFlag.bridge) !== 0) {
      count++;
    }
  }
  return count;
}

describe('cleanupGraph', () => {
  test('a bridge into the streets on the far bank stays', () => {
    const g = new Graph(SIZE);
    const west = northward(g, 20);
    const east = northward(g, 120);
    g.addEdge(west[3] ?? 0, east[3] ?? 0, StreetKind.avenue, StreetFlag.bridge);
    cleanupGraph(g, flat);
    expect(bridges(g)).toBe(1);
  });

  test('a bridge to a stub on the far bank goes, with the stub', () => {
    const g = new Graph(SIZE);
    const west = northward(g, 20);
    const landing = g.addNode(120, 100);
    const stub = g.addNode(150, 100);
    g.addEdge(west[3] ?? 0, landing, StreetKind.avenue, StreetFlag.bridge);
    g.addEdge(landing, stub, StreetKind.avenue);
    cleanupGraph(g, flat);
    expect(bridges(g)).toBe(0);
    expect(g.degree(landing) + g.degree(stub)).toBe(0);
    expect(g.degree(west[3] ?? 0)).toBe(2);
  });
});
