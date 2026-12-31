import { Matrix4 } from 'three';
import type { AssetBuild, MaterialName, Paint } from '@neon-transit/assets';
import {
  airliner,
  AssetBuilder,
  atDetail,
  HEX,
  light,
  place,
  scale,
  shapes,
  shows,
  showsGlow,
  srgb,
} from '@neon-transit/assets';
import type { Airfield } from './layout.ts';
import { toWorld } from './layout.ts';

/**
 * The airfield's geometry at one level of detail, in city space, for a
 * building tile's batch. Every level has the runway, apron and aircraft and
 * the edge lights (spaced further apart far off, and larger so they still
 * show); nearer levels add the centreline, threshold bars, taxiway lights,
 * approach lights and the windsock.
 */
export function buildAirfield(field: Airfield, ground: number, detail: string): AssetBuild {
  return atDetail(detail, () => build(field, ground));
}

const ASPHALT: Paint = { color: srgb(0x20252e) };
const CONCRETE: Paint = { color: scale(srgb(HEX.concreteLight), 0.82) };
const YELLOW: Paint = { color: scale(srgb(0xe0b020), 0.9) };
const WHITE: Paint = { color: scale(srgb(0xd8d8d0), 0.9) };

/** Slab thickness, and how far markings float over it, metres. */
const SLAB = 0.3;
const MARK = 0.04;
const APPROACH_HEIGHT = 13;
const MAST = 20;
/** Brightness of the apron's floodlit wash: very dim. */
const WASH = 0.04;

