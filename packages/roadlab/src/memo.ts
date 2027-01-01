import type { Surface } from './geometry.ts';
import type { Curve, Point, Station } from './math.ts';
import type { RoadType } from './network.ts';
import { spacingMemo } from './spacing.ts';
import type { SpacingMemo } from './spacing.ts';

/**
 * What layout found for one road's curve and type: its samples, the direction it leaves each
 * end in, and the rules it breaks on its own.
 */
export interface Shape {
  serial: number;
  /** The last layout that used it. */
  round: number;
  hash: number;
  curve: Curve;
  type: RoadType;
  samples: Station[];
  length: number;
  dirs: readonly [Point, Point];
  /** The curve handle sits on its endpoint, at the start and at the end. */
  handles: readonly [boolean, boolean];
  /** A wide road curving tighter than its bend radius. */
  wide: boolean;
  /** Too tight a bend for the road's width. */
  tight: boolean;
}

/** One corner of a junction: from arm a to arm b, by their places at the node. */
export interface CornerPlan {
  a: number;
  b: number;
  from: number;
  to: number;
  handle: number;
  outerHandle: number;
}

/**
 * What layout found at a node from the roads that meet there, in the order they arrive (road
 * order, a road's start before its end). Arms are counted by that place, not by road id, so a
 * plan holds however the roads are numbered.
 */
export interface NodePlan {
  serial: number;
  /** The last layout that used it. */
  round: number;
  hash: number;
  /** Each arm's shape serial and whether the road starts here. */
  key: number[];
  /** How far each arm is trimmed back from the node, before a short street shares it out. */
  trims: number[];
  junction: boolean[];
  /** The arm each one carries on into, or -1. */
  partner: number[];
  bend?: { a: number; b: number; type: RoadType; handle: number };
  corners?: CornerPlan[];
  /** The arms in corner order. */
  ring?: number[];
  /** Three or more arms: a junction rather than a transition. */
  many: boolean;
  problems: { message: string; roads: number[] }[];
}

/** A road's street: its rows and sweep, for its shape and what its two ends ask of it. */
export interface StreetPiece {
  round: number;
  shape: Shape;
  trimA: number;
  trimB: number;
  flags: number;
  /** The trims after sharing out a street too short for both. */
  trims: readonly [number, number];
  rows: Station[];
  surface: Surface;
  clearance: string | undefined;
}

/** The surface at a node: a bend, a transition or a junction, for its plan and its arms' trims. */
export interface NodePiece {
  round: number;
  plan: NodePlan;
  trims: number[];
  surface: Surface;
  corners: Point[][];
  rows: Station[];
  curve: Curve | undefined;
  /** Where each end meets its road, along that road. */
  seams: readonly [number, number];
  tight: boolean;
}

/** A surface tested for overlaps: its box, the grid cells it is filed under, what it overlaps. */
export interface Piece {
  pavement: Point[];
  box: readonly [number, number, number, number];
  folds: boolean;
  index: number;
  round: number;
  stamp: number;
  /** The surfaces this one overlaps. */
  touching: Piece[];
}

/**
 * What one layout found, kept for the next layout of much the same network: a generated city
 * laid out again after each round of fixes, or the editor's network as a node is dragged. Each
 * road, node and surface is matched by what it is made from, not by its id, so roads added,
 * removed or renumbered only cost the work round them. What none of the last few layouts used is
 * dropped, so a memo can be kept for as long as its network is edited. Everything handed out is
 * shared between layouts and must not be changed.
 */
export interface LayoutMemo {
  round: number;
  shapes: Map<number, Shape[]>;
  plans: Map<number, NodePlan[]>;
  streets: Map<Shape, StreetPiece[]>;
  nodes: Map<NodePlan, NodePiece[]>;
  /** The surfaces of the last layout by pavement, and those by grid cell. */
  pieces: Map<Point[], Piece>;
  grid: Map<number, Piece[]>;
  /** What the spacing check found beside each road shape. */
  readonly spacing: SpacingMemo;
  /** For quiet layouts only, which leave the checks out (see LayoutOptions.quiet). */
  readonly quiet: boolean;
}

/** How many layouts back a memo keeps what was used: enough for a drag back and forth. */
export const KEEP = 3;

/** An empty memo; a quiet one is for quiet layouts only, the rest for layouts that check. */
export function layoutMemo(quiet = false): LayoutMemo {
  return {
    quiet,
    round: 0,
    shapes: new Map(),
    plans: new Map(),
    streets: new Map(),
    nodes: new Map(),
    pieces: new Map(),
    grid: new Map(),
    spacing: spacingMemo(),
  };
}

const bits = new Float64Array(1);
const words = new Uint32Array(bits.buffer);
/** Folds a number into a hash, bit for bit. */
export const mixHash = (h: number, v: number): number => {
  bits[0] = v;
  return Math.imul(Math.imul(h ^ (words[0] ?? 0), 0x01000193) ^ (words[1] ?? 0), 0x01000193);
};

/** How much a memo holds: entries of each kind, for tests that check it stays bounded. */
export interface MemoSize {
  shapes: number;
  plans: number;
  streets: number;
  nodes: number;
  surfaces: number;
  spacing: number;
}

export function memoSize(memo: LayoutMemo): MemoSize {
  const count = (map: Map<unknown, unknown[]>): number => {
    let n = 0;
    for (const list of map.values()) n += list.length;
    return n;
  };
  return {
    shapes: count(memo.shapes),
    plans: count(memo.plans),
    streets: count(memo.streets),
    nodes: count(memo.nodes),
    surfaces: memo.pieces.size,
    spacing: memo.spacing.current.length,
  };
}
