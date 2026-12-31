import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { offset } from '@neon-transit/roadlab/math.ts';
import type { Point, Station } from '@neon-transit/roadlab/math.ts';
import { types } from '@neon-transit/roadlab/network.ts';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three/webgpu';
import type { RoadMesh } from './roads.ts';
import { roadNormals } from './roads.ts';
import type { StreetLight } from './surfaces.ts';
import { roadMaterial } from './surfaces.ts';

/**
 * A stop's build-out: the pavement brought out over a street's parking strip
 * on one kerb, metres along the street as Road Lab measures it.
 */
export interface BuildOut {
  readonly edge: number;
  /** The kerb: 1 right of the edge's from → to, -1 left. */
  readonly side: 1 | -1;
  readonly from: number;
  readonly to: number;
  /**
   * An island platform in a boulevard's planted middle instead: beside the
   * tram on `side`'s track slot, over the middle's other half.
   */
  readonly island?: boolean | undefined;
}

/** Road Lab's heights over the road surface (see its draw.ts): asphalt, pavement, the kerb stones' tops. */
const ASPHALT = 0.06;
const PAVEMENT = 0.15;
const KERB_TOP = PAVEMENT + 0.02;
/** Half a kerb stone's width, as Road Lab lays them. */
const KERB_HALF = 0.125;
/**
 * Walls start this far under the road's line, so no seam shows at their
 * foot: Road Lab's asphalt, cut into triangles every few metres on a long
 * grade, lies up to about 15 cm under the line over a crest.
 */
export const SINK = 0.25;
/** Metres at each end over which the kerb swings out to the build-out and back (the sim's STOP_BAY_MARGIN). */
const TAPER = 3;
/** Metres between the cross-sections the shape is swept through. */
const STEP = 0.25;
/** Road Lab's light, for the walls' shade (see its slab()). */
const LIGHT = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };

/** An island's top over the road, and its edges across the boulevard's middle (Road Lab's draw.ts reservation): clear of a tram 2.65 m wide on its track slot's centre 1.75 m out, short of the middle's far edge 3.5 m out. */
const ISLAND_TOP = 0.3;
const ISLAND_NEAR = 0.3;
const ISLAND_FAR = 3.3;
/** Metres the island's ends slope down to the planted middle over. */
const ISLAND_RAMP = 2;
/** Width of the pale stone along its edge by the tram. */
const ISLAND_EDGE = 0.3;
/** The planted middle's top over the road. */
const MIDDLE = PAVEMENT;

