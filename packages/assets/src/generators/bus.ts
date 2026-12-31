import { rotateX, signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import type { Polygon, Vec2 } from '../kit/polygon.ts';
import { roundRect } from '../kit/polygon.ts';
import { box, cylinder, extrude, loft } from '../kit/shapes.ts';
import type { Doorway, VehicleModel } from './doors.ts';
import {
  assemble,
  besideDoors,
  bodyWithDoorways,
  doorwayInterior,
  doorwayShell,
  leafWidth,
} from './doors.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { busFar } from './bus-far.ts';
import {
  BUS_LENGTH,
  CLEARANCE,
  DOOR_HEIGHT,
  DOOR_WIDTH,
  GLASS_FROM,
  GLASS_TO,
  HEIGHT,
  LINE_COLORS,
  NOSE,
  TAIL,
} from './bus-shape.ts';

export { LINE_COLORS };
import { hazardLamps } from './hazards.ts';

/** Line colours a bus can carry; the visor, sweep and roof line are in it. */

export interface BusOptions {
  readonly seed: number;
  /** Metres; 12 for the standard bus. */
  readonly length?: number;
  readonly lineColor?: number;
  /** How many doors; two when missing, the layout the game boards. */
  readonly doors?: 2 | 3;
  /** Close-up build: smoother forms and every small part (see bus()). */
  readonly ultra?: boolean;
  /** Rounder tyres than standard (12 sides, 16 here). */
  readonly high?: boolean;
}

const WIDTH = 2.55;

/**
 * The body's heights, bottom to top, and at each: its half width, how far
 * the nose is set back from the front end (the screen's rake), and how far
 * the tail is set back from the rear end. The bus is built as slices of
 * these: the tumblehome above the glass, the rounded roof shoulder.
 */
const LEVELS = [0.32, 0.55, 1.1, 1.8, 2.5, 2.85, 2.96, 3.05];
const HALF_W = [1.2, 1.275, 1.275, 1.268, 1.245, 1.15, 1.0, 0.8];
const NOSE_BACK = [0.06, 0.0, 0.1, 0.4, 0.62, 0.72, 0.76, 0.79];
const TAIL_BACK = [0.1, 0.03, 0.0, 0.0, 0.06, 0.2, 0.3, 0.4];
/** How much narrower the end face is than the side wall, per level. */
const TAPER = [0.2, 0.12, 0.1, 0.14, 0.1, 0.06, 0.04, 0.02];
const NOSE_SIGN_FROM = 2.08;
const NOSE_SIGN_TO = 2.46;
const DEST_FROM = 2.54;
const DEST_TO = 2.8;

/** The body's half width at height z. */
function halfWidthAt(z: number): number {
  const i = Math.max(0, Math.min(LEVELS.length - 2, LEVELS.findIndex((l) => l > z) - 1));
  const z0 = LEVELS[i] ?? 0;
  const z1 = LEVELS[i + 1] ?? 1;
  const t = Math.max(0, Math.min(1, (z - z0) / (z1 - z0)));
  return (HALF_W[i] ?? 1) + ((HALF_W[i + 1] ?? 1) - (HALF_W[i] ?? 1)) * t;
}

/** Plan outline of one end slice: straight back edge at x0, rounded front corners at xe. */
function endRing(x0: number, xe: number, w: number, wf: number, rc: number): Vec2[] {
  const corner = (p: Vec2, c: Vec2, n: Vec2): Vec2[] => {
    const lp = Math.hypot(p[0] - c[0], p[1] - c[1]);
    const ln = Math.hypot(n[0] - c[0], n[1] - c[1]);
    const r = Math.min(rc, 0.45 * lp, 0.45 * ln);
    const a: Vec2 = [c[0] + ((p[0] - c[0]) / lp) * r, c[1] + ((p[1] - c[1]) / lp) * r];
    const b: Vec2 = [c[0] + ((n[0] - c[0]) / ln) * r, c[1] + ((n[1] - c[1]) / ln) * r];
    const out: Vec2[] = [];
    for (let k = 0; k <= 3; k++) {
      const t = k / 3;
      const u = 1 - t;
      out.push([
        u * u * a[0] + 2 * u * t * c[0] + t * t * b[0],
        u * u * a[1] + 2 * u * t * c[1] + t * t * b[1],
      ]);
    }
    return out;
  };
  const a: Vec2 = [x0, -w];
  const c1: Vec2 = [xe, -wf];
  const c2: Vec2 = [xe, wf];
  const d: Vec2 = [x0, w];
  return [a, ...corner(a, c1, c2), ...corner(c1, c2, d), d];
}

/** Ring edges, by index: 0 side, 1-3 right corner, 4 flat face, 5-7 left corner, 8 side, 9 back. */
type Ring = readonly Vec2[];

function nosering(i: number, x0: number, half: number): Ring {
  const w = HALF_W[i] ?? 1;
  return endRing(x0, half - (NOSE_BACK[i] ?? 0), w, w - (TAPER[i] ?? 0), 0.62);
}

function tailRing(i: number, x0: number, half: number): Ring {
  const w = HALF_W[i] ?? 1;
  const ring = endRing(-x0, half - (TAIL_BACK[i] ?? 0), w, w - (TAPER[i] ?? 0) * 0.8, 0.55);
  // Mirrored to the rear and turned round, so it stays counter-clockwise.
  return ring.map(([x, y]): Vec2 => [-x, y]).reverse();
}

/** The ring at any height, between the levels. */
function ringAt(rings: readonly Ring[], z: number): Ring {
  const i = Math.max(0, Math.min(LEVELS.length - 2, LEVELS.findIndex((l) => l > z) - 1));
  const z0 = LEVELS[i] ?? 0;
  const z1 = LEVELS[i + 1] ?? 1;
  const t = Math.max(0, Math.min(1, (z - z0) / (z1 - z0)));
  const a = rings[i] ?? [];
  const b = rings[i + 1] ?? [];
  return a.map(([x, y], k): Vec2 => {
    const [bx, by] = b[k] ?? [x, y];
    return [x + (bx - x) * t, y + (by - y) * t];
  });
}

/**
 * A skin laid just over some edges of an end, between two heights: along
 * the fraction t0..t1 of each edge, pushed `off` metres outwards.
 */
function endSkin(
  mesh: MeshData,
  rings: readonly Ring[],
  edges: readonly number[],
  z0: number,
  z1: number,
  off: number,
  paint: Paint,
  t0 = 0,
  t1 = 1,
): void {
  const at = (ring: Ring, i: number, t: number, z: number): Vec3 => {
    // Push outwards from the centre of this very slice, not of some other height.
    const cx = ring.reduce((sum, p) => sum + p[0], 0) / ring.length;
    const cy = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
    const p = ring[i] ?? [0, 0];
    const q = ring[(i + 1) % ring.length] ?? [0, 0];
    let x = p[0] + (q[0] - p[0]) * t;
    let y = p[1] + (q[1] - p[1]) * t;
    const len = Math.hypot(x - cx, y - cy) || 1;
    // Skins sit a little proud of the body so they never fight with it.
    x += ((x - cx) / len) * (off + 0.02);
    y += ((y - cy) / len) * (off + 0.02);
    return [x, y, z];
  };
  // One band per slice of the body it crosses, so it follows the shoulders.
  const stops = [z0, ...LEVELS.filter((l) => l > z0 && l < z1), z1];
  for (let s = 0; s + 1 < stops.length; s++) {
    const za = stops[s] ?? z0;
    const zb = stops[s + 1] ?? z1;
    const lo = ringAt(rings, za);
    const hi = ringAt(rings, zb);
    for (const e of edges) {
      mesh.quad(at(lo, e, t0, za), at(lo, e, t1, za), at(hi, e, t1, zb), at(hi, e, t0, zb), paint);
    }
  }
}

/** A skin along a side of the straight body, from x0 to x1 and z0 to z1, following the tumblehome. */
function sideSkin(
  mesh: MeshData,
  side: 1 | -1,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  off: number,
  paint: Paint,
): void {
  const stops = [z0, ...LEVELS.filter((l) => l > z0 && l < z1), z1];
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i] ?? z0;
    const b = stops[i + 1] ?? z1;
    const ya = side * (halfWidthAt(a) + off);
    const yb = side * (halfWidthAt(b) + off);
    if (side < 0) {
      mesh.quad([x0, ya, a], [x1, ya, a], [x1, yb, b], [x0, yb, b], paint);
    } else {
      mesh.quad([x1, ya, a], [x0, ya, a], [x0, yb, b], [x1, yb, b], paint);
    }
  }
}

