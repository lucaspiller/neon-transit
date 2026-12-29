import type { City } from '@neon-transit/core';
import { cityRoads, heightAt, WATER_SURFACE } from '@neon-transit/core';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { roadSurface } from './roads.ts';

type Vec3 = readonly [number, number, number];

/** Marching step along the ray, metres; then bisection finds the crossing. */
const STEP = 3;

/**
 * Where a ray first meets the ground, a road (bridges too) or the water,
 * city space (x east, y north, z up), or undefined if it never does (it
 * points at the sky, or leaves the city). `top` is the highest ground or
 * road there is; pass it in so the march starts where the ray comes down to it.
 */
export function rayToGround(
  city: City,
  origin: Vec3,
  direction: Vec3,
  top: number,
): Vec3 | undefined {
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  if (length === 0) {
    return undefined;
  }
  const dx = direction[0] / length;
  const dy = direction[1] / length;
  const dz = direction[2] / length;
  const above = (t: number): number => {
    const x = origin[0] + dx * t;
    const y = origin[1] + dy * t;
    const ground = Math.max(heightAt(city, x, y), WATER_SURFACE);
    return origin[2] + dz * t - Math.max(ground, roadSurface(city, x, y) ?? ground);
  };
  // Skip down to the highest ground level: nothing can be hit above it.
  let t = 0;
  if (origin[2] > top) {
    if (dz >= 0) {
      return undefined;
    }
    t = (top - origin[2]) / dz;
  }
  const far = t + city.size * 3;
  let previous = t;
  while (t < far) {
    const x = origin[0] + dx * t;
    const y = origin[1] + dy * t;
    if (x < 0 || y < 0 || x > city.size || y > city.size) {
      if (dz >= 0 || origin[2] + dz * t < WATER_SURFACE) {
        return undefined;
      }
    } else if (above(t) <= 0) {
      let lo = previous;
      let hi = t;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (above(mid) > 0) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return [origin[0] + dx * hi, origin[1] + dy * hi, origin[2] + dz * hi];
    }
    previous = t;
    t += STEP;
  }
  return undefined;
}

/** The highest ground or road in the city, for rayToGround. */
export function groundTop(city: City): number {
  const { network, layout } = cityRoads(city);
  let top = Math.max(WATER_SURFACE, elevation(network, layout).top);
  for (const h of city.terrain.heights) {
    top = Math.max(top, h);
  }
  return top;
}
