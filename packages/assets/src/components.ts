/**
 * Components: the parts buildings and props are made of. Each returns a
 * build in its own frame: x along the wall (or the object's width), y out of
 * the wall toward the street, z up, origin at the middle of its base.
 */
import type { AssetBuild, LightSpec } from './kit/build.ts';
import { AssetBuilder, edgeFrame, place } from './kit/build.ts';
import type { Paint, Vec3 } from './kit/mesh.ts';
import { MeshData } from './kit/mesh.ts';
import type { Polygon } from './kit/polygon.ts';
import { ccw, edgeLength } from './kit/polygon.ts';
import { box, cylinder, extrude, lathe, tube } from './kit/shapes.ts';
import { LOW_CONTRAST, shows, showsGlow, showsLine } from './kit/detail.ts';
import { circle } from './kit/polygon.ts';
import { HEX, light, scale, srgb } from './palette.ts';
import type { Random } from './random.ts';

const METAL: Paint = { color: srgb(HEX.metal) };
const RUBBER: Paint = { color: srgb(HEX.rubber) };

/**
 * A single paint for a sign face, with a seeded glyph pattern; an even glow
 * once the glyphs are too small to read (half a glyph, about 2 strokes, under
 * the smallest part shown).
 */
export function signPaint(color: Vec3, glyph: number, seed: number): Paint {
  return { color, facade: [shows(glyph / 2) ? glyph : -1, 0, 0, seed] };
}

/**
 * The share of a sign's face that is lit, on average: the sign material
 * lights 0.12 of the face plus 0.85 of its strokes, about 0.36 in all, and
 * its plain far-off glow is about as bright.
 */
export const SIGN_LIT_SHARE = 0.36;
/** Light intensity per square metre of face at emissive strength 1, all lit. */
export const SIGN_INTENSITY = 40;

/**
 * The light a lit face casts: centred at `centre`, facing `normal`, in the
 * component's frame. `color` is the unit colour, `strength` the emissive
 * scale its paint uses and `lit` the lit share of its face. Strength goes
 * with the lit area, and reach with strength.
 */
export function faceLight(
  centre: Vec3,
  normal: Vec3,
  width: number,
  height: number,
  color: Vec3,
  strength: number,
  lit = SIGN_LIT_SHARE,
): LightSpec {
  const intensity = SIGN_INTENSITY * strength * lit * width * height;
  return {
    position: centre,
    color,
    intensity,
    range: Math.min(30, 4 + 2.5 * Math.sqrt(intensity / 25)),
    area: { normal, width, height },
  };
}

/**
 * A shopfront `width` wide and `height` tall: a lit or shuttered opening, a
 * fascia sign above it, sometimes an awning.
 */
