import { findGenerator, HAZARD_OFF } from '@neon-transit/assets';
import type { BufferGeometry, InstancedBufferAttribute, InstancedMesh } from 'three/webgpu';
import type { DoorSet } from './vehicle-doors.ts';
import { vehicleLevel } from './vehicle-level.ts';

/** The picked bus's ring: radii and height over the street, metres, and colour (bright, so it blooms). */
export const BUS_RING_INNER = 7;

export const BUS_RING_OUTER = 8.5;

export const BUS_RING_LIFT = 6;

export const BUS_RING_COLOUR = 0x19e6ff;

/** How much bigger than the vehicle the neon shell over a marked one is. */
export const NEON_GROW = 1.03;

/** The map's stop ring, and the selected one. */
export const STOP_RING = 0xf4f8ff;

export const STOP_MARKED = 0xff40d8;

/** Ring radius, metres, before it swells with a crowd (up to 1.9x at 80 waiting). */
export const RING_RADIUS = 4.5;

/** Route band: width of one lane's band and how brightly it glows. */
export const ROUTE_WIDTH = 2.4;

/** Metres between arrows, and how fast they slide, metres a second. */
export const ARROW_SPACING = 7;

export const ARROW_SPEED = 5;

export const ROUTE_GLOW = 0.85;

export const DRAFT_GLOW = 1.6;

/** Other lines while one is selected. */
export const ROUTE_DIM = 0.25;

/** Ribbon cut length, metres, so it follows the ground like the street. */
export const ROUTE_STEP = 8;

/** Above the street, metres: over the traffic overlay's ribbon. */
export const ROUTE_LIFT = 0.16;

export const DRAFT_DASH = 5;

/** Further than this between outputs is a jump, not a drive. */
export const SNAP_DISTANCE = 60;

/** Bus length, metres: the model and its light splats. */
export const BUS_LENGTH = 12;

/** A tram car's length, metres, joint to joint (the sim's TRAM_CAR_LENGTH). */
export const TRAM_CAR_LENGTH = 8;

/** Cars per tram; the sim's tramCars holds this many per vehicle. */
export const TRAM_CARS = 4;

/** Tram fleets are kept apart from bus fleets under this key offset. */
export const TRAM_KEY = 1 << 20;

/** A line has a fleet per detail level: level n's is kept under n times this key offset. */
export const LEVEL_KEY = 1 << 21;

/** A bus's and a tram's detail levels, most detailed first, as the bus generator has them. */
export const TRANSIT_DETAILS: readonly string[] = findGenerator('bus')?.details ?? ['standard'];

/** Metres from the camera at which each of TRANSIT_DETAILS takes over (the generators' detailFrom). */
export const TRANSIT_DETAIL_FROM: readonly number[] = findGenerator('bus')?.detailFrom ?? [0];

/** The level drawn when there's no camera to measure from. */
export const TRANSIT_DEFAULT_DETAIL = Math.max(0, TRANSIT_DETAILS.indexOf('standard'));

/** Interiors show through open doors at this level and nearer. */
export const TRANSIT_INTERIOR_DETAIL = Math.max(0, TRANSIT_DETAILS.indexOf('high'));

/**
 * The level a vehicle `d` metres from the camera is drawn at: the one whose
 * band it's in, kept from `level` until it's past the slack.
 */
export function transitDetail(d: number, level = TRANSIT_DEFAULT_DETAIL): number {
  return vehicleLevel(d, level, TRANSIT_DETAIL_FROM);
}

/** The line a fleet key is for: a bus line's or a tram line's, at any level. */
export function lineOfKey(key: number): number {
  // Keys start at -1, a bus with no line.
  const far = key - Math.floor((key + 1) / LEVEL_KEY) * LEVEL_KEY;
  return far >= TRAM_KEY - 1 ? far - TRAM_KEY : far;
}

/** A tram fleet's kinds of mesh, and how many of each a tram has: cabs, middle cars, joints. */
export const TRAM_KINDS = ['front', 'middle', 'rear', 'joint'] as const;

