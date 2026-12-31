import type { City, LAND_USES } from '@neon-transit/core';
import type { Point } from '@neon-transit/roadlab/math.ts';
import { MAX_BUILD_SLOPE, createFields } from './fields.ts';
import { BlockKind, StreetFlag, cityRoads, isWater, polygonCount } from '@neon-transit/core';
import type { Report } from './validate.ts';
import {
  FRONT_SLACK,
  KERB_SLACK,
  MAX_DISTRICTS,
  MAX_LOTS,
  MIN_DISTRICTS,
  MIN_LOTS,
  MIN_LOT_AREA,
  MIN_LOT_WIDTH,
  OVERLAP_TOLERANCE,
} from './validate.ts';
import {
  convexOverlap,
  fmt,
  isConvex,
  longestSide,
  nodeAt,
  penetration,
  pointInRing,
  ringBounds,
  ringCentre,
  ringDistance,
  ringOf,
  signedArea,
} from './validate-geometry.ts';
import { Grid } from './validate-grid.ts';

/** A Road Lab surface in city coordinates: a road's strip or the junction, bend or transition at a node. */
export interface RoadSurface {
  readonly kind: 'node' | 'road';
  readonly id: number;
  readonly ring: readonly number[];
  readonly box: readonly [number, number, number, number];
}

/** Road Lab's road surfaces, pavements included, flipped back to city coordinates. */
export function roadSurfaces(city: City): RoadSurface[] {
  const { layout } = cityRoads(city);
  const surface = (kind: 'node' | 'road', id: number, pavement: readonly Point[]): RoadSurface => {
    const ring = pavement.flatMap((p) => [p.x, -p.y]);
    return { kind, id, ring, box: ringBounds(ring) };
  };
  return [
    ...layout.streets.map((street, road) => surface('road', road, street.pavement)),
    ...[...layout.junctions, ...layout.bends, ...layout.transitions].map((s) =>
      surface('node', s.node, s.pavement),
    ),
  ].filter((s) => s.ring.length >= 6);
}

/**
 * Every lot reaches its front street's pavement, and none comes onto a road:
 * measured against Road Lab's surfaces, so junction corners count too.
 */
export function checkLotsTouchStreets(city: City, report: Report): void {
  const { lots, edges } = city;
  const surfaces = roadSurfaces(city);
  const grid = new Grid(city.size, surfaces.length);
  const atNode = new Map<number, RoadSurface[]>();
  const ofRoad = new Map<number, RoadSurface>();
  surfaces.forEach((s, i) => {
    grid.insert(i, ...s.box);
    if (s.kind === 'road') {
      ofRoad.set(s.id, s);
    } else {
      atNode.set(s.id, [...(atNode.get(s.id) ?? []), s]);
    }
  });
  // A depot's road runs into its lots: the road and its junction are the lots' own, however many
  // of them it takes. The road may run along the line between two of them, so points to
  // either side of its length (inside its pavement) count too (the street end of it, within the kerb, is nobody's).
  const depotEnds = new Map<string, number[]>();
  for (let e = 0; e < edges.from.length; e++) {
    if (((edges.flags[e] ?? 0) & StreetFlag.depot) !== 0) {
      const a = edges.from[e] ?? 0;
      const b = edges.to[e] ?? 0;
      const ex = city.nodes.x[b] ?? 0;
      const ey = city.nodes.y[b] ?? 0;
      const length = Math.hypot(ex - (city.nodes.x[a] ?? 0), ey - (city.nodes.y[a] ?? 0)) || 1;
      const dx = (ex - (city.nodes.x[a] ?? 0)) / length;
      const dy = (ey - (city.nodes.y[a] ?? 0)) / length;
      const end: number[] = [];
      for (let back = 0; back < length - 3; back += 2) {
        for (const aside of [-6, 0, 6]) {
          end.push(ex - dx * back - dy * aside, ey - dy * back + dx * aside);
        }
      }
      for (const key of [
        `road ${String(e)}`,
        `node ${String(edges.from[e])}`,
        `node ${String(edges.to[e])}`,
      ]) {
        depotEnds.set(key, [...(depotEnds.get(key) ?? []), ...end]);
      }
    }
  }
  const ownRoad = (ring: readonly number[], s: RoadSurface): boolean => {
    const ends = depotEnds.get(`${s.kind} ${String(s.id)}`) ?? [];
    for (let i = 0; i < ends.length; i += 2) {
      if (pointInRing(ring, ends[i] ?? 0, ends[i + 1] ?? 0)) {
        return true;
      }
    }
    return false;
  };
  for (let lot = 0; lot < polygonCount(lots.polygons); lot++) {
    const ring = ringOf(lots.polygons, lot);
    const [cx, cy] = ringCentre(ring);
    const front = lots.frontEdge[lot] ?? 0;
    const fronts = [
      ofRoad.get(front),
      ...(atNode.get(edges.from[front] ?? 0) ?? []),
      ...(atNode.get(edges.to[front] ?? 0) ?? []),
    ].filter((s) => s !== undefined);
    const gap = Math.min(...fronts.map((s) => ringDistance(ring, s.ring)));
    if (gap > FRONT_SLACK) {
      report.add(
        'lot-touches-street',
        `lot ${String(lot)} is ${fmt(gap)} m from the pavement of its front edge ${String(front)}`,
        cx,
        cy,
      );
    }
    const [minX, minY, maxX, maxY] = ringBounds(ring);
    let worst: { depth: number; surface: RoadSurface } | undefined;
    grid.query(minX, minY, maxX, maxY, (i) => {
      const s = surfaces[i];
      if (s === undefined) {
        return;
      }
      const [x0, y0, x1, y1] = s.box;
      if (x0 > maxX || x1 < minX || y0 > maxY || y1 < minY) {
        return;
      }
      const depth = ownRoad(ring, s) ? 0 : penetration(ring, s.ring);
      if (depth > KERB_SLACK && depth > (worst?.depth ?? 0)) {
        worst = { depth, surface: s };
      }
    });
    if (worst !== undefined) {
      const { kind, id } = worst.surface;
      const what = kind === 'road' ? `edge ${String(id)}` : `the junction at node ${String(id)}`;
      report.add(
        'lot-touches-street',
        `lot ${String(lot)} reaches ${fmt(worst.depth)} m onto ${what}`,
        cx,
        cy,
      );
    }
  }
}

