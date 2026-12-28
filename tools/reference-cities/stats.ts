/**
 * Street network statistics that read the same for a reference city and a
 * generated one. Pure: give it nodes and edges in our format.
 *
 * Junction statistics are taken on the topological graph: nodes of degree 2
 * only bend a street, so chains through them count as one edge (as in
 * Boeing's OSMnx simplification).
 */
export interface StatsInput {
  readonly nodes: { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> };
  readonly edges: { readonly from: ArrayLike<number>; readonly to: ArrayLike<number> };
}

export interface StreetStats {
  /** Edges between junctions and dead ends (degree-2 nodes merged away). */
  readonly edges: number;
  readonly lengthKm: number;
  /** Share of junctions and dead ends (degree != 2) with degree 1, 3, 4 or more. */
  readonly degree1: number;
  readonly degree3: number;
  readonly degree4: number;
  /** Of the intersections (degree 3 or more), the share with 4 or more ways. */
  readonly fourWay: number;
  readonly meanEdgeM: number;
  /** Intersections (degree 3 or more) per km² of the given area. */
  readonly intersectionsPerKm2: number;
  /** Closed faces of the graph (blocks), in hectares. */
  readonly blocks: number;
  readonly meanBlockHa: number;
  readonly medianBlockHa: number;
  /** Shannon entropy of street bearings in 36 bins of 10°, length weighted. */
  readonly orientationEntropy: number;
  /** Boeing's orientation order: 0 for uniform bearings, 1 for a perfect grid. */
  readonly orientationOrder: number;
}

const BINS = 36;
const MAX_ENTROPY = Math.log(BINS);
const GRID_ENTROPY = Math.log(4);

/**
 * Statistics of a street graph; areaKm2 is the area for densities (land
 * only, ideally). With size, nodes on the edge of the size × size square are
 * left out of the junction counts: they are where the map was cut, not dead
 * ends.
 */
