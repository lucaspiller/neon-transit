import type { AssetBuilder } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import { shows, showsLine } from '../kit/detail.ts';
import type { MeshData, Paint } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import { edgeLength } from '../kit/polygon.ts';
import { box } from '../kit/shapes.ts';
import { HEX, scale, srgb } from '../palette.ts';
import type { Random } from '../random.ts';
import { place } from './building.ts';

/** How a front's windows are dressed. */
export type Hood = 'none' | 'lintel' | 'cornice' | 'pediment';
export type Balconies = 'none' | 'french' | 'slab' | 'column';

export interface FrontStyle {
  /** Metres the glass stands behind the wall face. */
  readonly reveal: number;
  readonly hood: Hood;
  readonly balconies: Balconies;
  /** Sills as one ledge per floor rather than one per window. */
  readonly sillCourse: boolean;
}

/** A front's look, rolled once per building. */
export function rollFrontStyle(random: Random, hoods: readonly Hood[]): FrontStyle {
  const roll = random.float();
  return {
    reveal: random.range(0.2, 0.3),
    hood: random.pick(hoods),
    balconies: roll < 0.3 ? 'none' : roll < 0.55 ? 'french' : roll < 0.8 ? 'slab' : 'column',
    sillCourse: random.chance(0.3),
  };
}

/**
 * A box's front and back faces given the wall's own uvs (metres along the
 * edge, metres up from the ground), for a piece whose middle stands `x` along
 * the edge and whose foot is `z` high.
 */
function pinned(mesh: MeshData, x: number, z: number): MeshData {
  for (let i = 0; i < mesh.normals.length / 3; i++) {
    if (Math.abs(mesh.normals[i * 3 + 1] ?? 0) > 0.9) {
      mesh.uvs[i * 2] = x + (mesh.positions[i * 3] ?? 0);
      mesh.uvs[i * 2 + 1] = z + (mesh.positions[i * 3 + 2] ?? 0);
    }
  }
  return mesh;
}

/**
 * Relief on the windowed wall at edge `edge` from z0 to z1, matched to the
 * facade shader's grid there: piers and spandrels stand `reveal` proud of the
 * painted wall so each window sits in a real recess, then sills, hoods over
 * the windows and balconies by `style`. Rolls everything it needs before
 * drawing, so every level rolls alike.
 */
