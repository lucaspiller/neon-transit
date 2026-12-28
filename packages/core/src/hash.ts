/**
 * FNV-1a, 32 bit. Used for state hashes in determinism checks, not for
 * security. Typed arrays are hashed by their bytes, so the hash is exact.
 */
export class Hasher {
  private h = 0x811c9dc5;

  bytes(view: ArrayBufferView): this {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    let h = this.h;
    for (const byte of bytes) {
      h ^= byte;
      h = Math.imul(h, 0x01000193);
    }
    this.h = h;
    return this;
  }

  number(value: number): this {
    return this.bytes(new Float64Array([value]));
  }

  digest(): string {
    return (this.h >>> 0).toString(16).padStart(8, '0');
  }
}
