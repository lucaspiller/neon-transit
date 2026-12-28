/**
 * A binary min-heap of (key, value) pairs in typed arrays. Ties on key go to
 * the smaller value, so the pop order never depends on insertion history:
 * that keeps the simulation deterministic across saves and loads.
 */
export class MinHeap {
  private keys: Float64Array;
  private values: Int32Array;
  private size = 0;

  constructor(capacity = 64) {
    this.keys = new Float64Array(capacity);
    this.values = new Int32Array(capacity);
  }

  get length(): number {
    return this.size;
  }

  clear(): void {
    this.size = 0;
  }

  /** Key of the top entry; Infinity when empty. */
  peekKey(): number {
    return this.size > 0 ? (this.keys[0] ?? Infinity) : Infinity;
  }

  peekValue(): number {
    return this.values[0] ?? -1;
  }

  push(key: number, value: number): void {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
      const values = new Int32Array(this.size * 2);
      values.set(this.values);
      this.values = values;
    }
    let i = this.size++;
    const keys = this.keys;
    const values = this.values;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pk = keys[parent] ?? 0;
      const pv = values[parent] ?? 0;
      if (pk < key || (pk === key && pv <= value)) {
        break;
      }
      keys[i] = pk;
      values[i] = pv;
      i = parent;
    }
    keys[i] = key;
    values[i] = value;
  }

  /** Removes the top entry and returns its value; -1 when empty. */
  pop(): number {
    if (this.size === 0) {
      return -1;
    }
    const keys = this.keys;
    const values = this.values;
    const top = values[0] ?? -1;
    const n = --this.size;
    const key = keys[n] ?? 0;
    const value = values[n] ?? 0;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      if (left >= n) {
        break;
      }
      const right = left + 1;
      let child = left;
      if (right < n) {
        const lk = keys[left] ?? 0;
        const rk = keys[right] ?? 0;
        if (rk < lk || (rk === lk && (values[right] ?? 0) < (values[left] ?? 0))) {
          child = right;
        }
      }
      const ck = keys[child] ?? 0;
      const cv = values[child] ?? 0;
      if (key < ck || (key === ck && value <= cv)) {
        break;
      }
      keys[i] = ck;
      values[i] = cv;
      i = child;
    }
    keys[i] = key;
    values[i] = value;
    return top;
  }
}
