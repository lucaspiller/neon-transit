import type { City, Polygons } from '@neon-transit/core';
import { BlockKind, createRng, nextFloat, roadTerrain, streetNetwork } from '@neon-transit/core';
import { layout } from '@neon-transit/roadlab/geometry.ts';
import { layoutMemo } from '@neon-transit/roadlab/memo.ts';
import { findFaces, withoutSpikes } from './blocks.ts';
import { makeDistricts } from './districts.ts';
import type { Ring } from './geometry.ts';
import { centroid, pointInRing } from './geometry.ts';
import { assignLandUse, gauss, placeIndustry } from './landuse.ts';
import {
  findAirportSite,
  layAirportAccess,
  layAirportLoop,
  levelSite,
  siteDistance,
} from './airport.ts';
import type { LotDraft } from './lots.ts';
import { cutLots, pavementPieces } from './lots.ts';
import { createDensity, placeCentres } from './centres.ts';
import { createFields, MAX_BUILD_SLOPE } from './fields.ts';
import { cleanupGraph } from './cleanup.ts';
import { fitRoadLab, matchBendKinds, settleKinds } from './fit.ts';
import { Graph } from './graph.ts';
import { closeDeadEnds, growStreets, markOldPavements } from './growth.ts';
import { count, endTimings, stage, startTimings } from './timings.ts';
import { createNoise } from './noise.ts';
import { closeGaps, demoteStrayMainRoads, linkDistricts } from './network.ts';
import { layMajorRoads } from './roads.ts';
import { generateTerrain } from './terrain.ts';

/** Bump when a change to citygen changes the output for the same seed. */
export const CITYGEN_VERSION = 1;
export const CITY_SIZE = 3000;
export const TERRAIN_SAMPLES = 257;

export interface GenerateOptions {
  /**
   * Use this terrain instead of generating one from the seed (e.g. a real
   * city's heights, water below SEA_LEVEL). Must be `TERRAIN_SAMPLES`²
   * covering `CITY_SIZE`.
   */
  readonly terrain?: { readonly samples: number; readonly heights: Float32Array };
}

