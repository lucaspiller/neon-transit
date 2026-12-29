import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { MeshData, Paint, Vec3 } from '../kit/mesh.ts';
import { rect, roundRect } from '../kit/polygon.ts';
import { bezier, box, cylinder, extrude, lathe, tube } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';

/** Street lamp styles: old-core lantern, a single arm, a double arm. */
export const LAMP_STYLES = ['lantern', 'arm', 'double'] as const;
export type LampStyle = (typeof LAMP_STYLES)[number];

/**
 * A street lamp standing at the origin, its arm reaching toward +y (the
 * road). Old-core lanterns are sodium amber, modern arms mostly cold LED.
 */
/** A lamp's levels: full, medium and low (boxes). Too thin for a lowest. */
export const LAMP_DETAILS = ['full', 'medium', 'low'] as const;
/**
 * Where the city switches: twice the cars' distances, as lamps stand tall and
 * their changes show further off. Picked by eye in the city.
 */
export const LAMP_DETAIL_FROM: readonly number[] = [0, 80, 240];

export function streetLamp(seed: number, only?: LampStyle, far = false): AssetBuild {
  const random = new Random(seed);
  // Picked even when forced, so a seed gives the same lamp either way.
  const picked = random.pick(LAMP_STYLES);
  const style = only ?? picked;
  if (far) {
    return style === 'lantern' ? farLantern(random) : farArmLamp(random, style === 'double');
  }
  return style === 'lantern' ? lantern(random) : armLamp(random, style === 'double');
}

/** A plain box that keeps its underside, for lit faces seen from below. */
function slab(w: number, d: number, h: number, paint: Paint): MeshData {
  return extrude(rect(w, d), h, paint, { bottom: true });
}

/**
 * The lantern as seen from 100 m and more: a square post, a glowing box and
 * its hat, about 30 triangles. Draws the same randomness as `lantern`, so a
 * seed's far lamp has the near one's height and colour.
 */
function farLantern(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const iron: Paint = { color: scale(srgb(0x15181c), random.range(0.8, 1.3)) };
  const height = random.range(3.8, 4.8);
  const lampColor = random.chance(0.75) ? HEX.sodium : HEX.led;
  const glass = light(lampColor, random.range(3, 5));
  const bodyH = random.range(0.6, 0.8);
  b.add('metal', box(0.16, 0.16, height, iron));
  b.add('glow', box(0.36, 0.36, bodyH, { color: glass }), place(0, 0, height));
  b.add('metal', box(0.6, 0.6, 0.2, iron), place(0, 0, height + bodyH));
  return b.build();
}

/**
 * The arm lamp as seen from 100 m and more: a square pole, a straight arm
 * and a box head with a lit underside, about 40 triangles an arm. Draws the
 * same randomness as `armLamp`, so the far lamp matches the near one.
 */
function farArmLamp(random: Random, double: boolean): AssetBuild {
  const b = new AssetBuilder();
  const steel: Paint = { color: scale(srgb(0x22262b), random.range(0.8, 1.4)) };
  const height = random.range(7, 10);
  const reach = random.range(1.6, 2.8);
  const led = random.chance(0.7);
  const lampColor = led ? HEX.led : HEX.sodium;
  // Arms run level out to their heads instead of curving up; the pole goes up to the higher.
  let top = height;
  const out = reach + 0.35;
  for (const dir of double ? [1, -1] : [1]) {
    const z = height + random.range(0.2, 0.6) - 0.05;
    top = Math.max(top, z + 0.08);
    b.add('metal', box(0.08, out, 0.08, steel), place(0, (dir * out) / 2, z));
    const head = place(0, dir * out, z, dir > 0 ? 0 : Math.PI);
    b.add('metal', box(0.36, 0.8, 0.12, steel), head);
    const glow = light(lampColor, random.range(6, 10));
    b.add(
      'glow',
      slab(0.3, 0.66, 0.06, { color: glow }),
      head.clone().multiply(place(0, 0, -0.06)),
    );
  }
  b.add('metal', box(0.18, 0.18, top, steel));
  return b.build();
}

