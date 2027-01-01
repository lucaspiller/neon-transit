import { Matrix4 } from 'three';
import { signPaint } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { box, cylinder, extrude, loft } from '../kit/shapes.ts';
import { rotateX } from '../components.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { LINE_COLORS } from './bus.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import { HAZARD, HAZARD_OFF } from './hazards.ts';
import {
  GLASS_LO,
  GLASS_HI,
  A_PILLAR,
  GLASS_FLAT,
  GLASS_END,
  CLEARANCE,
  DOOR_WIDTH,
  DOOR_HEIGHT,
  HALF_WIDTH,
  ZB,
  ZT,
  BAND_LOW,
  BAND_HIGH,
  NOSE,
  STATIONS,
  ULTRA_STATIONS,
  WALL_U,
  wallShare,
  wallAt,
  section,
  noseAt,
  wallSkin,
} from './tramShape.ts';
import { farCar, farRing, farSkin } from './tramFar.ts';
import type { Doorway, VehicleModel } from './doors.ts';
import { solidTube } from './vehicle-tube.ts';
import {
  ALONG_X,
  assemble,
  besideDoors,
  bodyWithDoorways,
  doorLeaf,
  doorwayInterior,
  doorwayShell,
  leafWidth,
  sideStrip,
} from './doors.ts';

/** Which end of the tram a car is: a cab at the front, at the back, or neither. */
export type TramEnd = 'front' | 'rear' | 'middle';

/** Detail levels, near to far: low is the outline in colour blocks, lowest a few boxes. */
export type TramDetail = 'ultra' | 'high' | 'standard' | 'low' | 'lowest';

export interface TramCarOptions {
  readonly seed: number;
  readonly lineColor?: number;
  readonly end?: TramEnd;
  /** Metres, joint to joint; 8 for the game's trams. */
  readonly length?: number;
  /** Close-up build: rounder forms and every small part (see tramCarModel). */
  readonly ultra?: boolean;
  /** false leaves the rear cab's tail lamps out, for the game to draw as brake lights (see tramTailLamps). */
  readonly tailLamps?: boolean;
}

export interface TramOptions {
  readonly seed: number;
  readonly lineColor?: number;
  /** Cars, articulated; 4 for the game's trams. */
  readonly cars?: number;
  readonly carLength?: number;
  /** Metres between car middles: a car and a joint. */
  readonly spacing?: number;
  /** How far the right-hand doors are drawn open, 0 shut to 1 open. */
  readonly open?: number;
  /** `high` adds the interior seen through open doors; `ultra` the close-up build. */
  readonly detail?: TramDetail;
}

export interface TramCarPictureOptions extends TramCarOptions {
  /** How far the right-hand doors are drawn open, 0 shut to 1 open. */
  readonly open?: number;
  /** `high` adds the interior seen through open doors; `ultra` the close-up build. */
  readonly detail?: TramDetail;
}

/** One tram car as one build (see tramCarModel for the parts the game moves). */
export function tramCar(options: TramCarPictureOptions): AssetBuild {
  if (options.detail === 'low' || options.detail === 'lowest') {
    return farCar(options, options.detail === 'lowest');
  }
  const ultra = options.detail === 'ultra';
  return assemble(
    tramCarModel({ ...options, ultra }),
    options.open ?? 0,
    options.detail === 'high' || ultra,
  );
}

/** Ring stations of a skin over the nose, from station index `from` to `to`. */
function noseRings(
  from: number,
  to: number,
  u0: number,
  grow: number,
  stations: readonly number[] = STATIONS,
) {
  return [from, ...stations.filter((t) => t > from + 1e-9 && t < to - 1e-9), to].map((t) => {
    const n = noseAt(t);
    return { polygon: section(n.sx, n.zb, n.zt, u0, 1, grow), z: NOSE * t };
  });
}

/** A wheel arch as a thin half ring in the xy plane around the origin, 0.04 thick along z. */
function archRing(outer: number, inner: number, paint: Paint, steps: number): MeshData {
  const pts: [number, number][] = [];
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
  return extrude(pts, 0.04, paint, { bevel: 0 });
}

/**
 * One car of an articulated low-floor tram, facing +x, centred on the
 * origin at rail level. The cab ends get a pointed, sculpted nose: a raked
 * windscreen wrapping into the sides inside a line-colour visor, a thin LED
 * band and headlamp (or tail lamp) clusters, and a large destination display
 * above the glass. Every car has a continuous dark glass band, tumblehome
 * sides over a deep skirt, a double doorway on both sides (stops can be on
 * either), a smooth roof fairing over its batteries (there is no
 * pantograph), the line colour as a visor, a skirt stripe and a thin roof
 * line, and a bogie under its middle. Drawn once per car so the game can
 * bend a tram at its joints; the door leaves and the interior are models
 * of their own (doors.ts).
 */