export const TRAM_PER_KIND = [1, TRAM_CARS - 2, 1, TRAM_CARS - 1] as const;

/** The bellows' length: the gap between cars (8.6 m apart) and a little into each. */
export const TRAM_JOINT_LENGTH = 0.9;

/** The shelter stands this far back from the street edge, metres. */
export const SHELTER_SETBACK = 0.4;

/** Depots: white like the stop rings, the picked one pink, the Depot tool's lot yellow. */
export const DEPOT_COLOUR = 0xf4f8ff;

export const DEPOT_GHOST = 0xffd400;

/** How bright the lots a depot could go on glow, as a share of DEPOT_GHOST. */
export const DEPOT_OPEN_DIM = 0.35;

export const DEPOT_GLOW = 1.3;

/** A bus with no line (driving home from one removed). */
export const NO_LINE = 0x8a8fa3;

/** Hazard lights: blinks a second, and how much brighter than off they are when lit. */
export const HAZARD_HZ = 1.4;

export const HAZARD_ON = 3 / HAZARD_OFF;

/** A tram's tail lamps while braking, over their plain brightness. */
export const BRAKE_GAIN = 2.2;

/** The shed's door light with a bus in the doorway (idle, it's the assets' DOOR_IDLE). */
export const DOOR_BUSY = 2.6;

/** A bus this near the door, metres, is in the doorway. */
export const DOORWAY = 9;

/** Seconds a vehicle's doors take to open or shut, real time. */
export const DOOR_SECONDS = 1.1;

export interface Glide {
  fx: number;
  fy: number;
  fz: number;
  fh: number;
  tx: number;
  ty: number;
  tz: number;
  th: number;
  /** Tilt nose up, radians (see grade.ts): drawn easing from `fp` to `tp`. */
  fp: number;
  tp: number;
  /** Where its grade was last measured from. */
  gx: number;
  gy: number;
  gz: number;
  line: number;
  seen: number;
  /** Standing at a stop: hazard lights on, doors open. */
  hazard: boolean;
  /** Braking or standing: brake lights on. */
  brake: boolean;
  /** Brake lamps and last measured speed, in sim time. */
  braking: boolean;
  speed?: number;
  /** A tram's cars, from and to (x, y, z, heading each); undefined for a bus. */
  cf?: Float32Array;
  ct?: Float32Array;
  /** A tram's cars still inside its depot's shed, bit c set for car c: those aren't drawn. */
  inShed: number;
  /** How far its doors are open, 0 shut to 1, eased towards `hazard`. */
  open: number;
  /** A bus's body on its springs (suspension.ts), and the update it last swayed in. */
  sway: Float32Array;
  swayedAt: number;
  /** Its detail level, an index into TRANSIT_DETAILS. */
  level?: number;
}

/** One line's buses: the bus model in its livery, a mesh per material sharing one matrix buffer. */
export interface Fleet {
  readonly meshes: InstancedMesh[];
  readonly capacity: number;
  /** A tram fleet's: per kind of car (front, middle, rear), its meshes, sharing a matrix buffer. */
  readonly cars?: readonly InstancedMesh[][];
  /** Per vehicle slot, 1 with its hazard lights on: one per hazard lamp mesh (a bus's, a tram's cabs). */
  readonly hazards: readonly InstancedBufferAttribute[];
  /** Per vehicle slot, 1 with its brake lights on: one per tram brake lamp mesh (its rear cab). */
  readonly tramBrakes: readonly InstancedBufferAttribute[];
  /** A bus fleet's brake lights: carSignal per slot, x 1 while braking. */
  readonly brakes?: InstancedBufferAttribute;
  /** Door leaves, interiors and door light: one for a bus, one per kind of car (front, middle, rear) for a tram. */
  readonly doors: readonly DoorSet[];
  /** The body's geometries per kind of car (a bus has one kind), for drawing a marked one in neon. */
  readonly bodies: readonly BufferGeometry[][];
}