function lantern(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const iron: Paint = { color: scale(srgb(0x15181c), random.range(0.8, 1.3)) };
  const height = random.range(3.8, 4.8);
  // A cast-iron post: flared base, fluted shaft, a collar.
  b.add(
    'metal',
    lathe(
      [
        [0, 0],
        [0.22, 0],
        [0.22, 0.25],
        [0.13, 0.45],
        [0.09, 0.9],
        [0.07, height - 0.3],
        [0.11, height - 0.2],
        [0.11, height],
        [0, height],
      ],
      iron,
      12,
    ),
  );
  // The lantern: a lit glass body under a hat.
  const lampColor = random.chance(0.75) ? HEX.sodium : HEX.led;
  const glass = light(lampColor, random.range(3, 5));
  const bodyH = random.range(0.6, 0.8);
  b.add(
    'glow',
    lathe(
      [
        [0, 0],
        [0.14, 0],
        [0.24, bodyH],
        [0, bodyH],
      ],
      { color: glass },
      6,
    ),
    place(0, 0, height),
  );
  b.add(
    'metal',
    lathe(
      [
        [0, 0],
        [0.32, 0],
        [0.32, 0.05],
        [0.06, 0.35],
        [0.06, 0.45],
        [0, 0.45],
      ],
      iron,
      6,
    ),
    place(0, 0, height + bodyH),
  );
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    b.add(
      'metal',
      tube(
        [
          [Math.cos(a) * 0.14, Math.sin(a) * 0.14, height],
          [Math.cos(a) * 0.245, Math.sin(a) * 0.245, height + bodyH],
        ],
        0.012,
        iron,
        4,
      ),
    );
  }
  b.light({
    position: [0, 0, height + bodyH / 2],
    color: light(lampColor, 1),
    intensity: 250,
    range: 25,
  });
  return b.build();
}

function armLamp(random: Random, double: boolean): AssetBuild {
  const b = new AssetBuilder();
  const steel: Paint = { color: scale(srgb(0x22262b), random.range(0.8, 1.4)) };
  const height = random.range(7, 10);
  const reach = random.range(1.6, 2.8);
  const led = random.chance(0.7);
  const lampColor = led ? HEX.led : HEX.sodium;
  // A tapered pole on a square foot.
  b.add('metal', box(0.4, 0.4, 0.5, steel, 0.04));
  b.add('metal', cylinder(0.11, height - 0.5, steel, 10, 0.065), place(0, 0, 0.5));
  for (const dir of double ? [1, -1] : [1]) {
    const top: Vec3 = [0, 0, height];
    const end: Vec3 = [0, dir * reach, height + random.range(0.2, 0.6)];
    const arm = bezier([0, 0, height - 0.8], [0, 0, height + 0.3], end, 8);
    b.add('metal', tube([[0, 0, height - 1.2], ...arm], 0.05, steel, 6));
    b.add('metal', cylinder(0.065, 0.12, steel, 10), place(top[0], top[1], top[2] - 0.12));
    // The head: a flat lozenge with a lit underside.
    const tilt = place(end[0], end[1] + dir * 0.35, end[2] - 0.05, dir > 0 ? 0 : Math.PI);
    b.add('metal', extrude(roundRect(0.36, 0.8, 0.15, 3), 0.12, steel, { bevel: 0.03 }), tilt);
    const glow = light(lampColor, random.range(6, 10));
    b.add(
      'glow',
      extrude(roundRect(0.28, 0.66, 0.1, 3), 0.01, { color: glow }),
      tilt.clone().multiply(place(0, 0, -0.012)),
    );
    // Glare under the head, so the lamp still shows as a point from above.
    b.add(
      'glow',
      lathe(
        [
          [0, 0],
          [0.16, 0.02],
          [0.2, 0.08],
          [0, 0.1],
        ],
        { color: glow },
        8,
      ),
      tilt.clone().multiply(place(0, 0, -0.1)),
    );
    b.light({
      position: [end[0], end[1] + dir * 0.35, end[2] - 0.3],
      color: light(lampColor, 1),
      intensity: 500,
      range: 35,
    });
  }
  return b.build();
}