export function shopfront(
  random: Random,
  width: number,
  height: number,
  signColor: Vec3,
): AssetBuild {
  const b = new AssetBuilder();
  const open = random.chance(0.75);
  const fasciaH = Math.min(0.7, height * 0.18);
  const openingH = height - fasciaH - 0.5;
  // The glass stands 0.3 m in front of the room: past where that depth shows,
  // the lit room is all there is.
  const glazed = shows(0.3);
  // Frame and stall riser.
  if (shows(0.5)) {
    b.add('metal', box(width, 0.25, 0.5, METAL), place(0, 0.12, 0));
  }
  if (showsLine(0.18)) {
    b.add('metal', box(0.18, 0.3, height - fasciaH, METAL), place(-width / 2 + 0.09, 0.15, 0));
    b.add('metal', box(0.18, 0.3, height - fasciaH, METAL), place(width / 2 - 0.09, 0.15, 0));
  }
  if (open) {
    // Lit interior seen through clear glass: a warm room tinted by the sign,
    // with dark shelves and counters in front of the light.
    const tint = random.range(0.25, 0.5);
    const warm = light(random.pick([0xffc890, 0xffe0b0, 0xcfe6ff]), random.range(0.45, 0.8));
    const fill: Vec3 = [
      warm[0] * (1 - tint) + signColor[0] * tint * 0.3,
      warm[1] * (1 - tint) + signColor[1] * tint * 0.3,
      warm[2] * (1 - tint) + signColor[2] * tint * 0.3,
    ];
    // Without the glass in front, a touch dimmer so it reads the same from afar.
    const room = glazed ? fill : scale(fill, 0.8);
    // Once its 25 cm inset doesn't show, the room is painted on the wall's face.
    const back = shows(0.25) ? -0.25 : 0.03;
    b.add('glow', box(width - 0.4, 0.02, openingH, { color: room }), place(0, back, 0.5));
    // The lit room spills onto the pavement through the glass: warm, and
    // weaker than its face, as shelves and the glass take their share.
    b.light(
      faceLight([0, 0.05, 0.5 + openingH / 2], [0, 1, 0], width - 0.4, openingH, fill, 1, 0.3),
    );
    const shelves = 1 + random.int(0, 2);
    for (let i = 0; i < shelves; i++) {
      const w = random.range(0.6, 1.4);
      const x = random.range(-width / 2 + 0.3 + w / 2, width / 2 - 0.3 - w / 2);
      const h = random.range(0.6, openingH * 0.7);
      if (shows(w)) {
        b.add('rubber', box(w, 0.05, h, { color: srgb(0x050508) }), place(x, -0.15, 0.5));
      }
    }
    if (glazed) {
      b.add(
        'clear',
        box(width - 0.36, 0.04, openingH, { color: srgb(0x223344) }),
        place(0, 0.05, 0.5),
      );
    }
    // Mullions.
    const panes = showsLine(0.08) ? Math.max(1, Math.round(width / 1.8)) : 1;
    for (let i = 1; i < panes; i++) {
      const x = -width / 2 + (i * width) / panes;
      b.add('metal', box(0.08, 0.1, openingH, METAL), place(x, 0.08, 0.5));
    }
  } else {
    // Roller shutter: dark ribbed metal, one slab once the 5 cm gaps don't show.
    const step = showsLine(0.05) ? 0.25 : openingH;
    for (let z = 0.5; z < 0.5 + openingH - 0.01; z += step) {
      b.add(
        'metal',
        box(width - 0.36, 0.08, step - 0.05, { color: scale(srgb(HEX.metal), 1.4) }),
        place(0, 0.1, z),
      );
    }
  }
  // Fascia: a sign board with a lit glyph face.
  const fasciaZ = height - fasciaH;
  if (shows(fasciaH)) {
    b.add('stone', box(width, 0.3, fasciaH, METAL), place(0, 0.15, fasciaZ));
  }
  const signW = width * random.range(0.55, 0.9);
  const signStrength = random.range(3.5, 6);
  const signPaintFace = signPaint(scale(signColor, signStrength), fasciaH * 0.55, random.seed());
  // The sign lights the street at every level, drawn or not, so the light
  // stays put as finer tiles arrive.
  b.light(
    faceLight(
      [0, 0.34, fasciaZ + fasciaH * 0.5],
      [0, 1, 0],
      signW,
      fasciaH * 0.7,
      signColor,
      signStrength,
    ),
  );
  if (showsGlow(signW, fasciaH * 0.7)) {
    b.add(
      'sign',
      box(signW, 0.04, fasciaH * 0.7, signPaintFace),
      place(0, 0.32, fasciaZ + fasciaH * 0.15),
    );
  }
  if (random.chance(0.35)) {
    const depth = random.range(0.9, 1.4);
    const awning: Paint = { color: scale(signColor, 0.08) };
    // Hinged under the fascia, sloping down toward the street.
    const tilt = place(0, 0.3, fasciaZ - 0.1).multiply(rotateX(-0.35));
    if (shows(depth)) {
      b.add('paint', box(width, depth, 0.06, awning), tilt.multiply(place(0, depth / 2, 0)));
    }
  }
  return b.build();
}

