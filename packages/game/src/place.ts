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

/** The room a box can sit in: the window, less bars at its top and bottom (px; `EDGE` with none). */
export interface View extends Size {
  readonly top?: number;
  readonly bottom?: number;
}

/** The top bars (clock, money) and the tool dock, which panels stay clear of, px from the window's edge. */
export const TOP_BAR = 68;
export const DOCK = 100;

/** Moves a box of `size` at `at` the least it takes to sit inside `view`, `EDGE` in from it. */
export function clampInto(at: Point, size: Size, view: View): Point {
  const fit = (v: number, length: number, from: number, to: number) =>
    // Too big to fit: keep the top (or left) edge in view, where the header is.
    Math.max(from, Math.min(v, to - length));
  return {
    x: fit(at.x, size.w, EDGE, view.w - EDGE),
    y: fit(at.y, size.h, view.top ?? EDGE, view.h - (view.bottom ?? EDGE)),
  };
}

/** How many square px two boxes share. */
export function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * A panel opened by a click at `point`: to its right, `GAP` off, centred on
 * it up and down; to its left when the right has no room, or when the right
 * would cover more of the panels already open (`avoid`).
 */
export function placeNear(
  point: Point,
  size: Size,
  view: View,
  avoid: readonly Rect[] = [],
): Point {
  const options = [point.x + GAP, point.x - GAP - size.w].map((x) => {
    const at = clampInto({ x, y: point.y - size.h / 2 }, size, view);
    return {
      at,
      spill: Math.max(0, x + size.w - (view.w - EDGE), EDGE - x),
      covers: avoid.reduce((t, r) => t + overlap({ ...at, ...size }, r), 0),
    };
  });
  // A side that fits beats one that spills; then the one covering less; then the less spilt.
  options.sort(
    (a, b) => Number(a.spill > 0) - Number(b.spill > 0) || a.covers - b.covers || a.spill - b.spill,
  );
  return options[0]?.at ?? clampInto(point, size, view);
}

/** Between two panels side by side, px. */
export const BESIDE = 10;
/** How far a panel steps down off one already in its spot, px. */
export const CASCADE = 28;

/**
 * A panel opened from inside another at `from`: to its right, tops lined
 * up; to its left when the right has no room, then clamped. When another
 * panel already sits there (`taken`, their top lefts), it steps down so
 * both headers show.
 */
export function placeBeside(
  from: Rect,
  size: Size,
  view: View,
  taken: readonly Point[] = [],
): Point {
  const right = from.x + from.w + BESIDE;
  const left = from.x - BESIDE - size.w;
  const spillRight = right + size.w - (view.w - EDGE);
  const spillLeft = EDGE - left;
  const x =
    spillRight <= 0 ? right : spillLeft <= 0 ? left : spillRight <= spillLeft ? right : left;
  let at = clampInto({ x, y: from.y }, size, view);
  for (let n = 0; n < 12; n++) {
    const here = at;
    if (!taken.some((t) => Math.abs(t.x - here.x) < 4 && Math.abs(t.y - here.y) < 4)) {
      break;
    }
    at = clampInto({ x: here.x, y: here.y + CASCADE }, size, view);
  }
  return at;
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
