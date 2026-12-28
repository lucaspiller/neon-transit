import { rotateX, roundel, signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { box, cylinder } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { LINE_COLORS } from './bus.ts';

const AD_COLORS = [0xff2bd6, 0x24e1ff, 0xb4ff2b, 0xffa63d, 0x8a5cff];

/**
 * A bus stop: a shelter with a lit roof, a glass back, an advert panel at
 * one end and a bench, plus a pole with the network's roundel. The kerb runs
 * along y = 0 with the road at +y; the shelter stands behind it.
 */
export function busStop(seed: number): AssetBuild {
  const random = new Random(seed);
  const b = new AssetBuilder();
  const width = random.range(3.6, 6);
  const depth = random.range(1.4, 1.8);
  const height = random.range(2.4, 2.7);
  const metal: Paint = { color: scale(srgb(HEX.metal), random.range(0.9, 1.6)) };
  const glassPaint: Paint = { color: srgb(0x2a3a4a) };
  const y0 = -0.8 - depth / 2;

  // A kerb and a strip of pavement under it all.
  b.add('stone', box(width + 3, 0.3, 0.15, { color: srgb(0x3a3b40) }), place(0, -0.15, 0));
  b.add(
    'roof',
    box(width + 3, depth + 1.2, 0.12, { color: srgb(0x1a1b20) }),
    place(0, -0.3 - (depth + 1.2) / 2, 0),
  );

  // Posts and roof.
  const posts = width > 4.8 ? 3 : 2;
  for (let i = 0; i < posts; i++) {
    const x = -width / 2 + 0.15 + (i * (width - 0.3)) / (posts - 1);
    b.add('metal', box(0.1, 0.1, height, metal), place(x, y0 - depth / 2 + 0.1, 0.12));
  }
  const roofTilt = random.chance(0.5);
  const roofFrame = place(0, y0, 0.12 + height);
  if (roofTilt) {
    roofFrame.multiply(rotateX(-0.06));
  }
  b.add('metal', box(width + 0.3, depth + 0.4, 0.12, metal, 0.03), roofFrame);
  // The roof's underside light: a cold strip the length of the shelter.
  const strip = light(random.pick([HEX.led, HEX.led, 0xb4ff2b, 0x24e1ff]), 4);
  b.add(
    'glow',
    box(width - 0.2, 0.12, 0.03, { color: strip }),
    roofFrame.clone().multiply(place(0, 0.1, -0.03)),
  );
  b.light({ position: [0, y0, height - 0.2], color: light(HEX.led, 1), intensity: 60, range: 10 });

  // Glass back and one glass end.
  b.add(
    'clear',
    box(width - 0.2, 0.03, height - 0.3, glassPaint),
    place(0, y0 - depth / 2 + 0.1, 0.25),
  );
  const endX = random.pick([-1, 1]);
  b.add(
    'clear',
    box(0.03, depth * 0.7, height - 0.3, glassPaint),
    place(endX * (width / 2 - 0.1), y0 - depth * 0.1, 0.25),
  );

  // The advert at the other end: a lit panel, both faces.
  const adColor = light(random.pick(AD_COLORS), random.range(1.5, 2.5));
  const adX = -endX * (width / 2 - 0.1);
  b.add('metal', box(0.18, 1.3, 2.05, metal), place(adX, y0 - depth * 0.05, 0.15));
  b.add(
    'sign',
    box(0.2, 1.15, 1.8, signPaint(adColor, 0.5, random.seed())),
    place(adX, y0 - depth * 0.05, 0.27),
  );

  // Bench.
  b.add(
    'metal',
    box(width * 0.5, 0.45, 0.06, metal),
    place(endX * width * 0.1, y0 - depth / 2 + 0.4, 0.55),
  );
  for (const dx of [-0.4, 0.4]) {
    b.add(
      'metal',
      box(0.06, 0.3, 0.45, metal),
      place(endX * width * 0.1 + dx * width * 0.5, y0 - depth / 2 + 0.4, 0.12),
    );
  }

  // The stop pole by the kerb, with its roundel and a small timetable.
  const poleX = random.pick([-1, 1]) * (width / 2 + random.range(0.6, 1.2));
  b.add('metal', cylinder(0.05, 3, metal, 8), place(poleX, -0.5, 0.12));
  b.include(roundel(light(random.pick(LINE_COLORS), 1), 0.32), place(poleX, -0.5, 2.85));
  b.add('stone', box(0.4, 0.06, 0.6, metal), place(poleX, -0.45, 1.3));
  b.add('glow', box(0.32, 0.02, 0.5, { color: light(HEX.led, 1.2) }), place(poleX, -0.42, 1.35));
  return b.build();
}
