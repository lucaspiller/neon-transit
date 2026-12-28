import type { City } from '@neon-transit/core';

/** Street adjacency and edge lengths, derived from the city on load. */
export class StreetGraph {
  private readonly city: City;
  private readonly lengths: Float64Array;
  private readonly adjacency: readonly (readonly number[])[];

  constructor(city: City) {
    this.city = city;
    const { from, to } = city.edges;
    const { x, y, z } = city.nodes;
    this.lengths = new Float64Array(from.length);
    const adjacency: number[][] = Array.from({ length: x.length }, () => []);
    for (let e = 0; e < from.length; e++) {
      const a = from[e] ?? 0;
      const b = to[e] ?? 0;
      const dx = (x[b] ?? 0) - (x[a] ?? 0);
      const dy = (y[b] ?? 0) - (y[a] ?? 0);
      const dz = (z[b] ?? 0) - (z[a] ?? 0);
      this.lengths[e] = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz), 1);
      adjacency[a]?.push(e);
      adjacency[b]?.push(e);
    }
    this.adjacency = adjacency;
  }

  from(edge: number): number {
    return this.city.edges.from[edge] ?? 0;
  }

  to(edge: number): number {
    return this.city.edges.to[edge] ?? 0;
  }

  length(edge: number): number {
    return this.lengths[edge] ?? 1;
  }

  edgesAt(node: number): readonly number[] {
    return this.adjacency[node] ?? [];
  }

  /** The nearest node that has at least one street. */
  nearestNode(px: number, py: number): number {
    const { x, y } = this.city.nodes;
    let best = 0;
    let bestDistance = Infinity;
    for (let n = 0; n < x.length; n++) {
      if (this.edgesAt(n).length === 0) {
        continue;
      }
      const d = ((x[n] ?? 0) - px) ** 2 + ((y[n] ?? 0) - py) ** 2;
      if (d < bestDistance) {
        bestDistance = d;
        best = n;
      }
    }
    return best;
  }
}
