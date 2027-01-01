import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { box } from '../kit/shapes.ts';
import { MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import { solidTube } from './vehicle-tube.ts';
import type { CarDetail } from './car.ts';
import {
  dark,
  brightSilver,
  glass,
  head,
  indicator,
  reverse,
  plastic,
  quad,
  silver,
  tail,
  ultraWheel,
  wheel,
  wheelFar,
} from './vektor.ts';

const PAINTS = [0x303d50, 0x6f2528, 0x557064, 0x93989b, 0xd1cdc0, 0x333333] as const;
/** Muted period colours, in linear RGB. */
export function vektorEstatePaints(): readonly Vec3[] {
  return PAINTS.map(srgb);
}

/** Compact 1990s estate, facing +X. Override is the body's linear RGB tint. */
export function vektorEstate(detail: CarDetail | 'ultra', seed = 1, override?: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const body = new MeshData(),
    windows = new MeshData(),
    rubber = new MeshData();
  const metal = new MeshData(),
    glow = new MeshData();
  const near = detail === 'ultra' || detail === 'high' || detail === 'standard';
  const high = detail === 'ultra' || detail === 'high';
  const base = srgb(
    PAINTS[((Math.trunc(seed) % PAINTS.length) + PAINTS.length) % PAINTS.length] ?? PAINTS[0],
  );
  const shade = new Random(seed).range(0.9, 1.1);
  const paint: Paint = {
    color: override ?? [base[0] * shade, base[1] * shade, base[2] * shade],
  };
  const panel = (m: MeshData, pts: Vec3[], p: Paint, centre: Vec3 = [0, 0, 0.6]): void => {
    quad(m, pts, p, centre);
  };
  // Compact, rounded body: a short bonnet and a softly tapered hatch.
  const sections: readonly (readonly [number, number, number])[] = near
    ? [
        [-2.08, 0.71, 0.83],
        [-1.96, 0.79, 0.86],
        [0.98, 0.81, 0.86],
        [1.65, 0.78, 0.79],
        [1.83, 0.73, 0.75],
        [1.96, 0.65, 0.7],
        [1.98, 0.62, 0.68],
      ]
    : [
        [-2.08, 0.76, 0.84],
        [0.98, 0.8, 0.86],
        [1.98, 0.65, 0.68],
      ];
  for (let i = 0; i < sections.length - 1; i++) {
    const section = sections[i],
      next = sections[i + 1];
    if (!section || !next) continue;
    const [x, w, z] = section;
    const [xx, ww, zz] = next;
    // Cut each wheel opening out of the side panel, rather than painting over the tyre.
    const profile: [number, number][] = [[x, 0.28]];
    for (const axle of near ? [-1.25, 1.25] : []) {
      const radius = 0.34;
      if (axle - radius <= x || axle + radius >= xx) continue;
      profile.push([axle - radius, 0.28]);
      const steps = high ? 10 : near ? 6 : 4;
      for (let j = 0; j <= steps; j++) {
        const angle = Math.PI - (Math.PI * j) / steps;
        profile.push([axle + radius * Math.cos(angle), 0.29 + radius * Math.sin(angle)]);
      }
      profile.push([axle + radius, 0.28]);
    }
    profile.push([xx, 0.28], [xx, zz], [x, z]);
    const triangles = ShapeUtils.triangulateShape(
      profile.map(([px, pz]) => new Vector2(px, pz)),
      [],
    );
    for (const side of [-1, 1])
      for (const triangle of triangles) {
        const points = triangle.map((index): Vec3 => {
          const [px, pz] = profile[index] ?? [x, 0.28];
          return [px, side * (w + ((ww - w) * (px - x)) / (xx - x)), pz];
        });
        panel(body, points, paint);
      }
    if (high && x >= 0.98) {
      // Rolled bonnet edges catch the light rather than a single flat wedge.
      for (const side of [-1, 1])
        panel(
          body,
          [
            [x, side * w, z],
            [xx, side * ww, zz],
            [xx, side * ww * 0.78, zz + 0.025],
            [x, side * w * 0.78, z + 0.025],
          ],
          paint,
        );
      panel(
        body,
        [
          [x, -w * 0.78, z + 0.025],
          [xx, -ww * 0.78, zz + 0.025],
          [xx, ww * 0.78, zz + 0.025],
          [x, w * 0.78, z + 0.025],
        ],
        paint,
      );
    } else
      panel(
        body,
        [
          [x, -w, z],
          [xx, -ww, zz],
          [xx, ww, zz],
          [x, w, z],
        ],
        paint,
      );
  }
  for (const section of [sections[0], sections[sections.length - 1]]) {
    if (!section) continue;
    const [x, w, z] = section;
    panel(
      body,
      [
        [x, -w, 0.28],
        [x, w, 0.28],
        [x, w, z],
        [x, -w, z],
      ],
      paint,
    );
  }
  // Where the roof bends, from the tailgate to the windscreen; below high it is one flat panel.
  const roofX = high ? [-1.8, -1.35, -0.55, 0.1, 0.32] : [-1.8, 0.32];
  // Upright, elongated glasshouse; three side windows retain the estate silhouette.
  const pt = (s: number, x: number, h: number, out = 0): Vec3 => [
    x,
    s * (0.77 - h * 0.1 + out),
    0.86 + h * (0.53 - 0.04 * Math.pow((x + 0.55) / 1.6, 2)),
  ];
  for (const s of [-1, 1]) {
    // Its top follows the roof's edge through each of the roof's stations (see roofX). Far
    // off, the glass covers the whole side instead.
    const side = [pt(s, -2.0, 0), pt(s, 1.0, 0), ...roofX.map((x) => pt(s, x, 1)).reverse()];
    panel(detail === 'lowest' ? windows : body, side, detail === 'lowest' ? glass : paint);
    const panes: readonly (readonly [number, number])[] = near
      ? [
          [-1.88, -1.28],
          [-1.23, -0.36],
          [-0.31, 0.82],
        ]
      : detail === 'lowest'
        ? []
        : [[-1.88, 0.82]];
    for (const [a, c] of panes) {
      const cargo = a < -1.8;
      const slope = c > 0 ? 0.5 : 0.04;
      const left = cargo ? 0.15 : 0.06;
      const window = (inset: number, out: number): Vec3[] => [
        pt(s, a + inset + 0.06, 0.1 + inset, out),
        pt(s, c - inset - 0.1, 0.1 + inset, out),
        pt(s, c - inset - 0.03, 0.12 + inset, out),
        pt(s, c - inset - 0.02, 0.2 + inset, out),
        pt(s, c - slope - inset + 0.08, 0.82 - inset, out),
        pt(s, c - slope - inset + 0.03, 0.88 - inset, out),
        pt(s, c - slope - inset - 0.04, 0.9 - inset, out),
        pt(s, a + left + inset + 0.07, 0.9 - inset, out),
        pt(s, a + left + inset, 0.82 - inset, out),
        pt(s, a + inset, 0.18 + inset, out),
      ];
      if (high) panel(rubber, window(-0.02, 0.008), dark);
      if (high) panel(windows, window(0, 0.012), glass);
      else
        panel(
          windows,
          [
            pt(s, a, 0.1, 0.006),
            pt(s, c, 0.1, 0.006),
            pt(s, c - slope, 0.9, 0.006),
            pt(s, a + left, 0.9, 0.006),
          ],
          glass,
        );
    }
    if (high) {
      // Fixed triangular quarter pane in the rear door.
      panel(
        rubber,
        [
          pt(s, -1.05, 0.12, 0.016),
          pt(s, -1.032, 0.12, 0.016),
          pt(s, -1.0, 0.88, 0.016),
          pt(s, -1.018, 0.88, 0.016),
        ],
        dark,
      );
    }
    for (const x of [-1.25, 1.25]) {
      if (detail === 'ultra') {
        ultraWheel(rubber, metal, x, s, true, true);
        // Bright steel hubcap in front of the recessed wheel dish.
        const rim = (r: number, a: number): Vec3 => [
          x + r * Math.cos(a),
          s * 0.838,
          0.29 + r * Math.sin(a),
        ];
        panel(
          rubber,
          Array.from({ length: 16 }, (_, i) => rim(0.195, (i * Math.PI) / 8)),
          brightSilver,
          [x, 0, 0.29],
        );
        panel(
          rubber,
          Array.from({ length: 16 }, (_, i) => {
            const p = rim(0.145, (i * Math.PI) / 8);
            return [p[0], p[1] + s * 0.001, p[2]] as Vec3;
          }),
          silver,
          [x, 0, 0.29],
        );
        panel(
          rubber,
          Array.from({ length: 12 }, (_, i) => {
            const p = rim(0.05, (i * Math.PI) / 6);
            return [p[0], p[1] + s * 0.003, p[2]] as Vec3;
          }),
          brightSilver,
          [x, 0, 0.29],
        );
      } else if (near) wheel(rubber, metal, x, s, high ? 10 : 8, high, false);
      else wheelFar(rubber, x, s, detail === 'low' ? 6 : 4);
    }
    if (near) {
      // Compact black mirrors at the base of each A-pillar.
      b.add('rubber', box(0.13, 0.12, 0.08, plastic), place(0.75, s * 0.83, 0.91));
      b.add('rubber', box(1.75, 0.018, 0.035, plastic), place(0, s * 0.825, 0.49));
      if (high) {
        // Four doors, with fine shut lines and flush black handles.
        for (const x of [-1.23, -0.31, 0.91]) {
          panel(
            rubber,
            [
              [x, s * 0.813, 0.33],
              [x + 0.009, s * 0.813, 0.33],
              [x + 0.009, s * 0.813, 0.855],
              [x, s * 0.813, 0.855],
            ],
            dark,
          );
        }
        for (const x of [-0.89, 0.28]) {
          b.add('rubber', box(0.13, 0.025, 0.035, dark), place(x, s * 0.825, 0.75));
        }
        // Rubbing strips follow the tapered body panels instead of floating fins.
        for (const [a, c, ya, yc] of [
          [-2.08, -1.96, 0.711, 0.791],
          [-1.96, -1.65, 0.791, 0.793],
          [1.62, 1.65, 0.782, 0.78],
          [1.65, 1.83, 0.78, 0.73],
          [1.83, 1.96, 0.73, 0.65],
          [1.96, 1.98, 0.65, 0.62],
        ] as const) {
          panel(
            rubber,
            [
              [a, s * (ya + 0.003), 0.472],
              [c, s * (yc + 0.003), 0.472],
              [c, s * (yc + 0.003), 0.508],
              [a, s * (ya + 0.003), 0.508],
            ],
            plastic,
          );
        }
        // Wheel arch lip and lower sill moulding.
        for (const axle of [-1.25, 1.25]) {
          for (let j = 0; j < 8; j++) {
            const a = (Math.PI * j) / 8,
              c = (Math.PI * (j + 1)) / 8;
            const p = (r: number, t: number): Vec3 => [
              axle + r * Math.cos(t),
              s * 0.815,
              0.29 + r * Math.sin(t),
            ];
            panel(rubber, [p(0.34, a), p(0.34, c), p(0.365, c), p(0.365, a)], plastic);
          }
        }
        panel(
          rubber,
          [
            [-0.88, s * 0.815, 0.28],
            [0.88, s * 0.815, 0.28],
            [0.88, s * 0.815, 0.32],
            [-0.88, s * 0.815, 0.32],
          ],
          plastic,
        );
      }
    }
  }
  // Curved roof crown and rounded shoulders, rather than a flat box top.
  const roof = (x: number, u: number): Vec3 => {
    const side = pt(1, x, 1);
    return [x, u * side[1], side[2] + 0.045 * (1 - u * u)];
  };
  if (high) {
    for (let i = 0; i < roofX.length - 1; i++) {
      const a = roofX[i] ?? -1.8,
        c = roofX[i + 1] ?? 0.32;
      for (const [u, v] of [
        [-1, -0.65],
        [-0.65, 0.65],
        [0.65, 1],
      ] as const)
        panel(body, [roof(a, u), roof(c, u), roof(c, v), roof(a, v)], paint);
    }
    // Close the crown's ends over the tailgate and windscreen, or the cabin shows through.
    for (const x of [roofX[0] ?? -1.8, roofX[roofX.length - 1] ?? 0.32])
      panel(body, [roof(x, -1), roof(x, -0.65), roof(x, 0.65), roof(x, 1)], paint, [0, 0, 1]);
  } else panel(body, [pt(-1, -1.8, 1), pt(-1, 0.32, 1), pt(1, 0.32, 1), pt(1, -1.8, 1)], paint);
  for (const front of [false, true]) {
    const x0 = front ? 1.0 : -2.0,
      x1 = front ? 0.32 : -1.8;
    // The glass and its frame leave a margin: paint the whole end of the cabin behind them,
    // down into the body (the cabin is hollow, so any gap shows the road through it). Far
    // off, the glass covers the whole end instead.
    const inside: Vec3 = [front ? -1 : 1, 0, 1];
    if (near) {
      panel(body, [pt(-1, x0, 0), pt(1, x0, 0), pt(1, x1, 1), pt(-1, x1, 1)], paint, inside);
      panel(
        body,
        [[x0, -0.77, 0.82], [x0, 0.77, 0.82], pt(1, x0, 0), pt(-1, x0, 0)],
        paint,
        inside,
      );
    }
    if (high && !front) {
      // On the cabin's end (see pt), so the frame and glass sit just proud of the paint.
      const hatch = (u: number, h: number, out: number): Vec3 => {
        const x = x0 + (x1 - x0) * h;
        const p = pt(1, x, h);
        return [x - out, u * p[1], p[2]];
      };
      const outline = (
        left: number,
        right: number,
        bottom: number,
        top: number,
        cut: number,
        out: number,
      ): Vec3[] => [
        hatch(left + cut, bottom, out),
        hatch(right - cut, bottom, out),
        hatch(right, bottom + cut, out),
        hatch(right, top - cut, out),
        hatch(right - cut, top, out),
        hatch(left + cut, top, out),
        hatch(left, top - cut, out),
        hatch(left, bottom + cut, out),
      ];
      panel(rubber, outline(-0.96, 0.96, 0.03, 0.96, 0.07, 0.004), dark, [0, 0, 1]);
      panel(windows, outline(-0.87, 0.87, 0.11, 0.88, 0.08, 0.008), glass, [0, 0, 1]);
    } else if (front && high) {
      const windshield = (u: number, h: number): Vec3 => {
        const x = x0 + (x1 - x0) * h;
        const p = pt(1, x, h);
        return [x + 0.004, u * p[1], p[2] + 0.004];
      };
      panel(
        windows,
        [
          windshield(-0.88, 0.07),
          windshield(0.88, 0.07),
          windshield(0.97, 0.14),
          windshield(0.97, 0.85),
          windshield(0.88, 0.94),
          windshield(-0.88, 0.94),
          windshield(-0.97, 0.85),
          windshield(-0.97, 0.14),
        ],
        glass,
        [-1, 0, 1],
      );
    } else {
      // On the cabin's end, just proud of its paint; far off, the whole end, in its place.
      const lift = near ? 0.004 : 0;
      const end = (u: number, h: number): Vec3 => {
        const x = x0 + (x1 - x0) * h;
        const p = pt(u, x, h);
        return [x + (front ? lift : -lift), p[1], p[2] + lift];
      };
      const [h0, h1] = near ? [0.07, 0.94] : [0, 1];
      panel(windows, [end(-1, h0), end(1, h0), end(1, h1), end(-1, h1)], glass, inside);
    }
  }
  // Black grille, broad bumpers and rectangular lamps rather than a modern light bar.
  for (const front of [false, true]) {
    const x = front ? 2.055 : -2.085;
    // Rounded nose: its centre projects and the outer corners sweep back.
    const faceX = (y: number): number => (front ? x - 0.12 * (y / 0.74) ** 2 : x);
    const face = (y0: number, y1: number, z0: number, z1: number, p: Paint, m: MeshData): void => {
      const steps = front && high ? 6 : 1;
      const out = front ? (m === glow ? 0.012 : m === body ? 0 : 0.006) : 0;
      // Below high the nose is flat: drawn on the body's front, inside its outline, so nothing
      // stands proud of it with an open back.
      if (front && !high) {
        const [yy0, yy1] = [y0 * 0.85, y1 * 0.85];
        const [zz0, zz1] = [Math.min(z0, 0.67), Math.min(z1, 0.67)];
        panel(
          m,
          [
            [1.986 + out, yy0, zz0],
            [1.986 + out, yy1, zz0],
            [1.986 + out, yy1, zz1],
            [1.986 + out, yy0, zz1],
          ],
          p,
          [x - 1, 0, 0.6],
        );
        return;
      }
      for (let i = 0; i < steps; i++) {
        const a = y0 + ((y1 - y0) * i) / steps;
        const c = y0 + ((y1 - y0) * (i + 1)) / steps;
        panel(
          m,
          [
            [faceX(a) + out, a, z0],
            [faceX(c) + out, c, z0],
            [faceX(c) + out, c, z1],
            [faceX(a) + out, a, z1],
          ],
          p,
          [x + (front ? -1 : 1), 0, 0.6],
        );
      }
    };
    if (near) {
      if (front) {
        // Body-colour lower valance, with the narrow black bumper rubbing strip.
        face(-0.72, 0.72, 0.27, 0.48, paint, body);
        face(-0.72, 0.72, 0.472, 0.508, plastic, rubber);
      } else face(-0.71, 0.71, 0.472, 0.508, plastic, rubber);
    }
    if (front && detail !== 'lowest') {
      face(-0.7, 0.7, 0.53, 0.72, dark, rubber);
    }
    if (detail === 'lowest') {
      face(-0.69, 0.69, front ? 0.55 : 0.57, front ? 0.7 : 0.82, front ? head : tail, glow);
    } else if (!high || front)
      for (const s of [-1, 1]) {
        if (high && front) {
          // One rounded rectangular glass lens per side, with a subdued lit centre.
          const lens = (
            y0: number,
            y1: number,
            z0: number,
            z1: number,
            cut: number,
            xx: number,
          ): Vec3[] => [
            [faceX(y0 + cut) + xx - x, y0 + cut, z0],
            [faceX(y1 - cut) + xx - x, y1 - cut, z0],
            [faceX(y1) + xx - x, y1, z0 + cut],
            [faceX(y1) + xx - x, y1, z1 - cut],
            [faceX(y1 - cut) + xx - x, y1 - cut, z1],
            [faceX(y0 + cut) + xx - x, y0 + cut, z1],
            [faceX(y0) + xx - x, y0, z1 - cut],
            [faceX(y0) + xx - x, y0, z0 + cut],
          ];
          const y0 = s > 0 ? 0.27 : -0.68,
            y1 = s > 0 ? 0.68 : -0.27;
          panel(metal, lens(y0, y1, 0.535, 0.72, 0.055, x + 0.004), brightSilver, [0, 0, 0.6]);
          panel(
            glow,
            lens(y0 + 0.025, y1 - 0.025, 0.55, 0.705, 0.045, x + 0.008),
            { color: light(0xe4efff, 0.12), facade: [CarLamp.head, 0, 0, 0] },
            [0, 0, 0.6],
          );
          // One continuous lens across both reflectors, following the rounded fascia.
          for (let i = 0; i < 4; i++) {
            const a = y0 + 0.025 + ((y1 - y0 - 0.05) * i) / 4;
            const c = y0 + 0.025 + ((y1 - y0 - 0.05) * (i + 1)) / 4;
            panel(
              glow,
              [
                [faceX(a) + 0.017, a, 0.565],
                [faceX(c) + 0.017, c, 0.565],
                [faceX(c) + 0.017, c, 0.69],
                [faceX(a) + 0.017, a, 0.69],
              ],
              { color: light(0xd0dbe1, 0.19), facade: [CarLamp.head, 0, 0, 0] },
              [0, 0, 0.6],
            );
          }
          // Twin reflectors visible through each broad glass headlamp.
          for (const center of [s * 0.37, s * 0.55]) {
            panel(
              glow,
              Array.from({ length: 12 }, (_, i): Vec3 => {
                const a = (i * Math.PI) / 6;
                const y = center + 0.065 * Math.cos(a);
                return [faceX(y) + 0.02, y, 0.628 + 0.055 * Math.sin(a)];
              }),
              { color: light(0xcfdbe0, 0.25), facade: [CarLamp.head, 0, 0, 0] },
              [0, 0, 0.6],
            );
            panel(
              glow,
              Array.from({ length: 12 }, (_, i): Vec3 => {
                const a = (i * Math.PI) / 6;
                const y = center + 0.042 * Math.cos(a);
                return [faceX(y) + 0.022, y, 0.628 + 0.035 * Math.sin(a)];
              }),
              { color: light(0xe0e8e9, 0.32), facade: [CarLamp.head, 0, 0, 0] },
              [0, 0, 0.6],
            );
          }
        } else
          face(
            s * 0.42,
            s * 0.69,
            front ? 0.55 : 0.57,
            front ? 0.7 : 0.82,
            front ? head : tail,
            glow,
          );
        if (near && !front) face(s * 0.69, s * 0.71, 0.55, 0.7, indicator(s), glow);
        if (high && front) {
          // Fog and indicator lamps in the lower bumper, below the headlamps.
          const bumperLight = (a: number, c: number, p: Paint): void => {
            panel(
              glow,
              [
                [faceX(s * a) + 0.012, s * a, 0.335],
                [faceX(s * c) + 0.012, s * c, 0.335],
                [faceX(s * c) + 0.012, s * c, 0.395],
                [faceX(s * a) + 0.012, s * a, 0.395],
              ],
              p,
              [0, 0, 0.6],
            );
          };
          bumperLight(0.38, 0.53, { color: light(0xe4efff, 0.3), facade: [CarLamp.head, 0, 0, 0] });
          bumperLight(0.54, 0.65, indicator(s));
        }
      }
    if (near) face(-0.19, 0.19, 0.32, 0.42, silver, metal);
    if (front && high) {
      // The nose stands proud of the bonnet's tip and wider than the body's end: lid it and
      // close its cheeks back into the body, or the road shows through past the grille.
      const top = 0.72,
        bottom = 0.27,
        steps = 6;
      panel(
        body,
        [
          [1.9, -0.72, 0.68],
          ...Array.from({ length: steps + 1 }, (_, i): Vec3 => {
            const y = -0.72 + (1.44 * i) / steps;
            return [faceX(y) + 0.012, y, top];
          }),
          [1.9, 0.72, 0.68],
        ],
        paint,
        [1.9, 0, 0],
      );
      for (const s of [-1, 1])
        panel(
          body,
          [
            [faceX(0.72) + 0.012, s * 0.72, bottom],
            [faceX(0.72) + 0.012, s * 0.72, top],
            [1.86, s * 0.7, top],
            [1.86, s * 0.7, bottom],
          ],
          paint,
          [1.9, 0, 0.5],
        );
    }
  }
  if (high) {
    // Low raised roof rails on short feet.
    for (const s of [-1, 1]) {
      b.add(
        'rubber',
        solidTube(
          [
            [-1.63, s * 0.57, 1.39],
            [-1.55, s * 0.57, 1.44],
            [-1.43, s * 0.57, 1.46],
            [-0.08, s * 0.57, 1.46],
            [0.05, s * 0.57, 1.44],
            [0.12, s * 0.57, 1.39],
          ],
          0.018,
          plastic,
          5,
        ),
      );
    }
    // A round chrome grille emblem, as on the reference's compact nose.
    for (const [radius, material, x] of [
      [0.065, brightSilver, 2.071],
      [0.048, dark, 2.073],
      [0.032, silver, 2.075],
    ] as const) {
      panel(
        metal,
        Array.from({ length: 16 }, (_, i): Vec3 => {
          const a = (i * Math.PI) / 8;
          return [x, radius * Math.cos(a), 0.625 + radius * Math.sin(a)];
        }),
        material,
        [0, 0, 0.6],
      );
    }
    // Rear vertical lamp stacks flank the tailgate, with amber and reverse sections.
    const back = (y0: number, y1: number, z0: number, z1: number, p: Paint, m: MeshData): void => {
      panel(
        m,
        [
          [-2.091, y0, z0],
          [-2.091, y1, z0],
          [-2.091, y1, z1],
          [-2.091, y0, z1],
        ],
        p,
        [0, 0, 0.6],
      );
    };
    for (const side of [-1, 1]) {
      back(side * 0.53, side * 0.71, 0.53, 0.64, tail, glow);
      back(side * 0.53, side * 0.71, 0.77, 0.825, tail, glow);
      back(side * 0.53, side * 0.71, 0.7, 0.765, indicator(side), glow);
      back(side * 0.53, side * 0.71, 0.645, 0.695, reverse, glow);
    }
    // Grille slats and the separate lower bumper air intake.
    for (const z of [0.57, 0.62, 0.67])
      panel(
        metal,
        [
          [2.065, -0.27, z],
          [2.065, 0.27, z],
          [2.065, 0.27, z + 0.009],
          [2.065, -0.27, z + 0.009],
        ],
        silver,
        [0, 0, 0.6],
      );
    panel(
      rubber,
      [
        [2.03, -0.38, 0.325],
        [2.03, 0.38, 0.325],
        [2.03, 0.38, 0.365],
        [2.03, -0.38, 0.365],
      ],
      dark,
      [0, 0, 0.6],
    );
    back(-0.28, 0.28, 0.54, 0.7, dark, rubber);
    panel(
      glow,
      [
        [-2.097, -0.25, 0.56],
        [-2.097, 0.25, 0.56],
        [-2.097, 0.25, 0.68],
        [-2.097, -0.25, 0.68],
      ],
      { color: light(0xe4e8df, 0.55) },
      [0, 0, 0.6],
    );
    back(-0.075, 0.075, 0.515, 0.54, dark, rubber);
    back(-0.34, 0.34, 0.31, 0.34, dark, rubber);
    // Hatch window wiper.
    panel(
      rubber,
      [
        [-1.904, -0.05, 1.02],
        [-1.904, 0.34, 1.02],
        [-1.892, 0.34, 1.038],
        [-1.892, -0.05, 1.038],
      ],
      dark,
      [0, 0, 0.6],
    );
  }
  // Smooth the roof and bonnet between neighbouring facets, keeping hard door edges.
  if (high) {
    const groups = new Map<string, number[]>();
    const original = [...body.normals];
    for (let i = 0; i < body.vertexCount; i++) {
      const p = i * 3;
      if ((original[p + 2] ?? 0) < 0.6) continue;
      const key = body.positions
        .slice(p, p + 3)
        .map((v) => v.toFixed(4))
        .join(',');
      const group = groups.get(key) ?? [];
      group.push(p);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      let x = 0,
        y = 0,
        z = 0;
      for (const p of group) {
        x += original[p] ?? 0;
        y += original[p + 1] ?? 0;
        z += original[p + 2] ?? 0;
      }
      const length = Math.hypot(x, y, z);
      if (length === 0) continue;
      for (const p of group) {
        body.normals[p] = x / length;
        body.normals[p + 1] = y / length;
        body.normals[p + 2] = z / length;
      }
    }
  }
  b.add('paint', body)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('metal', metal)
    .add('glow', glow);
  return b.build();
}