/** A vertical blade sign sticking out of a wall, glowing on both faces and its edge. */
export function bladeSign(random: Random, height: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const width = random.range(0.6, 1.1);
  const out = 0.4;
  if (showsLine(0.08)) {
    b.add('metal', box(0.08, out, 0.08, METAL), place(0, out / 2, height * 0.9));
    b.add('metal', box(0.08, out, 0.08, METAL), place(0, out / 2, height * 0.1));
  }
  // The sign's face is in the x = 0 plane, so the glyph faces point along the wall.
  const strength = random.range(4, 7);
  const face = signPaint(scale(color, strength), width * 0.55, random.seed());
  // Each face lights the pavement up and down the street, at every level.
  for (const side of [1, -1]) {
    b.light(
      faceLight(
        [side * 0.08, out + width / 2, height / 2],
        [side, 0, 0],
        width,
        height,
        color,
        strength,
      ),
    );
  }
  if (!showsGlow(width, height)) {
    return b.build();
  }
  b.add('sign', box(0.16, width, height, face), place(0, out + width / 2, 0, 0));
  if (showsGlow(0.2, height)) {
    b.add(
      'glow',
      box(0.2, 0.05, height, { color: scale(color, 6) }),
      place(0, out + width + 0.02, 0),
    );
  }
  return b.build();
}

/** A wall-mounted or rooftop AC unit with a fan grille. */
export function acUnit(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const w = random.range(0.8, 1.4);
  const d = random.range(0.5, 0.8);
  const h = random.range(0.5, 0.9);
  const tone = scale(srgb(HEX.concreteLight), random.range(0.6, 1.1));
  // Grey on a grey roof or wall: it needs more pixels than its size says.
  if (!shows(Math.min(w, d, h) * LOW_CONTRAST)) {
    return b.build();
  }
  b.add('metal', box(w, d, h, { color: tone }, 0.03));
  const fan = Math.min(w, d) * 0.3;
  if (shows(fan * 2 * LOW_CONTRAST)) {
    b.add('rubber', cylinder(fan, 0.03, RUBBER, 12), place(0, 0, h));
  }
  return b.build();
}

/** A rooftop water tank on legs. */
export function waterTank(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const r = random.range(0.9, 1.6);
  const h = random.range(1.6, 2.6);
  // On the roof once the gap under it doesn't show.
  const legs = shows(1.2) ? 1.2 : 0;
  if (showsLine(0.12)) {
    for (const [x, y] of circle(r * 0.75, 4)) {
      b.add('metal', box(0.12, 0.12, legs, METAL), place(x, y, 0));
    }
  } else if (legs > 0) {
    // One post for the 4 legs.
    b.add('metal', box(r * 0.6, r * 0.6, legs, METAL));
  }
  b.add('stone', cylinder(r, h, { color: srgb(0x3a3430) }, 14), place(0, 0, legs));
  if (shows(r * 0.5)) {
    b.add(
      'stone',
      cylinder(r * 1.05, r * 0.5, { color: srgb(0x2c2622) }, 14, 0.05),
      place(0, 0, legs + h),
    );
  }
  return b.build();
}

/** A thin antenna mast, optionally with a red aircraft light on top. */
export function antenna(random: Random, height: number, beacon: boolean): AssetBuild {
  const b = new AssetBuilder();
  if (showsLine(0.12)) {
    b.add('metal', cylinder(0.06, height, METAL, 6, 0.025));
  }
  const bars = random.int(1, 3);
  for (let i = 0; i < bars; i++) {
    const z = height * random.range(0.5, 0.92);
    const length = random.range(0.6, 1.4);
    const turn = random.range(0, Math.PI);
    if (showsLine(0.04)) {
      b.add('metal', box(length, 0.04, 0.04, METAL), place(0, 0, z, turn));
    }
  }
  if (beacon) {
    // The skyline's red dots: kept at every level, mast or not. Big enough
    // to stay a dot from 600 m.
    const r = Math.max(0.12, height * 0.03);
    const red = { color: light(HEX.aircraft, 12) };
    // Once it is no more than a dot, a box makes the same dot.
    b.add(
      'glow',
      shows(r * 2) ? cylinder(r, r * 1.6, red, 8) : box(r * 2, r * 2, r * 1.6, red),
      place(0, 0, height),
    );
    b.light({
      position: [0, 0, height + 0.1],
      color: light(HEX.aircraft, 1),
      intensity: 20,
      range: 6,
    });
  }
  return b.build();
}