export interface BusPictureOptions extends BusOptions {
  /** How far open the doors are drawn, 0 shut to 1 open. */
  readonly open?: number;
  /** `high` adds the interior seen through open doors. */
  readonly detail?: 'ultra' | 'high' | 'standard' | 'low' | 'lowest';
}

/**
 * The standard city bus, facing +x, centred on the origin at road level,
 * as one build (see busModel for the parts the game moves).
 */
export function bus(options: BusPictureOptions): AssetBuild {
  if (options.detail === 'low' || options.detail === 'lowest') {
    return busFar(options.seed, options.lineColor, options.detail === 'lowest');
  }
  const ultra = options.detail === 'ultra';
  return assemble(
    busModel({ ...options, ultra, high: options.detail === 'high' }),
    options.open ?? 0,
    (options.detail === 'high' || ultra) && (options.open ?? 0) > 0,
  );
}

/**
 * The standard city bus, facing +x, centred on the origin at road level.
 * A battery-electric low-floor bus: a pale body with a little tumblehome,
 * one dark glass band down each side running into a raked, wrapped
 * windscreen, a visor and rear sweep in the line colour, a smooth roof
 * fairing, a destination panel over the screen and a light band across
 * the face. Doors are on the right (-y), for driving on the right: real
 * holes in the body, with their leaves and the interior behind them as
 * models of their own so the game can open them (doors.ts).
 */