/** Seed in, city out. Deterministic for a given seed, options and CITYGEN_VERSION. */
export function generateCity(seed: number, options: GenerateOptions = {}): City {
  startTimings(seed);
  const rng = createRng(seed);
  const generated = generateTerrain(rng, CITY_SIZE, TERRAIN_SAMPLES);
  const given = options.terrain ?? generated;
  const terrain = { samples: given.samples, heights: Float32Array.from(given.heights) };
  const firstFields = createFields(terrain.heights, terrain.samples, CITY_SIZE);
  const noise = createNoise(rng);
  stage('terrain');
  const centres = placeCentres(rng, firstFields);
  stage('centres');
  const core = centres[0];
  if (core === undefined) {
    throw new Error('No centres');
  }

  // The airport: levelled ground held back from the streets.
  const site = findAirportSite(rng, firstFields, centres);
  if (site !== undefined) {
    levelSite(terrain.heights, terrain.samples, CITY_SIZE, site, firstFields);
  }
  const airportDistance = (x: number, y: number): number =>
    site === undefined ? Infinity : siteDistance(site, x, y);
  const fields =
    site === undefined
      ? firstFields
      : createFields(terrain.heights, terrain.samples, CITY_SIZE, airportDistance);

  const g = new Graph(CITY_SIZE);
  const loop = site === undefined ? [] : layAirportLoop(g, site);
  stage('airport');
  layMajorRoads(rng, g, fields, noise, centres);
  if (loop.length > 0) {
    layAirportAccess(g, fields, noise, loop, core);
  }
  stage('majorRoads');
  const density = createDensity(centres, fields, noise);
  growStreets(rng, g, fields, centres, density);
  stage('growStreets');
  closeDeadEnds(g, fields);
  stage('closeDeadEnds');
  closeGaps(g, fields, noise);
  stage('closeGaps');
  const onAirport = (e: number): boolean => {
    const a = g.a[e] ?? 0;
    const b = g.b[e] ?? 0;
    const ax = g.x[a] ?? 0;
    const ay = g.y[a] ?? 0;
    const bx = g.x[b] ?? 0;
    const by = g.y[b] ?? 0;
    return (
      Math.abs(airportDistance(ax, ay)) < 1 &&
      Math.abs(airportDistance(bx, by)) < 1 &&
      Math.abs(airportDistance((ax + bx) / 2, (ay + by) / 2)) < 1
    );
  };
  cleanupGraph(g, fields, onAirport);
  stage('cleanupGraph');
  markOldPavements(g, centres);
  // One memo for every layout of this city: each reuses what the last found for unchanged roads.
  const memo = layoutMemo();
  fitRoadLab(g, fields, terrain, CITY_SIZE, onAirport, undefined, memo);
  stage('fitRoadLab');
  const { nodes, edges } = compactGraph(g, (x, y) => fields.height(x, y));

  // Blocks: faces of the street graph.
  const faces = findFaces(nodes, edges)
    .map((face) => ({ ...face, ring: withoutSpikes(face.ring) }))
    .filter((face) => face.ring.length >= 6);
  const blockKind = new Uint8Array(faces.length);
  const blockX = new Float64Array(faces.length);
  const blockY = new Float64Array(faces.length);
  const blockArea = new Float64Array(faces.length);
  const parks: { x: number; y: number }[] = [];
  const built: number[] = [];
  const centreBlock = centres.map((c) =>
    faces.findIndex((face) => face.area < 20_000 && pointInRing(face.ring, c.x, c.y)),
  );
  // The airport: the face round the site's middle that is no bigger than the site.
  const airportBlock =
    site === undefined
      ? -1
      : faces.findIndex(
          (face) =>
            face.area < site.length * site.width * 1.1 &&
            face.area > site.length * site.width * 0.5 &&
            pointInRing(face.ring, site.x, site.y),
        );
  faces.forEach((face, b) => {
    const c = centroid(face.ring);
    blockX[b] = c.x;
    blockY[b] = c.y;
    blockArea[b] = face.area;
    let kind: BlockKind = BlockKind.built;
    if (b === airportBlock) {
      kind = BlockKind.airport;
    } else if (centreBlock[0] === b) {
      kind = BlockKind.market;
    } else if (centreBlock.includes(b) || face.area < 700) {
      kind = BlockKind.square;
    } else if (
      (fields.slope(c.x, c.y) > MAX_BUILD_SLOPE && face.area < 40_000) ||
      (face.area > 6000 && face.area < 60_000 && nextFloat(rng) < 0.07)
    ) {
      kind = BlockKind.park;
      parks.push(c);
    }
    blockKind[b] = kind;
    if (kind === BlockKind.built || kind === BlockKind.park || kind === BlockKind.airport) {
      built.push(b);
    }
  });
  // Districts come before lots: main roads are filled in between them, and
  // lot frontage depends on street kind.
  const districts = makeDistricts(rng, blockX, blockY, blockArea, centres, fields);
  stage('blocks');
  // Main roads join the districts, on streets Road Lab will take wider: a street that had to step
  // back down is avoided on the next try.
  const kindsBefore = Uint8Array.from(edges.kind);
  const banned = new Uint8Array(edges.kind.length);
  for (let attempt = 0; attempt < 8; attempt++) {
    edges.kind.set(kindsBefore);
    linkDistricts(
      { nodes, edges },
      districts.labelX,
      districts.labelY,
      (x, y) => fields.height(x, y),
      banned,
    );
    matchBendKinds(nodes, edges);
    stage('linkDistricts');
    const reverted = settleKinds(nodes, edges, kindsBefore, terrain, CITY_SIZE, memo);
    stage('settleKinds');
    let fresh = 0;
    for (const e of reverted) {
      fresh += 1 - (banned[e] ?? 0);
      banned[e] = 1;
    }
    count('settleAttempts');
    count('bannedEdges', fresh);
    // Nothing new banned: the next try would repeat this one exactly, so this is where it ends.
    if (fresh === 0) {
      break;
    }
  }
  demoteStrayMainRoads({ nodes, edges });
  const industryHubs = placeIndustry(
    rng,
    blockX,
    blockY,
    blockKind,
    { nodes, edges },
    fields,
    density,
    core,
    airportDistance,
  );
  stage('industry');

  // Lots keep off Road Lab's pavements. Frontage scales so every city lands
  // in the target lot count.
  const laidOut = layout(streetNetwork(nodes, edges, roadTerrain(terrain, CITY_SIZE)), {
    problems: [],
    memo,
  });
  count('layouts');
  stage('finalLayout');
  const pavements = pavementPieces(laidOut);
  stage('pavementPieces');
  const cut = (scale: number): LotDraft[] =>
    cutLots(rng, { nodes, edges, size: CITY_SIZE }, pavements, faces, built, fields, {
      shape: (x, y, block) => {
        const kind = blockKind[block];
        if (kind === BlockKind.park) {
          // One lot fills the park; the clipping trims it to the block.
          return { frontage: 400, depth: 400 };
        }
        if (kind === BlockKind.airport) {
          // Terminal and hangars round the edge, the runway field open inside.
          return { frontage: 160, depth: 80 };
        }
        const d = density(x, y);
        // Industrial estates: big, deep sheds.
        const estate = 1 + 1.2 * gauss(industryHubs, x, y);
        return {
          frontage: (52 - d * 38) * scale * estate,
          depth: (60 - d * 36) * Math.sqrt(scale) * Math.sqrt(estate),
        };
      },
    });
  let scale = 1;
  let drafts = cut(scale);
  for (let pass = 0; pass < 3 && (drafts.length < 4300 || drafts.length > 5700); pass++) {
    scale *= Math.min(Math.max(drafts.length / 5000, 0.5), 2);
    drafts = cut(scale);
    count('lotRecuts');
  }
  stage('cutLots');
  const land = assignLandUse(
    rng,
    drafts,
    edges,
    centres,
    parks,
    fields,
    density,
    noise,
    blockKind,
    industryHubs,
    airportDistance,
  );
  stage('assignLandUse');

  const city: City = {
    seed,
    generator: CITYGEN_VERSION,
    size: CITY_SIZE,
    terrain: { samples: terrain.samples, heights: terrain.heights },
    centres: {
      x: Float64Array.from(centres, (c) => c.x),
      y: Float64Array.from(centres, (c) => c.y),
      age: Float32Array.from(centres, (c) => c.age),
      style: Uint8Array.from(centres, (c) => c.style),
    },
    nodes,
    edges,
    blocks: {
      polygons: toPolygons(faces.map((face) => face.ring)),
      kind: blockKind,
      district: districts.block,
    },
    lots: {
      polygons: toPolygons(drafts.map((d) => d.ring)),
      block: Int32Array.from(drafts, (d) => d.block),
      frontEdge: Int32Array.from(drafts, (d) => d.frontEdge),
      district: Int16Array.from(drafts, (d) => districts.block[d.block] ?? 0),
      density: land.density,
      accessibility: land.accessibility,
      uses: land.uses,
    },
    districts: { name: districts.name, labelX: districts.labelX, labelY: districts.labelY },
  };
  stage('pack');
  endTimings();
  return city;
}

