import { edgeFrame } from '../kit/build.ts';
import { shows, showsLine } from '../kit/detail.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import { edgeLength } from '../kit/polygon.ts';
import { box, tube } from '../kit/shapes.ts';
import { scale, srgb } from '../palette.ts';
import type { Random } from '../random.ts';
import { ROOF_KINDS } from '../roof-cover.ts';
import type { RoofKind } from '../roof-cover.ts';
import type { AssetBuilder } from './building.ts';

/**
 * A pitched roof's covering and what finishes it: slate, clay tiles or
 * standing-seam metal for the roof shader (see roof-cover.ts), ridge and hip
 * rolls, a gutter round the eaves and a downpipe. The trim is a few thin
 * parts that `shows` drops from far off.
 */

// Warm greys: the moonlight is blue, so a grey that reads blue-grey by day glows royal blue at night.
const SLATE = [0x514a43, 0x58504a, 0x453f3a, 0x5a524a];
const CLAY = [0x8a432d, 0x7a3a28, 0x934d33, 0x6e3828];
const SEAM = [0x4a4540, 0x433f38, 0x38342f, 0x524b44];

export interface Covering {
  readonly kind: RoofKind;
  readonly color: Vec3;
  /** Rolls the shader's moss and streaks, so each roof weathers its own way. */
  readonly seed: number;
}

/**
 * A house's covering: slate and clay about equally, metal a quarter of the time. `only` limits
 * the choice (a depot's saw-tooth is slate or metal); the roll is the same either way.
 */
export function pickCovering(random: Random, only?: readonly RoofKind[]): Covering {
  const roll = random.float();
  const rolled: RoofKind = roll < 0.38 ? 'slate' : roll < 0.75 ? 'clay' : 'seam';
  const kind = only === undefined || only.includes(rolled) ? rolled : random.pick(only);
  const palette = kind === 'slate' ? SLATE : kind === 'clay' ? CLAY : SEAM;
  return {
    kind,
    color: scale(srgb(random.pick(palette)), random.range(0.9, 1.15)),
    seed: random.range(1, 90),
  };
}

/** The roof shader's paint for a covering: its kind, weather seed and `bold` (0 to 1: more tone, darker joints, for a big roof seen from far) ride in the windows values. */
export function coveringPaint(cover: Covering, bold = 0): Paint {
  return { color: cover.color, windows: [ROOF_KINDS[cover.kind], cover.seed, bold, 0] };
}

/**
 * Rolls along the ridge ring's edges and down each hip, a gutter along every
 * eave and a downpipe on the first wall. `eaves` and `ridge` have the same count
 * of corners, at heights `eaveZ` and `ridgeZ`.
 */
export function roofTrim(
  b: AssetBuilder,
  lot: Polygon,
  eaves: Polygon,
  ridge: Polygon,
  eaveZ: number,
  ridgeZ: number,
  cover: Covering,
  random: Random,
): void {
  const roll: Paint = {
    color:
      cover.kind === 'clay'
        ? scale(cover.color, 1.15)
        : scale(cover.color, cover.kind === 'seam' ? 1.2 : 0.8),
  };
  if (showsLine(0.12)) {
    const n = ridge.length;
    for (let i = 0; i < n; i++) {
      const a = ridge[i] ?? [0, 0];
      const c = ridge[(i + 1) % n] ?? a;
      const e = eaves[i] ?? a;
      if (Math.hypot(c[0] - a[0], c[1] - a[1]) > 0.3) {
        b.add(
          'roof',
          tube(
            [
              [a[0], a[1], ridgeZ + 0.03],
              [c[0], c[1], ridgeZ + 0.03],
            ],
            0.09,
            roll,
            6,
          ),
        );
      }
      // A hip roll down from each ridge corner to its eaves corner.
      b.add(
        'roof',
        tube(
          [
            [a[0], a[1], ridgeZ + 0.03],
            [e[0], e[1], eaveZ + 0.02],
          ],
          0.07,
          roll,
          5,
        ),
      );
    }
  }
  if (!shows(0.1)) {
    return;
  }
  const iron: Paint = { color: srgb(random.pick([0x1a1c20, 0x2a2e33, 0x4a4e52])) };
  for (let i = 0; i < eaves.length; i++) {
    const length = edgeLength(eaves, i);
    // A half-round gutter on brackets, a little longer than the eave so corners meet.
    b.add(
      'metal',
      box(length + 0.1, 0.12, 0.1, iron),
      edgeFrame(eaves, i, 0.5, eaveZ - 0.12, 0.09),
    );
  }
  if (showsLine(0.07)) {
    // A downpipe on the first wall, near its start, down to the plinth.
    b.add('metal', box(0.07, 0.07, eaveZ - 0.3, iron), edgeFrame(lot, 0, 0.04, 0.15, 0.04));
  }
}