export function streetStats(graph: StatsInput, areaKm2: number, size?: number): StreetStats {
  const n = graph.nodes.x.length;
  const xs = graph.nodes.x;
  const ys = graph.nodes.y;
  // Undirected adjacency without loops or repeated edges.
  const neighbours: number[][] = Array.from({ length: n }, () => []);
  const seen = new Set<number>();
  let lengthM = 0;
  const bins = new Float64Array(BINS);
  for (let e = 0; e < graph.edges.from.length; e++) {
    const a = graph.edges.from[e] ?? 0;
    const b = graph.edges.to[e] ?? 0;
    const key = Math.min(a, b) * n + Math.max(a, b);
    if (a === b || seen.has(key)) {
      continue;
    }
    seen.add(key);
    neighbours[a]?.push(b);
    neighbours[b]?.push(a);
    const dx = (xs[b] ?? 0) - (xs[a] ?? 0);
    const dy = (ys[b] ?? 0) - (ys[a] ?? 0);
    const len = Math.hypot(dx, dy);
    lengthM += len;
    // Compass bearing; both directions count, bins centred on 0°, 10°, ...
    const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
    const bin = Math.round(bearing / 10) % BINS;
    bins[bin] = (bins[bin] ?? 0) + len;
    bins[(bin + BINS / 2) % BINS] = (bins[(bin + BINS / 2) % BINS] ?? 0) + len;
  }
  const degree = (v: number): number => neighbours[v]?.length ?? 0;
  const onBorder = (v: number): boolean => {
    if (size === undefined) {
      return false;
    }
    const x = xs[v] ?? 0;
    const y = ys[v] ?? 0;
    return Math.min(x, y, size - x, size - y) < 0.5;
  };

  let ends = 0;
  let d1 = 0;
  let d3 = 0;
  let d4 = 0;
  for (let v = 0; v < n; v++) {
    const d = degree(v);
    if (d === 0 || d === 2 || onBorder(v)) {
      continue;
    }
    ends++;
    if (d === 1) {
      d1++;
    } else if (d === 3) {
      d3++;
    } else {
      d4++;
    }
  }

  // Count topological edges: walk from each end node along each way out.
  let topoEdges = 0;
  for (let v = 0; v < n; v++) {
    const d = degree(v);
    if (d === 0 || d === 2) {
      continue;
    }
    for (const first of neighbours[v] ?? []) {
      let prev = v;
      let at = first;
      while (degree(at) === 2) {
        const [p, q] = neighbours[at] ?? [];
        const next = p === prev ? (q ?? 0) : (p ?? 0);
        prev = at;
        at = next;
      }
      // Each topological edge is walked once from each end; a loop back to v twice from v.
      topoEdges += 0.5;
    }
  }
  // Rings made only of degree-2 nodes (a roundabout on its own) are one edge each.
  topoEdges += countPureRings(neighbours, degree);

  const faces = faceAreas(xs, ys, neighbours);
  faces.sort((a, b) => a - b);
  const total = faces.reduce((s, a) => s + a, 0);
  const median =
    faces.length === 0
      ? 0
      : faces.length % 2 === 1
        ? (faces[(faces.length - 1) / 2] ?? 0)
        : ((faces[faces.length / 2 - 1] ?? 0) + (faces[faces.length / 2] ?? 0)) / 2;

  let entropy = 0;
  const weight = bins.reduce((s, w) => s + w, 0);
  for (const w of bins) {
    if (w > 0) {
      const p = w / weight;
      entropy -= p * Math.log(p);
    }
  }
  const order = 1 - ((entropy - GRID_ENTROPY) / (MAX_ENTROPY - GRID_ENTROPY)) ** 2;
  const share = (k: number): number => (ends > 0 ? k / ends : 0);
  const edges = Math.round(topoEdges);
  return {
    edges,
    lengthKm: lengthM / 1000,
    degree1: share(d1),
    degree3: share(d3),
    degree4: share(d4),
    fourWay: d3 + d4 > 0 ? d4 / (d3 + d4) : 0,
    meanEdgeM: edges > 0 ? lengthM / edges : 0,
    intersectionsPerKm2: areaKm2 > 0 ? (d3 + d4) / areaKm2 : 0,
    blocks: faces.length,
    meanBlockHa: faces.length > 0 ? total / faces.length / 10_000 : 0,
    medianBlockHa: median / 10_000,
    orientationEntropy: weight > 0 ? entropy : 0,
    orientationOrder: weight > 0 ? order : 0,
  };
}

function countPureRings(neighbours: readonly number[][], degree: (v: number) => number): number {
  const visited = new Uint8Array(neighbours.length);
  // Mark everything reachable through degree-2 chains from an end node.
  for (let v = 0; v < neighbours.length; v++) {
    if (degree(v) === 0 || degree(v) === 2) {
      continue;
    }
    for (const first of neighbours[v] ?? []) {
      let prev = v;
      let at = first;
      while (degree(at) === 2 && visited[at] === 0) {
        visited[at] = 1;
        const [p, q] = neighbours[at] ?? [];
        const next = p === prev ? (q ?? 0) : (p ?? 0);
        prev = at;
        at = next;
      }
    }
  }
  let rings = 0;
  for (let v = 0; v < neighbours.length; v++) {
    if (degree(v) !== 2 || visited[v] === 1) {
      continue;
    }
    rings++;
    const stack = [v];
    visited[v] = 1;
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      for (const w of neighbours[at] ?? []) {
        if (visited[w] === 0) {
          visited[w] = 1;
          stack.push(w);
        }
      }
    }
  }
  return rings;
}

/**
 * Areas (m²) of the bounded faces of the graph drawn in the plane. Each
 * directed edge is walked with its face on the left; counter-clockwise walks
 * are bounded faces, clockwise ones the outside of a connected part.
 * shortcut: a non-planar input (crossings without a node) gives somewhat
 * wrong faces near the crossings; our graphs are planar apart from a few
 * OSM flyovers.
 */
