/**
 * A depot's bus garage: a long low shed on the depot's lot, standing at the
 * end of the access road with its bay door exactly on the road's last point,
 * the building running back from it into the lot, under a saw-tooth roof.
 * Pure: it only works out triangles, so it's tested without a GPU.
 *
 * The sim keeps vehicles in the shed out of sight (a bus's whole body goes
 * in through the door, a tram car by car), so the shed is long enough to
 * hide the longest body that can stand half through its door.
 */
import { tuning } from '@neon-transit/sim';

/** Room kept between the shed and the lot edge, metres, where the lot has it to spare. */
export const SHED_MARGIN = 1.5;
/**
 * The shed's size limits, half-extents in metres. The least length is the lot the sim
 * guarantees behind the road's end (DEPOT_SHED_DEPTH: a bus and a little over).
 */
export const SHED_MIN_HALF_LENGTH = tuning.DEPOT_SHED_DEPTH / 2;
export const SHED_MAX_HALF_LENGTH = 26;
export const SHED_MIN_HALF_WIDTH = 4.5;
export const SHED_MAX_HALF_WIDTH = 18;
/** Eaves height and the saw-tooth's rise, metres. */
export const SHED_HEIGHT = 7.5;
export const TOOTH_RISE = 1.6;
const TOOTH_LENGTH = 7;
/** The bay door, metres. */
export const DOOR_WIDTH = 5.2;
export const DOOR_HEIGHT = 5.2;
/** The band of windows along each side, metres above the floor. */
const WINDOWS_LOW = 5;
const WINDOWS_HIGH = 5.9;
/** Glow strips stand this far off a face, so they never fight it. */
const PROUD = 0.06;

export type Rgb = readonly [number, number, number];

/** A shed in its own frame: x along the road (front at +halfLength), y across, z up from the floor. */
export interface ShedFit {
  readonly halfLength: number;
  readonly halfWidth: number;
}

/** Plain triangles with a colour per vertex, xyz and rgb triples. */
export interface Triangles {
  readonly positions: number[];
  readonly colors: number[];
}

export interface ShedMesh {
  /** The walls, roof and floor: dark, opaque, seen from both sides. */
  readonly body: Triangles;
  /** Lit roof edges, saw-tooth glazing, window bands and the door frame. */
  readonly glow: Triangles;
  /** The light over the door and inside the bay, brightened while a bus passes. */
  readonly door: Triangles;
  /** Where the door is, city space: buses near this are in the doorway. */
  readonly doorX: number;
  readonly doorY: number;
}

export interface ShedPlace {
  /** The shed's centre, city space, and the floor's height (the road's end there). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Unit direction from the shed's back to its door: along the access road, out to the street. */
  readonly ux: number;
  readonly uy: number;
  /** The lowest ground under the shed, where the walls start so they never float. */
  readonly base: number;
}

const BODY: Rgb = [0.028, 0.03, 0.045];
const BODY_END: Rgb = [0.036, 0.038, 0.056];
const ROOF: Rgb = [0.02, 0.021, 0.032];
const INSIDE_FLOOR: Rgb = [0.05, 0.045, 0.04];
const EDGE: Rgb = [0.55, 0.95, 1.1];
const GLAZING: Rgb = [0.1, 0.55, 0.75];
const WINDOWS: Rgb = [1.0, 0.62, 0.22];
const FRAME: Rgb = [1.1, 1.1, 1.2];
const BAY: Rgb = [0.55, 0.42, 0.25];

/**
 * The biggest shed whose front stands on the door (dx, dy), running back from it into the
 * lot (away from the unit direction (ux, uy), which points from the shed out through the
 * door), centred on the road's line, that keeps SHED_MARGIN inside the lot, within the size
 * limits. `ring` is the lot's outline, city space. Never smaller than the minimum, so an awkward
 * lot gets a shed that pokes out a little rather than one a bus doesn't fit in. The shed's
 * centre is the door plus `halfLength` back along -u.
 */
export function fitShed(
  ring: readonly (readonly [number, number])[],
  dx: number,
  dy: number,
  ux: number,
  uy: number,
): ShedFit {
  const vx = -uy;
  const vy = ux;
  let halfLength = clamp(
    (rayToRing(ring, dx, dy, -ux, -uy) - SHED_MARGIN) / 2,
    SHED_MIN_HALF_LENGTH,
    SHED_MAX_HALF_LENGTH,
  );
  let halfWidth = SHED_MAX_HALF_WIDTH;
  // The rays only see the axes; shrink until the corners are in too. The front stays on the door.
  for (let i = 0; i < 24; i++) {
    const cx = dx - ux * halfLength;
    const cy = dy - uy * halfLength;
    const left = rayToRing(ring, cx, cy, vx, vy) - SHED_MARGIN;
    const right = rayToRing(ring, cx, cy, -vx, -vy) - SHED_MARGIN;
    halfWidth = clamp(Math.min(left, right, halfWidth), SHED_MIN_HALF_WIDTH, SHED_MAX_HALF_WIDTH);
    const inside = [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ].every(([a = 0, b = 0]) => {
      const px = cx + ux * halfLength * a + vx * halfWidth * b;
      const py = cy + uy * halfLength * a + vy * halfWidth * b;
      return insideRing(ring, px, py) && edgeDistance(ring, px, py) >= SHED_MARGIN * 0.5;
    });
    if (inside) {
      break;
    }
    const shorter = Math.max(halfLength * 0.93, SHED_MIN_HALF_LENGTH);
    const narrower = Math.max(halfWidth * 0.93, SHED_MIN_HALF_WIDTH);
    if (shorter === halfLength && narrower === halfWidth) {
      break;
    }
    halfLength = shorter;
    halfWidth = narrower;
  }
  return { halfLength, halfWidth };
}

