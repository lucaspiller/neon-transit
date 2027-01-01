import { Random } from './random.ts';

/** Neon a quarter's shop and blade signs share: 3 colours, so a street keeps a look. */
export const QUARTER_NEON: readonly (readonly number[])[] = [
  [0xff2bd6, 0x24e1ff, 0xffa63d],
  [0xff4a1c, 0xffc23d, 0xff2bd6],
  [0x24e1ff, 0xff2bd6, 0x8a5bff],
  [0xffa63d, 0xff4a1c, 0x24e1ff],
  [0xb4ff2b, 0xff2bd6, 0xffc23d],
];

/** The 3 sign colours (hex) of the quarter with this seed (see `quarterNeon`). */
export function neonOfQuarter(quarter: number): readonly number[] {
  return new Random(quarter * 31 + 307).pick(QUARTER_NEON);
}

/** Cool colours, coolest first: cyan, then green, then violet. */
const COOL = [0x24e1ff, 0xb4ff2b, 0x8a5bff];

/** The coolest colour of a quarter's set, or undefined when it has none (an orange and pink quarter). */
export function coolOf(set: readonly number[]): number | undefined {
  return COOL.find((c) => set.includes(c));
}
