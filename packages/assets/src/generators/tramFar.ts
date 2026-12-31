import { Matrix4 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { MeshData } from '../kit/mesh.ts';
import type { Paint } from '../kit/mesh.ts';
import { ALONG_X } from './doors.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { LINE_COLORS } from './bus.ts';
import type { TramCarOptions } from './tram.ts';
import {
  A_PILLAR,
  BAND_HIGH,
  BAND_LOW,
  GLASS_END,
  GLASS_FLAT,
  GLASS_HI,
  GLASS_LO,
  HALF_WIDTH,
  NOSE,
  ZB,
  ZT,
  noseAt,
  wallShare,
  wallSkin,
} from './tramShape.ts';

interface Ring {
  polygon: [number, number][];
  z: number;
}

/** A section for the far levels: skirt, waist and roof (`rect`: one box), mirrored, ending on the underside. */
export function farRing(
  sx: number,
  zb: number,
  zt: number,
  grow: number,
  rect: boolean,
): [number, number][] {
  const h = zt - zb;
  const right: [number, number][] = rect
    ? [
        [HALF_WIDTH * sx * 0.97 + grow, zb],
        [HALF_WIDTH * sx * 0.97 + grow, zt],
      ]
    : [0, 0.4, 1].map((u): [number, number] => [
        HALF_WIDTH * sx * wallShare(u) + grow,
        zb + u * h + grow * u,
      ]);
  return [...right, ...right.map(([x, y]): [number, number] => [-x, y]).reverse()];
}

/** Rings joined by quads, but not on the underside (the last edge); `cap` closes the last ring. */
export function farSkin(
  rings: readonly Ring[],
  paint: Paint,
  cap = false,
  capFirst = false,
): MeshData {
  const mesh = new MeshData();
  const first = rings[0];
  if (capFirst && first !== undefined) {
    const p = first.polygon;
    for (let i = 1; i + 1 < p.length; i++) {
      const a = p[0] ?? [0, 0];
      const b = p[i] ?? [0, 0];
      const c = p[i + 1] ?? [0, 0];
      mesh.tri([a[0], a[1], first.z], [c[0], c[1], first.z], [b[0], b[1], first.z], paint, [
        [0, 0],
        [1, 0],
        [0, 1],
      ]);
    }
  }
  for (let r = 0; r + 1 < rings.length; r++) {
    const lo = rings[r];
    const up = rings[r + 1];
    if (lo === undefined || up === undefined) {
      continue;
    }
    const n = lo.polygon.length;
    for (let i = 0; i < n - 1; i++) {
      const a = lo.polygon[i] ?? [0, 0];
      const b = lo.polygon[i + 1] ?? [0, 0];
      const c = up.polygon[i + 1] ?? [0, 0];
      const d = up.polygon[i] ?? [0, 0];
      mesh.quad(
        [a[0], a[1], lo.z],
        [b[0], b[1], lo.z],
        [c[0], c[1], up.z],
        [d[0], d[1], up.z],
        paint,
      );
    }
  }
  const last = rings.at(-1);
  if (cap && last !== undefined) {
    const p = last.polygon;
    for (let i = 1; i + 1 < p.length; i++) {
      const a = p[0] ?? [0, 0];
      const b = p[i] ?? [0, 0];
      const c = p[i + 1] ?? [0, 0];
      mesh.tri([a[0], a[1], last.z], [b[0], b[1], last.z], [c[0], c[1], last.z], paint, [
        [0, 0],
        [1, 0],
        [0, 1],
      ]);
    }
  }
  return mesh;
}

/**
 * A car for 200 m and more: the outline in colour blocks. `low` keeps the nose, the
 * windscreen, the window band, the line-colour stripe and neon, the roof pod and lamps;
 * `lowest` a box, a nose, and the glass, stripe and lamp colours. No doors, bogies or interior.
 */
export function farCar(options: TramCarOptions, lowest: boolean): AssetBuild {
  const random = new Random(options.seed);
  const lineHex = options.lineColor ?? random.pick(LINE_COLORS);
  random.range(0.8, 0.9);
  const interior = light(0xf0d8b0, random.range(0.38, 0.45) + 0.05);
  const length = options.length ?? 8;
  const end = options.end ?? 'middle';
  const half = length / 2;
  const cabs: (1 | -1)[] = end === 'front' ? [1] : end === 'rear' ? [-1] : [];
  const front = half - (cabs.includes(1) ? NOSE : 0);
  const rear = -half + (cabs.includes(-1) ? NOSE : 0);
  const shell: Paint = { color: scale(srgb(lineHex), 0.47) };
  // Standard's lit band is cut by dark pillars, so these blocks average dimmer than the room.
  const windows: Paint = { color: scale(interior, lowest ? 0.6 : 0.72) };
  const screen: Paint = { color: light(0x2a3a52, 0.07) };
  const stripe: Paint = { color: light(lineHex, 2.6) };
  const b = new AssetBuilder();
  const alongX = place(0, 0, 0).multiply(ALONG_X);
  b.add(
    'paint',
    farSkin(
      [rear, front].map((z) => ({ polygon: farRing(1, ZB, ZT, 0, lowest), z })),
      shell,
      false,
      true,
    ),
    alongX,
  );
  const sideMesh = new MeshData();
  const signMesh = new MeshData();
  const destPaint: Paint = { color: light(0xffa63d, 3) };
  const stripeMesh = new MeshData();
  const lat = HALF_WIDTH * 0.97 + 0.012;
  const flat = (
    mesh: MeshData,
    side: 1 | -1,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    paint: Paint,
  ) => {
    const y = side * lat;
    if (side < 0) {
      mesh.quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], paint);
    } else {
      mesh.quad([x1, y, z0], [x0, y, z0], [x0, y, z1], [x1, y, z1], paint);
    }
  };
  const z0 = ZB + 0.045 * (ZT - ZB);
  const z1 = ZB + 0.075 * (ZT - ZB);
  for (const side of [-1, 1] as const) {
    const x0 = rear - (cabs.includes(-1) ? 0.5 : 0);
    const x1 = front + (cabs.includes(1) ? 0.5 : 0);
    if (lowest) {
      flat(sideMesh, side, x0, x1, BAND_LOW, BAND_HIGH, windows);
      flat(stripeMesh, side, rear, front, z0, z1, stripe);
    } else {
      // The band runs through the glazed doors; two thin dark stripes mark each door's edges.
      const cx = (front + rear) / 2;
      wallSkin(sideMesh, side, x0, x1, BAND_LOW, BAND_HIGH, 0.012, windows);
      for (const edge of [-0.65, 0.65]) {
        wallSkin(
          sideMesh,
          side,
          cx + edge - 0.04,
          cx + edge + 0.04,
          BAND_LOW,
          BAND_HIGH,
          0.02,
          screen,
        );
      }
      for (const e of cabs) {
        // The side destination display by the cab-end door.
        wallSkin(signMesh, side, e * 1.45 - 0.45, e * 1.45 + 0.45, 2.35, 2.55, 0.02, destPaint);
      }
      wallSkin(stripeMesh, side, rear, front, z0, z1, 0.012, stripe);
    }
  }
  b.add('cabin', sideMesh);
  b.add('glow', signMesh);
  b.add('glow', stripeMesh);
  if (!lowest) {
    // The skirt under the stripe, and the roof pod with the line-colour neon over it.
    const skirt = new MeshData();
    for (const side of [-1, 1] as const) {
      wallSkin(skirt, side, rear, front, ZB, z0, 0.012, { color: srgb(HEX.rubber) });
    }
    b.add('rubber', skirt);
    const fairingLength = Math.min(0.62 * length, front - rear - 1);
    const centre = (front + rear) / 2;
    const pod = [0, 0.5, 1].map((f) => {
      const e = Math.sin(Math.PI * f);
      const w = 0.72 * (0.3 + 0.7 * e ** 0.5);
      const h = 0.2 * (0.1 + 0.9 * e ** 0.45);
      return {
        polygon: [
          [w, 0],
          [w * 0.7, h],
          [-w * 0.7, h],
          [-w, 0],
        ] as [number, number][],
        z: f * fairingLength,
      };
    });
    b.add(
      'paint',
      farSkin(pod, shell),
      place(centre - fairingLength / 2, 0, ZT - 0.03).multiply(ALONG_X),
    );
    const roof = ZT + 0.012;
    const top = ZT - 0.03 + 0.2 + 0.012;
    const line: [number, number][] = [
      [rear + (cabs.includes(-1) ? 0.3 : 0.4), roof],
      [centre, top],
      [front - (cabs.includes(1) ? 0.3 : 0.4), roof],
    ];
    const ribbon = new MeshData();
    for (let k = 0; k + 1 < line.length; k++) {
      const p = line[k] ?? [0, 0];
      const q = line[k + 1] ?? [0, 0];
      ribbon.quad(
        [p[0], -0.035, p[1]],
        [q[0], -0.035, q[1]],
        [q[0], 0.035, q[1]],
        [p[0], 0.035, p[1]],
        { color: light(lineHex, 3) },
      );
    }
    b.add('glow', ribbon);
  }
  for (const sign of cabs) {
    const frame = place(sign * (half - NOSE), 0, 0, sign > 0 ? 0 : Math.PI);
    const nose = new Matrix4().copy(frame).multiply(ALONG_X);
    const ts = lowest ? [0, 0.15, GLASS_END, 1] : [0, 0.15, A_PILLAR, 0.38, GLASS_END, 1];
    // The nose between its own stations, straight from one to the next.
    const chord = (t: number) => {
      let k = 0;
      while (k + 2 < ts.length && t > (ts[k + 1] ?? 1)) {
        k++;
      }
      const a = ts[k] ?? 0;
      const c = ts[k + 1] ?? 1;
      const f = (t - a) / (c - a);
      const p = noseAt(a);
      const q = noseAt(c);
      return {
        sx: p.sx + (q.sx - p.sx) * f,
        zb: p.zb + (q.zb - p.zb) * f,
        zt: p.zt + (q.zt - p.zt) * f,
      };
    };
    const rings = ts.map((t) => {
      const n = noseAt(t);
      return { polygon: farRing(n.sx, n.zb, n.zt, 0, lowest), z: NOSE * t };
    });
    b.add('paint', farSkin(rings, shell, true), nose);
    // One band of glass round the front, as in the full build.
    const lowEnd = noseAt(GLASS_END).zt - 0.3;
    const glass = (lowest ? [A_PILLAR, GLASS_END] : [A_PILLAR, 0.38, GLASS_END]).map((t) => {
      const n = chord(t);
      const f = Math.min(1, Math.max(0, (t - GLASS_FLAT) / (GLASS_END - GLASS_FLAT)));
      const lo = GLASS_LO + f * f * (3 - 2 * f) * (lowEnd - GLASS_LO);
      const hi = Math.min(GLASS_HI, n.zt);
      const x = (z: number) =>
        lowest
          ? HALF_WIDTH * n.sx * 0.97 + 0.03
          : HALF_WIDTH * n.sx * wallShare((z - n.zb) / (n.zt - n.zb)) + 0.03;
      return {
        polygon: [
          [x(lo), lo],
          [x(hi), hi],
          [-x(hi), hi],
          [-x(lo), lo],
        ] as [number, number][],
        z: NOSE * t,
      };
    });
    b.add('cabin', farSkin(glass, screen), nose);
    // The windscreen lies on the steep slope of the roof, the sign above it, the lamp strip on the tip.
    const slope = new MeshData();
    const roofAt = (t: number) => {
      const n = chord(t);
      return { w: HALF_WIDTH * n.sx * (lowest ? 0.97 : wallShare(1)), y: n.zt };
    };
    const onSlope = (
      mesh: MeshData,
      xl: number,
      xr: number,
      t0: number,
      t1: number,
      off: number,
      paint: Paint,
    ) => {
      const p = roofAt(t0);
      const q = roofAt(t1);
      mesh.quad(
        [xr * p.w, p.y + off, NOSE * t0],
        [xl * p.w, p.y + off, NOSE * t0],
        [xl * q.w, q.y + off, NOSE * t1],
        [xr * q.w, q.y + off, NOSE * t1],
        paint,
      );
    };
    const t0 = lowest ? 0.4 : 0.38;
    onSlope(slope, -0.9, 0.9, t0, GLASS_END, 0.02, screen);
    b.add('cabin', slope, nose);
    const lit = new MeshData();
    onSlope(lit, -0.4, 0.4, t0 + 0.01, t0 + 0.05, 0.035, { color: light(0xffa63d, 2.5) });
    // A lamp strip across the tip, and the head or tail dots at its ends.
    const strip: Paint = { color: sign > 0 ? light(lineHex, 3) : light(0xff1a2a, 6) };
    onSlope(lit, -0.75, 0.75, 0.84, 0.9, 0.025, strip);
    {
      const dot: Paint = { color: sign > 0 ? light(HEX.led, 18) : light(0xff1a2a, 6) };
      onSlope(lit, -0.95, -0.7, 0.78, 0.84, 0.03, dot);
      onSlope(lit, 0.7, 0.95, 0.78, 0.84, 0.03, dot);
    }
    b.add('glow', lit, nose);
  }
  return b.build();
}