export function tramCarModel(options: TramCarOptions): VehicleModel {
  const random = new Random(options.seed);
  const b = new AssetBuilder();
  const length = options.length ?? 8;
  const end = options.end ?? 'middle';
  const lineHex = options.lineColor ?? random.pick(LINE_COLORS);
  const half = length / 2;
  const halfWidth = HALF_WIDTH;
  const cabs: (1 | -1)[] = end === 'front' ? [1] : end === 'rear' ? [-1] : [];
  const bodyH = ZT - ZB;
  const ultra = options.ultra === true;
  const stations = ultra ? ULTRA_STATIONS : STATIONS;

  // A doorway through the middle of each car, where the sim's walkers board
  // (boarding.ts); the bogie under it is low enough to stay under the floor.
  const doorways: Doorway[] = [
    {
      x: 0,
      width: DOOR_WIDTH,
      sill: CLEARANCE + 0.03,
      top: CLEARANCE + 0.03 + DOOR_HEIGHT,
      sides: [-1, 1],
    },
  ];

  // Body: warm off-white with a deep skirt and tumblehome, the straight part
  // with its doorway holes and a sculpted nose on each cab end.
  random.range(0.8, 0.9);
  const shell: Paint = {
    color: scale(srgb(lineHex), 0.47),
  };
  const dark: Paint = { color: srgb(HEX.rubber) };
  const front = half - (cabs.includes(1) ? NOSE : 0);
  const rear = -half + (cabs.includes(-1) ? NOSE : 0);
  const centre = (front + rear) / 2;
  const sub = new AssetBuilder();
  bodyWithDoorways(sub, {
    section: section(1, ZB, ZT, 0, 1, 0, ZB + bodyH / 2),
    length: front - rear,
    centreZ: ZB + bodyH / 2,
    bevel: ultra && cabs.length === 0 ? 0.09 : 0,
    paint: shell,
    doorways: doorways.map((d) => ({ ...d, x: d.x - centre })),
    halfWidth,
  });
  b.include(sub.build(), place(centre, 0, 0));

  // Between the doorways, along the straight body: the dark skirt, the line
  // colour stripe above it and the glass band with its lit edge.
  const lit = random.range(0.38, 0.45);
  const interior = light(0xf0d8b0, lit + 0.05);
  // The windscreen is plain dark glass: the cab is not lit.
  const screen: Paint = { color: light(0x2a3a52, 0.07) };
  const windowMaterial = 'cabin';
  const stretches = besideDoors(rear, front, doorways, 1);
  const alongX = place(0, 0, 0).multiply(ALONG_X);
  for (const [a, c] of stretches) {
    const skirt: readonly (readonly [number, number, Paint, number])[] = [
      [0, 0.02, dark, 0.006],
      [0.045, 0.075, { color: light(lineHex, 2.6) }, 0.01],
    ];
    for (const [u0, u1, paint, grow] of skirt) {
      b.add(
        paint === dark ? 'rubber' : 'glow',
        loft(
          [
            { polygon: section(1, ZB, ZT, u0, u1, grow), z: a },
            { polygon: section(1, ZB, ZT, u0, u1, grow), z: c },
          ],
          paint,
          { top: true, bottom: true },
        ),
        alongX,
      );
    }
  }
  const bandMid = (BAND_LOW + BAND_HIGH) / 2;
  const glassPaint: Paint = { color: srgb(HEX.glass) };
  // Windows: tinted by day, a dim warm room at night.
  const windows: Paint = { color: interior };
  for (const side of [-1, 1] as const) {
    sideStrip(
      b,
      windowMaterial,
      rear - (cabs.includes(-1) ? 0.5 : 0),
      front + (cabs.includes(1) ? 0.5 : 0),
      doorways,
      side,
      side * wallAt(bandMid),
      BAND_LOW,
      0.06,
      BAND_HIGH - BAND_LOW,
      windows,
    );
  }
  // Mullions every 1.6 m (the doors sit between two of them) and a thin frit
  // line along the top and bottom of the band: single dark quads on the glass.
  const trimMesh = new MeshData();
  const trim: Paint = { color: srgb(HEX.rubber) };
  const mullions = [-3.2, -1.6, 1.6, 3.2].filter((x) => x > rear + 0.15 && x < front - 0.15);
  for (const side of [-1, 1] as const) {
    const y = side * (wallAt(bandMid) + 0.034);
    const flat = (x0: number, x1: number, z0: number, z1: number): void => {
      const corners: Vec3[] = [
        [x0, y, z0],
        [x1, y, z0],
        [x1, y, z1],
        [x0, y, z1],
      ];
      if (side > 0) {
        corners.reverse();
      }
      trimMesh.quad(
        corners[0] ?? [0, 0, 0],
        corners[1] ?? [0, 0, 0],
        corners[2] ?? [0, 0, 0],
        corners[3] ?? [0, 0, 0],
        trim,
      );
    };
    for (const x of mullions) {
      flat(x - 0.05, x + 0.05, BAND_LOW, BAND_HIGH);
    }
    for (const [a, c] of besideDoors(
      rear - (cabs.includes(-1) ? 0.5 : 0),
      front + (cabs.includes(1) ? 0.5 : 0),
      doorways,
      side,
    )) {
      flat(a, c, BAND_LOW, BAND_LOW + 0.08);
      flat(a, c, BAND_HIGH - 0.08, BAND_HIGH);
    }
  }
  b.add('rubber', trimMesh);
  doorwayShell(b, doorways, halfWidth, interior, 'cabin');

  // Roof: a low, long pod over the batteries and HVAC, tapered at both ends, with the
  // line-colour neon running on one continuous line over it.
  const fairingLength = Math.min(0.62 * length, front - rear - 1);
  const fairingH = 0.2;
  const podStations = ultra ? 5 : 3;
  const podPoints = ultra ? 9 : 5;
  const podShape = (f: number): [number, number] => {
    const e = Math.sin(Math.PI * f);
    return [0.3 + 0.7 * e ** 0.5, 0.1 + 0.9 * e ** 0.45];
  };
  const fairing = Array.from({ length: podStations }, (_, k) => {
    const f = k / (podStations - 1);
    const [w, h] = podShape(f);
    return {
      polygon: Array.from({ length: podPoints }, (_, m): [number, number] => {
        const a = (m / (podPoints - 1)) * Math.PI;
        return [
          0.72 * w * Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.7,
          h * fairingH * Math.sin(a) ** 0.55,
        ];
      }),
      z: f * fairingLength,
    };
  });
  b.add(
    'paint',
    loft(fairing, shell, { top: true, bottom: true }),
    place(centre - fairingLength / 2, 0, ZT - 0.03).multiply(ALONG_X),
  );
  {
    const x0 = centre - fairingLength / 2;
    const roof = ZT + 0.012;
    const line: Vec3[] = [[rear + (cabs.includes(-1) ? 0.3 : 0.4), 0, roof]];
    const samples = ultra ? 8 : 2;
    for (let k = 0; k <= samples; k++) {
      const f = k / samples;
      const top = ZT - 0.03 + podShape(f)[1] * fairingH + 0.012;
      line.push([x0 + f * fairingLength, 0, Math.max(roof, top)]);
    }
    line.push([front - (cabs.includes(1) ? 0.3 : 0.4), 0, roof]);
    // A flat ribbon, straight along the centreline; it only rises and falls over the pod.
    const ribbon = new MeshData();
    const neonPaint: Paint = { color: light(lineHex, 3) };
    for (let k = 0; k + 1 < line.length; k++) {
      const p = line[k] ?? [0, 0, 0];
      const q = line[k + 1] ?? [0, 0, 0];
      ribbon.quad(
        [p[0], -0.035, p[2]],
        [q[0], -0.035, q[2]],
        [q[0], 0.035, q[2]],
        [p[0], 0.035, p[2]],
        neonPaint,
      );
    }
    b.add('glow', ribbon);
  }

  // Cab ends: nose, windscreen in its visor, light signature and displays.
  const destColor = random.pick([0xffa63d, 0xffffff, 0xb4ff2b]);
  const display = signPaint(light(destColor, 4), 0.2, random.seed());
  for (const sign of cabs) {
    const base = sign * (half - NOSE);
    const frame = place(base, 0, 0, sign > 0 ? 0 : Math.PI);
    const at = (x: number, y: number, z: number, yaw = 0): Matrix4 =>
      frame.clone().multiply(place(x, y, z, yaw));
    const nose = new Matrix4().copy(frame).multiply(ALONG_X);
    // The nose is built in bands, so the windscreen is cut out of the body: below the
    // glass, the frame round it, the glass itself and the header above. No body face
    // lies where the glass is, and the glass is the only surface there.
    {
      const lowEnd = noseAt(GLASS_END).zt - 0.3;
      const pad = 0.04;
      const FRAME_END = GLASS_END + 0.03;
      const KINKS = ultra ? WALL_U.slice(1, -1) : [];
      const edges = (t: number): { lo: number; hi: number; pad: number } => {
        const n = noseAt(t);
        const f = Math.min(1, Math.max(0, (t - GLASS_FLAT) / (GLASS_END - GLASS_FLAT)));
        const low = GLASS_LO + f * f * (3 - 2 * f) * (lowEnd - GLASS_LO);
        const h = n.zt - n.zb;
        return {
          lo: Math.max(0, (low - n.zb) / h),
          hi: Math.min(1, (GLASS_HI - n.zb) / h),
          pad: pad / h,
        };
      };
      // A ring over the share ua..ub of the nose's height, on its true outline.
      const band = (t: number, ua: number, ub: number, kinks: readonly number[]) => {
        const n = noseAt(t);
        const us = [ua, ...kinks.map((k) => Math.min(ub, Math.max(ua, k))), ub];
        const right = us.map((u): [number, number] => [
          HALF_WIDTH * n.sx * wallShare(u),
          n.zb + u * (n.zt - n.zb),
        ]);
        const left = right.map(([x, y]): [number, number] => [-x, y]).reverse();
        return { polygon: [...right, ...left], z: NOSE * t, ua, ub, m: us.length };
      };
      // A loft of those rings that leaves out collapsed faces and the faces inside the body.
      const slab = (
        ts: readonly number[],
        from: (t: number) => number,
        to: (t: number) => number,
        paint: Paint,
        kinks: readonly number[] = KINKS,
      ): MeshData => {
        const mesh = new MeshData();
        const rings = ts.map((t) => band(t, from(t), to(t), kinks));
        for (let r = 0; r + 1 < rings.length; r++) {
          const lo = rings[r];
          const up = rings[r + 1];
          if (lo === undefined || up === undefined) {
            continue;
          }
          const n = lo.polygon.length;
          const outsideTop = lo.ub >= 1 - 1e-9 || up.ub >= 1 - 1e-9;
          const outsideBottom = lo.ua <= 1e-9 || up.ua <= 1e-9;
          for (let i = 0; i < n; i++) {
            if ((i === lo.m - 1 && !outsideTop) || (i === n - 1 && !outsideBottom)) {
              continue;
            }
            const a = lo.polygon[i] ?? [0, 0];
            const c0 = lo.polygon[(i + 1) % n] ?? [0, 0];
            const c1 = up.polygon[(i + 1) % n] ?? [0, 0];
            const d = up.polygon[i] ?? [0, 0];
            if (
              Math.hypot(c0[0] - a[0], c0[1] - a[1]) < 1e-5 &&
              Math.hypot(c1[0] - d[0], c1[1] - d[1]) < 1e-5
            ) {
              continue;
            }
            const pa: Vec3 = [a[0], a[1], lo.z];
            const pb: Vec3 = [c0[0], c0[1], lo.z];
            const pc: Vec3 = [c1[0], c1[1], up.z];
            const pd: Vec3 = [d[0], d[1], up.z];
            // Only triangles with an area: a collapsed edge leaves one, a collapsed ring none.
            for (const t of [
              [pa, pb, pc],
              [pa, pc, pd],
            ] as const) {
              const [p, q, r] = t;
              const ux = q[0] - p[0],
                uy = q[1] - p[1],
                uz = q[2] - p[2];
              const vx = r[0] - p[0],
                vy = r[1] - p[1],
                vz = r[2] - p[2];
              if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 1e-6) {
                mesh.tri(p, q, r, paint, [
                  [0, 0],
                  [Math.hypot(ux, uy, uz), 0],
                  [Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz)],
                ]);
              }
            }
          }
        }
        return mesh;
      };
      const glassT = ultra
        ? [A_PILLAR, 0.27, 0.31, 0.34, 0.37, 0.41, 0.45, 0.5, GLASS_END]
        : [A_PILLAR, 0.37, GLASS_END];
      const allT = [...glassT, FRAME_END];
      const roofT = glassT;
      const lo = (t: number) => edges(t).lo;
      const hi = (t: number) => edges(t).hi;
      const loPad = (t: number) => Math.max(0, lo(t) - edges(t).pad);
      const hiPad = (t: number) => Math.min(1, hi(t) + edges(t).pad);
      const body = new MeshData();
      body.append(loft(noseRings(0, A_PILLAR, 0, 0, stations), shell));
      body.append(loft(noseRings(FRAME_END, 1, 0, 0, stations), shell, { top: true }));
      body.append(slab(allT, () => 0, loPad, shell));
      body.append(slab(allT, hiPad, () => 1, shell));
      b.add('paint', body, nose);
      const frame = new MeshData();
      frame.append(slab([GLASS_END, FRAME_END], loPad, hiPad, dark));
      frame.append(slab(glassT, loPad, lo, dark));
      frame.append(slab(roofT, hi, hiPad, dark));
      b.add('rubber', frame, nose);
      // The glass is one smooth pane: each side's strip gets normals from its neighbours,
      // so the quads' diagonals do not show as slivers of different light.
      const pane = new MeshData();
      const grid = glassT.map((t) => band(t, lo(t), hi(t), []));
      for (const e of [0, 2] as const) {
        const at = (r: number, k: number): Vec3 => {
          const p = grid[r]?.polygon[e + k] ?? [0, 0];
          return [p[0], p[1], grid[r]?.z ?? 0];
        };
        const normal = (r: number, k: number, flat: Vec3): Vec3 => {
          const a = at(Math.max(0, r - 1), k);
          const c = at(Math.min(grid.length - 1, r + 1), k);
          const h = at(r, 1);
          const g = at(r, 0);
          const u: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
          const v: Vec3 = [h[0] - g[0], h[1] - g[1], h[2] - g[2]];
          let n: Vec3 = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
          ];
          if (n[0] * flat[0] + n[1] * flat[1] + n[2] * flat[2] < 0) {
            n = [-n[0], -n[1], -n[2]];
          }
          const len = Math.hypot(...n) || 1;
          return [n[0] / len, n[1] / len, n[2] / len];
        };
        for (let r = 0; r + 1 < grid.length; r++) {
          const flat = faceNormal(at(r, 0), at(r, 1), at(r + 1, 1));
          const corners: [number, number][] = [
            [r, 0],
            [r, 1],
            [r + 1, 1],
            [r + 1, 0],
          ];
          for (const tri of [
            [0, 1, 2],
            [0, 2, 3],
          ]) {
            for (const j of tri) {
              const [cr, ck] = corners[j] ?? [0, 0];
              pane.vertex(at(cr, ck), normal(cr, ck, flat), [ck, cr], screen);
            }
          }
        }
      }
      b.add('cabin', pane, nose);
    }
    // Destination display on the forehead, above the glass: a dark panel with lit text.
    const t0 = 0.22;
    const t1 = 0.34;
    const forehead = noseAt((t0 + t1) / 2).zt;
    const slope = Math.atan2(noseAt(t0).zt - noseAt(t1).zt, NOSE * (t1 - t0));
    const tilt = new Matrix4().makeRotationY(-(Math.PI / 2 - slope));
    const onForehead = (lift: number): Matrix4 =>
      at(NOSE * ((t0 + t1) / 2), 0, forehead + lift).multiply(tilt);
    b.add('glass', box(0.03, 1.55, 0.3, glassPaint), onForehead(0.02));
    b.add('sign', box(0.03, 1.4, 0.2, display), onForehead(0.035));
    if (sign > 0 || options.tailLamps !== false) {
      b.add('glow', cabLamps(length, sign, ultra));
    }
  }
  // Side displays by the cab-end door.
  for (const sign of cabs) {
    for (const side of [-1, 1] as const) {
      if (ultra) {
        b.add(
          'glass',
          box(1.0, 0.04, 0.3, glassPaint),
          place(sign * 1.45, side * wallAt(2.45), 2.45),
        );
      }
      b.add(
        'sign',
        box(0.9, 0.04, 0.2, display),
        place(sign * 1.45, side * (wallAt(2.45) + 0.012), 2.45),
      );
    }
  }
  if (cabs.includes(1)) {
    b.light({
      position: [half + 1.5, 0, 0.8],
      color: light(HEX.led, 1),
      intensity: 150,
      range: 20,
    });
  }

  // The bogie: a dark recess in the skirt with a hint of wheel, and its frame under the floor.
  const recess = (x0: number, x1: number, u0: number, u1: number, paint: Paint, grow: number) =>
    loft(
      [x0, x1].map((z) => ({ polygon: section(1, ZB, ZT, u0, u1, grow), z })),
      paint,
      { top: true, bottom: true },
    );
  if (!ultra) {
    b.add('rubber', recess(-1.05, 1.05, 0, 0.13, dark, 0.012), alongX);
  }
  if (ultra) {
    // Close-up parts: everything that only shows from a few metres.
    const rubber: Paint = { color: srgb(HEX.rubber) };
    const steel: Paint = { color: srgb(0xaab2bb) };
    const hub: Paint = { color: srgb(0x5a5f66) };
    const seam: Paint = { color: srgb(0x15181c) };
    const frames = new MeshData();
    // Panel lines on the lower body, between the doorways, and a belt line under the glass.
    for (const side of [-1, 1] as const) {
      for (const [x0, x1] of besideDoors(rear, front, doorways, side)) {
        const n = Math.max(1, Math.round((x1 - x0) / 1.3));
        for (let k = 1; k < n; k++) {
          const x = x0 + ((x1 - x0) * k) / n;
          wallSkin(frames, side, x - 0.007, x + 0.007, 0.8, BAND_LOW - 0.1, 0.012, seam);
        }
        wallSkin(frames, side, x0 + 0.08, x1 - 0.08, BAND_LOW - 0.1, BAND_LOW - 0.085, 0.012, seam);
        wallSkin(frames, side, x0 + 0.08, x1 - 0.08, 0.74, 0.755, 0.012, seam);
      }
    }
    // Door seams: a thin dark line either side of every doorway and a header line.
    for (const d of doorways) {
      for (const side of d.sides) {
        for (const sx of [-1, 1]) {
          const xs = d.x + sx * (d.width / 2 + 0.075);
          wallSkin(frames, side, xs - 0.007, xs + 0.007, d.sill, d.top + 0.05, 0.012, seam);
        }
        wallSkin(
          frames,
          side,
          d.x - d.width / 2 - 0.075,
          d.x + d.width / 2 + 0.075,
          d.top + 0.04,
          d.top + 0.055,
          0.012,
          seam,
        );
      }
    }
    b.add('rubber', frames);
    // Bogie: two axles with steel wheels, brake discs and a frame, seen under the skirt and
    // in a dark arch on each side.
    for (const ax of [-0.65, 0.65]) {
      b.add(
        'metal',
        cylinder(0.05, 1.7, hub, 5),
        place(ax, -0.85, 0.33).multiply(rotateX(-Math.PI / 2)),
      );
      for (const side of [-1, 1] as const) {
        const wheel = place(ax, side * 0.9, 0.33).multiply(rotateX((side * Math.PI) / 2));
        b.add('metal', cylinder(0.33, 0.1, steel, 10), wheel.clone().multiply(place(0, 0, -0.04)));
        b.add('metal', cylinder(0.14, 0.13, hub, 8), wheel.clone().multiply(place(0, 0, -0.065)));
        b.add(
          'rubber',
          cylinder(0.24, 0.02, rubber, 8),
          wheel.clone().multiply(place(0, 0, -0.075 + 0.03)),
        );
        // Dark arch over the wheel on the skirt, with a steel lip.
        const y = side * (wallAt(0.45) + 0.012);
        const arch = place(ax, y, 0.33).multiply(rotateX(Math.PI / 2));
        b.add('rubber', archRing(0.5, 0.42, rubber, 4), arch);
        // Frame: a side beam, a damper and a coil spring.
        b.add('rubber', box(1.1, 0.12, 0.12, rubber), place(ax, side * 0.78, 0.45));
      }
    }
    b.add('rubber', box(0.25, 1.5, 0.12, rubber), place(0, 0, 0.45));
    // Cab ends: wipers, lamp bezels, a bumper and a coupler cap.
    for (const sign of cabs) {
      const frame = place(sign * (half - NOSE), 0, 0, sign > 0 ? 0 : Math.PI);
      const at = (x: number, y: number, z: number, yaw = 0): Matrix4 =>
        frame.clone().multiply(place(x, y, z, yaw));
      // Wipers parked low on the screen, tilted with it.
      const zAt = (t: number, u: number): number => {
        const n = noseAt(t);
        return n.zb + u * (n.zt - n.zb);
      };
      const slope = Math.atan2(zAt(0.3, 0.32) - zAt(0.6, 0.32), NOSE * 0.3);
      const tilt = new Matrix4().makeRotationY(-(Math.PI / 2 - slope));
      for (const y of [-0.62, 0.3]) {
        b.add(
          'rubber',
          box(0.02, 0.7, 0.03, rubber),
          at(NOSE * 0.45, y, zAt(0.45, 0.32) + 0.02).multiply(tilt),
        );
      }
      // Bumper and coupler cap on the nose tip.
      b.add('rubber', box(0.24, 0.95, 0.18, rubber), at(NOSE - 0.1, 0, ZB + 0.02));
      b.add(
        'metal',
        cylinder(0.07, 0.16, steel, 10),
        at(NOSE + 0.03, 0, ZB + 0.11).multiply(new Matrix4().makeRotationY(Math.PI / 2)),
      );
      b.add('rubber', box(0.4, 0.5, 0.1, rubber), at(NOSE - 0.3, 0, 0.18));
      // Dark bezels round each lamp cluster.
      for (const side of [-1, 1] as const) {
        const t = 0.8;
        const n = noseAt(t);
        const hw = HALF_WIDTH * n.sx * wallShare(0.3);
        const slopeY =
          ((noseAt(t + 0.02).sx - noseAt(t - 0.02).sx) * HALF_WIDTH * wallShare(0.3)) /
          (0.04 * NOSE);
        b.add(
          'rubber',
          box(0.03, 0.38, 0.17, rubber),
          at(
            NOSE * t,
            side * (hw - 0.004),
            n.zb + (n.zt - n.zb) * 0.3 - 0.035,
            Math.atan2(side, -slopeY),
          ),
        );
      }
    }
  }
  if (ultra) {
    // Gangway frame on each end without a cab: a dark recess with a rim.
    for (const sign of [1, -1] as const) {
      if (cabs.includes(sign)) {
        continue;
      }
      const x = sign * (half + 0.005);
      b.add(
        'rubber',
        // A bevel of half its thickness would close into slivers.
        box(0.03, 1.9, 2.5, { color: srgb(0x2e343c) }),
        place(x, 0, ZB + 0.25),
      );
      for (const y of [-0.98, 0.98]) {
        b.add('rubber', box(0.08, 0.07, 2.6, dark), place(x, y, ZB + 0.2));
      }
      for (const z of [ZB + 0.2, ZB + 2.75]) {
        b.add('rubber', box(0.08, 2.05, 0.07, dark), place(x, 0, z));
      }
    }
  }
  return {
    body: b.build(),
    leaf: ultra
      ? doorLeaf(leafWidth(DOOR_WIDTH), DOOR_HEIGHT - 0.02, interior, {
          panel: BAND_LOW - CLEARANCE - 0.03,
          bodyPaint: shell,
          header: CLEARANCE + 0.03 + DOOR_HEIGHT - 0.02 - BAND_HIGH,
          glass: 'cabin' as const,
        })
      : simpleLeaf(leafWidth(DOOR_WIDTH), DOOR_HEIGHT - 0.02, shell, interior),
    interior: doorwayInterior(doorways, halfWidth, interior, 'cabin', ultra ? 8 : 4),
    doorways,
    halfWidth,
  };
}

