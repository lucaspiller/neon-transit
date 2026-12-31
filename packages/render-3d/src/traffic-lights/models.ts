import type { AssetBuild, Paint } from '@neon-transit/assets';
import { AssetBuilder, light, place, shapes, srgb } from '@neon-transit/assets';
import { BufferAttribute, BufferGeometry } from 'three/webgpu';
import { HOUSING, WALK_HOUSING } from './placement.ts';

/**
 * The traffic lights' parts, each standing at its own origin: a head (its
 * housing centred there, lenses toward +y), a pole one metre tall (scaled to
 * its height), a beam one metre long along x (scaled to its length). Graphite
 * like the street lamps; the backboard's off-white rim is the one detail
 * that reads at night.
 */

const graphite: Paint = { color: srgb(0x22262b) };
const black: Paint = { color: srgb(0x101214) };
/** Off-white, on the metal material: lamps light it, it never glows by itself. */
const rim: Paint = { color: srgb(0x4e4d49) };

/** The backboard round the housing, and its rim's width outside it. */
const BOARD = { width: 0.5, height: 1.12 } as const;
const RIM = 0.03;

/** A walkers' head's board, smaller. */
const WALK_BOARD = { width: 0.42, height: 0.76 } as const;

/** The black board behind the housing, its thin pale rim just proud of its edge. */
function addBoard(
  b: AssetBuilder,
  y: number,
  board: { width: number; height: number } = BOARD,
): void {
  const { width, height } = board;
  b.add('metal', shapes.box(width, 0.02, height, black), place(0, y, -height / 2));
  const outer = width + RIM * 2;
  const front = y + 0.004;
  for (const z of [height / 2 + RIM / 2, -height / 2 - RIM / 2]) {
    b.add('metal', shapes.box(outer, 0.022, RIM, rim), place(0, front, z - RIM / 2));
  }
  for (const x of [width / 2 + RIM / 2, -width / 2 - RIM / 2]) {
    b.add('metal', shapes.box(RIM, 0.022, height, rim), place(x, front, -height / 2));
  }
}

/** Lens centres above the housing's centre, top (red) to bottom (green). */
export const LENS_Z = [0.3, 0, -0.3] as const;
const LENS_RADIUS = 0.105;
/** The housing's front face. */
const FRONT = HOUSING.depth / 2;

/** A head near to: housing, three hoods, backboard and rim, a bracket. About 100 triangles. */
export function headModel(): AssetBuild {
  const b = new AssetBuilder();
  const { width, height, depth } = HOUSING;
  b.add('metal', shapes.box(width, depth, height, black, 0.015), place(0, 0, -height / 2));
  for (const z of LENS_Z) {
    // A hood over each lens, tipped down a little.
    b.add('metal', shapes.box(0.26, 0.15, 0.012, black), place(0, FRONT + 0.075, z + 0.13));
  }
  addBoard(b, -FRONT - 0.01);
  // The bracket back to the pole.
  b.add('metal', shapes.box(0.08, 0.2, 0.08, graphite), place(0, -FRONT - 0.13, -0.04));
  return b.build();
}

/** A head further off: the housing and its rimmed board as boxes. */
export function headModelMid(): AssetBuild {
  const b = new AssetBuilder();
  const { width, height, depth } = HOUSING;
  b.add('metal', shapes.box(width, depth, height, black), place(0, 0, -height / 2));
  addBoard(b, -FRONT - 0.01);
  return b.build();
}

/** A walkers' lens centres above their head's centre, and their size: a figure each. */
const WALK_LENS_Z = [0.14, -0.14] as const;
const WALK_LENS_RADIUS = 0.115;

/** A walkers' head: a smaller housing with two lenses, a visor over each, board and rim. */
export function walkHeadModel(near: boolean): AssetBuild {
  const b = new AssetBuilder();
  const { width, height, depth } = WALK_HOUSING;
  b.add(
    'metal',
    shapes.box(width, depth, height, black, near ? 0.012 : 0),
    place(0, 0, -height / 2),
  );
  if (near) {
    for (const z of WALK_LENS_Z) {
      b.add('metal', shapes.box(0.27, 0.1, 0.012, black), place(0, depth / 2 + 0.05, z + 0.135));
    }
    b.add('metal', shapes.box(0.07, 0.16, 0.07, graphite), place(0, -depth / 2 - 0.1, -0.035));
  }
  addBoard(b, -depth / 2 - 0.01, WALK_BOARD);
  return b.build();
}