export function streetFront(
  b: AssetBuilder,
  random: Random,
  lot: Polygon,
  edge: number,
  z0: number,
  z1: number,
  grid: { bay: number; floor: number; ground: number; winW: number; winH: number },
  wall: Paint,
  style: FrontStyle,
): void {
  const length = edgeLength(lot, edge);
  const bays = Math.round(length / grid.bay);
  const balconyRail: Paint = { color: scale(srgb(HEX.metal), random.range(1.2, 1.8)) };
  const slabDepth = random.range(0.8, 1.2);
  // The balcony column: the middle bay or two.
  const columnBays = bays >= 4 && random.chance(0.5) ? 2 : 1;
  const columnStart = Math.floor((bays - columnBays) / 2);
  // A French balcony goes on every window of some floors.
  const frenchFloors = random.int(1, 3);
  if (bays < 1 || length < grid.bay * 0.7) {
    return;
  }
  const bayW = length / bays;
  const winW = grid.winW * bayW;
  const winH = grid.winH * grid.floor;
  // The shader's dark frame ring is 10 cm; the opening takes it in.
  const openW = winW + 0.2;
  const openH = winH + 0.2;
  const floors: number[] = [];
  for (let z = grid.ground; z + grid.floor <= z1 + 0.01; z += grid.floor) {
    if (z + 0.01 >= z0) {
      floors.push(z);
    }
  }
  if (floors.length === 0) {
    return;
  }
  const R = style.reveal;
  const ledge: Paint = { color: scale(wall.color, 1.35) };
  const t = (x: number): number => x / length;
  const centre = (f: number): number => f + grid.floor * 0.55;

  if (shows(R)) {
    // The wall's face in pieces that only meet, never overlap: piers between
    // the window columns, full height, and a spandrel in each opening's width
    // between the rows. Each is pinned to the wall's own coordinates, so the
    // brick or render runs on across them without a seam.
    const piece = (w: number, h: number, x: number, z: number): void => {
      b.add('facade', pinned(box(w, R, h, wall), x, z), edgeFrame(lot, edge, t(x), z, R / 2));
    };
    const pierW = bayW - openW;
    for (let i = 0; i <= bays; i++) {
      const w = i === 0 || i === bays ? pierW / 2 : pierW;
      piece(w, z1 - z0, i === 0 ? w / 2 : i === bays ? length - w / 2 : i * bayW, z0);
    }
    let below = z0;
    const bands: [number, number][] = [];
    for (const f of floors) {
      const bottom = centre(f) - openH / 2;
      if (bottom - below > 0.02) {
        bands.push([below, bottom]);
      }
      below = centre(f) + openH / 2;
    }
    if (z1 - below > 0.02) {
      bands.push([below, z1]);
    }
    for (const [from, to] of bands) {
      for (let i = 0; i < bays; i++) {
        piece(openW, to - from, (i + 0.5) * bayW, from);
      }
    }
  }

  // Sills: a ledge 8 cm past the wall under each window, or one along the floor.
  const sillOut = R + 0.08;
  const showSill = shows(0.08);
  for (const [k, f] of floors.entries()) {
    const sillZ = centre(f) - openH / 2 - 0.1;
    if (showSill) {
      // Wide fronts get one ledge a floor: a sill a window is too many parts.
      if (style.sillCourse || bays > 4) {
        b.add(
          'stone',
          box(length - 0.04, sillOut, 0.12, ledge),
          edgeFrame(lot, edge, 0.5, sillZ, sillOut / 2),
        );
      } else {
        for (let i = 0; i < bays; i++) {
          b.add(
            'stone',
            box(openW + 0.24, sillOut, 0.1, ledge),
            edgeFrame(lot, edge, t((i + 0.5) * bayW), sillZ, sillOut / 2),
          );
        }
      }
    }
    // Hoods over the windows: a flat lintel, a little cornice, or a pediment.
    const topZ = centre(f) + openH / 2;
    if (style.hood !== 'none' && shows(0.12)) {
      for (let i = 0; i < bays; i++) {
        const at = edgeFrame(lot, edge, t((i + 0.5) * bayW), topZ, 0);
        if (style.hood === 'lintel') {
          b.add(
            'stone',
            box(openW + 0.2, R + 0.05, 0.22, ledge),
            at.multiply(place(0, (R + 0.05) / 2, 0)),
          );
        } else if (style.hood === 'cornice' || k > 0) {
          b.add(
            'stone',
            box(openW + 0.36, R + 0.16, 0.12, ledge),
            at.multiply(place(0, (R + 0.16) / 2, 0.06)),
          );
        } else {
          // The first floor's windows get a pediment: two slabs meeting over the middle.
          for (const side of [-1, 1]) {
            b.add(
              'stone',
              box((openW + 0.4) / 2 + 0.06, R + 0.14, 0.1, ledge),
              at
                .clone()
                .multiply(place(side * (openW + 0.4) * 0.24, (R + 0.14) / 2, 0.16))
                .multiply(rotY(side * -0.32)),
            );
          }
        }
      }
    }
    // Balconies.
    const top = k === floors.length - 1;
    if (style.balconies === 'french' && k < frenchFloors && showsLine(0.04)) {
      for (let i = 0; i < bays; i++) {
        b.add(
          'metal',
          box(openW, 0.04, 0.9, balconyRail),
          edgeFrame(lot, edge, t((i + 0.5) * bayW), sillZ + 0.1, R + 0.12),
        );
      }
    } else if (
      (style.balconies === 'slab' && k > 0 && !top) ||
      (style.balconies === 'column' && !top)
    ) {
      const x0 = style.balconies === 'slab' ? 0.3 : columnStart * bayW + 0.15;
      const x1 =
        style.balconies === 'slab' ? length - 0.3 : (columnStart + columnBays) * bayW - 0.15;
      if (style.balconies === 'slab' && k % 2 === 0) {
        continue;
      }
      const w = x1 - x0;
      const at = (out: number, z: number): ReturnType<typeof edgeFrame> =>
        edgeFrame(lot, edge, t((x0 + x1) / 2), z, out);
      const floorZ = f + 0.05;
      if (shows(slabDepth * 0.5)) {
        b.add('stone', box(w, slabDepth, 0.18, ledge), at(R + slabDepth / 2, floorZ - 0.18));
      }
      if (showsLine(0.05)) {
        b.add('metal', box(w, 0.05, 1, balconyRail), at(R + slabDepth - 0.03, floorZ));
        for (const s of [-1, 1]) {
          b.add(
            'metal',
            box(0.05, slabDepth, 1, balconyRail),
            edgeFrame(
              lot,
              edge,
              t((x0 + x1) / 2 + (s * (w - 0.05)) / 2),
              floorZ,
              R + slabDepth / 2,
            ),
          );
        }
      }
    }
  }
}

function rotY(angle: number): ReturnType<typeof place> {
  const m = place(0, 0, 0);
  m.makeRotationY(angle);
  return m;
}
