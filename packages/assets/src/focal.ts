/**
 * Focal signs: the one landmark a block may have (see signage.ts), drawn in
 * the local frame of the wall they hang on: x along it, y out from it, z up.
 * Each is small in triangles; the lit forms keep their light at every level
 * of detail, and the letters and bulbs come and go with `shows`.
 */
import type { Vec3 } from './kit/mesh.ts';
import type { Paint } from './kit/mesh.ts';
import { AssetBuilder, place } from './kit/build.ts';
import type { AssetBuild } from './kit/build.ts';
import { box } from './kit/shapes.ts';
import { DETAILS, detailLevel, shows, showsGlow, showsLine } from './kit/detail.ts';
import { brandFor } from './brand-data.ts';
import { logoMark, onWall, wordmark, wordmarkWidth } from './brands.ts';
import { light, scale } from './palette.ts';
import { Random } from './random.ts';
import { METAL, faceLight, poster, signPaint } from './components.ts';
import type { FocalSign } from './signage.ts';
import { coolOf } from './quarter-neon.ts';

/** Brightest any lit part of a focal sign gets, per channel. */
const CAP = 6;

/** `color` scaled down, if need be, so no channel passes `max`; hue kept. */
function capped(color: Vec3, max: number = CAP): Vec3 {
  const top = Math.max(color[0], color[1], color[2]);
  return top > max ? scale(color, max / top) : color;
}

/**
 * The colour of a building's focal sign from its quarter's 3: the pharmacy
 * and the hotel take the coolest (cyan, green or violet), so they stand out
 * from the warm shops; the others take one by the seed. Never a fourth colour.
 */
export function focalColor(neon: readonly number[], focal: FocalSign, seed: number): Vec3 {
  const cool = coolOf(neon);
  const pick =
    (focal === 'pharmacy' || focal === 'hotel') && cool !== undefined
      ? cool
      : (neon[Math.abs(seed) % neon.length] ?? 0xffffff);
  return light(pick, 1);
}

/**
 * A pharmacy's cross, standing out from the wall on two brackets and lit on
 * both faces, its centre at the origin. Arms 2.6 m and bright: it reads from
 * 200 m, and stays lit (as a cross of two bars) down to the coarsest level.
 */
export function pharmacyCross(color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const arm = 2.6;
  const thick = 0.85;
  const depth = 0.2;
  const out = 0.35;
  const strength = 5.5;
  const face: Paint = { color: capped(scale(color, strength)) };
  // Centred at y = out + arm / 2, z = 0.
  const y = out + arm / 2;
  if (showsLine(0.08)) {
    for (const z of [-0.3, 0.3]) {
      b.add('metal', box(0.08, out + 0.05, 0.08, METAL), place(0, (out + 0.05) / 2, z));
    }
  }
  if (showsGlow(arm, thick)) {
    b.add('glow', box(depth, arm, thick, face), place(0, y, -thick / 2));
    b.add('glow', box(depth, thick, arm, face), place(0, y, -arm / 2));
  }
  for (const side of [1, -1]) {
    b.light(faceLight([side * 0.12, y, 0], [side, 0, 0], arm, arm, color, strength, 0.3));
  }
  return b.build();
}

/**
 * Hotel letters standing on a roof edge: `count` blocky glyphs (the sign
 * material's strokes), each its own box, on a lit rail. The origin is the
 * middle of the rail at its foot; the letters face +y.
 */
export function hotelLetters(random: Random, width: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const count = Math.max(4, Math.min(5, Math.floor(width / 2.4)));
  // Tall enough to read as a word at 200 m.
  const h = 2.8;
  const w = 1.75;
  const pitch = 2.2;
  const span = count * pitch;
  const strength = 4.6;
  const seed = random.seed();
  // The rail: a dark bar with a strip of the colour along its foot, seen at every level.
  if (showsLine(0.12)) {
    b.add('metal', box(span, 0.12, 0.12, METAL), place(0, 0, 0));
  }
  if (showsGlow(span, 0.1)) {
    b.add(
      'glow',
      box(span, 0.08, 0.08, { color: capped(scale(color, strength * 0.7)) }),
      place(0, 0.1, 0.08),
    );
  }
  for (let i = 0; i < count; i++) {
    const x = (i - (count - 1) / 2) * pitch;
    if (showsGlow(w, h)) {
      b.add(
        'sign',
        box(w, 0.2, h, signPaint(capped(scale(color, strength)), h, seed + i * 7)),
        place(x, 0.12, 0.15),
      );
    }
  }
  b.light(faceLight([0, 0.25, 0.15 + h / 2], [0, 1, 0], span, h, color, strength, 0.3));
  return b.build();
}