/** A pole one metre tall, scaled up to its height. */
export function poleModel(near: boolean): AssetBuild {
  const b = new AssetBuilder();
  b.add(
    'metal',
    near ? shapes.cylinder(0.06, 1, graphite, 8) : shapes.box(0.12, 0.12, 1, graphite),
  );
  return b.build();
}

/** A beam one metre long along x, its top at z 0.16, with a cool LED line along its lower edge. */
export function beamModel(near: boolean): AssetBuild {
  const b = new AssetBuilder();
  b.add('metal', shapes.box(1, 0.14, 0.18, graphite, near ? 0.02 : 0), place(0, 0, -0.02));
  // The line wraps the bottom edge, so it reads from the road ahead as well as from under it.
  const led: Paint = { color: light(0x86c4ff, 0.9) };
  b.add('glow', shapes.box(1, 0.146, 0.012, led), place(0, 0, -0.026));
  return b.build();
}

/** The countdown's box, beside an overhead head; its face is a lens-like quad (`countdownFace`). */
export function countdownModel(): AssetBuild {
  const b = new AssetBuilder();
  b.add('metal', shapes.box(0.62, 0.12, 0.42, black), place(0, 0, -0.21));
  return b.build();
}

/**
 * The three lenses as their own geometry, for the lens material: per vertex
 * `lens` (0 red, 1 amber, 2 green) and uv from -1 to 1 across the lens. Near,
 * octagons; further off, one quad each.
 */
export function lensGeometry(near: boolean): BufferGeometry {
  return lensesAt(
    near,
    FRONT,
    LENS_Z.map((z, lens) => ({ z, lens })),
    LENS_RADIUS,
  );
}

/** A walkers' head's two lenses: the standing figure (lens 0, red) over the walking one (lens 2, green). */
export function walkLensGeometry(near: boolean): BufferGeometry {
  return lensesAt(
    near,
    WALK_HOUSING.depth / 2,
    WALK_LENS_Z.map((z, k) => ({ z, lens: k === 0 ? 0 : 2 })),
    WALK_LENS_RADIUS,
  );
}

function lensesAt(
  near: boolean,
  front: number,
  at: readonly { z: number; lens: number }[],
  radius: number,
): BufferGeometry {
  const sides = near ? 8 : 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const lenses: number[] = [];
  const y = front + 0.004;
  at.forEach(({ z, lens }) => {
    const ring = Array.from({ length: sides }, (_, k) => {
      const a = ((k + 0.5) / sides) * Math.PI * 2;
      // A quad's corners reach the circle's square, so the disc it draws is whole.
      const r = near ? 1 : Math.SQRT2;
      return [Math.cos(a) * r, Math.sin(a) * r] as const;
    });
    for (let k = 0; k < sides; k++) {
      const p = ring[k] ?? [0, 0];
      const q = ring[(k + 1) % sides] ?? [0, 0];
      // Wound to face +y.
      for (const [u, v] of [[0, 0], q, p] as const) {
        positions.push(u * radius, y, z + v * radius);
        // u to the viewer's right (they look along -y).
        uvs.push(-u, v);
        lenses.push(lens);
      }
    }
  });
  return lensBuffers(positions, uvs, lenses);
}

/** The countdown's face: one quad, uv across it (-1 to 1, wider than tall). */
export function countdownFace(): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const lenses: number[] = [];
  const [w, h, y] = [0.27, 0.18, 0.064];
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, -1],
    [1, 1],
    [-1, 1],
  ] as const;
  for (const [u, v] of corners) {
    positions.push(-u * w, y, v * h);
    uvs.push(u, v);
    lenses.push(3);
  }
  return lensBuffers(positions, uvs, lenses);
}

function lensBuffers(positions: number[], uvs: number[], lenses: number[]): BufferGeometry {
  const geometry = new BufferGeometry();
  const count = positions.length / 3;
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute(
    'normal',
    new BufferAttribute(new Float32Array(Array.from({ length: count }, () => [0, 1, 0]).flat()), 3),
  );
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setAttribute('lens', new BufferAttribute(new Float32Array(lenses), 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/** The far level: one small box per head, showing only the lit colour. */
export function pointGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  // An octahedron: 8 triangles, reads as a point from every side.
  const v = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ] as const;
  const faces = [
    [0, 2, 4],
    [2, 1, 4],
    [1, 3, 4],
    [3, 0, 4],
    [2, 0, 5],
    [1, 2, 5],
    [3, 1, 5],
    [0, 3, 5],
  ] as const;
  const positions = faces.flatMap((f) => f.flatMap((i) => [...v[i]]));
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.computeBoundingSphere();
  return geometry;
}
