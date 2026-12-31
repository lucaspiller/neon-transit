import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { box, loft } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { VehicleModel } from './doors.ts';
import { ALONG_X } from './doors.ts';
import { SILVER, ZB, ZT } from './commuterTrainParts.ts';

/** The two coarsest levels of the commuter car: the outline in colour blocks, no doors or interior. */
export type FarDetail = 'low' | 'lowest';

const HALF = 1.6;
const H = ZT - ZB;
const NOSE = 4.6;
const AMBER = 0xffae2e;
const GRAPHITE = 0x30353d;
const WALL_U = [0, 0.3, 0.62, 1] as const;
const WALL_M = [0.9, 1, 1, 0.72] as const;

function smooth(a: number, b: number, t: number): number {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}

/** The wall's half width at share u of the body's height (the standard body's, simplified). */
function wall(u: number): number {
  const v = Math.min(1, Math.max(0, u));
  for (let i = 1; i < WALL_U.length; i++) {
    const u1 = WALL_U[i] ?? 1;
    if (v <= u1) {
      const u0 = WALL_U[i - 1] ?? 0;
      const m0 = WALL_M[i - 1] ?? 1;
      return HALF * (m0 + ((WALL_M[i] ?? 1) - m0) * ((v - u0) / (u1 - u0)));
    }
  }
  return HALF * 0.72;
}

function ring(
  sx: number,
  zb: number,
  zt: number,
  u0: number,
  top: number,
  grow = 0,
  coarse = false,
): [number, number][] {
  const us = coarse ? [u0, 1] : [u0, ...WALL_U.filter((u) => u > u0)];
  const right = us.map(
    (u) =>
      [wall(u) * sx * (1 - top * smooth(0.5, 1, u)) + grow, zb + u * (zt - zb)] as [number, number],
  );
  return [...right, ...right.map(([x, y]) => [-x, y] as [number, number]).reverse()];
}

function strip(
  mesh: MeshData,
  side: 1 | -1,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  paint: Paint,
  grow = 0.012,
  flat = false,
): void {
  const ya = side * ((flat ? HALF * 1.03 : wall((z0 - ZB) / H)) + grow);
  const yc = side * ((flat ? HALF * 1.03 : wall((z1 - ZB) / H)) + grow);
  const corners: Vec3[] = [
    [x0, ya, z0],
    [x1, ya, z0],
    [x1, yc, z1],
    [x0, yc, z1],
  ];
  if (side > 0) {
    corners.reverse();
  }
  mesh.quad(
    corners[0] ?? [0, 0, 0],
    corners[1] ?? [0, 0, 0],
    corners[2] ?? [0, 0, 0],
    corners[3] ?? [0, 0, 0],
    paint,
  );
}

