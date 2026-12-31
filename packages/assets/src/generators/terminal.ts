import { Matrix4 } from 'three';
import { antenna } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import { shows, showsGlow, showsLine, sides } from '../kit/detail.ts';
import type { Paint } from '../kit/mesh.ts';
import type { Vec2 } from '../kit/polygon.ts';
import { alongEdge, edgeLength, edgeNormal, inset } from '../kit/polygon.ts';
import { box, cylinder, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { BuildingInput } from './building.ts';
import { AssetBuilder, blank, facadePaint, place, safeInset, sampleLot } from './building.ts';
import { signPaint } from '../components.ts';

const DARK = srgb(0x1a1d23);
const STEEL = srgb(0x3a3f47);

/**
 * An airport terminal. The hall stands at the airside (back) of its lot:
 * a lit glass curtain wall with mullions and a floor transom, a shallow
 * barrel roof with a deep overhang, skylights and plant, and gate stubs on
 * legs reaching toward the apron. The landside has a kerb canopy under a
 * name sign. A control
 * tower stands at one end. Modelled in a frame on the middle of the front
 * edge: x along it, y out toward the road, -y toward the airfield.
 */
export function terminal(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const yard = safeInset(input.footprint, 2, 4);
  const lot = yard > 0 ? inset(input.footprint, yard) : input.footprint;
  const front = input.front;
  const width = edgeLength(lot, front);

  // How deep the lot runs back from the front edge.
  const [ax, ay] = alongEdge(lot, front, 0);
  const [nx, ny] = edgeNormal(lot, front);
  const depth = Math.max(...lot.map(([x, y]) => (ax - x) * nx + (ay - y) * ny));

  const frame = edgeFrame(lot, front, 0.5, 0, 0);
  /** A part placed in the lot's frame. */
  const at = (x: number, y: number, z: number, rot = 0): Matrix4 =>
    frame.clone().multiply(place(x, y, z, rot));

  // The hall: against the airside end, leaving room for gates behind it.
  const hallW = width * 0.9;
  const hallD = Math.min(Math.max(depth * 0.45, 14), 38);
  const margin = Math.min(8.5, depth * 0.12);
  const airY = -depth + margin; // airside face
  const landY = airY + hallD; // landside face
  const height = random.range(10.5, 13);
  const clad = scale(srgb(0x2b2f36), random.range(0.9, 1.2));
  const paint = facadePaint(
    clad,
    { bay: 4, floor: 5.5, ground: 0, winW: 0.6, winH: 0.5, lit: 0.45 },
    input,
    random.seed(),
  );
  const hw = hallW / 2;
  const ring: Vec2[] = [
    [-hw, airY],
    [hw, airY],
    [hw, landY],
    [-hw, landY],
  ];
  b.add('facade', walls(ring, 0, height, paint), frame);
  // The roofline ledge the barrel roof sits on, dark.
  b.add('stone', walls(ring, height, height + 0.3, blank(paint)), frame);

  // Apron paving between the airside facade and the lot's edge, where the field's apron meets it.
  const back = -depth - yard + 0.3;
  b.add(
    'stone',
    box(width, airY - back, 0.3, { color: scale(srgb(HEX.concreteLight), 0.82) }),
    at(0, (airY + back) / 2, 0),
  );
  curtainWall(b, random, at, hallW, airY, height);
  roof(b, random, at, hallW, airY, landY, height);
  gates(b, random, at, hallW, airY);
  landside(b, at, hallW, landY, input.seed);
  tower(b, random, at, hallW, airY, landY);

  b.light({
    position: [frame.elements[12] + nx * 8, frame.elements[13] + ny * 8, 6],
    color: light(0xcfe6ff, 1),
    intensity: 150,
    range: 24,
  });
  return b.build();
}

type Place = (x: number, y: number, z: number, rot?: number) => Matrix4;

/**
 * The airside glass: two rows of panes (a cooler departures hall above, warm
 * below) between mullions, a few bays dark, and a transom at the floor slab.
 */
function curtainWall(
  b: AssetBuilder,
  random: Random,
  at: Place,
  hallW: number,
  airY: number,
  height: number,
): void {
  const y = airY - 0.15;
  const z0 = 0.8;
  const mid = height * 0.5;
  const top = height - 1;
  const w = hallW * 0.96;
  const warm: Paint = { color: light(0xffb860, random.range(0.9, 1.3)) };
  const cool: Paint = { color: light(0x8cc0f0, random.range(0.45, 0.65)) };
  // One dimmer slab is all a far view needs.
  if (!showsLine(0.5)) {
    if (showsGlow(w, top - z0)) {
      b.add('glow', box(w, 0.3, top - z0, { color: light(0xffc880, 0.5) }), at(0, y, z0));
    }
    return;
  }
  const bays = Math.max(4, Math.round(w / 3));
  const bay = w / bays;
  const dark = new Set<number>();
  for (let i = random.int(2, 4); i > 0; i--) {
    dark.add(random.int(0, bays - 1) + (random.chance(0.5) ? 0 : bays));
  }
  // Runs of lit bays between the dark ones, one slab per run and row.
  for (const [row, z, h, colour] of [
    [0, z0, mid - z0 - 0.25, warm],
    [1, mid + 0.25, top - mid - 0.25, cool],
  ] as const) {
    let start = -1;
    for (let i = 0; i <= bays; i++) {
      const off = i === bays || dark.has(i + row * bays);
      if (!off && start < 0) {
        start = i;
      } else if (off && start >= 0) {
        const len = (i - start) * bay;
        const cx = -w / 2 + (start + i) * 0.5 * bay;
        b.add('glow', box(len, 0.2, h, colour), at(cx, y, z));
        start = -1;
      }
    }
  }
  // Transom at the floor slab, a base rail and a head beam.
  for (const [z, h] of [
    [mid - 0.25, 0.5],
    [top, 1],
    [z0 - 0.4, 0.4],
  ] as const) {
    b.add('metal', box(w, 0.4, h, { color: DARK }), at(0, y - 0.05, z));
  }
  if (shows(0.25)) {
    for (let i = 0; i <= bays; i++) {
      b.add('metal', box(0.25, 0.4, top - z0, { color: DARK }), at(-w / 2 + i * bay, y - 0.05, z0));
    }
  }
}

/**
 * A shallow barrel roof across the hall: slanted slabs rising to a ridge,
 * a deep overhang on the airside, skylight strips and some plant.
 */
function roof(
  b: AssetBuilder,
  random: Random,
  at: Place,
  hallW: number,
  airY: number,
  landY: number,
  height: number,
): void {
  const roofW = hallW + 2;
  const y0 = airY - 4.5;
  const y1 = landY + 1.5;
  const segs = shows(1.5) ? 6 : 2;
  const rise = 2;
  const skin: Paint = { color: srgb(0x3b4049) };
  const sky: Paint = { color: light(0xffc890, 0.25) };
  const zAt = (t: number): number => height + 0.4 + rise * Math.sin(Math.PI * t) * (1 - t * 0.2);
  for (let i = 0; i < segs; i++) {
    const ta = i / segs;
    const tb = (i + 1) / segs;
    const ya = y0 + (y1 - y0) * ta;
    const yb = y0 + (y1 - y0) * tb;
    const dz = zAt(tb) - zAt(ta);
    const len = Math.hypot(yb - ya, dz) + 0.1;
    const slab = at(0, (ya + yb) / 2, (zAt(ta) + zAt(tb)) / 2).multiply(
      new Matrix4().makeRotationX(Math.atan2(dz, yb - ya)),
    );
    b.add('metal', box(roofW, len, 0.4, skin), slab);
    // Skylight strips on two of the middle slabs.
    if (segs > 2 && (i === 2 || i === 4) && showsGlow(roofW * 0.8, 1)) {
      b.add(
        'glow',
        box(roofW * 0.8, len * 0.3, 0.1, sky),
        slab.clone().multiply(place(0, 0, 0.25)),
      );
    }
  }
  // A lit edge along the airside overhang: the building's one accent strip.
  if (showsGlow(roofW, 0.4)) {
    b.add(
      'glow',
      box(roofW, 0.4, 0.4, { color: light(HEX.led, 3) }),
      at(0, y0 - 0.1, height + 0.3),
    );
  }
  // Plant on the ridge.
  const ridge = y0 + (y1 - y0) * 0.5;
  for (let i = 0; i < 3 && shows(2); i++) {
    const x = random.range(-0.4, 0.4) * roofW;
    b.add(
      'metal',
      box(random.range(3, 5), 3, 1.8, { color: STEEL }),
      at(x, ridge + random.range(-3, 3), height + 0.4 + rise + 0.2),
    );
  }
}

/** Gate stubs: short glazed boxes on legs reaching out of the airside facade. */
function gates(b: AssetBuilder, random: Random, at: Place, hallW: number, airY: number): void {
  const n = hallW > 90 ? 3 : 2;
  const out = 7;
  for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n - 0.5) * hallW * 0.8;
    const y = airY - out / 2;
    if (shows(3)) {
      b.add('metal', box(4.4, out, 3, { color: STEEL }), at(x, y, 5.6));
    }
    if (shows(2)) {
      for (const dx of [-1.8, 1.8]) {
        b.add('metal', box(0.4, 0.4, 5.6, { color: STEEL }), at(x + dx, airY - out + 0.5, 0));
      }
    }
    if (showsGlow(3.6, 1.2)) {
      b.add(
        'glow',
        box(3.6, 0.15, 1.2, { color: light(HEX.led, random.range(1, 1.4)) }),
        at(x, airY - out - 0.05, 6.3),
      );
    }
  }
}