/** A door leaf at city distance: a body-colour panel and one pane of glass. */
function simpleLeaf(width: number, height: number, body: Paint, glass: Vec3): AssetBuild {
  const panel = BAND_LOW - CLEARANCE - 0.03;
  const b = new AssetBuilder();
  b.add('paint', box(width, 0.04, panel, body), place(0, 0, 0));
  b.add('cabin', box(width, 0.03, height - panel, { color: glass }), place(0, 0, panel));
  return b.build();
}

export interface TramJointOptions {
  /** Metres along the tram; a little more than the gap so it tucks into both cars. */
  readonly length?: number;
  /** The neon ring round its middle, 0xRRGGBB. */
  readonly neon?: number;
  /** Close-up build: finer pleats and a window band of cabin glass. */
  readonly ultra?: boolean;
  /** `low` and `lowest` are plain dark boxes. */
  readonly far?: 'low' | 'lowest';
}

/** Blue, so the joints read apart from the line colour on the cars. */
const JOINT_NEON = 0x2f8bff;

/**
 * The bellows between 2 tram cars, centred on the origin at rail level,
 * facing +x: dark pleated rubber in the cars' section, a dark glass band
 * running on across it and a blue accent line along its roof. The game draws
 * one per joint, halfway between the cars and turned halfway between them,
 * so it bends with the tram.
 */