/** One car at `low` or `lowest`, with the same size, silhouette and colours as the standard car. */
export function farCarModel(
  seed: number,
  level: FarDetail,
  end: 'cab' | 'middle',
  length: number,
  tail: boolean,
  pantograph: boolean,
): VehicleModel {
  const random = new Random(seed);
  const shade = random.range(0.92, 1.0);
  const lit: Paint = { color: light(0xf0d8b0, random.range(0.4, 0.5)) };
  const body: Paint = { color: scale(srgb(GRAPHITE), shade) };
  const silver: Paint = { color: scale(srgb(SILVER), shade) };
  const dark: Paint = { color: srgb(HEX.rubber) };
  const amber: Paint = { color: light(AMBER, 3.2) };
  const half = length / 2;
  const cab = end === 'cab';
  const front = half - (cab ? NOSE : 0);
  const rear = -half;
  const b = new AssetBuilder();
  const alongX = place(0, 0, 0).multiply(ALONG_X);
  const lowest = level === 'lowest';
  const windows = new MeshData();
  const belt = new MeshData();
  const x0 = rear + 0.35;
  const x1 = front - 0.35;
  const bands: [number, number][] = [
    [1.5, 2.45],
    [3.1, 3.95],
  ];

  if (lowest) {
    // One box over standard's body envelope, in the body colour, with the silver roof and its fairings.
    b.add(
      'paint',
      box(front - rear, HALF * 2.06, ZT - 0.35, body),
      place((front + rear) / 2, 0, 0.35),
    );
    b.add('paint', box(front - rear, HALF * 1.1, 0.21, silver), place((front + rear) / 2, 0, ZT));
  } else {
    b.add(
      'paint',
      loft(
        [rear, front].map((z) => ({ polygon: ring(1, ZB, ZT, 0, 0), z })),
        body,
        { top: true, bottom: true },
      ),
      alongX,
    );
    b.add(
      'paint',
      loft(
        [rear + 0.2, front].map((z) => ({ polygon: ring(1, ZB, ZT, 0.952, 0, 0.008), z })),
        silver,
        { top: true, bottom: true },
      ),
      alongX,
    );
  }
  const frames = new MeshData();
  const frameColour: Paint = { color: srgb(0x555b64) };
  const lowEnd = cab ? front - 3.6 : x1;
  const upEnd = cab ? front - 0.4 : x1;
  // The lower band is broken at the two doorways, as on standard.
  const doors = [-length / 6, length / 6];
  const spans = (a: number, c: number, gaps: number[]): [number, number][] => {
    const out: [number, number][] = [];
    let from = a;
    for (const g of gaps) {
      out.push([from, g - 0.74]);
      from = g + 0.74;
    }
    out.push([from, c]);
    return out;
  };
  for (const side of [-1, 1] as const) {
    for (const [z0, z1] of bands) {
      const low = z0 < 2;
      const list: [number, number][] =
        low && !lowest ? spans(x0, lowEnd, doors) : [[x0, low ? lowEnd : upEnd]];
      for (const [a, c] of list) {
        strip(frames, side, a, c, z0, z1, frameColour, 0.006, lowest);
        strip(windows, side, a + 0.08, c - 0.08, z0 + 0.14, z1 - 0.14, lit, 0.012, lowest);
      }
    }
    strip(belt, side, rear + 0.25, front - 0.05, 2.68, 2.74, amber, 0.02, lowest);
  }
  b.add('metal', frames);
  b.add('cabin', windows);
  b.add('glow', belt);
  if (!lowest) {
    // Dark boxes for the bogies and one for the underframe.
    for (const s of [-1, 1]) {
      b.add('rubber', box(3.3, 2.2, 0.5, dark), place(s * length * 0.352, 0, 0.12));
    }
    b.add('metal', box(9, 2.8, 0.45, { color: srgb(0x59606a) }), place(0, 0, ZB - 0.42));
    if (pantograph && !cab) {
      b.add('metal', box(2.1, 1.1, 0.08, { color: srgb(0x5b6169) }), place(8.3, 0, ZT));
    }
  }

  if (cab) {
    const amberLine: Paint = { color: light(AMBER, 3.5) };
    const lamp: Paint = { color: tail ? light(0xff1a2a, 4) : light(HEX.led, 7) };
    const glow = new MeshData();
    /** A thin ribbon a-b of width w along `across`, facing `out`. */
    const ribbon = (a: Vec3, c: Vec3, across: Vec3, out: Vec3): void => {
      const d: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n: Vec3 = [
        d[1] * across[2] - d[2] * across[1],
        d[2] * across[0] - d[0] * across[2],
        d[0] * across[1] - d[1] * across[0],
      ];
      const pts: Vec3[] = [
        a,
        c,
        [c[0] + across[0], c[1] + across[1], c[2] + across[2]],
        [a[0] + across[0], a[1] + across[1], a[2] + across[2]],
      ];
      if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) {
        pts.reverse();
      }
      glow.quad(pts[0] ?? a, pts[1] ?? a, pts[2] ?? a, pts[3] ?? a, amberLine);
    };
    if (lowest) {
      // A chamfered box at the body's full width: a vertical lower face and a sloped windscreen face.
      const x1n = front + NOSE - 0.1;
      const noseShade: Paint = { color: scale(srgb(SILVER), shade * 0.7) };
      const zk = 1.9;
      const xr = front + 0.8;
      const w = HALF * 1.03;
      const q = new MeshData();
      for (const s of [-1, 1] as const) {
        const side = (a: Vec3, c: Vec3, d: Vec3, e: Vec3): void => {
          if (s > 0) {
            q.quad(e, d, c, a, noseShade);
          } else {
            q.quad(a, c, d, e, noseShade);
          }
        };
        side([front, s * w, 0.35], [x1n, s * w, 0.35], [x1n, s * w, zk], [front, s * w, zk]);
        side([front, s * w, zk], [x1n, s * w, zk], [xr, s * w, ZT], [front, s * w, ZT]);
      }
      const nose = new MeshData();
      nose.quad([x1n, -w, 0.35], [x1n, w, 0.35], [x1n, w, zk], [x1n, -w, zk], noseShade);
      nose.quad([x1n, -w, zk], [x1n, w, zk], [xr, w, ZT], [xr, -w, ZT], silver);
      b.add('paint', q);
      b.add('paint', nose);
      // The windscreen on the slope, with the amber line round it.
      const lerp = (s: number, y: number, o = 0): Vec3 => [
        x1n + (xr - x1n) * s + 0.53 * o,
        y,
        zk + (ZT - zk) * s + 0.85 * o,
      ];
      const hw = w * 0.78;
      const screen = new MeshData();
      screen.quad(
        lerp(0.18, -hw, 0.012),
        lerp(0.18, hw, 0.012),
        lerp(0.8, hw, 0.012),
        lerp(0.8, -hw, 0.012),
        {
          color: light(0x101a28, 0.2),
        },
      );
      b.add('cabin', screen);
      const out: Vec3 = [0.53, 0, 0.85];
      const e = (s: number, y: number): Vec3 => lerp(s, y, 0.02);
      ribbon(e(0.18, hw), e(1, w), [0, -0.05, 0.03], out);
      ribbon(e(0.18, -hw), e(1, -w), [0, 0.05, 0.03], out);
      b.add('glow', glow);
      const q2 = new MeshData();
      q2.quad(
        [x1n + 0.012, -w * 0.7, 1.0],
        [x1n + 0.012, w * 0.7, 1.0],
        [x1n + 0.012, w * 0.7, 1.05],
        [x1n + 0.012, -w * 0.7, 1.05],
        lamp,
      );
      b.add('glow', q2);
    } else {
      const st = [0, 0.5, 1];
      const at = (t: number): { sx: number; zb: number; zt: number; top: number } => ({
        sx: 1 - 0.62 * t ** 1.5,
        zb: ZB + 0.1 * t ** 2,
        zt: ZT - 1.4 * smooth(0.08, 0.72, t) - 0.3 * smooth(0.72, 1, t),
        top: 0.5 * smooth(0.05, 0.8, t),
      });
      const frame = place(front, 0, 0).multiply(ALONG_X);
      const rings = (u0: number, grow: number): { polygon: [number, number][]; z: number }[] =>
        st.map((t) => {
          const n = at(t);
          return { polygon: ring(n.sx, n.zb, n.zt, u0, n.top, grow), z: NOSE * t };
        });
      b.add(
        'paint',
        loft(rings(0, 0), { color: scale(srgb(SILVER), shade * 0.7) }, { top: true }),
        frame,
      );
      const U = 0.74;
      b.add('cabin', loft(rings(U, 0.03), { color: light(0x101a28, 0.2) }, { top: true }), frame);
      // The amber line along the windscreen's lower edge, round the nose and back.
      const pt = (tt: number, side: number): Vec3 => {
        const n = at(tt);
        const x = (wall(U) * n.sx * (1 - n.top * smooth(0.5, 1, U)) + 0.045) * side;
        return [front + NOSE * tt, x, n.zb + U * (n.zt - n.zb)];
      };
      const up: Vec3 = [0, 0, 0.06];
      const line: [number, Vec3][] = [];
      for (const [tt, s] of [
        [0, 1],
        [0.5, 1],
        [1, 1],
        [1, -1],
        [0.5, -1],
        [0, -1],
      ] as const) {
        line.push([s, pt(tt, s)]);
      }
      for (let k = 0; k + 1 < line.length; k++) {
        const [s0, a] = line[k] ?? [1, [0, 0, 0]];
        const [s1, c] = line[k + 1] ?? [1, [0, 0, 0]];
        ribbon(a, c, up, s0 === s1 ? [0, s0, 0] : [1, 0, 0]);
      }
      b.add('glow', glow);
      const tip = at(1);
      const lz = tip.zb + 0.5 * (tip.zt - tip.zb) * 0.3;
      b.add('glow', box(0.03, HALF * tip.sx * 1.5, 0.05, lamp), place(front + NOSE + 0.012, 0, lz));
    }
  }
  return {
    body: b.build(),
    leaf: new AssetBuilder().build(),
    interior: new AssetBuilder().build(),
    doorways: [],
    halfWidth: HALF,
  };
}

/** The gangway between two cars at `low` or `lowest`: a dark box in the car's section. */
export function farJoint(length: number): AssetBuild {
  const b = new AssetBuilder();
  b.add(
    'rubber',
    box(length, HALF * 1.9, H - 0.2, { color: srgb(HEX.rubber) }),
    place(0, 0, ZB + 0.03),
  );
  return b.build();
}