export function busModel(options: BusOptions): VehicleModel {
  const random = new Random(options.seed);
  const ultra = options.ultra === true;
  const high = options.high === true;
  const b = new AssetBuilder();
  random.range(11.6, 12.4); // keeps the colour and sign draws as they were
  const length = options.length ?? BUS_LENGTH;
  const lineHex = options.lineColor ?? random.pick(LINE_COLORS);
  const line = srgb(lineHex);
  const half = length / 2;
  const halfWidth = WIDTH / 2;

  // Doors on the right side, clear of the wheel arches.
  random.pick([2, 3, 3]); // keeps the colour and sign draws as they were
  const doors = options.doors ?? 2;
  // Two doors where the sim's walkers board a 12 m bus (boarding.ts BUS_DOOR_AHEAD).
  const doorXs = doors === 3 ? [half - 1.45, 0.2, -half + 2.2] : [half - 1.6, -0.6];
  const doorways: Doorway[] = doorXs.map((x) => ({
    x,
    width: DOOR_WIDTH,
    sill: CLEARANCE + 0.04,
    top: CLEARANCE + 0.04 + DOOR_HEIGHT,
    sides: [-1],
  }));

  random.range(0.8, 0.9);
  const bodyPaint: Paint = { color: scale(line, 0.47) };
  const visor: Paint = { color: scale(line, 0.9) };
  const trim: Paint = { color: srgb(HEX.rubber) };
  const interior = light(0xf0d8b0, random.range(0.4, 0.5));
  const destColor = random.pick([0xffa63d, 0xffa63d, 0xb4ff2b, 0xffffff]);

  // The straight middle: a tumblehome section with a hole at each doorway.
  const frontEnd = half - NOSE;
  const rearEnd = -half + TAIL;
  const cx = (frontEnd + rearEnd) / 2;
  const centreZ = (CLEARANCE + HEIGHT) / 2;
  const right = LEVELS.map((z, i): Vec2 => [HALF_W[i] ?? 1, z - centreZ]);
  const left = LEVELS.map((z, i): Vec2 => [-(HALF_W[i] ?? 1), z - centreZ]).reverse();
  const section: Polygon = [...right, ...left];
  const core = new AssetBuilder();
  bodyWithDoorways(core, {
    section,
    length: frontEnd - rearEnd,
    centreZ,
    bevel: 0,
    paint: bodyPaint,
    doorways: doorways.map((d) => ({ ...d, x: d.x - cx })),
    halfWidth,
  });
  b.include(core.build(), place(cx, 0, 0));

  // The ends: slices from the full section to the sculpted nose and tail.
  const noseRings = LEVELS.map((_, i) => nosering(i, frontEnd, half));
  const tailRings = LEVELS.map((_, i) => tailRing(i, -rearEnd, half));
  const slices = (
    rings: readonly Ring[],
    from = 0,
    to = rings.length,
    paint = bodyPaint,
  ): MeshData =>
    loft(
      rings.slice(from, to).map((polygon, i) => ({ polygon, z: LEVELS[from + i] ?? 0 })),
      paint,
      { top: to === rings.length, bottom: from === 0 },
    );
  // The raked screen is its own dark slice, so it reads as glass rather than a pale slab.
  const screenSlice: Paint = { color: scale(srgb(0x1c2c3e), 0.4) };
  b.add('paint', slices(noseRings, 0, 3));
  b.add('rubber', slices(noseRings, 2, 5, screenSlice));
  b.add('paint', slices(noseRings, 4, noseRings.length));
  b.add('paint', slices(tailRings));

  // Line-colour accents: the visor round the screen, the rear sweep, the nose chin.
  const accent = new MeshData();
  const nose = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  endSkin(accent, noseRings, nose, 2.8, 3.04, 0.012, visor);
  endSkin(accent, noseRings, nose, 0.78, GLASS_FROM, 0.012, visor);
  // The frame round the screen: both sides and a bar under the sign.
  endSkin(accent, noseRings, [1, 7], GLASS_FROM, 2.8, 0.012, visor);
  endSkin(accent, noseRings, [2, 3, 4, 5, 6], 2.5, 2.54, 0.012, visor);
  endSkin(accent, tailRings, [0, 1, 7, 8], 0.6, 2.84, 0.012, visor);
  endSkin(accent, tailRings, nose, 2.8, 3.04, 0.012, visor);
  // The sweep carries on along the flank, rising to the rear.
  for (const side of [-1, 1] as const) {
    const y0 = side * (halfWidthAt(0.6) + 0.012);
    const y1 = side * (halfWidthAt(2.3) + 0.012);
    const x1 = rearEnd + 0.18;
    const x2 = rearEnd + 1.5;
    const pts: Vec3[] = [
      [rearEnd, y0, 0.58],
      [x2, y0, 0.58],
      [x1, y1, 2.3],
      [rearEnd, y1, 2.3],
    ];
    if (side < 0) {
      accent.quad(...(pts as [Vec3, Vec3, Vec3, Vec3]), visor);
    } else {
      accent.quad(
        pts[1] ?? [0, 0, 0],
        pts[0] ?? [0, 0, 0],
        pts[3] ?? [0, 0, 0],
        pts[2] ?? [0, 0, 0],
        visor,
      );
    }
  }
  b.add('paint', accent);

  // Dark glass band: round the nose, along both sides (broken at the doors), round the tail.
  // The raked screens would mirror the sky in the glass material, so they are plain dark.
  const screens = new MeshData();
  const screenPaint: Paint = { color: scale(srgb(0x1c2c3e), 0.4) };
  endSkin(screens, tailRings, [0, 2, 3, 4, 5, 6, 8], 1.45, GLASS_TO, 0.014, screenPaint);
  b.add('paint', screens);
  const lit = new MeshData();
  const mullions = new MeshData();
  const litPaint: Paint = { color: interior };
  for (const side of [-1, 1] as const) {
    for (const [x0, x1] of besideDoors(rearEnd, frontEnd, doorways, side)) {
      sideSkin(lit, side, x0, x1, GLASS_FROM, GLASS_TO, 0.014, litPaint);
      // Dark frit lines along the band's top and bottom edges.
      sideSkin(mullions, side, x0, x1, GLASS_FROM, GLASS_FROM + 0.08, 0.02, trim);
      sideSkin(mullions, side, x0, x1, GLASS_TO - 0.08, GLASS_TO, 0.02, trim);
      // Thin mullions about every 1.6 m between the doors.
      const n = Math.max(1, Math.round((x1 - x0) / 1.6));
      for (let k = 1; k < n; k++) {
        const x = x0 + ((x1 - x0) * k) / n;
        sideSkin(mullions, side, x - 0.05, x + 0.05, GLASS_FROM, GLASS_TO, 0.02, trim);
      }
    }
  }
  b.add('cabin', lit);
  b.add('rubber', mullions);
  // Door frames: flat outlines round each opening, then the lit ceiling and far wall.
  const frameQuads = new MeshData();
  for (const d of doorways) {
    const y = -(halfWidth + 0.03);
    const x0 = d.x - d.width / 2;
    const x1 = d.x + d.width / 2;
    const f = 0.06;
    for (const [a, c, z0, z1] of [
      [x0 - f, x0, d.sill, d.top],
      [x1, x1 + f, d.sill, d.top],
      [x0 - f, x1 + f, d.top, d.top + f],
    ] as const) {
      frameQuads.quad([c, y, z0], [a, y, z0], [a, y, z1], [c, y, z1], trim);
    }
  }
  b.add('rubber', frameQuads);
  doorwayShell(
    b,
    doorways.map((d) => ({ ...d, sides: [] })),
    halfWidth,
    interior,
    'cabin',
  );
  doorwayLights(b, doorways, halfWidth, interior);

  // Skirts: dark trim low on both sides (broken at doors), and wheel arches.
  const skirts = new MeshData();
  for (const side of [-1, 1] as const) {
    for (const [x0, x1] of besideDoors(rearEnd, frontEnd, doorways, side)) {
      sideSkin(skirts, side, x0, x1, CLEARANCE, 0.55, 0.012, trim);
    }
  }
  endSkin(skirts, noseRings, [1, 2, 3, 4, 5, 6, 7], 0.36, 0.76, 0.012, trim);
  endSkin(skirts, tailRings, [2, 3, 4, 5, 6], 0.36, 0.6, 0.012, trim);
  b.add('rubber', skirts);

  // Destination panels: a large dark LED panel over the screen, one by the front door, one behind.
  const panels = new MeshData();
  const signs = new MeshData();
  const panel: Paint = { color: srgb(HEX.rubber) };
  // On the nose the sign sits across the top of the screen, below the frame bar.
  endSkin(panels, noseRings, [3, 4, 5], NOSE_SIGN_FROM, NOSE_SIGN_TO, 0.06, panel);
  endSkin(panels, tailRings, [3, 4, 5], DEST_FROM, DEST_TO, 0.014, panel);
  sideSkin(panels, -1, half - 3.6, half - 2.4, DEST_FROM, DEST_TO, 0.012, panel);
  b.add('rubber', panels);
  // Nose sign: lit dashes for the text, as plain glow so they always show.
  const dashes = new MeshData();
  const dashPaint: Paint = { color: light(destColor, 1.6) };
  const mid = (NOSE_SIGN_FROM + NOSE_SIGN_TO) / 2;
  for (const [a, w] of [
    [0.1, 0.1],
    [0.23, 0.2],
    [0.47, 0.12],
    [0.62, 0.24],
  ] as const) {
    endSkin(dashes, noseRings, [4], mid - 0.05, mid + 0.05, 0.08, dashPaint, a, a + w);
  }
  b.add('glow', dashes);
  endSkin(
    signs,
    tailRings,
    [4],
    DEST_FROM + 0.04,
    DEST_TO - 0.04,
    0.022,
    signPaint(light(destColor, 3.5), 0.2, random.seed()),
    0.3,
    0.7,
  );
  sideSkin(
    signs,
    -1,
    half - 3.5,
    half - 2.5,
    DEST_FROM + 0.03,
    DEST_TO - 0.03,
    0.02,
    signPaint(light(destColor, 3.5), 0.18, random.seed()),
  );
  b.add('sign', signs);

  // Light signature: a thin LED band across the face under the screen, compact
  // headlamp clusters low in each corner, a red tail band and corner lamps.
  const lamps = new MeshData();
  endSkin(lamps, noseRings, [2, 3, 4, 5, 6], 0.93, 1.0, 0.02, { color: light(HEX.led, 6) });
  endSkin(lamps, noseRings, [1, 2], 0.62, 0.8, 0.02, { color: light(HEX.led, 9) });
  endSkin(lamps, noseRings, [6, 7], 0.62, 0.8, 0.02, { color: light(HEX.led, 9) });
  endSkin(lamps, tailRings, [3, 4, 5], 0.92, 0.98, 0.02, { color: light(0xff1a2a, 4) });
  endSkin(lamps, tailRings, [2], 0.7, 1.7, 0.02, { color: light(0xff1a2a, 3) });
  endSkin(lamps, tailRings, [6], 0.7, 1.7, 0.02, { color: light(0xff1a2a, 3) });
  b.add('glow', lamps);
  // Night glow in the line colour: a stripe low on the flanks and the tail.
  const neon = new MeshData();
  const neonPaint: Paint = { color: light(lineHex, 2.6) };
  for (const side of [-1, 1] as const) {
    for (const [x0, x1] of besideDoors(rearEnd, frontEnd, doorways, side)) {
      // Broken at each wheel arch so the glow never shows inside a wheel opening.
      let from = Math.max(x0, rearEnd + 1.5);
      const arches = [-half + 3.4, half - 2.7].filter((x) => x + 0.75 > from && x - 0.75 < x1);
      for (const x of arches) {
        if (x - 0.75 > from) sideSkin(neon, side, from, x - 0.75, 0.55, 0.72, 0.016, neonPaint);
        from = Math.max(from, x + 0.75);
      }
      if (x1 > from) sideSkin(neon, side, from, x1, 0.55, 0.72, 0.016, neonPaint);
    }
  }
  endSkin(neon, tailRings, [2, 3, 4, 5, 6], 0.6, 0.6 + 0.16999999999999993, 0.016, neonPaint);

  b.add('glow', neon);
  b.light({ position: [half + 1.5, 0, 0.8], color: light(HEX.led, 1), intensity: 150, range: 20 });

  // The roof: one compact rounded pod (HVAC and battery) in the front third, and a
  // glowing line-colour strip running from the pod back to the tail.
  const podLength = 2.8;
  const podX = frontEnd - 1 - podLength / 2;
  const pod = loft(
    [
      { polygon: roundRect(podLength, 1.5, 0.5, ultra ? 5 : 2), z: HEIGHT - 0.02 },
      { polygon: roundRect(podLength - 0.3, 1.3, 0.45, ultra ? 5 : 2), z: HEIGHT + 0.13 },
      { polygon: roundRect(podLength - 1.0, 0.95, 0.4, ultra ? 5 : 2), z: HEIGHT + 0.25 },
    ],
    bodyPaint,
    { top: true },
  );
  b.add('paint', pod, place(podX, 0, 0));
  // Ultra sets the strip down between two raised rails, like a channel.
  const roofZ = HEIGHT + (ultra ? 0.005 : 0.015);
  const roofLine = new MeshData();
  const roofPaint: Paint = { color: light(lineHex, 3) };
  const stripX0 = rearEnd + 0.5;
  const stripX1 = podX - podLength / 2 + 0.1;
  roofLine.quad(
    [stripX0, -0.07, roofZ],
    [stripX1, -0.07, roofZ],
    [stripX1, 0.07, roofZ],
    [stripX0, 0.07, roofZ],
    roofPaint,
  );
  b.add('glow', roofLine);

  // Wheels: tyre and hub, front axle and rear axle, each under a deep arch.
  const tyre: Paint = { color: srgb(HEX.rubber) };
  const hub: Paint = { color: srgb(0xc4ccd4) };
  const rim: Paint = { color: srgb(0xaab2bb) };
  const arch = archPlate(0.58, 0.46, trim, ultra ? 6 : 4);
  for (const x of [half - 2.7, -half + 3.4]) {
    for (const side of [-1, 1]) {
      const at = place(x, side * (WIDTH / 2 + 0.01), 0.5).multiply(rotateX((side * Math.PI) / 2));
      if (ultra) {
        // Real tyres: a round carcass, a hub, a bright rim ring and a cap.
        b.add('rubber', cylinder(0.5, 0.3, tyre, 24), at);
        b.add('metal', cylinder(0.3, 0.32, hub, 16), at);
        b.add('paint', cylinder(0.34, 0.05, rim, 16), at.clone().multiply(place(0, 0, -0.03)));
        b.add('paint', cylinder(0.12, 0.05, rim, 8), at.clone().multiply(place(0, 0, -0.1)));
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2;
          const lug = place(Math.cos(a) * 0.23, Math.sin(a) * 0.23, -0.1);
          b.add('rubber', cylinder(0.025, 0.04, tyre, 5), at.clone().multiply(lug));
        }
      } else {
        b.add('rubber', cylinder(0.5, 0.3, tyre, high ? 16 : 12), at);
        const hubFace = new MeshData();
        const hy = side * (WIDTH / 2 + 0.03);
        const ring: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map((k): Vec3 => [
          x + Math.cos((k / 8) * Math.PI * 2) * 0.3,
          hy,
          0.5 + Math.sin((k / 8) * Math.PI * 2) * 0.3,
        ]);
        const p = side < 0 ? ring : [...ring].reverse();
        const [p0, p1, p2, p3, p4, p5, p6, p7] = p as [
          Vec3,
          Vec3,
          Vec3,
          Vec3,
          Vec3,
          Vec3,
          Vec3,
          Vec3,
        ];
        hubFace.quad(p0, p1, p2, p7, hub);
        hubFace.quad(p7, p2, p3, p6, hub);
        hubFace.quad(p6, p3, p4, p5, hub);
        b.add('metal', hubFace);
      }
      b.add(
        'rubber',
        arch,
        place(x, side < 0 ? -(halfWidth - 0.01) : halfWidth + 0.04, 0.5).multiply(
          rotateX(Math.PI / 2),
        ),
      );
    }
  }
  if (ultra) {
    // Close-up parts: everything that only shows from a few metres.
    const dark: Paint = { color: srgb(HEX.rubber) };
    // Sculpted light bar and lamp clusters: frames, dividers and a lens rim.
    const frames = new MeshData();
    endSkin(frames, noseRings, [2, 3, 4, 5, 6], 0.9, 0.93, 0.03, dark);
    endSkin(frames, noseRings, [2, 3, 4, 5, 6], 1.0, 1.03, 0.03, dark);
    for (const edges of [
      [1, 2],
      [6, 7],
    ]) {
      endSkin(frames, noseRings, edges, 0.58, 0.62, 0.03, dark);
      endSkin(frames, noseRings, edges, 0.8, 0.84, 0.03, dark);
    }
    // Door seams: dark lines round each doorway and a header line.
    for (const d of doorways) {
      const top = d.top;
      for (const sx of [-1, 1]) {
        const xs = d.x + (sx * (d.width + 0.04)) / 2;
        sideSkin(frames, -1, xs - 0.008, xs + 0.008, d.sill, top + 0.03, 0.018, dark);
      }
      sideSkin(
        frames,
        -1,
        d.x - d.width / 2 - 0.03,
        d.x + d.width / 2 + 0.03,
        top + 0.012,
        top + 0.03,
        0.018,
        dark,
      );
    }
    // Panel lines: upright joints on the lower body and the skirt.
    for (const side of [-1, 1] as const) {
      for (const [x0, x1] of besideDoors(rearEnd, frontEnd, doorways, side)) {
        const n = Math.max(1, Math.round((x1 - x0) / 1.3));
        for (let k = 1; k < n; k++) {
          const x = x0 + ((x1 - x0) * k) / n;
          sideSkin(frames, side, x - 0.008, x + 0.008, 0.72, GLASS_FROM, 0.016, dark);
        }
        sideSkin(frames, side, x0 + 0.1, x1 - 0.1, 0.73, 0.745, 0.016, dark);
      }
    }
    b.add('rubber', frames);
    // Rear diffuser: fins under the bumper, and a lamp cluster with a reverse lamp.
    for (let k = -1; k <= 1; k++) {
      b.add('rubber', box(0.14, 0.035, 0.2, dark), place(-half + 0.09, k * 0.6, 0.34));
    }
    b.add('rubber', box(0.16, 1.9, 0.03, dark), place(-half + 0.09, 0, 0.32));
    const rear = new MeshData();
    for (const edge of [2, 6]) {
      endSkin(rear, tailRings, [edge], 0.66, 0.7, 0.03, dark);
      endSkin(rear, tailRings, [edge], 1.74, 1.78, 0.03, dark);
      endSkin(rear, tailRings, [edge], 0.7, 1.74, 0.06, dark, 0.46, 0.5);
    }
    b.add('rubber', rear);
    const rearGlow = new MeshData();
    for (const [a, c] of [
      [0.12, 0.26],
      [0.74, 0.88],
    ] as const) {
      endSkin(rearGlow, tailRings, [4], 0.46, 0.56, 0.06, { color: light(0xff1a2a, 2.5) }, a, c);
    }
    b.add('glow', rearGlow);
    // Recessed roof neon: two flush rails either side of the line.
    const railLen = stripX1 - stripX0;
    for (const y of [-0.1, 0.1]) {
      b.add(
        'paint',
        box(railLen, 0.025, 0.035, bodyPaint),
        place((stripX0 + stripX1) / 2, y, HEIGHT - 0.03),
      );
    }
  }
  return {
    body: b.build(),
    leaf: busLeaf(leafWidth(DOOR_WIDTH), DOOR_HEIGHT - 0.02, interior, bodyPaint),
    interior: doorwayInterior(doorways, halfWidth, interior, 'cabin'),
    doorways,
    halfWidth,
  };
}