export function checkLotOverlap(city: City, report: Report): void {
  const { polygons } = city.lots;
  const count = polygonCount(polygons);
  const grid = new Grid(city.size, count);
  const rings: number[][] = [];
  for (let lot = 0; lot < count; lot++) {
    const ring = ringOf(polygons, lot);
    rings.push(ring);
    grid.insert(lot, ...ringBounds(ring));
  }
  for (let lot = 0; lot < count; lot++) {
    const ring = rings[lot] ?? [];
    grid.query(...ringBounds(ring), (other) => {
      if (other > lot && convexOverlap(ring, rings[other] ?? [], OVERLAP_TOLERANCE)) {
        report.add(
          'lot-overlap',
          `lots ${String(lot)} and ${String(other)} overlap`,
          ...ringCentre(ring),
        );
      }
    });
  }
}

export function checkLotShape(city: City, report: Report): void {
  const { polygons } = city.lots;
  for (let lot = 0; lot < polygonCount(polygons); lot++) {
    const ring = ringOf(polygons, lot);
    const [cx, cy] = ringCentre(ring);
    const bad = (message: string): void => {
      report.add('lot-shape', `lot ${String(lot)} ${message}`, cx, cy);
    };
    const area = signedArea(ring);
    if (area <= 0) {
      bad('is clockwise or empty');
      continue;
    }
    if (!isConvex(ring)) {
      bad('is not convex');
    }
    if (area < MIN_LOT_AREA) {
      bad(`has ${area.toFixed(0)} m², under ${String(MIN_LOT_AREA)}`);
    }
    const width = area / longestSide(ring);
    if (width < MIN_LOT_WIDTH) {
      bad(`is ${width.toFixed(1)} m wide, under ${String(MIN_LOT_WIDTH)}`);
    }
    let wet = isWater(city, cx, cy);
    for (let i = 0; i < ring.length && !wet; i += 2) {
      wet = isWater(city, ring[i] ?? 0, ring[i + 1] ?? 0);
    }
    if (wet) {
      bad('is on water');
    }
  }
}

export function checkDistricts(city: City, report: Report): void {
  const { name } = city.districts;
  if (name.length < MIN_DISTRICTS || name.length > MAX_DISTRICTS) {
    report.add(
      'districts',
      `${String(name.length)} districts, expected ${String(MIN_DISTRICTS)} to ${String(MAX_DISTRICTS)}`,
    );
  }
  const blocks = new Int32Array(name.length);
  for (const d of city.blocks.district) {
    blocks[d] = (blocks[d] ?? 0) + 1;
  }
  const names = new Set<string>();
  for (let d = 0; d < name.length; d++) {
    const label = name[d] ?? '';
    const at = [city.districts.labelX[d] ?? 0, city.districts.labelY[d] ?? 0] as const;
    if (blocks[d] === 0) {
      report.add('districts', `district ${String(d)} "${label}" has no blocks`, ...at);
    }
    if (label.trim() === '') {
      report.add('districts', `district ${String(d)} has no name`, ...at);
    } else if (names.has(label)) {
      report.add('districts', `district name "${label}" is used twice`, ...at);
    }
    names.add(label);
  }
}

/** Grid cell for the coverage check, metres. */
export const COVER_CELL = 10;

/** Land further than this from every street, by grid steps, is left out. */
export const COVER_REACH = 150;

