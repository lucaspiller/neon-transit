import { CarLamp } from './car.ts';
import { signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { box } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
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

/**
 * The bus seen from far off (low from 200 m, lowest from 300 m): the same
 * length, width, height, colours and door gaps as standard, as a few boxes
 * and flat panels. No doors that open, interior, wheel detail or bevels.
 */
export function busFar(seed: number, lineColor: number | undefined, lowest: boolean): AssetBuild {
  // The same draws as busModel, so a seed keeps its colours across detail.
  const random = new Random(seed);
  random.range(11.6, 12.4);
  const lineHex = lineColor ?? random.pick(LINE_COLORS);
  random.pick([2, 3, 3]);
  random.range(0.8, 0.9);
  const interior = light(0xf0d8b0, random.range(0.4, 0.5));
  const destColor = random.pick([0xffa63d, 0xffa63d, 0xb4ff2b, 0xffffff]);
  const half = BUS_LENGTH / 2;
  const frontEnd = half - NOSE;
  const rearEnd = -half + TAIL;
  const hw = 1.25;
  const body: Paint = { color: scale(srgb(lineHex), 0.47) };
  const dark: Paint = { color: srgb(HEX.rubber) };
  // Dimmer than the interior colour: standard's glass has frames and frit lines.
  const glass: Paint = { color: interior };
  const screen: Paint = { color: scale(srgb(0x1c2c3e), 0.4) };
  const neonPaint: Paint = { color: light(lineHex, 2.6) };
  const b = new AssetBuilder();
  // One body at the full length: side profiles in x and z, the nose raked
  // like standard's screen, the roof narrower, a thin pod on top.
  const hull = (profile: [number, number][], w: number, paint: Paint): MeshData => {
    const m = new MeshData();
    const n = profile.length;
    for (let i = 1; i < n; i++) {
      const [px, pz] = profile[i] ?? [0, 0];
      const [qx, qz] = profile[(i + 1) % n] ?? [0, 0];
      m.quad([px, w, pz], [qx, w, qz], [qx, -w, qz], [px, -w, pz], paint);
    }
    const p0 = profile[0] ?? [0, 0];
    for (let k = 1; k < n - 1; k++) {
      const p = profile[k] ?? [0, 0];
      const q = profile[k + 1] ?? [0, 0];
      const uv = [p0, p, q] as const;
      m.tri([p0[0], -w, p0[1]], [p[0], -w, p[1]], [q[0], -w, q[1]], paint, uv);
      m.tri([p0[0], w, p0[1]], [q[0], w, q[1]], [p[0], w, p[1]], paint, uv);
    }
    return m;
  };
  b.add(
    'paint',
    hull(
      [
        [-half, CLEARANCE],
        [half - 0.06, CLEARANCE],
        ...(lowest ? [] : ([[half, 0.6]] as [number, number][])),
        [half - 0.1, 1.1],
        [half - 0.62, 2.5],
        [-half, 2.5],
        [-half, 1.1],
      ],
      hw,
      body,
    ),
  );
  b.add(
    'paint',
    hull(
      [
        [-half, 2.5],
        [half - 0.62, 2.5],
        [half - 0.79, HEIGHT],
        [-half + 0.4, HEIGHT],
      ],
      1.0,
      body,
    ),
  );
  b.add('paint', box(2.8, 1.3, 0.27, body), place(half - 3.2, 0, HEIGHT - 0.02));
  // x on the raked nose at height z, pushed out a little.
  const noseX = (z: number): number =>
    (z <= 1.1
      ? half - 0.1 * Math.max(0, (z - 0.6) / 0.5)
      : z <= 2.5
        ? half - 0.1 - ((z - 1.1) * 0.52) / 1.4
        : half - 0.62 - ((z - 2.5) * 0.17) / 0.55) + 0.02;
  const onNose = (m: MeshData, y: number, z0: number, z1: number, paint: Paint, off = 0): void => {
    const [x0, x1] = [noseX(z0) + off, noseX(z1) + off];
    m.quad([x0, -y, z0], [x0, y, z0], [x1, y, z1], [x1, -y, z1], paint);
  };
  const face = new MeshData();
  onNose(face, 1.05, 1.45, 2.5, screen);
  b.add('paint', face);
  // Window bands, broken at the doors on the right.
  const flat = (
    side: 1 | -1,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    paint: Paint,
    mesh: MeshData,
    off = 0.012,
  ): void => {
    const y = side * (hw + off);
    if (side < 0) mesh.quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], paint);
    else mesh.quad([x1, y, z0], [x0, y, z0], [x0, y, z1], [x1, y, z1], paint);
  };
  const windows = new MeshData();
  const neon = new MeshData();
  for (const side of [-1, 1] as const) {
    // Standard's glass band, over the doors too.
    flat(side, rearEnd, frontEnd, GLASS_FROM, GLASS_TO, glass, windows);
    // The glow line, broken at the wheel arches.
    let from = rearEnd + 1.5;
    const arches = [-half + 3.4, half - 2.7];
    const stops = lowest ? [] : arches;
    for (const x of stops) {
      flat(side, from, x - 0.75, 0.55, 0.63, neonPaint, neon);
      from = x + 0.75;
    }
    flat(side, from, frontEnd, 0.55, 0.63, neonPaint, neon);
  }
  b.add('cabin', windows);
  if (!lowest) {
    // Standard's frames, just outside the glass: frit lines, mullions, door frames and the rear column.
    const frames = new MeshData();
    const doorXs = [half - 1.6, -0.6];
    for (const side of [-1, 1] as const) {
      const cuts = side < 0 ? doorXs : [];
      const runs: [number, number][] = [];
      let from = rearEnd;
      for (const x of cuts.slice().sort((p, q) => p - q)) {
        runs.push([from, x - DOOR_WIDTH / 2 - 0.03]);
        from = x + DOOR_WIDTH / 2 + 0.03;
      }
      runs.push([from, frontEnd]);
      for (const [x0, x1] of runs) {
        flat(side, x0, x1, GLASS_FROM, GLASS_FROM + 0.08, dark, frames, 0.03);
        flat(side, x0, x1, GLASS_TO - 0.08, GLASS_TO, dark, frames, 0.03);
        const n = Math.max(1, Math.round((x1 - x0) / 1.6));
        for (let k = 1; k < n; k++) {
          const x = x0 + ((x1 - x0) * k) / n;
          flat(side, x - 0.05, x + 0.05, GLASS_FROM, GLASS_TO, dark, frames, 0.03);
        }
      }
      for (const x of cuts) {
        for (const e of [x - DOOR_WIDTH / 2, x + DOOR_WIDTH / 2]) {
          flat(
            side,
            e - 0.03,
            e + 0.03,
            CLEARANCE + 0.04,
            CLEARANCE + 0.04 + DOOR_HEIGHT,
            dark,
            frames,
            0.03,
          );
        }
      }
      flat(side, -half + 0.05, rearEnd, GLASS_FROM, GLASS_TO, dark, frames, 0.03);
    }
    b.add('rubber', frames);
    const tails = new MeshData();
    for (const side of [-1, 1] as const)
      flat(
        side,
        -half + 0.1,
        -half + 0.45,
        0.8,
        1.5,
        { color: light(0xff1a2a, 4), facade: [CarLamp.tail, 0, 0, 0] },
        tails,
        0.04,
      );
    b.add('glow', tails);
  }
  const sideSign = new MeshData();
  flat(-1, half - 3.5, half - 2.5, 2.57, 2.77, { color: light(destColor, 1.6) }, sideSign);
  b.add('glow', sideSign);
  b.add('glow', neon);
  // The roof line and the lit nose and tail.
  const ends = new MeshData();
  ends.quad(
    [half - 4.5, -0.07, 3.06],
    [half - 4.5, 0.07, 3.06],
    [rearEnd + 1, 0.07, 3.06],
    [rearEnd + 1, -0.07, 3.06],
    neonPaint,
  );
  b.add('glow', ends);
  const lamps = new MeshData();
  const ledPaint: Paint = { color: light(HEX.led, 6) };
  // The nose: a destination panel above the screen, the slim lamp strip, and
  // (low only) the headlamp clusters in the corners.
  const sign = new MeshData();
  const signPanel = new MeshData();
  onNose(signPanel, 0.7, 2.54, 2.8, dark);
  b.add('rubber', signPanel);
  onNose(sign, 0.6, 2.57, 2.77, signPaint(light(destColor, 1.4), 0.18, random.seed()), 0.01);
  b.add('sign', sign);
  onNose(lamps, 0.95, 0.93, 1.0, ledPaint);
  if (!lowest) {
    for (const y of [-0.95, 0.95]) {
      const lamp = new MeshData();
      onNose(lamp, 0.2, 0.62, 0.8, { color: light(HEX.led, 9) });
      lamps.append(lamp, place(0, y, 0));
    }
  }
  for (const [y0, y1] of [
    [-1.05, -0.85],
    [0.85, 1.05],
  ] as const) {
    lamps.quad(
      [-half - 0.004, y1, 0.7],
      [-half - 0.004, y0, 0.7],
      [-half - 0.004, y0, 1.7],
      [-half - 0.004, y1, 1.7],
      { color: light(0xff1a2a, 3), facade: [CarLamp.tail, 0, 0, 0] },
    );
  }
  b.add('glow', lamps);
  const tail = new MeshData();
  tail.quad(
    [-half - 0.004, 1.05, 1.45],
    [-half - 0.004, -1.05, 1.45],
    [-half - 0.004, -1.05, 2.5],
    [-half - 0.004, 1.05, 2.5],
    screen,
  );
  if (!lowest) b.add('paint', tail);
  // Wheels as dark boxes, one per axle, inside the skirt line.
  if (!lowest) {
    // Octagon discs on the outer face, standard's wheel size.
    const discs = new MeshData();
    for (const x of [half - 2.7, -half + 3.4]) {
      for (const side of [-1, 1] as const) {
        const y = side * (hw + 0.03);
        const pt = (k: number): [number, number, number] => {
          const t = ((k + 0.5) / 8) * Math.PI * 2;
          return [x + Math.cos(t) * 0.5, y, 0.5 + Math.sin(t) * 0.5];
        };
        const c: [number, number, number] = [x, y, 0.5];
        for (let k = 0; k < 8; k++) {
          if (side < 0)
            discs.tri(c, pt(k), pt(k + 1), dark, [
              [0, 0],
              [1, 0],
              [1, 1],
            ]);
          else
            discs.tri(c, pt(k + 1), pt(k), dark, [
              [0, 0],
              [1, 0],
              [1, 1],
            ]);
        }
      }
    }
    b.add('rubber', discs);
  }
  return b.build();
}
