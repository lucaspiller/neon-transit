import type { Point } from './math.ts';

// Editing overlays as plain shapes: handles, previews, labels, lane arrows. The 3D view draws them
// on top of the roads. Widths are metres, or screen pixels when `screen` is set, so a handle stays
// the same size at every zoom. `data` names what a mark stands for, for tests and debugging.

interface Common {
  opacity?: number;
  // Height of the ground the mark lies on, in metres. Defaults to the layer's height field.
  lift?: (p: Point) => number;
  // Hidden behind the roads where they pass in front, instead of always drawn on top.
  occluded?: boolean;
  data?: Readonly<Record<string, string>>;
}

export interface Line extends Common {
  kind: 'line';
  points: Point[];
  color: string;
  width: number;
  screen?: boolean;
  dash?: readonly [number, number];
  round?: boolean;
}

export interface Dot extends Common {
  kind: 'dot';
  at: Point;
  radius: number;
  fill?: string;
  stroke?: string;
  width?: number;
  screen?: boolean;
}

export interface Area extends Common {
  kind: 'area';
  polygon: Point[];
  fill: string;
  fillOpacity?: number;
  stroke?: string;
  width?: number;
}

// Labels stand up and turn to face the camera, up and to the right of their point.
export interface Text extends Common {
  kind: 'text';
  at: Point;
  text: string;
  size: number;
  color: string;
  halo: string;
  haloWidth: number;
}

// A dashed upright post between two heights in metres, to show how high a point floats.
export interface Pole extends Common {
  kind: 'pole';
  at: Point;
  from: number;
  to: number;
  color: string;
  width: number; // Screen pixels, like the dash and gap.
  dash: readonly [number, number];
}

export type Mark = Line | Dot | Area | Text | Pole;

export const line = (
  points: Point[],
  color: string,
  width: number,
  extra: Partial<Omit<Line, 'kind' | 'points' | 'color' | 'width'>> = {},
): Line => ({ kind: 'line', points, color, width, ...extra });

export const dot = (
  at: Point,
  radius: number,
  fill: string | undefined,
  extra: Partial<Omit<Dot, 'kind' | 'at' | 'radius' | 'fill'>> = {},
): Dot => ({ kind: 'dot', at, radius, ...(fill !== undefined && { fill }), ...extra });

export const label = (p: Point, text: string, zoom: number): Text => ({
  kind: 'text',
  at: p,
  text,
  size: 11 / zoom,
  color: '#b2ffe9',
  halo: '#152731',
  haloWidth: 3 / zoom,
});

// Applies a group's opacity and data to every mark in it.
export const group = (marks: Mark[], extra: Common): Mark[] =>
  marks.map((mark) => ({
    ...mark,
    opacity: (mark.opacity ?? 1) * (extra.opacity ?? 1),
    data: { ...mark.data, ...extra.data },
  }));