/** A satellite dish on a short stand. */
export function dish(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const r = random.range(0.35, 0.7);
  // Grey on a grey roof: it needs more pixels than its size says.
  if (!shows(r * 2 * LOW_CONTRAST)) {
    return b.build();
  }
  if (showsLine(0.08)) {
    b.add('metal', cylinder(0.04, 0.6, METAL, 6));
  }
  const bowl = lathe(
    [
      [0, 0],
      [r * 0.6, r * 0.08],
      [r, r * 0.3],
    ],
    { color: srgb(0x50555c) },
    12,
  );
  b.add('metal', bowl, place(0, 0, 0.6).multiply(rotateX(1.1)));
  return b.build();
}

/** A brick or concrete chimney stack. */
export function chimney(random: Random, height: number): AssetBuild {
  const b = new AssetBuilder();
  const w = random.range(0.5, 0.9);
  const d = random.range(0.5, 1.4);
  const stone: Paint = { color: scale(srgb(0x3a2a24), random.range(0.7, 1.1)) };
  const pots = random.int(1, 3);
  if (!shows(Math.min(w, d))) {
    return b.build();
  }
  b.add('stone', box(w, d, height, stone));
  // The cap stands 6 cm proud.
  if (shows(0.06)) {
    b.add('stone', box(w + 0.12, d + 0.12, 0.15, stone), place(0, 0, height));
  }
  for (let i = 0; i < (shows(0.2) ? pots : 0); i++) {
    const y = -d / 2 + ((i + 0.5) * d) / pots;
    b.add('stone', cylinder(0.1, 0.35, { color: srgb(0x4a3020) }, 6), place(0, y, height + 0.15));
  }
  return b.build();
}

/** A small box on a roof: a stair hut or a lift motor room. */
export function roofHut(random: Random, w: number, d: number, h: number, paint: Paint): AssetBuild {
  const b = new AssetBuilder();
  const lamp = light(HEX.led, random.range(2, 4));
  if (!shows(Math.min(w, d, h))) {
    return b.build();
  }
  b.add('stone', box(w, d, h, paint));
  // The roof slab overhangs by 10 cm.
  if (shows(0.1)) {
    b.add('roof', box(w + 0.2, d + 0.2, 0.15, { color: srgb(0x1c1d21) }), place(0, 0, h));
  }
  // A door with a small lamp above it, the only light up here.
  if (shows(0.9)) {
    b.add('metal', box(0.9, 0.05, 2, METAL), place(0, -d / 2 - 0.02, 0));
  }
  if (showsGlow(0.25, 0.1)) {
    b.add('glow', box(0.25, 0.08, 0.1, { color: lamp }), place(0, -d / 2 - 0.05, 2.15));
  }
  return b.build();
}

/**
 * A neon colour toned down by how bright it looks: greens and cyans look far
 * brighter than magenta at the same strength and would burn every board white.
 */
export function tame(color: Vec3): Vec3 {
  const looks = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
  return looks <= 0.3 ? color : scale(color, Math.pow(0.3 / looks, 0.6));
}

/** The poster material's segmented wordmark (facade.y), for billboards. */
const WORDMARK = 4;

/**
 * A billboard on a frame facing +y: poster artwork on some, a big
 * segmented wordmark on the rest, both drawn on one quad by the sign material.
 */
export function billboard(random: Random, width: number, height: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const legs = random.range(1.2, 2.5);
  for (const x of [-width * 0.35, width * 0.35]) {
    if (showsLine(0.2)) {
      b.add('metal', box(0.2, 0.2, legs + height, METAL), place(x, -0.3, 0));
    }
    if (!showsLine(0.12)) {
      continue;
    }
    b.add(
      'metal',
      tube(
        [
          [x, -0.3, legs * 0.5],
          [x, -1.5, 0],
        ],
        0.06,
        METAL,
        6,
      ),
    );
  }
  b.add('metal', box(width + 0.3, 0.3, height + 0.3, METAL), place(0, -0.1, legs - 0.15));
  const strength = random.range(3, 5);
  const seed = random.seed();
  // From the seed already drawn, so the rest of the building stays as it was.
  const art = seed % 20 < 9;
  const design = art ? 1 + (seed % POSTER_DESIGNS) : WORDMARK;
  const tone = tame(color);
  const glow = strength * (art ? 0.3 : 0.5);
  b.add(
    'sign',
    posterQuad(width, height, 0.06, {
      color: scale(tone, glow),
      facade: [-1, design, width / height, seed],
    }),
    place(0, 0, legs),
  );
  b.light(
    faceLight([0, 0.06, legs + height / 2], [0, 1, 0], width, height, tone, glow, POSTER_LIT_SHARE),
  );
  return b.build();
}