function toPolygons(rings: readonly Ring[]): Polygons {
  const start = new Int32Array(rings.length + 1);
  let total = 0;
  rings.forEach((r, i) => {
    total += r.length / 2;
    start[i + 1] = total;
  });
  const x = new Float64Array(total);
  const y = new Float64Array(total);
  let k = 0;
  for (const r of rings) {
    for (let v = 0; v < r.length; v += 2) {
      x[k] = r[v] ?? 0;
      y[k] = r[v + 1] ?? 0;
      k++;
    }
  }
  return { start, x, y };
}

/** Drops dead edges and unused nodes, renumbering both. */
export function compactGraph(
  g: Graph,
  height: (x: number, y: number) => number,
): { nodes: City['nodes']; edges: City['edges'] } {
  const remap = new Int32Array(g.nodeCount).fill(-1);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let n = 0; n < g.nodeCount; n++) {
    if (g.degree(n) > 0) {
      remap[n] = xs.length;
      xs.push(g.x[n] ?? 0);
      ys.push(g.y[n] ?? 0);
    }
  }
  const from: number[] = [];
  const to: number[] = [];
  const kind: number[] = [];
  const flags: number[] = [];
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] === true) {
      from.push(remap[g.a[e] ?? 0] ?? 0);
      to.push(remap[g.b[e] ?? 0] ?? 0);
      kind.push(g.kind[e] ?? 0);
      flags.push(g.flags[e] ?? 0);
    }
  }
  return {
    nodes: {
      x: Float64Array.from(xs),
      y: Float64Array.from(ys),
      z: Float64Array.from(xs, (x, i) => Math.max(height(x, ys[i] ?? 0), 0)),
    },
    edges: {
      from: Int32Array.from(from),
      to: Int32Array.from(to),
      kind: Uint8Array.from(kind),
      flags: Uint8Array.from(flags),
    },
  };
}
