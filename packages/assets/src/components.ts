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
import { Random } from './random.ts';
import type { SignRole } from './signage.ts';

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
 * A blade sign's paint: a column of neon-tube letters, often with a
 * pictogram, framed, on a face `width` across and `height` up (see the sign
 * material); an even glow once a glyph `glyph` metres high is too small.
 */
export function bladePaint(
  color: Vec3,
  glyph: number,
  seed: number,
  width: number,
  height: number,
): Paint {
  return { color, facade: [shows(glyph / 2) ? glyph : -1, -height, width, seed] };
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

/** A flat face `w` by `h` looking out along +y, base at z = 0: lit rooms and glass seen only from the street. */
function pane(w: number, h: number, paint: Paint): MeshData {
  const mesh = new MeshData();
  mesh.quad([w / 2, 0, 0], [-w / 2, 0, 0], [-w / 2, 0, h], [w / 2, 0, h], paint);
  return mesh;
}

/** Awning cloth: deep colours that the shop light warms from below. */
const AWNINGS = [0x5a1a1e, 0x1e3a2a, 0x1c2840, 0x6a4a1c, 0x2a2626, 0x4a1c34];
/** Stock on the back shelves: muted card, cloth and tins. */
const STOCK = [0x6a5a48, 0x5a4a3a, 0x7a6650, 0x4a5258, 0x6a4a40, 0x58604a, 0x705848];
/** Saturated packs and bottles among the stock. */
const SATURATED = [0xd8283a, 0x2a6ad8, 0xf0b020, 0x28a860, 0xd84a98, 0xe86a20, 0x8a3ad0];
/** A pharmacy's stock: white, blue and green boxes. */
const PHARMACY = [0xe8eef4, 0x2a8ad8, 0x28b070, 0x40a8c8, 0xd83040, 0xdfe8f0];
/** Brightest a shop's big lit faces get, per channel, so none clip to white. */
const ROOM_CAP = 1.1;
/** Brightest its small lamps get. */
const LAMP_CAP = 2.2;

/** `color` scaled down, if need be, so no channel passes `max`; hue kept. */
function capped(color: Vec3, max: number): Vec3 {
  const top = Math.max(color[0], color[1], color[2]);
  return top > max ? scale(color, max / top) : color;
}

/** Like `pane`, but its light runs from `bottom` at its foot to `top` at its head. */
function fade(w: number, h: number, bottom: Vec3, top: Vec3): MeshData {
  const mesh = new MeshData();
  const n: Vec3 = [0, 1, 0];
  const lo: Paint = { color: bottom };
  const hi: Paint = { color: top };
  mesh.vertex([w / 2, 0, 0], n, [0, 0], lo);
  mesh.vertex([-w / 2, 0, 0], n, [w, 0], lo);
  mesh.vertex([-w / 2, 0, h], n, [w, h], hi);
  mesh.vertex([w / 2, 0, 0], n, [0, 0], lo);
  mesh.vertex([-w / 2, 0, h], n, [w, h], hi);
  mesh.vertex([w / 2, 0, h], n, [0, h], hi);
  return mesh;
}

/**
 * A person seen through a shop window, as a flat dark figure `h` tall facing
 * the street: legs, a torso wider at the shoulders, a neck and a head.
 */
function silhouette(h: number): MeshData {
  const mesh = new MeshData();
  const k = h / 1.75;
  const paint: Paint = { color: srgb(0x060508) };
  const q = (pts: [number, number][]): void => {
    const [a, b, c, d] = pts.map(([x, z]): Vec3 => [x * k, 0, z * k]);
    mesh.quad(a ?? [0, 0, 0], b ?? [0, 0, 0], c ?? [0, 0, 0], d ?? [0, 0, 0], paint);
  };
  q([
    [0.17, 0],
    [-0.17, 0],
    [-0.19, 0.85],
    [0.19, 0.85],
  ]);
  q([
    [0.19, 0.85],
    [-0.19, 0.85],
    [-0.24, 1.42],
    [0.24, 1.42],
  ]);
  q([
    [0.24, 1.42],
    [-0.24, 1.42],
    [-0.07, 1.5],
    [0.07, 1.5],
  ]);
  q([
    [0.07, 1.5],
    [-0.07, 1.5],
    [-0.11, 1.62],
    [0.11, 1.62],
  ]);
  q([
    [0.11, 1.62],
    [-0.11, 1.62],
    [-0.07, 1.75],
    [0.07, 1.75],
  ]);
  return mesh;
}

/** Goods on display: dark packaging, with some lit or bright items. */
const GOODS = [0x3a2418, 0x1e2a3a, 0x40301c, 0x2a1e2e, 0x1c2a22, 0x4a3a2a];

/**
 * A shopfront `width` wide and `height` tall: a lit or shuttered opening, a
 * fascia sign above it, a door, and, on many, an awning. An open shop is a
 * warm room a metre deep, lit by a lamp line and pendants, with a display in
 * the window: goods on a counter, clothes on a rail, or a café bar. `random`
 * is the building's stream, drawn as it always was; `detail` gives the rest.
 *
 * `role` is what the street plan says this frontage does at night (see
 * signage.ts): a `fascia` shop is open under a lit fascia, a `warm` one is a
 * glowing room under an awning with a dim fascia, a `quiet` one is a dimmer
 * room and fascia, a `shuttered` one is closed, dark above the shutter but
 * for a small security light, and a `blade` one is a lit fascia and a blade
 * sign by the door, up to `bladeMax` metres tall. The building's stream is
 * drawn the same whatever the role, so it changes the look, not the rest of
 * the building.
 */
export function shopfront(
  random: Random,
  width: number,
  height: number,
  signColor: Vec3,
  detail: Random,
  role: SignRole = 'fascia',
  bladeMax = 0,
): AssetBuild {
  const b = new AssetBuilder();
  const wasOpen = random.chance(0.75);
  const rolledOpen = wasOpen || detail.chance(0.6);
  // The plan decides: open unless it is shuttered.
  const open = role !== 'shuttered' && role !== 'none';
  // Shops open before draw from the building's stream as they did; newly open ones from detail.
  const room0 = wasOpen ? random : detail;
  const fasciaH = Math.min(0.7, height * 0.18);
  const openingH = height - fasciaH - 0.5;
  // The glass stands 0.3 m in front of the room: past where that depth shows,
  // the lit room is all there is.
  const glazed = shows(0.3);
  // The door: at one end or in the middle, 1 m wide, where the shop is wide enough.
  const doorW = 1.05;
  const hasDoor = width > 2.6;
  const doorX = hasDoor ? detail.pick([-1, 1]) * (width / 2 - doorW / 2 - 0.25) : 0;
  const kind = detail.pick(['goods', 'goods', 'rail', 'cafe'] as const);
  // Frame and stall riser, broken by the door.
  if (shows(0.5)) {
    for (const [x0, x1] of hasDoor
      ? [
          [-width / 2, doorX - doorW / 2],
          [doorX + doorW / 2, width / 2],
        ]
      : [[-width / 2, width / 2]]) {
      if ((x1 ?? 0) - (x0 ?? 0) > 0.1) {
        b.add(
          'metal',
          box((x1 ?? 0) - (x0 ?? 0), 0.25, 0.5, METAL),
          place(((x0 ?? 0) + (x1 ?? 0)) / 2, 0.12, 0),
        );
      }
    }
  }
  if (showsLine(0.18)) {
    b.add('metal', box(0.18, 0.3, height - fasciaH, METAL), place(-width / 2 + 0.09, 0.15, 0));
    b.add('metal', box(0.18, 0.3, height - fasciaH, METAL), place(width / 2 - 0.09, 0.15, 0));
  }
  // The room's light: amber in most, drawn from the building's stream as
  // ever, for any shop that was open before or is now, so the stream is the
  // same whatever the plan says.
  const drawn = rolledOpen || open;
  const tint = drawn ? room0.range(0.25, 0.5) : 0;
  const warm = light(
    drawn ? room0.pick([0xffb060, 0xffc480, 0xffa85a]) : 0xffb060,
    drawn ? room0.range(1.0, 1.3) : 1,
  );
  // Drawn from the old stream as ever; they are now the dark shelf uprights.
  const shelves = drawn ? 1 + room0.int(0, 2) : 0;
  const units: [number, number, number][] = [];
  for (let i = 0; i < shelves; i++) {
    const w = room0.range(0.6, 1.4);
    const x = room0.range(-width / 2 + 0.3 + w / 2, width / 2 - 0.3 - w / 2);
    const h = room0.range(0.6, openingH * 0.7);
    units.push([w, x, h]);
  }
  if (open) {
    // Everything else, rolled whole before anything is drawn. Some shops are
    // a cool white pharmacy or a dim bar instead of an amber room.
    const moodRoll = detail.float();
    const rolledMood =
      kind === 'cafe'
        ? moodRoll < 0.45
          ? 'dim'
          : 'warm'
        : kind === 'goods' && moodRoll < 0.25
          ? 'cool'
          : moodRoll > 0.88
            ? 'dim'
            : 'warm';
    // A warm front is an amber room; a quiet one is a dim bar; a pharmacy is
    // cool white only where the street lets it be bright.
    const mood =
      role === 'warm' ? 'warm' : role === 'quiet' && rolledMood === 'cool' ? 'dim' : rolledMood;
    // A low-key room gives a little less light than a bright one.
    const gain = role === 'quiet' ? 0.7 : 1;
    const coolTone = light(detail.pick([0xc4ecec, 0xd0e8f8, 0xbce8d8]), detail.range(0.6, 0.75));
    const dimTone = light(detail.pick([0xff7a34, 0xff6a40, 0xe8603a]), detail.range(0.35, 0.5));
    const base = scale(mood === 'cool' ? coolTone : mood === 'dim' ? dimTone : warm, gain);
    const signShare = mood === 'cool' ? 0.1 : 0.3;
    const fill: Vec3 = [
      base[0] * (1 - tint) + signColor[0] * tint * signShare,
      base[1] * (1 - tint) + signColor[1] * tint * signShare,
      base[2] * (1 - tint) + signColor[2] * tint * signShare,
    ];
    // Inside, the sign's colour is only a hint, so the room keeps its own tone.
    const inner: Vec3 = [
      base[0] * (1 - tint * 0.3) + signColor[0] * tint * 0.08,
      base[1] * (1 - tint * 0.3) + signColor[1] * tint * 0.08,
      base[2] * (1 - tint * 0.3) + signColor[2] * tint * 0.08,
    ];
    // Stock on lit back shelves: mostly muted, with some saturated packs.
    const boards = detail.int(2, 3);
    const palette = mood === 'cool' ? PHARMACY : SATURATED;
    const stock: { board: number; x: number; w: number; h: number; color: Vec3 }[] = [];
    // Spread along each board in slots, so the stock runs the shelf's length.
    const slots = Math.max(1, Math.min(6, Math.floor((width - 1.2) / 0.6)));
    const slotW = (width - 1.2) / slots;
    for (let k = 0; k < boards; k++) {
      for (let i = 0; i < slots; i++) {
        const w = Math.min(slotW - 0.06, detail.range(0.2, 0.55));
        const bright = detail.chance(mood === 'cool' ? 0.6 : 0.5);
        stock.push({
          board: k,
          x: i * slotW + detail.range(0, slotW - w),
          w,
          h: detail.range(0.2, 0.4),
          color: bright
            ? light(detail.pick(palette), detail.range(0.45, 0.7))
            : light(detail.pick(STOCK), detail.range(1.2, 1.8)),
        });
      }
    }
    const pendants = Math.min(3, Math.max(1, Math.round(width / detail.range(1.4, 2.2))));
    const goods: { x: number; w: number; h: number; d: number; color: Vec3; lit: boolean }[] = [];
    const span = width - 0.8 - (hasDoor ? doorW : 0);
    for (let x = 0; x < span - 0.25 && goods.length < 10;) {
      const w = detail.range(0.2, 0.5);
      const gap = detail.range(0.02, 0.2);
      const lit = detail.chance(0.3);
      goods.push({
        x,
        w: Math.min(w, span - x),
        h: kind === 'rail' ? detail.range(0.7, 1.1) : detail.range(0.25, 0.95),
        d: detail.range(0.15, 0.35),
        color: lit
          ? light(detail.pick(palette), detail.range(0.25, 0.45))
          : scale(srgb(detail.pick(GOODS)), detail.range(0.8, 1.6)),
        lit,
      });
      x += w + gap;
    }
    // A shopkeeper or customer or two, dark against the lit shelves.
    const people: { x: number; h: number; y: number }[] = [];
    const many = detail.chance(kind === 'cafe' ? 0.5 : 0.25);
    if (detail.chance(kind === 'cafe' ? 0.95 : 0.75)) {
      for (let i = many && width > 3.5 ? 2 : 1; i > 0; i--) {
        people.push({
          x: detail.range(-width / 2 + 0.6, width / 2 - 0.6),
          h: detail.range(1.55, 1.85),
          y: detail.range(-0.7, -0.58),
        });
      }
    }
    // A café's menu: four to six short lines of words, each with its price.
    const menu: { words: [number, number][]; price: number }[] = [];
    for (let i = kind === 'cafe' ? detail.int(4, 6) : 0; i > 0; i--) {
      const words: [number, number][] = [];
      let at = 0;
      for (let n = detail.int(1, 2); n > 0; n--) {
        const w = detail.range(0.12, 0.3);
        words.push([at, Math.min(w, 0.62 - at)]);
        at += w + 0.04;
      }
      menu.push({ words, price: detail.range(0.07, 0.11) });
    }

    // Without the glass in front, a touch dimmer so it reads the same from afar.
    const room = glazed ? inner : scale(inner, 0.8);
    // A metre deep once that shows; else 25 cm; else painted on the wall's face.
    const deep = shows(1);
    const back = deep ? -1 : shows(0.25) ? -0.25 : 0.03;
    // Close up the back wall is dark and the light comes from the shelves; from
    // afar the room is one face, at about the light it gives on average.
    b.add(
      'glow',
      pane(width - 0.4, openingH, { color: capped(scale(room, deep ? 0.08 : 0.5), ROOM_CAP) }),
      place(0, back, 0.5),
    );
    // The room spills onto the pavement through the glass: warm, and weaker
    // than its face, as shelves and the glass take their share.
    b.light(
      faceLight([0, 0.05, 0.5 + openingH / 2], [0, 1, 0], width - 0.4, openingH, fill, 1, 0.3),
    );
    // The lamp line along the ceiling and pendants over the display.
    const top = 0.5 + openingH;
    if (deep && showsGlow(width - 0.6, 0.1)) {
      b.add(
        'glow',
        pane(width - 0.6, 0.1, { color: capped(scale(inner, 2.2), LAMP_CAP) }),
        place(0, back + 0.3, top - 0.12),
      );
    }
    for (let i = 0; i < (mood === 'cool' ? 0 : pendants); i++) {
      const x = -width / 2 + ((i + 0.5) * width) / pendants;
      if (deep && showsGlow(0.24, 0.18)) {
        b.add(
          'glow',
          box(0.24, 0.24, 0.16, { color: capped(scale(inner, 3), LAMP_CAP) }),
          place(x, -0.45, top - 0.75),
        );
      }
    }
    // Lit shelves on the dark back wall: light falling from the strip under
    // each board down the wall to the board below, and stock standing on it.
    const boardZ = (k: number): number => 1.0 + (k * (openingH - 1.2)) / boards;
    const shelfW = width - 0.8;
    for (let k = 0; k < boards; k++) {
      const z = boardZ(k);
      const above = k + 1 < boards ? boardZ(k + 1) - 0.03 : top - 0.2;
      if (deep && above - z > 0.2 && showsGlow(shelfW, above - z)) {
        b.add(
          'glow',
          fade(
            shelfW,
            above - z - 0.05,
            capped(scale(room, 0.1), ROOM_CAP),
            capped(scale(room, 0.38), ROOM_CAP),
          ),
          place(0, back + 0.01, z + 0.05),
        );
      }
      if (deep && shows(0.05)) {
        b.add('paint', pane(shelfW, 0.05, { color: srgb(0x2a1c14) }), place(0, back + 0.3, z));
      }
      if (deep && showsGlow(shelfW, 0.025)) {
        b.add(
          'glow',
          pane(shelfW, 0.025, { color: capped(scale(inner, 1.8), LAMP_CAP) }),
          place(0, back + 0.29, z - 0.03),
        );
      }
    }
    for (const item of stock) {
      if (deep && showsGlow(item.w, item.h)) {
        const x = -width / 2 + 0.5 + item.x + item.w / 2;
        b.add(
          'glow',
          pane(item.w, item.h, { color: item.color }),
          place(x, back + 0.22, boardZ(item.board) + 0.05),
        );
      }
    }
    // Shelf uprights and end units, dark against the lit wall.
    for (const [, x, h] of units) {
      if (deep && shows(0.12)) {
        b.add('rubber', pane(0.12, h, { color: srgb(0x050508) }), place(x, back + 0.28, 0.5));
      }
    }
    // A café's back-lit menu board over the bar.
    if (deep && kind === 'cafe') {
      const menuW = Math.min(1.6, span * 0.45);
      const menuZ = Math.min(1.9, top - 0.8);
      if (shows(0.05)) {
        b.add(
          'paint',
          pane(menuW + 0.1, 0.7, { color: srgb(0x0c0a08) }),
          place(0, back + 0.04, menuZ - 0.05),
        );
      }
      // A dark board, faintly back-lit, with pale lines of text and prices.
      if (showsGlow(menuW, 0.6)) {
        b.add(
          'glow',
          pane(menuW, 0.6, { color: light(0x3a2a1c, 0.12) }),
          place(0, back + 0.05, menuZ),
        );
      }
      const ink: Paint = { color: light(0xffe6c4, 0.75) };
      const row = 0.6 / (menu.length + 1);
      const inner = menuW - 0.16;
      menu.forEach((line, i) => {
        const z = menuZ + 0.6 - row * (i + 1) - 0.02;
        for (const [at, w] of line.words) {
          if (showsGlow(w * inner, 0.035)) {
            const x = -inner / 2 + (at + w / 2) * inner;
            b.add('glow', pane(w * inner, 0.035, ink), place(x, back + 0.06, z));
          }
        }
        if (showsGlow(line.price * inner, 0.035)) {
          const x = inner / 2 - (line.price / 2) * inner;
          b.add('glow', pane(line.price * inner, 0.035, ink), place(x, back + 0.06, z));
        }
      });
    }
    // A pharmacy's green cross, lit, on the back wall.
    if (deep && mood === 'cool' && showsGlow(0.45, 0.15)) {
      const cross: Paint = { color: light(0x2bff7a, 0.9) };
      const z = top - 0.75;
      b.add('glow', pane(0.45, 0.15, cross), place(width / 4, back + 0.05, z + 0.15));
      b.add('glow', pane(0.15, 0.45, cross), place(width / 4, back + 0.05, z));
    }
    // People: dark figures between the shelves and the counter.
    for (const person of people) {
      if (deep && shows(0.3)) {
        b.add('rubber', silhouette(person.h), place(person.x, person.y, 0));
      }
    }
    // The display: on a counter, a rail or a bar, just inside the glass.
    const left = -width / 2 + 0.4;
    const deskZ = kind === 'goods' ? 0.85 : kind === 'cafe' ? 1.05 : 0.5;
    const shown = deep && shows(0.15);
    const counter: Paint = { color: srgb(mood === 'cool' ? 0x3a4448 : 0x241812) };
    if (shown && kind !== 'rail') {
      const w = span;
      const x = left + w / 2 + (hasDoor && doorX < 0 ? doorW : 0);
      b.add('paint', box(w, 0.4, deskZ - 0.5, counter), place(x, -0.3, 0.5));
    }
    if (shown && kind === 'rail' && showsLine(0.03)) {
      const x = left + span / 2 + (hasDoor && doorX < 0 ? doorW : 0);
      b.add('metal', box(span, 0.03, 0.03, METAL), place(x, -0.35, 0.5 + 1.5));
    }
    for (const g of goods) {
      if (!shown || kind === 'cafe') {
        break;
      }
      const x = left + g.x + g.w / 2 + (hasDoor && doorX < 0 ? doorW : 0);
      const z = kind === 'rail' ? 2 - g.h : deskZ;
      // Goods stand at staggered depths, each a face toward the glass.
      b.add(g.lit ? 'glow' : 'paint', pane(g.w, g.h, { color: g.color }), place(x, -0.15 - g.d, z));
    }
    if (shown && kind === 'cafe') {
      // Bottles lit on the back bar, stools in front of the bar.
      if (showsGlow(span, 0.25)) {
        b.add(
          'glow',
          pane(span, 0.25, { color: capped(scale(inner, 1.5), ROOM_CAP) }),
          place(left + span / 2, back + 0.12, 1.45),
        );
      }
      for (let i = 0; i < Math.min(goods.length, 4); i++) {
        const x =
          left +
          ((i + 0.5) * span) / Math.min(goods.length, 4) +
          (hasDoor && doorX < 0 ? doorW : 0);
        b.add('paint', box(0.3, 0.3, 0.75, { color: srgb(0x120c0a) }), place(x, -0.05, 0.5));
      }
    }
    if (glazed) {
      b.add('clear', pane(width - 0.36, openingH, { color: srgb(0x223344) }), place(0, 0.05, 0.5));
    }
    // Mullions.
    const panes = showsLine(0.08) ? Math.max(1, Math.round(width / 1.8)) : 1;
    for (let i = 1; i < panes; i++) {
      const x = -width / 2 + (i * width) / panes;
      b.add('metal', box(0.08, 0.1, openingH, METAL), place(x, 0.08, 0.5));
    }
    // The door: a lit glass leaf in a dark frame, a transom over it, a step.
    if (hasDoor && showsGlow(doorW - 0.2, 2.1)) {
      b.add('glow', pane(doorW - 0.2, 2.1, { color: scale(room, 0.75) }), place(doorX, 0.04, 0.05));
    }
    if (hasDoor && showsLine(0.1)) {
      b.add('metal', box(doorW, 0.12, 0.1, METAL), place(doorX, 0.1, 2.15));
      for (const s of [-1, 1]) {
        b.add('metal', box(0.1, 0.12, 2.2, METAL), place(doorX + (s * (doorW - 0.1)) / 2, 0.1, 0));
      }
    }
    if (hasDoor && shows(0.12)) {
      b.add('stone', box(doorW + 0.3, 0.4, 0.12, { color: srgb(0x2a2826) }), place(doorX, 0.35, 0));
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
  const rolledStrength = random.range(3.5, 6);
  // The street plan sets how bright the fascia is: full where it is the block's
  // lit sign, a faint band on a warm front, low on a quiet one, and none on a
  // shuttered shop, whose board stays dark.
  const signStrength =
    role === 'warm'
      ? rolledStrength * 0.16
      : role === 'quiet'
        ? rolledStrength * 0.3
        : rolledStrength;
  const signSeed = random.seed();
  const signPaintFace = signPaint(scale(signColor, signStrength), fasciaH * 0.55, signSeed);
  if (open) {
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
  } else if (showsGlow(0.3, 0.1)) {
    // Shut: the board is dark and one small light over the door keeps watch.
    b.add(
      'glow',
      box(0.3, 0.1, 0.07, { color: light(0xffc890, 0.9) }),
      place(doorX, 0.2, fasciaZ - 0.14),
    );
  }
  // A blade sign by the door: the block's one, on the shop's own entrance side.
  if (role === 'blade' && bladeMax > 2.5) {
    const sign = new Random(signSeed * 61 + 7);
    const tall = Math.min(bladeMax, sign.range(3.5, 7));
    const side = doorX < 0 ? -1 : 1;
    b.include(
      bladeSign(sign, tall, signColor),
      place(hasDoor ? side * (width / 2 + 0.02) : 0, 0.3, fasciaZ + fasciaH * 0.4),
    );
  }
  // An awning on most open shops: cloth on a frame under the fascia, sloping
  // to the street, with a valance along its front edge.
  const oldAwning = random.chance(0.35);
  const oldDepth = oldAwning ? random.range(0.9, 1.4) : 0;
  const awning = oldAwning || (open && detail.chance(0.4)) || (open && role === 'warm');
  const depth = oldAwning ? oldDepth : detail.range(1, 1.5);
  const cloth: Paint = { color: scale(srgb(detail.pick(AWNINGS)), detail.range(0.9, 1.4)) };
  if (awning) {
    const angle = 0.38;
    const tilt = place(0, 0.3, fasciaZ - 0.1).multiply(rotateX(-angle));
    if (shows(depth)) {
      b.add('paint', box(width, depth, 0.06, cloth), tilt.clone().multiply(place(0, depth / 2, 0)));
    }
    if (shows(0.25)) {
      const y = 0.3 + depth * Math.cos(angle);
      const z = fasciaZ - 0.1 - depth * Math.sin(angle);
      b.add('paint', box(width, 0.04, 0.28, cloth), place(0, y, z - 0.26));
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
  const face = bladePaint(scale(color, strength), width * 0.55, random.seed(), width, height);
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
