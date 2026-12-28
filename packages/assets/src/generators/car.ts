import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { box } from '../kit/shapes.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';

/** Car paint: mostly dark and dull, the odd colour. */
const BODY_HEX = [0x1a1c20, 0x23262b, 0x2e3035, 0x14161a, 0x3a2422, 0x1e2a3a, 0x3a3a3e];

/** Headlights: a cool white, a little dimmer than a window. */
const HEADLIGHT = 0xdfeaff;
const TAILLIGHT = 0xff2a1c;

/**
 * A small city car, facing +x, centred on the origin at road level. It's
 * drawn thousands of times, so it's a few boxes (about 100 triangles): a
 * dark body, a cabin with dark glass, and the lights that make it read from
 * above at night, white in front and red behind.
 */
export function car(seed: number): AssetBuild {
  const random = new Random(seed);
  const b = new AssetBuilder();
  const length = random.range(3.9, 4.6);
  const width = random.range(1.7, 1.85);
  const body: Paint = {
    color: scale(srgb(random.pick(BODY_HEX)), random.range(0.8, 1.2)),
  };
  const glass: Paint = { color: srgb(0x06080d) };
  const sill = 0.25;
  const bodyH = 0.6;
  const cabinH = random.range(0.5, 0.65);
  const cabinL = length * random.range(0.5, 0.6);

  b.add('paint', box(length, width, bodyH, body, 0.06), place(0, 0, sill));
  b.add(
    'glass',
    box(cabinL, width - 0.16, cabinH, glass, 0.08),
    place(-length * 0.06, 0, sill + bodyH),
  );
  b.add(
    'paint',
    box(cabinL * 0.9, width - 0.2, 0.05, body),
    place(-length * 0.06, 0, sill + bodyH + cabinH),
  );
  // Wheels: dark blocks just showing under the sills.
  for (const x of [-length * 0.32, length * 0.32]) {
    for (const y of [-width / 2 + 0.2, width / 2 - 0.2]) {
      b.add('rubber', box(0.6, 0.25, 0.5, { color: srgb(0x0b0b0d) }), place(x, y, 0));
    }
  }
  const head = light(HEADLIGHT, random.range(2.5, 3.5));
  const tail = light(TAILLIGHT, random.range(2, 3));
  for (const y of [-width / 2 + 0.3, width / 2 - 0.3]) {
    b.add('glow', box(0.04, 0.35, 0.12, { color: head }), place(length / 2, y, sill + 0.35));
    b.add('glow', box(0.04, 0.3, 0.12, { color: tail }), place(-length / 2, y, sill + 0.4));
  }
  return b.build();
}