function faceAreas(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  neighbours: readonly number[][],
): number[] {
  const n = neighbours.length;
  // Neighbours sorted counter-clockwise by angle, with each half-edge's slot.
  const order: number[][] = neighbours.map((list, v) =>
    [...list].sort(
      (a, b) =>
        Math.atan2((ys[a] ?? 0) - (ys[v] ?? 0), (xs[a] ?? 0) - (xs[v] ?? 0)) -
        Math.atan2((ys[b] ?? 0) - (ys[v] ?? 0), (xs[b] ?? 0) - (xs[v] ?? 0)),
    ),
  );
  const slot = new Map<number, number>();
  order.forEach((list, v) => {
    list.forEach((w, i) => slot.set(v * n + w, i));
  });
  const used = new Set<number>();
  const areas: number[] = [];
  for (let u = 0; u < n; u++) {
    for (const v of order[u] ?? []) {
      if (used.has(u * n + v)) {
        continue;
      }
      // Walk the face to the left of u -> v.
      let area = 0;
      let a = u;
      let b = v;
      for (let guard = 0; guard < 4 * n + 8 && !used.has(a * n + b); guard++) {
        used.add(a * n + b);
        area += (xs[a] ?? 0) * (ys[b] ?? 0) - (xs[b] ?? 0) * (ys[a] ?? 0);
        // At b, turn to the neighbour just clockwise of the way back to a.
        const around = order[b] ?? [];
        const back = slot.get(b * n + a) ?? 0;
        const next = around[(back - 1 + around.length) % around.length] ?? a;
        a = b;
        b = next;
      }
      area /= 2;
      if (area > 1) {
        areas.push(area);
      }
    }
  }
  return areas;
}

/** Land area (height at or above sea level 0) of a city's height grid, in km². */
export function landAreaKm2(heights: Float32Array, size: number): number {
  let land = 0;
  for (const h of heights) {
    if (h >= 0) {
      land++;
    }
  }
  return heights.length > 0 ? ((land / heights.length) * size * size) / 1e6 : 0;
}

/** One row per city, fixed columns, for a terminal. */
export function formatStatsTable(rows: readonly { name: string; stats: StreetStats }[]): string {
  const columns: [string, (s: StreetStats) => string][] = [
    ['edges', (s) => String(s.edges)],
    ['km', (s) => s.lengthKm.toFixed(1)],
    ['deg1', (s) => s.degree1.toFixed(2)],
    ['deg3', (s) => s.degree3.toFixed(2)],
    ['deg4+', (s) => s.degree4.toFixed(2)],
    ['4way', (s) => s.fourWay.toFixed(2)],
    ['edge_m', (s) => s.meanEdgeM.toFixed(0)],
    ['int/km2', (s) => s.intersectionsPerKm2.toFixed(0)],
    ['blocks', (s) => String(s.blocks)],
    ['blk_ha', (s) => s.meanBlockHa.toFixed(2)],
    ['blk_med', (s) => s.medianBlockHa.toFixed(2)],
    ['H_orient', (s) => s.orientationEntropy.toFixed(3)],
    ['order', (s) => s.orientationOrder.toFixed(3)],
  ];
  const nameWidth = Math.max(4, ...rows.map((r) => r.name.length));
  const cells = rows.map((r) => columns.map(([, f]) => f(r.stats)));
  const widths = columns.map(([title], c) =>
    Math.max(title.length, ...cells.map((row) => (row[c] ?? '').length)),
  );
  const line = (name: string, values: readonly string[]): string =>
    [name.padEnd(nameWidth), ...values.map((v, c) => v.padStart(widths[c] ?? 0))].join('  ');
  return [
    line(
      'city',
      columns.map(([title]) => title),
    ),
    ...rows.map((r, i) => line(r.name, cells[i] ?? [])),
  ].join('\n');
}