/** One door leaf: a body-coloured slab with a glass pane on both faces. */
function busLeaf(width: number, height: number, glass: Vec3, paint: Paint): AssetBuild {
  const b = new AssetBuilder();
  const depth = 0.05;
  const frame: Paint = { color: srgb(HEX.rubber) };
  b.add('rubber', box(width, depth, height, frame), place(0, 0, 0));
  const pane = new MeshData();
  const kick = new MeshData();
  const panel = GLASS_FROM - CLEARANCE - 0.04;
  const x = width / 2 - 0.06;
  for (const s of [-1, 1]) {
    const y = s * (depth / 2 + 0.002);
    const q = (mesh: MeshData, z0: number, z1: number, x1: number, p: Paint): void => {
      const pts: Vec3[] = [
        [-x1, y, z0],
        [x1, y, z0],
        [x1, y, z1],
        [-x1, y, z1],
      ];
      const [a0, a1, a2, a3] = (s > 0 ? [pts[1], pts[0], pts[3], pts[2]] : pts) as [
        Vec3,
        Vec3,
        Vec3,
        Vec3,
      ];
      mesh.quad(a0, a1, a2, a3, p);
    };
    q(pane, panel, height - 0.06, x, { color: glass });
    q(kick, 0, panel - 0.02, width / 2, paint);
  }
  b.add('cabin', pane);
  b.add('paint', kick);
  return b.build();
}