export function tramJoint(options: TramJointOptions = {}): AssetBuild {
  const b = new AssetBuilder();
  const length = options.length ?? 0.9;
  if (options.far !== undefined) {
    const lowest = options.far === 'lowest';
    const ring = farRing(0.96, ZB - 0.02, ZT - 0.03, 0, lowest);
    const rings = [-length / 2, length / 2].map((z) => ({ polygon: ring, z }));
    b.add('rubber', farSkin(rings, { color: srgb(HEX.rubber) }), place(0, 0, 0).multiply(ALONG_X));
    return b.build();
  }
  const rubber: Paint = { color: srgb(HEX.rubber) };
  // Pleats: dark rings that breathe in and out along the joint, down to the skirt.
  const zb = ZB - 0.02;
  const zt = ZT - 0.03;
  const ultra = options.ultra === true;
  const widths = ultra ? [0.975, 0.94, 0.925, 0.94, 0.975] : [0.96, 0.96];
  const stations = ultra ? [0, 0.25, 0.5, 0.75, 1] : [0, 1];
  const along = place(-length / 2, 0, 0).multiply(ALONG_X);
  const rings = (u0: number, u1: number, grow: number) =>
    stations.map((f, i) => ({
      polygon: section(widths[i] ?? 1, zb, zt, u0, u1, grow),
      z: f * length,
    }));
  b.add('rubber', loft(rings(0, 1, 0), rubber), along);
  // Only the window band runs on over the bellows, dim, following the pleats.
  if (ultra) {
    b.add(
      'cabin',
      loft(rings((BAND_LOW - zb) / (zt - zb), (BAND_HIGH - zb) / (zt - zb), 0.01), {
        color: light(0xb4c6dc, 0.25),
      }),
      along,
    );
  }
  const neon: Paint = { color: light(options.neon ?? JOINT_NEON, 4) };
  for (const side of [-1, 1]) {
    b.add(
      'glow',
      box(length, 0.03, 0.035, neon),
      place(0, side * (wallAt(ZT - 0.07) * 0.955 + 0.02), ZT - 0.07),
    );
  }
  return b.build();
}

