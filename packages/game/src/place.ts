/**
 * Where a floating panel or popover goes on screen: next to the thing it's
 * about, on whichever side has room, and always inside the window. Pure, in
 * CSS pixels from the top left.
 */

export interface Size {
  readonly w: number;
  readonly h: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect extends Point, Size {}

/** A DOMRect as a Rect. */
export function rectOf(r: {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}): Rect {
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/** Kept clear of the window's edges, px. */
export const EDGE = 12;
/** Between a panel and the point it opened from, px, so it doesn't cover the thing. */
export const GAP = 28;

/** Moves a box of `size` at `at` the least it takes to sit inside `view`, `EDGE` in from it. */
export function clampInto(at: Point, size: Size, view: Size): Point {
  const fit = (v: number, length: number, room: number) =>
    // Too big to fit: keep the top (or left) edge in view, where the header is.
    Math.max(EDGE, Math.min(v, room - EDGE - length));
  return { x: fit(at.x, size.w, view.w), y: fit(at.y, size.h, view.h) };
}

/**
 * A panel opened by a click at `point`: to its right, `GAP` off, centred on
 * it up and down; to its left when the right has no room.
 */
export function placeNear(point: Point, size: Size, view: Size): Point {
  const right = point.x + GAP;
  const left = point.x - GAP - size.w;
  const spillRight = right + size.w - (view.w - EDGE);
  const spillLeft = EDGE - left;
  // Neither fits: whichever spills less, then clamped.
  const x =
    spillRight <= 0 ? right : spillLeft <= 0 ? left : spillRight <= spillLeft ? right : left;
  return clampInto({ x, y: point.y - size.h / 2 }, size, view);
}

/**
 * A popover anchored to a button at `anchor`: under it, left edges lined up;
 * above it when there's no room below.
 */
export function placeUnder(anchor: Rect, size: Size, view: Size, gap = 6): Point {
  const below = anchor.y + anchor.h + gap;
  const y = below + size.h <= view.h - EDGE ? below : anchor.y - gap - size.h;
  return clampInto({ x: anchor.x, y }, size, view);
}

/** A tooltip for `anchor`: centred above it, or below when there's no room above. */
export function placeTip(anchor: Rect, size: Size, view: Size, gap = 8): Point {
  const above = anchor.y - gap - size.h;
  const y = above >= EDGE ? above : anchor.y + anchor.h + gap;
  return clampInto({ x: anchor.x + anchor.w / 2 - size.w / 2, y }, size, view);
}
