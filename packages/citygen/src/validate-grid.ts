import type { City } from '@neon-transit/core';
import { GRID_CELL } from './validate.ts';

/** Uniform grid over the city square; items outside are clamped to the border cells. */
export class Grid {
  private readonly side: number;
  private readonly cell: number;
  private readonly cells: number[][];
  private readonly stamp: Int32Array;
  private queryId = 0;

  constructor(size: number, items: number) {
    this.side = Math.max(1, Math.ceil(size / GRID_CELL));
    this.cell = size / this.side;
    this.cells = Array.from({ length: this.side * this.side }, () => []);
    this.stamp = new Int32Array(items);
  }

  insert(id: number, minX: number, minY: number, maxX: number, maxY: number): void {
    this.forCells(minX, minY, maxX, maxY, (cell) => cell.push(id));
  }

  /** Visits each item whose cells meet the box once. */
  query(minX: number, minY: number, maxX: number, maxY: number, visit: (id: number) => void): void {
    const id = ++this.queryId;
    this.forCells(minX, minY, maxX, maxY, (cell) => {
      for (const item of cell) {
        if (this.stamp[item] !== id) {
          this.stamp[item] = id;
          visit(item);
        }
      }
    });
  }

  private forCells(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    use: (cell: number[]) => void,
  ): void {
    const clamp = (v: number): number =>
      Math.min(this.side - 1, Math.max(0, Math.floor(v / this.cell)));
    for (let j = clamp(minY); j <= clamp(maxY); j++) {
      for (let i = clamp(minX); i <= clamp(maxX); i++) {
        const cell = this.cells[j * this.side + i];
        if (cell !== undefined) {
          use(cell);
        }
      }
    }
  }
}

/** Street edges as segments in a grid. */
export class EdgeGrid {
  readonly grid: Grid;
  private readonly coords: Float64Array;

  constructor(city: City) {
    const { from, to } = city.edges;
    const { x, y } = city.nodes;
    this.grid = new Grid(city.size, from.length);
    this.coords = new Float64Array(from.length * 4);
    for (let e = 0; e < from.length; e++) {
      const ax = x[from[e] ?? 0] ?? 0;
      const ay = y[from[e] ?? 0] ?? 0;
      const bx = x[to[e] ?? 0] ?? 0;
      const by = y[to[e] ?? 0] ?? 0;
      this.coords.set([ax, ay, bx, by], e * 4);
      this.grid.insert(e, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by));
    }
  }

  segment(e: number): [number, number, number, number] {
    const c = this.coords;
    return [c[e * 4] ?? 0, c[e * 4 + 1] ?? 0, c[e * 4 + 2] ?? 0, c[e * 4 + 3] ?? 0];
  }
}