/** The kerb canopy with the name sign over it. */
function landside(b: AssetBuilder, at: Place, hallW: number, landY: number, seed: number): void {
  const reach = 6;
  const w = hallW * 0.8;
  b.add('metal', box(w, reach, 0.4, { color: STEEL }), at(0, landY + reach / 2, 6));
  if (showsGlow(w, 0.3)) {
    b.add('glow', box(w, 0.3, 0.3, { color: light(HEX.led, 2) }), at(0, landY + reach, 6));
    b.add(
      'glow',
      box(w * 0.94, reach - 1, 0.1, { color: light(0xffe6b0, 1.5) }),
      at(0, landY + reach / 2, 5.85),
    );
  }
  for (let i = 0; i <= 4 && shows(0.5); i++) {
    b.add(
      'metal',
      cylinder(0.25, 6, { color: STEEL }, 6),
      at((i / 4 - 0.5) * w, landY + reach - 0.4, 0),
    );
  }
  // The name: a big cyan sign above the canopy, glyphs fictional.
  const signW = Math.min(hallW * 0.35, 30);
  if (showsGlow(signW, 2.6)) {
    b.add(
      'sign',
      box(signW, 0.4, 2.6, signPaint(light(0x24e1ff, 6), 1.8, seed)),
      at(0, landY + 0.3, 7.4),
    );
  }
}

