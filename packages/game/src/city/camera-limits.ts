// How far the city camera may roam: a margin round the city's square and a
// zoom-out that just about shows the whole city. Pure maths, three space
// (x east, z south, y up), so the limits can be tested without a browser.

/** How far outside the city's square the camera's target and eye may go, metres. */
export const PAN_MARGIN = 500;
/** Share of the city's half-width the furthest zoom fits on screen: its sides just touch the screen, its corners (turned) a little over. */
export const ZOOM_FIT = 1;
/** The furthest zoom is never nearer than this, so a tiny test map stays usable. */
export const MAX_DISTANCE_FLOOR = 1000;
/** The furthest zoom of a view without a city, as it always was. */
export const MAX_DISTANCE_NO_CITY = 6000;
/**
 * How far past the city's edge the world is drawn, metres: the far plane
 * reaches this much beyond the furthest the eye can see the city from.
 */
export const HORIZON = 8000;
/** The far plane never comes nearer than this. */
export const MIN_FAR = 12_000;

/**
 * How far outside the square the eye may go: the target's margin, or more
 * when `farthest` (the furthest zoom) puts the eye further than that from a
 * target in the city's middle, so the whole city can always be framed.
 */
export function eyeMargin(size: number, farthest: number, margin = PAN_MARGIN): number {
  return Math.max(margin, farthest - size / 2);
}

/** The city's square in three space. */
export interface Box {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
}

/** A city of `size` metres a side: city space (x, y) is three space (x, -y). */
export function cityBox(size: number): Box {
  return { x0: 0, x1: size, z0: -size, z1: 0 };
}

/**
 * The distance from the target, at `pitch` (radians above level) and with the
 * target at the city's middle, where a circle of `fit` × half the city's width
 * on the ground just reaches the screen's edge. `fov` is the vertical field in
 * degrees. The ground at distance d seen at that pitch: a point z metres
 * towards the camera is `d - z cos(pitch)` deep and `-z sin(pitch)` up, so the
 * near side of the ring decides the vertical fit and the widest part the
 * horizontal one. Never below `floor`.
 */
export function maxDistance(
  size: number,
  fov: number,
  aspect: number,
  pitch: number,
  fit = ZOOM_FIT,
  floor = MAX_DISTANCE_FLOOR,
): number {
  const radius = (size / 2) * fit;
  const tanV = Math.tan((fov * Math.PI) / 360);
  const tanH = tanV * aspect;
  const vertical = radius * (Math.sin(pitch) / tanV + Math.cos(pitch));
  const horizontal = radius * Math.hypot(1 / tanH, Math.cos(pitch));
  return Math.max(floor, vertical, horizontal);
}

/** The far plane: it reaches the world's rim from the furthest the camera can stand back. */
export function farPlane(size: number, farthest: number): number {
  return Math.max(MIN_FAR, farthest + size + HORIZON);
}

export interface Spot {
  readonly x: number;
  readonly z: number;
}

/** `value` held to [lo, hi], but never pushed further out than `was` already was: it can only come in. */
function pull(value: number, lo: number, hi: number, was: number | undefined): number {
  const low = was === undefined ? lo : Math.min(lo, was);
  const high = was === undefined ? hi : Math.max(hi, was);
  return Math.min(high, Math.max(low, value));
}

/**
 * Where the target may be: inside the city's square plus `margin`, and with
 * the eye (the target plus `offset`) inside it plus `eyeMargin` too, while the
 * target wins when both can't. `prevTarget` and `prevEye` are where they were: a camera already
 * out (a scripted pose) may stay or come in, never go further out, so nothing
 * snaps. Without them the limit is strict.
 */
export function limitPan(
  box: Box,
  target: Spot,
  offset: Spot,
  prevTarget?: Spot,
  prevEye?: Spot,
  margin = PAN_MARGIN,
  eye = margin,
): Spot {
  const x0 = box.x0 - margin;
  const x1 = box.x1 + margin;
  const z0 = box.z0 - margin;
  const z1 = box.z1 + margin;
  let x = pull(target.x, x0, x1, prevTarget?.x);
  let z = pull(target.z, z0, z1, prevTarget?.z);
  x += pull(x + offset.x, box.x0 - eye, box.x1 + eye, prevEye?.x) - (x + offset.x);
  z += pull(z + offset.z, box.z0 - eye, box.z1 + eye, prevEye?.z) - (z + offset.z);
  return { x: pull(x, x0, x1, prevTarget?.x), z: pull(z, z0, z1, prevTarget?.z) };
}