/** One quad `width` by `height` at y, base at z = 0, facing +y, uv 0 to 1 from the viewer's bottom left. */
function posterQuad(width: number, height: number, y: number, paint: Paint): MeshData {
  const face = new MeshData();
  const x = width / 2;
  face.quad([x, y, 0], [-x, y, 0], [-x, y, height], [x, y, height], paint, [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ]);
  return face;
}

/** Poster designs the sign material draws (facade.y = 1 to this). */
export const POSTER_DESIGNS = 3;
/**
 * Posters and wordmarks light the street as if about a third of their face were lit at the
 * accent's strength: their dark grounds leave most of each design dim.
 */
const POSTER_LIT_SHARE = 0.3;
/**
 * Accent colours for posters, picked by seed: koi red, magenta, cyan, amber. No pale accent:
 * the artwork's whites would vanish into it.
 */
const POSTER_ACCENTS = [0xff3b2f, 0xff2bd6, 0x2fd2ff, 0xffa63d];

/**
 * A big floodlit poster on a blank wall, `width` by `height`, its base at
 * z = 0, facing +y: one of POSTER_DESIGNS in a dark frame. The artwork is
 * drawn by the sign material on one quad, so it costs 2 triangles at every
 * level, and it lights the street in front of it like a sign.
 */
export function poster(random: Random, width: number, height: number): AssetBuild {
  const b = new AssetBuilder();
  const design = random.int(1, POSTER_DESIGNS);
  const accent = tame(light(random.pick(POSTER_ACCENTS), 1));
  const strength = random.range(0.9, 1.3);
  const paint: Paint = {
    color: scale(accent, strength),
    facade: [-1, design, width / height, random.seed()],
  };
  if (shows(0.12)) {
    b.add('metal', box(width + 0.3, 0.1, height + 0.3, METAL), place(0, 0.05, -0.15));
  }
  b.add('sign', posterQuad(width, height, 0.11, paint));
  b.light(
    faceLight([0, 0.11, height / 2], [0, 1, 0], width, height, accent, strength, POSTER_LIT_SHARE),
  );
  return b.build();
}

/**
 * A cool LED strip along the top of a roof's parapet, outside: the line of
 * light that picks out a roof edge against the dark. `z` is the parapet's top.
 */
export function parapetStrip(ring: Polygon, z: number, color: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const shape = ccw(ring);
  for (let i = 0; i < shape.length; i++) {
    const length = edgeLength(shape, i);
    if (length < 1 || !showsGlow(length, 0.12)) {
      continue;
    }
    b.add('glow', box(length, 0.06, 0.12, { color }), edgeFrame(shape, i, 0.5, z - 0.2, 0.04));
  }
  return b.build();
}

/** A rotation about x, radians. */
export function rotateX(angle: number): ReturnType<typeof place> {
  const m = place(0, 0, 0);
  m.makeRotationX(angle);
  return m;
}

/** A disc on a pole end, glowing: the bus stop roundel and similar. */
export function roundel(color: Vec3, r: number): AssetBuild {
  const b = new AssetBuilder();
  const disc = extrude(circle(r, 20), 0.06, { color: scale(color, 2.5) });
  b.add('glow', disc, rotateX(Math.PI / 2).premultiply(place(0, 0.03, 0)));
  const rim = extrude(circle(r + 0.04, 20), 0.04, METAL);
  b.add('metal', rim, rotateX(Math.PI / 2).premultiply(place(0, 0.02, 0)));
  return b.build();
}