/** The shed's triangles in city space. */
export function buildShed(fit: ShedFit, place: ShedPlace): ShedMesh {
  const body: Triangles = { positions: [], colors: [] };
  const glow: Triangles = { positions: [], colors: [] };
  const door: Triangles = { positions: [], colors: [] };
  const { halfLength: L, halfWidth: W } = fit;
  const H = SHED_HEIGHT;
  const floor = 0;
  const base = Math.min(place.base - place.z, 0) - 0.5;
  const dw = Math.min(DOOR_WIDTH, W * 2 - 2) / 2;
  const dh = Math.min(DOOR_HEIGHT, H - 1.2);
  const vx = -place.uy;
  const vy = place.ux;
  /** Shed frame (along, across, up) to city space. */
  const at = (a: number, c: number, z: number): [number, number, number] => [
    place.x + place.ux * a + vx * c,
    place.y + place.uy * a + vy * c,
    place.z + z,
  ];
  const quad = (out: Triangles, colour: Rgb, p: [number, number, number][]): void => {
    const [a, b, c, d] = p.map(([x, y, z]) => at(x, y, z));
    if (a === undefined || b === undefined || c === undefined || d === undefined) {
      return;
    }
    for (const v of [a, b, c, a, c, d]) {
      out.positions.push(...v);
      out.colors.push(...colour);
    }
  };
  const tri = (out: Triangles, colour: Rgb, p: [number, number, number][]): void => {
    for (const [x, y, z] of p) {
      out.positions.push(...at(x, y, z));
      out.colors.push(...colour);
    }
  };

  // Long sides and the back, from below the ground to the eaves.
  quad(body, BODY, [
    [-L, W, base],
    [L, W, base],
    [L, W, H],
    [-L, W, H],
  ]);
  quad(body, BODY, [
    [L, -W, base],
    [-L, -W, base],
    [-L, -W, H],
    [L, -W, H],
  ]);
  quad(body, BODY_END, [
    [-L, -W, base],
    [-L, W, base],
    [-L, W, H],
    [-L, -W, H],
  ]);
  // The front: either side of the door, over it, and the sill under it.
  quad(body, BODY_END, [
    [L, W, base],
    [L, dw, base],
    [L, dw, H],
    [L, W, H],
  ]);
  quad(body, BODY_END, [
    [L, -dw, base],
    [L, -W, base],
    [L, -W, H],
    [L, -dw, H],
  ]);
  quad(body, BODY_END, [
    [L, dw, dh],
    [L, -dw, dh],
    [L, -dw, H],
    [L, dw, H],
  ]);
  if (base < floor) {
    quad(body, BODY_END, [
      [L, dw, base],
      [L, -dw, base],
      [L, -dw, floor],
      [L, dw, floor],
    ]);
  }
  // Inside: a floor, and the bay's reveal so the doorway has depth.
  quad(body, INSIDE_FLOOR, [
    [-L, -W, floor + 0.05],
    [L, -W, floor + 0.05],
    [L, W, floor + 0.05],
    [-L, W, floor + 0.05],
  ]);

  // Saw-tooth roof: each tooth slopes up towards the back and drops
  // through a glazed face, the ridges running across the shed.
  const teeth = Math.max(1, Math.round((2 * L) / TOOTH_LENGTH));
  const step = (2 * L) / teeth;
  for (let t = 0; t < teeth; t++) {
    const a = L - t * step;
    const b = a - step;
    // Slope: low at the front of the tooth, high at its back.
    quad(body, ROOF, [
      [a, -W, H],
      [a, W, H],
      [b, W, H + TOOTH_RISE],
      [b, -W, H + TOOTH_RISE],
    ]);
    // The glazed face, lit from inside.
    quad(glow, GLAZING, [
      [b - PROUD, -W, H],
      [b - PROUD, W, H],
      [b - PROUD, W, H + TOOTH_RISE],
      [b - PROUD, -W, H + TOOTH_RISE],
    ]);
    if (t + 1 === teeth) {
      // The back wall's top under the last ridge.
      quad(body, BODY_END, [
        [b, -W, H],
        [b, W, H],
        [b, W, H + TOOTH_RISE],
        [b, -W, H + TOOTH_RISE],
      ]);
    }
    // The triangles closing the tooth at each side.
    tri(body, BODY, [
      [a, W, H],
      [b, W, H],
      [b, W, H + TOOTH_RISE],
    ]);
    tri(body, BODY, [
      [b, -W, H],
      [a, -W, H],
      [b, -W, H + TOOTH_RISE],
    ]);
    // A lit line along each ridge.
    strip(glow, EDGE, at, [b, -W, H + TOOTH_RISE + PROUD], [b, W, H + TOOTH_RISE + PROUD], 0.18);
  }
  // Lit eaves all round.
  const e = H + PROUD;
  strip(glow, EDGE, at, [-L, -W - PROUD, e], [L, -W - PROUD, e], 0.25);
  strip(glow, EDGE, at, [-L, W + PROUD, e], [L, W + PROUD, e], 0.25);
  strip(glow, EDGE, at, [L + PROUD, -W, e], [L + PROUD, W, e], 0.25);
  strip(glow, EDGE, at, [-L - PROUD, -W, e], [-L - PROUD, W, e], 0.25);
  // A band of windows down each side, broken into panes.
  const panes = Math.max(2, Math.floor((2 * L - 2) / 3));
  const pane = (2 * L - 2) / panes;
  for (let p = 0; p < panes; p++) {
    const a0 = -L + 1 + p * pane + 0.25;
    const a1 = a0 + pane - 0.5;
    for (const side of [1, -1]) {
      const c = side * (W + PROUD);
      quad(glow, WINDOWS, [
        [a0, c, WINDOWS_LOW],
        [a1, c, WINDOWS_LOW],
        [a1, c, WINDOWS_HIGH],
        [a0, c, WINDOWS_HIGH],
      ]);
    }
  }
  // The door frame, bright, proud of the front.
  const f = L + PROUD;
  strip(glow, FRAME, at, [f, dw, floor], [f, dw, dh], 0.3, true);
  strip(glow, FRAME, at, [f, -dw, floor], [f, -dw, dh], 0.3, true);
  strip(glow, FRAME, at, [f, -dw - 0.15, dh], [f, dw + 0.15, dh], 0.3, true);
  // The bay light: a lamp bar over the door outside, and one over the bay inside.
  strip(door, FRAME, at, [f + 0.3, -dw, dh + 0.7], [f + 0.3, dw, dh + 0.7], 0.35, true);
  strip(door, BAY, at, [L - 3, -dw, H - 0.3], [L - 3, dw, H - 0.3], 0.6);
  strip(door, BAY, at, [L - 9, -dw, H - 0.3], [L - 9, dw, H - 0.3], 0.6);
  const [doorX, doorY] = at(L, 0, 0);
  return { body, glow, door, doorX, doorY };
}

