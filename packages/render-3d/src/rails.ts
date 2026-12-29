import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab, heightAt, toRoadLab } from '@neon-transit/core';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import type { TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { linkTrack, visibleLaneTrack } from '@neon-transit/roadlab/tram.ts';
import type { Station } from '@neon-transit/roadlab/math.ts';
import type { MeshBasicNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry, Mesh } from 'three/webgpu';
import { STREET_LIFT } from './streets.ts';

/** Tram track as the sim keeps it, in Road Lab's terms. */
export interface RailTrack {
  readonly lanes: readonly TramLane[];
  readonly links: readonly TramLink[];
}

/** Half the gauge (standard, 1.435 m) and half a rail head's width, metres. */
const HALF_GAUGE = 0.7175;
const HALF_HEAD = 0.05;
/** A rail head sits this far above the road so it reads against the asphalt. */
const RAIL_LIFT = 0.02;
/** The track's bed: a strip of paler concrete the rails are set in. */
const HALF_BED = 1.25;
const RAIL_COLOUR = [0.62, 0.64, 0.68] as const;
const BED_COLOUR = [0.07, 0.08, 0.1] as const;

/**
 * The laid track as one mesh: a dark concrete bed and two bright rails
 * along each track lane and each link, following the road surface. Built
 * apart from the roads, so laying track never rebuilds the city's streets.
 */
export function railMesh(city: City, track: RailTrack, material: MeshBasicNodeMaterial): Mesh {
  const roads = cityRoads(city);
  const graph = { ...roads.network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
  const { layout } = roads;
  const field = elevation(graph, layout);
  const positions: number[] = [];
  const colours: number[] = [];
  const index: number[] = [];
  const height = (x: number, y: number): number =>
    field.surface(toRoadLab(x, y)) ?? heightAt(city, x, y);
  const strip = (
    rows: readonly Station[],
    offset: number,
    half: number,
    lift: number,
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
      for (const side of [1, -1]) {
        const across = offset + side * half;
        const x = p.x - dy * across;
        const y = p.y + dx * across;
        positions.push(x, y, height(x, y) + STREET_LIFT + lift);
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
  for (const rows of runs.filter((r) => r.length > 1)) {
    strip(rows, 0, HALF_BED, 0, BED_COLOUR);
    for (const side of [1, -1]) {
      strip(rows, side * HALF_GAUGE, HALF_HEAD, RAIL_LIFT, RAIL_COLOUR);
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
