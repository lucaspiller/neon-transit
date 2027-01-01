import { place } from '../kit/build.ts';
import { MeshData } from '../kit/mesh.ts';
import { box } from '../kit/shapes.ts';
import { light } from '../palette.ts';

/** Amber, as a car's indicators. */
export const HAZARD = 0xffa020;
/** Lit share when off: the lens shows, dimly. The renderer lights them up as they blink. */
export const HAZARD_OFF = 0.15;

/**
 * A bus's or tram's hazard lights, apart from its model so the renderer can
 * blink them while it stands at a stop: a lamp each side inboard of the head
 * or tail lights at each end it has (`ends`: 1 front, -1 back), and one each side
 * on the flank near that end. `face`: x of the end faces, `width`, `clearance`
 * the body's bottom.
 */
export function hazardLamps(
  face: number,
  width: number,
  clearance: number,
  ends: readonly (1 | -1)[],
): MeshData {
  const out = new MeshData();
  const paint = { color: light(HAZARD, HAZARD_OFF) };
  for (const end of ends) {
    for (const side of [-1, 1]) {
      out.append(
        box(0.05, 0.3, 0.18, paint),
        place(end * (face + 0.015), side * (width / 2 - 0.72), clearance + 0.45),
      );
      out.append(
        box(0.4, 0.05, 0.15, paint),
        place(end * (face - 0.8), side * (width / 2 + 0.015), clearance + 0.6),
      );
    }
  }
  return out;
}