/** The control tower: a tapering shaft, a barred glass cab, a dark cap and a mast with a red light. */
function tower(
  b: AssetBuilder,
  random: Random,
  at: Place,
  hallW: number,
  airY: number,
  landY: number,
): void {
  const side = random.chance(0.5) ? -1 : 1;
  const p = at(side * (hallW / 2 - 6), (airY + landY) / 2, 0);
  const shaftH = random.range(30, 38);
  const r = random.range(1.7, 2.2);
  const cabR = r + 2.4;
  const n = sides(14, cabR);
  b.add('stone', cylinder(r + 0.9, shaftH, { color: srgb(HEX.concreteLight) }, n, r), p);
  // A wider base at full.
  if (shows(1)) {
    b.add('stone', cylinder(r + 1.8, 4, { color: srgb(HEX.concreteDark) }, n, r + 0.9), p);
  }
  b.add(
    'glow',
    cylinder(cabR, 3.4, { color: light(0xffd080, 2.5) }, n),
    p.clone().multiply(place(0, 0, shaftH)),
  );
  // Dark mullions round the cab, and the overhanging cap.
  if (showsLine(0.2)) {
    const bars = 10;
    for (let i = 0; i < bars; i++) {
      const a = (i / bars) * Math.PI * 2;
      b.add(
        'metal',
        box(0.25, 0.25, 3.4, { color: DARK }),
        p
          .clone()
          .multiply(place(Math.cos(a) * (cabR + 0.05), Math.sin(a) * (cabR + 0.05), shaftH, a)),
      );
    }
  }
  b.add(
    'metal',
    cylinder(cabR + 1.2, 0.8, { color: DARK }, n, cabR + 0.4),
    p.clone().multiply(place(0, 0, shaftH + 3.4)),
  );
  b.include(antenna(random, 7, true), p.clone().multiply(place(0, 0, shaftH + 4.2)));
}

/** A lot beside the airfield for contact sheets. */
export function sampleTerminal(random: Random, seed: number): BuildingInput {
  return {
    footprint: sampleLot(random, random.range(110, 160), random.range(60, 80)),
    front: 0,
    density: 0.3,
    use: 'retail',
    secondUse: 'office',
    retail: true,
    seed,
  };
}
