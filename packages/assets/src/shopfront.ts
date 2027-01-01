/**
 * A shopfront: the opening, fascia, door and awning of a ground-floor shop,
 * for the tenement and midrise generators.
 */
import type { Vec3 } from './kit/mesh.ts';
import { MeshData } from './kit/mesh.ts';
import type { Paint } from './kit/mesh.ts';
import { AssetBuilder, place } from './kit/build.ts';
import { box } from './kit/shapes.ts';
import { shows, showsGlow, showsLine } from './kit/detail.ts';
import { HEX, light, scale, srgb } from './palette.ts';
import { Random } from './random.ts';
import type { AssetBuild } from './kit/build.ts';
import type { FocalSign, SignRole } from './signage.ts';
import { clubDoor, marquee, pharmacyCross } from './focal.ts';
import { SIGN_LIT_SHARE, METAL, bladeSign, faceLight, rotateX, signPaint } from './components.ts';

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
 *
 * A `focal` sign takes the frontage's bright part (see signage.ts): a pharmacy
 * is a cool white room with a lit cross in place of the blade, a cinema has a
 * marquee over its entrance in place of the awning, a club is dark but for a
 * very bright door. `accent` is its colour.
 */
export function shopfront(
  random: Random,
  width: number,
  height: number,
  signColor: Vec3,
  detail: Random,
  role: SignRole = 'fascia',
  bladeMax = 0,
  focal?: FocalSign,
  accent: Vec3 = signColor,
): AssetBuild {
  const b = new AssetBuilder();
  const wasOpen = random.chance(0.75);
  const rolledOpen = wasOpen || detail.chance(0.6);
  // The plan decides: open unless it is shuttered.
  const open = role !== 'shuttered' && role !== 'none';
  // Shops open before draw from the building's stream as they did; newly open ones from detail.
  const room0 = wasOpen ? random : detail;
  // A lit fascia reads from above as a band: a little taller than a plain one.
  const banded = role === 'fascia' || role === 'blade';
  const fasciaH = banded ? Math.min(1, height * 0.25) : Math.min(0.7, height * 0.18);
  const openingH = height - fasciaH - 0.5;
  // The glass stands 0.3 m in front of the room: past where that depth shows,
  // the lit room is all there is.
  const glazed = shows(0.3);
  // The door: at one end or in the middle, 1 m wide, where the shop is wide enough.
  const doorW = 1.05;
  const hasDoor = width > 2.6;
  const doorX = hasDoor ? detail.pick([-1, 1]) * (width / 2 - doorW / 2 - 0.25) : 0;
  const kind = detail.pick(['goods', 'goods', 'rail', 'cafe'] as const);
  // A pharmacy is never a café bar; the rolls above and below stay as they were.
  const look = focal === 'pharmacy' && kind === 'cafe' ? 'goods' : kind;
  const pharmacy = focal === 'pharmacy';
  const club = focal === 'club';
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
    const mood = pharmacy
      ? 'cool'
      : role === 'warm'
        ? 'warm'
        : role === 'quiet' && rolledMood === 'cool'
          ? 'dim'
          : rolledMood;
    // A low-key room gives a little less light than a bright one.
    // A warm front glows brighter than an open shop on its own would; a quiet one stays visibly lit.
    // A pharmacy is the brightest white room of its street, a club's front is dark.
    const gain = pharmacy ? 1.7 : club ? 0.12 : role === 'quiet' ? 0.8 : role === 'warm' ? 1.45 : 1;
    const roomCap = pharmacy ? 1.6 : role === 'warm' ? 1.7 : ROOM_CAP;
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
      pane(width - 0.4, openingH, { color: capped(scale(room, deep ? 0.08 : 0.5), roomCap) }),
      place(0, back, 0.5),
    );
    // The room spills onto the pavement through the glass: warm, and weaker
    // than its face, as shelves and the glass take their share.
    b.light(
      faceLight(
        [0, 0.05, 0.5 + openingH / 2],
        [0, 1, 0],
        width - 0.4,
        openingH,
        fill,
        pharmacy ? 3 : role === 'warm' ? 3 : 1,
        0.3,
      ),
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
          pane(item.w, item.h, { color: club ? scale(item.color, 0.12) : item.color }),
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
    if (deep && look === 'cafe') {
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
    const deskZ = look === 'goods' ? 0.85 : look === 'cafe' ? 1.05 : 0.5;
    const shown = deep && shows(0.15);
    const counter: Paint = { color: srgb(mood === 'cool' ? 0x3a4448 : 0x241812) };
    if (shown && look !== 'rail') {
      const w = span;
      const x = left + w / 2 + (hasDoor && doorX < 0 ? doorW : 0);
      b.add('paint', box(w, 0.4, deskZ - 0.5, counter), place(x, -0.3, 0.5));
    }
    if (shown && look === 'rail' && showsLine(0.03)) {
      const x = left + span / 2 + (hasDoor && doorX < 0 ? doorW : 0);
      b.add('metal', box(span, 0.03, 0.03, METAL), place(x, -0.35, 0.5 + 1.5));
    }
    for (const g of goods) {
      if (!shown || look === 'cafe') {
        break;
      }
      const x = left + g.x + g.w / 2 + (hasDoor && doorX < 0 ? doorW : 0);
      const z = look === 'rail' ? 2 - g.h : deskZ;
      // Goods stand at staggered depths, each a face toward the glass.
      b.add(
        g.lit ? 'glow' : 'paint',
        pane(g.w, g.h, { color: club && g.lit ? scale(g.color, 0.12) : g.color }),
        place(x, -0.15 - g.d, z),
      );
    }
    if (shown && look === 'cafe') {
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
    if (hasDoor && showsGlow(doorW - 0.2, 2.1) && !club) {
      b.add('glow', pane(doorW - 0.2, 2.1, { color: scale(room, 0.75) }), place(doorX, 0.04, 0.05));
    }
    // A club's door: its own colour in a bright surround, and a pool on the pavement.
    if (club) {
      b.include(clubDoor(doorW, accent), place(hasDoor ? doorX : 0, 0.05, 0));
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
  const rolledW = width * random.range(0.55, 0.9);
  // A lit fascia runs nearly the shop's width, so neighbours join into a band.
  const signW = banded ? width * 0.94 : rolledW;
  // The hottest boards are held back a little: a run of them must not clip.
  const rolledStrength = random.range(3.5, 5.4);
  // The street plan sets how bright the fascia is: full where it is the block's
  // lit sign, a faint band on a warm front, low on a quiet one, and none on a
  // shuttered shop, whose board stays dark.
  // A focal sign takes the frontage's brightness: its fascia is a dim board.
  const signStrength = club
    ? rolledStrength * 0.06
    : focal !== undefined
      ? rolledStrength * 0.35
      : role === 'warm'
        ? rolledStrength * 0.4
        : role === 'quiet'
          ? rolledStrength * 0.5
          : rolledStrength;
  const fasciaColor = focal === undefined ? signColor : accent;
  const signSeed = random.seed();
  // The board's form, from its own stream: a full box, letters on a slimmer
  // board, or a tube-thin strip, so neighbouring strips differ in height and
  // width and not only in colour.
  const formRoll = new Random(signSeed * 29 + 3);
  const form = formRoll.pick(['box', 'box', 'letters', 'letters', 'tube'] as const);
  const signH =
    fasciaH * 0.7 * (form === 'box' ? 1 : form === 'letters' ? formRoll.range(0.55, 0.8) : 0.32);
  const signPaintFace = signPaint(scale(fasciaColor, signStrength), signH * 0.79, signSeed);
  const formW = banded ? signW : signW * (form === 'box' ? 1 : formRoll.range(0.7, 1));
  if (open) {
    // The sign lights the street at every level, drawn or not, so the light
    // stays put as finer tiles arrive.
    b.light(
      faceLight(
        [0, 0.34, fasciaZ + fasciaH * 0.5],
        [0, 1, 0],
        formW,
        signH,
        fasciaColor,
        signStrength,
        banded ? 0.55 : SIGN_LIT_SHARE,
      ),
    );
    if (showsGlow(formW, signH)) {
      b.add(
        'sign',
        box(formW, 0.04, signH, signPaintFace),
        place(0, 0.32, fasciaZ + (fasciaH - signH) / 2),
      );
    }
    // A lit fascia has a tube of the quarter's colour along its top and foot, so
    // from above a run of them is one band of colour.
    if (banded && showsGlow(width, 0.08)) {
      const tube: Paint = { color: capped(scale(fasciaColor, signStrength * 0.9), 5) };
      b.add('glow', box(width - 0.1, 0.06, 0.1, tube), place(0, 0.3, fasciaZ + 0.02));
      // The top is a deep cap, lit on its upper face, so a run of fascias shows from above.
      b.add('glow', box(width - 0.1, 0.44, 0.06, tube), place(0, 0.2, fasciaZ + fasciaH));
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
  if (pharmacy) {
    const side = doorX < 0 ? -1 : 1;
    b.include(
      pharmacyCross(accent),
      place(hasDoor ? side * (width / 2 - 0.05) : 0, 0.3, fasciaZ + fasciaH + 1.1),
    );
  } else if (role === 'blade' && bladeMax > 2.5) {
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
  // A cinema's marquee stands where the awning would.
  if (focal === 'cinema') {
    b.include(marquee(new Random(signSeed * 41 + 5), width, accent), place(0, 0, fasciaZ - 0.75));
  }
  if (awning && focal !== 'cinema' && !club) {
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
    // A warm front lights its awning: a glowing edge and underside, and a pool on the pavement.
    if (open && role === 'warm') {
      const amber = light(0xffb060, 1);
      const y = 0.3 + depth * Math.cos(angle);
      const z = fasciaZ - 0.1 - depth * Math.sin(angle);
      if (showsGlow(width, 0.06)) {
        b.add(
          'glow',
          box(width - 0.1, 0.06, 0.07, { color: scale(amber, 1.5) }),
          place(0, y + 0.01, z - 0.3),
        );
      }
      if (showsGlow(width, depth * 0.5)) {
        b.add(
          'glow',
          box(width - 0.1, depth - 0.1, 0.02, { color: scale(amber, 0.8) }),
          tilt.clone().multiply(place(0, depth / 2, -0.07)),
        );
      }
      b.light(faceLight([0, y, z - 0.3], [0, 0.55, -0.83], width, depth, amber, 6, 0.6));
    }
  }
  return b.build();
}
