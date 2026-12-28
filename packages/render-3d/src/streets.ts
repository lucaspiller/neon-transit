import type { City, StreetKind } from '@neon-transit/core';
import { heightAt, SEA_LEVEL, STREET_WIDTH, StreetFlag } from '@neon-transit/core';

/**
 * Streets draped over the terrain: a ribbon per edge, cut every few metres
 * so it follows the ground, and a disc at each junction. Bridges keep their
 * deck height and get a slab, piers and a lit edge.
 */

/** Height of the road surface above the ground mesh; polygon offset does the rest. */
export const STREET_LIFT = 0.25;
/** Ribbons are cut this often along their length, metres. */
const STEP = 8;

export interface StreetMesh {
  readonly positions: Float32Array;
  /** x: metres along the street, y: -1 to 1 across it. */
  readonly uvs: Float32Array;
  /** x: half width in metres, y: kind (-1 at junctions), z: 1 on bridges. */
  readonly street: Float32Array;
  readonly index: Uint32Array;
}

export interface BridgeMesh {
  /** Slab, sides and piers: plain triangles, z up. */
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** The lit edge strip along each side of the deck. */
  readonly glow: Float32Array;
}

export function halfWidth(city: City, edge: number): number {
  return STREET_WIDTH[(city.edges.kind[edge] ?? 0) as StreetKind] / 2;
}

export function isBridge(city: City, edge: number): boolean {
  return ((city.edges.flags[edge] ?? 0) & StreetFlag.bridge) !== 0;
}

/** Street surface height at a point of an edge, `t` from its start. */
export function surfaceAt(city: City, edge: number, t: number, x: number, y: number): number {
  if (isBridge(city, edge)) {
    const a = city.nodes.z[city.edges.from[edge] ?? 0] ?? 0;
    const b = city.nodes.z[city.edges.to[edge] ?? 0] ?? 0;
    return a + (b - a) * t;
  }
  return Math.max(heightAt(city, x, y), SEA_LEVEL);
}

class Writer {
  positions: number[] = [];
  uvs: number[] = [];
  street: number[] = [];
  index: number[] = [];

  vertex(
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    w: number,
    kind: number,
    bridge: number,
  ): number {
    const i = this.positions.length / 3;
    this.positions.push(x, y, z);
    this.uvs.push(u, v);
    this.street.push(w, kind, bridge);
    return i;
  }
}

export function buildStreets(city: City): StreetMesh {
  const out = new Writer();
  const { nodes, edges } = city;
  const junction = new Float64Array(nodes.x.length);
  const junctionBridge = new Uint8Array(nodes.x.length);

  for (let e = 0; e < edges.from.length; e++) {
    const a = edges.from[e] ?? 0;
    const b = edges.to[e] ?? 0;
    const ax = nodes.x[a] ?? 0;
    const ay = nodes.y[a] ?? 0;
    const bx = nodes.x[b] ?? 0;
    const by = nodes.y[b] ?? 0;
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 0.01) {
      continue;
    }
    const w = halfWidth(city, e);
    const bridge = isBridge(city, e) ? 1 : 0;
    const kind = edges.kind[e] ?? 0;
    junction[a] = Math.max(junction[a] ?? 0, w);
    junction[b] = Math.max(junction[b] ?? 0, w);
    if (bridge === 1) {
      junctionBridge[a] = 1;
      junctionBridge[b] = 1;
    }
    const nx = -(by - ay) / length;
    const ny = (bx - ax) / length;
    const steps = Math.max(1, Math.ceil(length / STEP));
    let previous = -1;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = ax + (bx - ax) * t;
      const cy = ay + (by - ay) * t;
      const lx = cx + nx * w;
      const ly = cy + ny * w;
      const rx = cx - nx * w;
      const ry = cy - ny * w;
      const lz = surfaceAt(city, e, t, lx, ly) + STREET_LIFT;
      const rz = surfaceAt(city, e, t, rx, ry) + STREET_LIFT;
      const left = out.vertex(lx, ly, lz, t * length, 1, w, kind, bridge);
      out.vertex(rx, ry, rz, t * length, -1, w, kind, bridge);
      if (previous >= 0) {
        // Counter-clockwise seen from above.
        out.index.push(previous + 1, left + 1, left, previous + 1, left, previous);
      }
      previous = left;
    }
  }

  // Junction discs, a touch lower than the ribbons so markings stay on top.
  const SIDES = 14;
  for (let n = 0; n < nodes.x.length; n++) {
    const r = junction[n] ?? 0;
    if (r === 0) {
      continue;
    }
    const x = nodes.x[n] ?? 0;
    const y = nodes.y[n] ?? 0;
    const onDeck = junctionBridge[n] === 1;
    const z = (px: number, py: number): number =>
      (onDeck ? (nodes.z[n] ?? 0) : Math.max(heightAt(city, px, py), SEA_LEVEL)) +
      STREET_LIFT -
      0.03;
    const centre = out.vertex(x, y, z(x, y), 0, 0, r, -1, onDeck ? 1 : 0);
    const radius = r / Math.cos(Math.PI / SIDES);
    for (let k = 0; k < SIDES; k++) {
      const angle = (k / SIDES) * Math.PI * 2;
      const px = x + Math.cos(angle) * radius;
      const py = y + Math.sin(angle) * radius;
      out.vertex(px, py, z(px, py), 0, 0, r, -1, onDeck ? 1 : 0);
    }
    for (let k = 0; k < SIDES; k++) {
      out.index.push(centre, centre + 1 + k, centre + 1 + ((k + 1) % SIDES));
    }
  }

  return {
    positions: new Float32Array(out.positions),
    uvs: new Float32Array(out.uvs),
    street: new Float32Array(out.street),
    index: new Uint32Array(out.index),
  };
}

