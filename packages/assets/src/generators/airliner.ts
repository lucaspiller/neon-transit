import { Matrix4 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { atDetail, DETAIL_FROM, detailLevel, shows, showsGlow, sides } from '../kit/detail.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { box, cylinder, extrude } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';

/** Metres, nose to tail. */
export const AIRLINER_LENGTH = 30;
/** Metres, wingtip to wingtip. */
export const AIRLINER_SPAN = 28;

type Mark = 'chevron' | 'stripe' | 'band' | 'dot' | 'split';

/**
 * Five fictional carriers: a muted tail colour and a pale mark on the fin.
 * (Baltica, Nordwing, Skarra, Vesper, Aurel; the cheatline follows the tail.)
 */
const AIRLINES: readonly { readonly tail: number; readonly mark: Mark }[] = [
  { tail: 0xa8283c, mark: 'chevron' },
  { tail: 0x2a5aa8, mark: 'stripe' },
  { tail: 0x1f8a6a, mark: 'band' },
  { tail: 0xc88a20, mark: 'dot' },
  { tail: 0x6a3aa8, mark: 'split' },
];

/** Fuselage radius and the height of its axis: it sits on legs 1.6 m tall. */
const R = 1.7;
const AXIS = 3.3;
const DIHEDRAL = 0.06;
/** Wing length along its own axis, root (1.4 m out) to tip (14 m out). */
const WING = 12.8;

/** A fuselage station: x, radius and height of the axis there. */
type Station = readonly [number, number, number];
const STATIONS: readonly [Station, ...Station[]] = [
  [15.2, 0.2, 3.15],
  [14, 0.8, 3.2],
  [12.4, 1.25, 3.3],
  [10.4, 1.55, 3.3],
  [7.5, 1.7, AXIS],
  [-8, 1.7, AXIS],
  [-11, 1.45, 3.6],
  [-14, 0.9, 4.0],
  [-15, 0.4, 4.3],
];
/** The few stations the far level keeps: nose, middle, tail. */
const STATIONS_FAR = [0, 2, 4, 5, 7, 8];

/**
 * The fuselage: rings of flat faces joined by quads. Faces are centred on
 * the sides, so a window strip sits flat on them. The upper body is
 * `body`, the belly `belly`, and on the nose the top faces are dark glass.
 */
function fuselage(
  sidesN: number,
  stations: readonly Station[],
  body: Paint,
  belly: Paint,
  glass: Paint,
): Map<'paint' | 'glass', MeshData> {
  const paint = new MeshData();
  const windscreen = new MeshData();
  const ring = (s: Station, i: number): Vec3 => {
    const a = (i / sidesN) * Math.PI * 2 - Math.PI / sidesN;
    return [s[0], s[1] * Math.cos(a), s[2] + s[1] * Math.sin(a)];
  };
  for (let k = 0; k + 1 < stations.length; k++) {
    const s0 = stations[k] ?? STATIONS[0];
    const s1 = stations[k + 1] ?? STATIONS[0];
    for (let i = 0; i < sidesN; i++) {
      const mid = (i / sidesN) * Math.PI * 2;
      const up = Math.sin(mid);
      // Quads wound so the outward side faces out: ring order runs the other way round.
      const quad: [Vec3, Vec3, Vec3, Vec3] = [
        ring(s0, i + 1),
        ring(s0, i),
        ring(s1, i),
        ring(s1, i + 1),
      ];
      // The windscreen: the top faces of the second nose section.
      if (sidesN >= 8 && k === 2 && up > 0.6) {
        windscreen.quad(...quad, glass);
      } else {
        paint.quad(...quad, up < -0.5 ? belly : body);
      }
    }
  }
  return new Map([
    ['paint', paint],
    ['glass', windscreen],
  ]);
}

/** A part along z, laid along x: nose +x, or -x (tilted up by `lift` radians). */
function along(x: number, y: number, z: number, forward = true): Matrix4 {
  return place(x, y, z).multiply(new Matrix4().makeRotationY(forward ? Math.PI / 2 : -Math.PI / 2));
}

/**
 * A regional jet parked, nose +x, centred on the fuselage, wheels on z = 0:
 * an off-white tube with a grey belly, a dark windscreen band, a cheatline
 * and tail in the airline's colour, swept wings with winglets, two engines
 * on pylons and a fin and tailplane. Lit: cabin windows, the open doors,
 * nav lights, strobes, a beacon and the logo lights on the fin. The seed
 * picks the airline. The farthest level keeps the silhouette, the window
 * strip and the tail colour.
 */
export function airliner(seed: number, detail?: string): AssetBuild {
  return atDetail(
    detail,
    () => {
      const random = new Random(seed);
      const b = new AssetBuilder();
      const level = detailLevel();
      const airline = random.pick(AIRLINES);
      const body = { color: scale(srgb(0xd8d6cf), random.range(0.8, 0.95)) };
      const belly = { color: srgb(0x6a6e75) };
      const tail = { color: srgb(airline.tail) };
      const pale = { color: srgb(0xe4e2da) };
      const dark = { color: srgb(HEX.metal) };

      // Fuselage: ten flat faces round at full, fewer further out, a square tube at the end.
      const n = level >= 3 ? 4 : Math.max(level >= 2 ? 6 : 8, sides(10, R));
      const stations = level >= 3 ? STATIONS_FAR.map((i) => STATIONS[i] ?? STATIONS[0]) : STATIONS;
      for (const [material, mesh] of fuselage(n, stations, body, belly, {
        color: srgb(HEX.glass),
      })) {
        b.add(material, mesh);
      }

      // Cabin windows and the cheatline under them, flat on the side faces.
      const flat = R * Math.cos(Math.PI / n) + 0.03;
      if (showsGlow(13.6, 0.35)) {
        const strip = { color: light(0xffd9a0, 1.2) };
        for (const s of [1, -1]) {
          b.add('glow', box(13.6, 0.06, 0.35, strip), place(-0.9, s * flat, AXIS + 0.25));
        }
      }
      if (shows(0.3) && level < 3) {
        for (const s of [1, -1]) {
          b.add('paint', box(13.6, 0.06, 0.3, tail), place(-0.9, s * flat, AXIS - 0.25));
        }
      }

      // Wings: a trapezoid slab, low on the body, root a little under the centreline, tilted
      // up a little. The leading edge is swept more than the trailing edge, the tip chord a third
      // of the root. Modelled out along +y or -y from the root.
      const thick = level < 3 ? 0.45 : 0.5;
      for (const s of [1, -1]) {
        const root = place(1.5, s * 1.2, AXIS - 0.9).multiply(
          new Matrix4().makeRotationX(s * DIHEDRAL),
        );
        const at = (x: number, y: number, z: number): Matrix4 =>
          root.clone().multiply(new Matrix4().makeTranslation(x, s * y, z));
        const outline = (pts: readonly (readonly [number, number])[]): [number, number][] =>
          pts.map(([x, y]) => [x, s * y]);
        b.add('paint', extrude(outline(WING_PLAN), thick, body), root);
        // Tip lights: red left (+y), green right, a white strobe on the trailing edge.
        if (showsGlow(0.4, 0.4)) {
          const nav = { color: light(s > 0 ? 0xff2020 : 0x20ff40, 6) };
          b.add('glow', box(0.5, 0.4, 0.3, nav), at(-5.1, WING - 0.1, 0.15));
          b.add(
            'glow',
            box(0.4, 0.4, 0.3, { color: light(0xffffff, 8) }),
            at(-5.2, WING - 1, 0.15),
          );
        }
        if (level <= 1) {
          // Winglet at the tip in the tail colour: a small swept blade, canted up and out.
          b.add(
            'paint',
            extrude(
              [
                [-4.7, 0],
                [-6.1, 0],
                [-6.6, 1.0],
                [-6.2, 1.0],
              ],
              0.08,
              tail,
            ),
            at(0, WING - 0.05, 0.2).multiply(
              new Matrix4()
                .makeRotationX(-s * 0.3)
                .multiply(new Matrix4().makeRotationX(Math.PI / 2)),
            ),
          );
          // Engine on a short pylon: off-white cowl, dark intake disc, a ring in the tail colour.
          const ex = 5.2 * s;
          const ring = Math.max(6, sides(10, 0.85));
          b.add('metal', box(2.4, 0.3, 0.7, dark), place(0.1, ex, 2.2, 0));
          b.add('paint', cylinder(0.85, 4, pale, ring), along(-0.9, ex, 1.65));
          b.add('paint', cylinder(0.85, 1.4, belly, ring, 0.45), along(-0.9, ex, 1.65, false));
          b.add('paint', cylinder(0.88, 0.3, tail, ring), along(2.6, ex, 1.65));
          b.add('rubber', cylinder(0.72, 0.06, dark, ring), along(3.1, ex, 1.65));
        }
        // Tailplane: the same trapezoid, smaller.
        b.add('paint', extrude(outline(TAIL_PLAN), 0.2, body), place(-12.2, s * 0.3, 3.6));
      }

      // Fin: a trapezoid, wide at the root and narrow at the top, in the tail colour with a
      // pale mark and a lit logo panel each side. Its plan is drawn up the xy plane and stood on edge.
      const fin = place(-9.6, 0, 4.5).multiply(new Matrix4().makeRotationX(Math.PI / 2));
      b.add('paint', extrude(FIN_PLAN, 0.3, tail), fin.clone().multiply(thin(-0.15)));
      if (level <= 1) {
        // A mark on the fin's face at height z, centred on the chord there (which narrows upwards).
        const onFin = (y: number, z: number, turn = 0, dx = 0): Matrix4 =>
          place(-9.6 - 0.25 - 0.488 * z + dx, y, 4.5 + z).multiply(
            new Matrix4().makeRotationY(turn),
          );
        for (const s of [1, -1]) {
          const y = s * 0.17;
          switch (airline.mark) {
            case 'chevron':
              b.add('paint', box(1.7, 0.04, 0.35, pale), onFin(y, 2.4, 0.6));
              b.add('paint', box(1.7, 0.04, 0.35, pale), onFin(y, 2.4, -0.6));
              break;
            case 'stripe':
              b.add('paint', box(2.2, 0.04, 0.45, pale), onFin(y, 2.4, 0.7));
              break;
            case 'band':
              b.add('paint', box(2.3, 0.04, 0.45, pale), onFin(y, 2.4));
              break;
            case 'dot':
              b.add('paint', cylinder(0.7, 0.04, pale, 8), onFin(y, 2.4).multiply(rotX()));
              break;
            case 'split':
              b.add('paint', box(2.0, 0.04, 0.9, pale), onFin(y, 3.1));
              break;
          }
          if (showsGlow(2.4, 0.9)) {
            b.add(
              'glow',
              box(2.4, 0.03, 0.8, { color: light(0xfff0d0, 0.5) }),
              onFin(y * 1.1, 0.7),
            );
          }
        }
      }

      // Red beacon on the back, white tail light.
      if (showsGlow(0.4, 0.3)) {
        b.add(
          'glow',
          box(0.5, 0.5, 0.25, { color: light(HEX.aircraft, 8) }),
          place(-3, 0, AXIS + R),
        );
        b.add('glow', box(0.4, 0.4, 0.4, { color: light(0xffffff, 5) }), place(-14.9, 0, 4.1));
      }

      if (level === 0) {
        // Doors on the left (+y), the terminal side: the forward one open and lit warm, in a
        // dark frame; the aft one shut, a faint outline.
        b.add(
          'paint',
          box(1.2, 0.04, 2.1, { color: srgb(0x23262b) }),
          place(7, flat - 0.02, AXIS - 1.2),
        );
        b.add(
          'glow',
          box(1, 0.05, 1.9, { color: light(0xffc880, 1.1) }),
          place(7, flat - 0.01, AXIS - 1.1),
        );
        b.add('paint', box(1, 0.04, 1.9, belly), place(-8.4, flat - 0.02, AXIS - 1.1));
        // Landing gear: a strut and a pair of wheels under the nose and each wing root.
        const wheel = { color: srgb(HEX.rubber) };
        for (const [x, y] of [
          [10, 0],
          [-0.5, 3.2],
          [-0.5, -3.2],
        ] as const) {
          b.add('metal', box(0.16, 0.16, 2.1, dark), place(x, y, 0.5));
          b.add('rubber', cylinder(0.5, 0.5, wheel, 8), place(x, y + 0.25, 0.5).multiply(rotX()));
        }
      }
      return b.build();
    },
    DETAIL_FROM,
  );
}

/**
 * The wing's plan, root at y = 0 out to the tip: leading edge swept about 29 degrees, trailing
 * edge about 17, tip chord a third of the root's.
 */
const WING_PLAN: readonly (readonly [number, number])[] = [
  [2.3, 0],
  [-2.3, 0],
  [-6.2, WING],
  [-4.7, WING],
];
/** The tailplane's plan, the same shape. */
const TAIL_PLAN: readonly (readonly [number, number])[] = [
  [1.4, 0],
  [-1.4, 0],
  [-2.2, 4.2],
  [-1.2, 4.2],
];
/** The fin's side view: x along the body, y up. */
const FIN_PLAN: readonly (readonly [number, number])[] = [
  [2, 0],
  [-2.5, 0],
  [-3.1, 4],
  [-1.7, 4],
];

/** Moves a part sideways (along its thickness) so it is centred. */
function thin(y: number): Matrix4 {
  return new Matrix4().makeTranslation(0, 0, y);
}

/** Lays a part modelled along z along -y instead (wheels, discs). */
function rotX(): Matrix4 {
  return new Matrix4().makeRotationX(Math.PI / 2);
}