/** The lit ceiling strip and far-wall window seen through an open doorway. */
function doorwayLights(
  b: AssetBuilder,
  doorways: readonly Doorway[],
  halfWidth: number,
  interior: Vec3,
): void {
  const ceiling = new MeshData();
  const wall = new MeshData();
  for (const d of doorways) {
    const x0 = d.x - d.width / 2;
    const x1 = d.x + d.width / 2;
    const w = halfWidth - 0.2;
    const zc = d.top - 0.04;
    // Under side of the ceiling light (faces down), then the far wall's pane (faces the door).
    ceiling.quad(
      [d.x - 0.125, -w, zc],
      [d.x - 0.125, w, zc],
      [d.x + 0.125, w, zc],
      [d.x + 0.125, -w, zc],
      {
        color: scale(interior, 2.2),
      },
    );
    const y = halfWidth - 0.08;
    wall.quad(
      [x1, y, d.top - 1.15],
      [x0, y, d.top - 1.15],
      [x0, y, d.top - 0.15],
      [x1, y, d.top - 0.15],
      {
        color: scale(interior, 0.8),
      },
    );
  }
  b.add('glow', ceiling);
  b.add('cabin', wall);
}

/** A wheel arch as a thin half ring in the xy plane around the origin, 0.05 thick along z. */
function archPlate(outer: number, inner: number, paint: Paint, steps: number): MeshData {
  const pts: Vec2[] = [];
  const from = (-15 * Math.PI) / 180;
  const to = Math.PI - from;
  for (let i = 0; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    pts.push([Math.cos(a) * outer, Math.sin(a) * outer]);
  }
  for (let i = steps; i >= 0; i--) {
    const a = from + ((to - from) * i) / steps;
    pts.push([Math.cos(a) * inner, Math.sin(a) * inner]);
  }
  return extrude(pts, 0.05, paint, { bevel: 0 });
}

/** A bus `length` metres long's hazard lights, front and back (see hazardLamps). */
export function busHazards(length: number): MeshData {
  return hazardLamps(length / 2 + 0.005, WIDTH, CLEARANCE, [1, -1]);
}