/** A point in Road Lab's plane, and the road's height there. */
interface Placed {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A station on the street's line `s` metres along it, between Road Lab's samples. */
function stationAt(rows: readonly Station[], s: number): Station {
  let lo = 0;
  let hi = rows.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((rows[mid]?.s ?? 0) <= s) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const a = rows[lo];
  const b = rows[hi] ?? a;
  if (a === undefined || b === undefined) {
    return { t: 0, s, p: { x: 0, y: 0 }, dir: { x: 1, y: 0 } };
  }
  const u = b.s > a.s ? Math.min(Math.max((s - a.s) / (b.s - a.s), 0), 1) : 0;
  const dx = a.dir.x + (b.dir.x - a.dir.x) * u;
  const dy = a.dir.y + (b.dir.y - a.dir.y) * u;
  const n = Math.hypot(dx, dy) || 1;
  return {
    t: a.t + (b.t - a.t) * u,
    s,
    p: { x: a.p.x + (b.p.x - a.p.x) * u, y: a.p.y + (b.p.y - a.p.y) * u },
    dir: { x: dx / n, y: dy / n },
  };
}

/** 0 at the ends, 1 once TAPER in, eased so the kerb curves out and back. */
function swing(s: number, from: number, to: number): number {
  const k = Math.min(Math.max(Math.min(s - from, to - s) / TAPER, 0), 1);
  return k * k * (3 - 2 * k);
}

/**
 * The build-outs' meshes, in the city's frame like the road coats: the
 * pavement's top over the parking strip, and a kerb stone along its new
 * edge. Each is swept along the street's own line and lifted onto its own
 * height, so it follows the road's curve and slope as its kerbs do. Streets
 * without a parking strip get none.
 */
export function buildOutMeshes(
  city: City,
  outs: readonly BuildOut[],
): { pavement: RoadMesh; kerbs: RoadMesh } {
  const { network, layout } = cityRoads(city);
  const pavement: number[] = [];
  const kerbs: number[] = [];
  const kerbShades: number[] = [];
  const quad = (out: number[], a: number[], b: number[], c: number[], d: number[]): void => {
    out.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  // Road Lab (x, y down) to city (x, y north, z up), `lift` over the road.
  const at3 = (p: Placed, lift: number): number[] => [p.x, -p.y, p.z + lift];
  // Light on a wall from p to q facing right of its way (away 1) or left (-1), as Road Lab shades one.
  const wallShade = (p: Placed, q: Placed, away: number): number => {
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const d = Math.hypot(dx, dy) || 1;
    return 0.6 + 0.25 * ((-dy / d) * LIGHT.x + (dx / d) * LIGHT.y) * away;
  };
  // A wall from p to q, from `base` up to a lift at each end, facing right of its way (away 1) or left (-1).
  const wall = (p: Placed, q: Placed, base: number, lp: number, lq: number, away: number): void => {
    quad(kerbs, at3(p, base), at3(q, base), at3(q, lq), at3(p, lp));
    const shade = wallShade(p, q, away);
    kerbShades.push(shade, shade, shade, shade, shade, shade);
  };
  // An island: a paved slab over the middle's free half, a pale stone along the tram's side,
  // its ends sloping down to the planting so people walk up from the crossings.
  const island = (
    build: BuildOut,
    rows: readonly Station[],
    height: (p: Point) => number,
  ): void => {
    const end = rows.at(-1)?.s ?? 0;
    const from = Math.max(build.from, 0);
    const to = Math.min(build.to, end);
    if (to - from < 2 * ISLAND_RAMP + 1) {
      return;
    }
    const count = Math.max(2, Math.ceil((to - from) / STEP) + 1);
    const sections = Array.from({ length: count }, (_, i) => {
      const s = from + ((to - from) * i) / (count - 1);
      const at = stationAt(rows, s);
      const across = (w: number): Placed => {
        const p = offset(at.p, at.dir, build.side * w);
        return { x: p.x, y: p.y, z: height(p) };
      };
      const k = Math.min(Math.min(s - from, to - s) / ISLAND_RAMP, 1);
      return {
        lift: MIDDLE + (ISLAND_TOP - MIDDLE) * k,
        near: across(ISLAND_NEAR),
        stone: across(ISLAND_NEAR - ISLAND_EDGE),
        far: across(-ISLAND_FAR),
      };
    });
    for (let i = 0; i + 1 < count; i++) {
      const a = sections[i];
      const b = sections[i + 1];
      if (a === undefined || b === undefined) {
        continue;
      }
      quad(
        pavement,
        at3(a.stone, a.lift),
        at3(b.stone, b.lift),
        at3(b.far, b.lift),
        at3(a.far, a.lift),
      );
      quad(
        kerbs,
        at3(a.near, a.lift),
        at3(b.near, b.lift),
        at3(b.stone, b.lift),
        at3(a.stone, a.lift),
      );
      kerbShades.push(1, 1, 1, 1, 1, 1);
      // Its sides, from under the planting up to the slab: the tram's (right of the street's
      // way for side 1) and the far one.
      wall(a.near, b.near, MIDDLE - SINK, a.lift, b.lift, build.side);
      wall(a.far, b.far, MIDDLE - SINK, a.lift, b.lift, -build.side);
    }
  };
  for (const build of outs) {
    const road = network.roads[build.edge];
    const rows = layout.samples[build.edge];
    if (road === undefined || rows === undefined || rows.length < 2) {
      continue;
    }
    const spec = types[road.type];
    const field = roadField(network, layout, build.edge);
    if (build.island === true) {
      if (road.type === 'boulevard') {
        island(build, rows, (p) => field.at(p));
      }
      continue;
    }
    if (spec.parking <= 0) {
      continue;
    }
    const end = rows.at(-1)?.s ?? 0;
    const from = Math.max(build.from, 0);
    const to = Math.min(build.to, end);
    if (to - from < 2 * TAPER) {
      continue;
    }
    const count = Math.max(2, Math.ceil((to - from) / STEP) + 1);
    // Per cross-section: where the stone's edges and the old kerb are, each with the road's
    // height there as Road Lab lifts its own coats (its street's layer, so never a bridge's).
    const sections = Array.from({ length: count }, (_, i) => {
      const s = from + ((to - from) * i) / (count - 1);
      const at = stationAt(rows, s);
      const edge = spec.half - spec.parking * swing(s, from, to);
      const across = (w: number): Placed => {
        const p = offset(at.p, at.dir, build.side * w);
        return { x: p.x, y: p.y, z: field.at(p) };
      };
      return {
        road: across(edge - KERB_HALF),
        back: across(edge + KERB_HALF),
        kerb: across(spec.half),
      };
    });
    for (let i = 0; i + 1 < count; i++) {
      const a = sections[i];
      const b = sections[i + 1];
      if (a === undefined || b === undefined) {
        continue;
      }
      // The pavement's top, from behind the stone to the old kerb.
      quad(
        pavement,
        at3(a.back, PAVEMENT),
        at3(b.back, PAVEMENT),
        at3(b.kerb, PAVEMENT),
        at3(a.kerb, PAVEMENT),
      );
      // The stone: its top, then the face to the road and the lip to the pavement.
      quad(
        kerbs,
        at3(a.road, KERB_TOP),
        at3(b.road, KERB_TOP),
        at3(b.back, KERB_TOP),
        at3(a.back, KERB_TOP),
      );
      kerbShades.push(1, 1, 1, 1, 1, 1);
      const walls: [Placed, Placed, number, -1 | 1][] = [
        [a.road, b.road, ASPHALT - SINK, -1],
        [a.back, b.back, PAVEMENT - SINK, 1],
      ];
      for (const [p, q, base, away] of walls) {
        quad(kerbs, at3(p, base), at3(q, base), at3(q, KERB_TOP), at3(p, KERB_TOP));
        // Lit as Road Lab shades a wall: by how far it faces the light. Right of the
        // street's way is (-dy, dx); a wall faces the pavement (away 1) or the road (-1).
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const d = Math.hypot(dx, dy) || 1;
        const sign = build.side * away;
        const shade = 0.6 + 0.25 * (((-dy / d) * LIGHT.x + (dx / d) * LIGHT.y) * sign);
        kerbShades.push(shade, shade, shade, shade, shade, shade);
      }
    }
  }
  return {
    pavement: {
      positions: Float32Array.from(pavement),
      shades: new Float32Array(pavement.length / 3).fill(1),
    },
    kerbs: { positions: Float32Array.from(kerbs), shades: Float32Array.from(kerbShades) },
  };
}

/** The stops' build-outs, drawn in the road coats' own materials. */
export class BuildOutLayer {
  readonly root = new Group();
  private city: City;
  private readonly materials: Record<'pavement' | 'kerbs', MeshStandardNodeMaterial>;
  private key = '';

  constructor(city: City, lit: StreetLight) {
    this.city = city;
    this.root.name = 'build-outs';
    this.materials = { pavement: roadMaterial(lit, 'pavement'), kerbs: roadMaterial(lit, 'kerbs') };
  }

  /** Shows these build-outs; the meshes are rebuilt only when they change. */
  set(outs: readonly BuildOut[]): void {
    const key = outs
      .map((o) => `${String(o.edge)}:${String(o.side)}:${String(o.from)}:${String(o.to)}`)
      .join(',');
    if (key === this.key) {
      return;
    }
    this.key = key;
    this.clear();
    const meshes = buildOutMeshes(this.city, outs);
    for (const coat of ['pavement', 'kerbs'] as const) {
      const { positions, shades } = meshes[coat];
      if (positions.length === 0) {
        continue;
      }
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(positions, 3));
      geometry.setAttribute('shade', new BufferAttribute(shades, 1));
      geometry.setAttribute('normal', new BufferAttribute(roadNormals(positions), 3));
      geometry.computeBoundingSphere();
      const mesh = new Mesh(geometry, this.materials[coat]);
      mesh.name = `build-out-${coat}`;
      this.root.add(mesh);
    }
  }

  /** The city was edited: the build-outs go till the next `set`, which draws them on it. */
  setCity(city: City): void {
    this.city = city;
    this.key = '';
    this.clear();
  }

  private clear(): void {
    for (const child of [...this.root.children]) {
      if (child instanceof Mesh) {
        (child.geometry as BufferGeometry).dispose();
      }
      this.root.remove(child);
    }
  }

  dispose(): void {
    this.clear();
    this.materials.pavement.dispose();
    this.materials.kerbs.dispose();
  }
}