/**
 * A flat strip `half` either side of the line from p to q: lying in the
 * horizontal plane, or `upright` standing in the vertical one through it.
 */
function strip(
  out: Triangles,
  colour: Rgb,
  at: (a: number, c: number, z: number) => [number, number, number],
  p: readonly [number, number, number],
  q: readonly [number, number, number],
  half: number,
  upright = false,
): void {
  const [pa, pc, pz] = p;
  const [qa, qc, qz] = q;
  const da = qa - pa;
  const dc = qc - pc;
  const dz = qz - pz;
  let corners: [number, number, number][];
  if (upright) {
    // Widen across the line within the face: sideways for a vertical line, up for a level one.
    const level = Math.abs(dz) < 1e-6;
    const [oa, oc, oz] = level ? [0, 0, half] : [0, half, 0];
    corners = [
      [pa - oa, pc - oc, pz - oz],
      [qa - oa, qc - oc, qz - oz],
      [qa + oa, qc + oc, qz + oz],
      [pa + oa, pc + oc, pz + oz],
    ];
  } else {
    const len = Math.hypot(da, dc) || 1;
    const na = (-dc / len) * half;
    const nc = (da / len) * half;
    corners = [
      [pa - na, pc - nc, pz],
      [qa - na, qc - nc, qz],
      [qa + na, qc + nc, qz],
      [pa + na, pc + nc, pz],
    ];
  }
  const [a, b, c, d] = corners.map(([x, y, z]) => at(x, y, z));
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return;
  }
  for (const v of [a, b, c, a, c, d]) {
    out.positions.push(...v);
    out.colors.push(...colour);
  }
}

/** Distance from (x, y) along unit (dx, dy) to the ring's edge; 0 when it misses. */
function rayToRing(
  ring: readonly (readonly [number, number])[],
  x: number,
  y: number,
  dx: number,
  dy: number,
): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const ex = bx - ax;
    const ey = by - ay;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) {
      continue;
    }
    const t = ((ax - x) * ey - (ay - y) * ex) / den;
    const s = ((ax - x) * dy - (ay - y) * dx) / den;
    if (t > 0 && s >= 0 && s <= 1) {
      best = Math.min(best, t);
    }
  }
  return Number.isFinite(best) ? best : 0;
}

function insideRing(ring: readonly (readonly [number, number])[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] ?? [0, 0];
    const [xj, yj] = ring[j] ?? [0, 0];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function edgeDistance(ring: readonly (readonly [number, number])[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const ex = bx - ax;
    const ey = by - ay;
    const t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1);
    best = Math.min(best, Math.hypot(ax + ex * t - x, ay + ey * t - y));
  }
  return best;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}