function build(field: Airfield, ground: number): AssetBuild {
  const b = new AssetBuilder();
  const { runway, apron, taxiway } = field;
  const level = shows(0.1) ? 0 : shows(0.5) ? 1 : shows(1.5) ? 2 : 3;
  const rot = Math.atan2(field.along[1], field.along[0]);
  /** A flat box centred on (a, b), `w` long along the runway, `d` across, `h` up from `z`. */
  const flat = (
    material: MaterialName,
    paint: Paint,
    a: number,
    bb: number,
    w: number,
    d: number,
    h: number,
    z: number,
  ): void => {
    const [x, y] = toWorld(field, a, bb);
    b.add(material, shapes.box(w, d, h, paint), place(x, y, ground + z, rot));
  };
  // Floats further above the slab when far off, where depth precision is thin.
  const mark = MARK + level * 0.06;

  // Slabs: runway, apron, and every taxiway in the apron's concrete.
  const len = runway.a1 - runway.a0;
  const mid = (runway.a0 + runway.a1) / 2;
  flat('roof', ASPHALT, mid, runway.b, len, runway.width, SLAB, 0);
  const fc = field.forecourt;
  /** The paved far edge at `a`: the forecourt's where there is one. */
  const far = (a: number): number =>
    apron === undefined
      ? 0
      : fc !== undefined && a >= fc.a0 && a <= fc.a1
        ? fc.b1 + fc.slope * (a - fc.a0)
        : apron.b1;
  if (apron !== undefined) {
    flat(
      'stone',
      CONCRETE,
      (apron.a0 + apron.a1) / 2,
      (apron.b0 + apron.b1) / 2,
      apron.a1 - apron.a0,
      apron.b1 - apron.b0,
      SLAB,
      0,
    );
    if (fc !== undefined) {
      // A quad from the apron's edge to the terminal lot's, which is a little askew.
      const corners = [
        toWorld(field, fc.a0, fc.b0 - 0.1),
        toWorld(field, fc.a1, fc.b0 - 0.1),
        toWorld(field, fc.a1, far(fc.a1)),
        toWorld(field, fc.a0, far(fc.a0)),
      ];
      b.add('stone', shapes.extrude(corners, SLAB, CONCRETE), place(0, 0, ground));
    }
  }
  // Taxiways as strips: `along` is true for one running along the runway.
  const strips: { a: number; b: number; w: number; d: number; along: boolean }[] = [];
  if (field.parallel !== undefined) {
    const p = field.parallel;
    strips.push({ a: (p.a0 + p.a1) / 2, b: p.b, w: p.a1 - p.a0, d: p.width, along: true });
  }
  for (const t of [...(field.connectors ?? []), ...(taxiway === undefined ? [] : [taxiway])]) {
    strips.push({ a: t.a, b: (t.b0 + t.b1) / 2, w: t.width, d: t.b1 - t.b0, along: false });
  }
  for (const t of strips) {
    flat('stone', CONCRETE, t.a, t.b, t.w, t.d, SLAB * 0.9, 0);
  }

  // Markings: side stripes, a dashed centreline and a row of bars at each end.
  const top = SLAB + mark;
  for (const side of [-1, 1]) {
    const w = level === 3 ? 1.2 : 0.5;
    flat('stone', WHITE, mid, runway.b + side * (runway.width / 2 - 0.8), len - 4, w, 0.02, top);
  }
  if (level <= 1) {
    for (const t of strips) {
      flat('stone', YELLOW, t.a, t.b, t.along ? t.w : 0.3, t.along ? 0.3 : t.d, 0.02, top);
    }
  }
  if (level <= 2) {
    for (let a = runway.a0 + 70; a < runway.a1 - 70; a += 30) {
      flat('stone', WHITE, a, runway.b, 14, 0.6, 0.02, top);
    }
    const bars = Math.floor(runway.width / 3.2);
    for (const end of [runway.a0 + 10, runway.a1 - 10]) {
      for (let k = 0; k < bars; k++) {
        const across = runway.b + (k - (bars - 1) / 2) * 3.2;
        flat('stone', WHITE, end, across, 20, 1.6, 0.02, top);
      }
    }
  }

  // Lights, all glowing boxes (none cast light). Boxes grow when far, so they still read,
  // and rows thin out by `skip` at the farthest level.
  const size = [0.5, 0.5, 0.8, 2.2][level] ?? 2.2;
  const skip = level === 3 ? 2 : 1;
  const glow = (
    colour: number,
    power: number,
    a: number,
    bb: number,
    w = 0,
    d = 0,
    z = SLAB,
  ): void => {
    const gw = Math.max(w, size);
    const gd = Math.max(d, size);
    if (!showsGlow(gw, gd)) {
      return;
    }
    flat('glow', { color: light(colour, power) }, a, bb, gw, gd, level >= 2 ? 0.1 : size * 0.6, z);
  };
  /** Lamps from `from` to `to` every `step` metres (a row along the runway, or across it). */
  const row = (
    from: number,
    to: number,
    step: number,
    at: (v: number, i: number) => void,
  ): void => {
    const n = Math.max(1, Math.round(Math.abs(to - from) / step));
    for (let i = 0; i <= n; i += skip) {
      at(from + ((to - from) * i) / n, i);
    }
  };
  const BLUE = 0x2850ff;
  const GREEN = 0x30ff60;
  const RED = 0xff2828;

  // Runway: edge lights every 30 m (60 far off), a centreline row, touchdown bars, end bars.
  const half = runway.width / 2 + 1.5;
  const edgeStep = level === 3 ? 60 : 30;
  for (const s of [-1, 1]) {
    row(runway.a0, runway.a1, edgeStep, (a) => {
      glow(0xf4f4ff, 9, a, runway.b + s * half);
    });
  }
  if (level <= 2) {
    row(runway.a0 + 30, runway.a1 - 30, 24, (a) => {
      glow(0xf4f4ff, 7, a, runway.b);
    });
  }
  for (const end of [-1, 1]) {
    const edgeA = end < 0 ? runway.a0 : runway.a1;
    // Green bar across the threshold, red bar just outside the end, both wide.
    glow(GREEN, 14, edgeA - end * 0.8, runway.b, 0.8, runway.width);
    glow(RED, 14, edgeA + end * 2.5, runway.b, 0.8, runway.width);
    if (level <= 2) {
      // Touchdown-zone bars: three pairs beside the centreline.
      for (let k = 1; k <= 3; k++) {
        for (const s of [-1, 1]) {
          glow(0xf4f4ff, 9, edgeA - end * (20 + k * 50), runway.b + s * 5, 4, 0.5);
        }
      }
      // PAPI: four lamps, red then white, beside the touchdown zone on the side away from the apron.
      for (let k = 0; k < 4; k++) {
        glow(
          k < 2 ? RED : 0xffffff,
          12,
          edgeA - end * 85,
          runway.b - runway.width / 2 - 8 - k * 5,
          1.2,
        );
      }
    }
  }
  // Approach lights: a row on the centreline out to the block's edge, raised over the lots,
  // with a crossbar every 36 m.
  for (const end of [-1, 1]) {
    const far = end < 0 ? field.reach.lo : field.reach.hi;
    const edgeA = end < 0 ? runway.a0 : runway.a1;
    const count = Math.min(14, Math.floor(Math.abs(far - edgeA) / 12));
    for (let k = 1; k <= count; k += skip) {
      const a = edgeA + end * (6 + k * 12);
      glow(0xffffff, 10, a, runway.b, 0, 0, APPROACH_HEIGHT);
      if (level <= 2 && k % 3 === 0) {
        for (const s of [-1, 1]) {
          for (const m of [1, 2, 3]) {
            glow(0xffffff, 10, a, runway.b + s * m * 2.4, 0, 0, APPROACH_HEIGHT);
          }
        }
      }
      if (level === 0 && k % 2 === 0) {
        const [x, y] = toWorld(field, a, runway.b);
        b.add(
          'metal',
          shapes.cylinder(0.15, APPROACH_HEIGHT, { color: srgb(HEX.metal) }, 5),
          place(x, y, ground),
        );
      }
    }
  }

  // Taxiways and the apron: blue edge lights about every 18 m, green centrelines on the taxiways.
  const edgeRow = (a0: number, b0: number, a1: number, b1: number): void => {
    const steps = Math.max(1, Math.round(Math.hypot(a1 - a0, b1 - b0) / 18));
    for (let i = 0; i <= steps; i += skip) {
      glow(BLUE, 8, a0 + ((a1 - a0) * i) / steps, b0 + ((b1 - b0) * i) / steps);
    }
  };
  for (const t of strips) {
    const o = 1;
    if (t.along) {
      for (const s of [-1, 1]) {
        edgeRow(t.a - t.w / 2, t.b + s * (t.d / 2 + o), t.a + t.w / 2, t.b + s * (t.d / 2 + o));
      }
      if (level <= 2) {
        row(t.a - t.w / 2 + 10, t.a + t.w / 2 - 10, 30, (a) => {
          glow(GREEN, 8, a, t.b);
        });
      }
    } else {
      for (const s of [-1, 1]) {
        edgeRow(t.a + s * (t.w / 2 + o), t.b - t.d / 2, t.a + s * (t.w / 2 + o), t.b + t.d / 2);
      }
      if (level <= 2) {
        row(t.b - t.d / 2 + 4, t.b + t.d / 2 - 4, 15, (v) => {
          glow(GREEN, 8, t.a, v);
        });
      }
    }
  }
  if (apron !== undefined) {
    // Round the apron, a little inside its edge.
    const [a0, a1, b0] = [apron.a0 + 1, apron.a1 - 1, apron.b0 + 1];
    const e = apron.b1 - 1;
    edgeRow(a0, b0, a1, b0);
    edgeRow(a0, b0, a0, e);
    edgeRow(a1, b0, a1, e);
    if (fc === undefined) {
      edgeRow(a0, e, a1, e);
    } else {
      // Along the far edge, round the forecourt, but not where it joins the apron.
      edgeRow(a0, e, fc.a0, e);
      edgeRow(fc.a1, e, a1, e);
      edgeRow(fc.a0, e, fc.a0, far(fc.a0) - 1);
      edgeRow(fc.a1, e, fc.a1, far(fc.a1) - 1);
      edgeRow(fc.a0, far(fc.a0) - 1, fc.a1, far(fc.a1) - 1);
    }

    // Floodlights: masts along the far edge, each with a dim warm wash on the concrete under it.
    const masts = Math.max(2, Math.round((apron.a1 - apron.a0) / 50) + 1);
    const strip = (apron.a1 - apron.a0) / (masts - 1);
    for (let k = 0; k < masts; k++) {
      const a = apron.a0 + k * strip;
      const [x, y] = toWorld(field, a, far(a) - 2);
      if (level <= 2) {
        b.add(
          'metal',
          shapes.cylinder(0.25, MAST, { color: srgb(HEX.metal) }, 6),
          place(x, y, ground + SLAB),
        );
      }
      if (level <= 1) {
        // A flat panel on the mast, facing the apron.
        flat('glow', { color: light(0xfff0d0, 9) }, a, far(a) - 2.4, 1.6, 0.15, 0.8, SLAB + MAST);
      } else {
        glow(0xfff0d0, 9, a, far(a) - 2, 1.2, 1.2, SLAB + MAST);
      }
    }
    const washes = masts - 1;
    for (let k = 0; k < washes; k++) {
      const a = apron.a0 + (k + 0.5) * strip;
      const deep = Math.min(far(a - strip / 2), far(a + strip / 2));
      flat(
        'glow',
        { color: light(0xdce8ff, WASH) },
        a,
        (apron.b0 + deep) / 2,
        strip,
        deep - apron.b0,
        0.02,
        SLAB + mark * 0.5,
      );
    }
    // Beacon: a green lamp and a white one on a mast at the apron's near corner.
    const [bx, by] = toWorld(field, apron.a0 + 2.5, far(apron.a0 + 2.5) - 2);
    if (level <= 2) {
      b.add(
        'metal',
        shapes.cylinder(0.2, 14, { color: srgb(HEX.metal) }, 6),
        place(bx, by, ground + SLAB),
      );
    }
    glow(GREEN, 25, apron.a0 + 1.5, far(apron.a0 + 1.5) - 2, 1.2, 1.2, SLAB + 14);
    glow(0xffffff, 25, apron.a0 + 3.5, far(apron.a0 + 3.5) - 2, 1.2, 1.2, SLAB + 14);
  }

  // A windsock near the middle: a pole and an orange cone.
  if (level <= 1) {
    const [x, y] = toWorld(field, mid + 40, runway.b - runway.width / 2 - 6);
    b.add('metal', shapes.cylinder(0.12, 7, { color: srgb(HEX.metal) }, 6), place(x, y, ground));
    b.add(
      'glow',
      shapes.cylinder(0.7, 3, { color: light(0xff7010, 1.2) }, 8, 0.25),
      place(x, y, ground + 6.8, rot).multiply(new Matrix4().makeRotationY(Math.PI / 2)),
    );
  }

  // Stands: a yellow lead-in line to each, a jet bridge from the terminal's edge to the plane's
  // left door (+y, 4 m behind the nose), and a fuel truck and baggage tug by the first.
  const GREY: Paint = { color: srgb(0x6a7078) };
  const sd = field.side;
  field.aircraft.forEach((plane, i) => {
    if (apron === undefined) {
      return;
    }
    if (level <= 2) {
      flat(
        'stone',
        YELLOW,
        plane.a,
        (apron.b0 + plane.b + 4) / 2,
        0.3,
        plane.b + 4 - apron.b0 - 2,
        0.02,
        top,
      );
    }
    if (level > 2) {
      return;
    }
    // Local +y (the left) is -side along the runway.
    const ba = plane.a - sd * 3.4;
    const tail = plane.b + 8.5;
    // It starts 1.5 m inside the terminal lot, where the gate stubs end.
    const edgeB = far(ba) + 1.5;
    const reach = edgeB - tail;
    for (let k = 0; k < 3; k++) {
      const w = 3 - k * 0.3;
      const h = 2.6 - k * 0.2;
      flat(
        'metal',
        GREY,
        ba,
        edgeB - (reach * (k + 0.5)) / 3,
        w,
        reach / 3 + 0.1,
        h,
        SLAB + 4.2 - h / 2,
      );
    }
    // Lit windows along the side facing away from the plane.
    flat(
      'glow',
      { color: light(0xffd9a0, 1.2) },
      ba - sd * 1.52,
      (tail + edgeB) / 2 + 0.5,
      0.08,
      reach - 2,
      0.5,
      SLAB + 4.4,
    );
    if (level <= 1) {
      // A leg at the plane end on a wheel bogie.
      flat('metal', GREY, ba, tail + 0.8, 0.4, 0.4, 2.9, SLAB);
      flat('rubber', { color: srgb(HEX.rubber) }, ba, tail + 0.8, 1.8, 0.6, 0.5, SLAB);
    }
    if (level <= 1 && i === 0) {
      // Right of the plane, forward of the wing: a fuel truck, and behind the wing a tug with a cart.
      const bay = (y: number): number => plane.a + sd * y;
      const at = (x: number): number => plane.b + x;
      flat('paint', { color: srgb(0xb8b8b0) }, bay(7), at(8), 2.5, 6.5, 2.4, SLAB + 0.4);
      flat('paint', { color: srgb(0xc03020) }, bay(7), at(12.5), 2.3, 2, 2, SLAB + 0.4);
      flat('rubber', { color: srgb(HEX.rubber) }, bay(7), at(9), 2.6, 5.5, 0.5, SLAB);
      flat('paint', { color: srgb(0xd8a010) }, bay(6.5), at(-7), 1.5, 2.6, 1.3, SLAB + 0.3);
      flat('paint', { color: srgb(0x555a60) }, bay(6.5), at(-10.5), 1.8, 2.4, 1.0, SLAB + 0.3);
      flat('glow', { color: light(0xffa030, 4) }, bay(6.5), at(-5.6), 1, 0.2, 0.2, SLAB + 1.6);
    }
  });

  // Parked aircraft, nose toward the terminal.
  const nose = Math.atan2(field.across[1], field.across[0]);
  field.aircraft.forEach((plane, i) => {
    const [x, y] = toWorld(field, plane.a, plane.b);
    const matrix = place(x, y, ground + SLAB, nose);
    const model = airliner(i, detailName(level));
    for (const [material, mesh] of model.parts) {
      b.add(material, mesh, matrix);
    }
    for (const spec of model.lights) {
      b.light(spec, matrix);
    }
  });
  return b.build();
}

function detailName(level: number): string {
  return ['full', 'medium', 'low', 'lowest'][level] ?? 'lowest';
}
