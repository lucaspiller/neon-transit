import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab, heightAt, toRoadLab } from '@neon-transit/core';
import { draw, inside } from '@neon-transit/roadlab/draw.ts';
import { elevation, nodeKey, roadKey } from '@neon-transit/roadlab/elevation.ts';
import type { TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { isReservationLane } from '@neon-transit/roadlab/network.ts';
import { linkTrack, visibleLaneTrack } from '@neon-transit/roadlab/tram.ts';
import type { Point, Station } from '@neon-transit/roadlab/math.ts';
import type { MeshBasicNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Mesh } from 'three/webgpu';
import { FLAT_LIFT } from './roads.ts';
import { STREET_LIFT } from './streets.ts';

/** Tram track as the sim keeps it, in Road Lab's terms. */
export interface RailTrack {
  readonly lanes: readonly TramLane[];
  readonly links: readonly TramLink[];
}

/** Half the gauge (standard, 1.435 m), to the middle of a rail head, metres. */
const HALF_GAUGE = 0.7175;
/** A rail head's width, and the width of the groove beside it, on the gauge side. */
const HEAD = 0.08;
const GROOVE = 0.06;
/**
 * Over the asphalt: just above the lane paint, which the game lifts one
 * FLAT_LIFT over the asphalt, so paint never covers the rails; with room
 * to spare for the road's coarser cuts on slopes.
 */
const RAIL_LIFT = FLAT_LIFT + 0.02;
/** A boulevard's planted middle stands this far over its asphalt (Road Lab's kerb less its asphalt). */
const RESERVATION_RISE = 0.15 - STREET_LIFT;
const HEAD_COLOUR = [0.62, 0.64, 0.68] as const;
const GROOVE_COLOUR = [0.025, 0.027, 0.032] as const;

/**
 * The laid track as one mesh: along each track lane and each link, two rail
 * heads flush in the road with a dark groove inside each, as tram rails set
 * in a street are. Built apart from the roads, so laying track never rebuilds
 * the city's streets; so it follows the road surface and sits just over the
 * paint, or over the grass where it crosses a boulevard's planted middle.
 */
export function railMesh(city: City, track: RailTrack, material: MeshBasicNodeMaterial): Mesh {
  const roads = cityRoads(city);
  const graph = { ...roads.network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
  const { layout } = roads;
  const field = elevation(graph, layout);
  const planted = plantedMiddles(city, track);
  const positions: number[] = [];
  const colours: number[] = [];
  const index: number[] = [];
  const height = (x: number, y: number): number => {
    const p = toRoadLab(x, y);
    const rise = planted.some((polygon) => inside(p, polygon)) ? RESERVATION_RISE : 0;
    return (field.surface(p) ?? heightAt(city, x, y)) + STREET_LIFT + RAIL_LIFT + rise;
  };
  // A strip between `a` and `b` across the track (metres left of its middle).
  const strip = (
    rows: readonly Station[],
    a: number,
    b: number,
    colour: readonly [number, number, number],
  ): void => {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row === undefined) {
        continue;
      }
      const p = fromRoadLab(row.p);
      // Road Lab's direction, turned into the city's (y flipped), and its left normal.
      const dx = row.dir.x;
      const dy = -row.dir.y;
      const v = positions.length / 3;
      // Left edge first, so every strip faces up.
      for (const across of [Math.max(a, b), Math.min(a, b)]) {
        const x = p.x - dy * across;
        const y = p.y + dx * across;
        positions.push(x, y, height(x, y));
        colours.push(...colour);
      }
      if (i > 0) {
        index.push(v - 2, v - 1, v + 1, v - 2, v + 1, v);
      }
    }
  };
  const runs: Station[][] = [];
  for (const lane of track.lanes) {
    runs.push(visibleLaneTrack(graph, layout, lane));
  }
  for (const link of track.links) {
    try {
      runs.push(linkTrack(graph, layout, link));
    } catch {
      // A link the roads no longer fit (a street changed under it): skip it.
    }
  }
  const outer = HALF_GAUGE + HEAD / 2;
  const inner = HALF_GAUGE - HEAD / 2;
  for (const rows of runs.filter((r) => r.length > 1)) {
    for (const side of [1, -1]) {
      strip(rows, side * inner, side * outer, HEAD_COLOUR);
      strip(rows, side * (inner - GROOVE), side * inner, GROOVE_COLOUR);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colours), 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  const mesh = new Mesh(geometry, material);
  mesh.name = 'tram-rails';
  return mesh;
}

/**
 * The planted middles of the boulevards carrying track on their middle lanes,
 * as the city's roads draw them (they know nothing of track, so the grass
 * stops short of junction crossings), in Road Lab's frame.
 */
function plantedMiddles(city: City, track: RailTrack): Point[][] {
  const { network, layout } = cityRoads(city);
  const keys = new Set<string>();
  for (const { road, lane } of track.lanes) {
    const info = network.roads[road];
    if (info !== undefined && isReservationLane(info.type, lane)) {
      keys.add(roadKey(road));
      keys.add(nodeKey(info.a));
      keys.add(nodeKey(info.b));
    }
  }
  if (keys.size === 0) {
    return [];
  }
  return draw(network, layout, undefined, keys)
    .filter((coat) => coat.id === 'reservation')
    .flatMap((coat) => coat.fills);
}
