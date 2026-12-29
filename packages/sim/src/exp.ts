/**
 * e to the power x, from additions, multiplications and divisions only.
 *
 * Math.exp is not the same everywhere: Node's V8 and Chromium's can differ in
 * the last bit, and a sim that feeds it into state then drifts between the
 * worker and Node. Basic arithmetic rounds the same in every engine, so this
 * gives the same bits everywhere, to within a couple of units in the last
 * place of the true value.
 */
export function exp(x: number): number {
  if (Number.isNaN(x)) {
    return x;
  }
  if (x > 709.78) {
    return Infinity;
  }
  if (x < -745.2) {
    return 0;
  }
  // x = k·ln 2 + r, |r| ≤ ln 2 / 2, with ln 2 split so k·LN2_HI is exact.
  const k = Math.round(x * LOG2_E);
  const r = x - k * LN2_HI - k * LN2_LO;
  // Taylor series to r^13 / 13!: the next term is under 1e-17 for |r| ≤ 0.35.
  let sum = 1;
  for (let n = 13; n >= 1; n--) {
    sum = 1 + (sum * r) / n;
  }
  // Times 2^k, in two halves so neither factor overflows or goes subnormal.
  const half = Math.trunc(k / 2);
  return sum * powerOfTwo(half) * powerOfTwo(k - half);
}

const LOG2_E = 1.4426950408889634;
/** ln 2 to 32 bits, so k·LN2_HI is exact for any k here, and the rest. */
const LN2_HI = 0.6931471803691238;
const LN2_LO = 1.9082149292705877e-10;

const bits = new Float64Array(1);
const words = new Uint32Array(bits.buffer);
/** Little-endian typed arrays put a double's sign and exponent in word 1. */
const HIGH = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1 ? 1 : 0;

/** 2^k exactly, for k from -1022 to 1023. */
function powerOfTwo(k: number): number {
  words[1 - HIGH] = 0;
  words[HIGH] = (k + 1023) << 20;
  return bits[0] ?? 0;
}