/**
 * A hotel's vertical sign at a corner: a tall lit slab standing out from the wall,
 * its two faces toward the street along it, so it reads from down the road. The
 * origin is the wall at the sign's foot; it is `high` metres tall.
 */
export function hotelBlade(random: Random, high: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const out = 1.1;
  const strength = 4.6;
  const seed = random.seed();
  if (showsLine(0.08)) {
    for (const z of [0.3, high - 0.3]) {
      b.add('metal', box(0.1, out + 0.1, 0.1, METAL), place(0, (out + 0.1) / 2, z));
    }
  }
  if (showsGlow(out, high)) {
    for (const side of [1, -1]) {
      b.add(
        'sign',
        box(
          0.08,
          out - 0.1,
          high - 0.3,
          signPaint(capped(scale(color, strength)), 0.9, seed + side),
        ),
        place(side * 0.09, 0.3 + (out - 0.1) / 2, 0.15),
      );
    }
    b.add(
      'glow',
      box(0.26, 0.06, high - 0.1, { color: capped(scale(color, strength * 0.8)) }),
      place(0, 0.3 + out, 0.05),
    );
  }
  for (const side of [1, -1]) {
    b.light(
      faceLight(
        [side * 0.14, 0.3 + out / 2, high / 2],
        [side, 0, 0],
        out,
        high,
        color,
        strength,
        0.3,
      ),
    );
  }
  return b.build();
}

/**
 * A cinema's marquee over the entrance: a canopy `width` wide standing out
 * 1.3 m, its front face a lit band with chaser bulbs along its foot, its
 * underside warm over the pavement, a poster panel on the wall above. The
 * origin is the wall at the canopy's foot (its top is 0.55 above).
 */
export function marquee(random: Random, width: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const out = 1.3;
  const high = 0.55;
  const strength = 2.4;
  const amber = light(0xffc070, 1);
  b.add(
    'metal',
    box(width + 0.3, out, high, { color: scale(METAL.color, 0.5) }),
    place(0, 0.3 + out / 2, 0),
  );
  if (showsGlow(width, 0.3)) {
    // The lit front band.
    b.add(
      'glow',
      box(width + 0.2, 0.06, 0.24, { color: capped(scale(color, strength)) }),
      place(0, 0.3 + out + 0.03, high * 0.35),
    );
    // Its top: a lit panel of the colour, for whoever looks down on it.
    b.add(
      'glow',
      box(width - 0.1, out - 0.1, 0.04, { color: capped(scale(color, 2.2)) }),
      place(0, 0.3 + out / 2, high),
    );
    // Its underside, a warm lamp panel over the pavement.
    b.add(
      'glow',
      box(width - 0.2, out - 0.2, 0.03, { color: capped(scale(amber, 1.4)) }),
      place(0, 0.3 + out / 2, -0.03),
    );
  }
  // Chaser bulbs: warm white, round the front foot, every other one the colour.
  const bulbs = Math.min(14, Math.max(4, Math.round(width / 0.5)));
  if (showsGlow(0.12, 0.12)) {
    for (let i = 0; i < bulbs; i++) {
      const x = ((i + 0.5) / bulbs - 0.5) * (width + 0.1);
      const tone = i % 2 === 0 ? amber : color;
      b.add(
        'glow',
        box(0.13, 0.13, 0.13, { color: capped(scale(tone, 2.6)) }),
        place(x, 0.3 + out + 0.08, -0.12),
      );
    }
  }
  b.light(faceLight([0, 0.3 + out / 2, -0.05], [0, 0.3, -0.95], width, out, amber, 6, 0.5));
  b.light(faceLight([0, 0.3 + out / 2, high + 0.05], [0, 0.2, 1], width, out, color, 2.2, 0.3));
  b.light(
    faceLight([0, 0.3 + out + 0.05, high * 0.5], [0, 1, 0], width, high, color, strength, 0.3),
  );
  // A poster panel above, by a side.
  const pw = Math.min(1.2, width * 0.3);
  b.include(poster(random, pw, pw * 1.35), place(width / 2 - pw / 2 - 0.3, 0.12, high + 0.5));
  return b.build();
}