/** Deck slabs, side walls and piers for bridge edges, plus their lit edges. */
export function buildBridges(city: City): BridgeMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const glow: number[] = [];
  const quad = (
    target: number[],
    p: readonly (readonly [number, number, number])[],
    n?: readonly [number, number, number],
  ): void => {
    const [a, b, c, d] = p;
    if (a === undefined || b === undefined || c === undefined || d === undefined) {
      return;
    }
    for (const v of [a, b, c, a, c, d]) {
      target.push(v[0], v[1], v[2]);
      if (n !== undefined) {
        normals.push(n[0], n[1], n[2]);
      }
    }
  };
  const DECK = 1.4;
  for (let e = 0; e < city.edges.from.length; e++) {
    if (!isBridge(city, e)) {
      continue;
    }
    const a = city.edges.from[e] ?? 0;
    const b = city.edges.to[e] ?? 0;
    const ax = city.nodes.x[a] ?? 0;
    const ay = city.nodes.y[a] ?? 0;
    const bx = city.nodes.x[b] ?? 0;
    const by = city.nodes.y[b] ?? 0;
    const az = (city.nodes.z[a] ?? 0) + STREET_LIFT;
    const bz = (city.nodes.z[b] ?? 0) + STREET_LIFT;
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 1) {
      continue;
    }
    const w = halfWidth(city, e) + 0.4;
    const nx = (-(by - ay) / length) * w;
    const ny = ((bx - ax) / length) * w;
    const L = [ax + nx, ay + ny];
    const R = [ax - nx, ay - ny];
    const L2 = [bx + nx, by + ny];
    const R2 = [bx - nx, by - ny];
    const v = (p: number[], z: number): [number, number, number] => [p[0] ?? 0, p[1] ?? 0, z];
    const ux = nx / w;
    const uy = ny / w;
    // Sides (with a low parapet), then the underside.
    quad(
      positions,
      [v(R, az - DECK), v(R2, bz - DECK), v(R2, bz + 1), v(R, az + 1)],
      [-ux, -uy, 0],
    );
    quad(positions, [v(L2, bz - DECK), v(L, az - DECK), v(L, az + 1), v(L2, bz + 1)], [ux, uy, 0]);
    quad(
      positions,
      [v(R, az - DECK), v(L, az - DECK), v(L2, bz - DECK), v(R2, bz - DECK)],
      [0, 0, -1],
    );
    // Lit strip along the outer face of each parapet.
    const out = 0.05;
    for (const [side, sign] of [
      [[L, L2], 1],
      [[R, R2], -1],
    ] as const) {
      const [p, q] = side;
      const ox = ux * out * sign;
      const oy = uy * out * sign;
      const p0: [number, number, number] = [(p[0] ?? 0) + ox, (p[1] ?? 0) + oy, az - 0.2];
      const q0: [number, number, number] = [(q[0] ?? 0) + ox, (q[1] ?? 0) + oy, bz - 0.2];
      quad(glow, [p0, q0, [q0[0], q0[1], q0[2] + 0.15], [p0[0], p0[1], p0[2] + 0.15]]);
    }
    // Piers: square columns down to the river bed every 30 m.
    const piers = Math.floor(length / 30);
    for (let k = 1; k <= piers; k++) {
      const t = k / (piers + 1);
      const px = ax + (bx - ax) * t;
      const py = ay + (by - ay) * t;
      const top = az + (bz - az) * t - DECK;
      const bottom = Math.min(heightAt(city, px, py), SEA_LEVEL) - 3;
      const s = Math.min(2, w * 0.4);
      const corners: [number, number][] = [
        [px - s, py - s],
        [px + s, py - s],
        [px + s, py + s],
        [px - s, py + s],
      ];
      for (let c = 0; c < 4; c++) {
        const p = corners[c] ?? [0, 0];
        const q = corners[(c + 1) % 4] ?? [0, 0];
        const mx = (p[0] + q[0]) / 2 - px;
        const my = (p[1] + q[1]) / 2 - py;
        const ml = Math.hypot(mx, my) || 1;
        quad(
          positions,
          [
            [p[0], p[1], bottom],
            [q[0], q[1], bottom],
            [q[0], q[1], top],
            [p[0], p[1], top],
          ],
          [mx / ml, my / ml, 0],
        );
      }
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    glow: new Float32Array(glow),
  };
}
