import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { MATERIALS, polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { heightAt, polygonRange, WATER_SURFACE } from '@neon-transit/core';
import { abs, attribute, float, floor, sin, step, time, uniform, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { Color, Group } from 'three/webgpu';
import { fitLot, lotRing } from './fit.ts';
import type { Footprint } from './marker.ts';
import { idleFade, Marker } from './marker.ts';

/** Them, and the building they're in when not out: the neon a walker, car, bus or tram is marked in. */
const HERE_COLOUR = 0x19e6ff;
/** Where they're going, and a place picked in their panel. */
const DEST_COLOUR = 0xffb020;
const PLACE_COLOUR = 0xff40d8;
/** Shortcut: buildings' heights aren't kept, so the diamond and beam stand this far over the lot, metres. */
const BUILDING_TOP = 18;

/**
 * What PersonMarks shows, lots by index: the citizen (drawn in neon by
 * the agent layer) and where they are now, city space, under a beam; the
 * bus or tram they're riding (drawn in neon by the transit layer); the
 * building they're in when not out, where they're going, and a place
 * picked in their panel.
 */
export interface PersonMarkState {
  readonly citizen?: number | undefined;
  readonly at?: readonly [number, number, number] | undefined;
  readonly vehicle?: number | undefined;
  readonly here?: number | undefined;
  readonly dest?: number | undefined;
  readonly place?: number | undefined;
  /** What's selected, drawn by another layer: its footprint for the teal marker. */
  readonly subject?: Footprint | undefined;
}

/**
 * Marks for the person in the front panel: a neon blue beam over them
 * (and the building they're in glowing it, when they're not out); where
 * they're going glows amber under a beam of light, and a place picked in
 * their panel the same in pink. The glow
 * is in the building materials (each vertex carries its lot, see
 * HiddenLots), so it changes the materials in place: pass the city's
 * building set. The person themselves is the agent layer's (marked).
 */
export class PersonMarks {
  readonly root = new Group();
  private city: City;
  /** Where they're going, the place picked, and them. */
  private readonly markers = [DEST_COLOUR, PLACE_COLOUR, HERE_COLOUR].map((c) => new Marker(c));
  /** Lot + 1 lit in each colour; -1 is none. */
  private readonly lit = [uniform(-1), uniform(-1), uniform(-1)];
  private readonly footprints = new Map<number, Footprint | undefined>();
  /** When the player last did anything, ms; the marker fades out after MARK_IDLE_MS. */
  private lastInput = performance.now();
  private lastEye: readonly [number, number, number] = [0, 0, 0];

  constructor(city: City, materials: Readonly<Record<MaterialName, AssetMaterial>>) {
    this.city = city;
    this.root.name = 'person-marks';
    for (const marker of this.markers) {
      this.root.add(marker.root);
    }
    // The buildings on the marked lots glow, pulsing.
    const id = floor(attribute('lot', 'float').add(0.5));
    const pulse = sin(time.mul(3)).mul(0.35).add(0.65);
    let glow: Node<'vec3'> = vec3(0, 0, 0);
    [DEST_COLOUR, PLACE_COLOUR, HERE_COLOUR].forEach((colour, k) => {
      const c = new Color(colour);
      const on = step(abs(id.sub(this.lit[k] ?? float(-1))), float(0.25));
      glow = glow.add(vec3(c.r, c.g, c.b).mul(on.mul(pulse).mul(0.9)));
    });
    for (const name of MATERIALS) {
      const { material, nodes } = materials[name];
      const emissive = (material.emissiveNode ?? nodes.emissive) as Node<'vec3'>;
      material.emissiveNode = emissive.add(glow);
      material.needsUpdate = true;
    }
  }

  /** The player did something (mouse, keys): the marker comes back at once. */
  poke(now = performance.now()): void {
    this.lastInput = now;
  }

  /** The city was edited: footprints are looked up on it from now. */
  setCity(city: City): void {
    this.city = city;
    this.footprints.clear();
  }

  /** Shows the marks; `eye` is the camera, city space. */
  set(state: PersonMarkState, eye: readonly [number, number, number]): void {
    const now = performance.now();
    const [ex, ey, ez] = this.lastEye;
    if (Math.abs(eye[0] - ex) + Math.abs(eye[1] - ey) + Math.abs(eye[2] - ez) > 0.01) {
      this.lastInput = now;
      this.lastEye = [eye[0], eye[1], eye[2]];
    }
    const fade = idleFade(now, this.lastInput);
    // A place that is also where they're going glows once, in pink.
    const dest = state.dest === state.place ? undefined : state.dest;
    [dest, state.place, state.here].forEach((lot, k) => {
      const lit = this.lit[k];
      if (lit !== undefined) {
        lit.value = lot === undefined ? -1 : lot + 1;
      }
    });
    const subject =
      state.subject ?? (state.here === undefined ? undefined : this.footprint(state.here));
    const at = [
      dest === undefined ? undefined : this.footprint(dest),
      state.place === undefined ? undefined : this.footprint(state.place),
      subject,
    ];
    this.markers.forEach((marker, k) => {
      marker.set(at[k], eye, fade);
    });
  }

  private footprint(lot: number): Footprint | undefined {
    if (!this.footprints.has(lot)) {
      this.footprints.set(lot, buildingFootprint(this.city, lot));
    }
    return this.footprints.get(lot);
  }

  dispose(): void {
    for (const marker of this.markers) {
      marker.dispose();
    }
  }
}

/**
 * A lot's building footprint as a box along its front: centred on the
 * footprint's area centroid, not the lot's. Lots without a building get
 * the lot's own outline.
 */
export function buildingFootprint(city: City, lot: number): Footprint | undefined {
  const fit = fitLot(city, lot);
  const ring = fit === undefined ? undefined : fit.input.footprint;
  let points: readonly (readonly [number, number])[];
  let ox = 0;
  let oy = 0;
  let front = 0;
  if (fit !== undefined && ring !== undefined && ring.length >= 3) {
    points = ring;
    ox = fit.x;
    oy = fit.y;
    front = fit.input.front;
  } else {
    const middle = lotMiddle(city, lot);
    if (middle === undefined) {
      return undefined;
    }
    points = lotRing(city, lot);
  }
  const a = points[front] ?? [0, 0];
  const b = points[(front + 1) % points.length] ?? [1, 0];
  const h = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const c = Math.cos(h);
  const s = Math.sin(h);
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const [x, y] of points) {
    const u = x * c + y * s;
    const v = -x * s + y * c;
    u0 = Math.min(u0, u);
    u1 = Math.max(u1, u);
    v0 = Math.min(v0, v);
    v1 = Math.max(v1, v);
  }
  const mu = (u0 + u1) / 2;
  const mv = (v0 + v1) / 2;
  const x = ox + mu * c - mv * s;
  const y = oy + mu * s + mv * c;
  return {
    x,
    y,
    z: Math.max(heightAt(city, x, y), WATER_SURFACE),
    h,
    length: u1 - u0,
    width: v1 - v0,
    height: fit === undefined ? 0 : BUILDING_TOP,
  };
}

/** The middle of a lot's building (its footprint's area centroid), else of the lot itself, on the ground. */
export function buildingMiddle(city: City, lot: number): [number, number, number] | undefined {
  const fit = fitLot(city, lot);
  if (fit === undefined) {
    return lotMiddle(city, lot);
  }
  return [fit.x, fit.y, Math.max(heightAt(city, fit.x, fit.y), WATER_SURFACE)];
}

/** A lot's middle on the ground, city space. */
export function lotMiddle(city: City, lot: number): [number, number, number] | undefined {
  const polygons = city.lots.polygons;
  if (lot < 0 || lot + 1 >= polygons.start.length) {
    return undefined;
  }
  const [begin, end] = polygonRange(polygons, lot);
  if (end <= begin) {
    return undefined;
  }
  const [x, y] = polygon.centroid(lotRing(city, lot));
  return [x, y, Math.max(heightAt(city, x, y), WATER_SURFACE)];
}
