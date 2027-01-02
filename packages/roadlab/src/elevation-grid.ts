/** Cells along a side of a tile, which is filed the first time a lookup lands in it. */
const TILE = 16;

const NONE = new Int32Array(0);

/**
 * The height field's pieces by cell, each cell's in piece order. Pieces are sorted into tiles of
 * TILE by TILE cells up front; a tile's cells are filed (counted, then filled) the first time
 * it's looked in, so a field only ever asked about near one spot files only the tiles there.
 */
export class PieceGrid {
  /** After find: the cell's pieces are pieces[from] to pieces[to - 1]. */
  pieces: Int32Array = NONE;
  from = 0;
  to = 0;
  private readonly spans: readonly number[];
  private readonly x0: number = 0;
  private readonly y0: number = 0;
  private readonly cols: number = 0;
  private readonly rows: number = 0;
  /** Per tile: the pieces that reach it, in order, until it's filed. */
  private readonly waiting: (number[] | undefined)[] = [];
  /** Per tile, once filed: where each cell's pieces start (TILE × TILE + 1), and the pieces. */
  private readonly starts: (Int32Array | undefined)[] = [];
  private readonly filed: (Int32Array | undefined)[] = [];

  /** `spans`: each piece's cells, x0, x1, y0, y1. */
  constructor(spans: readonly number[]) {
    this.spans = spans;
    if (spans.length === 0) {
      return;
    }
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let k = 0; k < spans.length; k += 4) {
      x0 = Math.min(x0, spans[k] ?? 0);
      x1 = Math.max(x1, spans[k + 1] ?? 0);
      y0 = Math.min(y0, spans[k + 2] ?? 0);
      y1 = Math.max(y1, spans[k + 3] ?? 0);
    }
    this.x0 = x0;
    this.y0 = y0;
    this.cols = Math.floor((x1 - x0) / TILE) + 1;
    this.rows = Math.floor((y1 - y0) / TILE) + 1;
    for (let k = 0; k < spans.length; k += 4) {
      const tx0 = Math.floor(((spans[k] ?? 0) - x0) / TILE);
      const tx1 = Math.floor(((spans[k + 1] ?? 0) - x0) / TILE);
      const ty0 = Math.floor(((spans[k + 2] ?? 0) - y0) / TILE);
      const ty1 = Math.floor(((spans[k + 3] ?? 0) - y0) / TILE);
      for (let ty = ty0; ty <= ty1; ty++) {
        for (let tx = tx0; tx <= tx1; tx++) {
          const t = ty * this.cols + tx;
          const list = this.waiting[t];
          if (list === undefined) {
            this.waiting[t] = [k / 4];
          } else {
            list.push(k / 4);
          }
        }
      }
    }
  }

  /** Points from, to and pieces at cell (cx, cy)'s pieces. */
  find(cx: number, cy: number): void {
    const gx = cx - this.x0;
    const gy = cy - this.y0;
    const tx = Math.floor(gx / TILE);
    const ty = Math.floor(gy / TILE);
    if (gx < 0 || gy < 0 || tx >= this.cols || ty >= this.rows) {
      this.from = this.to = 0;
      return;
    }
    const t = ty * this.cols + tx;
    let start = this.starts[t];
    if (start === undefined) {
      start = this.file(t, tx * TILE + this.x0, ty * TILE + this.y0);
    }
    const c = (gy - ty * TILE) * TILE + gx - tx * TILE;
    this.pieces = this.filed[t] ?? NONE;
    this.from = start[c] ?? 0;
    this.to = start[c + 1] ?? 0;
  }

  /** Files tile t, whose first cell is (left, bottom). */
  private file(t: number, left: number, bottom: number): Int32Array {
    const list = this.waiting[t] ?? [];
    this.waiting[t] = undefined;
    const start = new Int32Array(TILE * TILE + 1);
    const spans = this.spans;
    const each = (visit: (c: number, piece: number) => void): void => {
      for (const piece of list) {
        const k = piece * 4;
        const a = Math.max(left, spans[k] ?? 0);
        const b = Math.min(left + TILE - 1, spans[k + 1] ?? 0);
        const c = Math.max(bottom, spans[k + 2] ?? 0);
        const d = Math.min(bottom + TILE - 1, spans[k + 3] ?? 0);
        for (let y = c; y <= d; y++) {
          for (let x = a; x <= b; x++) visit((y - bottom) * TILE + x - left, piece);
        }
      }
    };
    each((c) => {
      start[c + 1] = (start[c + 1] ?? 0) + 1;
    });
    for (let c = 0; c < TILE * TILE; c++) start[c + 1] = (start[c + 1] ?? 0) + (start[c] ?? 0);
    const pieces = new Int32Array(start[TILE * TILE] ?? 0);
    const fill = start.slice(0, TILE * TILE);
    each((c, piece) => {
      const at = fill[c] ?? 0;
      pieces[at] = piece;
      fill[c] = at + 1;
    });
    this.starts[t] = start;
    this.filed[t] = pieces;
    return start;
  }
}