/** Share of buildable land that may be left out. The worst of 200 seeds is 0.04. */
export const MAX_LEFT_OUT = 0.08;

/**
 * Buildable land (dry, not too steep, not the airport) is near a street:
 * growth that stalls leaves holes in the city nobody could live in or serve.
 */
export function checkCoverage(city: City, report: Report): void {
  const n = Math.ceil(city.size / COVER_CELL);
  const dist = new Float32Array(n * n).fill(Infinity);
  const queue: number[] = [];
  const { from, to } = city.edges;
  for (let e = 0; e < from.length; e++) {
    const [ax, ay] = nodeAt(city, from[e] ?? 0);
    const [bx, by] = nodeAt(city, to[e] ?? 0);
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (COVER_CELL / 2)));
    for (let s = 0; s <= steps; s++) {
      const i = Math.floor((ax + ((bx - ax) * s) / steps) / COVER_CELL);
      const j = Math.floor((ay + ((by - ay) * s) / steps) / COVER_CELL);
      if (i >= 0 && j >= 0 && i < n && j < n && dist[j * n + i] !== 0) {
        dist[j * n + i] = 0;
        queue.push(j * n + i);
      }
    }
  }
  // Breadth first: every cell gets its grid distance to the nearest street.
  // for-of sees the cells pushed while it runs.
  for (const c of queue) {
    const i = c % n;
    const j = Math.floor(c / n);
    const d = (dist[c] ?? 0) + COVER_CELL;
    for (const [a, b] of [
      [i + 1, j],
      [i - 1, j],
      [i, j + 1],
      [i, j - 1],
    ] as const) {
      if (a >= 0 && b >= 0 && a < n && b < n && (dist[b * n + a] ?? 0) > d) {
        dist[b * n + a] = d;
        queue.push(b * n + a);
      }
    }
  }
  const fields = createFields(city.terrain.heights, city.terrain.samples, city.size);
  const airports: { ring: number[]; box: [number, number, number, number] }[] = [];
  city.blocks.kind.forEach((k, b) => {
    if (k === BlockKind.airport) {
      const ring = ringOf(city.blocks.polygons, b);
      airports.push({ ring, box: ringBounds(ring) });
    }
  });
  let land = 0;
  let out = 0;
  let worst: [number, number] | undefined;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) * COVER_CELL;
      const y = (j + 0.5) * COVER_CELL;
      if (
        fields.water(x, y) ||
        fields.slope(x, y) > MAX_BUILD_SLOPE ||
        airports.some(
          ({ ring, box: [x0, y0, x1, y1] }) =>
            x >= x0 && x <= x1 && y >= y0 && y <= y1 && pointInRing(ring, x, y),
        )
      ) {
        continue;
      }
      land++;
      if ((dist[j * n + i] ?? 0) > COVER_REACH) {
        out++;
        worst ??= [x, y];
      }
    }
  }
  if (land > 0 && out / land > MAX_LEFT_OUT) {
    report.add(
      'coverage',
      `${((out / land) * 100).toFixed(1)}% of buildable land is over ${String(COVER_REACH)} m from a street`,
      worst?.[0],
      worst?.[1],
    );
  }
}

export function checkScale(city: City, report: Report): void {
  const lots = polygonCount(city.lots.polygons);
  if (lots < MIN_LOTS || lots > MAX_LOTS) {
    report.add(
      'scale',
      `${String(lots)} lots, expected ${String(MIN_LOTS)} to ${String(MAX_LOTS)}`,
    );
  }
}

/**
 * One airport with a terminal (travellers as retail) and hangars (industry),
 * parks open to visitors (leisure), and industrial jobs somewhere.
 */
export function checkZones(city: City, report: Report): void {
  const { kind } = city.blocks;
  const airports: number[] = [];
  kind.forEach((k, b) => {
    if (k === BlockKind.airport) {
      airports.push(b);
    }
  });
  if (airports.length !== 1) {
    report.add('zones', `${String(airports.length)} airports, expected 1`);
  }
  const sum = (use: (typeof LAND_USES)[number], on: (k: number) => boolean): number => {
    let total = 0;
    city.lots.block.forEach((b, i) => {
      if (on(kind[b] ?? 0)) {
        total += city.lots.uses[use][i] ?? 0;
      }
    });
    return total;
  };
  const airport = (k: number): boolean => k === BlockKind.airport;
  if (airports.length === 1 && (sum('retail', airport) <= 0 || sum('industry', airport) <= 0)) {
    report.add('zones', 'the airport needs a terminal (retail) and hangars (industry)');
  }
  if (sum('leisure', (k) => k === BlockKind.park) <= 0) {
    report.add('zones', 'no park lot has leisure capacity');
  }
  if (sum('industry', (k) => k === BlockKind.built) <= 0) {
    report.add('zones', 'no industrial jobs outside the airport');
  }
}