/**
 * A whole articulated tram, straight, facing +x and centred on the
 * origin: `cars` cars with bellows (tramJoint) at the joints. For pictures; the
 * game draws the cars one by one.
 */
export function tram(options: TramOptions): AssetBuild {
  const random = new Random(options.seed);
  const cars = options.cars ?? 4;
  const carLength = options.carLength ?? 8;
  const spacing = options.spacing ?? 8.6;
  const lineColor = options.lineColor ?? random.pick(LINE_COLORS);
  const seed = random.seed();
  const b = new AssetBuilder();
  const first = ((cars - 1) * spacing) / 2;
  for (let c = 0; c < cars; c++) {
    const end: TramEnd = c === 0 ? 'front' : c === cars - 1 ? 'rear' : 'middle';
    b.include(
      tramCar({
        seed: seed + c,
        lineColor,
        end,
        length: carLength,
        ...(options.open === undefined ? {} : { open: options.open }),
        ...(options.detail === undefined ? {} : { detail: options.detail }),
      }),
      place(first - c * spacing, 0, 0),
    );
  }
  // Bellows between cars, as the game draws them.
  const joint = tramJoint({
    length: spacing - carLength + 0.3,
    ...(options.detail === 'ultra' ? { ultra: true } : {}),
    ...(options.detail === 'low' || options.detail === 'lowest' ? { far: options.detail } : {}),
  });
  for (let c = 0; c < cars - 1; c++) {
    b.include(joint, place(first - (c + 0.5) * spacing, 0, 0));
  }
  return b.build();
}