/**
 * A club's door: a saturated surround and a glowing leaf, with a pool of its
 * colour on the pavement. `doorW` is the door's width; the origin is its
 * middle on the ground.
 */
export function clubDoor(doorW: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const w = doorW + 0.6;
  const h = 2.5;
  const strength = 6;
  const tube: Paint = { color: capped(scale(color, strength), 7) };
  if (showsGlow(0.2, h)) {
    for (const s of [-1, 1]) {
      b.add('glow', box(0.2, 0.22, h, tube), place((s * (w - 0.2)) / 2, 0.22, 0));
    }
    b.add('glow', box(w, 0.22, 0.2, tube), place(0, 0.22, h));
    b.add(
      'glow',
      box(doorW - 0.2, 0.05, 2.1, { color: capped(scale(color, 2.2), 7) }),
      place(0, 0.08, 0.05),
    );
  }
  // The colour of the door on the street: in front of it and down on the pavement.
  b.light(faceLight([0, 0.3, h / 2], [0, 1, 0], w, h, color, strength, 0.7));
  b.light(faceLight([0, 0.6, h - 0.2], [0, 0.55, -0.83], w + 0.6, 1.4, color, 7, 0.7));
  return b.build();
}

/**
 * An office's mark on its roof edge: a fictional firm's logo (its own crisp
 * brand mark on a pale plate, lit low) and name on a dark board, with a thin
 * line of the quarter's colour along its foot. Restrained: no tube, no glow
 * beyond the mark. The origin is the middle of the board at its foot.
 */
export function officeMark(random: Random, width: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const brand = brandFor(['bank', 'telecom', 'charging'], random.seed());
  const tier = DETAILS[detailLevel()] ?? 'full';
  const h = 1.5;
  const mark = h * 0.8;
  const name = wordmarkWidth(brand, h * 0.3);
  const w = Math.min(width * 0.8, mark + name + 0.9);
  if (shows(h)) {
    b.add('metal', box(w, 0.14, h + 0.2, METAL), place(0, 0, 0));
  }
  if (showsGlow(w, 0.1)) {
    b.add('glow', box(w, 0.06, 0.06, { color: capped(scale(color, 1.6)) }), place(0, 0.1, 0.02));
  }
  const left = -w / 2 + 0.3 + mark / 2;
  if (showsGlow(mark, mark)) {
    logoMark(brand, b, onWall(left, 0.16, 0.1 + h / 2), mark, tier, {
      lit: true,
      plate: true,
      intensity: 0.5,
    });
  }
  if (w > mark + 0.9) {
    wordmark(brand, b, onWall(left + mark / 2 + 0.3 + name / 2, 0.16, 0.1 + h / 2), h * 0.3, tier, {
      lit: true,
      intensity: 0.45,
    });
  }
  b.light(faceLight([0, 0.3, h / 2 + 0.1], [0, 1, 0], w, h, light(0xf0f4ff, 1), 1.1, 0.25));
  return b.build();
}

/** The focal sign that stands on a roof edge, or nothing for the others. */
export function roofSign(
  focal: FocalSign | undefined,
  seed: number,
  width: number,
  color: Vec3,
): AssetBuild | undefined {
  const random = new Random(seed * 43 + 17);
  if (focal === 'hotel') {
    return hotelLetters(random, width, color);
  }
  if (focal === 'office') {
    return officeMark(random, width, color);
  }
  return undefined;
}

/** The vertical sign a hotel has at its corner, `high` metres tall: nothing for the others. */
export function cornerSign(
  focal: FocalSign | undefined,
  seed: number,
  high: number,
  color: Vec3,
): AssetBuild | undefined {
  return focal === 'hotel' ? hotelBlade(new Random(seed * 47 + 11), high, color) : undefined;
}