/** Tail lamps when not braking: the renderer lifts them by BRAKE_GAIN over this. */
const TAIL = 0xff1a2a;

/**
 * A cab's light signature, car space: the LED band across the face, hugging
 * the nose where the windscreen ends, and the lamp clusters low on the nose,
 * tilted to its curve. White at the front cab (`sign` 1), red at the back.
 */
function cabLamps(length: number, sign: 1 | -1, ultra: boolean): MeshData {
  const out = new MeshData();
  const frame = place(sign * (length / 2 - NOSE), 0, 0, sign > 0 ? 0 : Math.PI);
  const at = (x: number, y: number, z: number, yaw = 0): Matrix4 =>
    frame.clone().multiply(place(x, y, z, yaw));
  const path: Vec3[] = [];
  const bandSteps = ultra ? 3 : 1;
  for (let i = -bandSteps; i <= bandSteps; i++) {
    const y = (i / bandSteps) * 0.82;
    const t = Math.min(1, Math.sqrt((1 - (y / (HALF_WIDTH * 0.985)) ** 2) / 0.8));
    path.push([NOSE * t + 0.022, y, noseAt(t).zt + 0.005]);
  }
  out.append(
    solidTube(path, 0.02, { color: sign > 0 ? light(HEX.led, 6) : light(TAIL, 4) }, 4),
    frame,
  );
  for (const side of [-1, 1] as const) {
    const t = 0.8;
    const n = noseAt(t);
    const hw = HALF_WIDTH * n.sx * wallShare(0.3);
    const slopeY =
      ((noseAt(t + 0.02).sx - noseAt(t - 0.02).sx) * HALF_WIDTH * wallShare(0.3)) / (0.04 * NOSE);
    const yaw = Math.atan2(side, -slopeY);
    out.append(
      box(0.04, 0.3, 0.1, { color: sign > 0 ? light(HEX.led, 9) : light(TAIL, 6) }),
      at(NOSE * t, side * (hw + 0.004), n.zb + (n.zt - n.zb) * 0.3, yaw),
    );
  }
  return out;
}

/** A rear cab's tail lamps, apart from its model (built with tailLamps: false) so the renderer can light them as brake lights. */
export function tramTailLamps(length: number, ultra = false): MeshData {
  return cabLamps(length, -1, ultra);
}

/** A tram cab's hazard lights, at its cab end: `end` as tramCar's (see hazardLamps). */
export function tramHazards(length: number, end: TramEnd): MeshData {
  const ends: (1 | -1)[] = end === 'front' ? [1] : end === 'rear' ? [-1] : [];
  const out = new MeshData();
  const paint = { color: light(HAZARD, HAZARD_OFF) };
  for (const sign of ends) {
    const frame = place(sign * (length / 2 - NOSE), 0, 0, sign > 0 ? 0 : Math.PI);
    const at = (x: number, y: number, z: number, yaw = 0): Matrix4 =>
      frame.clone().multiply(place(x, y, z, yaw));
    // On the nose's tip face, inboard of the lamp clusters.
    const tip = noseAt(1);
    for (const side of [-1, 1] as const) {
      out.append(
        box(0.04, 0.26, 0.16, paint),
        at(NOSE + 0.012, side * 0.34, (tip.zb + tip.zt) / 2),
      );
    }
    // On each flank of the nose, flat on its skin: midway between two of its ring
    // stations (STATIONS), where the loft between them is a straight chord.
    const [t0, t1] = [0.3, 0.6];
    const z = CLEARANCE + 0.6;
    const halfAt = (t: number): number => {
      const n = noseAt(t);
      return HALF_WIDTH * n.sx * wallShare((z - n.zb) / (n.zt - n.zb));
    };
    const y0 = halfAt(t0);
    const y1 = halfAt(t1);
    const slope = Math.atan2(y1 - y0, NOSE * (t1 - t0));
    for (const side of [-1, 1] as const) {
      out.append(
        box(0.4, 0.05, 0.15, paint),
        at(NOSE * ((t0 + t1) / 2), side * ((y0 + y1) / 2 + 0.015), z, side * slope),
      );
    }
  }
  return out;
}
